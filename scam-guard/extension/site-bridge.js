// 只在《密碼守門員》網站上執行：告訴網站「擴充功能已安裝」以及擴充功能的 ID，
// 網站才能用 chrome.runtime.sendMessage(ID, ...) 跟擴充功能溝通。
// 這裡不傳任何使用者資料，只有 ID 和版本號。
(function () {
  const el = document.documentElement;
  el.setAttribute("data-mmg-ext-id", chrome.runtime.id);
  el.setAttribute("data-mmg-ext-version", chrome.runtime.getManifest().version);
  window.dispatchEvent(new CustomEvent("mmg-extension-ready"));
})();
