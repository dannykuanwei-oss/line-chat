/* VirusShield 釣魚/詐騙網址判讀 —— 全在本機,不上傳。
   與手機/電腦版「網址檢查」同一套邏輯的精簡版。
   回傳 { level: 'SAFE'|'WARN'|'DANGER', score, reasons[] } */
(function (root) {
  'use strict';

  // 常被冒用的品牌/機構關鍵字(出現在子網域或路徑、但主網域不是官方 → 高度可疑)
  var BRANDS = ['paypal', 'apple', 'icloud', 'google', 'facebook', 'instagram', 'line',
    'whatsapp', 'microsoft', 'amazon', 'netflix', 'steam', 'binance', 'metamask',
    'shopee', '蝦皮', '露天', 'momo', 'pchome', '中華郵政', '郵局', '監理',
    '健保', '國稅', '財政部', '銀行', 'bank', 'atm', '統一', '全家', '7-11'];

  // 高風險頂級域(大量被詐騙/惡意使用,或可偽裝成檔案)
  var BAD_TLD = ['zip', 'mov', 'tk', 'ml', 'ga', 'cf', 'gq', 'top', 'xyz', 'work', 'click',
    'country', 'kim', 'loan', 'men', 'date', 'racing', 'win', 'review', 'stream', 'gdn',
    'rest', 'fit', 'surf', 'monster', 'cyou', 'sbs', 'quest'];

  // 釣魚頁常見的「要你登入/給資料/領獎」字眼
  var LURE = ['login', 'signin', 'log-in', 'verify', 'verification', 'account', 'secure',
    'update', 'confirm', 'password', 'wallet', 'unlock', 'billing', 'invoice', 'refund',
    'gift', 'bonus', 'reward', 'free', 'winner', 'prize', 'otp', 'authenticate', 'suspend',
    '登入', '驗證', '帳號', '解鎖', '中獎', '領取', '補登', '包裹', '退款', '補款'];

  // 常見短網址服務(本身不壞,但會藏目的地,算輕度加分)
  var SHORTENERS = ['bit.ly', 'tinyurl.com', 'goo.gl', 't.co', 'is.gd', 'cutt.ly', 'reurl.cc',
    'lihi.cc', 'pse.is', 'ppt.cc', 'rb.gy', 'shorturl.at', 'ouo.io'];

  function hostParts(host) { return host.split('.').filter(Boolean); }

  function isIpHost(host) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.indexOf(':') >= 0 && /^[0-9a-f:]+$/i.test(host);
  }

  // 常見多段公共後綴(台灣/部分國家),用來正確取出「品牌那一段」
  var MULTI_SUFFIX = ['com.tw', 'org.tw', 'gov.tw', 'net.tw', 'edu.tw', 'idv.tw',
    'co.jp', 'co.uk', 'com.cn', 'com.hk', 'com.au', 'co.kr', 'com.sg'];

  function registrableGuess(host) {
    var p = hostParts(host);
    return p.slice(-2).join('.');
  }

  // 取出網域的「品牌標籤」(後綴前面那一段):shopee.com.tw → shopee
  function brandLabel(host) {
    var p = hostParts(host);
    if (p.length < 2) return p[0] || '';
    var last2 = p.slice(-2).join('.');
    if (MULTI_SUFFIX.indexOf(last2) >= 0 && p.length >= 3) return p[p.length - 3];
    return p[p.length - 2];
  }

  function check(urlStr) {
    var reasons = [], score = 0;
    var u;
    try { u = new URL(urlStr); } catch (e) {
      return { level: 'SAFE', score: 0, reasons: [] };
    }
    var scheme = u.protocol.replace(':', '').toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return { level: 'SAFE', score: 0, reasons: [] };
    }
    var host = (u.hostname || '').toLowerCase();
    var path = (u.pathname + u.search).toLowerCase();
    var whole = (host + path);
    var tld = hostParts(host).slice(-1)[0] || '';
    var reg = registrableGuess(host);

    // 1) 直接用 IP 當網址 —— 正常網站很少這樣
    if (isIpHost(host)) { score += 3; reasons.push('用 IP 位址當網址,正常官網很少這樣'); }

    // 2) Punycode(xn--):常用來做「看起來一樣」的假網域
    if (host.indexOf('xn--') >= 0) { score += 3; reasons.push('網域使用 Punycode,可能偽裝成知名網站的相似字'); }

    // 3) @ 符號:瀏覽器會忽略 @ 前面,常用來騙人
    if (urlStr.indexOf('@') >= 0 && urlStr.indexOf('@') < urlStr.indexOf(host) + host.length + 3) {
      score += 3; reasons.push('網址含「@」,真正目的地可能被藏在後面');
    }

    // 4) 品牌冒用:品牌字出現在網域,但「品牌標籤」不是官方 → 典型冒牌釣魚
    var hostTokens = host.split(/[.\-]/).filter(Boolean);
    var label = brandLabel(host);
    for (var i = 0; i < BRANDS.length; i++) {
      var b = BRANDS[i];
      // 品牌需以「獨立字段」出現在網域(hostTokens 已依 . 和 - 切開,
      // 所以 pineapple 不會誤判成 apple,shopee-tw-reward 仍會抓到 shopee)
      var inHost = hostTokens.indexOf(b) >= 0;
      if (inHost && label !== b) {
        score += 3; reasons.push('網域出現「' + b + '」但不是它的官方網域(典型冒牌釣魚)'); break;
      }
      // 品牌只出現在路徑/參數、主網域與它無關
      if (!inHost && path.indexOf(b) >= 0 && label.indexOf(b) < 0) {
        score += 2; reasons.push('網址路徑假冒「' + b + '」,但網域與它無關'); break;
      }
    }

    // 5) 高風險頂級域
    if (BAD_TLD.indexOf(tld) >= 0) { score += 2; reasons.push('網域結尾「.' + tld + '」常被詐騙/惡意網站使用'); }

    // 6) 子網域過多 / 連字號過多(拼湊假網域的特徵)
    if (hostParts(host).length >= 5) { score += 2; reasons.push('子網域層數過多,像是拼湊出來的假網址'); }
    if ((host.match(/-/g) || []).length >= 3) { score += 1; reasons.push('網域有很多連字號,常見於假冒網域'); }

    // 7) 登入/領獎/驗證字眼
    var lureHit = 0;
    for (var j = 0; j < LURE.length; j++) if (whole.indexOf(LURE[j]) >= 0) lureHit++;
    if (lureHit >= 2) { score += 2; reasons.push('網址帶有多個「登入/驗證/領獎」字眼,釣魚頁常見'); }
    else if (lureHit === 1) { score += 1; }

    // 8) 短網址(藏目的地)
    if (SHORTENERS.indexOf(reg) >= 0 || SHORTENERS.indexOf(host) >= 0) {
      score += 1; reasons.push('短網址會隱藏真正目的地,點前請確認');
    }

    // 9) 要登入卻沒有 https
    if (scheme === 'http' && lureHit >= 1) { score += 2; reasons.push('要輸入帳密的頁面卻沒有加密(http),很危險'); }

    // 10) 超長網址
    if (urlStr.length > 120) { score += 1; reasons.push('網址異常長,可能夾帶轉址或追蹤'); }

    var level = score >= 5 ? 'DANGER' : (score >= 3 ? 'WARN' : 'SAFE');
    return { level: level, score: score, reasons: reasons };
  }

  root.VirusShieldCheck = check;
})(typeof self !== 'undefined' ? self : this);
