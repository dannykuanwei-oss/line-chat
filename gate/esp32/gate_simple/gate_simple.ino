/*
 * 家裡大門控制器（不用部署版）
 *
 * 手機網頁 ──網路──▶ 免費公用轉送站（MQTT） ──網路──▶ 這塊 ESP32 ──▶ 繼電器 ──▶ 遙控器按鈕
 *
 * 每個指令都用開門密碼簽名，而且 90 秒內有效、只能用一次，
 * 轉送站上的其他人看得到訊息，但沒辦法假造、也沒辦法錄下來重播。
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

// ======== 請改成你自己的設定 ========
const char* WIFI_SSID     = "你家的WiFi名稱";
const char* WIFI_PASSWORD = "你家的WiFi密碼";
const char* GATE_PASSWORD = "你的開門密碼";   // 之後可以在網頁上改
// 專屬暗碼（選填，強烈建議）：32 個 0-9a-f 的字，要跟網址 # 後面那串一樣。
// 有暗碼的話，開門密碼短一點也安全。
const char* GATE_SECRET   = "";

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

WiFiClientSecure net;
PubSubClient mqtt(net);
Preferences prefs;
const int LED = 2;  // 板子上的藍色 LED：亮 = 已連上轉送站

uint8_t gateKey[32];
String topic;
bool needReconnect = false;
String seen[32];    // 最近用過的指令編號（防重播）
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
bool safeEqual(const String& a, const String& b) {
  if (a.length() != b.length()) return false;
  uint8_t r = 0;
  for (size_t i = 0; i < a.length(); i++) r |= a[i] ^ b[i];
  return r == 0;
}
// PBKDF2-HMAC-SHA256，輸出 32 bytes（跟網頁的算法一樣）
void pbkdf2(const char* pw, uint8_t out[32]) {
  size_t plen = strlen(pw), slen = strlen(SALT);
  uint8_t s[64], u[32], t[32];
  memcpy(s, SALT, slen);
  s[slen] = 0; s[slen + 1] = 0; s[slen + 2] = 0; s[slen + 3] = 1;
  hmacSha256((const uint8_t*)pw, plen, s, slen + 4, u);
  memcpy(out, u, 32);
  for (uint32_t i = 1; i < ITER; i++) {
    hmacSha256((const uint8_t*)pw, plen, u, 32, t);
    memcpy(u, t, 32);
    for (int j = 0; j < 32; j++) out[j] ^= u[j];
    if (i % 500 == 0) delay(1);
  }
}
String makeTopic() {
  String src = "topic:" + toHex(gateKey, 32);
  uint8_t h[32];
  sha256((const uint8_t*)src.c_str(), src.length(), h);
  return "hg1/" + toHex(h, 32).substring(0, 32);
}

// 讀出金鑰：程式裡的密碼沒變 → 用之前存的（可能在網頁上改過）；程式裡的密碼改了 → 重新算
void loadKey() {
  String material = strlen(GATE_SECRET) ? String(GATE_SECRET) + ":" + GATE_PASSWORD : String(GATE_PASSWORD);
  uint8_t ch[32];
  sha256((const uint8_t*)material.c_str(), material.length(), ch);
  String codeHash = toHex(ch, 32);
  String stored = prefs.getString("key", "");
  if (prefs.getString("code", "") == codeHash && fromHex(stored, gateKey, 32)) {
    Serial.println("使用已儲存的密碼");
  } else {
    Serial.println("第一次使用這組密碼，計算中（約幾秒）…");
    pbkdf2(material.c_str(), gateKey);
    prefs.putString("key", toHex(gateKey, 32));
    prefs.putString("code", codeHash);
  }
  topic = makeTopic();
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
  mqtt.publish((topic + "/ack").c_str(), out.c_str());
}

// ---------- 收到指令 ----------
void onMessage(char* t, byte* payload, unsigned int length) {
  JsonDocument doc;
  if (deserializeJson(doc, payload, length)) return;
  String c = doc["c"] | "", n = doc["n"] | "", k = doc["k"] | "", h = doc["h"] | "";
  double ts = doc["ts"] | 0.0;
  if (n.length() != 16 || h.length() != 64) return;

  // 1. 檢查簽名（密碼不對的指令直接忽略）
  char tsb[24];
  snprintf(tsb, sizeof tsb, "%.0f", ts);
  String m = c + "|" + tsb + "|" + n + "|" + k;
  uint8_t mac[32];
  hmacSha256(gateKey, 32, (const uint8_t*)m.c_str(), m.length(), mac);
  if (!safeEqual(toHex(mac, 32), h)) { Serial.println("簽名不對，忽略"); return; }

  // 2. 防重播：用過的編號不能再用、時間要在 90 秒內
  for (auto& s : seen) if (s == n) return;
  seen[seenIdx] = n; seenIdx = (seenIdx + 1) % 32;
  double now = (double)time(nullptr) * 1000.0;
  if (fabs(now - ts) > 90000) { ack(n, false, "時間對不上，請檢查手機時間是否正確"); return; }

  // 3. 執行
  int pin = -1;
  if (c == "open") pin = PIN_OPEN;
  else if (c == "stop") pin = PIN_STOP;
  else if (c == "close") pin = PIN_CLOSE;

  if (pin >= 0) {
    Serial.printf("收到指令：%s\n", c.c_str());
    press(pin);
    ack(n, true);
  } else if (c == "setkey") {
    uint8_t enc[32], pad[32];
    if (!fromHex(k, enc, 32)) return;
    String r = "rekey:" + n;
    hmacSha256(gateKey, 32, (const uint8_t*)r.c_str(), r.length(), pad);
    ack(n, true);
    mqtt.publish((topic + "/status").c_str(), "", true);   // 清掉舊頻道
    for (int i = 0; i < 32; i++) gateKey[i] = enc[i] ^ pad[i];
    prefs.putString("key", toHex(gateKey, 32));
    topic = makeTopic();
    Serial.println("已改成新密碼");
    needReconnect = true;
  }
}

// ---------- 連線 ----------
void connectMqtt() {
  String id = "gate-" + String((uint32_t)ESP.getEfuseMac(), HEX) + "-" + String(esp_random() & 0xffff, HEX);
  String status = topic + "/status";
  Serial.print("連轉送站中…");
  if (mqtt.connect(id.c_str(), status.c_str(), 1, true, "offline")) {
    Serial.println("成功");
    mqtt.subscribe((topic + "/cmd").c_str(), 1);
    mqtt.publish(status.c_str(), "online", true);
    digitalWrite(LED, HIGH);
  } else {
    Serial.printf("失敗（%d），5 秒後重試\n", mqtt.state());
    digitalWrite(LED, LOW);
  }
}

void setup() {
  // 先把繼電器設成「放開」，避免開機時誤觸開門
  for (int pin : { PIN_OPEN, PIN_STOP, PIN_CLOSE }) {
    relayWrite(pin, false);
  }
  pinMode(LED, OUTPUT);
  Serial.begin(115200);
  delay(200);
  prefs.begin("gate", false);
  loadKey();

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("連 Wi-Fi 中");
  while (WiFi.status() != WL_CONNECTED) { delay(500); Serial.print("."); }
  Serial.printf("\nWi-Fi 已連線，IP：%s\n", WiFi.localIP().toString().c_str());

  // 對時（檢查指令有沒有過期要用）
  configTime(0, 0, "pool.ntp.org", "time.google.com", "time.cloudflare.com");
  Serial.print("對時中");
  while (time(nullptr) < 1700000000) { delay(500); Serial.print("."); }
  Serial.println(" 完成");

  net.setInsecure();
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(512);
  mqtt.setKeepAlive(30);
  mqtt.setCallback(onMessage);
}

void loop() {
  static unsigned long lastTry = 0, lostSince = 0;

  if (WiFi.status() != WL_CONNECTED) {
    digitalWrite(LED, LOW);
    if (!lostSince) lostSince = millis();
    if (millis() - lostSince > 5UL * 60 * 1000) ESP.restart();   // Wi-Fi 斷太久就重開機
    delay(100);
    return;
  }
  lostSince = 0;

  if (needReconnect) { needReconnect = false; mqtt.disconnect(); lastTry = 0; }
  if (!mqtt.connected()) {
    digitalWrite(LED, LOW);
    if (lastTry == 0 || millis() - lastTry > 5000) { lastTry = millis(); connectMqtt(); }
  }
  mqtt.loop();
}
