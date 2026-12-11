# 🌐 隨時網：選國家、一鍵連線的會員平台

會員登入網站 → 選地區（日本、美國……任何你有伺服器的國家）→ 掃 QR Code → 手機的網路就從那個國家出去。
畫面上只有「連線」，背後用的是 WireGuard（目前最快、最省電的加密連線技術）。

```
手機（行動網路／Wi‑Fi／山上的長距離天線）
   │  加密連線
   ▼
國外雲端主機（節點：WireGuard + 小幫手）──▶ 網際網路（網站看到的是那個國家）
   ▲
   │  管理名單（誰能連、到期日、流量）
隨時網平台（這個資料夾：會員網站 + 管理後台）
```

> ⚠️ 手機一定要先有網路（行動網路、Wi‑Fi，或從你家用天線傳到山上的網路），這個平台才能把它「接到國外」。平台本身不會產生網路。

## 功能
- 會員註冊／登入（第一個人是管理員，其他人要管理員開通）、記住我、改密碼
- 選地區建立連線，拿到 **QR Code**（手機）或 **設定檔**（電腦），每人最多 10 台裝置
- 我的連線：最後連線時間、已用流量、刪除
- 管理後台：開通／停用／刪除會員、+30 天／不限期，**到期自動斷線**
- 新增／移除地區（伺服器），看每個地區是否正常
- 品牌名稱可以改（環境變數 `BRAND_NAME`）

## 一、架一個地區（節點）
1. 租一台國外雲端主機：Ubuntu 22.04／24.04，最便宜方案就夠（約 US$5／月）。例如 Vultr、Linode、DigitalOcean 的東京、新加坡、洛杉磯機房。
2. 主機的防火牆（雲端主機後台的 Firewall）打開 **UDP 51820** 和 **TCP 8443**。
3. 登入主機，執行：
   ```bash
   curl -fsSL https://raw.githubusercontent.com/dannykuanwei-oss/line-chat/main/net/agent/install.sh | sudo bash
   ```
4. 裝好後畫面會顯示「連線位址、小幫手網址、小幫手密碼」，貼到平台的「管理 → 新增地區」。

要多一個國家，就再租一台、再做一次。

## 二、架平台（會員網站）
平台要**一直開著、資料不能消失**，建議裝在第一台雲端主機上（跟節點放一起，不用另外花錢）：
```bash
sudo apt-get install -y git
git clone https://github.com/dannykuanwei-oss/line-chat.git /opt/line-chat
cd /opt/line-chat/net && npm install --omit=dev
# 開機自動啟動
sudo tee /etc/systemd/system/net-platform.service >/dev/null <<UNIT
[Unit]
Description=Net platform
After=network-online.target
[Service]
WorkingDirectory=/opt/line-chat/net
Environment=PORT=3000
Environment=BRAND_NAME=隨時網
ExecStart=/usr/bin/node server.js
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl enable --now net-platform
```
然後要有 **HTTPS 網址**（登入密碼才不會被偷看）。最簡單：買一個網域，用 Caddy 自動申請憑證：
```bash
sudo apt-get install -y caddy
echo 'net.你的網域.com { reverse_proxy localhost:3000 }' | sudo tee /etc/caddy/Caddyfile
sudo systemctl restart caddy
```
> 不要放在 Render 免費方案：它會休眠，而且重新部署時 `data.json`（會員資料）會消失。

## 三、使用者怎麼連
1. 手機安裝 **WireGuard** App（[iPhone](https://apps.apple.com/app/wireguard/id1441195209)／[Android](https://play.google.com/store/apps/details?id=com.wireguard.android)）
2. 登入平台 → 選地區 → 「建立連線」→ 用 App 掃 QR Code
3. 打開開關就連上了

## 設定（環境變數）
| 名稱 | 說明 | 預設 |
|---|---|---|
| `PORT` | 平台 port | 3000 |
| `BRAND_NAME` | 網站名稱 | 隨時網 |
| `CLIENT_DNS` | 連線後用的 DNS | 1.1.1.1, 8.8.8.8 |
| `DATA_FILE` | 資料存放位置 | ./data.json |
| `SECURE_COOKIE` | 設 `0` 才能在沒有 HTTPS 的電腦上測試 | 開 |

## 安全設計
- 平台跟節點之間每個請求都用小幫手密碼簽名，有時間限制、不能重送，別人無法假冒平台加人或刪人。
- 節點只收到使用者的**公鑰**，私鑰只在平台和使用者手上。
- 密碼用 scrypt 加鹽儲存；登入錯太多次會暫停 10 分鐘。

## 注意
- 在台灣使用這類加密連線是合法的；但有些影音平台的條款不允許換地區觀看，可能封鎖帳號。
- 如果要**收費給外人使用**，請先確認是否需要向 NCC 登記，並遵守租用主機那家公司的使用條款。

## 測試
```bash
npm install && npm test
```
用假的 wg 指令模擬節點，測完整流程：註冊、開通、建立連線、設定檔金鑰配對、停用／到期自動斷線、節點重開自動補回名單。
