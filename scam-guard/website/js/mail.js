// 郵件內容分析（手動貼上與 Gmail 連線共用）
// 只在瀏覽器記憶體中處理，不儲存、不上傳郵件內容。
window.MailScan = (() => {
  const R = window.ScamGuardRisk;
  function decodeQP(s) {
    return s.replace(/=\r?\n/g, "").replace(/(?:=[0-9A-F]{2})+/gi, (m) => {
      const bytes = new Uint8Array(m.split("=").slice(1).map((h) => parseInt(h, 16)));
      try { return new TextDecoder("utf-8", { fatal: false }).decode(bytes); } catch { return m; }
    });
  }
  function decodeBase64Parts(s) {
    const out = [];
    const re = /Content-Transfer-Encoding:\s*base64[^\n]*\n(?:[^\n]*\S[^\n]*\n)*?\r?\n([A-Za-z0-9+/=\r\n]{16,})/gi;
    let m;
    while ((m = re.exec(s))) {
      try {
        const bin = atob(m[1].replace(/\s+/g, ""));
        out.push(new TextDecoder("utf-8").decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
      } catch { /* 不是合法的 base64，略過 */ }
    }
    return out;
  }

  function extractLinks(raw) {
    let text = raw;
    const notes = [];
    if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(text) || /=3D/i.test(text)) {
      text = decodeQP(text);
      notes.push("已解開郵件的 quoted-printable 編碼");
    }
    const b64 = decodeBase64Parts(raw);
    if (b64.length) { text += "\n" + b64.join("\n"); notes.push(`已解開 ${b64.length} 段 base64 編碼的郵件內容`); }

    const links = [];
    const seen = new Set();
    const push = (href, label) => {
      href = href.trim();
      if (!href || /^(mailto|tel|cid|data:image)/i.test(href) || href.startsWith("#")) return;
      const key = href + "|" + label;
      if (seen.has(key)) return;
      seen.add(key);
      links.push({ href, text: label });
    };
    // HTML 裡的 <a href>：可以看到「顯示文字」和「真正網址」
    let plain = text;
    if (/<a[\s>]/i.test(text)) {
      const doc = new DOMParser().parseFromString(text, "text/html"); // DOMParser 不會執行腳本、不會載入圖片
      doc.querySelectorAll("a[href]").forEach((a) => push(a.getAttribute("href"), a.textContent.replace(/\s+/g, " ").trim().slice(0, 200)));
      // 連結上「顯示的文字」已經在上面分析過，不要再當成另一個網址
      doc.querySelectorAll("a").forEach((a) => a.remove());
      plain = doc.documentElement.textContent;
    }
    // 純文字裡的網址
    const hrefs = new Set(links.map((l) => l.href));
    const re = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
    let m;
    while ((m = re.exec(plain))) {
      const u = m[0].replace(/[.,;:!?)\]}）」』。，、]+$/, "");
      if (!hrefs.has(u)) { hrefs.add(u); push(u, ""); }
    }
    // 給「詐騙話術」檢查用的純文字（含連結上的文字）
    const fullText = /<[a-z!]/i.test(text) ? new DOMParser().parseFromString(text, "text/html").documentElement.textContent : text;
    return { links, notes, fullText: fullText.replace(/\s+/g, " ") };
  }

  // 常見詐騙話術（參考 165 反詐騙宣導的常見手法）
  // strong：幾乎只有詐騙會這樣說；weak：正常信也可能出現，要搭配其他特徵
  const SCAM_PHRASES = [
    { re: /解除(分期|自動扣款)|重複扣款|分期(付款)?設定錯誤|誤設(為)?分期/, w: 3, why: "提到「解除分期付款／重複扣款」，這是台灣最常見的詐騙話術" },
    { re: /驗證碼|OTP|簡訊密碼|動態密碼/i, w: 2, why: "跟你要驗證碼或簡訊密碼；銀行和正規網站絕不會跟你要" },
    { re: /(ATM|自動櫃員機).{0,10}(操作|轉帳|解除)|遊戲點數|禮物卡|超商.{0,4}(代碼|繳費|點數)|購買點數/i, w: 3, why: "要你去 ATM 操作、或買點數／禮物卡付款，這是詐騙才會用的方法" },
    { re: /(保證|穩賺|穩定)(獲利|收益|不賠)|高報酬|飆股|內線消息|投資老師|帶單/, w: 3, why: "保證獲利、穩賺不賠的投資，幾乎都是投資詐騙" },
    { re: /加.{0,3}(LINE|賴|line)|LINE\s*ID|加入.{0,4}(群組|社群)/i, w: 1, why: "要你加 LINE 或加入群組私下聯絡" },
    { re: /恭喜.{0,6}(中獎|得獎|獲得|抽中)|領取.{0,4}(獎金|獎品|贈品)|幸運得主/, w: 2, why: "說你中獎了要你領獎" },
    { re: /(帳戶|帳號|戶頭|信用卡).{0,6}(凍結|停用|異常|鎖定|停權|盜用)/, w: 2, why: "說你的帳號出問題或被凍結，想讓你緊張" },
    { re: /(包裹|貨件|快遞).{0,8}(無法(投遞|配送)|配送失敗|地址(錯誤|不完整))|補(繳)?運費|關稅/, w: 2, why: "說包裹配送失敗要你補運費或關稅" },
    { re: /退稅|退款通知|補助款|紓困金|普發/, w: 1, why: "提到退稅、退款或補助（政府和公司不會用郵件連結叫你領錢）" },
    { re: /(24|48)\s*小時內|立即(處理|驗證|更新|登入)|逾期.{0,6}(停用|凍結|註銷)|否則.{0,8}(停用|凍結|註銷|法律)/, w: 1, why: "製造時間壓力，要你馬上處理" },
    { re: /(法院|地檢署|檢察官|警察局).{0,10}(通知|傳票|偵查|凍結)|監管帳戶|洗錢/, w: 3, why: "假冒法院、檢警說你涉案，這是假檢警詐騙" },
    { re: /(提供|輸入|確認).{0,6}(身分證|身份證|信用卡號|卡號|安全碼|CVV)/i, w: 2, why: "要你提供身分證、信用卡號或安全碼" },
  ];
  function checkText(text) {
    const hits = SCAM_PHRASES.filter((p) => p.re.test(text || ""));
    const score = hits.reduce((n, p) => n + p.w, 0);
    return { level: score >= 4 ? "high" : score >= 2 ? "medium" : "low", reasons: hits.map((p) => p.why) };
  }

  const FREE_MAIL = ["gmail.com", "yahoo.com", "yahoo.com.tw", "hotmail.com", "outlook.com", "live.com", "icloud.com", "msn.com", "qq.com", "163.com"];
  const IMPERSONATE_WORDS = ["銀行", "郵局", "中華郵政", "國稅", "財政部", "監理", "警察", "法院", "LINE", "蝦皮", "momo", "PChome", "Apple", "Google", "Microsoft", "PayPal", "Netflix", "客服", "國泰", "玉山", "中信", "中國信託", "富邦", "台新"];

  function checkSender(senderRaw) {
    const m = senderRaw.match(/([^\s<>"']+@([^\s<>"']+\.[^\s<>"']+))/);
    if (!m) return null;
    const email = m[1].toLowerCase(), domain = m[2].toLowerCase().replace(/[>.]+$/, "");
    const display = senderRaw.replace(m[0], "").replace(/[<>"]/g, "").trim();
    const r = R.assess("https://" + domain);
    // 寄件人不是網頁，https 這一項不適用
    r.passed = r.passed.filter((t) => !t.includes("https"));
    const extra = [];
    if (FREE_MAIL.includes(domain)) {
      // 「gmail.com 是 Gmail 官方網域」對寄件人來說沒有意義，任何人都能申請
      r.passed = r.passed.filter((t) => !t.includes("官方網域"));
      const word = IMPERSONATE_WORDS.find((w) => display.toLowerCase().includes(w.toLowerCase()));
      if (word) { extra.push(`寄件人自稱「${display}」，卻是用免費信箱（${domain}）寄信；正式機構不會這樣做`); r.score += 4; }
      else r.passed.push(`寄件網域 ${domain} 是一般免費信箱`);
    }
    r.reasons.push(...extra);
    r.level = r.score >= 4 ? "high" : r.score >= 2 ? "medium" : "low";
    return { email, domain, display, r };
  }

  function looksLikeUrlText(t) { return /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(t.trim()); }

  function analyzeLink(l) {
    let url = l.href;
    if (/^www\./i.test(url)) url = "https://" + url;
    const r = R.assess(url);
    if (l.text && looksLikeUrlText(l.text)) {
      const shown = R.normalizeHost(l.text);
      if (shown && r.host && !R.endsWithDomain(r.host, shown) && !R.endsWithDomain(shown, r.host)) {
        r.reasons.unshift(`連結上顯示的是「${shown}」，但點下去實際會連到「${r.host}」—這是典型的釣魚手法`);
        r.score += 5; r.level = "high";
      } else if (shown) r.passed.push("連結顯示的網址和實際網址一致");
    }
    return { url, text: l.text, r };
  }

  // 分析一封信：raw 是郵件內容（HTML / 純文字 / 原始郵件），senderRaw 是寄件人
  function scan(raw, senderRaw) {
    const { links, notes, fullText } = extractLinks(raw);
    const text = checkText(fullText);
    const sender = senderRaw ? checkSender(senderRaw) : null;
    const results = links.slice(0, 200).map(analyzeLink);
    const order = { high: 0, medium: 1, low: 2 };
    results.sort((a, b) => order[a.r.level] - order[b.r.level]);
    const counts = { high: 0, medium: 0, low: 0 };
    results.forEach((x) => counts[x.r.level]++);
    const levels = [counts.high ? "high" : counts.medium ? "medium" : "low", sender ? sender.r.level : "low", text.level];
    const overall = levels.includes("high") ? "high" : levels.includes("medium") ? "medium" : "low";
    return { links, notes, sender, results, counts, overall, text, truncated: links.length > 200 };
  }

  return { scan, checkText, extractLinks, checkSender, analyzeLink, looksLikeUrlText };
})();
