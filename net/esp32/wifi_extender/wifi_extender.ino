// 隨時網：ESP32 網路分享器（真的可以上網）
// ESP32 連上家裡的 Wi‑Fi（家裡斷線時自動改連手機熱點），
// 再發出自己的 Wi‑Fi「MyNet」，手機、平板連上它就能上網。
//
// 需要：Arduino IDE，開發板管理員裝「esp32 by Espressif Systems」3.1 以上版本。
// 開發板選「ESP32 Dev Module」，接上 USB，按上傳。
// 打開「序列埠監控視窗」（115200）可以看到它在做什麼。
// 連上 MyNet 後，用瀏覽器打開 http://192.168.4.1 可以看狀態。

#include <WiFi.h>
#include <WiFiMulti.h>
#include <WebServer.h>

// ====== 改成你自己的 ======
// 上游網路（ESP32 從這裡拿網路），依序嘗試，可以放好幾組
const char* UPSTREAM[][2] = {
  { "家裡的WiFi名稱", "家裡的WiFi密碼" },
  { "手機熱點名稱",   "手機熱點密碼" },   // 家裡斷線時改用手機熱點
};
// ESP32 發出來的 Wi‑Fi（密碼至少 8 個字）
const char* MY_SSID = "MyNet";
const char* MY_PASS = "12345678abc";
// ==========================

const int LED = 2;  // 板子上的藍色小燈：亮著 = 有網路，閃 = 正在找網路

WiFiMulti multi;
WebServer web(80);
bool napt = false;    // 分享功能開了沒（開一次就好）
bool online = false;  // 上游網路有沒有連上
unsigned long lastTry = 0;

void page() {
  String up = WiFi.status() == WL_CONNECTED ? String("✅ 已連上「") + WiFi.SSID() + "」，訊號 " + WiFi.RSSI() + " dBm" : String("❌ 還沒連上，正在找…");
  String html = "<!DOCTYPE html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
                "<meta http-equiv=refresh content=5><title>MyNet</title>"
                "<body style='font:20px sans-serif;padding:20px;background:#e0f7ff'>"
                "<h1>🌐 我的網路分享器</h1>"
                "<p>網路來源：" + up + "</p>"
                "<p>現在有 <b>" + String(WiFi.softAPgetStationNum()) + "</b> 台裝置連著我</p>"
                "<p>已經開了 " + String(millis() / 60000) + " 分鐘</p></body>";
  web.send(200, "text/html; charset=utf-8", html);
}

void setup() {
  Serial.begin(115200);
  pinMode(LED, OUTPUT);

  WiFi.mode(WIFI_AP_STA);
  // 自己的 Wi‑Fi：192.168.4.1，發給手機的 DNS 用 8.8.8.8
  WiFi.softAPConfig(IPAddress(192, 168, 4, 1), IPAddress(192, 168, 4, 1), IPAddress(255, 255, 255, 0),
                    IPAddress(192, 168, 4, 2), IPAddress(8, 8, 8, 8));
  WiFi.softAP(MY_SSID, MY_PASS, 1, 0, 8);  // 最多 8 台
  Serial.printf("發出 Wi‑Fi：%s\n", MY_SSID);

  for (auto& u : UPSTREAM) multi.addAP(u[0], u[1]);

  web.on("/", page);
  web.begin();
}

void loop() {
  web.handleClient();

  // 每 3 秒檢查一次上游網路，斷了就重新找（家裡 → 手機熱點）
  if (millis() - lastTry > 3000) {
    lastTry = millis();
    if (multi.run(2000) == WL_CONNECTED) {
      if (!online) {
        online = true;
        Serial.printf("已連上 %s（%s）\n", WiFi.SSID().c_str(), WiFi.localIP().toString().c_str());
      }
      if (!napt) {
        napt = WiFi.AP.enableNAPT(true);  // 開始把網路分享出去
        Serial.println(napt ? "開始分享網路！" : "分享網路失敗，請確認 esp32 版本是 3.1 以上");
      }
    } else if (online) {
      online = false;
      Serial.println("上游網路斷了，正在重新找…");
    }
  }

  // 小燈
  if (WiFi.status() == WL_CONNECTED) digitalWrite(LED, HIGH);
  else digitalWrite(LED, (millis() / 300) % 2);
}
