// 《防詐守門員》網站主程式
(() => {
  const R = window.ScamGuardRisk;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const LEVEL = {
    high: { label: "高風險", head: "⛔ 高風險：很可能是詐騙", advice: "不要點這個連結，更不要輸入密碼、信用卡或驗證碼。若已輸入，請立刻改密碼並撥 165。" },
    medium: { label: "可疑", head: "⚠️ 可疑：有值得注意的地方", advice: "先不要輸入任何資料。請自己打開官方 App，或手動輸入官方網址確認。" },
    low: { label: "未發現異常", head: "🔒 未發現明顯異常", advice: "沒有找到可疑特徵，但詐騙網站可能做得跟真的一樣。輸入密碼前，仍請確認網址是你熟悉的官方網址。" },
  };
  const fmtTime = (iso) => { try { return new Date(iso).toLocaleString("zh-TW", { hour12: false }); } catch { return iso; } };
  const pill = (level) => `<span class="pill pill-${esc(level)}">${esc(LEVEL[level]?.label || level)}</span>`;

  let toastTimer;
  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  // 頁面內的確認視窗（取代瀏覽器的 confirm，在任何環境都能用）
  function ask(message, okText = "確定") {
    return new Promise((resolve) => {
      const box = $("ask"), prev = document.activeElement;
      $("askMsg").textContent = message;
      $("askOk").textContent = okText;
      box.hidden = false;
      $("askCancel").focus();
      const done = (v) => {
        box.hidden = true;
        $("askOk").onclick = $("askCancel").onclick = box.onkeydown = null;
        prev && prev.focus && prev.focus();
        resolve(v);
      };
      $("askOk").onclick = () => done(true);
      $("askCancel").onclick = () => done(false);
      box.onkeydown = (e) => { if (e.key === "Escape") done(false); };
    });
  }

  // 下載檔案：在 claude.ai 的網頁裡要透過 downloads 功能；一般網站（Netlify）用普通下載連結
  let downloadsNs = null;
  if (window.claude && typeof window.claude.use === "function") {
    window.claude.use("downloads").then((ns) => { downloadsNs = ns; }, () => {});
  }
  const DL_ERR = { declined: "已取消下載", host_unavailable: "這個 App 無法存檔，請用瀏覽器或電腦打開這個網站再下載", rate_limited: "請稍等一下再按一次" };
  async function saveFile(filename, data) {
    if (downloadsNs) {
      try { await downloadsNs.save({ filename, data }); toast(`已下載 ${filename}`); }
      catch (e) { toast(DL_ERR[e && e.code] || "這裡無法下載檔案，請用電腦的瀏覽器打開網站再試"); }
      return;
    }
    const a = document.createElement("a");
    a.href = typeof data === "string" ? data : URL.createObjectURL(data);
    a.download = filename;
    a.dataset.direct = "1"; // 程式自己建立的下載連結，不要再被下面的攔截器處理
    document.body.append(a); a.click(); a.remove();
    if (typeof data !== "string") setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(`已下載 ${filename}`);
  }
  async function downloadLink(href) {
    const name = href.split("/").pop();
    if (!downloadsNs) return saveFile(name, href); // 一般網站：瀏覽器直接下載
    try {
      // claude.ai 版：檔案以 base64 文字存放（同名加 .txt），讀回來還原成原本的檔案
      const res = await fetch(href + ".txt");
      if (!res.ok) throw new Error();
      const bin = atob((await res.text()).trim());
      await saveFile(name, Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    } catch { toast("下載失敗，請重新整理再試"); }
  }

  // 安裝前先確認隱私權：同意過一次就不再問
  function privacyGate() {
    if (Store.privacyAccepted) return Promise.resolve(true);
    return new Promise((resolve) => {
      const box = $("privacy"), agree = $("privacyAgree"), ok = $("privacyOk");
      agree.checked = false; ok.disabled = true; box.hidden = false;
      agree.focus();
      agree.onchange = () => { ok.disabled = !agree.checked; };
      const done = (v) => {
        box.hidden = true;
        ok.onclick = $("privacyCancel").onclick = box.onkeydown = agree.onchange = null;
        if (v) Store.setPrivacyAccepted(true);
        resolve(v);
      };
      ok.onclick = () => done(true);
      $("privacyCancel").onclick = () => done(false);
      box.onkeydown = (e) => { if (e.key === "Escape") done(false); };
    });
  }

  // 依照瀏覽器挑商店：Edge 用 Edge 附加元件商店，Chrome 用 Chrome 線上應用程式商店；沒有就回傳 null（手動安裝）
  function storeInfo() {
    const isEdge = /Edg\//.test(navigator.userAgent);
    if (isEdge && MMG_CONFIG.EDGE_STORE_URL) return { url: MMG_CONFIG.EDGE_STORE_URL, name: "Edge 附加元件商店", add: "取得" };
    if (!isEdge && MMG_CONFIG.CHROME_STORE_URL) return { url: MMG_CONFIG.CHROME_STORE_URL, name: "Chrome 線上應用程式商店", add: "加到 Chrome" };
    if (isEdge && MMG_CONFIG.CHROME_STORE_URL) return { url: MMG_CONFIG.CHROME_STORE_URL, name: "Chrome 線上應用程式商店", add: "加到 Chrome" };
    return null;
  }

  // 所有「下載擴充功能」與「前往商店」按鈕：先確認隱私權，同意後才自動下載／前往
  document.addEventListener("click", async (e) => {
    const a = e.target.closest('a[download][href$=".zip"], a[data-store]');
    if (!a || a.dataset.direct) return;
    e.preventDefault();
    if (!(await privacyGate())) { toast("已取消安裝"); return; }
    if (a.hasAttribute("data-store")) {
      window.open(a.href, "_blank", "noopener");
      toast(`在商店頁按「${(storeInfo() || { add: "加到 Chrome" }).add}」就完成了`);
    } else {
      await downloadLink(a.getAttribute("href"));
      toast("下載好了！接著照畫面上的步驟把它加到 Chrome");
    }
  });

  const ERR = {
    NOT_CONNECTED: "尚未連接擴充功能", NO_RUNTIME: "這個瀏覽器無法和擴充功能通訊", TIMEOUT: "擴充功能沒有回應，請重新整理頁面",
    BAD_HOST: "網域格式不正確",
    NOT_CONFIGURED: "網站還沒設定 Google 登入（OAuth 用戶端 ID）", GIS_LOAD_FAILED: "無法載入 Google 登入，請確認網路，或廣告封鎖程式是否擋住了 accounts.google.com",
    popup_closed: "你關閉了 Google 登入視窗", popup_failed_to_open: "瀏覽器擋住了 Google 登入視窗，請允許這個網站開啟彈出式視窗", access_denied: "你沒有同意 Google 授權",
    SCOPE_DENIED: "需要勾選「查看你的電子郵件」權限才能掃描郵件，請重新連結並勾選", TOKEN_EXPIRED: "Gmail 連線已過期，請重新連結", GMAIL_NOT_CONNECTED: "尚未連結 Gmail",
    RATE_LIMITED: "Gmail 暫時限制讀取次數，請稍後再試", GMAIL_HTTP_403: "Google 拒絕存取。如果網站的 Google 登入還在「測試」階段，你的帳號需要先被加入測試使用者名單", TOO_MANY: "白名單已滿（最多 500 個）", ORIGIN_NOT_ALLOWED: "擴充功能拒絕了這個網站的連線（來源不符）",
  };
  const errText = (e) => ERR[e && e.message] || ("發生錯誤：" + (e && e.message || e));

  // ---------- 安裝到手機（PWA）----------
  let installPrompt = null;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isPhone = isIOS || /Android|Mobile/i.test(navigator.userAgent);
  const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  function renderInstall() {
    const where = isPhone ? "手機" : "電腦";
    let html = null;
    if (isStandalone()) html = null;
    else if (installPrompt) html = `<p>按一下就會出現在${where}桌面，像 App 一樣打開，沒有網路也能用。</p><button class="btn" data-install>一鍵安裝到${where}</button>`;
    else if (isIOS) html = `<p>iPhone 和 iPad 不允許網站一鍵安裝，只要兩步：<br>① 用 <b>Safari</b> 打開這個網站，按下方的「<b>分享</b>」按鈕（方框加向上箭頭）<br>② 往下滑，按「<b>加入主畫面</b>」→「新增」</p>`;
    else if (isPhone) html = `<p>用 <b>Chrome</b> 打開這個網站，按右上角「<b>⋮</b>」→「<b>安裝應用程式</b>」或「<b>加到主畫面</b>」。</p>`;
    ["dInstall", "sInstall"].forEach((id) => {
      const box = $(id);
      if (!html) { box.hidden = true; return; }
      box.innerHTML = `<h2>📱 把防詐守門員裝到${where}</h2>${html}`;
      box.hidden = false;
    });
  }
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; renderInstall(); });
  window.addEventListener("appinstalled", () => { installPrompt = null; toast("已安裝！可以從桌面的圖示打開"); renderInstall(); });
  document.addEventListener("click", async (e) => {
    if (!e.target.closest("[data-install]") || !installPrompt) return;
    const p = installPrompt;
    installPrompt = null;
    try {
      await p.prompt();
      const choice = await p.userChoice;
      if (choice.outcome !== "accepted") toast("已取消安裝");
    } catch { toast("無法安裝，請用瀏覽器選單的「加到主畫面」"); }
    renderInstall();
  });
  // 離線也能打開（只在正式網站與本機測試啟用）
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* 不支援的環境就當一般網頁 */ });
  }

  // ---------- 路由 ----------
  const EXT_ON = MMG_CONFIG.EXTENSION_ENABLED !== false;
  const EXT_PAGES = ["setup", "extension", "alerts"];
  const PAGES = ["setup", "dashboard", "check", "gmail", "extension", "whitelist", "alerts", "records", "settings"].filter((p) => EXT_ON || !EXT_PAGES.includes(p));
  // 關閉擴充功能時：把相關頁面、選單和按鈕都藏起來
  if (!EXT_ON) {
    document.querySelectorAll("[data-ext]").forEach((el) => { el.hidden = true; });
    EXT_PAGES.forEach((p) => { $("page-" + p).hidden = true; });
  }
  const renderers = {};
  let current = null;

  function route() {
    const name = (location.hash.match(/^#\/(\w+)/) || [])[1];
    const page = PAGES.includes(name) ? name : "dashboard";
    current = page;
    PAGES.forEach((p) => { $("page-" + p).hidden = p !== page; });
    if (!EXT_ON && EXT_PAGES.includes(name)) history.replaceState(null, "", "#/dashboard");
    document.querySelectorAll(".sidebar a[data-page]").forEach((a) => {
      a.classList.toggle("active", a.dataset.page === page);
      if (a.dataset.page === page) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    closeMenu();
    const title = document.querySelector(`.sidebar a[data-page="${page}"]`).textContent.trim();
    document.title = page === "dashboard" ? "防詐守門員" : `${title.replace(/^\S+\s*/, "") || title} - 防詐守門員`;
    renderers[page] && renderers[page]();
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", () => { route(); $("main").focus({ preventScroll: true }); });

  // 手機選單
  function openMenu() { $("sidebar").classList.add("open"); $("scrim").hidden = false; $("menuBtn").setAttribute("aria-expanded", "true"); }
  function closeMenu() { $("sidebar").classList.remove("open"); $("scrim").hidden = true; $("menuBtn").setAttribute("aria-expanded", "false"); }
  $("menuBtn").addEventListener("click", () => ($("sidebar").classList.contains("open") ? closeMenu() : openMenu()));
  $("scrim").addEventListener("click", closeMenu);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });

  // ---------- 擴充功能狀態 ----------
  const STATE_TEXT = {
    checking: ["偵測中…", "pill-muted"], mobile: ["行動裝置", "pill-muted"], unsupported: ["瀏覽器不支援", "pill-muted"],
    missing: ["未安裝擴充功能", "pill-medium"], outdated: ["擴充功能需更新", "pill-medium"], error: ["連線失敗", "pill-high"],
    "no-consent": ["尚未授權", "pill-medium"], disabled: ["提醒已關閉", "pill-medium"], ready: ["保護中", "pill-low"],
  };
  Ext.onChange((s) => {
    const [txt, cls] = STATE_TEXT[s.state] || ["未知", "pill-muted"];
    const tp = $("topStatus"); tp.textContent = txt; tp.className = "pill " + cls;
    updateSetupBadge();
    if (s.state !== "checking") { updateAlertBadge(); if (Ext.canTalk()) getTrustedSafe(); renderers[current] && renderers[current](); }
  });

  GmailApi.onChange(() => { renderers[current] && renderers[current](); });

  async function connectGmail(btn) {
    if (btn) btn.disabled = true;
    try { const email = await GmailApi.connect(); toast(`已連結 Gmail：${email}`); }
    catch (e) { toast(errText(e)); }
    finally { if (btn) btn.disabled = false; }
  }

  function setupDone() { return Ext.status.state === "ready"; }
  function updateSetupBadge() {
    const s = Ext.status.state;
    const b = $("navSetupBadge");
    b.hidden = setupDone() || ["checking", "mobile", "unsupported"].includes(s);
    b.textContent = "未完成";
  }

  function needExt(container, what) {
    const box = $(container);
    if (Ext.canTalk()) { box.innerHTML = ""; return false; }
    const s = Ext.status.state;
    let msg;
    if (s === "checking") msg = "正在偵測擴充功能…";
    else if (s === "mobile") msg = `手機和平板無法安裝擴充功能，${what}需要在電腦版 Chrome / Edge 上使用。`;
    else if (s === "unsupported") msg = `${what}需要電腦版 Chrome 或 Edge，並安裝《防詐守門員》擴充功能。`;
    else if (s === "outdated") msg = `擴充功能版本太舊，請先更新，才能使用${what}。`;
    else msg = `<b>尚未連接擴充功能。</b>${what}存在擴充功能裡，請先安裝並連線。`;
    box.innerHTML = `<div class="notice notice-warn">${msg} ${s === "checking" ? "" : '<a href="#/extension">前往擴充功能連線 →</a>'}</div>`;
    return true;
  }

  async function fetchAlerts() {
    if (!Ext.canTalk()) return null;
    try { return (await Ext.send({ type: "getAlerts" })).alerts; } catch { return null; }
  }
  function unreadCount(alerts) {
    const seen = Store.alertsSeenAt;
    return (alerts || []).filter((a) => !seen || a.time > seen).length;
  }
  async function updateAlertBadge() {
    const alerts = await fetchAlerts();
    setBadge(unreadCount(alerts));
  }
  function setBadge(n) {
    const b = $("navAlertBadge"); b.hidden = !n; b.textContent = n > 99 ? "99+" : n;
  }

  // ---------- 共用：檢查結果卡片 ----------
  function resultCard(displayUrl, r, extra = {}) {
    const info = extra.info || [];
    const hostHtml = r.host ? esc(displayUrl).replace(esc(r.host), `<b>${esc(r.host)}</b>`) : esc(displayUrl);
    const items = [
      ...r.reasons.map((t) => `<li class="bad">${esc(t)}</li>`),
      ...info.map((t) => `<li class="info">${esc(t)}</li>`),
      ...r.passed.map((t) => `<li class="good">${esc(t)}</li>`),
    ].join("");
    const actions = [];
    if (r.host && !extra.trusted && r.level !== "high") actions.push(`<button class="btn btn-small btn-ghost" data-act="trust" data-host="${esc(r.host)}" data-level="${esc(r.level)}">把 ${esc(r.host)} 加入白名單</button>`);
    if (extra.copy !== false) actions.push(`<button class="btn btn-small btn-ghost" data-act="copy">複製檢查結果</button>`);
    return `<div class="result" data-summary="${esc(`【防詐守門員】${displayUrl}\n結果：${LEVEL[r.level].label}\n${r.reasons.map((x) => "✖ " + x).join("\n")}${r.reasons.length ? "\n" : ""}${r.passed.map((x) => "✔ " + x).join("\n")}`)}">
      <div class="result-head ${esc(r.level)}">${LEVEL[r.level].head}</div>
      <div class="result-body">
        <div class="url-box">${hostHtml}</div>
        <h2>判斷理由</h2>
        <ul class="reasons">${items}</ul>
        <div class="advice">💡 ${esc(LEVEL[r.level].advice)}</div>
        ${actions.length ? `<div class="btn-row">${actions.join("")}</div>` : ""}
      </div></div>`;
  }

  async function trustHost(host, level) {
    if (level === "high" && !(await ask(`${host} 被判斷為「高風險」。\n加入白名單後，在這個網站輸入密碼時就不會再提醒你。\n\n確定要信任它嗎？`, "仍然信任"))) return false;
    try { await addTrusted(host); toast(`已將 ${host} 加入白名單`); return true; }
    catch (e) { toast(errText(e)); return false; }
  }

  // ---------- 白名單：有連上擴充功能就存在擴充功能，沒有就存在網站（localStorage） ----------
  const extWl = () => EXT_ON && Ext.canTalk();
  async function getTrusted() {
    let list = Store.trusted();
    if (extWl()) {
      const fromExt = (await Ext.send({ type: "getTrusted" })).trusted;
      // 之前存在網站的，搬進擴充功能，兩邊用同一份
      for (const h of list.filter((x) => !fromExt.includes(x))) { try { await Ext.send({ type: "addTrusted", host: h }); fromExt.push(h); Store.removeTrusted(h); } catch {} }
      list = fromExt;
    }
    R.setTrusted(list);
    return list;
  }
  async function addTrusted(host) {
    if (extWl()) await Ext.send({ type: "addTrusted", host }); else Store.addTrusted(host);
    return getTrusted();
  }
  async function removeTrusted(host) {
    if (extWl()) await Ext.send({ type: "removeTrusted", host });
    Store.removeTrusted(host);
    return getTrusted();
  }
  R.setTrusted(Store.trusted());

  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    if (b.dataset.act === "trust") {
      b.disabled = true;
      if (await trustHost(b.dataset.host, b.dataset.level)) b.textContent = "✔ 已加入白名單"; else b.disabled = false;
    } else if (b.dataset.act === "copy") {
      const text = b.closest(".result").dataset.summary;
      try { await navigator.clipboard.writeText(text); toast("已複製，可以貼給家人朋友提醒他們"); }
      catch { toast("無法自動複製，請手動選取文字複製"); }
    }
  });

  async function getTrustedSafe() {
    try { return await getTrusted(); } catch { return null; }
  }

  // ---------- 0. 一鍵開始設定 ----------
  let setupPoll = null;
  renderers.setup = () => {
    const s = Ext.status.state;
    const si = storeInfo(), store = si && si.url;
    const installed = ["no-consent", "disabled", "ready", "outdated"].includes(s);
    const step = (id, cls) => { $(id).className = "step " + cls; };

    // 第 1 步：安裝
    let t1, b1 = "";
    $("stepInstallHelp").hidden = true;
    if (s === "checking") { t1 = "正在偵測擴充功能…"; step("stepInstall", "current"); }
    else if (s === "mobile") { t1 = "手機的瀏覽器不支援擴充功能（Apple 和 Google 的限制），所以「輸入密碼前提醒」只能在電腦上使用。手機請用上面的「安裝到手機」，就能隨時檢查網址和郵件。"; step("stepInstall", "blocked"); }
    else if (s === "unsupported") { t1 = "請用電腦版 Google Chrome 或 Microsoft Edge 打開這個網站。"; step("stepInstall", "blocked"); }
    else if (s === "missing") {
      step("stepInstall", "current");
      if (store) { t1 = `按下面的按鈕，在${si.name}按「${si.add}」就裝好了。裝好後這裡會自動打勾。`; b1 = `<a class="btn" data-store href="${esc(store)}" target="_blank" rel="noopener">${esc(si.add)}（一鍵安裝）</a>`; }
      else { t1 = "擴充功能還沒上架商店，請下載安裝檔手動安裝（步驟在下面）。裝好後這裡會自動打勾。"; b1 = `<a class="btn" href="password-gatekeeper-extension.zip" download>下載安裝檔</a>`; $("stepInstallHelp").hidden = false; $("stepInstallHelp").open = true; }
    } else if (s === "outdated") { t1 = `已安裝的版本（${Ext.status.version}）太舊，請安裝新版。`; b1 = store ? `<a class="btn" data-store href="${esc(store)}" target="_blank" rel="noopener">前往商店更新</a>` : `<a class="btn" href="password-gatekeeper-extension.zip" download>下載新版</a>`; step("stepInstall", "current"); }
    else if (s === "error") { t1 = "偵測到擴充功能，但連線失敗：" + errText({ message: Ext.status.error }); b1 = `<button class="btn" id="wReload">重新整理頁面</button>`; step("stepInstall", "current"); }
    else { t1 = `已安裝（版本 ${Ext.status.version}）`; step("stepInstall", "done"); }
    $("stepInstallText").textContent = t1; $("stepInstallBtns").innerHTML = b1;

    // 第 2 步：授權
    let t2, b2 = "";
    if (!installed || s === "outdated") { t2 = "完成第 1 步之後才能授權。"; step("stepConsent", "blocked"); }
    else if (s === "no-consent") { t2 = "按下面的按鈕會打開授權頁，看完說明後勾選同意、按「同意並啟用」。完成後這裡會自動打勾。"; b2 = `<button class="btn" id="wConsent">開啟授權頁</button>`; step("stepConsent", "current"); }
    else if (s === "disabled") { t2 = "已授權，但密碼提醒目前是關閉的。"; b2 = `<button class="btn" id="wEnable">打開密碼提醒</button>`; step("stepConsent", "current"); }
    else { t2 = "已授權，密碼提醒保護中。"; step("stepConsent", "done"); }
    $("stepConsentText").textContent = t2; $("stepConsentBtns").innerHTML = b2;

    // 第 3 步：Gmail（選用）
    let t3, b3 = "";
    if (!GmailApi.configured()) { t3 = "網站管理者還沒設定 Google 登入（OAuth 用戶端 ID），這一步暫時無法使用。你仍然可以在「Gmail 連結掃描」頁手動貼上郵件來掃描。"; b3 = `<a class="btn btn-ghost" href="#/gmail">前往手動掃描</a>`; step("stepGmail", ""); }
    else if (GmailApi.connected()) { t3 = `已連結 ${GmailApi.email}（唯讀）。`; b3 = `<a class="btn btn-ghost" href="#/gmail">去掃描郵件</a>`; step("stepGmail", "done"); }
    else { t3 = "按下按鈕後會跳出 Google 的登入視窗，同意「查看你的電子郵件」（唯讀）就完成了。網站只會讀取並分析郵件中的連結，不會儲存或上傳你的郵件。"; b3 = `<button class="btn" id="wGmail">連結 Gmail 帳號</button>`; step("stepGmail", setupDone() ? "current" : ""); }
    $("stepGmailText").textContent = t3; $("stepGmailBtns").innerHTML = b3;

    $("setupDone").hidden = !setupDone();

    $("wReload") && ($("wReload").onclick = () => location.reload());
    $("wConsent") && ($("wConsent").onclick = async () => {
      try { await Ext.send({ type: "openWelcome" }); toast("已打開授權頁，同意後回到這裡就會自動打勾"); } catch (e) { toast(errText(e)); }
    });
    $("wEnable") && ($("wEnable").onclick = async () => {
      try { await Ext.send({ type: "setSettings", settings: { enabled: true } }); Ext.connect({ silent: true }); } catch (e) { toast(errText(e)); }
    });
    $("wGmail") && ($("wGmail").onclick = (e) => connectGmail(e.currentTarget));

    // 還沒完成時，每 2 秒在背景偵測一次（使用者在別的分頁安裝或授權後，這裡會自動更新）
    clearInterval(setupPoll);
    if (!setupDone() && !["mobile", "unsupported"].includes(s)) {
      setupPoll = setInterval(() => {
        if (current !== "setup" || setupDone()) { clearInterval(setupPoll); return; }
        if (s === "checking") return;
        Ext.connect({ silent: true });
      }, 2000);
    }
  };
  window.addEventListener("focus", () => { if (current === "setup" && !setupDone()) Ext.connect({ silent: true }); });

  // ---------- 1. 安全總部 ----------
  renderers.dashboard = async () => {
    const s = Ext.status;
    const [txt] = STATE_TEXT[s.state] || ["—"];
    const ext = $("dExt"); ext.textContent = txt;
    ext.className = "stat-value stat-small " + (s.state === "ready" ? "v-ok" : s.state === "error" ? "v-bad" : s.state === "checking" ? "" : "v-warn");
    $("dExtSub").textContent = s.version ? `版本 ${s.version}` : (s.state === "mobile" ? "手機不支援擴充功能" : "");

    $("dDownload").hidden = !EXT_ON || setupDone() || isPhone;
    $("dSetup").hidden = !EXT_ON || setupDone() || ["checking", "mobile", "unsupported"].includes(s.state);
    $("dGmail").textContent = !GmailApi.configured() ? "手動掃描可用" : GmailApi.connected() ? "已連結" : "尚未連接";
    $("dGmail").className = "stat-value stat-small " + (GmailApi.connected() ? "v-ok" : "");
    $("dGmailSub").textContent = !GmailApi.configured() ? "帳號連線：網站尚未設定 Google 登入" : GmailApi.connected() ? GmailApi.email : "按這裡連結 Gmail 帳號";

    const recs = Store.records();
    const today = new Date().toDateString();
    const todays = recs.filter((r) => new Date(r.time).toDateString() === today);
    $("dToday").textContent = todays.length;
    const risky = todays.filter((r) => r.level !== "low").length;
    $("dTodaySub").textContent = todays.length ? `其中 ${risky} 筆可疑或高風險` : (Store.keepRecords ? "還沒有檢查" : "紀錄已關閉");

    const recent = recs.slice(0, 5);
    $("dRecent").innerHTML = recent.length ? recent.map(recordItem).join("") : `<li class="empty">還沒有紀錄。試試上面的「快速檢查網址」。</li>`;

    const todo = [];
    if (s.state === "missing") todo.push(`安裝擴充功能，輸入密碼前就會提醒你 → <a href="#/extension">去安裝</a>`);
    if (s.state === "no-consent") todo.push(`擴充功能已安裝，但還沒同意授權 → <a href="#/extension">去授權</a>`);
    if (s.state === "disabled") todo.push(`密碼提醒目前是關閉的 → <a href="#/settings">打開</a>`);
    if (s.state === "outdated") todo.push(`擴充功能需要更新 → <a href="#/extension">下載新版</a>`);
    if (s.state === "error") todo.push(`擴充功能連線失敗 → <a href="#/extension">查看原因</a>`);

    if (Ext.canTalk()) {
      const alerts = await fetchAlerts();
      if (current !== "dashboard") return;
      const unread = unreadCount(alerts);
      const unreadHigh = (alerts || []).filter((a) => (!Store.alertsSeenAt || a.time > Store.alertsSeenAt) && a.level === "high").length;
      $("dAlerts").textContent = alerts ? unread : "—";
      $("dAlerts").className = "stat-value " + (unreadHigh ? "v-bad" : unread ? "v-warn" : "v-ok");
      $("dAlertsSub").textContent = alerts ? `共 ${alerts.length} 筆，${unreadHigh} 筆高風險未讀` : "讀取失敗";
      if (unreadHigh) todo.unshift(`有 <b>${unreadHigh}</b> 筆高風險警報還沒看 → <a href="#/alerts">查看</a>`);
    } else {
      $("dAlerts").textContent = "—"; $("dAlerts").className = "stat-value";
      $("dAlertsSub").textContent = "需要連接擴充功能";
    }
    const trusted = await getTrustedSafe();
    if (current !== "dashboard") return;
    $("dTrusted").textContent = trusted ? trusted.length : "—";
    $("dTrustedSub").textContent = trusted ? `個自己的＋${R.OFFICIAL.length} 個內建真正網址` : "讀取失敗";
    $("dTodo").hidden = !todo.length;
    $("dTodoList").innerHTML = todo.map((t) => `<li>${t}</li>`).join("");
  };

  $("quickCheck").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("quickUrl").value.trim();
    if (!v) { $("quickUrl").focus(); return; }
    $("checkUrl").value = v; $("quickUrl").value = "";
    pendingCheck = true;
    location.hash = "#/check";
  });

  // ---------- 2. 網址風險檢查 ----------
  let pendingCheck = false;

  // 從一段文字（分享內容、剪貼簿）裡找出第一個網址
  function extractUrl(text) {
    const t = String(text || "");
    const m = t.match(/https?:\/\/[^\s<>"'，。、）)]+/i) || t.match(/(?:^|\s)((?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"'，。、）)]*)?)/i);
    return m ? (m[1] || m[0]).trim() : "";
  }

  $("pasteCheck").addEventListener("click", async () => {
    let text = "";
    try { text = await navigator.clipboard.readText(); }
    catch { toast("瀏覽器不讓網站讀剪貼簿，請長按上面的輸入框，選「貼上」再按檢查"); $("checkUrl").focus(); return; }
    const u = extractUrl(text);
    if (!u) { toast("剪貼簿裡沒有找到網址，請先複製可疑的網址"); return; }
    $("checkUrl").value = u;
    runCheck();
  });
  renderers.check = () => {
    if (pendingCheck) { pendingCheck = false; runCheck(); }
    else $("checkUrl").focus();
  };

  async function runCheck() {
    const raw = $("checkUrl").value.trim();
    const err = $("checkErr");
    err.hidden = true;
    if (!raw) { err.textContent = "請先貼上要檢查的網址。"; err.hidden = false; return; }
    const info = [];
    let url = raw;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
      url = "https://" + raw;
      info.push("你輸入的網址沒有寫 http:// 或 https://，以 https:// 開頭來判斷");
    }
    if (/\s/.test(url)) { err.textContent = "網址中不應該有空白，請確認是否只貼上一個網址。"; err.hidden = false; return; }
    const trusted = await getTrustedSafe();
    const r = R.assess(url);
    if (!r.host && r.level === "medium") { err.textContent = "這看起來不是網址，請再確認一次。"; err.hidden = false; return; }
    const isTrusted = !!(trusted && r.host && R.isTrusted(r.host, trusted));
    $("checkResult").innerHTML = resultCard(url, r, { info, trusted: isTrusted });
    Store.addRecord({ type: "url", url: Store.safeUrl(url), host: r.host, level: r.level, reasons: r.reasons, passed: r.passed });
    updateAlertBadge();
  }
  $("checkForm").addEventListener("submit", (e) => { e.preventDefault(); runCheck(); });

  // ---------- 3. Gmail 手動連結掃描 ----------
  // ---------- 3. Gmail 連結掃描 ----------
  const { looksLikeUrlText } = MailScan;

  $("gScan").addEventListener("click", () => {
    const body = $("gBody").value;
    const senderRaw = $("gSender").value.trim() || ((body.match(/^From:\s*(.+)$/mi) || [])[1] || "");
    const err = $("gErr"); err.hidden = true;
    if (!body.trim()) { err.textContent = "請先貼上郵件內容。"; err.hidden = false; $("gBody").focus(); return; }

    const { links, notes, sender, results, counts, overall, truncated, text } = MailScan.scan(body, senderRaw);
    let html = "";
    html += `<div class="card"><h2>掃描結果</h2>
      <div class="summary-row">${pill(overall)}<span>找到 <b>${links.length}</b> 個連結：</span>
      <span class="pill pill-high">高風險 ${counts.high}</span><span class="pill pill-medium">可疑 ${counts.medium}</span><span class="pill pill-low">未發現異常 ${counts.low}</span></div>
      ${notes.map((n) => `<p class="muted small">ℹ ${esc(n)}</p>`).join("")}
      ${truncated ? `<p class="muted small">連結太多，只檢查前 200 個。</p>` : ""}
      ${text.reasons.length ? `<div class="result-inline"><b>郵件內容 ${pill(text.level)}</b><ul class="reasons">${text.reasons.map((t) => `<li class="bad">${esc(t)}</li>`).join("")}</ul></div>` : `<ul class="reasons"><li class="good">郵件內容沒有發現常見的詐騙話術</li></ul>`}
      ${!links.length ? `<p>沒有在內容中找到連結。如果信裡有按鈕或文字連結，請改用「顯示原始郵件」的內容再掃描一次（見上方說明）。</p>` : ""}
      <div class="advice">💡 ${esc(LEVEL[overall].advice)}</div></div>`;

    if (sender) {
      html += `<div class="result"><div class="result-head ${sender.r.level}">寄件人：${pill(sender.r.level)}</div><div class="result-body">
        <div class="url-box">${esc(sender.display ? sender.display + " " : "")}&lt;${esc(sender.email)}&gt;</div>
        <ul class="reasons">${sender.r.reasons.map((t) => `<li class="bad">${esc(t)}</li>`).join("")}${sender.r.passed.map((t) => `<li class="good">${esc(t)}</li>`).join("")}</ul>
        <p class="muted small">注意：寄件人名稱和地址都可以被偽造，寄件人看起來正常不代表信是真的。</p></div></div>`;
    } else if (senderRaw) {
      html += `<p class="muted">ℹ 看不出寄件人的電子郵件地址，略過寄件人檢查。</p>`;
    }

    results.forEach((x) => {
      html += resultCard(x.url, x.r, { info: x.text && !looksLikeUrlText(x.text) ? [`連結文字：「${x.text}」`] : [] });
    });
    $("gResult").innerHTML = html;

    // 只記錄網域與結果，不記錄郵件正文
    Store.addRecord({
      type: "gmail", level: overall, linkCount: links.length, counts,
      sender: sender ? { domain: sender.domain, level: sender.r.level, reasons: sender.r.reasons } : null,
      textReasons: text.reasons,
      links: results.slice(0, 50).map((x) => ({ host: x.r.host, level: x.r.level, reasons: x.r.reasons })),
    });
    $("gResult").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("gClear").addEventListener("click", () => {
    $("gBody").value = ""; $("gSender").value = ""; $("gResult").innerHTML = ""; $("gErr").hidden = true;
    toast("已清除郵件內容");
  });
  renderers.gmail = () => {
    const box = $("gConn"), p = $("gStatePill");
    $("gApiScan").hidden = !GmailApi.connected();
    if (!GmailApi.configured()) {
      p.textContent = "尚未設定"; p.className = "pill pill-muted";
      box.innerHTML = `<p>網站還沒設定 Google 登入（需要網站管理者填入 Google OAuth 用戶端 ID），所以<b>目前無法直接連結 Gmail</b>，本網站也不會讀取你的信箱。請先使用下方的「手動貼上郵件掃描」。</p>`;
    } else if (!GmailApi.connected()) {
      p.textContent = "尚未連接"; p.className = "pill pill-medium";
      box.innerHTML = `<p>按下按鈕會跳出 <b>Google 官方</b>的登入視窗，同意後網站就能讀取你最近的郵件、找出可疑連結。</p>
        <ul class="plain small muted"><li>🔒 只要求「唯讀」權限：不能寄信、刪信或修改郵件。</li><li>🧠 郵件只在你的瀏覽器裡分析，不儲存、不上傳。</li><li>⏱️ 連線只存在這個分頁，關閉或重新整理後自動中斷。</li></ul>
        <button id="gConnect" class="btn">連結 Gmail 帳號</button>`;
      $("gConnect").onclick = (e) => connectGmail(e.currentTarget);
    } else {
      p.textContent = "已連結"; p.className = "pill pill-low";
      box.innerHTML = `<p>已連結 <b>${esc(GmailApi.email)}</b>（唯讀）。關閉或重新整理這一頁後會自動中斷。</p>`;
    }
  };

  $("gApiRun").addEventListener("click", async (e) => {
    const btn = e.currentTarget, prog = $("gProgress"), err = $("gApiErr");
    btn.disabled = true; err.hidden = true; prog.hidden = false; prog.textContent = "正在讀取郵件清單…";
    $("gApiResult").innerHTML = "";
    try {
      const mails = await GmailApi.fetchRecent({ max: Number($("gMax").value), query: $("gQuery").value }, (d, n) => { prog.textContent = `正在讀取並分析郵件 ${d} / ${n}…`; });
      const order = { high: 0, medium: 1, low: 2 };
      const scanned = mails.map((m) => ({ m, s: MailScan.scan(m.content, m.from) })).sort((a, b) => order[a.s.overall] - order[b.s.overall]);
      // 分析完立刻丟掉郵件內容，只留結果
      mails.forEach((m) => { m.content = null; });
      const total = { high: 0, medium: 0, low: 0 };
      let linkCount = 0;
      scanned.forEach(({ s }) => { total[s.overall]++; linkCount += s.links.length; });
      const worst = total.high ? "high" : total.medium ? "medium" : "low";
      let html = `<div class="card"><h2>掃描了 ${scanned.length} 封郵件</h2>
        <div class="summary-row">${pill(worst)}<span class="pill pill-high">高風險 ${total.high} 封</span><span class="pill pill-medium">可疑 ${total.medium} 封</span><span class="pill pill-low">未發現異常 ${total.low} 封</span><span class="muted small">共 ${linkCount} 個連結</span></div>
        ${!scanned.length ? "<p>這個範圍裡沒有郵件。</p>" : ""}
        <ul class="list">${scanned.map(({ m, s }) => {
          const bad = [];
          s.text.reasons.forEach((x) => bad.push(`內容：${x}`));
          if (s.sender) s.sender.r.reasons.forEach((x) => bad.push(`寄件人：${x}`));
          s.results.filter((x) => x.r.level !== "low").forEach((x) => x.r.reasons.forEach((y) => bad.push(`${x.r.host || x.url}：${y}`)));
          return `<li class="item mail-item"><div class="item-main">
            <div class="item-title">${esc(m.subject)}</div>
            <div class="item-meta">${pill(s.overall)} ${esc(m.from)}${m.date ? "・" + esc(m.date) : ""}・${s.links.length} 個連結</div>
            <details ${s.overall === "high" ? "open" : ""}><summary>判斷理由</summary><ul class="reasons">${bad.length ? bad.map((x) => `<li class="bad">${esc(x)}</li>`).join("") : `<li class="good">內容、寄件人和 ${s.links.length} 個連結都沒有發現可疑特徵</li>`}</ul></details>
          </div></li>`;
        }).join("")}</ul></div>`;
      $("gApiResult").innerHTML = html;
      // 紀錄只留數量和可疑網域，不留主旨和內容
      Store.addRecord({
        type: "gmail", source: "api", level: worst, mailCount: scanned.length, linkCount, counts: total, sender: null,
        textReasons: [...new Set(scanned.flatMap(({ s }) => s.text.reasons))],
        links: scanned.flatMap(({ s }) => s.results.filter((x) => x.r.level !== "low").map((x) => ({ host: x.r.host, level: x.r.level, reasons: x.r.reasons }))).slice(0, 50),
      });
      prog.hidden = true;
    } catch (e2) {
      prog.hidden = true; err.textContent = errText(e2); err.hidden = false;
    } finally { btn.disabled = false; }
  });
  $("gDisconnect").addEventListener("click", () => { GmailApi.disconnect(); $("gApiResult").innerHTML = ""; toast("已中斷 Gmail 連線並撤銷授權"); });

  // ---------- 4. 擴充功能連線 ----------
  renderers.extension = () => {
    const s = Ext.status;
    const si = storeInfo(), store = si && si.url;
    $("installStore").hidden = !store; $("installManual").hidden = !!store;
    if (si) { $("storeLink").href = si.url; $("storeLink").textContent = "前往" + si.name; $("storeAdd").textContent = si.add; }

    const box = $("extStatus"), act = $("extActions");
    const dl = (rows) => `<dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
    const view = {
      checking: ["⏳", "正在偵測擴充功能…", ""],
      mobile: ["📱", "手機和平板不支援擴充功能", "請在電腦版 Chrome 或 Edge 安裝。網址檢查和 Gmail 掃描在手機上仍可使用。"],
      unsupported: ["🌐", "這個瀏覽器不支援", "請使用電腦版 Google Chrome 或 Microsoft Edge。"],
      missing: ["🧩", "沒有偵測到擴充功能", "請依照下方步驟安裝。安裝好之後，請重新整理這一頁。"],
      outdated: ["⬆️", `擴充功能版本太舊（${s.version}）`, `需要 ${MMG_CONFIG.EXTENSION_MIN_VERSION} 以上，請下載新版並重新載入。`],
      error: ["❌", "連線失敗", errText({ message: s.error })],
      "no-consent": ["📝", "已安裝，但尚未同意授權", "擴充功能在你同意授權之前不會運作。請打開授權頁看完說明後按同意。"],
      disabled: ["⏸️", "已連線，但密碼提醒是關閉的", "打開後，在網站輸入密碼前才會提醒你。"],
      ready: ["✅", "已連線，保護中", "在任何網站點進密碼欄位時，都會先提醒你確認網址。"],
    }[s.state] || ["❓", "未知狀態", ""];
    const rows = [];
    if (s.version) rows.push(["版本", s.version]);
    if (s.id) rows.push(["擴充功能 ID", s.id]);
    if (typeof s.trustedCount === "number") rows.push(["白名單", `${s.trustedCount} 個網站`]);
    if (typeof s.alertCount === "number") rows.push(["警報紀錄", `${s.alertCount} 筆`]);
    box.innerHTML = `<div class="big">${view[0]}</div><div><b>${esc(view[1])}</b><div class="muted">${esc(view[2])}</div>${rows.length ? dl(rows) : ""}</div>`;

    const btns = [];
    if (s.state === "no-consent") btns.push(`<button class="btn" id="xWelcome">開啟授權頁</button>`);
    if (s.state === "disabled") btns.push(`<button class="btn" id="xEnable">打開密碼提醒</button>`);
    if (s.state === "ready") btns.push(`<button class="btn btn-ghost" id="xTest">測試連線</button>`);
    if (["missing", "outdated"].includes(s.state) && !store) btns.push(`<a class="btn" href="password-gatekeeper-extension.zip" download>下載安裝檔</a>`);
    act.innerHTML = btns.join("");
    $("xWelcome") && ($("xWelcome").onclick = async () => {
      try { await Ext.send({ type: "openWelcome" }); toast("已在新分頁打開授權頁，同意後回來按「重新偵測」"); } catch (e) { toast(errText(e)); }
    });
    $("xEnable") && ($("xEnable").onclick = async () => {
      try { await Ext.send({ type: "setSettings", settings: { enabled: true } }); toast("密碼提醒已打開"); Ext.connect(); } catch (e) { toast(errText(e)); }
    });
    $("xTest") && ($("xTest").onclick = async () => {
      const t0 = performance.now();
      try { const r = await Ext.send({ type: "ping" }); toast(`連線正常（${Math.round(performance.now() - t0)} 毫秒，版本 ${r.version}）`); } catch (e) { toast(errText(e)); }
    });
  };
  $("extRefresh").addEventListener("click", () => {
    // 剛安裝的擴充功能不會注入已經打開的分頁，所以「沒偵測到」時要重新整理頁面
    if (["missing", "outdated", "error"].includes(Ext.status.state)) location.reload();
    else Ext.connect().then(() => toast("已重新偵測"));
  });

  // ---------- 5. 個人白名單 ----------
  renderers.whitelist = async () => {
    const list = $("wlList");
    $("wlWhere").textContent = extWl()
      ? "你的白名單存在擴充功能裡（只在這台電腦），網站和擴充功能用同一份。"
      : "你的白名單存在這個瀏覽器裡（只在這台裝置），不會上傳。";
    let trusted;
    try { trusted = await getTrusted(); }
    catch (e) { list.innerHTML = `<li class="empty">${esc(errText(e))}</li>`; return; }
    $("wlCount").textContent = `（${trusted.length}）`;
    list.innerHTML = trusted.length ? trusted.slice().sort().map((h) => {
      const r = R.assess("https://" + h, { trusted: [] });
      return `<li class="item"><div class="item-main"><div class="item-title">${esc(h)}</div>
        <div class="item-meta">${pill(r.level)} ${esc(r.reasons[0] || r.passed.find((p) => p.includes("官方")) || "包含所有子網域")}</div></div>
        <div class="item-actions"><button class="btn btn-small btn-danger" data-remove="${esc(h)}">移除</button></div></li>`;
    }).join("") : `<li class="empty">還沒有加入自己的網址。上面輸入真正的網址，例如學校網站。</li>`;
    renderBuiltin();
  };
  function renderBuiltin() {
    const q = $("wlSearch").value.trim().toLowerCase();
    const all = R.OFFICIAL;
    const shown = all.filter((o) => !q || o.domain.includes(q) || o.name.toLowerCase().includes(q));
    $("wlBuiltinCount").textContent = `（${all.length}）`;
    $("wlBuiltin").innerHTML = shown.length ? shown.map((o) => `<li class="chip"><b>${esc(o.name)}</b> ${esc(o.domain)}</li>`).join("")
      : `<li class="empty">找不到「${esc(q)}」</li>`;
  }
  $("wlSearch").addEventListener("input", renderBuiltin);
  $("wlInput").addEventListener("input", () => {
    const h = R.normalizeHost($("wlInput").value);
    const p = $("wlPreview");
    if (!h) { p.innerHTML = ""; return; }
    const r = R.assess("https://" + h, { trusted: [] });
    p.innerHTML = `<p class="small">將加入：<b>${esc(h)}</b> ${pill(r.level)} ${r.reasons.length ? "— " + esc(r.reasons.join("；")) : ""}</p>`;
  });
  $("wlForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("wlErr"); err.hidden = true;
    const h = R.normalizeHost($("wlInput").value);
    if (!h) { err.textContent = "請輸入正確的網域，例如 line.me 或 myschool.edu.tw"; err.hidden = false; return; }
    if (await trustHost(h, R.assess("https://" + h, { trusted: [] }).level)) { $("wlInput").value = ""; $("wlPreview").innerHTML = ""; renderers.whitelist(); }
  });
  $("wlList").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-remove]");
    if (!b) return;
    const h = b.dataset.remove;
    if (!(await ask(`要把 ${h} 從白名單移除嗎？`, "移除"))) return;
    try { await removeTrusted(h); toast(`已移除 ${h}`); renderers.whitelist(); } catch (err) { toast(errText(err)); }
  });
  $("wlRefresh").addEventListener("click", () => renderers.whitelist().then(() => toast("已重新整理")));

  // ---------- 6. 安全警報中心 ----------
  const ACTION_TEXT = { leave: "✅ 你選擇了離開", continue: "➡️ 你選擇繼續輸入", trust: "⭐ 你信任了這個網站", unknown: "—" };
  let alertCache = [];
  renderers.alerts = async () => {
    const blocked = needExt("alNeedExt", "安全警報");
    $("alBody").hidden = blocked;
    if (blocked) return;
    const list = $("alList");
    const alerts = await fetchAlerts();
    if (!alerts) { list.innerHTML = `<li class="empty">讀取警報失敗，請到「擴充功能連線」重新偵測。</li>`; return; }
    alertCache = alerts;
    setBadge(unreadCount(alerts));
    drawAlerts();
  };
  function drawAlerts() {
    const f = $("alFilter").value;
    const seen = Store.alertsSeenAt;
    const shown = alertCache.filter((a) => f === "all" || a.level === f);
    $("alList").innerHTML = shown.length ? shown.map((a) => `
      <li class="item ${!seen || a.time > seen ? "unread" : ""}"><div class="item-main">
        <div class="item-title">${esc(a.protocol)}//${esc(a.host)}</div>
        <div class="item-meta">${pill(a.level)} ${esc(fmtTime(a.time))}・${esc(ACTION_TEXT[a.action] || a.action)}</div>
        <details><summary>判斷理由</summary><ul class="reasons">${a.reasons.length ? a.reasons.map((r) => `<li class="bad">${esc(r)}</li>`).join("") : `<li class="info">沒有發現可疑特徵（一般提醒）</li>`}</ul></details>
      </div><div class="item-actions">
        <a class="btn btn-small btn-ghost" href="#/check" data-recheck="${esc(a.protocol)}//${esc(a.host)}">再檢查一次</a>
        ${a.action !== "trust" ? `<button class="btn btn-small btn-ghost" data-act="trust" data-host="${esc(a.host)}" data-level="${esc(a.level)}">加入白名單</button>` : ""}
      </div></li>`).join("")
      : `<li class="empty">${alertCache.length ? "沒有符合篩選的警報。" : "目前沒有警報。在網站點進密碼欄位、擴充功能跳出提醒後，就會記錄在這裡。"}</li>`;
  }
  $("alFilter").addEventListener("change", drawAlerts);
  $("alList").addEventListener("click", (e) => {
    const a = e.target.closest("[data-recheck]");
    if (a) { $("checkUrl").value = a.dataset.recheck; pendingCheck = true; }
  });
  $("alRefresh").addEventListener("click", () => renderers.alerts().then(() => { updateAlertBadge(); toast("已重新整理"); }));
  $("alRead").addEventListener("click", () => {
    const now = new Date().toISOString();
    const newest = alertCache[0] ? alertCache[0].time : now;
    Store.setAlertsSeenAt(newest > now ? newest : now);
    drawAlerts(); setBadge(0); toast("已全部標為已讀");
  });
  $("alClear").addEventListener("click", async () => {
    if (!alertCache.length) { toast("目前沒有警報"); return; }
    if (!(await ask(`確定要清除全部 ${alertCache.length} 筆警報嗎？清除後無法復原。`, "清除"))) return;
    try { await Ext.send({ type: "clearAlerts" }); toast("已清除全部警報"); renderers.alerts(); updateAlertBadge(); } catch (e) { toast(errText(e)); }
  });

  // ---------- 7. 防詐紀錄 ----------
  function recordItem(r) {
    const when = esc(fmtTime(r.time));
    if (r.type === "gmail") {
      const c = r.counts || {};
      const reasons = [];
      (r.textReasons || []).forEach((x) => reasons.push(`內容：${x}`));
      if (r.sender) reasons.push(...(r.sender.reasons || []).map((x) => `寄件人 ${r.sender.domain}：${x}`));
      (r.links || []).filter((l) => l.level !== "low").forEach((l) => l.reasons.forEach((x) => reasons.push(`${l.host}：${x}`)));
      return `<li class="item"><div class="item-main">
        <div class="item-title">✉️ ${r.source === "api" ? `Gmail 帳號掃描：${r.mailCount} 封信、` : "Gmail 掃描："}${r.linkCount} 個連結${r.sender ? `（寄件網域 ${esc(r.sender.domain)}）` : ""}</div>
        <div class="item-meta">${pill(r.level)} ${when}・高風險 ${c.high || 0}／可疑 ${c.medium || 0}／未發現異常 ${c.low || 0}${r.source === "api" ? " 封" : ""}</div>
        <details><summary>判斷理由</summary><ul class="reasons">${reasons.length ? reasons.map((x) => `<li class="bad">${esc(x)}</li>`).join("") : `<li class="good">沒有發現可疑特徵</li>`}</ul></details>
      </div><div class="item-actions"><button class="btn btn-small btn-ghost" data-del="${esc(r.id)}">刪除</button></div></li>`;
    }
    return `<li class="item"><div class="item-main">
      <div class="item-title">🔍 ${esc(r.url || r.host)}</div>
      <div class="item-meta">${pill(r.level)} ${when}</div>
      <details><summary>判斷理由</summary><ul class="reasons">${(r.reasons || []).map((x) => `<li class="bad">${esc(x)}</li>`).join("")}${(r.passed || []).map((x) => `<li class="good">${esc(x)}</li>`).join("")}</ul></details>
    </div><div class="item-actions"><button class="btn btn-small btn-ghost" data-del="${esc(r.id)}">刪除</button></div></li>`;
  }
  renderers.records = () => {
    const f = $("recFilter").value;
    const recs = Store.records().filter((r) => f === "all" || r.type === f);
    $("recOff").hidden = Store.keepRecords;
    $("recList").innerHTML = recs.length ? recs.map(recordItem).join("") : `<li class="empty">還沒有紀錄。</li>`;
  };
  $("recFilter").addEventListener("change", () => renderers.records());
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-del]");
    if (!b) return;
    Store.removeRecord(b.dataset.del);
    toast("已刪除這筆紀錄");
    renderers[current]();
  });
  $("recExport").addEventListener("click", () => {
    const recs = Store.records();
    if (!recs.length) { toast("沒有紀錄可以匯出"); return; }
    const blob = new Blob([JSON.stringify({ app: "防詐守門員", exportedAt: new Date().toISOString(), records: recs }, null, 2)], { type: "application/json" });
    saveFile(`防詐守門員-防詐紀錄-${new Date().toISOString().slice(0, 10)}.json`, blob);
  });
  $("recClear").addEventListener("click", async () => {
    const n = Store.records().length;
    if (!n) { toast("目前沒有紀錄"); return; }
    if (!(await ask(`確定要清除全部 ${n} 筆防詐紀錄嗎？清除後無法復原。`, "清除"))) return;
    Store.clearRecords(); renderers.records(); toast("已清除全部紀錄");
  });

  // ---------- 8. 安全設定 ----------
  renderers.settings = async () => {
    $("siteOrigin").textContent = (MMG_CONFIG.SITE_URL || MMG_CONFIG.SITE_ORIGIN).replace(/^https?:\/\//, "");
    $("setKeepRecords").checked = Store.keepRecords;
    // 開關永遠顯示；還沒連上擴充功能時變成灰色不能按，上面寫原因
    const blocked = needExt("setNeedExt", "密碼提醒的開關");
    $("setExt").hidden = false;
    $("setExt").classList.toggle("is-disabled", blocked);
    ["setEnabled", "setMode", "setRecord"].forEach((id) => { $(id).disabled = blocked; });
    if (blocked) { $("setEnabled").checked = false; return; }
    try {
      const { settings } = await Ext.send({ type: "getSettings" });
      $("setEnabled").checked = settings.enabled;
      $("setMode").value = settings.mode;
      $("setRecord").checked = settings.recordAlerts;
    } catch (e) { $("setNeedExt").innerHTML = `<p class="err">${esc(errText(e))}</p>`; ["setEnabled", "setMode", "setRecord"].forEach((id) => { $(id).disabled = true; }); }
  };
  async function saveExt(patch, msg) {
    try { await Ext.send({ type: "setSettings", settings: patch }); toast(msg); if ("enabled" in patch) Ext.connect(); }
    catch (e) { toast(errText(e)); renderers.settings(); }
  }
  $("setEnabled").addEventListener("change", (e) => saveExt({ enabled: e.target.checked }, e.target.checked ? "密碼提醒已打開" : "密碼提醒已關閉"));
  $("setMode").addEventListener("change", (e) => saveExt({ mode: e.target.value }, e.target.value === "always" ? "已設定：每次輸入密碼都提醒" : "已設定：只在網址可疑時提醒"));
  $("setRecord").addEventListener("change", (e) => saveExt({ recordAlerts: e.target.checked }, e.target.checked ? "會記錄安全警報" : "不再記錄新的安全警報"));
  $("setKeepRecords").addEventListener("change", (e) => { Store.setKeepRecords(e.target.checked); toast(e.target.checked ? "會保存防詐紀錄" : "不再保存新的防詐紀錄"); });
  $("setWipe").addEventListener("click", async () => {
    if (!(await ask("確定要清除本網站的所有資料嗎？（防詐紀錄、已讀狀態、網站設定）\n擴充功能的白名單和警報不受影響。", "清除"))) return;
    Store.wipe(); renderers.settings(); updateAlertBadge(); toast("已清除本網站的所有資料");
  });

  // ---------- 啟動 ----------
  // 從其他 App「分享」進來（?url= / ?text= / ?title=）：直接檢查分享的網址
  {
    const q = new URLSearchParams(location.search);
    const shared = extractUrl([q.get("url"), q.get("text"), q.get("title")].filter(Boolean).join(" "));
    if (q.toString()) history.replaceState(null, "", location.pathname + "#/check");
    if (shared) { $("checkUrl").value = shared; pendingCheck = true; if (location.hash !== "#/check") history.replaceState(null, "", location.pathname + "#/check"); }
  }
  renderInstall();
  route();
  if (EXT_ON) Ext.connect();
})();
