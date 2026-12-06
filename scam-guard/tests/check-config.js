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
const siteUrl = (cfgSrc.match(/SITE_URL:\s*"([^"]+)"/) || [])[1] || siteOrigin + "/";
ok(siteUrl.startsWith(siteOrigin + "/"), "SITE_URL 在 SITE_ORIGIN 底下");
const pattern = siteUrl + "*";

const ec = manifest.externally_connectable.matches;
const bridge = manifest.content_scripts.find((c) => c.js.includes("site-bridge.js")).matches;
ok(ec.includes(pattern), `externally_connectable 包含網站來源 ${pattern}`);
ok(JSON.stringify(ec) === JSON.stringify(manifest.host_permissions), "host_permissions 只有網站來源（和 externally_connectable 相同），沒有要求所有網站");
ok(JSON.stringify(ec) === JSON.stringify(bridge), "site-bridge.js 的 matches 與 externally_connectable 完全相同");
ok(manifest.homepage_url === siteUrl, "manifest homepage_url 就是網站網址");
ok(ec.every((p) => p === pattern || /^http:\/\/(localhost|127\.0\.0\.1)\//.test(p)), "除了網站本身，只有 localhost 測試來源");

const a = fs.readFileSync(path.join(root, "extension/risk.js"), "utf8");
const b = fs.readFileSync(path.join(root, "website/js/risk.js"), "utf8");
ok(a === b, "website/js/risk.js 與 extension/risk.js 相同（不同的話請執行 build.sh）");

const zip = path.join(root, "website/password-gatekeeper-extension.zip");
ok(fs.existsSync(zip), "擴充功能安裝檔 zip 存在");
ok(fs.readFileSync(zip + ".txt", "utf8").trim() === fs.readFileSync(zip).toString("base64"), "zip 的 base64 版本（.zip.txt）是最新的");
if (fs.existsSync(zip)) {
  const zm = JSON.parse(execSync(`unzip -p "${zip}" manifest.json`).toString());
  ok(zm.version === manifest.version, `zip 版本 ${zm.version} 與原始碼版本 ${manifest.version} 相同`);
  ok(JSON.stringify(zm.externally_connectable.matches) === JSON.stringify([pattern]) && JSON.stringify(zm.host_permissions) === JSON.stringify([pattern]), "zip（正式版）只允許網站來源，沒有 localhost");
  for (const f of fs.readdirSync(path.join(root, "extension"))) {
    if (!f.endsWith(".js") && !f.endsWith(".html") && !f.endsWith(".css")) continue;
    const inZip = execSync(`unzip -p "${zip}" "${f}"`).toString();
    ok(inZip === fs.readFileSync(path.join(root, "extension", f), "utf8"), `zip 內的 ${f} 是最新的`);
  }
}

const allSrc = ["extension/content.js", "extension/background.js", "extension/welcome.js", "extension/popup.js", "website/js/app.js", "website/js/store.js", "website/js/ext.js", "website/js/mail.js"].map((f) => fs.readFileSync(path.join(root, f), "utf8")).join("\n");
ok(!/addEventListener\(\s*["'](keydown|keypress|keyup|input)["'][^)]*\)[\s\S]{0,200}password/i.test(fs.readFileSync(path.join(root, "extension/content.js"), "utf8")), "content.js 沒有監聽密碼欄位的按鍵");
ok(!/\.value/.test(fs.readFileSync(path.join(root, "extension/content.js"), "utf8")), "content.js 沒有讀取任何欄位的 value");
// 唯一允許的 fetch：下載按鈕讀取「本網站自己的」安裝檔（相對網址，只讀不送）
const fetches = allSrc.match(/fetch\([^)]*\)/g) || [];
ok(fetches.every((f) => f === 'fetch(href + ".txt")') && /async function downloadLink\(href\)/.test(allSrc), "唯一的 fetch 只用來下載本網站的檔案");
ok(!/XMLHttpRequest|sendBeacon|WebSocket/.test(allSrc.replace(/fetch\(href \+ "\.txt"\)/g, "")) && !/fetch\((?!href \+ "\.txt"\))/.test(allSrc), "網站與擴充功能都沒有對外傳送資料的程式碼（Gmail 模組除外）");
const gm = fs.readFileSync(path.join(root, "website/js/gmail-api.js"), "utf8");
ok((gm.match(/fetch\(/g) || []).length === 1 && /const API = "https:\/\/gmail\.googleapis\.com\//.test(gm) && !/method:\s*["'](POST|PUT|PATCH|DELETE)/i.test(gm), "Gmail 模組只用 GET 讀取 gmail.googleapis.com，不上傳任何東西");
ok(/gmail\.readonly/.test(gm) && !/gmail\.(modify|send|compose)|mail\.google\.com/.test(gm), "Gmail 只要求唯讀權限");
ok(!/localStorage|sessionStorage|indexedDB/.test(gm.replace(/\/\/.*$/gm, "")), "Gmail 權杖和郵件不會存進瀏覽器儲存空間");
const hdr = fs.readFileSync(path.join(root, "website/_headers"), "utf8");
ok(/connect-src 'self' https:\/\/gmail\.googleapis\.com https:\/\/accounts\.google\.com\/gsi\/;/.test(hdr), "CSP 只允許連到本網站、Gmail API 和 Google 登入");

// GitHub Pages 發布的 docs/ 必須和 website/ 一模一樣（不一樣請執行 build.sh）
let same = false;
try { execSync(`diff -r -x .nojekyll "${path.join(root, "website")}" "${path.join(root, "..", "docs")}"`); same = true; } catch {}
ok(same && fs.existsSync(path.join(root, "..", "docs", ".nojekyll")), "GitHub Pages 用的 docs/ 是最新的網站");

// 網站要用到的檔案都必須真的上傳到 GitHub（之前 .gitignore 的 *.zip 擋掉了 docs 裡的安裝檔，網站上下載會失敗）
{
  const repo = path.join(root, "..");
  const notTracked = [];
  for (const dir of ["docs", "scam-guard/website"]) {
    const files = execSync(`find "${path.join(repo, dir)}" -type f`).toString().trim().split("\n");
    const tracked = new Set(execSync(`git -C "${repo}" ls-files --cached --others --exclude-standard "${dir}"`).toString().trim().split("\n").map((f) => path.join(repo, f)));
    for (const f of files) if (!tracked.has(f)) notTracked.push(path.relative(repo, f));
  }
  ok(notTracked.length === 0, "網站的每個檔案都會上傳到 GitHub（沒有被 .gitignore 擋掉）" + (notTracked.length ? "：" + notTracked.join("、") : ""));
}

console.log(fail ? `\n${fail} 項失敗` : "\n全部通過");
process.exit(fail ? 1 : 0);
