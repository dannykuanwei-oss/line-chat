// 《防詐守門員》網站設定
// 網站放在 GitHub Pages：SITE_URL 加上「*」必須和擴充功能 manifest.json 裡 externally_connectable.matches 一致
// （tests/check-config.js 會自動檢查）。
window.MMG_CONFIG = {
  SITE_ORIGIN: "https://dannykuanwei-oss.github.io",
  SITE_URL: "https://dannykuanwei-oss.github.io/line-chat/",

  // 上架 Chrome 線上應用程式商店後填入商店網址，安裝頁就會改成一鍵安裝。
  CHROME_STORE_URL: "",

  // 上架 Microsoft Edge 附加元件商店（免費）後填入網址，用 Edge 的人就能一鍵安裝。
  // 範例："https://microsoftedge.microsoft.com/addons/detail/xxxxxxxx"
  EDGE_STORE_URL: "",

  // Google OAuth 用戶端 ID（「網頁應用程式」類型），用來連結 Gmail。
  // 留空 = 網站會明確顯示「尚未設定」，只提供手動貼上掃描。設定方法見 scam-guard/README.md。
  // 範例："1234567890-abcdefg.apps.googleusercontent.com"
  GOOGLE_CLIENT_ID: "",

  // 網站是否顯示擴充功能相關的頁面與按鈕（設定精靈、擴充功能連線、白名單、警報中心、下載）。
  // true = 顯示；false = 全部藏起來。
  EXTENSION_ENABLED: true,

  // 擴充功能的最低相容版本（低於這個版本要請使用者更新）
  EXTENSION_MIN_VERSION: "2.0.0",
};
