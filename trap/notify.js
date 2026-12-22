// 有紀錄就寄 Email 通知你,信裡附上完整紀錄(就算網站之後重新開機、紀錄被清空,信箱裡還有一份)
//
// 用 Resend(https://resend.com)的 HTTPS 寄信服務。Render 免費方案擋掉一般寄信用的 SMTP 連接埠,所以不用 Gmail 密碼寄信。
// 設定都放在 Render 的 Environment,不要寫進程式:
//   RESEND_API_KEY    Resend 的 API 金鑰(re_ 開頭)
//   ALERT_EMAIL       要收通知的信箱(用預設寄件人時,必須是你註冊 Resend 用的那個信箱)
//   ALERT_EMAIL_FROM  寄件人(選填),預設 Hacker Trap <onboarding@resend.dev>
//   ALERT_TIMEZONE    信裡的時間用哪個時區(選填),預設 Asia/Taipei
//
// 寄信規則:
//   - 有新紀錄,約 20 秒後寄出(把同一波的紀錄放在同一封)
//   - 之後同一波攻擊的紀錄,最多每 3 分鐘合併寄一封,不會一直轟炸信箱
//   - 一天寄超過 80 封後,改成每小時寄一封(Resend 免費方案一天上限 100 封)
//   - 寄失敗會自動重試,紀錄不會丟掉
//   - 網站開機時寄一封「陷阱已啟動」,這也代表之前的紀錄已經清空了

const TYPE_TEXT = {
  'bait-opened': '誘餌檔案被打開',
  login: '有人在假登入頁輸入帳號密碼',
  'login-page': '有人打開假登入頁',
  'bait-file': '有人偷看假機密檔',
  attack: '有人發動攻擊',
  scan: '有人在掃描網站',
  command: '有人輸入指令',
  'rejected-too-many': '同時連線太多被擋下',
};

// 哪些紀錄要通知:有來源 IP、不是陷阱自己的系統紀錄、不是單純路過的掃描器
function worthNotifying(e) {
  if (!e || !e.ip || e.service === 'trap') return false;
  return !['probe', 'connect', 'disconnect'].includes(e.type);
}

function createMailer(opts = {}) {
  const apiKey = opts.apiKey;
  const to = opts.to;
  if (!apiKey || !to) return null;
  const from = opts.from || 'Hacker Trap <onboarding@resend.dev>';
  const apiUrl = (opts.apiUrl || 'https://api.resend.com').replace(/\/+$/, '') + '/emails';
  const timeZone = opts.timeZone || 'Asia/Taipei';
  const firstDelayMs = opts.firstDelayMs ?? 20e3;
  const gapMs = opts.gapMs ?? 3 * 60e3;
  const slowGapMs = opts.slowGapMs ?? 60 * 60e3;
  const dailyLimit = opts.dailyLimit ?? 80;
  const retryMs = opts.retryMs ?? 60e3;
  const describeIp = opts.describeIp || (() => '');
  const head = opts.head || (() => null);
  const log = opts.log || ((m) => console.log(m));
  const doFetch = opts.fetch || fetch;

  const queue = [];
  let timer = null, lastSent = 0, sending = null, failures = 0;
  let day = '', sentToday = 0;

  const fmt = (iso) => { try { return new Date(iso).toLocaleString('zh-TW', { timeZone, hour12: false }); } catch { return iso; } };
  const countToday = () => { const d = new Date().toISOString().slice(0, 10); if (d !== day) { day = d; sentToday = 0; } return sentToday; };

  async function send(subject, text, attachments) {
    const body = { from, to: [to], subject, text };
    if (attachments?.length) body.attachments = attachments;
    const r = await doFetch(apiUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`寄信失敗 HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 300)}`);
    countToday();
    sentToday++;
    lastSent = Date.now();
  }

  function line(e) {
    const what = TYPE_TEXT[e.type] || e.type;
    const where = describeIp(e.ip);
    const parts = [`#${e.seq}  ${fmt(e.time)}  ${what}`, `    來源 IP:${e.ip}` + (where ? `(${where})` : '')];
    if (e.baitLabel) parts.push(`    哪個誘餌:${e.baitLabel}`);
    if (e.user != null) parts.push(`    輸入的帳號:${e.user}`);
    if (e.pass != null) parts.push(`    輸入的密碼:${e.pass}`);
    if (e.cmd) parts.push(`    輸入的指令:${e.cmd}`);
    if (e.path) parts.push(`    網址:${e.method || ''} ${e.path}`);
    if (e.ua) parts.push(`    用什麼打開:${e.ua}`);
    if (e.tags?.length) parts.push(`    攻擊類型:${e.tags.join(', ')}`);
    parts.push(`    證據雜湊:${e.hash}`);
    return parts.join('\n');
  }

  function schedule() {
    if (timer || sending || !queue.length) return;
    const gap = countToday() >= dailyLimit ? slowGapMs : gapMs;
    const wait = Math.max(firstDelayMs, lastSent + gap - Date.now(), failures ? Math.min(retryMs * 2 ** (failures - 1), 30 * 60e3) : 0);
    timer = setTimeout(flush, wait);
    timer.unref?.();
  }

  async function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (sending) return sending;
    if (!queue.length) return;
    const batch = queue.splice(0, 300);
    const ips = [...new Set(batch.map((e) => e.ip))];
    const h = head();
    const subject = `[陷阱通知] ${TYPE_TEXT[batch[0].type] || batch[0].type}` + (batch.length > 1 ? ` 等 ${batch.length} 筆紀錄` : '') + `(來自 ${ips.slice(0, 2).join('、')}${ips.length > 2 ? ' 等' : ''})`;
    const text = [
      `你的陷阱抓到 ${batch.length} 筆新紀錄:`,
      '',
      batch.map(line).join('\n\n'),
      '',
      '———',
      '完整紀錄在附件「陷阱紀錄.json」,請把這封信留著,不要刪。',
      '網站重新開機會清空紀錄,有空時也請到監控台按「產生報告」,下載正式的案件報告。',
      h ? `寄出時證據鏈最後一筆:第 ${h.seq} 筆,雜湊 ${h.hash}` : '',
    ].join('\n');
    const json = JSON.stringify({ sentAt: new Date().toISOString(), chainHead: h, events: batch }, null, 2);
    sending = send(subject, text, [{ filename: '陷阱紀錄.json', content: Buffer.from(json).toString('base64') }])
      .then(() => { failures = 0; })
      .catch((err) => { failures++; queue.unshift(...batch); if (queue.length > 5000) queue.splice(5000); log('⚠️ ' + err.message); })
      .finally(() => { sending = null; schedule(); });
    return sending;
  }

  return {
    add(e) { if (!worthNotifying(e)) return false; queue.push(e); schedule(); return true; },
    // 立刻寄一封簡單的通知(例如陷阱啟動)
    notice(subject, text) { return send(subject, text).catch((err) => log('⚠️ ' + err.message)); },
    flush,
    pending: () => queue.length,
    close() { if (timer) clearTimeout(timer); timer = null; },
  };
}

module.exports = { createMailer, worthNotifying, TYPE_TEXT };
