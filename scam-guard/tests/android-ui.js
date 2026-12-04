// 測試 Android App 的畫面（assets/app.html），用一般 Chromium 模擬手機，App 的功能用假物件代替。
// 執行：node scam-guard/tests/android-ui.js
const { chromium, devices } = require("playwright");
const http = require("http");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "..", "android/app/src/main/assets");
const SHOTS = path.join(__dirname, "screenshots");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const f = path.join(DIR, path.normalize(new URL(req.url, "http://x").pathname));
  if (!f.startsWith(DIR) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "text/plain" });
  fs.createReadStream(f).pipe(res);
});
let fail = 0, pass = 0;
const check = (c, m) => { c ? pass++ : fail++; console.log((c ? "✔ " : "✖ ") + m); };

(async () => {
  await new Promise((r) => server.listen(8140, r));
  const B = "http://localhost:8140/app.html";
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices["Pixel 7"] });
  const errors = [];
  const page = async (q) => {
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await p.goto(B + q);
    return p;
  };

  // 1. 點到假網址：跳出危險警告，不會自動打開
  let p = await page("?mode=check&url=" + encodeURIComponent("https://faceb00k-login.xyz/gift"));
  await p.waitForSelector(".head.high");
  await p.waitForTimeout(1200);
  check(await p.evaluate(() => !window.__opened), "高風險連結：不會自動打開");
  check((await p.textContent(".dialog")).includes("faceb00k-login.xyz"), "高風險連結：顯示網址和理由");
  await p.screenshot({ path: path.join(SHOTS, "android-high.png") });
  await p.click("#go");
  check(await p.evaluate(() => !window.__opened), "高風險連結：按一次「仍要打開」還不會打開（要再確認）");
  await p.click("#go");
  check(await p.evaluate(() => window.__opened === "https://faceb00k-login.xyz/gift"), "高風險連結：按第二次才交給瀏覽器打開");
  p = await page("?mode=check&url=" + encodeURIComponent("https://shopee-tw.com/"));
  await p.click("#leave");
  check(await p.evaluate(() => window.__closed === true), "「不要打開」會關掉視窗");

  // 2. 安全的連結自動打開
  p = await page("?mode=check&url=" + encodeURIComponent("https://www.google.com/search?q=1"));
  await p.waitForSelector(".head.low");
  await p.waitForFunction(() => window.__opened, null, { timeout: 3000 });
  check(true, "安全的連結：自動交給瀏覽器打開");
  p = await page("?mode=check&url=" + encodeURIComponent("https://www.google.com/"));
  await p.click("#stop");
  await p.waitForTimeout(1200);
  check(await p.evaluate(() => !window.__opened) && await p.isVisible("#go"), "按「先不要打開」可以取消自動打開");

  // 3. 主畫面
  p = await page("?mode=home");
  check((await p.textContent(".status")).includes("還沒開始保護"), "主畫面：還不是預設瀏覽器時提示設定");
  await p.click("#setDefault");
  check(await p.evaluate(() => window.__requested === true), "主畫面：「設成預設瀏覽器」按鈕有效");
  await p.fill("#wl", "https://myschool.edu.tw/home");
  await p.click("#wlAdd");
  await p.waitForFunction(() => document.getElementById("wlList").textContent.includes("myschool.edu.tw"));
  check(true, "白名單：可以加入");
  await p.fill("#url", "請登入 myschoo1.edu.tw/login 確認成績");
  await p.click("#check");
  await p.waitForSelector("#result .head.high");
  check((await p.textContent("#result")).includes("myschool.edu.tw"), "白名單：很像但不一樣的網址 → 高風險");
  await p.screenshot({ path: path.join(SHOTS, "android-home.png"), fullPage: true });
  await p.click("[data-rm]");
  await p.waitForFunction(() => !document.getElementById("wlList").textContent.includes("myschool.edu.tw"));
  check(true, "白名單：可以移除");
  check((await p.textContent(".list:last-of-type")).length > 0 && (await p.evaluate(() => JSON.parse(localStorage.getItem("lg.history")).every((h) => !("url" in h)))), "紀錄只存網域，不存完整網址");
  await p.uncheck("#auto");
  p = await page("?mode=check&url=" + encodeURIComponent("https://www.google.com/"));
  await p.waitForTimeout(1300);
  check(await p.evaluate(() => !window.__opened) && await p.isVisible("#go"), "關掉「自動打開」後，安全的連結也會先讓你確認");

  // 4. 分享進來
  p = await page("?mode=home&default=1&shared=" + encodeURIComponent("包裹地址有誤 請點 https://post-gov-tw.top/fix"));
  await p.waitForSelector("#result .head");
  check((await p.textContent(".status")).includes("保護中") && (await p.textContent("#result")).includes("post-gov-tw.top"), "分享進來的文字：自動找出網址檢查；已是預設瀏覽器時顯示保護中");

  check(errors.length === 0, "沒有 JavaScript 錯誤" + (errors.length ? "：" + errors.join(" / ") : ""));
  await browser.close(); server.close();
  console.log(fail ? `\n${fail} 項失敗` : `\n全部通過（${pass} 項）`);
  process.exit(fail ? 1 : 0);
})();
