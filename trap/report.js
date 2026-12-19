// 案件報告:一個來源 IP = 一個案件。按一下就產生「一個 HTML 檔案」,報告內容自動寫好,可以直接交給警方。
// 檔案裡包含:案件資訊、自動撰寫的事件經過、IP 位置與網路業者、完整時間軸、連線錄影、請求原文、證據完整性、完整原始紀錄。
// 用瀏覽器打開即可閱讀或列印(也可以「列印 → 另存為 PDF」)。
const fs = require('fs');
const path = require('path');
const { verify, sha256 } = require('./evidence');
const { esc, tw, describe, TYPE_ZH, TAG_ZH, transcriptText, loadEvents, notesOf } = require('./casefile');
const { placeText } = require('./geo');

// 把事件依來源 IP 分成案件(不含你標記為「自己」的紀錄)
function buildCases(events, geoOf = () => null) {
  const notes = notesOf(events);
  const m = new Map();
  for (const e of events) {
    if (!e.ip || e.service === 'trap' || notes[e.seq]) continue;
    let c = m.get(e.ip);
    if (!c) { c = { ip: e.ip, first: e.time, last: e.time, count: 0, logins: 0, commands: 0, baitOpened: 0, baitCreds: 0, attacks: 0, baitFiles: 0, services: new Set() }; m.set(e.ip, c); }
    c.last = e.time; c.count++; c.services.add(e.service);
    if (e.type === 'login') c.logins++;
    if (e.type === 'command') c.commands++;
    if (e.type === 'bait-opened') c.baitOpened++;
    if (e.type === 'bait-file') c.baitFiles++;
    if (e.baitId && e.type === 'login') c.baitCreds++;
    if (e.tags?.length) c.attacks++;
  }
  return [...m.values()].map((c) => {
    const g = geoOf(c.ip);
    const did = [];
    if (c.baitOpened) did.push(`打開誘餌檔案 ${c.baitOpened} 次`);
    if (c.baitCreds) did.push(`使用誘餌帳密 ${c.baitCreds} 次`);
    if (c.logins) did.push(`嘗試登入 ${c.logins} 次`);
    if (c.commands) did.push(`執行指令 ${c.commands} 個`);
    if (c.baitFiles) did.push(`偷看機密檔 ${c.baitFiles} 次`);
    if (c.attacks) did.push(`攻擊行為 ${c.attacks} 次`);
    if (!did.length) did.push(`探測 ${c.count} 次`);
    // 嚴重程度:打開誘餌 / 用誘餌帳密 / 進終端機 最嚴重
    const level = c.baitOpened || c.baitCreds || c.commands ? 3 : c.logins || c.attacks || c.baitFiles ? 2 : 1;
    return { ip: c.ip, first: c.first, last: c.last, count: c.count, services: [...c.services], summary: did.join('、'), level, place: placeText(g), isp: g?.isp || g?.org || '', asn: g?.asn || '' };
  }).sort((a, b) => b.level - a.level || (a.last < b.last ? 1 : -1));
}

const SERVICE_ZH = { http: '網站', telnet: 'Telnet 遠端登入', ftp: 'FTP 檔案傳輸', bait: '誘餌檔案' };

// 自動撰寫事件經過
function narrative(ip, evs, g) {
  const first = evs[0], last = evs[evs.length - 1];
  const where = g && !g.private && !g.failed ? `(查詢結果位於${placeText(g)}${g.isp || g.org ? ',網路業者為' + (g.isp || g.org) : ''}${g.asn ? '(' + g.asn + ')' : ''})` : '';
  const parts = [];
  const by = (t) => evs.filter((e) => e.type === t);
  const opened = by('bait-opened');
  if (opened.length) {
    const labels = [...new Set(opened.map((e) => e.baitLabel).filter(Boolean))];
    parts.push(`開啟報案人放置的誘餌檔案 ${opened.length} 次${labels.length ? '(檔案放置於:' + labels.join('、') + ')' : ''},第一次開啟時間為 ${tw(opened[0].time)},開啟時使用的程式為「${opened[0].ua || '未知'}」。由於該檔案僅存放於報案人自己的設備或帳號中,有人開啟即表示該檔案已遭竊取`);
  }
  const logins = by('login');
  if (logins.length) {
    const users = [...new Set(logins.map((e) => e.user).filter((x) => x != null))].slice(0, 10);
    const baitUsed = logins.filter((e) => e.baitId);
    parts.push(`嘗試登入 ${logins.length} 次,使用的帳號包括「${users.join('」、「')}」` + (baitUsed.length ? `;其中 ${baitUsed.length} 次使用的密碼是誘餌檔案(編號 ${[...new Set(baitUsed.map((e) => e.baitId))].join('、')})內的誘餌密碼,證明對方取得並試圖使用該檔案內容` : ''));
  }
  const shell = by('shell-open');
  const cmds = by('command');
  if (shell.length || cmds.length) parts.push(`登入誘捕系統的模擬主機後執行指令 ${cmds.length} 個` + (cmds.length ? `,例如「${cmds.slice(0, 5).map((e) => e.cmd).join('」、「')}」` : ''));
  const bait = by('bait-file');
  if (bait.length) parts.push(`讀取偽裝成機密設定的誘餌檔(${[...new Set(bait.map((e) => e.path))].join('、')})${bait.length} 次`);
  const tags = [...new Set(evs.flatMap((e) => e.tags || []).filter((t) => t !== 'bait-credential'))];
  if (tags.length) parts.push(`送出含有攻擊特徵的請求,攻擊手法包括${tags.map((t) => TAG_ZH[t] || t).join('、')}`);
  const scans = by('scan').length + by('probe').length + by('login-page').length;
  if (scans) parts.push(`另有探測或掃描 ${scans} 次`);
  const services = [...new Set(evs.map((e) => SERVICE_ZH[e.service] || e.service))];
  return `來源 IP 位址 ${ip}${where}於 ${tw(first.time)} 至 ${tw(last.time)} 之間,透過${services.join('、')}連線至報案人設置的誘捕系統,共留下 ${evs.length} 筆紀錄。期間${parts.length ? parts.join(';') : '進行探測'}。以上每一筆紀錄均以 SHA-256 雜湊鏈保全,詳細內容見本報告各節。`;
}

function rawText(dir, h, max = 20000) {
  try {
    const b = fs.readFileSync(path.join(dir, 'raw', h + '.bin'));
    const t = b.subarray(0, max).toString('latin1').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
    return b.length > max ? t + `\n…(以下省略,完整原文共 ${b.length} bytes,SHA-256 ${h})` : t;
  } catch { return '(原文檔案不存在)'; }
}

function buildCaseReport(dir, ip, caseInfo = {}, g = null) {
  const all = loadEvents(dir);
  const notes = notesOf(all);
  const evs = all.filter((e) => e.ip === ip && e.service !== 'trap' && !notes[e.seq]);
  if (!evs.length) return null;
  const v = verify(dir);
  const now = new Date().toISOString();
  const ci = caseInfo || {};
  const row = (k, v2) => `<tr><th>${k}</th><td>${v2 || '<span class="muted">(未填寫)</span>'}</td></tr>`;
  const sessions = [...new Set(evs.filter((e) => e.session).map((e) => e.session))];
  const raws = evs.filter((e) => e.rawSha256);
  const starts = all.filter((e) => e.type === 'start');
  const trapHost = starts.length ? starts[starts.length - 1] : null;
  const safeIp = ip.replace(/[^0-9a-fA-F.:]/g, '_').replace(/:/g, '-');
  const title = `網路攻擊事件報告_${safeIp}`;

  const html = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(title)}</title><style>
body{font:15px/1.7 "Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif;color:#111;max-width:960px;margin:28px auto;padding:0 20px}
h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:32px 0 8px;padding-bottom:4px;border-bottom:1px solid #999}h3{font-size:15px;margin:18px 0 6px}
table{border-collapse:collapse;width:100%;font-size:13.5px;margin:6px 0}th,td{border:1px solid #bbb;padding:5px 8px;text-align:left;vertical-align:top}th{background:#f3f3f3;white-space:nowrap}.kv th{width:1%}
.m{font-family:Consolas,"Courier New",monospace;word-break:break-all}.muted{color:#888}.box{border:1px solid #bbb;padding:10px 14px;background:#fafafa}
pre{white-space:pre-wrap;word-break:break-all;font:12px/1.5 Consolas,"Courier New",monospace;background:#f7f7f7;border:1px solid #ddd;padding:8px 10px;margin:4px 0}
.sign{margin-top:48px;display:flex;gap:60px}@media print{h2{break-after:avoid}tr,pre{break-inside:avoid}details{display:block}details>summary{display:none}}
</style></head><body>
<h1>網路攻擊事件報告</h1>
<div class="muted">案件:來源 IP ${esc(ip)} ／ 報告產生時間:${esc(tw(now))}</div>

<h2>一、報案人資料</h2>
<table class="kv">${row('報案人', esc(ci.reporter))}${row('聯絡電話', esc(ci.phone))}${row('Email', esc(ci.email))}${row('受害設備 / 網址', esc(ci.location))}${row('補充說明', esc(ci.description).replace(/\n/g, '<br>'))}</table>

<h2>二、事件經過(系統自動整理)</h2>
<div class="box">${esc(narrative(ip, evs, g))}</div>

<h2>三、來源 IP 資料</h2>
<table class="kv">
<tr><th>IP 位址</th><td class="m">${esc(ip)}</td></tr>
<tr><th>反查主機名稱</th><td class="m">${esc(g?.hostname) || '<span class="muted">無</span>'}</td></tr>
<tr><th>國家 / 地區 / 城市</th><td>${esc(placeText(g))}</td></tr>
<tr><th>網路業者(ISP)</th><td>${esc(g?.isp) || '<span class="muted">未知</span>'}${g?.org && g.org !== g.isp ? '<br>組織:' + esc(g.org) : ''}</td></tr>
<tr><th>ASN</th><td class="m">${esc(g?.asn) || '<span class="muted">未知</span>'}</td></tr>
${g?.proxy || g?.hosting ? `<tr><th>備註</th><td>此 IP 被標示為${g.proxy ? '代理伺服器 / VPN ' : ''}${g.hosting ? '雲端主機 / 機房' : ''},實際使用者可能在其他地方</td></tr>` : ''}
<tr><th>位置查詢來源</th><td>${esc(g?.source || '未查詢')}${g?.lookedUpAt ? ',查詢時間 ' + esc(tw(g.lookedUpAt)) : ''}</td></tr>
${evs.some((e) => e.forwardedFor) ? `<tr><th>連線方式</th><td>對方連線經雲端平台轉送,本系統由轉送標頭(X-Forwarded-For)取得對方 IP;對方的來源連接埠無法取得,時間軸中標示為「經轉送」</td></tr>` : ''}
<tr><th>第一次 / 最後一次出現</th><td>${esc(tw(evs[0].time))} ／ ${esc(tw(evs[evs.length - 1].time))}</td></tr>
</table>
<p style="font-size:13.5px">說明:IP 位置為資料庫推估之大概位置,通常僅到城市,並非使用者住址。欲查明使用者身分,需由檢警依法持本報告所列之「IP 位址」與「精確時間」(如有來源連接埠亦一併提供)向上述網路業者調閱當時之用戶資料。</p>

<h2>四、完整時間軸</h2>
<p style="font-size:13.5px">時間為台灣時間(UTC+8),精確到毫秒;括號內為原始 UTC 時間。「編號」對應原始紀錄的流水號(seq)。</p>
<table style="table-layout:fixed"><tr><th style="width:52px">編號</th><th style="width:150px">時間</th><th style="width:70px">來源埠</th><th style="width:80px">服務</th><th style="width:110px">行為</th><th>內容</th></tr>
${evs.map((e) => `<tr><td>${e.seq}</td><td>${esc(tw(e.time).replace(' (UTC+8)', ''))}<br><span class="muted m" style="font-size:11px">${esc(e.time)}</span></td><td class="m">${e.forwardedFor ? '<span class="muted">經轉送</span>' : esc(e.remotePort ?? '')}</td><td>${esc(SERVICE_ZH[e.service] || e.service)}</td><td>${esc(TYPE_ZH[e.type] || e.type)}${(e.tags || []).length ? '<br><span class="muted">' + esc(e.tags.map((t) => TAG_ZH[t] || t).join('、')) + '</span>' : ''}</td><td class="m">${esc(describe(e))}${e.ua && e.type !== 'bait-opened' ? '<br><span class="muted">' + esc(e.ua) + '</span>' : ''}</td></tr>`).join('')}
</table>

${sessions.length ? `<h2>五、連線錄影(對方輸入的每一個字)</h2>${sessions.map((id) => `<h3>${esc(id)}</h3><pre>${esc(transcriptText(dir, id) || '(錄影檔不存在)')}</pre>`).join('')}` : ''}

${raws.length ? `<h2>${sessions.length ? '六' : '五'}、請求原文</h2><p style="font-size:13.5px">對方送來的原始資料,一字未改(控制字元以 \\x.. 表示)。</p>${raws.slice(0, 200).map((e) => `<h3>編號 ${e.seq}　${esc(tw(e.time))}　SHA-256 <span class="m">${e.rawSha256}</span></h3><pre>${esc(rawText(dir, e.rawSha256))}</pre>`).join('')}${raws.length > 200 ? `<p>(另有 ${raws.length - 200} 筆原文未列出,見附件原始紀錄)</p>` : ''}` : ''}

<h2>證據保全說明</h2>
<ol style="font-size:14px">
<li>本資料由報案人自行架設之誘捕系統(Honeypot)自動記錄。誘捕系統是專門用來吸引入侵者的假伺服器,其中顯示的帳號密碼、金鑰、機密檔皆為誘餌,不含真實資料。${trapHost ? `誘捕系統主機:${esc(trapHost.host)},啟動時間 ${esc(tw(trapHost.time))}。` : ''}</li>
<li>誘捕系統只被動記錄,未對任何人進行反擊,亦未下載或執行對方提供之任何程式。</li>
<li>每一筆紀錄包含上一筆紀錄的 SHA-256 雜湊值,形成雜湊鏈。任何一筆被修改、刪除、插入或調換順序,驗證都會失敗。請求原文與連線錄影檔的雜湊值亦納入雜湊鏈。</li>
<li>報告產生時驗證結果:<b>${v.ok ? '完整,未遭竄改' : '發現問題:' + esc(v.problems.join(';'))}</b>(共 ${v.count} 筆紀錄,雜湊鏈最後一筆 <span class="m">${esc(v.head)}</span>)。</li>
<li>附件含全部原始紀錄,可用公開的驗證程式重新驗算(說明見附件)。</li>
</ol>

<h2>附件:完整原始紀錄(log.jsonl)</h2>
<p style="font-size:13.5px">以下為誘捕系統全部原始紀錄(共 ${all.length} 筆,包含本案以外的紀錄,以便驗證雜湊鏈完整)。驗證方式:將下方內容存成 log.jsonl,放入資料夾,執行 <span class="m">node verify.js 資料夾</span>(驗證程式:https://github.com/dannykuanwei-oss/line-chat/tree/ccr-a4172c49-hhtq76/trap)。每行的 hash = SHA-256(該行去掉 hash 欄位後的 JSON),prev = 上一行的 hash。</p>
<details><summary>展開原始紀錄</summary><pre>${esc(all.map((e) => JSON.stringify(e)).join('\n'))}</pre></details>

<div class="sign"><div>報案人簽名:____________________</div><div>日期:____________________</div></div>
</body></html>`;
  const buf = Buffer.from(html, 'utf8');
  return { filename: title + '.html', buf, sha256: sha256(buf), events: evs.length, ok: v.ok, head: v.head };
}

module.exports = { buildCases, buildCaseReport, narrative };
