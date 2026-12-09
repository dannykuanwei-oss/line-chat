/*
 * 家裡大門控制器（ESP32 + 繼電器模組）
 *
 * 運作方式：ESP32 透過家裡 Wi-Fi 主動連到雲端網站（WebSocket），
 * 收到「開 / 停 / 關」指令時，讓對應的繼電器吸合 0.5 秒，
 * 等於幫你按一下遙控器上的按鈕。
 *
 * 需要安裝的程式庫（Arduino IDE → 工具 → 管理程式庫）：
 *   1. WebSockets   作者 Markus Sattler（links2004）
 *   2. ArduinoJson  作者 Benoit Blanchon（第 7 版）
 * 開發板：ESP32 Dev Module（先到「開發板管理員」安裝 esp32 by Espressif）
 */
#include <WiFi.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>

// ======== 請改成你自己的設定 ========
const char* WIFI_SSID     = "你家的WiFi名稱";
const char* WIFI_PASSWORD = "你家的WiFi密碼";
const char* SERVER_HOST   = "你的網站.onrender.com";   // 不要加 https://
const char* DEVICE_TOKEN  = "跟網站上 DEVICE_TOKEN 一樣的字串";

// 繼電器接腳（接到繼電器模組的 IN1 / IN2 / IN3）
const int PIN_OPEN  = 26;
const int PIN_STOP  = 27;
const int PIN_CLOSE = 25;

// 多數便宜的繼電器模組是「低電位觸發」(LOW = 吸合)。
// 如果按了繼電器沒反應，或一上電就一直亮著，把這裡改成 false 試試。
const bool RELAY_ACTIVE_LOW = true;

const int PRESS_MS = 500;   // 模擬按住按鈕多久（毫秒）
// ====================================

WebSocketsClient ws;
Preferences prefs;   // 存在板子裡的開門密碼（雜湊），在網頁上改密碼時更新
const int LED = 2;  // 板子上的藍色 LED：亮 = 已連上網站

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

void press(int pin) {
  relayWrite(pin, true);
  delay(PRESS_MS);
  relayWrite(pin, false);
}

void onMessage(uint8_t* payload, size_t length) {
  JsonDocument doc;
  if (deserializeJson(doc, payload, length)) return;
  const char* type = doc["type"] | "";

  if (strcmp(type, "setpw") == 0) {          // 網頁上改了密碼 → 存進板子
    prefs.putString("pw", doc["hash"] | "");
    Serial.println("已儲存新密碼");
    return;
  }
  if (strcmp(type, "setline") == 0) {        // LINE 綁定名單改了 → 存進板子
    prefs.putString("line", doc["users"] | "");
    Serial.println("已儲存 LINE 名單");
    return;
  }
  if (strcmp(type, "press") != 0) return;

  const char* cmd = doc["cmd"] | "";
  int pin = -1;
  if (strcmp(cmd, "open") == 0)  pin = PIN_OPEN;
  if (strcmp(cmd, "stop") == 0)  pin = PIN_STOP;
  if (strcmp(cmd, "close") == 0) pin = PIN_CLOSE;
  if (pin < 0) return;

  Serial.printf("收到指令：%s\n", cmd);
  press(pin);

  JsonDocument ack;
  ack["type"] = "ack";
  ack["id"] = doc["id"];
  String out;
  serializeJson(ack, out);
  ws.sendTXT(out);
}

void onEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED: {
      Serial.println("已連上網站");
      digitalWrite(LED, HIGH);
      // 告訴網站之前改過的密碼（網站重開後才記得）
      JsonDocument hello;
      hello["type"] = "hello";
      hello["pw"] = prefs.getString("pw", "");
      hello["line"] = prefs.getString("line", "");
      String out;
      serializeJson(hello, out);
      ws.sendTXT(out);
      break;
    }
    case WStype_DISCONNECTED: Serial.println("跟網站斷線，稍後重連"); digitalWrite(LED, LOW); break;
    case WStype_TEXT:         onMessage(payload, length); break;
    default: break;
  }
}

void setup() {
  // 先把繼電器設成「放開」，避免開機時誤觸開門
  for (int pin : {PIN_OPEN, PIN_STOP, PIN_CLOSE}) {
    relayWrite(pin, false);
  }
  pinMode(LED, OUTPUT);
  prefs.begin("gate", false);
  Serial.begin(115200);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("連 Wi-Fi 中");
  while (WiFi.status() != WL_CONNECTED) { delay(500); Serial.print("."); }
  Serial.printf("\nWi-Fi 已連線，IP：%s\n", WiFi.localIP().toString().c_str());

  String path = String("/device?token=") + DEVICE_TOKEN;
  ws.beginSSL(SERVER_HOST, 443, path.c_str());
  ws.onEvent(onEvent);
  ws.setReconnectInterval(5000);          // 斷線後每 5 秒重連
  ws.enableHeartbeat(15000, 5000, 2);     // 15 秒心跳，連續 2 次沒回應就重連
}

void loop() {
  ws.loop();
  // Wi-Fi 斷太久就重開機，讓它自己恢復
  static unsigned long lostSince = 0;
  if (WiFi.status() != WL_CONNECTED) {
    if (!lostSince) lostSince = millis();
    if (millis() - lostSince > 5UL * 60 * 1000) ESP.restart();
  } else {
    lostSince = 0;
  }
}
