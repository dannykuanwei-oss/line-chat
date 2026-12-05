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

  // 內建「真正網址白名單」：除了上面的品牌，再加上常用的台灣政府、銀行、購物網站。
  // 網址如果和這些「很像但不一樣」，就判斷為假冒。
  const EXTRA_OFFICIAL = [
    ["165 反詐騙", "165.npa.gov.tw"], ["財政部電子申報繳稅", "etax.nat.gov.tw"], ["監理服務網", "mvdis.gov.tw"],
    ["健保署", "nhi.gov.tw"], ["勞保局", "bli.gov.tw"], ["台灣銀行", "bot.com.tw"], ["第一銀行", "firstbank.com.tw"],
    ["合作金庫", "tcb-bank.com.tw"], ["兆豐銀行", "megabank.com.tw"], ["華南銀行", "hncb.com.tw"], ["彰化銀行", "bankchb.com"],
    ["永豐銀行", "sinopac.com"], ["LINE Pay", "linepay.com.tw"], ["街口支付", "jkopay.com"], ["露天拍賣", "ruten.com.tw"],
    ["Yahoo", "yahoo.com"], ["Yahoo 奇摩", "yahoo.com.tw"], ["博客來", "books.com.tw"], ["中華電信", "cht.com.tw"],
    ["台灣大哥大", "taiwanmobile.com"], ["遠傳", "fetnet.net"], ["Discord", "discord.com"], ["Roblox", "roblox.com"],
    ["Minecraft", "minecraft.net"], ["X（Twitter）", "x.com"], ["TikTok", "tiktok.com"], ["Google API", "googleapis.com"],
  ];
  const OFFICIAL = (() => {
    const seen = new Set(), out = [];
    for (const [name, ...domains] of Object.values(BRANDS).concat(EXTRA_OFFICIAL)) {
      for (const domain of domains) if (!seen.has(domain)) { seen.add(domain); out.push({ name, domain }); }
    }
    return out;
  })();

  // 使用者自己加的白名單（網站或擴充功能載入後設定）
  let userTrusted = [];
  function setTrusted(list) { userTrusted = Array.isArray(list) ? list.slice() : []; }

  // 取出網域的「主要名稱」：www.shopee.tw → shopee；ctbcbank.com → ctbcbank；165.npa.gov.tw → npa
  const SECOND_LEVEL = ["com", "net", "org", "gov", "edu", "co", "ne", "or", "go", "ac", "idv", "game", "club", "ebiz"];
  function mainLabel(host) {
    const l = host.split(".");
    if (l.length >= 3 && SECOND_LEVEL.includes(l[l.length - 2]) && l[l.length - 1].length === 2) return l[l.length - 3];
    return l.length >= 2 ? l[l.length - 2] : l[0];
  }

  // 兩個字差幾個字母（多一個、少一個、換一個、兩個字母對調都算 1）
  function editDistance(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 9;
    const d = [];
    for (let i = 0; i <= a.length; i++) { d[i] = [i]; }
    for (let j = 0; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
    return d[a.length][b.length];
  }

  // 詐騙常在真名前後加的字：shopee-tw、line-login、myctbcbank
  const AFFIX = ["tw", "taiwan", "login", "signin", "secure", "verify", "service", "support", "help", "app", "online", "official", "account", "my", "web", "www", "pay", "bank", "vip", "cs", "kefu", "center", "update", "safe", "auth", "member", "event", "gift"];
  // 短名字（line）只接受清單裡的字，避免 online.com 被誤判；長名字也接受 1～2 個字母
  function isAffix(rest, realLen) {
    const parts = rest.split(/[-0-9]+/).filter(Boolean);
    return parts.every((p) => AFFIX.includes(p) || (realLen >= 6 && p.length <= 2));
  }

  // 找出 host 是在模仿白名單裡的哪個真正網址；沒有回傳 null
  function findLookalike(host, list) {
    const mine = mainLabel(host), mineFixed = deHomoglyph(mine);
    if (list.some(({ domain }) => endsWithDomain(host, domain))) return null; // 就是真的
    for (const { name, domain, user } of list) {
      const real = mainLabel(domain);
      if (real.length < 4 || /^\d+$/.test(real)) continue;
      let how = null;
      if (host.startsWith(domain + ".") || host.includes("." + domain + ".")) how = "prefix";
      else if (host.includes(domain.replace(/\./g, "-"))) how = "affix";
      else if (mine === real) how = "tld";
      else if (mineFixed === real) how = "homoglyph";
      else if (real.length >= 6 && editDistance(mine, real) === 1) how = "typo";
      else if (real.length >= 10 && editDistance(mine, real) === 2) how = "typo";
      else if (real.length >= 4 && mine !== real && mine.includes(real) && isAffix(mine.replace(real, "-"), real.length)) how = "affix";
      else if (real.length >= 4 && mineFixed !== real && mineFixed.includes(real) && isAffix(mineFixed.replace(real, "-"), real.length)) how = "homoglyph";
      if (how) return { name, domain, how, user: !!user };
    }
    return null;
  }

  const LOOKALIKE_TEXT = {
    prefix: "把真正的網址放在前面騙你，真正會連到的是後面的網域",
    tld: "名字一樣但結尾不一樣",
    homoglyph: "用相似的字（例如 0 和 o、1 和 l、rn 和 m）假冒",
    typo: "只差一兩個字母，是故意拼錯的假網址",
    affix: "在真正的名字前後多加了字",
  };

  // 示範用假網站所在的網域（自己的網站，以及本機測試）
  const DEMO_HOSTS = ["dannykuanwei-oss.github.io", "localhost", "127.0.0.1"];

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
  function assess(urlString, opts = {}) {
    const trusted = opts.trusted || userTrusted;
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

    // 示範用假網站：只有自己網站上的 demo-scam.html 和 fake-bank/（防詐練習用的假銀行）會被當成詐騙網站，讓大家安全地測試警告
    if (DEMO_HOSTS.includes(host) && /\/demo-scam\.html$|\/fake-bank\//.test(url.pathname)) {
      return { level: "high", score: 9, host, reasons: [
        "【示範】這是《防詐守門員》做的測試用假網站，模擬詐騙集團的假登入頁",
        "真正的詐騙網站網址會很像真的，例如 g00gle.com、shopee-tw.com、faceb00k-login.xyz",
        "看到這個紅色警告，就代表擴充功能正常運作！",
      ], passed: [] };
    }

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
    const inUserList = isTrusted(host, trusted);
    const look = official || inUserList ? null
      : findLookalike(host, OFFICIAL.concat(trusted.map((d) => ({ name: d, domain: d, user: true }))));
    if (official) {
      passed.push(`這是「${official}」的官方網域（在內建的真正網址白名單裡）`);
    } else if (inUserList) {
      passed.push("這個網站在你的個人白名單裡");
    } else if (look) {
      score += 5;
      reasons.push(`網址和白名單裡的真正網址「${look.domain}」${look.user ? "" : `（${look.name}）`}很像，但不一樣：${LOOKALIKE_TEXT[look.how]}。這很可能是假冒的網站，不要輸入密碼！`);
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

  global.ScamGuardRisk = { assess, isTrusted, endsWithDomain, normalizeHost, setTrusted, findLookalike, mainLabel, editDistance, OFFICIAL, SHORTENERS };
})(typeof globalThis !== "undefined" ? globalThis : self);
