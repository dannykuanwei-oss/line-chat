// Gmail 帳號連線（Google 官方登入：Google Identity Services + Gmail API）
// - 只要求「唯讀」權限（gmail.readonly），不能寄信、刪信、改信。
// - 存取權杖只放在記憶體，關掉或重新整理網頁就消失，不寫進 localStorage。
// - 郵件內容只在瀏覽器裡分析，不儲存、不上傳到任何地方（只會從 Google 下載）。
window.GmailApi = (() => {
  const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
  const API = "https://gmail.googleapis.com/gmail/v1/users/me/";
  let token = null, expiresAt = 0, email = null, gisPromise = null;
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());

  const configured = () => !!(window.MMG_CONFIG && MMG_CONFIG.GOOGLE_CLIENT_ID);
  const connected = () => !!token && Date.now() < expiresAt;

  function loadGis() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    if (gisPromise) return gisPromise;
    gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { gisPromise = null; reject(new Error("GIS_LOAD_FAILED")); };
      document.head.append(s);
    });
    return gisPromise;
  }

  // 必須在使用者按按鈕時呼叫（瀏覽器才不會擋住 Google 的登入視窗）
  async function connect() {
    if (!configured()) throw new Error("NOT_CONFIGURED");
    await loadGis();
    const resp = await new Promise((resolve, reject) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: MMG_CONFIG.GOOGLE_CLIENT_ID,
        scope: SCOPE,
        callback: (r) => (r && r.error ? reject(new Error(r.error)) : resolve(r)),
        error_callback: (e) => reject(new Error((e && e.type) || "POPUP_FAILED")),
      });
      client.requestAccessToken();
    });
    if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPE)) throw new Error("SCOPE_DENIED");
    token = resp.access_token;
    expiresAt = Date.now() + (Number(resp.expires_in || 3600) - 60) * 1000;
    try {
      email = (await api("profile")).emailAddress;
    } catch (e) { token = null; throw e; }
    notify();
    return email;
  }

  function disconnect() {
    const t = token;
    token = null; email = null; expiresAt = 0;
    if (t && window.google && google.accounts && google.accounts.oauth2) {
      try { google.accounts.oauth2.revoke(t, () => {}); } catch { /* 撤銷失敗也沒關係，權杖本來就會過期 */ }
    }
    notify();
  }

  async function api(path, params) {
    if (!token) throw new Error("GMAIL_NOT_CONNECTED");
    const qs = params ? "?" + new URLSearchParams(params).toString() : "";
    const res = await fetch(API + path + qs, { headers: { Authorization: "Bearer " + token } });
    if (res.status === 401) { token = null; email = null; notify(); throw new Error("TOKEN_EXPIRED"); }
    if (res.status === 429) throw new Error("RATE_LIMITED");
    if (!res.ok) throw new Error("GMAIL_HTTP_" + res.status);
    return res.json();
  }

  function b64url(data) {
    const bin = atob(data.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder("utf-8").decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }

  // 把 Gmail API 的郵件結構攤平成 { from, subject, date, content }
  function flatten(msg) {
    const headers = {};
    (msg.payload && msg.payload.headers || []).forEach((h) => { headers[h.name.toLowerCase()] = h.value; });
    const html = [], text = [];
    (function walk(p) {
      if (!p) return;
      if (p.body && p.body.data) {
        try {
          if (p.mimeType === "text/html") html.push(b64url(p.body.data));
          else if (p.mimeType === "text/plain") text.push(b64url(p.body.data));
        } catch { /* 解不開的部分略過 */ }
      }
      (p.parts || []).forEach(walk);
    })(msg.payload);
    return {
      id: msg.id,
      from: headers.from || "",
      subject: headers.subject || "（沒有主旨）",
      date: headers.date || "",
      // 有 HTML 就用 HTML（看得到連結的真正網址），否則用純文字
      content: html.length ? html.join("\n") : text.join("\n"),
    };
  }

  // 讀取最近的郵件，onProgress(已完成, 總數)
  async function fetchRecent({ max = 20, query = "in:inbox" } = {}, onProgress) {
    const list = await api("messages", { maxResults: String(max), q: query });
    const ids = (list.messages || []).map((m) => m.id);
    const out = new Array(ids.length);
    let done = 0, next = 0;
    async function worker() {
      while (next < ids.length) {
        const i = next++;
        out[i] = flatten(await api("messages/" + encodeURIComponent(ids[i]), { format: "full" }));
        done++; onProgress && onProgress(done, ids.length);
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
    return out;
  }

  return {
    configured, connected, connect, disconnect, fetchRecent,
    get email() { return email; },
    onChange(fn) { listeners.add(fn); },
  };
})();
