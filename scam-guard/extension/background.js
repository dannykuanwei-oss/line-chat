// 《防詐守門員》背景程式
// 1. 安裝後打開授權頁（使用者同意前不運作）
// 2. 接收網站訊息（onMessageExternal）：只接受 manifest 裡 externally_connectable 列出的來源
// 3. 記錄密碼提醒事件（只存網域、風險等級、理由、使用者的選擇；絕不存密碼）
importScripts("risk.js");

const DEFAULTS = { consent: false, enabled: true, mode: "always", recordAlerts: true, trusted: [], alerts: [] };
const MAX_ALERTS = 200;
const MAX_TRUSTED = 500;

chrome.runtime.onInstalled.addListener(async (details) => {
  const cur = await chrome.storage.local.get(null);
  const fill = {};
  for (const [k, v] of Object.entries(DEFAULTS)) if (!(k in cur)) fill[k] = v;
  await chrome.storage.local.set(fill);
  // 網站分頁如果已經開著，馬上通知它「擴充功能裝好了」，使用者不用重新整理
  await injectBridge();
  if (details.reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
  }
});

// 對已經開著的網站分頁補注入 site-bridge.js（剛安裝 / 更新時，Chrome 不會自動注入到舊分頁）
async function injectBridge() {
  const patterns = chrome.runtime.getManifest().externally_connectable?.matches || [];
  try {
    const tabs = await chrome.tabs.query({ url: patterns });
    await Promise.all(tabs.map((t) =>
      chrome.scripting.executeScript({ target: { tabId: t.id }, files: ["site-bridge.js"] }).catch(() => {})
    ));
    return tabs.length;
  } catch { return 0; }
}

function get() { return chrome.storage.local.get(DEFAULTS); }

// 允許來源 = manifest 的 externally_connectable.matches（唯一的設定來源，避免網站與擴充功能不一致）
const ALLOWED = (chrome.runtime.getManifest().externally_connectable?.matches || []).map((p) => {
  const m = p.match(/^(https?):\/\/([^/]+)\//);
  return m ? { protocol: m[1] + ":", host: m[2] } : null;
}).filter(Boolean);

function originAllowed(origin) {
  try {
    const u = new URL(origin);
    return ALLOWED.some((a) => a.protocol === u.protocol && a.host === u.hostname);
  } catch { return false; }
}

function publicSettings(s) {
  return { enabled: s.enabled, mode: s.mode, recordAlerts: s.recordAlerts };
}

async function handleExternal(msg, sender) {
  const s = await get();
  switch (msg && msg.type) {
    case "ping":
      return { version: chrome.runtime.getManifest().version, consent: s.consent, enabled: s.enabled, trustedCount: s.trusted.length, alertCount: s.alerts.length };

    case "getSettings":
      return { consent: s.consent, settings: publicSettings(s) };

    case "setSettings": {
      const p = msg.settings || {};
      const upd = {};
      if ("enabled" in p) { if (typeof p.enabled !== "boolean") throw new Error("BAD_VALUE"); upd.enabled = p.enabled; }
      if ("recordAlerts" in p) { if (typeof p.recordAlerts !== "boolean") throw new Error("BAD_VALUE"); upd.recordAlerts = p.recordAlerts; }
      if ("mode" in p) { if (!["always", "risky"].includes(p.mode)) throw new Error("BAD_VALUE"); upd.mode = p.mode; }
      await chrome.storage.local.set(upd);
      return { settings: publicSettings({ ...s, ...upd }) };
    }

    case "getTrusted":
      return { trusted: s.trusted };

    case "addTrusted": {
      const host = ScamGuardRisk.normalizeHost(msg.host);
      if (!host) throw new Error("BAD_HOST");
      if (s.trusted.length >= MAX_TRUSTED) throw new Error("TOO_MANY");
      if (!s.trusted.includes(host)) s.trusted.push(host);
      await chrome.storage.local.set({ trusted: s.trusted });
      return { trusted: s.trusted, host };
    }

    case "removeTrusted": {
      const trusted = s.trusted.filter((d) => d !== msg.host);
      await chrome.storage.local.set({ trusted });
      return { trusted };
    }

    case "getAlerts":
      return { alerts: s.alerts };

    case "clearAlerts":
      await chrome.storage.local.set({ alerts: [] });
      return { alerts: [] };

    case "openWelcome":
      // 記住是哪個網站分頁打開的，授權完成後可以一鍵回去
      await chrome.storage.session.set({ returnTabId: sender.tab?.id ?? null });
      await chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
      return {};

    default:
      throw new Error("UNKNOWN_TYPE");
  }
}

chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  if (!sender.origin || !originAllowed(sender.origin)) {
    sendResponse({ ok: false, error: "ORIGIN_NOT_ALLOWED" });
    return false;
  }
  handleExternal(msg, sender).then(
    (res) => sendResponse({ ok: true, ...res }),
    (err) => sendResponse({ ok: false, error: String(err && err.message || err) })
  );
  return true; // 非同步回覆
});

// 來自自己的 content script：記錄提醒事件
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg || msg.type !== "recordAlert") return false;
  (async () => {
    const s = await get();
    if (!s.recordAlerts) return sendResponse({ ok: true, skipped: true });
    const a = msg.alert || {};
    const alert = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      time: new Date().toISOString(),
      host: String(a.host || "").slice(0, 253),
      protocol: a.protocol === "http:" ? "http:" : "https:",
      level: ["high", "medium", "low"].includes(a.level) ? a.level : "medium",
      reasons: Array.isArray(a.reasons) ? a.reasons.slice(0, 10).map((r) => String(r).slice(0, 200)) : [],
      action: ["leave", "continue", "trust"].includes(a.action) ? a.action : "unknown",
    };
    const alerts = [alert, ...s.alerts].slice(0, MAX_ALERTS);
    await chrome.storage.local.set({ alerts });
    sendResponse({ ok: true });
  })();
  return true;
});
