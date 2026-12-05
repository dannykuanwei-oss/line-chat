const $ = (id) => document.getElementById(id);
const LABEL = { high: ["⛔ 高風險", "high"], medium: ["⚠️ 有可疑之處", "medium"], low: ["🔒 未發現明顯異常", "low"] };

async function render() {
  const s = await chrome.storage.local.get({ consent: false, enabled: true, trusted: [] });
  $("noConsent").hidden = s.consent;
  $("main").hidden = !s.consent;
  if (!s.consent) return;

  $("enabled").checked = s.enabled;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const site = $("site");
  if (tab && /^https?:/.test(tab.url || "")) {
    const host = new URL(tab.url).hostname;
    const r = ScamGuardRisk.assess(tab.url, { trusted: s.trusted });
    const trusted = ScamGuardRisk.isTrusted(host, s.trusted);
    site.className = "site " + LABEL[r.level][1];
    site.innerHTML = "";
    const h = document.createElement("div"); h.className = "host"; h.textContent = host;
    const l = document.createElement("div"); l.textContent = trusted ? "✅ 你已信任這個網站" : LABEL[r.level][0];
    site.append(h, l);
    for (const reason of r.reasons) {
      const d = document.createElement("div"); d.className = "reason"; d.textContent = "• " + reason; site.append(d);
    }
  } else {
    site.className = "site"; site.textContent = "這個頁面不需要檢查。";
  }

  const list = $("trusted");
  list.innerHTML = "";
  if (!s.trusted.length) {
    const li = document.createElement("li"); li.className = "empty"; li.textContent = "還沒有"; list.append(li);
  }
  for (const d of s.trusted) {
    const li = document.createElement("li");
    const span = document.createElement("span"); span.textContent = d;
    const btn = document.createElement("button"); btn.textContent = "移除"; btn.className = "link";
    btn.onclick = async () => {
      await chrome.storage.local.set({ trusted: s.trusted.filter((x) => x !== d) });
      render();
    };
    li.append(span, btn); list.append(li);
  }
}

$("enabled").addEventListener("change", (e) => chrome.storage.local.set({ enabled: e.target.checked }));
$("openWelcome").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") }));
$("openSite").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getManifest().homepage_url }));
$("revoke").addEventListener("click", async () => {
  if (!confirm("確定要撤回授權嗎？撤回後將不再提醒。")) return;
  await chrome.storage.local.set({ consent: false });
  render();
});

render();
