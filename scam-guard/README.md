# 防詐密碼守衛 🛡️

Chrome / Edge 擴充功能：在網頁上點進**密碼欄位**時跳出提醒，請使用者確認網址，並偵測可疑的釣魚網站。

## 資料夾
```
scam-guard/
├── extension/        擴充功能本體（Manifest V3）
│   ├── manifest.json
│   ├── background.js 安裝後打開授權頁
│   ├── welcome.*     授權同意頁（沒同意就不會運作）
│   ├── content.js    偵測密碼欄位 → 跳出提醒
│   ├── risk.js       網址風險判斷（品牌冒充、非 https、IP、可疑結尾…）
│   └── popup.*       右上角小視窗：目前網站風險、開關、信任清單、撤回授權
├── website/          安裝網站（靜態網頁）
└── build.sh          把 extension 打包成 website/scam-guard.zip
```

## 隱私原則
- 只在「點進密碼欄位」時觸發，**不監聽按鍵、不讀取欄位內容**
- 不傳送任何資料到外部，所有判斷在使用者電腦上完成

## 自己測試
1. Chrome 打開 `chrome://extensions` → 開啟「開發人員模式」
2. 「載入未封裝項目」→ 選 `scam-guard/extension` 資料夾
3. 授權頁按同意，然後隨便找一個登入頁點密碼欄位

## 網站部署（Render 免費 Static Site）
New → Static Site → 選這個 repo：
- Build Command：`bash scam-guard/build.sh`
- Publish Directory：`scam-guard/website`

## 上架 Chrome 線上應用程式商店（讓網站變成一鍵安裝）
1. 執行 `bash build.sh`，拿 `website/scam-guard.zip`
2. 到 https://chrome.google.com/webstore/devconsole 註冊開發者（一次性 5 美元）並上傳 zip
3. 審核通過後，把商店網址填進 `website/index.html` 的 `CHROME_STORE_URL`
   → 網站按鈕就會變成「加到 Chrome」一鍵安裝
