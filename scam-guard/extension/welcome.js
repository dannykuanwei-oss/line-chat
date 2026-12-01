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

document.getElementById("siteLink").href = chrome.runtime.getManifest().homepage_url;
