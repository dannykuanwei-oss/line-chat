/*
 * 家裡大門控制器（不用部署版，含家人帳號、開門紀錄）
 *
 * 手機網頁 ──網路──▶ 免費公用轉送站（MQTT） ──網路──▶ 這塊 ESP32 ──▶ 繼電器 ──▶ 遙控器 / 控制箱
 *
 * 這塊 ESP32 就是「資料庫」：家人帳號、權限、密碼（只存加密後的金鑰）、開門紀錄都存在這裡。
 * 程式裡不用寫帳號：在網頁上註冊（暱稱、帳號、密碼都自己取），第一個註冊的人自動變成管理員，
 * 之後的人註冊後要等管理員核准。
 * 權限：管理員（可以開門＋管理家人）、一般（可以開門）、待核准（不能開門）。
 *
 * ★ 忘記管理員密碼：插著電，按住板子上的 BOOT 鍵 10 秒，所有帳號和紀錄會清空，重新註冊。
 *
 * 安全：
 *   - 每個指令都用「專屬暗碼＋名字＋密碼」算出的金鑰簽名，別人沒辦法假造
 *   - 每個指令 90 秒內有效、只能用一次，錄下來重播也沒用
 *   - 開門紀錄加密後才放到轉送站，沒有專屬暗碼的人看不到
 *
 * 需要安裝的程式庫（Arduino IDE → 程式庫管理員）：
 *   1. PubSubClient  作者 Nick O'Leary
 *   2. ArduinoJson   作者 Benoit Blanchon（第 7 版）
 * 開發板：ESP32 Dev Module（開發板管理員安裝「esp32 by Espressif Systems」）
 */
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <time.h>
#include <math.h>
#include "mbedtls/md.h"
#include <vector>
#include <algorithm>

// ======== 請改成你自己的設定 ========
const char* WIFI_SSID      = "你家的WiFi名稱";
const char* WIFI_PASSWORD  = "你家的WiFi密碼";
// 專屬暗碼：32 個 0-9a-f 的字，要跟手機網址 # 後面那串一樣（必填）
const char* HOUSE_SECRET   = "";

// 繼電器接腳（接到繼電器模組的 IN1 / IN2 / IN3）
const int PIN_OPEN  = 26;
const int PIN_STOP  = 27;
const int PIN_CLOSE = 25;

// 多數便宜的繼電器模組是「低電位觸發」(LOW = 吸合)。
// 如果按了繼電器沒反應，或一上電就一直亮著，把這裡改成 false 試試。
const bool RELAY_ACTIVE_LOW = true;
const int PRESS_MS = 500;   // 模擬按住按鈕多久（毫秒）
// ====================================

// 轉送站（要跟網頁裡的一樣，通常不用改）
const char* MQTT_HOST = "broker.emqx.io";
const int   MQTT_PORT = 8883;   // 加密連線
const char* SALT = "home-gate-v1";
const uint32_t ITER = 20000;
const int MAX_USERS = 10;
const int MAX_LOG = 15;

WiFiClientSecure net;
PubSubClient mqtt(net);
Preferences prefs;
const int LED = 2;  // 板子上的藍色 LED：亮 = 已連上轉送站

String base;            // 頻道
uint8_t logKey[32];     // 加密紀錄用
uint8_t houseKey[32];   // 註冊用（有專屬暗碼的人才能註冊）
JsonDocument users;     // {"帳號": {"k": "金鑰hex", "d": "暱稱", "r": "admin" / "user" / "pending"}}
JsonDocument logDoc;    // [{"t": 秒, "u": 名字, "c": "open", "x": "對象"}]
uint8_t pinKey[32];     // 開門密碼（管理員設定，存的是算過的金鑰，不是密碼本身）
bool hasPin = false;
String seen[32];        // 最近用過的指令編號（防重播）
int seenIdx = 0;

// ---------- 加密小工具 ----------
void hmacSha256(const uint8_t* k, size_t klen, const uint8_t* msg, size_t mlen, uint8_t out[32]) {
  mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), k, klen, msg, mlen, out);
}
void sha256(const uint8_t* msg, size_t mlen, uint8_t out[32]) {
  mbedtls_md(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), msg, mlen, out);
}
String toHex(const uint8_t* b, size_t n) {
  static const char* d = "0123456789abcdef";
  String s; s.reserve(n * 2);
  for (size_t i = 0; i < n; i++) { s += d[b[i] >> 4]; s += d[b[i] & 15]; }
  return s;
}
bool fromHex(const String& s, uint8_t* out, size_t n) {
  if (s.length() != n * 2) return false;
  for (size_t i = 0; i < n; i++) {
    char buf[3] = { s[i * 2], s[i * 2 + 1], 0 };
    char* end;
    out[i] = (uint8_t)strtoul(buf, &end, 16);
    if (*end) return false;
  }
  return true;
}
String sha256Hex(const String& s) {
  uint8_t h[32];
  sha256((const uint8_t*)s.c_str(), s.length(), h);
  return toHex(h, 32);
}
String hmacHex(const uint8_t* key, const String& msg) {
  uint8_t h[32];
  hmacSha256(key, 32, (const uint8_t*)msg.c_str(), msg.length(), h);
  return toHex(h, 32);
}
bool safeEqual(const String& a, const String& b) {
  if (a.length() != b.length()) return false;
  uint8_t r = 0;
  for (size_t i = 0; i < a.length(); i++) r |= a[i] ^ b[i];
  return r == 0;
}
// PBKDF2-HMAC-SHA256，輸出 32 bytes（跟網頁的算法一樣）
void pbkdf2(const String& pwStr, uint8_t out[32]) {
  const uint8_t* pw = (const uint8_t*)pwStr.c_str();
  size_t plen = pwStr.length(), slen = strlen(SALT);
  uint8_t s[64], u[32], t[32];
  memcpy(s, SALT, slen);
  s[slen] = 0; s[slen + 1] = 0; s[slen + 2] = 0; s[slen + 3] = 1;
  hmacSha256(pw, plen, s, slen + 4, u);
  memcpy(out, u, 32);
  for (uint32_t i = 1; i < ITER; i++) {
    hmacSha256(pw, plen, u, 32, t);
    memcpy(u, t, 32);
    for (int j = 0; j < 32; j++) out[j] ^= u[j];
    if (i % 500 == 0) delay(1);
  }
}

// ---------- 資料庫（存在板子裡） ----------
void saveUsers() { String s; serializeJson(users, s); prefs.putString("users", s); }
void saveLog()   { String s; serializeJson(logDoc, s); prefs.putString("log", s); }
int userCount()  { return users.as<JsonObject>().size(); }
bool userKey(const String& name, uint8_t key[32]) {
  JsonVariant u = users[name];
  if (u.isNull()) return false;
  return fromHex(u["k"] | "", key, 32);
}
String roleOf(const String& name) { return users[name]["r"] | ""; }
bool isAdmin(const String& name) { return roleOf(name) == "admin"; }
bool canPress(const String& name) { String r = roleOf(name); return r == "admin" || r == "user"; }

void wipeAll() {
  users.clear();
  users.to<JsonObject>();
  saveUsers();
  prefs.putString("log", "[]");
  prefs.remove("pin");
  hasPin = false;
}

void loadAll() {
  String codeHash = sha256Hex(String("secret:") + HOUSE_SECRET);
  if (prefs.getString("code", "") != codeHash || deserializeJson(users, prefs.getString("users", "{}")) || !users.is<JsonObject>()) {
    Serial.println("新的專屬暗碼，清空帳號，等第一個人註冊");
    wipeAll();
    prefs.putString("code", codeHash);
  }
  hasPin = fromHex(prefs.getString("pin", ""), pinKey, 32);
  if (deserializeJson(logDoc, prefs.getString("log", "[]")) || !logDoc.is<JsonArray>()) logDoc.to<JsonArray>();
  base = "hg2/" + sha256Hex(String("topic:") + HOUSE_SECRET).substring(0, 32);
  String lk = String("log:") + HOUSE_SECRET;
  sha256((const uint8_t*)lk.c_str(), lk.length(), logKey);
  String hk = String("house:") + HOUSE_SECRET;
  sha256((const uint8_t*)hk.c_str(), hk.length(), houseKey);
  Serial.printf("帳號數：%d\n", userCount());
}

String verifierTopic(const String& name) { return base + "/v/" + sha256Hex("v:" + name).substring(0, 16); }

void publishVerifier(const String& name) {
  uint8_t k[32];
  if (!userKey(name, k)) return;
  String v = hmacHex(k, "verify");
  mqtt.publish(verifierTopic(name).c_str(), v.c_str(), true);
}

// 帳號名單＋開門紀錄 → 加密後放到轉送站（保留訊息），每支手機都讀得到
void publishInfo() {
  JsonDocument info;
  JsonArray ul = info["users"].to<JsonArray>();
  for (JsonPair p : users.as<JsonObject>()) {
    JsonObject o = ul.add<JsonObject>();
    o["n"] = p.key().c_str();
    o["d"] = p.value()["d"] | "";
    o["r"] = p.value()["r"] | "";
  }
  info["log"] = logDoc;
  info["pv"] = hasPin ? hmacHex(pinKey, "pinverify") : "";   // 手機用來檢查開門密碼有沒有打對
  String pt; serializeJson(info, pt);

  uint8_t nb[8];
  for (int i = 0; i < 8; i++) nb[i] = esp_random() & 0xff;
  String nh = toHex(nb, 8);
  size_t len = pt.length();
  uint8_t* ct = (uint8_t*)malloc(len);
  if (!ct) return;
  for (size_t off = 0, blk = 0; off < len; off += 32, blk++) {
    uint8_t ks[32];
    String m = nh + ":" + String((unsigned)blk);
    hmacSha256(logKey, 32, (const uint8_t*)m.c_str(), m.length(), ks);
    for (size_t j = 0; j < 32 && off + j < len; j++) ct[off + j] = (uint8_t)pt[off + j] ^ ks[j];
  }
  String cth = toHex(ct, len);
  free(ct);
  String tag = hmacHex(logKey, "tag:" + nh + ":" + cth).substring(0, 32);
  String payload = "{\"n\":\"" + nh + "\",\"c\":\"" + cth + "\",\"t\":\"" + tag + "\"}";
  mqtt.publish((base + "/info").c_str(), (const uint8_t*)payload.c_str(), payload.length(), true);
}

void addLog(const String& u, const String& c, const String& x = "") {
  JsonArray a = logDoc.as<JsonArray>();
  JsonObject e = a.add<JsonObject>();
  e["t"] = (uint32_t)time(nullptr);
  e["u"] = u;
  e["c"] = c;
  if (x.length()) e["x"] = x;
  while (a.size() > MAX_LOG) a.remove(0);
  saveLog();
}

// ---------- 繼電器 ----------
// 低電位觸發的模組：吸合 = 輸出 LOW；放開 = 把腳位「放掉」（INPUT），
// 這樣 5V 的繼電器模組也一定會放開（3.3V 的 HIGH 有時候放不開）
void relayWrite(int pin, bool on) {
  if (RELAY_ACTIVE_LOW) {
    if (on) { digitalWrite(pin, LOW); pinMode(pin, OUTPUT); digitalWrite(pin, LOW); }
    else    { pinMode(pin, INPUT); }
  } else {
    pinMode(pin, OUTPUT);
    digitalWrite(pin, on ? HIGH : LOW);
  }
}
void press(int pin) { relayWrite(pin, true); delay(PRESS_MS); relayWrite(pin, false); }

void ack(const String& n, bool ok, const char* err = nullptr) {
  JsonDocument d;
  d["n"] = n; d["ok"] = ok;
  if (err) d["e"] = err;
  String out; serializeJson(d, out);
  mqtt.publish((base + "/ack").c_str(), out.c_str());
}

// 帳號：3～20 個英文、數字、標點符號（網頁會先轉成小寫，所以登入不分大小寫；不能有空白、| 和 "）
bool validAccount(const String& a) {
  if (a.length() < 3 || a.length() > 20) return false;
  for (unsigned i = 0; i < a.length(); i++) {
    char ch = a[i];
    if (ch < 0x21 || ch > 0x7e || (ch >= 'A' && ch <= 'Z') || ch == '|' || ch == '"') return false;
  }
  return true;
}
// 暱稱：自己取，1～10 個中文字（30 bytes）
bool validNick(const String& t) {
  return t.length() >= 1 && t.length() <= 30 && t.indexOf('|') < 0 && t.indexOf('"') < 0;
}

// ---------- 收到指令 ----------
// queued = 控制器沒上線時先放在轉送站的註冊單（只能是 register）
void handleCmd(const byte* payload, unsigned int length, bool queued) {
  JsonDocument doc;
  if (deserializeJson(doc, payload, length)) return;
  String u = doc["u"] | "", c = doc["c"] | "", n = doc["n"] | "", t = doc["t"] | "", k = doc["k"] | "",
         r = doc["r"] | "", d = doc["d"] | "", p = doc["p"] | "", h = doc["h"] | "";
  double ts = doc["ts"] | 0.0;
  if (n.length() != 16 || h.length() != 64) return;
  if (queued && c != "register") return;

  // 1. 用誰的金鑰檢查簽名？註冊用「家的金鑰」（有專屬暗碼才有），其他用這個人自己的金鑰
  uint8_t key[32];
  if (c == "register") memcpy(key, houseKey, 32);
  else if (!userKey(u, key)) return;
  char tsb[24];
  snprintf(tsb, sizeof tsb, "%.0f", ts);
  String m = u + "|" + c + "|" + tsb + "|" + n + "|" + t + "|" + k + "|" + r + "|" + d + "|" + p;
  if (!safeEqual(hmacHex(key, m), h)) { Serial.println("簽名不對，忽略"); return; }

  // 2. 防重播：用過的編號不能再用、時間要在 90 秒內
  for (auto& s : seen) if (s == n) return;
  seen[seenIdx] = n; seenIdx = (seenIdx + 1) % 32;
  double now = (double)time(nullptr) * 1000.0;
  // 先送出的註冊單：30 天內有效
  if (fabs(now - ts) > (queued ? 30.0 * 86400000.0 : 90000.0)) { ack(n, false, "時間對不上，請檢查手機時間是否正確"); return; }

  // 3. 開／停／關
  int pin = -1;
  if (c == "open") pin = PIN_OPEN;
  else if (c == "stop") pin = PIN_STOP;
  else if (c == "close") pin = PIN_CLOSE;
  if (pin >= 0) {
    if (!canPress(u)) { ack(n, false, "還在等管理員核准，不能開門"); return; }
    // 開門密碼：手機送來 HMAC(開門密碼金鑰, "pin:"+編號)
    if (hasPin && !safeEqual(hmacHex(pinKey, "pin:" + n), p)) { ack(n, false, "開門密碼不對，請重新輸入"); return; }
    Serial.printf("%s：%s\n", u.c_str(), c.c_str());
    press(pin);
    ack(n, true);
    addLog(u, c);
    publishInfo();
    return;
  }

  // 新金鑰都是用簽名金鑰加密後才傳過來
  uint8_t newKey[32];
  bool hasKey = false;
  if (k.length()) {
    uint8_t enc[32], pad[32];
    if (!fromHex(k, enc, 32)) return;
    String rk = "rekey:" + n;
    hmacSha256(key, 32, (const uint8_t*)rk.c_str(), rk.length(), pad);
    for (int i = 0; i < 32; i++) newKey[i] = enc[i] ^ pad[i];
    hasKey = true;
  }

  if (c == "register" && hasKey) {
    if (!validAccount(u)) { ack(n, false, "帳號只能用英文、數字、標點符號，3～20 個字"); return; }
    if (!validNick(d)) { ack(n, false, "暱稱不能有 | 或 \"，最多 10 個中文字"); return; }
    if (!users[u].isNull()) { ack(n, false, "這個帳號已經有人用了"); return; }
    if (userCount() >= MAX_USERS) { ack(n, false, "最多 10 個帳號"); return; }
    bool first = userCount() == 0;
    users[u]["k"] = toHex(newKey, 32);
    users[u]["d"] = d;
    users[u]["r"] = first ? "admin" : "pending";   // 第一個人是管理員
    saveUsers();
    ack(n, true);
    publishVerifier(u);
    addLog(u, "reg");
    publishInfo();
  } else if (c == "setkey" && hasKey) {
    users[u]["k"] = toHex(newKey, 32);
    saveUsers();
    ack(n, true);
    publishVerifier(u);
    addLog(u, "pw");
    publishInfo();
  } else if (c == "adduser" && hasKey) {
    if (!isAdmin(u)) { ack(n, false, "只有管理員可以新增家人"); return; }
    if (!validAccount(t)) { ack(n, false, "帳號只能用英文、數字、標點符號，3～20 個字"); return; }
    bool exists = !users[t].isNull();
    if (!exists && !validNick(d)) { ack(n, false, "請填暱稱（最多 10 個中文字）"); return; }
    if (!exists && userCount() >= MAX_USERS) { ack(n, false, "最多 10 個帳號"); return; }
    users[t]["k"] = toHex(newKey, 32);
    if (!exists) { users[t]["r"] = "user"; users[t]["d"] = d; }
    else if (validNick(d)) users[t]["d"] = d;   // 重設密碼時也可以順便改暱稱
    saveUsers();
    ack(n, true);
    publishVerifier(t);
    addLog(u, exists ? "reset" : "add", t);
    publishInfo();
  } else if (c == "setpin") {
    if (!isAdmin(u)) { ack(n, false, "只有管理員可以設定開門密碼"); return; }
    if (hasKey) { memcpy(pinKey, newKey, 32); hasPin = true; prefs.putString("pin", toHex(newKey, 32)); }
    else { hasPin = false; prefs.remove("pin"); }
    ack(n, true);
    addLog(u, hasPin ? "pin" : "nopin");
    publishInfo();
  } else if (c == "setnick") {
    if (!validNick(d)) { ack(n, false, "暱稱不能有 | 或 \"，最多 10 個中文字"); return; }
    users[u]["d"] = d;
    saveUsers();
    ack(n, true);
    addLog(u, "nick", d);
    publishInfo();
  } else if (c == "setrole") {
    if (!isAdmin(u)) { ack(n, false, "只有管理員可以改權限"); return; }
    if (t == u) { ack(n, false, "不能改自己的權限"); return; }
    if (users[t].isNull()) { ack(n, false, "沒有這個人"); return; }
    if (r != "admin" && r != "user" && r != "pending") return;
    users[t]["r"] = r;
    saveUsers();
    ack(n, true);
    addLog(u, "role-" + r, t);
    publishInfo();
  } else if (c == "deluser") {
    if (!isAdmin(u)) { ack(n, false, "只有管理員可以刪除家人"); return; }
    if (t == u) { ack(n, false, "不能刪除自己"); return; }
    if (users[t].isNull()) { ack(n, false, "沒有這個人"); return; }
    users.remove(t);
    saveUsers();
    ack(n, true);
    mqtt.publish(verifierTopic(t).c_str(), "", true);   // 清掉他的登入資料
    addLog(u, "del", t);
    publishInfo();
  }
}

// 轉送站的訊息進來
struct QueuedReg { double ts; String topic, body; };
std::vector<QueuedReg> regQueue;
unsigned long connectedAt = 0;

void onMessage(char* topic, byte* payload, unsigned int length) {
  String tp(topic);
  if (tp.startsWith(base + "/reg/")) {
    if (length == 0 || regQueue.size() >= 20) return;
    JsonDocument doc;
    if (deserializeJson(doc, payload, length)) return;
    regQueue.push_back({ doc["ts"] | 0.0, tp, String((const char*)payload, length) });
    return;
  }
  handleCmd(payload, length, false);
}

// 上線 3 秒後，照註冊時間先後處理（最早註冊的人當管理員）
void processRegQueue() {
  if (regQueue.empty() || millis() - connectedAt < 3000) return;
  std::sort(regQueue.begin(), regQueue.end(), [](const QueuedReg& a, const QueuedReg& b) { return a.ts < b.ts; });
  std::vector<QueuedReg> q;
  q.swap(regQueue);
  for (auto& r : q) {
    handleCmd((const byte*)r.body.c_str(), r.body.length(), true);
    mqtt.publish(r.topic.c_str(), "", true);   // 處理完就從轉送站拿掉
  }
}

// ---------- 連線 ----------
void connectMqtt() {
  String id = "gate-" + String((uint32_t)ESP.getEfuseMac(), HEX) + "-" + String(esp_random() & 0xffff, HEX);
  String status = base + "/status";
  Serial.print("連轉送站中…");
  if (mqtt.connect(id.c_str(), status.c_str(), 1, true, "offline")) {
    Serial.println("成功");
    mqtt.subscribe((base + "/cmd").c_str(), 1);
    mqtt.subscribe((base + "/reg/+").c_str(), 1);
    connectedAt = millis();
    mqtt.publish(status.c_str(), "online", true);
    for (JsonPair p : users.as<JsonObject>()) publishVerifier(p.key().c_str());
    publishInfo();
    digitalWrite(LED, HIGH);
  } else {
    Serial.printf("失敗（%d），5 秒後重試\n", mqtt.state());
    digitalWrite(LED, LOW);
  }
}

void setup() {
  // 先把繼電器設成「放開」，避免開機時誤觸開門
  for (int pin : { PIN_OPEN, PIN_STOP, PIN_CLOSE }) relayWrite(pin, false);
  pinMode(LED, OUTPUT);
  pinMode(0, INPUT_PULLUP);   // BOOT 鍵
  Serial.begin(115200);
  delay(200);
  if (strlen(HOUSE_SECRET) != 32) {
    Serial.println("⚠️ 請先填好 HOUSE_SECRET（32 個 0-9a-f 的字）");
    while (true) delay(1000);
  }
  prefs.begin("gate4", false);
  loadAll();

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("連 Wi-Fi 中");
  while (WiFi.status() != WL_CONNECTED) { delay(500); Serial.print("."); }
  Serial.printf("\nWi-Fi 已連線，IP：%s\n", WiFi.localIP().toString().c_str());

  // 對時（檢查指令有沒有過期、開門紀錄的時間）
  configTime(0, 0, "pool.ntp.org", "time.google.com", "time.cloudflare.com");
  Serial.print("對時中");
  while (time(nullptr) < 1700000000) { delay(500); Serial.print("."); }
  Serial.println(" 完成");

  net.setInsecure();
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(6144);
  mqtt.setKeepAlive(30);
  mqtt.setCallback(onMessage);
}

// 按住 BOOT 鍵 10 秒：清空所有帳號和紀錄
void checkResetButton() {
  static unsigned long downSince = 0;
  if (digitalRead(0) == LOW) {
    if (!downSince) downSince = millis();
    if (millis() - downSince > 10000) {
      Serial.println("清空所有帳號和紀錄！");
      for (JsonPair p : users.as<JsonObject>()) mqtt.publish(verifierTopic(p.key().c_str()).c_str(), "", true);
      wipeAll();
      if (mqtt.connected()) publishInfo();
      for (int i = 0; i < 10; i++) { digitalWrite(LED, i % 2); delay(150); }   // 閃燈表示完成
      downSince = 0;
      ESP.restart();
    }
  } else {
    downSince = 0;
  }
}

void loop() {
  static unsigned long lastTry = 0, lostSince = 0;
  checkResetButton();

  if (WiFi.status() != WL_CONNECTED) {
    digitalWrite(LED, LOW);
    if (!lostSince) lostSince = millis();
    if (millis() - lostSince > 5UL * 60 * 1000) ESP.restart();   // Wi-Fi 斷太久就重開機
    delay(100);
    return;
  }
  lostSince = 0;

  if (!mqtt.connected()) {
    digitalWrite(LED, LOW);
    if (lastTry == 0 || millis() - lastTry > 5000) { lastTry = millis(); connectMqtt(); }
  }
  mqtt.loop();
  if (mqtt.connected()) processRegQueue();
}
