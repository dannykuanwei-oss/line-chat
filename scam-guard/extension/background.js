// 安裝後打開「授權同意」頁面。使用者按下同意之前，擴充功能不會做任何事。
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason !== "install") return;
  await chrome.storage.local.set({ consent: false, enabled: true, trusted: [] });
  chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
});
