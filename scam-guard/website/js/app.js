// 《密碼守門員》網站主程式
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

  const ERR = {
    NOT_CONNECTED: "尚未連接擴充功能", NO_RUNTIME: "這個瀏覽器無法和擴充功能通訊", TIMEOUT: "擴充功能沒有回應，請重新整理頁面",
    BAD_HOST: "網域格式不正確", TOO_MANY: "白名單已滿（最多 500 個）", ORIGIN_NOT_ALLOWED: "擴充功能拒絕了這個網站的連線（來源不符）",
  };
  const errText = (e) => ERR[e && e.message] || ("發生錯誤：" + (e && e.message || e));

  // ---------- 路由 ----------
  const PAGES = ["dashboard", "check", "gmail", "extension", "whitelist", "alerts", "records", "settings"];
  const renderers = {};
  let current = null;

  function route() {
    const name = (location.hash.match(/^#\/(\w+)/) || [])[1];
    const page = PAGES.includes(name) ? name : "dashboard";
    current = page;
    PAGES.forEach((p) => { $("page-" + p).hidden = p !== page; });
    document.querySelectorAll(".sidebar a[data-page]").forEach((a) => {
      a.classList.toggle("active", a.dataset.page === page);
      if (a.dataset.page === page) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    closeMenu();
    const title = document.querySelector(`.sidebar a[data-page="${page}"]`).textContent.trim();
    document.title = page === "dashboard" ? "密碼守門員" : `${title.replace(/^\S+\s*/, "") || title} - 密碼守門員`;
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
    if (s.state !== "checking") { updateAlertBadge(); renderers[current] && renderers[current](); }
  });

  function needExt(container, what) {
    const box = $(container);
    if (Ext.canTalk()) { box.innerHTML = ""; return false; }
    const s = Ext.status.state;
    let msg;
    if (s === "checking") msg = "正在偵測擴充功能…";
    else if (s === "mobile") msg = `手機和平板無法安裝擴充功能，${what}需要在電腦版 Chrome / Edge 上使用。`;
    else if (s === "unsupported") msg = `${what}需要電腦版 Chrome 或 Edge，並安裝《密碼守門員》擴充功能。`;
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
    if (r.host && Ext.canTalk() && !extra.trusted && r.level !== "high") actions.push(`<button class="btn btn-small btn-ghost" data-act="trust" data-host="${esc(r.host)}" data-level="${esc(r.level)}">把 ${esc(r.host)} 加入白名單</button>`);
    if (extra.copy !== false) actions.push(`<button class="btn btn-small btn-ghost" data-act="copy">複製檢查結果</button>`);
    return `<div class="result" data-summary="${esc(`【密碼守門員】${displayUrl}\n結果：${LEVEL[r.level].label}\n${r.reasons.map((x) => "✖ " + x).join("\n")}${r.reasons.length ? "\n" : ""}${r.passed.map((x) => "✔ " + x).join("\n")}`)}">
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
    if (level === "high" && !confirm(`${host} 被判斷為「高風險」。\n加入白名單後，在這個網站輸入密碼時就不會再提醒你。\n\n確定要信任它嗎？`)) return false;
    try { await Ext.send({ type: "addTrusted", host }); toast(`已將 ${host} 加入白名單`); return true; }
    catch (e) { toast(errText(e)); return false; }
  }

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
    if (!Ext.canTalk()) return null;
    try { return (await Ext.send({ type: "getTrusted" })).trusted; } catch { return null; }
  }

  // ---------- 1. 安全總部 ----------
  renderers.dashboard = async () => {
    const s = Ext.status;
    const [txt] = STATE_TEXT[s.state] || ["—"];
    const ext = $("dExt"); ext.textContent = txt;
    ext.className = "stat-value stat-small " + (s.state === "ready" ? "v-ok" : s.state === "error" ? "v-bad" : s.state === "checking" ? "" : "v-warn");
    $("dExtSub").textContent = s.version ? `版本 ${s.version}` : (s.state === "mobile" ? "手機不支援擴充功能" : "");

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
      const [alerts, trusted] = await Promise.all([fetchAlerts(), getTrustedSafe()]);
      if (current !== "dashboard") return;
      const unread = unreadCount(alerts);
      const unreadHigh = (alerts || []).filter((a) => (!Store.alertsSeenAt || a.time > Store.alertsSeenAt) && a.level === "high").length;
      $("dAlerts").textContent = alerts ? unread : "—";
      $("dAlerts").className = "stat-value " + (unreadHigh ? "v-bad" : unread ? "v-warn" : "v-ok");
      $("dAlertsSub").textContent = alerts ? `共 ${alerts.length} 筆，${unreadHigh} 筆高風險未讀` : "讀取失敗";
      $("dTrusted").textContent = trusted ? trusted.length : "—";
      $("dTrustedSub").textContent = trusted ? "個信任的網站" : "讀取失敗";
      if (unreadHigh) todo.unshift(`有 <b>${unreadHigh}</b> 筆高風險警報還沒看 → <a href="#/alerts">查看</a>`);
    } else {
      $("dAlerts").textContent = "—"; $("dAlerts").className = "stat-value";
      $("dAlertsSub").textContent = "需要連接擴充功能";
      $("dTrusted").textContent = "—"; $("dTrustedSub").textContent = "需要連接擴充功能";
    }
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
    const r = R.assess(url);
    if (!r.host && r.level === "medium") { err.textContent = "這看起來不是網址，請再確認一次。"; err.hidden = false; return; }
    const trusted = await getTrustedSafe();
    const isTrusted = !!(trusted && r.host && R.isTrusted(r.host, trusted));
    if (isTrusted) info.push(`你已經把 ${r.host} 加入白名單（白名單不會改變這裡的判斷結果）`);
    if (!Ext.canTalk()) info.push("提示：安裝擴充功能後，可以直接把信任的網站加入白名單");
    $("checkResult").innerHTML = resultCard(url, r, { info, trusted: isTrusted });
    Store.addRecord({ type: "url", url: Store.safeUrl(url), host: r.host, level: r.level, reasons: r.reasons, passed: r.passed });
    updateAlertBadge();
  }
  $("checkForm").addEventListener("submit", (e) => { e.preventDefault(); runCheck(); });

  // ---------- 3. Gmail 手動連結掃描 ----------
  function decodeQP(s) {
    return s.replace(/=\r?\n/g, "").replace(/(?:=[0-9A-F]{2})+/gi, (m) => {
      const bytes = new Uint8Array(m.split("=").slice(1).map((h) => parseInt(h, 16)));
      try { return new TextDecoder("utf-8", { fatal: false }).decode(bytes); } catch { return m; }
    });
  }
  function decodeBase64Parts(s) {
    const out = [];
    const re = /Content-Transfer-Encoding:\s*base64[^\n]*\n(?:[^\n]*\S[^\n]*\n)*?\r?\n([A-Za-z0-9+/=\r\n]{16,})/gi;
    let m;
    while ((m = re.exec(s))) {
      try {
        const bin = atob(m[1].replace(/\s+/g, ""));
        out.push(new TextDecoder("utf-8").decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
      } catch { /* 不是合法的 base64，略過 */ }
    }
    return out;
  }

  function extractLinks(raw) {
    let text = raw;
    const notes = [];
    if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(text) || /=3D/i.test(text)) {
      text = decodeQP(text);
      notes.push("已解開郵件的 quoted-printable 編碼");
    }
    const b64 = decodeBase64Parts(raw);
    if (b64.length) { text += "\n" + b64.join("\n"); notes.push(`已解開 ${b64.length} 段 base64 編碼的郵件內容`); }

    const links = [];
    const seen = new Set();
    const push = (href, label) => {
      href = href.trim();
      if (!href || /^(mailto|tel|cid|data:image)/i.test(href) || href.startsWith("#")) return;
      const key = href + "|" + label;
      if (seen.has(key)) return;
      seen.add(key);
      links.push({ href, text: label });
    };
    // HTML 裡的 <a href>：可以看到「顯示文字」和「真正網址」
    let plain = text;
    if (/<a[\s>]/i.test(text)) {
      const doc = new DOMParser().parseFromString(text, "text/html"); // DOMParser 不會執行腳本、不會載入圖片
      doc.querySelectorAll("a[href]").forEach((a) => push(a.getAttribute("href"), a.textContent.replace(/\s+/g, " ").trim().slice(0, 200)));
      // 連結上「顯示的文字」已經在上面分析過，不要再當成另一個網址
      doc.querySelectorAll("a").forEach((a) => a.remove());
      plain = doc.documentElement.textContent;
    }
    // 純文字裡的網址
    const hrefs = new Set(links.map((l) => l.href));
    const re = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
    let m;
    while ((m = re.exec(plain))) {
      const u = m[0].replace(/[.,;:!?)\]}）」』。，、]+$/, "");
      if (!hrefs.has(u)) { hrefs.add(u); push(u, ""); }
    }
    return { links, notes };
  }

  const FREE_MAIL = ["gmail.com", "yahoo.com", "yahoo.com.tw", "hotmail.com", "outlook.com", "live.com", "icloud.com", "msn.com", "qq.com", "163.com"];
  const IMPERSONATE_WORDS = ["銀行", "郵局", "中華郵政", "國稅", "財政部", "監理", "警察", "法院", "LINE", "蝦皮", "momo", "PChome", "Apple", "Google", "Microsoft", "PayPal", "Netflix", "客服", "國泰", "玉山", "中信", "中國信託", "富邦", "台新"];

  function checkSender(senderRaw) {
    const m = senderRaw.match(/([^\s<>"']+@([^\s<>"']+\.[^\s<>"']+))/);
    if (!m) return null;
    const email = m[1].toLowerCase(), domain = m[2].toLowerCase().replace(/[>.]+$/, "");
    const display = senderRaw.replace(m[0], "").replace(/[<>"]/g, "").trim();
    const r = R.assess("https://" + domain);
    // 寄件人不是網頁，https 這一項不適用
    r.passed = r.passed.filter((t) => !t.includes("https"));
    const extra = [];
    if (FREE_MAIL.includes(domain)) {
      // 「gmail.com 是 Gmail 官方網域」對寄件人來說沒有意義，任何人都能申請
      r.passed = r.passed.filter((t) => !t.includes("官方網域"));
      const word = IMPERSONATE_WORDS.find((w) => display.toLowerCase().includes(w.toLowerCase()));
      if (word) { extra.push(`寄件人自稱「${display}」，卻是用免費信箱（${domain}）寄信；正式機構不會這樣做`); r.score += 4; }
      else r.passed.push(`寄件網域 ${domain} 是一般免費信箱`);
    }
    r.reasons.push(...extra);
    r.level = r.score >= 4 ? "high" : r.score >= 2 ? "medium" : "low";
    return { email, domain, display, r };
  }

  function looksLikeUrlText(t) { return /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(t.trim()); }

  function analyzeLink(l) {
    let url = l.href;
    if (/^www\./i.test(url)) url = "https://" + url;
    const r = R.assess(url);
    if (l.text && looksLikeUrlText(l.text)) {
      const shown = R.normalizeHost(l.text);
      if (shown && r.host && !R.endsWithDomain(r.host, shown) && !R.endsWithDomain(shown, r.host)) {
        r.reasons.unshift(`連結上顯示的是「${shown}」，但點下去實際會連到「${r.host}」—這是典型的釣魚手法`);
        r.score += 5; r.level = "high";
      } else if (shown) r.passed.push("連結顯示的網址和實際網址一致");
    }
    return { url, text: l.text, r };
  }

  $("gScan").addEventListener("click", () => {
    const body = $("gBody").value;
    const senderRaw = $("gSender").value.trim() || ((body.match(/^From:\s*(.+)$/mi) || [])[1] || "");
    const err = $("gErr"); err.hidden = true;
    if (!body.trim()) { err.textContent = "請先貼上郵件內容。"; err.hidden = false; $("gBody").focus(); return; }

    const { links, notes } = extractLinks(body);
    const sender = senderRaw ? checkSender(senderRaw) : null;
    const results = links.slice(0, 200).map(analyzeLink);
    const order = { high: 0, medium: 1, low: 2 };
    results.sort((a, b) => order[a.r.level] - order[b.r.level]);
    const counts = { high: 0, medium: 0, low: 0 };
    results.forEach((x) => counts[x.r.level]++);

    let html = "";
    const overall = counts.high || (sender && sender.r.level === "high") ? "high" : counts.medium || (sender && sender.r.level === "medium") ? "medium" : "low";
    html += `<div class="card"><h2>掃描結果</h2>
      <div class="summary-row">${pill(overall)}<span>找到 <b>${links.length}</b> 個連結：</span>
      <span class="pill pill-high">高風險 ${counts.high}</span><span class="pill pill-medium">可疑 ${counts.medium}</span><span class="pill pill-low">未發現異常 ${counts.low}</span></div>
      ${notes.map((n) => `<p class="muted small">ℹ ${esc(n)}</p>`).join("")}
      ${links.length > 200 ? `<p class="muted small">連結太多，只檢查前 200 個。</p>` : ""}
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
      links: results.slice(0, 50).map((x) => ({ host: x.r.host, level: x.r.level, reasons: x.r.reasons })),
    });
    $("gResult").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("gClear").addEventListener("click", () => {
    $("gBody").value = ""; $("gSender").value = ""; $("gResult").innerHTML = ""; $("gErr").hidden = true;
    toast("已清除郵件內容");
  });
  renderers.gmail = () => {};

  // ---------- 4. 擴充功能連線 ----------
  renderers.extension = () => {
    const s = Ext.status;
    const store = MMG_CONFIG.CHROME_STORE_URL;
    $("installStore").hidden = !store; $("installManual").hidden = !!store;
    if (store) $("storeLink").href = store;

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
    const blocked = needExt("wlNeedExt", "白名單");
    $("wlBody").hidden = blocked;
    if (blocked) return;
    const list = $("wlList");
    let trusted;
    try { trusted = (await Ext.send({ type: "getTrusted" })).trusted; }
    catch (e) { list.innerHTML = `<li class="empty">${esc(errText(e))}</li>`; return; }
    $("wlCount").textContent = `（${trusted.length}）`;
    list.innerHTML = trusted.length ? trusted.slice().sort().map((h) => {
      const r = R.assess("https://" + h);
      return `<li class="item"><div class="item-main"><div class="item-title">${esc(h)}</div>
        <div class="item-meta">${pill(r.level)} ${esc(r.reasons[0] || r.passed.find((p) => p.includes("官方")) || "包含所有子網域")}</div></div>
        <div class="item-actions"><button class="btn btn-small btn-danger" data-remove="${esc(h)}">移除</button></div></li>`;
    }).join("") : `<li class="empty">白名單是空的。在擴充功能的提醒視窗按「信任」，或在上面輸入網域加入。</li>`;
  };
  $("wlInput").addEventListener("input", () => {
    const h = R.normalizeHost($("wlInput").value);
    const p = $("wlPreview");
    if (!h) { p.innerHTML = ""; return; }
    const r = R.assess("https://" + h);
    p.innerHTML = `<p class="small">將加入：<b>${esc(h)}</b> ${pill(r.level)} ${r.reasons.length ? "— " + esc(r.reasons.join("；")) : ""}</p>`;
  });
  $("wlForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("wlErr"); err.hidden = true;
    const h = R.normalizeHost($("wlInput").value);
    if (!h) { err.textContent = "請輸入正確的網域，例如 line.me 或 www.cathaybk.com.tw"; err.hidden = false; return; }
    if (await trustHost(h, R.assess("https://" + h).level)) { $("wlInput").value = ""; $("wlPreview").innerHTML = ""; renderers.whitelist(); }
  });
  $("wlList").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-remove]");
    if (!b) return;
    const h = b.dataset.remove;
    if (!confirm(`要把 ${h} 從白名單移除嗎？\n移除後，在這個網站輸入密碼時會再次提醒你。`)) return;
    try { await Ext.send({ type: "removeTrusted", host: h }); toast(`已移除 ${h}`); renderers.whitelist(); } catch (err) { toast(errText(err)); }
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
    if (!confirm(`確定要清除全部 ${alertCache.length} 筆警報嗎？清除後無法復原。`)) return;
    try { await Ext.send({ type: "clearAlerts" }); toast("已清除全部警報"); renderers.alerts(); updateAlertBadge(); } catch (e) { toast(errText(e)); }
  });

  // ---------- 7. 防詐紀錄 ----------
  function recordItem(r) {
    const when = esc(fmtTime(r.time));
    if (r.type === "gmail") {
      const c = r.counts || {};
      const reasons = [];
      if (r.sender) reasons.push(...(r.sender.reasons || []).map((x) => `寄件人 ${r.sender.domain}：${x}`));
      (r.links || []).filter((l) => l.level !== "low").forEach((l) => l.reasons.forEach((x) => reasons.push(`${l.host}：${x}`)));
      return `<li class="item"><div class="item-main">
        <div class="item-title">✉️ Gmail 掃描：${r.linkCount} 個連結${r.sender ? `（寄件網域 ${esc(r.sender.domain)}）` : ""}</div>
        <div class="item-meta">${pill(r.level)} ${when}・高風險 ${c.high || 0}／可疑 ${c.medium || 0}／未發現異常 ${c.low || 0}</div>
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
    const blob = new Blob([JSON.stringify({ app: "密碼守門員", exportedAt: new Date().toISOString(), records: recs }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `密碼守門員-防詐紀錄-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(`已匯出 ${recs.length} 筆紀錄`);
  });
  $("recClear").addEventListener("click", () => {
    const n = Store.records().length;
    if (!n) { toast("目前沒有紀錄"); return; }
    if (!confirm(`確定要清除全部 ${n} 筆防詐紀錄嗎？清除後無法復原。`)) return;
    Store.clearRecords(); renderers.records(); toast("已清除全部紀錄");
  });

  // ---------- 8. 安全設定 ----------
  renderers.settings = async () => {
    $("siteOrigin").textContent = MMG_CONFIG.SITE_ORIGIN.replace(/^https?:\/\//, "");
    $("setKeepRecords").checked = Store.keepRecords;
    const blocked = needExt("setNeedExt", "擴充功能設定");
    $("setExt").hidden = blocked;
    if (blocked) return;
    try {
      const { settings } = await Ext.send({ type: "getSettings" });
      $("setEnabled").checked = settings.enabled;
      $("setMode").value = settings.mode;
      $("setRecord").checked = settings.recordAlerts;
    } catch (e) { $("setNeedExt").innerHTML = `<p class="err">${esc(errText(e))}</p>`; $("setExt").hidden = true; }
  };
  async function saveExt(patch, msg) {
    try { await Ext.send({ type: "setSettings", settings: patch }); toast(msg); if ("enabled" in patch) Ext.connect(); }
    catch (e) { toast(errText(e)); renderers.settings(); }
  }
  $("setEnabled").addEventListener("change", (e) => saveExt({ enabled: e.target.checked }, e.target.checked ? "密碼提醒已打開" : "密碼提醒已關閉"));
  $("setMode").addEventListener("change", (e) => saveExt({ mode: e.target.value }, e.target.value === "always" ? "已設定：每次輸入密碼都提醒" : "已設定：只在網址可疑時提醒"));
  $("setRecord").addEventListener("change", (e) => saveExt({ recordAlerts: e.target.checked }, e.target.checked ? "會記錄安全警報" : "不再記錄新的安全警報"));
  $("setKeepRecords").addEventListener("change", (e) => { Store.setKeepRecords(e.target.checked); toast(e.target.checked ? "會保存防詐紀錄" : "不再保存新的防詐紀錄"); });
  $("setWipe").addEventListener("click", () => {
    if (!confirm("確定要清除本網站的所有資料嗎？（防詐紀錄、已讀狀態、網站設定）\n擴充功能的白名單和警報不受影響。")) return;
    Store.wipe(); renderers.settings(); updateAlertBadge(); toast("已清除本網站的所有資料");
  });

  // ---------- 啟動 ----------
  route();
  Ext.connect();
})();
