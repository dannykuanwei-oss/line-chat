// 風險判斷引擎測試：node scam-guard/tests/risk.test.js
require("../extension/risk.js");
const R = globalThis.ScamGuardRisk;
let fail = 0;

const cases = [
  ["https://line.me/login", "low"],
  ["https://www.ctbcbank.com/twrbo/zh_tw/index.html", "low"],
  ["https://accounts.google.com/signin", "low"],
  ["https://www.mof.gov.tw/", "low"],
  ["https://shopee.tw/", "low"],
  ["https://online.com/", "low"],
  ["https://example.com/", "low"],
  ["https://reurl.cc/abc", "medium"],
  ["https://bit.ly/3xyz", "medium"],
  ["http://example.com/", "medium"],
  ["https://line-account-verify.xyz/", "high"],
  ["https://g00gle-login.com/", "high"],
  ["https://paypa1.com/", "high"],
  ["https://line.me@evil.xyz/", "high"],
  ["http://192.168.0.1/login", "high"],
  ["https://gov-tax-refund.top/", "high"],
  ["https://cathay-bank-service.com/", "high"],
  ["https://shopee-tw.shop/", "high"],
  ["https://xn--80ak6aa92e.com/", "medium"],
  ["javascript:alert(1)", "high"],
  ["not a url", "medium"],
];
for (const [u, want] of cases) {
  const r = R.assess(u);
  const good = r.level === want;
  if (!good) fail++;
  console.log(`${good ? "✔" : "✖"} ${want.padEnd(6)} ${u}${good ? "" : `  → 得到 ${r.level}：${r.reasons.join("；")}`}`);
  // 每一項檢查都要有理由
  if (r.reasons.length + r.passed.length === 0) { fail++; console.log(`✖ ${u} 沒有任何判斷理由`); }
  if (r.level !== "low" && r.reasons.length === 0) { fail++; console.log(`✖ ${u} 有風險但沒有寫出理由`); }
}

const hosts = [["HTTPS://Www.Line.me/abc", "www.line.me"], ["line.me", "line.me"], ["bad host", null], ["example", null], ["", null], ["a..b.com", null], ["localhost", "localhost"]];
for (const [inp, want] of hosts) {
  const got = R.normalizeHost(inp);
  if (got !== want) fail++;
  console.log(`${got === want ? "✔" : "✖"} normalizeHost(${JSON.stringify(inp)}) = ${got}`);
}
const t = ["line.me"];
if (!R.isTrusted("access.line.me", t) || R.isTrusted("fakeline.me", t) || R.isTrusted("line.me.evil.com", t)) { fail++; console.log("✖ isTrusted 子網域判斷錯誤"); }
else console.log("✔ isTrusted：子網域算信任、相似網域不算");

console.log(fail ? `\n${fail} 項失敗` : "\n全部通過");
process.exit(fail ? 1 : 0);
