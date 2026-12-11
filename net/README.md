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

## 一、架一個地區（節點）—— 用 Oracle 永久免費主機，不用錢

### 1. 申請 Oracle Cloud 免費帳號
1. 到 https://www.oracle.com/cloud/free/ 按「Start for free」
2. **主區域（Home Region）選你要的國家**，例如 `Japan East (Tokyo)`、`Singapore`、`US West (San Jose)`。
   ⚠️ 選了就不能改，免費主機都會在這個國家。要第二個國家就用另一個人的帳號再申請。
3. 要輸入信用卡**驗證身分**，可能有一筆小額授權之後退回。**不要按「Upgrade to Pay As You Go」就不會扣錢。**

### 2. 開一台免費主機
1. 選單 → Compute → Instances → **Create instance**
2. Image 選 **Canonical Ubuntu 24.04**
3. Shape 選有「**Always Free-eligible**」標籤的：
   - `VM.Standard.A1.Flex`（ARM，可以開到 4 核心、24GB），或
   - `VM.Standard.E2.1.Micro`（AMD 小台，如果 ARM 顯示 Out of capacity 就選這個）
4. 「Add SSH keys」選 **Generate a key pair**，把私鑰下載存好（登入用）
5. 按 Create，等狀態變綠色，記下 **Public IP address**

### 3. 打開 Oracle 的網路防火牆
主機頁面 → 點 **Subnet** 連結 → **Security Lists** → Default Security List → **Add Ingress Rules**，加三條（Source CIDR 都填 `0.0.0.0/0`）：
| IP Protocol | Destination Port | 用途 |
|---|---|---|
| UDP | 51820 | 連線 |
| TCP | 8443 | 平台跟節點溝通 |
| TCP | 80,443 | 平台網站（放在同一台才需要） |

### 4. 登入主機、一鍵安裝
電腦打開終端機（Windows 用 PowerShell）：
```bash
ssh -i 下載的私鑰檔案 ubuntu@主機的PublicIP
curl -fsSL https://raw.githubusercontent.com/dannykuanwei-oss/line-chat/main/net/agent/install.sh | sudo bash
```
裝好後畫面會顯示「連線位址、小幫手網址、小幫手密碼」，貼到平台的「管理 → 新增地區」。
（主機內的防火牆安裝程式會自動打開。）

> 💡 免費主機長期完全沒人用，Oracle 可能會收回；有人常用就沒事。也可以用其他雲端（Vultr、Linode 等，約 US$5／月），步驟一樣。

## 二、架平台（會員網站）
平台要**一直開著、資料不能消失**，建議裝在同一台 Oracle 免費主機上（跟節點放一起，還是不用錢）：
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
然後要有 **HTTPS 網址**（登入密碼才不會被偷看），也可以免費：
1. 到 https://www.duckdns.org 用 Google 帳號登入，取一個名字（例如 `mynet`），IP 填主機的 Public IP → 免費得到 `mynet.duckdns.org`
2. 在主機上用 Caddy 自動申請免費憑證：
```bash
sudo apt-get install -y caddy
echo 'mynet.duckdns.org { reverse_proxy localhost:3000 }' | sudo tee /etc/caddy/Caddyfile
sudo iptables -I INPUT 1 -p tcp -m multiport --dports 80,443 -j ACCEPT && sudo netfilter-persistent save
sudo systemctl restart caddy
```
3. 手機打開 `https://mynet.duckdns.org` 就是你的平台。第一個註冊的人是管理員。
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
