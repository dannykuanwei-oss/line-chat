// 《防詐守門員》網址風險判斷引擎
// 網站和擴充功能共用同一份（build.sh 會複製到 website/js/risk.js）。
// 只分析「網址字串」本身：不連線、不下載網頁、不碰使用者輸入的密碼。
(function (global) {
  // 常被冒充的品牌 → [顯示名稱, 官方網域...]
  const BRANDS = {
    line: ["LINE", "line.me", "line-apps.com", "linecorp.com", "line.naver.jp"],
    google: ["Google", "google.com", "google.com.tw", "youtube.com", "gmail.com", "googleusercontent.com"],
    gmail: ["Gmail", "gmail.com", "google.com"],
    facebook: ["Facebook", "facebook.com", "fb.com", "messenger.com"],
    instagram: ["Instagram", "instagram.com"],
    apple: ["Apple", "apple.com", "icloud.com"],
    icloud: ["iCloud", "icloud.com", "apple.com"],
    microsoft: ["Microsoft", "microsoft.com", "live.com", "outlook.com", "office.com", "microsoftonline.com"],
    outlook: ["Outlook", "outlook.com", "live.com", "office.com"],
    paypal: ["PayPal", "paypal.com"],
    amazon: ["Amazon", "amazon.com", "amazon.co.jp"],
    shopee: ["蝦皮", "shopee.tw", "shopee.com"],
    momo: ["momo 購物", "momoshop.com.tw"],
    pchome: ["PChome", "pchome.com.tw"],
    ctbc: ["中國信託", "ctbcbank.com"],
    cathay: ["國泰", "cathaybk.com.tw", "cathaylife.com.tw"],
    esun: ["玉山銀行", "esunbank.com", "esunbank.com.tw"],
    fubon: ["富邦", "fubon.com", "taipeifubon.com.tw"],
    taishin: ["台新銀行", "taishinbank.com.tw"],
    chunghwapost: ["中華郵政", "post.gov.tw"],
    netflix: ["Netflix", "netflix.com"],
    steam: ["Steam", "steampowered.com", "steamcommunity.com"],
    binance: ["Binance", "binance.com"],
  };

  const SHORTENERS = ["bit.ly", "tinyurl.com", "reurl.cc", "ppt.cc", "pse.is", "lihi.cc", "lihi1.com", "lihi2.cc", "lihi3.cc", "t.co", "goo.gl", "is.gd", "cutt.ly", "rebrand.ly", "s.id", "shorturl.at", "ow.ly", "t.ly", "rb.gy", "tiny.cc"];
  const RISKY_TLDS = ["xyz", "top", "icu", "cyou", "buzz", "click", "link", "rest", "monster", "sbs", "cfd", "zip", "mov", "tk", "ml", "ga", "cf", "gq", "shop", "online", "site", "live", "vip", "win", "bond", "lol"];
  const RISKY_WORDS = ["login", "verify", "secure", "account", "update", "signin", "wallet", "unlock", "confirm", "support", "service", "refund", "auth", "billing"];

  function endsWithDomain(host, domain) {
    return host === domain || host.endsWith("." + domain);
  }

  function isTrusted(host, trusted) {
    return (trusted || []).some((d) => endsWithDomain(host, d));
  }

  // 把使用者輸入（網址或網域）轉成乾淨的主機名稱；不合法回傳 null
  function normalizeHost(input) {
    let s = String(input || "").trim().toLowerCase();
    if (!s) return null;
    try {
      const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : "https://" + s);
      s = u.hostname;
    } catch { return null; }
    s = s.replace(/\.$/, "");
    if (s.length > 253) return null;
    if (!/^[a-z0-9.-]+$/.test(s) && !/^\[[0-9a-f:]+\]$/.test(s)) return null;
    if (!s.includes(".") && s !== "localhost") return null;
    if (s.split(".").some((p) => !p || p.length > 63)) return null;
    return s;
  }

  function brandRe(brand) {
    return new RegExp(`(^|[^a-z])${brand}([^a-z]|$)`);
  }

  // 用來抓「g00gle」「paypa1」這種相似字元
  function deHomoglyph(host) {
    return host.replace(/0/g, "o").replace(/1/g, "l").replace(/3/g, "e").replace(/5/g, "s").replace(/rn/g, "m").replace(/vv/g, "w");
  }

  // 回傳 { level, score, host, reasons: [...可疑], passed: [...通過的檢查] }
  function assess(urlString) {
    const reasons = [];
    const passed = [];
    let score = 0;
    let url;
    try { url = new URL(urlString); } catch {
      return { level: "medium", score: 2, host: "", reasons: ["網址格式不正確，無法判斷真正會連到哪裡"], passed };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { level: "high", score: 9, host: "", reasons: [`這不是一般網址（${url.protocol}），可能會執行程式或隱藏內容`], passed };
    }
    const host = url.hostname.toLowerCase().replace(/\.$/, "");

    // 1. 加密
    if (url.protocol !== "https:") { score += 3; reasons.push("沒有加密（不是 https），輸入的密碼可能被偷看"); }
    else passed.push("使用 https 加密連線");

    // 2. @ 符號騙術：https://line.me@evil.xyz 真正去的是 evil.xyz
    if (url.username || url.password) {
      score += 5; reasons.push(`網址中有「@」，前面的「${url.username}」是用來騙人的，真正會連到 ${host}`);
    }

    // 3. IP 位址
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) {
      score += 3; reasons.push("網址是一串數字（IP 位址），正規網站很少這樣");
    } else passed.push("網址是正常的網域名稱，不是 IP 位址");

    // 4. 特殊字元（punycode）
    if (host.split(".").some((p) => p.startsWith("xn--"))) {
      score += 3; reasons.push("網址含有特殊字元（xn--），可能是用長得很像的外國文字假冒");
    } else passed.push("網址沒有特殊的外國字元");

    // 5. 短網址
    if (SHORTENERS.some((d) => endsWithDomain(host, d))) {
      score += 2; reasons.push("這是短網址，看不出真正會連到哪個網站，不要在這種連結輸入密碼");
    }

    const labels = host.split(".");
    const tld = labels[labels.length - 1];
    // 6. 高風險結尾
    if (RISKY_TLDS.includes(tld)) { score += 1; reasons.push(`網址結尾是「.${tld}」，常被詐騙網站使用`); }
    else if (/^[a-z]+$/.test(tld)) passed.push(`網址結尾「.${tld}」不在高風險清單`);

    // 7. 結構異常
    if (labels.length >= 5) { score += 1; reasons.push("網址層數特別多，可能在隱藏真正的網域"); }
    if ((host.match(/-/g) || []).length >= 3) { score += 1; reasons.push("網址中有很多「-」符號，常見於假冒網站"); }
    if (url.href.length > 200) { score += 1; reasons.push("網址特別長，可能在藏東西"); }

    // 8. 品牌冒充
    let official = null;
    let impersonated = null;
    for (const [brand, [name, ...domains]] of Object.entries(BRANDS)) {
      if (domains.some((d) => endsWithDomain(host, d))) { official = name; continue; }
      if (brandRe(brand).test(host)) { impersonated = { name, domain: domains[0], how: "name" }; }
      else if (brandRe(brand).test(deHomoglyph(host))) { impersonated = impersonated || { name, domain: domains[0], how: "lookalike" }; }
    }
    if (official) {
      passed.push(`這是「${official}」的官方網域`);
    } else if (impersonated) {
      score += 4;
      reasons.push(impersonated.how === "name"
        ? `網址裡有「${impersonated.name}」的名字，但不是官方網站（官方是 ${impersonated.domain}）`
        : `網址用相似的字（例如 0 和 o、1 和 l）假冒「${impersonated.name}」（官方是 ${impersonated.domain}）`);
    } else passed.push("沒有發現冒充知名品牌");

    // 9. 假政府網站
    if (brandRe("gov").test(host) && !endsWithDomain(host, "gov.tw") && tld !== "gov") {
      score += 4; reasons.push("網址看起來像政府機關，但台灣政府網站一定是 .gov.tw 結尾");
    } else if (endsWithDomain(host, "gov.tw")) passed.push("這是台灣政府機關網域（.gov.tw）");

    // 10. 釣魚字眼（只看網域，不看路徑）
    const wordHits = RISKY_WORDS.filter((w) => host.includes(w));
    if (wordHits.length && !official) { score += 1; reasons.push(`網址含有「${wordHits.join("、")}」等常見釣魚字眼`); }

    const level = score >= 4 ? "high" : score >= 2 ? "medium" : "low";
    return { level, score, host, reasons, passed };
  }

  global.ScamGuardRisk = { assess, isTrusted, endsWithDomain, normalizeHost, SHORTENERS };
})(typeof globalThis !== "undefined" ? globalThis : self);
