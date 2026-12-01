// 檢查網站與擴充功能的設定是否一致：node scam-guard/tests/check-config.js
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const root = path.join(__dirname, "..");
let fail = 0;
const ok = (cond, msg) => { console.log((cond ? "✔ " : "✖ ") + msg); if (!cond) fail++; };

const manifest = JSON.parse(fs.readFileSync(path.join(root, "extension/manifest.json"), "utf8"));
const cfgSrc = fs.readFileSync(path.join(root, "website/js/config.js"), "utf8");
const siteOrigin = cfgSrc.match(/SITE_ORIGIN:\s*"([^"]+)"/)[1];
const pattern = siteOrigin + "/*";

const ec = manifest.externally_connectable.matches;
const bridge = manifest.content_scripts.find((c) => c.js.includes("site-bridge.js")).matches;
ok(ec.includes(pattern), `externally_connectable 包含網站來源 ${pattern}`);
ok(JSON.stringify(ec) === JSON.stringify(bridge), "site-bridge.js 的 matches 與 externally_connectable 完全相同");
ok(new URL(manifest.homepage_url).origin === siteOrigin, "manifest homepage_url 與網站來源相同");
ok(ec.every((p) => p === pattern || /^http:\/\/(localhost|127\.0\.0\.1)\//.test(p)), "除了網站本身，只有 localhost 測試來源");

const a = fs.readFileSync(path.join(root, "extension/risk.js"), "utf8");
const b = fs.readFileSync(path.join(root, "website/js/risk.js"), "utf8");
ok(a === b, "website/js/risk.js 與 extension/risk.js 相同（不同的話請執行 build.sh）");

const zip = path.join(root, "website/password-gatekeeper-extension.zip");
ok(fs.existsSync(zip), "擴充功能安裝檔 zip 存在");
if (fs.existsSync(zip)) {
  const zm = JSON.parse(execSync(`unzip -p "${zip}" manifest.json`).toString());
  ok(zm.version === manifest.version, `zip 版本 ${zm.version} 與原始碼版本 ${manifest.version} 相同`);
  ok(JSON.stringify(zm.externally_connectable.matches) === JSON.stringify([pattern]), "zip（正式版）只允許網站來源，沒有 localhost");
  for (const f of fs.readdirSync(path.join(root, "extension"))) {
    if (!f.endsWith(".js") && !f.endsWith(".html") && !f.endsWith(".css")) continue;
    const inZip = execSync(`unzip -p "${zip}" "${f}"`).toString();
    ok(inZip === fs.readFileSync(path.join(root, "extension", f), "utf8"), `zip 內的 ${f} 是最新的`);
  }
}

const allSrc = ["extension/content.js", "extension/background.js", "website/js/app.js", "website/js/store.js"].map((f) => fs.readFileSync(path.join(root, f), "utf8")).join("\n");
ok(!/addEventListener\(\s*["'](keydown|keypress|keyup|input)["'][^)]*\)[\s\S]{0,200}password/i.test(fs.readFileSync(path.join(root, "extension/content.js"), "utf8")), "content.js 沒有監聽密碼欄位的按鍵");
ok(!/\.value/.test(fs.readFileSync(path.join(root, "extension/content.js"), "utf8")), "content.js 沒有讀取任何欄位的 value");
ok(!/fetch\(|XMLHttpRequest|sendBeacon|WebSocket/.test(allSrc), "網站與擴充功能都沒有對外傳送資料的程式碼");

console.log(fail ? `\n${fail} 項失敗` : "\n全部通過");
process.exit(fail ? 1 : 0);
