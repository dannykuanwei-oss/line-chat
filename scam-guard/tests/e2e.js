// 端對端測試：真的把擴充功能載入 Chromium，點過網站上的每個功能。
// 執行：node scam-guard/tests/e2e.js [截圖資料夾]
// 需要：npm i -g playwright（或專案內安裝），並已安裝 Chromium。
const { chromium } = require("playwright");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SITE = path.join(ROOT, "website");
const EXT = path.join(ROOT, "extension");
const SHOTS = process.argv[2] || path.join(ROOT, "tests", "screenshots");
fs.mkdirSync(SHOTS, { recursive: true });

// 讀 _headers 裡的 CSP，測試時套用同樣的安全標頭，確保 Netlify 上不會被擋
const csp = fs.readFileSync(path.join(SITE, "_headers"), "utf8").match(/Content-Security-Policy:\s*(.+)/)[1].trim();
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".zip": "application/zip", ".webmanifest": "application/manifest+json", ".txt": "text/plain" };

const siteServer = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p === "/") p = "/index.html";
  const f = path.join(SITE, path.normalize(p));
  if (!f.startsWith(SITE) || !fs.existsSync(f)) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream", "Content-Security-Policy": csp });
  fs.createReadStream(f).pipe(res);
});
// 模擬一個「要你輸入密碼」的網站
const loginServer = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end('<h1>登入</h1><input id="user"><input type="password" id="pw">');
});

let fail = 0, pass = 0;
function check(cond, msg) { if (cond) { pass++; console.log("✔ " + msg); } else { fail++; console.log("✖ " + msg); } }

(async () => {
  await new Promise((r) => siteServer.listen(8123, r));
  await new Promise((r) => loginServer.listen(8124, r));
  const BASE = "http://localhost:8123/";

  const ctx = await chromium.launchPersistentContext("", {
    headless: false,
    args: ["--headless=new", `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
    acceptDownloads: true,
  });
  const errors = [];
  ctx.on("page", (p) => {
    p.on("pageerror", (e) => errors.push(`${p.url()}: ${e.message}`));
    p.on("console", (m) => { if (m.type() === "error" && !/status of 401/.test(m.text())) errors.push(`${p.url()}: ${m.text()}`); });
    p.on("dialog", (d) => d.accept());
  });

  // 這個瀏覽器測的是「有擴充功能」的完整版：把網站設定的 EXTENSION_ENABLED 打開
  const extOnConfig = () => fs.readFileSync(path.join(SITE, "js/config.js"), "utf8").replace("EXTENSION_ENABLED: false", "EXTENSION_ENABLED: true");
  const extOffConfig = () => fs.readFileSync(path.join(SITE, "js/config.js"), "utf8").replace("EXTENSION_ENABLED: true", "EXTENSION_ENABLED: false");
  await ctx.route("**/js/config.js", (r) => r.fulfill({ contentType: "text/javascript", body: extOnConfig() }));
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker");
  const extId = sw.url().split("/")[2];
  await new Promise((r) => setTimeout(r, 800));

  // ---- 安裝 ----
  check(ctx.pages().some((p) => p.url().endsWith("/welcome.html")), "安裝後自動打開授權頁");

  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(BASE + "#/dashboard");
  await page.waitForFunction(() => document.getElementById("topStatus").textContent !== "偵測中…");
  check(await page.textContent("#topStatus") === "尚未授權", "授權前：網站顯示「尚未授權」");

  // 一鍵下載：先確認隱私權，同意後才自動下載
  await page.click("#dDownload a[download]");
  check(await page.isVisible("#privacy") && await page.isDisabled("#privacyOk"), "一鍵下載：先跳出隱私權確認，沒勾同意不能繼續");
  await page.click("#privacyCancel");
  check(await page.isHidden("#privacy"), "一鍵下載：按取消就不下載");
  await page.click("#dDownload a[download]");
  await page.check("#privacyAgree");
  const [zdl] = await Promise.all([page.waitForEvent("download"), page.click("#privacyOk")]);
  check(zdl.suggestedFilename() === "password-gatekeeper-extension.zip", "一鍵下載：同意後自動下載擴充功能");
  await page.screenshot({ path: path.join(SHOTS, "privacy.png") });
  const [zdl2] = await Promise.all([page.waitForEvent("download"), page.click("#dDownload a[download]")]);
  check(!!zdl2 && await page.isHidden("#privacy"), "一鍵下載：同意過一次，下次直接下載");

  // 授權前輸入密碼不會跳提醒
  const login = await ctx.newPage();
  await login.goto("http://localhost:8124/");
  await login.click("#pw");
  await login.waitForTimeout(400);
  check(await login.evaluate(() => document.body.children.length) === 3, "授權前：點密碼欄位不會跳提醒");

  // ---- 0. 一鍵開始設定 ----
  await page.goto(BASE + "#/setup");
  await page.waitForSelector("#stepInstall.done");
  check(await page.isVisible("#navSetupBadge"), "設定精靈：選單顯示「未完成」");
  check(await page.getAttribute("#stepConsent", "class") === "step current", "設定精靈：第 1 步自動打勾，停在第 2 步");
  check((await page.textContent("#stepGmailText")).includes("還沒設定 Google 登入") && !(await page.$("#wGmail")), "設定精靈：Gmail 未設定時明確標示，不放假按鈕");
  // 模擬「網站開著時才安裝擴充功能」：拿掉標記，讓背景程式補注入
  await page.evaluate(() => document.documentElement.removeAttribute("data-mmg-ext-id"));
  const injected = await sw.evaluate(() => injectBridge());
  check(injected >= 1 && !!(await page.getAttribute("html", "data-mmg-ext-id")), "安裝後會自動通知已開著的網站分頁（不用重新整理）");

  const [welcome] = await Promise.all([ctx.waitForEvent("page"), page.click("#wConsent")]);
  await welcome.waitForLoadState();
  check(welcome.url() === `chrome-extension://${extId}/welcome.html`, "設定精靈：「開啟授權頁」會打開擴充功能授權頁");
  check(await welcome.isDisabled("#ok"), "沒勾選同意前，「同意並啟用」按鈕不能按");
  await welcome.check("#agree");
  await welcome.click("#ok");
  check(await welcome.isVisible("#done"), "按下同意後顯示已啟用");
  try { await welcome.click("#back"); } catch { /* 授權頁會自己關掉 */ }
  await page.waitForSelector("#stepConsent.done", { timeout: 8000 });
  check(true, "設定精靈：授權後自動打勾（背景偵測，不用重新整理）");
  check(welcome.isClosed(), "授權頁的「回到網站」會切回原本的分頁並關閉授權頁");
  check(await page.isVisible("#setupDone") && await page.isHidden("#navSetupBadge"), "設定精靈：顯示設定完成，選單的「未完成」消失");
  check(await page.textContent("#topStatus") === "保護中", "授權後：網站顯示「保護中」");
  await page.screenshot({ path: path.join(SHOTS, "setup.png"), fullPage: true });

  // ---- 4. 擴充功能連線 ----
  await page.goto(BASE + "#/extension");
  await page.waitForSelector("#xTest");
  const statusText = await page.textContent("#extStatus");
  check(statusText.includes(extId) && statusText.includes("2.2.4"), "連線狀態顯示擴充功能 ID 與版本");
  await page.click("#xTest");
  await page.waitForFunction(() => /連線正常/.test(document.getElementById("toast").textContent));
  check(true, "「測試連線」成功（chrome.runtime.sendMessage ↔ onMessageExternal）");
  await page.screenshot({ path: path.join(SHOTS, "extension.png") });

  // ---- 2. 網址風險檢查 ----
  await page.goto(BASE + "#/check");
  await page.fill("#checkUrl", "line-account-verify.xyz/login");
  await page.click("#checkForm button");
  await page.waitForSelector("#checkResult .result");
  const res = await page.textContent("#checkResult");
  check(res.includes("高風險") && /不是官方網站|很像/.test(res) && res.includes("沒有寫 http"), "網址檢查：判斷高風險並列出理由");
  await page.screenshot({ path: path.join(SHOTS, "check.png"), fullPage: true });
  await page.fill("#checkUrl", "");
  await page.click("#checkForm button");
  check(await page.isVisible("#checkErr"), "網址檢查：空白輸入會顯示錯誤");

  // 從檢查結果加入白名單
  await page.fill("#checkUrl", "https://www.cathaybk.com.tw/");
  await page.click("#checkForm button");
  await page.waitForSelector("[data-act=trust]");
  await page.click("[data-act=trust]");
  await page.waitForFunction(() => /已加入白名單/.test(document.querySelector("[data-act=trust]").textContent));
  check(true, "網址檢查：「加入白名單」按鈕有效");

  // ---- 3. Gmail 手動連結掃描 ----
  const SECRET = "這是郵件正文的秘密標記-12345";
  await page.goto(BASE + "#/gmail");
  check(await page.textContent("#gStatePill") === "尚未設定" && (await page.textContent("#gConn")).includes("目前無法直接連結 Gmail") && !(await page.$("#gConnect")), "Gmail：沒設定 Google 登入時明確標示「尚未設定」，不放假按鈕");
  await page.fill("#gSender", "國泰世華銀行 <cathay.service@gmail.com>");
  await page.fill("#gBody", `<p>${SECRET}</p><p>您的帳戶異常，請立即 <a href="https://cathay-verify.top/login">https://www.cathaybk.com.tw</a> 驗證。</p>
    客服：https://line.me/ti/p/abc 、短網址 https://reurl.cc/xyz。`);
  await page.click("#gScan");
  await page.waitForSelector("#gResult .result");
  const g = await page.textContent("#gResult");
  check(g.includes("找到 3 個連結"), "Gmail：找出 3 個連結（含 HTML 連結和純文字網址）");
  check(g.includes("實際會連到「cathay-verify.top」"), "Gmail：抓到「顯示網址 ≠ 實際網址」");
  check(g.includes("卻是用免費信箱"), "Gmail：抓到寄件人用免費信箱冒充銀行");
  check(g.includes("帳號出問題或被凍結"), "Gmail：抓到內容的詐騙話術");
  await page.screenshot({ path: path.join(SHOTS, "gmail.png"), fullPage: true });
  const stored = await page.evaluate(() => localStorage.getItem("mmg.v1"));
  check(!stored.includes(SECRET) && !stored.includes("帳戶異常"), "Gmail：郵件正文沒有被存進 localStorage");
  await page.click("#gClear");
  check(await page.inputValue("#gBody") === "" && (await page.textContent("#gResult")) === "", "Gmail：「清除內容」有效");

  // 原始郵件（quoted-printable）
  await page.fill("#gBody", 'From: "LINE" <no-reply@line-security.xyz>\nContent-Transfer-Encoding: quoted-printable\n\n<a href=3D"https://line-secu=\nrity.xyz/verify">=E7=99=BB=E5=85=A5</a>');
  await page.click("#gScan");
  await page.waitForSelector("#gResult .result");
  const g2 = await page.textContent("#gResult");
  check(g2.includes("quoted-printable") && g2.includes("line-security.xyz") && g2.includes("寄件人"), "Gmail：可解析「顯示原始郵件」格式並自動讀取寄件人");

  // ---- 3b. Gmail 帳號連線（模擬 Google 登入與 Gmail API）----
  const b64url = (t) => Buffer.from(t, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const MAILS = {
    m1: { id: "m1", payload: { mimeType: "multipart/alternative", headers: [{ name: "From", value: "國泰世華 <alert@cathay-secure.xyz>" }, { name: "Subject", value: "【重要】帳戶異常通知" }, { name: "Date", value: "Tue, 1 Dec 2026 09:00:00 +0800" }],
      parts: [{ mimeType: "text/plain", body: { data: b64url("您的帳戶異常") } }, { mimeType: "text/html", body: { data: b64url('<p>您的帳戶異常，請立即</p><a href="https://cathay-secure.xyz/login">https://www.cathaybk.com.tw</a>') } }] } },
    m3: { id: "m3", payload: { mimeType: "text/plain", headers: [{ name: "From", value: "幸運抽獎中心 <lucky@example.com>" }, { name: "Subject", value: "恭喜您中獎" }],
      body: { data: b64url("恭喜您中獎了！請於24小時內加LINE：lucky888 領取獎金，並提供手機收到的驗證碼。") } } },
    m2: { id: "m2", payload: { mimeType: "text/plain", headers: [{ name: "From", value: "LINE <no-reply@line.me>" }, { name: "Subject", value: "LINE 通知" }], body: { data: b64url("查看訊息 https://line.me/R/abc") } } },
  };
  const FAKE_GIS = `window.google = { accounts: { oauth2: {
    initTokenClient(cfg) { window.__gisCfg = { client_id: cfg.client_id, scope: cfg.scope }; return { requestAccessToken() { setTimeout(() => cfg.callback({ access_token: "fake-token", expires_in: 3599, scope: cfg.scope }), 50); } }; },
    hasGrantedAllScopes(r, s) { return r.scope.split(" ").includes(s); },
    revoke(t, cb) { window.__revoked = t; cb && cb(); } } } };`;
  const apiCalls = [];
  let expireToken = false;
  const gp = await ctx.newPage();
  await gp.setViewportSize({ width: 1280, height: 860 });
  // 網站有 Service Worker，要在整個瀏覽器層級攔截才攔得到
  const fakeConfig = (r) => r.fulfill({ contentType: "text/javascript", body: extOnConfig().replace('GOOGLE_CLIENT_ID: ""', 'GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com"') });
  await ctx.route("**/js/config.js", fakeConfig);
  await gp.route("https://accounts.google.com/gsi/client", (r) => r.fulfill({ contentType: "text/javascript", body: FAKE_GIS }));
  await gp.route("https://gmail.googleapis.com/**", (r) => {
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization" };
    const req = r.request();
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    apiCalls.push({ method: req.method(), url: req.url(), auth: req.headers()["authorization"] });
    if (expireToken) return r.fulfill({ status: 401, headers: cors, body: "{}" });
    const u = new URL(req.url());
    const tail = u.pathname.replace("/gmail/v1/users/me/", "");
    let body;
    if (tail === "profile") body = { emailAddress: "test@example.com" };
    else if (tail === "messages") body = { messages: [{ id: "m1" }, { id: "m2" }, { id: "m3" }] };
    else body = MAILS[tail.replace("messages/", "")];
    r.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify(body) });
  });
  await gp.goto(BASE + "#/gmail");
  await gp.waitForSelector("#gConnect");
  check(await gp.textContent("#gStatePill") === "尚未連接", "Gmail 帳號：設定好 OAuth 後顯示「尚未連接」與連結按鈕");
  await gp.click("#gConnect");
  await gp.waitForFunction(() => document.getElementById("gStatePill").textContent === "已連結");
  const gis = await gp.evaluate(() => window.__gisCfg);
  check(gis.client_id === "test-client.apps.googleusercontent.com" && gis.scope === "https://www.googleapis.com/auth/gmail.readonly", "Gmail 帳號：用設定的用戶端 ID、只要求唯讀權限");
  check((await gp.textContent("#gConn")).includes("test@example.com"), "Gmail 帳號：連結後顯示帳號");
  await gp.click("#gApiRun");
  await gp.waitForSelector("#gApiResult .mail-item");
  const gr = await gp.textContent("#gApiResult");
  check(gr.includes("掃描了 3 封郵件") && gr.includes("高風險 2 封"), "Gmail 帳號：掃描最近郵件並統計風險");
  check(gr.includes("恭喜您中獎") && gr.includes("內容：跟你要驗證碼") && gr.includes("內容：說你中獎了要你領獎"), "Gmail 帳號：沒有連結的詐騙信，也能從內容話術抓出來");
  const first = await gp.textContent("#gApiResult .mail-item");
  check(first.includes("帳戶異常通知") && first.includes("實際會連到「cathay-secure.xyz」"), "Gmail 帳號：高風險的信排第一並列出理由");
  check(apiCalls.length === 5 && apiCalls.every((c) => c.method === "GET" && c.auth === "Bearer fake-token"), "Gmail 帳號：只用 GET 讀取，帶正確權杖");
  await gp.screenshot({ path: path.join(SHOTS, "gmail-connected.png"), fullPage: true });
  const ls = await gp.evaluate(() => localStorage.getItem("mmg.v1"));
  check(!ls.includes("帳戶異常") && !ls.includes("fake-token") && ls.includes('"source":"api"'), "Gmail 帳號：主旨、內容、權杖都沒有存進 localStorage，只存結果");
  await gp.goto(BASE + "#/setup");
  await gp.waitForSelector("#stepGmail.done");
  check((await gp.textContent("#stepGmailText")).includes("test@example.com"), "設定精靈：Gmail 連結後第 3 步打勾");
  await gp.goto(BASE + "#/dashboard");
  await gp.waitForFunction(() => document.getElementById("dGmail").textContent === "已連結");
  check(true, "安全總部：顯示 Gmail 已連結");
  await gp.goto(BASE + "#/gmail");
  expireToken = true;
  await gp.click("#gApiRun");
  await gp.waitForFunction(() => document.getElementById("gStatePill").textContent === "尚未連接");
  check((await gp.textContent("#gApiErr")).includes("過期"), "Gmail 帳號：權杖過期時顯示原因並回到未連接");
  expireToken = false;
  await gp.click("#gConnect");
  await gp.waitForFunction(() => document.getElementById("gStatePill").textContent === "已連結");
  await gp.click("#gDisconnect");
  check(await gp.evaluate(() => window.__revoked) === "fake-token" && await gp.textContent("#gStatePill") === "尚未連接", "Gmail 帳號：「中斷連線」會撤銷授權");
  await gp.close();
  await ctx.unroute("**/js/config.js", fakeConfig);

  // ---- 5. 白名單 ----
  await page.goto(BASE + "#/whitelist");
  await page.waitForSelector("#wlList li");
  check((await page.textContent("#wlList")).includes("www.cathaybk.com.tw"), "白名單：顯示剛剛加入的網站");
  await page.fill("#wlInput", "bad host");
  await page.click("#wlForm button");
  check(await page.isVisible("#wlErr"), "白名單：不正確的網域會顯示錯誤");
  await page.fill("#wlInput", "https://LINE.me/some/path");
  await page.click("#wlForm button");
  await page.waitForFunction(() => document.getElementById("wlList").textContent.includes("line.me"));
  check(true, "白名單：輸入網址會自動轉成網域並加入");
  const stTrusted = await sw.evaluate(() => chrome.storage.local.get("trusted"));
  check(stTrusted.trusted.includes("line.me"), "白名單：確實存進 chrome.storage.local");
  await page.screenshot({ path: path.join(SHOTS, "whitelist.png"), fullPage: true });
  await page.click('[data-remove="www.cathaybk.com.tw"]');
  await page.click("#askOk");
  await page.waitForFunction(() => !document.getElementById("wlList").textContent.includes("cathaybk"));
  check(true, "白名單：「移除」按鈕有效");

  // ---- 密碼提醒 + 6. 安全警報中心 ----
  await login.reload();
  await login.click("#pw");
  await login.waitForTimeout(500);
  check(await login.evaluate(() => document.body.children.length) === 4, "授權後：點密碼欄位會跳出提醒");
  await login.screenshot({ path: path.join(SHOTS, "warning.png") });
  await login.keyboard.press("Tab"); // 提醒視窗的「離開」按鈕已取得焦點，Tab 到「繼續」
  await login.keyboard.press("Enter");
  await login.waitForTimeout(300);
  check(await login.evaluate(() => document.activeElement && document.activeElement.id) === "pw", "按「繼續輸入」後回到密碼欄位");

  await page.goto(BASE + "#/alerts");
  await page.waitForSelector("#alList .item");
  const al = await page.textContent("#alList");
  check(al.includes("localhost") && al.includes("你選擇繼續輸入"), "警報中心：顯示提醒事件和使用者的選擇");
  check(await page.isVisible("#navAlertBadge") && (await page.textContent("#navAlertBadge")) === "1", "警報中心：選單顯示 1 筆未讀");
  const alertsRaw = JSON.stringify(await sw.evaluate(() => chrome.storage.local.get("alerts")));
  check(!alertsRaw.includes("8124/") || !alertsRaw.includes("pathname"), "警報只記錄網域，不記錄完整網址");
  await page.screenshot({ path: path.join(SHOTS, "alerts.png"), fullPage: true });
  await page.selectOption("#alFilter", "low");
  check((await page.textContent("#alList")).includes("沒有符合篩選"), "警報中心：篩選有效");
  await page.selectOption("#alFilter", "all");
  await page.click("#alRead");
  check(await page.isHidden("#navAlertBadge"), "警報中心：「全部標為已讀」有效");
  await page.click("#alList [data-recheck]");
  await page.waitForSelector("#checkResult .result");
  check(page.url().endsWith("#/check") && (await page.inputValue("#checkUrl")) === "http://localhost", "警報中心：「再檢查一次」會帶入網址檢查");
  await page.goto(BASE + "#/alerts");
  await page.waitForSelector("#alList .item");
  await page.click("#alClear");
  await page.click("#askOk");
  await page.waitForFunction(() => document.getElementById("alList").textContent.includes("目前沒有警報"));
  check(true, "警報中心：「清除全部警報」有效");

  // ---- 8. 安全設定 ----
  await page.goto(BASE + "#/settings");
  await page.waitForSelector("#setExt:not([hidden])");
  await page.selectOption("#setMode", "risky");
  await page.waitForTimeout(300);
  check((await sw.evaluate(() => chrome.storage.local.get("mode"))).mode === "risky", "設定：提醒時機存進擴充功能");
  await page.uncheck("#setEnabled");
  await page.waitForFunction(() => document.getElementById("topStatus").textContent === "提醒已關閉");
  check(true, "設定：關閉密碼提醒，網站狀態同步更新");
  await login.reload(); await login.click("#pw"); await login.waitForTimeout(400);
  check(await login.evaluate(() => document.body.children.length) === 3, "設定：關閉後點密碼欄位不再提醒");
  await page.check("#setEnabled");
  await page.waitForFunction(() => document.getElementById("topStatus").textContent === "保護中");
  await page.selectOption("#setMode", "always");
  await page.uncheck("#setRecord");
  await page.waitForTimeout(300);
  await login.reload(); await login.click("#pw"); await login.waitForTimeout(400);
  await login.keyboard.press("Enter"); // 離開
  await login.waitForTimeout(300);
  check((await sw.evaluate(() => chrome.storage.local.get("alerts"))).alerts.length === 0, "設定：關閉「記錄安全警報」後不再記錄");
  await page.check("#setRecord");
  await page.uncheck("#setKeepRecords");
  await page.goto(BASE + "#/check");
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem("mmg.v1")).records.length);
  await page.fill("#checkUrl", "example.com"); await page.click("#checkForm button");
  await page.waitForSelector("#checkResult .result");
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem("mmg.v1")).records.length);
  check(before === after, "設定：關閉「保存防詐紀錄」後不再記錄");
  await page.goto(BASE + "#/settings");
  await page.check("#setKeepRecords");
  await page.screenshot({ path: path.join(SHOTS, "settings.png"), fullPage: true });

  // ---- 7. 防詐紀錄 ----
  await page.goto(BASE + "#/records");
  const n = await page.locator("#recList .item").count();
  check(n >= 4, `防詐紀錄：有 ${n} 筆紀錄`);
  await page.selectOption("#recFilter", "gmail");
  const gmailRecs = await page.evaluate(() => JSON.parse(localStorage.getItem("mmg.v1")).records.filter((r) => r.type === "gmail").length);
  check(await page.locator("#recList .item").count() === gmailRecs && gmailRecs === 3, `防詐紀錄：類型篩選有效（Gmail ${gmailRecs} 筆）`);
  await page.selectOption("#recFilter", "all");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#recExport")]);
  const exported = JSON.parse(fs.readFileSync(await dl.path(), "utf8"));
  check(exported.records.length === n && !JSON.stringify(exported).includes(SECRET), "防詐紀錄：匯出 JSON 有效，且不含郵件正文");
  await page.locator("#recList [data-del]").first().click();
  check(await page.locator("#recList .item").count() === n - 1, "防詐紀錄：單筆刪除有效");

  // ---- 1. 安全總部 ----
  await page.goto(BASE + "#/dashboard");
  await page.waitForFunction(() => document.getElementById("dTrusted").textContent !== "—");
  check(await page.textContent("#dTrusted") === "1" && await page.textContent("#dExt") === "保護中", "安全總部：顯示真實的白名單數與連線狀態");
  check(Number(await page.textContent("#dToday")) === n - 1, "安全總部：今日檢查數與紀錄相符");
  await page.fill("#quickUrl", "https://paypa1.com");
  await page.click("#quickCheck button");
  await page.waitForSelector("#checkResult .result");
  check((await page.textContent("#checkResult")).includes("相似的字"), "安全總部：快速檢查會跳到檢查頁並顯示結果");
  await page.goto(BASE + "#/dashboard");
  await page.waitForFunction(() => document.getElementById("dTrusted").textContent !== "—");
  await page.screenshot({ path: path.join(SHOTS, "dashboard.png"), fullPage: true });

  await page.goto(BASE + "#/records");
  await page.click("#recClear");
  check(await page.isVisible("#ask") && (await page.textContent("#askMsg")).includes("清除全部"), "確認視窗：在頁面內顯示（不靠瀏覽器 confirm）");
  await page.click("#askCancel");
  check(await page.isHidden("#ask") && (await page.locator("#recList .item").count()) > 0, "確認視窗：按「取消」不會刪除");
  await page.click("#recClear");
  await page.click("#askOk");
  check((await page.textContent("#recList")).includes("還沒有紀錄"), "防詐紀錄：「清除全部紀錄」有效");

  // ---- 安全：其他網站不能和擴充功能通訊 ----
  const evil = await ctx.newPage();
  await evil.route("https://evil.example/**", (r) => r.fulfill({ contentType: "text/html", body: "<p>evil</p>" }));
  await evil.goto("https://evil.example/");
  const evilCan = await evil.evaluate(() => !!(window.chrome && chrome.runtime && chrome.runtime.sendMessage));
  const evilAttr = await evil.evaluate(() => document.documentElement.getAttribute("data-mmg-ext-id"));
  check(!evilCan && !evilAttr, "安全：其他網站拿不到擴充功能 ID，也無法傳訊息");

  // ---- 9. 手機版面 ----
  const m = await ctx.newPage();
  await m.setViewportSize({ width: 390, height: 844 });
  await m.goto(BASE + "#/dashboard");
  await m.waitForTimeout(500);
  check(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "手機：沒有橫向捲動");
  await m.screenshot({ path: path.join(SHOTS, "mobile-dashboard.png") });
  await m.click("#menuBtn");
  await m.waitForTimeout(300);
  check(await m.evaluate(() => document.getElementById("sidebar").classList.contains("open")), "手機：選單按鈕可打開側邊選單");
  await m.screenshot({ path: path.join(SHOTS, "mobile-menu.png") });
  await m.click('.sidebar a[data-page="gmail"]');
  await m.waitForTimeout(300);
  check(m.url().endsWith("#/gmail") && !(await m.evaluate(() => document.getElementById("sidebar").classList.contains("open"))), "手機：點選單項目會切換頁面並關閉選單");
  for (const p of ["check", "gmail", "extension", "whitelist", "alerts", "records", "settings"]) {
    await m.goto(BASE + "#/" + p); await m.waitForTimeout(150);
    if (!(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))) { check(false, `手機：${p} 頁有橫向捲動`); }
  }
  const t = await ctx.newPage();
  await t.setViewportSize({ width: 820, height: 1180 });
  await t.goto(BASE + "#/check");
  check(await t.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "平板：沒有橫向捲動");

  // ---- 安裝到手機（PWA）----
  const { devices } = require("playwright");
  const phoneBrowser = await chromium.launch();
  const android = await phoneBrowser.newContext({ ...devices["Pixel 7"] });
  await android.route("**/js/config.js", (r) => r.fulfill({ contentType: "text/javascript", body: extOffConfig() }));
  const ap = await android.newPage();
  ap.on("pageerror", (e) => errors.push(`android: ${e.message}`));
  await ap.goto(BASE + "#/dashboard");
  const mani = await ap.evaluate(async () => { const l = document.querySelector('link[rel=manifest]'); const r = await fetch(l.href); return r.json(); });
  check(mani.display === "standalone" && mani.icons.some((i) => i.sizes === "512x512") && mani.icons.some((i) => i.purpose === "maskable"), "手機：網站有可安裝的 App 設定（名稱、圖示、獨立視窗）");
  const ready = await ap.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  check(ready, "手機：離線用的 Service Worker 已啟用");
  check(await ap.isHidden("#dDownload"), "手機：不顯示手機不能用的擴充功能下載");
  check((await ap.textContent("#dInstall")).includes("安裝應用程式"), "手機：瀏覽器還沒提供一鍵安裝時，顯示選單安裝方法");
  // 模擬 Chrome 的「可以安裝」事件
  await ap.evaluate(() => {
    const e = new Event("beforeinstallprompt", { cancelable: true });
    e.prompt = () => { window.__prompted = true; return Promise.resolve(); };
    e.userChoice = Promise.resolve({ outcome: "accepted" });
    window.dispatchEvent(e);
  });
  await ap.waitForSelector("#dInstall [data-install]");
  check((await ap.textContent("#dInstall [data-install]")) === "一鍵安裝到手機", "手機：Android 顯示「一鍵安裝到手機」按鈕");
  await ap.screenshot({ path: path.join(SHOTS, "android-install.png") });
  await ap.click("#dInstall [data-install]");
  check(await ap.evaluate(() => window.__prompted === true), "手機：按下按鈕會叫出 Chrome 的安裝視窗");
  // 網站預設不顯示擴充功能（EXTENSION_ENABLED: false）
  const navText = await ap.evaluate(() => [...document.querySelectorAll(".sidebar a[data-page]")].filter((a) => !a.hidden).map((a) => a.textContent.trim()).join("|"));
  check(!/擴充功能|警報|一鍵開始設定/.test(navText) && /網址風險檢查/.test(navText) && /Gmail/.test(navText) && /防詐紀錄/.test(navText) && /網站白名單/.test(navText), "不顯示擴充功能：選單只剩網址檢查、Gmail、白名單、防詐紀錄等");
  // 沒有擴充功能也能用白名單：加入真正網址 → 很像的假網址變高風險
  await ap.goto(BASE + "#/whitelist");
  await ap.waitForSelector("#wlBuiltin .chip");
  check((await ap.textContent("#wlBuiltin")).includes("shopee.tw"), "白名單（無擴充功能）：顯示內建的真正網址");
  await ap.fill("#wlSearch", "銀行");
  check(!(await ap.textContent("#wlBuiltin")).includes("shopee.tw") && (await ap.textContent("#wlBuiltin")).includes("esunbank"), "白名單：內建清單可以搜尋");
  await ap.fill("#wlInput", "https://myschool.edu.tw/home");
  await ap.click("#wlForm button");
  await ap.waitForFunction(() => document.getElementById("wlList").textContent.includes("myschool.edu.tw"));
  check(await ap.evaluate(() => JSON.parse(localStorage.getItem("mmg.v1")).trusted.includes("myschool.edu.tw")), "白名單（無擴充功能）：存在網站的瀏覽器裡");
  await ap.goto(BASE + "#/check");
  await ap.fill("#checkUrl", "https://myschoo1.edu.tw/login");
  await ap.click("#checkForm button");
  await ap.waitForSelector("#checkResult .result");
  const fakeRes = await ap.textContent("#checkResult");
  check(fakeRes.includes("高風險") && fakeRes.includes("myschool.edu.tw") && fakeRes.includes("很像"), "白名單：網址很像但不一樣 → 判斷為高風險假冒");
  await ap.screenshot({ path: path.join(SHOTS, "lookalike.png"), fullPage: true });
  await ap.fill("#checkUrl", "https://myschool.edu.tw/login");
  await ap.click("#checkForm button");
  await ap.waitForFunction(() => /個人白名單/.test(document.getElementById("checkResult").textContent));
  check(true, "白名單：真正的網址顯示「在你的個人白名單裡」");
  await ap.goto(BASE + "#/whitelist");
  await ap.waitForSelector("#wlList [data-remove]");
  await ap.click("#wlList [data-remove]");
  await ap.click("#askOk");
  await ap.waitForFunction(() => !document.getElementById("wlList").textContent.includes("myschool"));
  check(true, "白名單（無擴充功能）：可以移除");
  // 從 LINE 等 App「分享」進來
  await ap.goto(BASE + "?text=" + encodeURIComponent("快來領獎 https://faceb00k-login.xyz/gift 限時"));
  await ap.waitForSelector("#checkResult .result");
  check(ap.url().endsWith("#/check") && !ap.url().includes("?") && (await ap.textContent("#checkResult")).includes("faceb00k-login.xyz") && (await ap.textContent("#checkResult")).includes("高風險"), "分享進來：自動找出網址並檢查，網址列不留分享內容");
  const shareMani = await ap.evaluate(async () => (await fetch(document.querySelector("link[rel=manifest]").href)).json());
  check(shareMani.share_target && shareMani.share_target.method === "GET" && shareMani.share_target.params.text === "text", "手機 App 設定有「分享到防詐守門員」");
  // 貼上並檢查
  await android.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE.replace(/\/$/, "") });
  await ap.evaluate(() => navigator.clipboard.writeText("你的包裹地址有誤，請點 shopee-tw.com/fix 更新"));
  await ap.click("#pasteCheck");
  await ap.waitForFunction(() => document.getElementById("checkResult").textContent.includes("shopee-tw.com"));
  check((await ap.textContent("#checkResult")).includes("高風險") && (await ap.inputValue("#checkUrl")) === "shopee-tw.com/fix", "「貼上並檢查」：從剪貼簿的文字找出網址並檢查");
  await ap.goto(BASE + "#/dashboard");
  check(await ap.isHidden("#topStatus") && await ap.locator('.stat[href="#/extension"]').isHidden() && await ap.locator('.stat[href="#/alerts"]').isHidden(), "不顯示擴充功能：首頁沒有擴充功能、警報的卡片");
  await ap.goto(BASE + "#/extension");
  await ap.waitForTimeout(300);
  check(ap.url().endsWith("#/dashboard") && await ap.isVisible("#page-dashboard"), "不顯示擴充功能：直接打擴充功能頁的網址會回到首頁");
  await ap.goto(BASE + "#/settings");
  check(!(await ap.locator("#page-settings").innerText()).includes("擴充功能"), "不顯示擴充功能：設定頁沒有擴充功能選項");
  await ap.goto(BASE + "#/check");
  await ap.fill("#checkUrl", "example.com"); await ap.click("#checkForm button");
  await ap.waitForSelector("#checkResult .result");
  check(!(await ap.textContent("#checkResult")).includes("擴充功能"), "不顯示擴充功能：檢查結果不會提到擴充功能");
  await ap.goto(BASE + "#/dashboard");
  await ap.screenshot({ path: path.join(SHOTS, "no-extension.png") });
  await ap.reload(); await ap.waitForTimeout(300);
  await android.setOffline(true);
  await ap.reload();
  await ap.goto(BASE + "#/check");
  await ap.fill("#checkUrl", "https://paypa1.com");
  await ap.click("#checkForm button");
  await ap.waitForSelector("#checkResult .result");
  check((await ap.textContent("#checkResult")).includes("高風險"), "手機：沒有網路時也能打開並檢查網址");
  await android.setOffline(false);
  const ios = await phoneBrowser.newContext({ ...devices["iPhone 14"] });
  const ip = await ios.newPage();
  await ip.goto(BASE + "#/dashboard");
  await ip.waitForTimeout(300);
  check((await ip.textContent("#dInstall")).includes("加入主畫面"), "iPhone：顯示「分享 → 加入主畫面」兩步驟");
  await ip.screenshot({ path: path.join(SHOTS, "iphone-install.png") });
  await ip.evaluate(() => { location.hash = "#/settings"; });
  await ip.waitForTimeout(300);
  check(await ip.isVisible("#setEnabled") && await ip.isDisabled("#setEnabled") && /手機/.test(await ip.textContent("#setNeedExt")), "設定頁：沒有擴充功能時，開關仍然看得到（灰色）並寫出原因");
  await ip.screenshot({ path: path.join(SHOTS, "settings-no-ext.png"), fullPage: true });
  await phoneBrowser.close();

  // ---- 像 Google 登入這種特殊的密碼框也要提醒 ----
  await sw.evaluate(() => chrome.storage.local.set({ enabled: true, mode: "always" }));
  const LOGINS = {
    autofocus: '<input type="password" id="pw" autofocus>',
    shadow: '<x-login></x-login><script>customElements.define("x-login",class extends HTMLElement{constructor(){super();this.attachShadow({mode:"open"}).innerHTML=\'<input type="password" id="pw">\'}})</script>',
  };
  for (const [name, body] of Object.entries(LOGINS)) {
    await ctx.route(`https://accounts.test-${name}.com/**`, (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><body>" + body }));
    const lp = await ctx.newPage();
    await lp.goto(`https://accounts.test-${name}.com/`);
    await lp.waitForTimeout(500);
    if (name === "shadow") await lp.locator("x-login >> #pw").click();
    await lp.waitForTimeout(700);
    const shown = await lp.evaluate(() => [...document.body.children].some((e) => e.style && e.style.zIndex === "2147483647"));
    check(shown, name === "autofocus" ? "密碼框一打開就有游標（像 Google 登入）：也會跳出提醒" : "密碼框藏在網頁元件（shadow DOM）裡：也會跳出提醒");
    await lp.close();
  }

  // ---- 測試用假網站 ----
  {
    const dp = await ctx.newPage();
    await dp.goto(BASE + "demo-scam.html");
    await dp.waitForTimeout(500);
    await dp.click("#pw");
    await dp.waitForTimeout(700);
    const shown = await dp.evaluate(() => [...document.body.children].some((e) => e.style && e.style.zIndex === "2147483647"));
    check(shown, "測試用假網站：點密碼框會跳出提醒");
    await dp.close();
    const cp = await ctx.newPage();
    await cp.goto(BASE + "#/check");
    await cp.fill("#checkUrl", BASE + "demo-scam.html");
    await cp.click("#checkForm button");
    await cp.waitForSelector("#checkResult .result");
    check((await cp.textContent("#checkResult")).includes("高風險") && (await cp.textContent("#checkResult")).includes("示範"), "測試用假網站：網址檢查判斷為高風險（示範）");
    await cp.close();
  }

  // ---- 獨立的防詐練習假網站（repo 根目錄的 fake-bank/）----
  {
    const FB = path.join(ROOT, "..", "fake-bank");
    await ctx.route("http://localhost:8123/fake-bank/**", (r) => {
      const f = path.join(FB, new URL(r.request().url()).pathname.replace("/fake-bank/", "") || "index.html");
      r.fulfill({ contentType: TYPES[path.extname(f)] || "text/plain", body: fs.readFileSync(f), headers: { "Content-Security-Policy": csp } });
    });
    const fp = await ctx.newPage();
    fp.on("dialog", (d) => d.accept());
    await fp.goto(BASE + "fake-bank/index.html");
    await fp.click(".hero .btn");
    await fp.waitForSelector("#pw");
    await fp.waitForTimeout(500);
    await fp.click("#pw");
    await fp.waitForTimeout(700);
    const shown = await fp.evaluate(() => [...document.body.children].some((e) => e.style && e.style.zIndex === "2147483647"));
    check(shown, "防詐練習假網站：點密碼框跳出提醒");
    await fp.close();
  }

  // ---- 擴充功能小視窗 ----
  const pop = await ctx.newPage();
  await pop.goto(`chrome-extension://${extId}/popup.html`);
  await pop.waitForSelector("#main:not([hidden])");
  check((await pop.textContent("#trusted")).includes("line.me"), "擴充功能小視窗：顯示同一份白名單");

  check(errors.length === 0, "整個過程沒有 JavaScript 錯誤或 CSP 錯誤" + (errors.length ? "：\n  " + errors.join("\n  ") : ""));

  await ctx.close();
  siteServer.close(); loginServer.close();
  console.log(`\n通過 ${pass} 項，失敗 ${fail} 項`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
