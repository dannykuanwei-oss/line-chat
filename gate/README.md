# 🏠 家裡大門遙控網站

用手機網頁遠端控制家裡的電動門（鐵捲門、電動柵欄、電動滑門）。只要手機有網路，台北、高雄、國外都能開。

```
手機網頁 ──4G/5G 或 Wi-Fi──▶ 雲端網站（Render） ◀──家裡 Wi-Fi── ESP32 ──電線──▶ 繼電器 ──▶ 遙控器按鈕
```

ESP32 會主動連到網站，所以家裡路由器**不用**設定任何東西（不用開 port、不用固定 IP）。

---

## 一、要買的東西（大約 NT$300～500）

| 東西 | 說明 |
|---|---|
| ESP32 開發板 | 搜尋「ESP32 DevKit」或「ESP32-WROOM-32」 |
| 3 路繼電器模組（5V） | 開門／停止／關門 各一路 |
| 杜邦線（母對母） | 連接 ESP32 和繼電器模組 |
| 5V USB 充電頭＋Micro USB／Type-C 線 | 幫 ESP32 供電 |
| **4G 路由器**（家裡沒 Wi-Fi 才需要） | 插 SIM 卡的 Wi-Fi 分享器，例如 TP-Link、華為、ZTE 的 4G 路由器，約 NT$1,500～3,000 |
| **上網 SIM 卡**（家裡沒 Wi-Fi 才需要） | 中華／台哥大／遠傳／亞太都可以，選最便宜、有流量的方案就夠（一個月用不到 100MB） |
| **一支備用遙控器**（建議） | 拆開來接線，原本的遙控器照常用。跟門的廠商買或網購拷貝型遙控器 |

---

## 家裡沒有 Wi-Fi 怎麼辦？

在大門附近（有插座的地方）放一台 **4G 路由器**：

1. 把上網 SIM 卡插進 4G 路由器，插電開機
2. 它會自己發出 Wi-Fi，名稱和密碼通常印在機器底部的貼紙上
3. 把那組 Wi-Fi 名稱、密碼填進 ESP32 程式（第四步）就好，其他完全不用改

```
手機（台北）──4G──▶ 雲端網站 ◀──4G── 4G 路由器（高雄）──Wi-Fi── ESP32 ── 繼電器 ── 大門
```

> 💡 4G 路由器建議選「斷電復電後會自動開機連線」的機型，停電回來才會自己恢復。

---

## 二、接線

### ESP32 → 繼電器模組

| ESP32 | 繼電器模組 |
|---|---|
| VIN（5V） | VCC |
| GND | GND |
| GPIO 26 | IN1（開門） |
| GPIO 27 | IN2（停止） |
| GPIO 25 | IN3（關門） |

### 繼電器 → 遙控器

1. 拆開備用遙控器，找到「開」按鈕底下的兩個焊點（按鈕的兩隻腳）。
2. 各焊一條細線出來，接到繼電器 1 的 **COM** 和 **NO**。
3. 「停」「關」按鈕同樣接到繼電器 2、3。
4. 遙控器的電池留著不動。

繼電器吸合 = 兩隻腳接通 = 等於有人按下按鈕。

> 💡 **另一種接法**：很多電動門的控制箱有「按鈕／PB／OSC／OPEN／CLOSE」端子（給牆上按鈕用的）。把繼電器的 COM/NO 直接接到那裡，就不需要拆遙控器。不確定的話請問裝門的師傅。
>
> ⚠️ 控制箱裡面有 **110V/220V 高壓電**，不熟悉的話請找水電師傅接。只接低壓的按鈕端子，不要碰電源線。

---

## 三、把網站放上網路（Render 免費）

1. 到 https://render.com 用 GitHub 登入 → **New → Blueprint** → 選這個 repo
2. 它會建立 `line-chat` 和 `home-gate` 兩個服務（只想要大門的話，可以刪掉另一個）
3. 系統會要你填 **GATE_PASSWORD**（開門密碼）
   - **請設長一點**，至少 12 個字，例如 `我家狗叫小黑2026開門`
4. 部署完成後，到 `home-gate` → **Environment**，複製系統自動產生的 **DEVICE_TOKEN**（下一步要用）
5. 網址會像 `https://home-gate-xxxx.onrender.com`

> ⚠️ **免費方案注意**：Render 免費服務一段時間沒人用會「睡著」，叫醒要等大約 1 分鐘，ESP32 也會暫時斷線。想要隨時秒開，建議升級到 Starter 方案（約 US$7／月）。

---

## 四、把程式燒進 ESP32

1. 安裝 [Arduino IDE](https://www.arduino.cc/en/software)
2. **檔案 → 偏好設定 → 額外的開發板管理員網址** 貼上：
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
3. **工具 → 開發板 → 開發板管理員**，搜尋 `esp32` 並安裝（Espressif 出的那個）
4. **工具 → 管理程式庫**，安裝：
   - `WebSockets`（作者 Markus Sattler）
   - `ArduinoJson`（作者 Benoit Blanchon）
5. 打開 `esp32/gate_controller/gate_controller.ino`，修改最上面四行：
   ```cpp
   const char* WIFI_SSID     = "你家的WiFi名稱";
   const char* WIFI_PASSWORD = "你家的WiFi密碼";
   const char* SERVER_HOST   = "home-gate-xxxx.onrender.com";  // 不要加 https://
   const char* DEVICE_TOKEN  = "剛剛複製的 DEVICE_TOKEN";
   ```
6. 開發板選 **ESP32 Dev Module**，選對 COM port，按 **上傳**
7. 打開 **序列埠監控視窗**（鮑率 115200），看到「已連上網站」就成功了，板子上的藍燈會亮

> ESP32 只支援 **2.4GHz** Wi-Fi，不支援 5GHz。

---

## 五、使用

- 手機打開網站，輸入開門密碼，之後 30 天內不用再輸入
- 建議在手機瀏覽器選「**加入主畫面**」，用起來就像一個 App
- 綠燈「家裡控制器在線上」才能按；紅燈表示家裡停電或沒網路
- 下面會列出最近 10 次操作和操作者的 IP

### 改密碼
網頁下方按「🔑 改密碼」，輸入目前的密碼和新密碼就好，不用進 Render。
- 第一次登入用部署時填的 `GATE_PASSWORD`
- 改過的新密碼會存在家裡的 ESP32 裡，網站重開也不會忘記
- 改完後，其他手機要用新密碼重新登入
- 改密碼時家裡控制器要在線上（綠燈），否則網站重開後會變回舊密碼
- **忘記密碼**：到 Render 把 `GATE_PASSWORD` 改成新的，再把 ESP32 重新燒一次程式前，先在 Arduino IDE 選「工具 → Erase All Flash Before Sketch Upload → Enabled」清掉舊密碼

### 安全設計
- 連續輸錯 5 次密碼，該 IP 鎖 15 分鐘
- 改密碼後，所有已登入的手機都會被登出（密碼外流時這樣處理）
- ESP32 要有正確的 `DEVICE_TOKEN` 才能連上，別人無法冒充
- 全程 HTTPS 加密

### 常見問題
| 狀況 | 解法 |
|---|---|
| 上電後繼電器一直亮著／門自己動 | 把程式裡的 `RELAY_ACTIVE_LOW` 改成 `false` |
| 按了有「喀」聲但門沒反應 | 把 `PRESS_MS` 改成 `1000`（按久一點），或檢查 COM/NO 是不是接到按鈕的正確兩腳 |
| 一直顯示離線 | 看序列埠訊息：Wi-Fi 密碼、`SERVER_HOST`、`DEVICE_TOKEN` 有沒有打錯 |
| 遙控器只有一顆按鈕（按一下開、再按停、再按關） | 只接繼電器 1，網頁上按「開門」就等於按一下遙控器 |

---

## 在自己電腦測試

```bash
cd gate
npm install
GATE_PASSWORD=測試密碼 DEVICE_TOKEN=abc npm start   # 打開 http://localhost:3000
npm test                                           # 自動測試（會假裝成 ESP32）
```
