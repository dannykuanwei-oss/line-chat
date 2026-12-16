# 🪤 駭客陷阱(Honeypot)

假裝成一台「有漏洞、密碼很弱」的舊伺服器,吸引駭客和自動掃描機器人來攻擊,然後**把他們做的每一件事記下來**:用什麼帳密、掃哪些網址、用什麼攻擊手法、進去之後打了什麼指令。

不用裝任何套件,只要 Node.js 18 以上。

## 有哪些陷阱
| 陷阱 | 駭客看到的 | 你得到的 |
|---|---|---|
| 假後台登入 | `/admin`、`/wp-login.php`、`/phpmyadmin`… 一個普通登入頁,永遠「密碼錯誤」 | 他試的帳號密碼(每次故意慢 1.5~3 秒回,拖慢暴力破解) |
| 假機密檔 | `/.env`、`/.git/config`、`/config.php` 裡面有資料庫密碼、AWS 金鑰 | 全是假的**誘餌值**(每次啟動隨機產生),之後在別處看到就知道是從這偷的 |
| 攻擊偵測 | — | 自動標記 SQL 注入、XSS、路徑穿越、指令注入、Log4Shell、Shellshock… |
| 拖延陷阱(tarpit) | 掃 `.php`、`backup.zip`、`cgi-bin` 等網址時,伺服器每 2 秒才吐 1 個字,卡住 60 秒 | 浪費掃描器的時間 |
| 假 Telnet 終端機(port 2323) | 弱密碼(root/root、admin/admin…)或試 3 次就「登入成功」,進到假的 Ubuntu | 他打的**每一個指令**。`wget`/`curl` 只記下網址,假裝連不上,**絕不真的下載或執行** |
| 假 FTP(port 2121) | 舊版 vsFTPd 歡迎訊息 | 他試的帳號密碼 |
| 偽裝 | 回應標頭假裝是 `Apache/2.4.29`、`PHP/7.2.24`(看起來很好打) | — |

## 監控台
啟動時畫面會印出監控台網址和密碼,例如:
```
🪤 駭客陷阱啟動
   HTTP   :8080   Telnet :2323   FTP :2121
   監控台 http://localhost:8080/_trap-1a2b3c4d   帳號 admin   密碼 xxxxxxxx
```
監控台每 5 秒自動更新:總次數、最常來的 IP、最常試的帳號/密碼、最常掃的網址、駭客打的指令、攻擊手法,還可以下載完整紀錄。

所有紀錄也會存在 `trap-log.jsonl`(一行一筆 JSON)。

## 執行
```bash
cd trap
npm start      # 啟動
npm test       # 自動測試(假裝自己是駭客踩每個陷阱)
```
自己試試看:
```bash
curl http://localhost:8080/.env
curl "http://localhost:8080/search?q=1' OR '1'='1"
telnet localhost 2323     # 帳號 root 密碼 root
```

## 設定(環境變數)
| 變數 | 預設 | 說明 |
|---|---|---|
| `PORT` | 8080 | HTTP 陷阱的 port(真的要騙人就用 80) |
| `TELNET_PORT` | 2323 | 0 = 關閉(真的要騙人就用 23) |
| `FTP_PORT` | 2121 | 0 = 關閉(真的要騙人就用 21) |
| `DASH_PATH` | 隨機 | 監控台路徑,**一定要設成別人猜不到的** |
| `DASH_PASSWORD` | 隨機 | 監控台密碼 |
| `TARPIT_SECONDS` | 60 | 拖延陷阱卡多久,0 = 不拖延 |
| `ALERT_WEBHOOK` | — | 有人中陷阱就通知(Discord / Slack 的 Webhook 網址),同一個 IP 10 分鐘只通知一次 |
| `FAKE_HOSTNAME` | prod-db-01 | 假終端機顯示的主機名稱 |
| `LOG_FILE` | trap-log.jsonl | 紀錄檔位置 |
| `TRUST_PROXY` | Render 上自動開 | 從 `X-Forwarded-For` 取真實 IP |

## 放到網路上
- **租一台便宜 VPS(最推薦)**:Telnet/FTP 陷阱需要能開任意 port。用 80/23/21 要 root 權限,或用 iptables 把 80→8080、23→2323、21→2121 轉過去。
- **Render 免費方案**:只能開 HTTP,所以只有網頁陷阱有作用。`render.yaml` 已經加好 `hacker-trap` 服務,記得在 Render 設定 `DASH_PATH` 和 `DASH_PASSWORD`。Render 免費方案重新啟動時紀錄檔會被清掉,要長期保存請用 Webhook 通知或定期從監控台下載。

## ⚠️ 安全須知
- **放在獨立的機器上**,不要和你真正的資料、服務放在同一台。
- 這個程式**只記錄、不反擊**:不會下載駭客給的檔案、不會執行他的指令、不會去攻擊對方。對駭客「打回去」在台灣和大部分國家都是違法的(刑法妨害電腦使用罪)。
- 紀錄裡有別人的 IP,不要公開散布。如果真的被攻擊造成損失,把紀錄檔交給警方(165 / 刑事局)處理。
