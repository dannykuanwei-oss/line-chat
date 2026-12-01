// 與《密碼守門員》擴充功能連線
// 流程：擴充功能的 site-bridge.js 會在本網站的 <html> 上寫入 data-mmg-ext-id，
// 網站讀到 ID 後用 chrome.runtime.sendMessage(ID, 訊息) 溝通，
// 擴充功能用 chrome.runtime.onMessageExternal 接收，並檢查來源是不是本網站。
window.Ext = (() => {
  let extId = null;
  let status = { state: "checking" };
  const listeners = new Set();

  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isChromium = !!(window.chrome) && /Chrome|Chromium|Edg\//.test(navigator.userAgent);

  function readId() { return document.documentElement.getAttribute("data-mmg-ext-id"); }

  function waitForId(timeout = 1500) {
    return new Promise((resolve) => {
      const id = readId();
      if (id) return resolve(id);
      const done = () => { clearTimeout(t); window.removeEventListener("mmg-extension-ready", onReady); resolve(readId()); };
      const onReady = () => done();
      const t = setTimeout(done, timeout);
      window.addEventListener("mmg-extension-ready", onReady);
    });
  }

  function send(msg, timeout = 4000) {
    return new Promise((resolve, reject) => {
      if (!extId) return reject(new Error("NOT_CONNECTED"));
      if (!(window.chrome && chrome.runtime && chrome.runtime.sendMessage)) return reject(new Error("NO_RUNTIME"));
      const timer = setTimeout(() => reject(new Error("TIMEOUT")), timeout);
      try {
        chrome.runtime.sendMessage(extId, msg, (res) => {
          clearTimeout(timer);
          const err = chrome.runtime.lastError;
          if (err) return reject(new Error(err.message || "SEND_FAILED"));
          if (!res) return reject(new Error("NO_RESPONSE"));
          if (!res.ok) return reject(new Error(res.error || "ERROR"));
          resolve(res);
        });
      } catch (e) { clearTimeout(timer); reject(e); }
    });
  }

  function versionLess(a, b) {
    const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
    for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0); }
    return false;
  }

  // 狀態有變才通知，避免背景輪詢時畫面一直重畫
  function setStatus(s) {
    const changed = JSON.stringify(s) !== JSON.stringify(status);
    status = s;
    if (changed) listeners.forEach((fn) => fn(status));
    return status;
  }

  // state: checking | mobile | unsupported | missing | outdated | error | no-consent | disabled | ready
  // silent：背景重新偵測時不要先顯示「偵測中」
  async function connect({ silent = false } = {}) {
    if (!silent) setStatus({ state: "checking" });
    if (isMobile) return setStatus({ state: "mobile" });
    if (!isChromium) return setStatus({ state: "unsupported" });
    extId = await waitForId(silent ? 300 : 1500);
    if (!extId) return setStatus({ state: "missing" });
    try {
      const r = await send({ type: "ping" });
      const base = { id: extId, version: r.version, trustedCount: r.trustedCount, alertCount: r.alertCount, consent: r.consent, enabled: r.enabled };
      if (versionLess(r.version, MMG_CONFIG.EXTENSION_MIN_VERSION)) return setStatus({ ...base, state: "outdated" });
      if (!r.consent) return setStatus({ ...base, state: "no-consent" });
      if (!r.enabled) return setStatus({ ...base, state: "disabled" });
      return setStatus({ ...base, state: "ready" });
    } catch (e) {
      return setStatus({ state: "error", id: extId, error: e.message });
    }
  }

  // 能不能讀寫白名單、警報、設定（安裝了且版本夠新即可；不需要提醒是開的）
  function canTalk() { return ["ready", "disabled", "no-consent"].includes(status.state); }

  return {
    connect, send, canTalk,
    get status() { return status; },
    onChange(fn) { listeners.add(fn); },
  };
})();
