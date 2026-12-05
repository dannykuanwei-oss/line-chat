// 當使用者「點進密碼欄位」時跳出提醒。
// 隱私原則：不監聽按鍵、不讀取欄位內容、不傳送任何資料到外部。
(function () {
  const HOST = location.hostname.toLowerCase();
  let shownThisPage = false; // 同一個頁面只提醒一次
  let overlayOpen = false;

  function getSettings() {
    return new Promise((resolve) =>
      chrome.storage.local.get({ consent: false, enabled: true, mode: "always", trusted: [] }, resolve)
    );
  }

  function isPasswordField(el) {
    return el instanceof HTMLInputElement && el.type === "password";
  }

  // 找出真正被點到的欄位：密碼框藏在網頁元件（shadow DOM）裡時，e.target 只會是外面那層
  function fieldFrom(e) {
    const t = (e.composedPath && e.composedPath()[0]) || e.target;
    return isPasswordField(t) ? t : null;
  }
  // 目前游標所在的欄位（會一層一層找進網頁元件裡）
  function deepActive() {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }

  document.addEventListener("focusin", (e) => { const f = fieldFrom(e); if (f) maybeWarn(f); }, true);
  // 有些網站（例如 Google 登入）一打開就自動把游標放進密碼框，那時擴充功能還沒準備好，
  // 所以載入後先檢查一次；也處理使用者直接點已經有游標的密碼框
  if (isPasswordField(deepActive())) maybeWarn(deepActive());
  document.addEventListener("pointerdown", (e) => { const f = fieldFrom(e); if (f && f === deepActive()) maybeWarn(f); }, true);

  async function maybeWarn(field) {
    if (shownThisPage || overlayOpen) return;
    const s = await getSettings();
    if (!s.consent || !s.enabled) return;
    if (ScamGuardRisk.isTrusted(HOST, s.trusted)) return;
    const result = ScamGuardRisk.assess(location.href, { trusted: s.trusted });
    // 「只在可疑時提醒」模式：低風險就不打擾
    if (s.mode === "risky" && result.level === "low") return;
    if (shownThisPage || overlayOpen) return;
    shownThisPage = true;
    field.blur(); // 先讓使用者看完提醒再輸入
    showWarning(result, field);
  }

  function showWarning(result, field) {
    overlayOpen = true;
    const host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;";
    const root = host.attachShadow({ mode: "closed" });

    const theme = {
      high:   { color: "#c62828", bg: "#fdecea", icon: "⛔", title: "危險！這很可能是詐騙網站" },
      medium: { color: "#b26a00", bg: "#fff4e5", icon: "⚠️", title: "注意！這個網站有可疑的地方" },
      low:    { color: "#16804a", bg: "#e8f5ee", icon: "🔒", title: "輸入密碼前，請先確認網址" },
    }[result.level];

    const reasonsHtml = result.reasons.length
      ? `<ul>${result.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>`
      : `<p class="muted">沒有發現明顯異常，但詐騙網站常常做得跟真的一模一樣。</p>`;

    root.innerHTML = `
      <style>
        * { box-sizing: border-box; font-family: system-ui, "Noto Sans TC", "Microsoft JhengHei", sans-serif; }
        .backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.55); display: flex; align-items: center; justify-content: center; padding: 16px; }
        .card { background: #fff; color: #1d1d1f; width: 100%; max-width: 440px; border-radius: 16px; overflow: hidden; box-shadow: 0 20px 60px rgba(0,0,0,.35); }
        .head { background: ${theme.bg}; color: ${theme.color}; padding: 18px 20px; font-size: 19px; font-weight: 700; display: flex; gap: 10px; align-items: center; }
        .body { padding: 16px 20px 4px; font-size: 15px; line-height: 1.6; }
        .url { background: #f3f3f5; border-radius: 8px; padding: 8px 10px; font-family: ui-monospace, monospace; font-size: 15px; word-break: break-all; margin: 6px 0 12px; }
        .url b { color: ${theme.color}; }
        ul { margin: 0 0 12px; padding-left: 20px; }
        li { margin-bottom: 4px; }
        .muted { color: #666; margin: 0 0 12px; }
        .tips { background: #f7f7f9; border-radius: 8px; padding: 10px 12px; font-size: 14px; color: #444; }
        .btns { display: flex; flex-direction: column; gap: 8px; padding: 16px 20px 20px; }
        button { font-size: 15px; padding: 12px; border-radius: 10px; border: 0; cursor: pointer; font-weight: 600; }
        .leave { background: ${theme.color}; color: #fff; }
        .cont { background: #ececf0; color: #1d1d1f; }
        .trust { background: transparent; color: #555; font-weight: 500; text-decoration: underline; padding: 6px; }
      </style>
      <div class="backdrop" role="dialog" aria-modal="true">
        <div class="card">
          <div class="head"><span>${theme.icon}</span><span>${theme.title}</span></div>
          <div class="body">
            <div>你正要在這個網站輸入密碼：</div>
            <div class="url">${escapeHtml(location.protocol)}//<b>${escapeHtml(HOST)}</b></div>
            ${reasonsHtml}
            <div class="tips">💡 不確定的話：關掉這頁，自己打開官方 App 或手動輸入官方網址。<br>銀行、LINE、政府機關<b>不會</b>用簡訊或私訊叫你登入。</div>
          </div>
          <div class="btns">
            <button class="leave">離開這個網站</button>
            <button class="cont">我確認網址正確，繼續輸入</button>
            ${result.level === "low" ? `<button class="trust">信任 ${escapeHtml(HOST)}，以後不再提醒</button>` : ""}
          </div>
        </div>
      </div>`;

    const close = (action) => {
      host.remove(); overlayOpen = false;
      // 只記錄網域、風險和使用者的選擇，不記錄完整網址和任何輸入內容
      try {
        chrome.runtime.sendMessage({ type: "recordAlert", alert: { host: HOST, protocol: location.protocol, level: result.level, reasons: result.reasons, action } });
      } catch (_) { /* 擴充功能更新中時可能失敗，忽略 */ }
    };
    root.querySelector(".leave").onclick = () => {
      close("leave");
      if (history.length > 1) history.back(); else location.href = "about:blank";
    };
    root.querySelector(".cont").onclick = () => { close("continue"); field.focus(); };
    const trustBtn = root.querySelector(".trust");
    if (trustBtn) trustBtn.onclick = async () => {
      const s = await getSettings();
      if (!s.trusted.includes(HOST)) s.trusted.push(HOST);
      await chrome.storage.local.set({ trusted: s.trusted });
      close("trust"); field.focus();
    };

    (document.body || document.documentElement).appendChild(host);
    root.querySelector(".leave").focus();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
})();
