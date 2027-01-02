// 產生上架商店要用的圖片：node scam-guard/store/make-assets.js
// 輸出到 scam-guard/store/：logo-300.png、promo-440x280.png、screenshot-1～4.png（1280x800）
const { chromium } = require("playwright");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SITE = path.join(ROOT, "website");
const EXT = path.join(ROOT, "extension");
const OUT = __dirname;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json", ".txt": "text/plain", ".zip": "application/zip" };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p === "/") p = "/index.html";
  const f = path.join(SITE, path.normalize(p));
  if (!f.startsWith(SITE) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});

const icon = "data:image/png;base64," + fs.readFileSync(path.join(SITE, "icons/icon-512.png")).toString("base64");

(async () => {
  await new Promise((r) => server.listen(8131, r));
  const BASE = "http://localhost:8131/";

  // 1. 商店標誌 300x300
  const plain = await chromium.launch();
  let p = await plain.newPage({ viewport: { width: 300, height: 300 } });
  await p.setContent(`<body style="margin:0"><img src="${icon}" style="width:300px;height:300px;display:block"></body>`);
  await p.screenshot({ path: path.join(OUT, "logo-300.png"), omitBackground: true });

  // 2. 小型宣傳圖 440x280
  p = await plain.newPage({ viewport: { width: 440, height: 280 } });
  await p.setContent(`<body style="margin:0;width:440px;height:280px;background:linear-gradient(135deg,#16804a,#0e5c34);color:#fff;font-family:'Noto Sans CJK TC','Noto Sans TC',sans-serif;display:flex;align-items:center;gap:20px;padding:0 28px;box-sizing:border-box">
    <div style="background:#fff;border-radius:28px;padding:10px;flex:none"><img src="${icon}" style="width:100px;height:100px;display:block"></div>
    <div><div style="font-size:40px;font-weight:800;letter-spacing:2px">防詐守門員</div>
    <div style="font-size:19px;margin-top:10px;line-height:1.5">輸入密碼前先提醒你<br>假網站一眼看穿</div></div></body>`);
  await p.screenshot({ path: path.join(OUT, "promo-440x280.png") });
  await plain.close();

  // 3. 截圖：載入擴充功能
  const ctx = await chromium.launchPersistentContext("", {
    headless: false,
    args: ["--headless=new", `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
    viewport: { width: 1280, height: 800 },
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker");
  await new Promise((r) => setTimeout(r, 800));
  await sw.evaluate(() => chrome.storage.local.set({ consent: true, enabled: true, mode: "always", trusted: ["myschool.edu.tw"] }));
  for (const pg of ctx.pages()) if (pg.url().includes("welcome.html")) await pg.close();
  await ctx.addInitScript(() => {
    try { const d = JSON.parse(localStorage.getItem("mmg.v1") || "{}"); d.privacyAccepted = true; localStorage.setItem("mmg.v1", JSON.stringify(d)); } catch {}
  });

  // 3a. 假網站輸入密碼前的提醒
  await ctx.route("https://faceb00k-login.xyz/**", (r) => r.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><meta charset="utf-8"><title>登入</title>
    <body style="margin:0;font-family:sans-serif;background:#f0f2f5;display:flex;justify-content:center;padding-top:120px">
    <div style="background:#fff;padding:32px;border-radius:12px;box-shadow:0 2px 12px #0002;width:360px">
    <h2 style="margin-top:0">登入帳號</h2><input placeholder="電子郵件" style="width:100%;padding:12px;margin:6px 0;box-sizing:border-box">
    <input id="pw" type="password" placeholder="密碼" style="width:100%;padding:12px;margin:6px 0;box-sizing:border-box"></div></body>` }));
  p = await ctx.newPage();
  await p.goto("https://faceb00k-login.xyz/login");
  await p.waitForTimeout(500);
  await p.click("#pw");
  await p.waitForTimeout(800);
  await p.screenshot({ path: path.join(OUT, "screenshot-1.png") });

  // 3b. 網址檢查：抓出很像的假網址
  p = await ctx.newPage();
  await p.goto(BASE + "#/check");
  await p.fill("#checkUrl", "https://shopee-tw.com/login");
  await p.click("#checkForm button");
  await p.waitForSelector("#checkResult .result");
  await p.evaluate(() => document.querySelector("#checkResult").scrollIntoView({ block: "start" }));
  await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(OUT, "screenshot-2.png") });

  // 3c. 網站白名單
  await p.goto(BASE + "#/whitelist");
  await p.waitForSelector("#wlList li");
  await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(OUT, "screenshot-3.png") });

  // 3d. 設定：在網站上開關提醒
  await p.goto(BASE + "#/settings");
  await p.waitForSelector("#setEnabled:not([disabled])");
  await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(OUT, "screenshot-4.png") });

  await ctx.close();
  server.close();
  console.log("完成：" + fs.readdirSync(OUT).filter((f) => f.endsWith(".png")).join("、"));
})();
