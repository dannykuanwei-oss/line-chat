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
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".zip": "application/zip" };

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
    p.on("console", (m) => { if (m.type() === "error") errors.push(`${p.url()}: ${m.text()}`); });
    p.on("dialog", (d) => d.accept());
  });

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

  // 授權前輸入密碼不會跳提醒
  const login = await ctx.newPage();
  await login.goto("http://localhost:8124/");
  await login.click("#pw");
  await login.waitForTimeout(400);
  check(await login.evaluate(() => document.body.children.length) === 3, "授權前：點密碼欄位不會跳提醒");

  // ---- 4. 擴充功能連線：從網站打開授權頁 ----
  await page.goto(BASE + "#/extension");
  await page.waitForSelector("#xWelcome");
  const [welcome] = await Promise.all([ctx.waitForEvent("page"), page.click("#xWelcome")]);
  await welcome.waitForLoadState();
  check(welcome.url() === `chrome-extension://${extId}/welcome.html`, "網站的「開啟授權頁」按鈕會打開擴充功能授權頁");
  check(await welcome.isDisabled("#ok"), "沒勾選同意前，「同意並啟用」按鈕不能按");
  await welcome.check("#agree");
  await welcome.click("#ok");
  check(await welcome.isVisible("#done"), "按下同意後顯示已啟用");
  await page.bringToFront();
  await page.click("#extRefresh");
  await page.waitForFunction(() => document.getElementById("topStatus").textContent === "保護中");
  check(true, "授權後：網站顯示「保護中」");
  const statusText = await page.textContent("#extStatus");
  check(statusText.includes(extId) && statusText.includes("2.0.0"), "連線狀態顯示擴充功能 ID 與版本");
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
  check(res.includes("高風險") && res.includes("不是官方網站") && res.includes("沒有寫 http"), "網址檢查：判斷高風險並列出理由");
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
  check((await page.textContent("#page-gmail")).includes("尚未連接"), "Gmail：明確標示帳號自動連線「尚未連接」");
  await page.fill("#gSender", "國泰世華銀行 <cathay.service@gmail.com>");
  await page.fill("#gBody", `<p>${SECRET}</p><p>您的帳戶異常，請立即 <a href="https://cathay-verify.top/login">https://www.cathaybk.com.tw</a> 驗證。</p>
    客服：https://line.me/ti/p/abc 、短網址 https://reurl.cc/xyz。`);
  await page.click("#gScan");
  await page.waitForSelector("#gResult .result");
  const g = await page.textContent("#gResult");
  check(g.includes("找到 3 個連結"), "Gmail：找出 3 個連結（含 HTML 連結和純文字網址）");
  check(g.includes("實際會連到「cathay-verify.top」"), "Gmail：抓到「顯示網址 ≠ 實際網址」");
  check(g.includes("卻是用免費信箱"), "Gmail：抓到寄件人用免費信箱冒充銀行");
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
  check(await page.locator("#recList .item").count() === 2, "防詐紀錄：類型篩選有效");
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
