// 防詐守門員 Android App 的畫面
// window.LinkGuard 由 App（WebActivity.java）提供；在一般瀏覽器測試時用下面的假物件代替。
(function () {
  const R = window.ScamGuardRisk;
  const B = window.LinkGuard || (() => {
    // 測試用：用網址參數模擬 App 傳進來的資料
    const q = new URLSearchParams(location.search);
    return {
      initial: () => JSON.stringify({ mode: q.get("mode") || "home", url: q.get("url") || "", shared: q.get("shared") || "", isDefault: q.get("default") === "1" }),
      isDefaultBrowser: () => q.get("default") === "1",
      requestDefaultBrowser: () => { window.__requested = true; },
      open: (u) => { window.__opened = u; },
      close: () => { window.__closed = true; },
      get: (k) => localStorage.getItem("lg." + k) || "",
      set: (k, v) => localStorage.setItem("lg." + k, v),
      toast: (m) => { window.__toast = m; },
    };
  })();

  const LEVEL = {
    high: { head: "⛔ 危險！這很可能是詐騙網站", pill: "高風險", advice: "不要打開，更不要輸入密碼、信用卡或驗證碼。若已輸入，請立刻改密碼並撥 165。" },
    medium: { head: "⚠️ 這個連結有點可疑", pill: "可疑", advice: "確定是你要去的網站再打開。不確定的話，自己打開官方 App 或手動輸入官方網址。" },
    low: { head: "✅ 看起來安全", pill: "未發現異常", advice: "沒有發現常見的詐騙特徵，但還是要小心，不要隨便輸入密碼。" },
  };

  const $app = document.getElementById("app");
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const json = (k, d) => { try { return JSON.parse(B.get(k) || "") || d; } catch { return d; } };
  const trusted = () => json("trusted", []);
  const autoOpen = () => B.get("autoOpen") !== "0";

  function extractUrl(text) {
    const t = String(text || "");
    const m = t.match(/https?:\/\/[^\s<>"'，。、）)]+/i) || t.match(/(?:^|\s)((?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"'，。、）)]*)?)/i);
    return m ? (m[1] || m[0]).trim() : "";
  }
  function withScheme(u) { return /^[a-z][a-z0-9+.-]*:/i.test(u) ? u : "https://" + u; }

  // 只記網域、風險、時間（最多 30 筆），不記完整網址
  function remember(r) {
    if (!r.host) return;
    const h = json("history", []);
    h.unshift({ host: r.host, level: r.level, time: Date.now() });
    B.set("history", JSON.stringify(h.slice(0, 30)));
  }

  function resultHtml(url, r) {
    const L = LEVEL[r.level];
    const shown = r.host ? esc(url).replace(esc(r.host), `<b>${esc(r.host)}</b>`) : esc(url);
    const items = r.reasons.map((t) => `<li class="bad">${esc(t)}</li>`).join("") + r.passed.slice(0, r.level === "low" ? 4 : 2).map((t) => `<li class="good">${esc(t)}</li>`).join("");
    return `<div class="head ${r.level}">${L.head}</div><div class="body">
      <div class="url">${shown}</div><ul class="reasons">${items}</ul><div class="tip">💡 ${esc(L.advice)}</div>`;
  }

  // ---------- 點連結時跳出的檢查視窗 ----------
  function renderCheck(url) {
    document.body.className = "check";
    R.setTrusted(trusted());
    const r = R.assess(url);
    remember(r);
    let html = `<div class="dialog">${resultHtml(url, r)}`;
    if (r.level === "low" && autoOpen()) {
      html += `<p class="small muted" id="countdown">正在用瀏覽器打開…</p><button class="btn ghost" id="stop">先不要打開</button></div></div>`;
      $app.innerHTML = html;
      const t = setTimeout(() => B.open(url), 900);
      document.getElementById("stop").addEventListener("click", () => { clearTimeout(t); renderCheck.manual(url, r); });
      return;
    }
    renderCheck.manual(url, r);
  }
  renderCheck.manual = (url, r) => {
    const high = r.level === "high";
    $app.innerHTML = `<div class="dialog">${resultHtml(url, r)}
      <button class="btn${high ? " danger" : ""}" id="leave">${high ? "不要打開（建議）" : "不要打開"}</button>
      <button class="btn ghost" id="go">${high ? "我確定這是真的網站，仍要打開" : "打開這個網站"}</button>
      ${r.host && r.level !== "high" && !R.isTrusted(r.host, trusted()) ? `<button class="btn ghost" id="trust">信任 ${esc(r.host)}，以後直接打開</button>` : ""}
      </div></div>`;
    document.getElementById("leave").addEventListener("click", () => B.close());
    const go = document.getElementById("go");
    go.addEventListener("click", () => {
      if (high && !go.dataset.sure) { go.dataset.sure = "1"; go.textContent = "再按一次：真的要打開這個高風險網站"; return; }
      B.open(url);
    });
    const tr = document.getElementById("trust");
    if (tr) tr.addEventListener("click", () => { addTrusted(r.host); B.open(url); });
  };

  function addTrusted(host) {
    const list = trusted();
    if (!list.includes(host)) list.push(host);
    B.set("trusted", JSON.stringify(list.slice(0, 300)));
  }

  // ---------- 主畫面 ----------
  function renderHome(shared) {
    document.body.className = "home";
    const on = B.isDefaultBrowser();
    const list = trusted();
    const hist = json("history", []);
    $app.innerHTML = `<div class="top">🛡️ 防詐守門員</div><div class="wrap">
      <div class="card">
        <div class="status ${on ? "on" : "off"}">${on ? "✅ 保護中：點連結會先經過防詐檢查" : "⚠️ 還沒開始保護"}</div>
        ${on ? `<p class="small muted">在簡訊、Email、其他 App 點連結時，會先檢查網址：安全的自動用瀏覽器打開，可疑的先警告你。</p>`
             : `<p class="small">把「防詐守門員」設成手機的<b>預設瀏覽器</b>，點連結時就會先經過檢查。不用擔心：檢查完會自動交給 Chrome 打開，用起來跟原本一樣。</p>
                <button class="btn" id="setDefault">設成預設瀏覽器</button>`}
      </div>
      <div class="card">
        <h2>💬 LINE 的連結也要保護</h2>
        <p class="small">LINE 平常是用自己內建的瀏覽器打開連結，不會經過防詐守門員。請在 LINE 的設定裡找到「<b>使用預設瀏覽器開啟連結</b>」並打開（通常在「LINE Labs」裡）。或者在 LINE 長按連結 →「分享」→ 選「防詐守門員」。</p>
      </div>
      <div id="sharedBox"></div>
      <div class="card">
        <h2>🔍 檢查網址</h2>
        <div class="row"><input type="text" id="url" inputmode="url" placeholder="貼上網址" autocomplete="off"><button class="btn" id="check">檢查</button></div>
        <div id="result"></div>
      </div>
      <div class="card">
        <h2>✅ 我信任的網站 <span class="muted small">（${list.length}）</span></h2>
        <p class="small muted">放真正的網址（例如學校網站）。網址很像但不一樣的假網站會被判斷成高風險。另外已經內建 ${R.OFFICIAL.length} 個常被假冒的真正網址。</p>
        <div class="row"><input type="text" id="wl" placeholder="例如 myschool.edu.tw" autocomplete="off"><button class="btn" id="wlAdd">加入</button></div>
        <ul class="list" id="wlList">${list.map((h) => `<li><span>${esc(h)}</span><button class="x" data-rm="${esc(h)}">移除</button></li>`).join("") || '<li class="muted small">還沒有加入</li>'}</ul>
      </div>
      <div class="card">
        <label class="toggle"><span><b>安全的連結自動打開</b><br><span class="small muted">關掉的話，每個連結都會先讓你確認</span></span><input type="checkbox" id="auto" ${autoOpen() ? "checked" : ""}></label>
      </div>
      <div class="card">
        <h2>🕘 最近檢查過的網站</h2>
        <ul class="list">${hist.slice(0, 10).map((h) => `<li><span>${esc(h.host)}</span><span class="pill ${h.level}">${LEVEL[h.level].pill}</span></li>`).join("") || '<li class="muted small">還沒有紀錄</li>'}</ul>
        ${hist.length ? '<button class="btn ghost" id="clearHist">清除紀錄</button>' : ""}
      </div>
      <p class="small muted">🔒 不需要網路權限，所有檢查都在手機上完成，不會把網址傳到任何地方。有疑慮請撥 165。</p>
    </div>`;

    const sd = document.getElementById("setDefault");
    if (sd) sd.addEventListener("click", () => B.requestDefaultBrowser());
    const check = () => {
      const raw = extractUrl(document.getElementById("url").value) || document.getElementById("url").value.trim();
      if (!raw) return;
      showInline(withScheme(raw));
    };
    document.getElementById("check").addEventListener("click", check);
    document.getElementById("url").addEventListener("keydown", (e) => { if (e.key === "Enter") check(); });
    document.getElementById("wlAdd").addEventListener("click", () => {
      const h = R.normalizeHost(document.getElementById("wl").value);
      if (!h) { B.toast("請輸入正確的網域，例如 myschool.edu.tw"); return; }
      addTrusted(h); B.toast("已加入 " + h); renderHome();
    });
    document.getElementById("wlList").addEventListener("click", (e) => {
      const b = e.target.closest("[data-rm]");
      if (!b) return;
      B.set("trusted", JSON.stringify(trusted().filter((x) => x !== b.dataset.rm)));
      renderHome();
    });
    document.getElementById("auto").addEventListener("change", (e) => B.set("autoOpen", e.target.checked ? "1" : "0"));
    const ch = document.getElementById("clearHist");
    if (ch) ch.addEventListener("click", () => { B.set("history", "[]"); renderHome(); });

    if (shared) {
      const u = extractUrl(shared);
      if (u) { document.getElementById("url").value = u; showInline(withScheme(u)); }
      else B.toast("分享的內容裡沒有找到網址");
    }
  }

  function showInline(url) {
    R.setTrusted(trusted());
    const r = R.assess(url);
    if (!r.host) { document.getElementById("result").innerHTML = '<p class="small err">這看起來不是網址，請再確認。</p>'; return; }
    remember(r);
    document.getElementById("result").innerHTML = `<div class="dialog inline">${resultHtml(url, r)}
      <button class="btn ghost" id="openIt">${r.level === "high" ? "仍要用瀏覽器打開（不建議）" : "用瀏覽器打開"}</button></div></div>`;
    document.getElementById("openIt").addEventListener("click", () => B.open(url));
  }

  window.onAppResume = () => { if (document.body.className === "home") renderHome(); };

  const init = JSON.parse(B.initial());
  if (init.mode === "check" && init.url) renderCheck(init.url);
  else renderHome(init.shared);
})();
