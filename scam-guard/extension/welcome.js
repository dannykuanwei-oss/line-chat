const agree = document.getElementById("agree");
const ok = document.getElementById("ok");
const done = document.getElementById("done");

chrome.storage.local.get({ consent: false }, (s) => {
  if (s.consent) { agree.checked = true; showDone(); }
});

agree.addEventListener("change", () => { ok.disabled = !agree.checked; });
ok.addEventListener("click", async () => {
  await chrome.storage.local.set({ consent: true, consentAt: new Date().toISOString(), enabled: true });
  showDone();
});

function showDone() {
  ok.disabled = true;
  ok.textContent = "已啟用";
  done.hidden = false;
}

// 回到網站：如果是從網站打開的，就切回那個分頁並關掉授權頁；否則開新分頁
document.getElementById("back").addEventListener("click", async () => {
  const { returnTabId } = await chrome.storage.session.get("returnTabId");
  if (returnTabId != null) {
    try {
      const tab = await chrome.tabs.update(returnTabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      window.close();
      return;
    } catch { /* 分頁已經關掉了 */ }
  }
  chrome.tabs.create({ url: chrome.runtime.getManifest().homepage_url + "#/setup" });
});
