# 《密碼守門員》🛡️

繁體中文防詐安全網站 + Chrome 擴充功能。網站：https://voluble-kelpie-0dd6f6.netlify.app

## 功能

| # | 功能 | 位置 | 資料存在哪裡 |
|---|---|---|---|
| 0 | **一鍵開始設定**（安裝 → 授權 → 連結 Gmail，每步自動打勾） | 網站 `#/setup` | — |
| 1 | 安全總部儀表板 | 網站 `#/dashboard` | 讀取下面各項的真實資料 |
| 2 | 網址風險檢查 | 網站 `#/check` | 只在瀏覽器內分析 |
| 3 | Gmail 帳號連線掃描 + 手動貼上掃描 | 網站 `#/gmail` | 正文、主旨、權杖都**不儲存**；紀錄只留數量與可疑網域 |
| 4 | Chrome 擴充功能連線 | 網站 `#/extension` | — |
| 5 | 個人白名單管理 | 網站 `#/whitelist`、擴充功能小視窗 | 擴充功能 `chrome.storage.local` |
| 6 | 安全警報中心 | 網站 `#/alerts` | 擴充功能 `chrome.storage.local`（只存網域、風險、理由、使用者選擇） |
| 7 | 防詐紀錄 | 網站 `#/records` | 網站 `localStorage` |
| 8 | 安全設定 | 網站 `#/settings` | 擴充功能設定 + 網站設定 |
| 9 | 手機與平板響應式介面 | 全站 | — |

**需要你設定才能用的功能**：
- **Gmail 帳號連線**：程式已完成，需要在 `website/js/config.js` 填入 `GOOGLE_CLIENT_ID`（步驟見下方「設定 Gmail 連線」）。沒填之前，網站會明確顯示「尚未設定」，只提供手動貼上掃描。
- **一鍵安裝擴充功能**：需要上架 Chrome 線上應用程式商店，並填入 `CHROME_STORE_URL`。沒填之前，設定精靈會引導使用者下載 zip 手動安裝。

## 檔案結構

```
scam-guard/
├── extension/                Chrome 擴充功能（Manifest V3）
│   ├── manifest.json         externally_connectable = 允許連線的網站來源
│   ├── background.js         onMessageExternal：接收網站訊息（會檢查來源）；記錄警報
│   ├── site-bridge.js        只在網站上執行：告訴網站擴充功能的 ID
│   ├── content.js            點進密碼欄位 → 跳提醒（不讀取按鍵和欄位內容）
│   ├── risk.js               網址風險判斷引擎（網站共用同一份）
│   ├── welcome.html/js       安裝後的授權同意頁
│   ├── popup.html/js         右上角小視窗
│   └── ui.css, icons/
├── website/                  Netlify 部署的資料夾
│   ├── index.html            九大功能的頁面
│   ├── css/app.css
│   ├── js/config.js          網站來源、商店網址設定
│   ├── js/risk.js            ← build.sh 從 extension/ 複製過來，不要直接改
│   ├── js/ext.js             chrome.runtime.sendMessage 與擴充功能溝通
│   ├── js/mail.js            郵件連結分析（手動與 Gmail 共用）
│   ├── js/gmail-api.js       Google 登入 + Gmail API（唯讀，權杖只在記憶體）
│   ├── js/store.js           localStorage（防詐紀錄、網站設定）
│   ├── js/app.js             各頁面功能
│   ├── _headers              Netlify 安全標頭（CSP 等）
│   └── password-gatekeeper-extension.zip   ← build.sh 產生的正式版擴充功能
├── build.sh                  建置：同步 risk.js、打包正式版 zip
└── tests/
    ├── risk.test.js          風險引擎測試
    ├── check-config.js       網站與擴充功能設定一致性檢查
    └── e2e.js                端對端測試（真的載入擴充功能點過每個按鈕）
```

## 網站 ↔ 擴充功能怎麼連線

1. 擴充功能的 `site-bridge.js` 只在 `externally_connectable` 列出的網站上執行，把擴充功能 ID 寫到網頁的 `<html data-mmg-ext-id>`。
2. 網站讀到 ID 後，用 `chrome.runtime.sendMessage(ID, {type: ...})` 送訊息。
3. 擴充功能用 `chrome.runtime.onMessageExternal` 接收，**再檢查一次 `sender.origin`** 是不是允許的來源，才回應。
4. 支援的訊息：`ping`、`getSettings`、`setSettings`、`getTrusted`、`addTrusted`、`removeTrusted`、`getAlerts`、`clearAlerts`、`openWelcome`。
   （刻意**沒有**「從網站授權」的訊息：授權只能由使用者在擴充功能自己的授權頁按同意。）

允許的來源只寫在一個地方：`extension/manifest.json` 的 `externally_connectable.matches`。
`background.js` 直接讀 manifest 來判斷，`tests/check-config.js` 會檢查它和 `website/js/config.js` 的 `SITE_ORIGIN` 一致。
原始碼裡多了 `localhost` / `127.0.0.1` 方便測試，`build.sh` 產生的正式版 zip 會自動移除。

## 修改後要做的事

```bash
bash scam-guard/build.sh                 # 同步 risk.js、重新打包 zip
node scam-guard/tests/risk.test.js       # 風險引擎
node scam-guard/tests/check-config.js    # 設定一致性
node scam-guard/tests/e2e.js             # 端對端（需要 Playwright + Chromium）
```
改了擴充功能，記得把 `manifest.json` 的 `version` 加一，並同步改 `website/js/config.js` 的 `EXTENSION_MIN_VERSION`（如果舊版不相容）。

## 設定 Gmail 連線（Google OAuth 用戶端 ID）

1. 到 https://console.cloud.google.com 建立一個專案（例如「密碼守門員」）。
2. 左上選單 → **API 和服務 → 程式庫**，搜尋 **Gmail API** → 啟用。
3. 左上選單 → **Google Auth Platform**（舊版叫「OAuth 同意畫面」）：
   - 應用程式名稱填「密碼守門員」，填支援電子郵件，使用者類型選「**外部**」。
   - **資料存取**：新增範圍 `https://www.googleapis.com/auth/gmail.readonly`。
   - **目標對象**：在「測試使用者」加入要使用的 Gmail 帳號（測試階段最多 100 個）。
4. **用戶端 → 建立用戶端**：類型選「**網頁應用程式**」，「已授權的 JavaScript 來源」填
   `https://voluble-kelpie-0dd6f6.netlify.app`（不需要填重新導向 URI）。
5. 複製「用戶端 ID」（`xxxx.apps.googleusercontent.com`），貼到 `website/js/config.js` 的 `GOOGLE_CLIENT_ID`，重新部署網站。

**限制（Google 的規定，不是程式的問題）**：
- 測試階段只有「測試使用者」名單裡的帳號能連結，登入時 Google 會顯示「這個應用程式未經 Google 驗證」，按「繼續」即可。
- 要開放給所有人使用，`gmail.readonly` 屬於 Google 的「受限範圍」，必須通過 Google 應用程式驗證，以及每年一次的第三方安全評估（需要費用與時間）。

用戶端 ID 不是秘密，可以放在網頁程式碼裡；這個網站不需要「用戶端密碼」，也絕對不要把用戶端密碼放進網站。

## 部署到 Netlify

### 方法 A：拖曳上傳（最簡單，沿用現在的網址）
1. 登入 https://app.netlify.com → 點你的網站 **voluble-kelpie-0dd6f6**。
2. 上方選 **Deploys**。
3. 把電腦上的 `scam-guard/website` **整個資料夾**拖進頁面下方的「Drag and drop your site output folder here」框框。
4. 等幾秒顯示 **Published**，打開 https://voluble-kelpie-0dd6f6.netlify.app 確認。

### 方法 B：連結 GitHub（之後 push 就會自動更新）
1. 網站的 **Site configuration → Build & deploy → Continuous deployment → Link repository**，選這個 repo 和要部署的分支。
2. Repo 根目錄的 `netlify.toml` 已經設好：Base directory `scam-guard/website`、不需要建置指令。直接按 Deploy。

> 如果以後換了網址（例如綁自己的網域），要同時改：`extension/manifest.json` 的 `homepage_url`、`externally_connectable.matches`、`site-bridge.js` 那組 `matches`，和 `website/js/config.js` 的 `SITE_ORIGIN`，然後跑 `build.sh` 和測試、重新部署。

## 安裝擴充功能

**手動安裝（現在就能用）**：網站「擴充功能連線」頁下載 zip → 解壓縮 → `chrome://extensions` 打開開發人員模式 → 載入未封裝項目 → 在授權頁按同意。

**上架 Chrome 線上應用程式商店（之後變一鍵安裝）**：
1. https://chrome.google.com/webstore/devconsole 註冊開發者（一次性 5 美元）。
2. 上傳 `website/password-gatekeeper-extension.zip`，填寫說明、截圖、隱私權政策（可以直接用網站「安全設定 → 隱私承諾」的內容）。
3. 審核通過後，把商店網址填進 `website/js/config.js` 的 `CHROME_STORE_URL`，重新部署網站。

## 隱私原則
- 不監聽按鍵、不讀取密碼欄位內容、不保存或傳送密碼。
- 不保存 Gmail 郵件正文、主旨或存取權杖；Gmail 只要求唯讀權限，權杖只放在記憶體，關閉分頁就消失，也可以按「中斷連線」立即撤銷。
- 網站沒有後端。唯一的對外連線是向 Google 讀取 Gmail（只用 GET），沒有任何上傳資料的程式碼（`check-config.js` 會檢查）。
- 擴充功能只對《密碼守門員》網站本身有注入權限（`host_permissions`），用來在剛安裝時通知已開著的網站分頁。
- 擴充功能在使用者於授權頁按同意之前不會運作，可隨時撤回。
