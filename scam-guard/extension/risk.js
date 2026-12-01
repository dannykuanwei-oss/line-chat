// 網址風險判斷：只看「網址」，完全不碰使用者輸入的內容。
// 可以在 content script 和 popup 共用。
(function (global) {
  // 常被冒充的品牌 → 官方網域
  const BRANDS = {
    line: ["line.me", "line-apps.com", "linecorp.com"],
    google: ["google.com", "google.com.tw", "youtube.com", "gmail.com"],
    facebook: ["facebook.com", "fb.com", "messenger.com"],
    instagram: ["instagram.com"],
    apple: ["apple.com", "icloud.com"],
    icloud: ["icloud.com", "apple.com"],
    microsoft: ["microsoft.com", "live.com", "outlook.com", "office.com", "microsoftonline.com"],
    outlook: ["outlook.com", "live.com", "office.com"],
    paypal: ["paypal.com"],
    amazon: ["amazon.com", "amazon.co.jp"],
    shopee: ["shopee.tw", "shopee.com"],
    momo: ["momoshop.com.tw"],
    pchome: ["pchome.com.tw"],
    ctbc: ["ctbcbank.com"],
    cathay: ["cathaybk.com.tw", "cathay-ins.com.tw"],
    esun: ["esunbank.com", "esunbank.com.tw"],
    fubon: ["fubon.com", "taipeifubon.com.tw"],
    taishin: ["taishinbank.com.tw"],
    post: ["post.gov.tw"],
    netflix: ["netflix.com"],
    steam: ["steampowered.com", "steamcommunity.com"],
  };

  const RISKY_TLDS = ["xyz", "top", "icu", "cyou", "buzz", "click", "link", "rest", "monster", "sbs", "cfd", "zip", "mov", "tk", "ml", "ga", "cf", "gq", "shop", "online", "site", "live", "vip"];
  const RISKY_WORDS = ["login", "verify", "secure", "account", "update", "signin", "wallet", "unlock", "confirm", "support", "service", "refund"];

  function endsWithDomain(host, domain) {
    return host === domain || host.endsWith("." + domain);
  }

  function isTrusted(host, trusted) {
    return (trusted || []).some((d) => endsWithDomain(host, d));
  }

  // 回傳 { level: "high" | "medium" | "low", reasons: [...] }
  function assess(urlString) {
    const reasons = [];
    let score = 0;
    let url;
    try { url = new URL(urlString); } catch { return { level: "medium", reasons: ["網址格式異常"] }; }
    const host = url.hostname.toLowerCase();

    if (url.protocol !== "https:") {
      score += 3; reasons.push("這個網站沒有加密（不是 https），密碼可能被偷看");
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
      score += 3; reasons.push("網址是一串數字（IP 位址），正規網站很少這樣");
    }
    if (host.split(".").some((p) => p.startsWith("xn--"))) {
      score += 3; reasons.push("網址含有特殊字元，可能是用長得很像的字假冒");
    }

    const labels = host.split(".");
    const tld = labels[labels.length - 1];
    if (RISKY_TLDS.includes(tld)) {
      score += 1; reasons.push(`網址結尾是「.${tld}」，常被詐騙網站使用`);
    }
    if (labels.length >= 5) {
      score += 1; reasons.push("網址層數特別多，可能在隱藏真正的網域");
    }
    if ((host.match(/-/g) || []).length >= 3) {
      score += 1; reasons.push("網址中有很多「-」符號");
    }

    // 網址裡出現品牌名，但不是官方網域 → 很可能是冒充
    for (const [brand, officials] of Object.entries(BRANDS)) {
      const re = new RegExp(`(^|[^a-z])${brand}([^a-z]|$)`);
      if (re.test(host) && !officials.some((d) => endsWithDomain(host, d))) {
        score += 4; reasons.push(`網址裡有「${brand}」，但不是官方網站（官方是 ${officials[0]}）`);
        break;
      }
    }

    const wordHits = RISKY_WORDS.filter((w) => host.includes(w));
    if (wordHits.length) {
      score += 1; reasons.push(`網址含有「${wordHits.join("、")}」等常見釣魚字眼`);
    }

    const level = score >= 4 ? "high" : score >= 2 ? "medium" : "low";
    return { level, reasons };
  }

  global.ScamGuardRisk = { assess, isTrusted, endsWithDomain };
})(typeof window !== "undefined" ? window : self);
