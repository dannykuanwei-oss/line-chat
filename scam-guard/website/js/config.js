// 《密碼守門員》網站設定
// SITE_ORIGIN 必須和擴充功能 manifest.json 裡 externally_connectable.matches 一致
// （tests/check-config.js 會自動檢查）。
window.MMG_CONFIG = {
  SITE_ORIGIN: "https://voluble-kelpie-0dd6f6.netlify.app",

  // 上架 Chrome 線上應用程式商店後填入商店網址，安裝頁就會改成一鍵安裝。
  CHROME_STORE_URL: "",

  // 擴充功能的最低相容版本（低於這個版本要請使用者更新）
  EXTENSION_MIN_VERSION: "2.0.0",
};
