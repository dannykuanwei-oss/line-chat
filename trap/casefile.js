// 案件資料夾:一鍵把所有證據整理成「可以直接交給警方 / 調查局」的資料夾,打包成 ZIP(Windows 直接點兩下就能解開)
//
// 駭客入侵證據_20261216-0930/
//   00_請先看我_案件報告.html   給承辦人看的報告:案件資訊、摘要、攻擊者 IP、時間軸、帳密、指令、證據指紋(可直接列印)
//   01_事件清單.csv             所有事件,Excel 直接開
//   02_攻擊者IP清單.csv         每個 IP 第一次 / 最後一次出現、做了什麼
//   03_連線錄影/*.txt           每條連線的完整對話,看得懂的文字版
//   04_原始證據/                原封不動的原始檔(log.jsonl、raw/、sessions/),有雜湊鏈保護
//   05_驗證工具/                驗證程式 + 驗證方法說明
//   SHA256SUMS.txt              資料夾裡每一個檔案的 SHA-256
//
// 安全:駭客送來的內容全部都會「跳脫」,不會在承辦人的電腦上變成可執行的網頁或 Excel 公式。
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { verify, readTranscript, sha256 } = require('./evidence');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// CSV:防止 Excel 公式注入(=、+、-、@ 開頭的內容前面加 ')
const csvCell = (v) => { let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
const csv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const tw = (iso) => { if (!iso) return ''; const d = new Date(new Date(iso).getTime() + 8 * 3600e3); return d.toISOString().replace('T', ' ').slice(0, 23) + ' (UTC+8)'; };
const pad = (n) => String(n).padStart(2, '0');
const TYPE_ZH = {
  start: '陷阱啟動', stop: '陷阱關閉', connect: '連線', disconnect: '連線結束', login: '嘗試登入', 'login-page': '開啟登入頁', 'shell-open': '進入假終端機',
  command: '執行指令', 'owner-note': '報案人註記', 'bait-file': '偷取誘餌機密檔', 'bait-opened': '誘餌檔案被打開', 'bait-created': '建立誘餌檔案', attack: '攻擊行為', scan: '掃描漏洞', probe: '探測', 'rejected-too-many': '連線過多被拒', export: '匯出證據',
};
const TAG_ZH = {
  'sql-injection': 'SQL 注入', xss: '跨站腳本(XSS)', 'path-traversal': '路徑穿越 / 讀取系統檔', 'command-injection': '指令注入', log4shell: 'Log4Shell 漏洞利用',
  'php-exploit': 'PHP 漏洞利用', shellshock: 'Shellshock 漏洞利用', 'bait-credential': '使用誘餌檔案裡偷來的帳密',
};

function describe(e) {
  if (e.type === 'start') return `主機 ${e.host},對外位址 ${(e.addresses || []).join(', ')},誘餌金鑰 ${JSON.stringify(e.canary)}`;
  if (e.type === 'disconnect') return `連線 ${Math.round((e.durationMs || 0) / 1000)} 秒,收到 ${e.bytesIn} bytes,送出 ${e.bytesOut} bytes`;
  if (e.type === 'bait-opened') return `誘餌檔案(編號 ${e.baitId}${e.baitLabel ? ',放在:' + e.baitLabel : ''})被打開,使用 ${e.ua || '未知程式'}`;
  if (e.type === 'bait-created') return `建立誘餌檔案「${e.baitFile}」編號 ${e.baitId}${e.baitLabel ? ',放在:' + e.baitLabel : ''},誘餌密碼 ${e.baitPassword}`;
  if (e.type === 'owner-note') return `報案人註記:證據編號 ${e.refSeq} 是報案人自己操作(${e.note}),不是攻擊`;
  if (e.type === 'export') return `匯出案件資料夾 ${e.packageName || ''}`;
  if (e.cmd != null) return `$ ${e.cmd}`;
  if (e.user != null || e.pass != null) return `帳號「${e.user ?? ''}」 密碼「${e.pass ?? ''}」` + (e.baitId ? `(這是誘餌檔案編號 ${e.baitId} 裡的密碼,證明對方偷了該檔案)` : '');
  if (e.path) return `${e.method || ''} ${e.path}`;
  return '';
}

function loadEvents(dir) {
  try { return fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

const notesOf = (events) => { const m = {}; for (const e of events) if (e.type === 'owner-note') m[e.refSeq] = e.note; return m; };

function ipSummary(events) {
  const m = new Map();
  const notes = notesOf(events);
  for (const e of events) {
    if (!e.ip || notes[e.seq]) continue;
    const s = m.get(e.ip) || { ip: e.ip, first: e.time, last: e.time, count: 0, services: new Set(), logins: 0, commands: 0, tags: new Set(), uas: new Set(), bait: 0 };
    s.last = e.time; s.count++; s.services.add(e.service);
    if (e.type === 'login') s.logins++;
    if (e.type === 'command') s.commands++;
    if (e.type === 'bait-file') s.bait++;
    for (const t of e.tags || []) s.tags.add(t);
    if (e.ua) s.uas.add(e.ua);
    m.set(e.ip, s);
  }
  return [...m.values()].sort((a, b) => b.count - a.count);
}

function transcriptText(dir, id) {
  const t = readTranscript(dir, id);
  if (!t) return null;
  const vis = (s) => s.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\xff]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
  const lines = [`連線錄影 ${id}`, '說明:「對方 →」是攻擊者送來的內容,「陷阱 ←」是陷阱程式回應的內容。時間為台灣時間。', '原始位元組請見 04_原始證據/sessions/' + id + '.jsonl(base64 編碼)', ''];
  for (const r of t) {
    if (r.meta) { lines.push(`連線開始 ${tw(r.t)}`, `對方 ${r.meta.ip}:${r.meta.remotePort} → 本機 ${r.meta.localIp}:${r.meta.localPort}(${r.meta.service})`, '-'.repeat(60)); continue; }
    const body = /^(\xff[\xfb-\xfe].)+$/s.test(r.text) ? '(Telnet 控制碼:' + vis(r.text) + ')' : vis(r.text).replace(/\n+$/, '');
    lines.push(`[${tw(r.t).slice(11, 23)}] ${r.dir === 'in' ? '對方 →' : '陷阱 ←'} ${body.replace(/\n/g, '\n' + ' '.repeat(22))}`);
  }
  return lines.join('\n') + '\n';
}

function reportHtml({ caseInfo, events, ips, v, pkgName, now, fileList, transcripts }) {
  const notes = notesOf(events);
  const attackers = events.filter((e) => e.ip && !notes[e.seq]);
  const first = attackers[0]?.time, last = attackers[attackers.length - 1]?.time;
  const logins = events.filter((e) => e.type === 'login');
  const cmds = events.filter((e) => e.type === 'command');
  const bait = events.filter((e) => e.type === 'bait-file');
  const tagCount = {};
  for (const e of events) for (const t of e.tags || []) tagCount[t] = (tagCount[t] || 0) + 1;
  const starts = events.filter((e) => e.type === 'start');
  const ci = caseInfo || {};
  const field = (k, label) => `<tr><th>${label}</th><td>${esc(ci[k]) || '<span class="blank">(未填寫)</span>'}</td></tr>`;
  const important = events.filter((e) => ['login', 'shell-open', 'command', 'bait-file', 'attack', 'bait-opened', 'bait-created', 'owner-note'].includes(e.type)).slice(0, 2000);
  return `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>網路攻擊證據報告 ${esc(pkgName)}</title><style>
body{font:15px/1.6 "Microsoft JhengHei","Noto Sans TC",sans-serif;color:#111;max-width:1000px;margin:24px auto;padding:0 18px}h1{font-size:24px;border-bottom:3px solid #111;padding-bottom:6px}
h2{font-size:18px;margin-top:30px;border-left:5px solid #b91c1c;padding-left:8px}table{border-collapse:collapse;width:100%;margin:8px 0;font-size:13px}th,td{border:1px solid #999;padding:4px 7px;text-align:left;vertical-align:top}
th{background:#f1f1f1;white-space:nowrap}td.m,code{font-family:Consolas,monospace;word-break:break-all}.blank{color:#999}.ok{color:#15803d;font-weight:bold}.bad{color:#b91c1c;font-weight:bold}
.note{background:#fffbea;border:1px solid #e5c100;padding:8px 12px;font-size:14px}.sum td{font-size:15px}@media print{h2{break-after:avoid}tr{break-inside:avoid}}
</style></head><body>
<h1>網路攻擊證據報告</h1>
<p>案件資料夾:<code>${esc(pkgName)}</code><br>報告產生時間:${esc(tw(now))}</p>

<h2>一、案件資訊</h2>
<table>${field('reporter', '報案人')}${field('phone', '聯絡電話')}${field('email', 'Email')}${field('location', '設備所在地 / 網址')}${field('discovered', '發現時間')}${field('description', '事件說明')}</table>

<h2>二、這是什麼</h2>
<div class="note">本資料由「誘捕系統(Honeypot)」自動記錄。誘捕系統是報案人自己架設、專門用來吸引攻擊的<b>假伺服器</b>,裡面沒有真實資料,
對外顯示的資料庫密碼、雲端金鑰等皆為<b>誘餌</b>。系統只被動記錄連入者的行為,<b>未對任何人進行反擊、下載或執行對方提供的程式</b>。
所有連入者都是主動連線到這台伺服器,並自行輸入帳號密碼、指令或攻擊字串。<br>報案人另外製作了「誘餌檔案」(看起來像重要資料的假檔案)放在自己的設備上。誘餌檔案被打開時會載入一張 1 像素的圖片,因此留下開啟者的 IP 與時間;檔案內的帳號密碼也是誘餌,有人拿去登入即可證明該檔案已被竊取。誘餌檔案內沒有任何惡意程式。</div>
${starts.map((s) => `<p>陷阱主機:<code>${esc(s.host)}</code>,對外位址 <code>${esc((s.addresses || []).join(', '))}</code>,開啟服務 <code>${esc(JSON.stringify(s.ports))}</code>,啟動於 ${esc(tw(s.time))}</p>`).slice(-3).join('')}

<h2>三、摘要</h2>
<table class="sum">
<tr><th>記錄期間</th><td>${esc(tw(first))} ~ ${esc(tw(last))}</td></tr>
<tr><th>事件總數</th><td>${events.length} 筆</td></tr>
<tr><th>不同攻擊來源 IP</th><td>${ips.length} 個</td></tr>
<tr><th>嘗試登入</th><td>${logins.length} 次</td></tr>
<tr><th>闖入假終端機後執行的指令</th><td>${cmds.length} 個</td></tr>
<tr><th>偷取誘餌機密檔</th><td>${bait.length} 次</td></tr>
<tr><th>誘餌檔案被打開</th><td>${events.filter((e) => e.type === 'bait-opened' && !notes[e.seq]).length} 次${Object.keys(notes).length ? `(另有 ${Object.keys(notes).length} 筆經報案人註記為自己操作,不計入)` : ''}</td></tr>
<tr><th>偵測到的攻擊手法</th><td>${Object.entries(tagCount).map(([t, n]) => esc(TAG_ZH[t] || t) + ` ${n} 次`).join('、') || '無'}</td></tr>
<tr><th>證據完整性</th><td>${v.ok ? `<span class="ok">✔ 驗證通過,未被竄改</span>` : `<span class="bad">✘ 驗證有問題</span><br>${v.problems.map(esc).join('<br>')}`}<br>雜湊鏈最後一筆:<code>${esc(v.head)}</code></td></tr>
</table>

<h2>四、攻擊來源 IP</h2>
<table><tr><th>IP</th><th>第一次出現</th><th>最後一次出現</th><th>次數</th><th>服務</th><th>登入</th><th>指令</th><th>攻擊手法</th></tr>
${ips.map((s) => `<tr><td class="m">${esc(s.ip)}</td><td>${esc(tw(s.first))}</td><td>${esc(tw(s.last))}</td><td>${s.count}</td><td>${esc([...s.services].join(', '))}</td><td>${s.logins}</td><td>${s.commands}</td><td>${esc([...s.tags].map((t) => TAG_ZH[t] || t).join('、'))}</td></tr>`).join('')}</table>
<p style="font-size:13px">註:IP 位址可透過 TWNIC / APNIC WHOIS 查詢所屬網路業者,再由檢警依法向業者調閱使用者資料。</p>

<h2>五、重要事件時間軸</h2>
<p style="font-size:13px">只列出登入、指令、偷取機密、攻擊行為(最多 2000 筆)。完整清單見「01_事件清單.csv」。「證據編號」對應原始紀錄 log.jsonl 的 seq。</p>
<table><tr><th>證據編號</th><th>時間(台灣)</th><th>來源 IP</th><th>服務</th><th>行為</th><th>內容</th></tr>
${important.map((e) => `<tr><td>${e.seq}</td><td>${esc(tw(e.time))}</td><td class="m">${esc(e.ip)}${e.remotePort ? ':' + e.remotePort : ''}</td><td>${esc(e.service)}</td><td>${esc(TYPE_ZH[e.type] || e.type)}${(e.tags || []).length ? '<br>' + esc(e.tags.map((t) => TAG_ZH[t] || t).join('、')) : ''}</td><td class="m">${esc(describe(e))}${notes[e.seq] ? '<br><b style="color:#15803d">※ 報案人註記:此筆為報案人自己操作,不是攻擊</b>' : ''}</td></tr>`).join('') || '<tr><td colspan="6">無</td></tr>'}</table>

<h2>六、連線錄影</h2>
<p>每條 Telnet / FTP 連線的完整對話在「03_連線錄影」資料夾,共 ${transcripts.length} 條。</p>

<h2>七、證據保全說明</h2>
<ol>
<li>每筆事件記錄時間(UTC,精確到毫秒)、來源 IP 與連接埠、本機連接埠,以及完整的請求標頭。</li>
<li>網頁請求的原文(請求行、標頭、內容)以原始位元組保存在 <code>04_原始證據/raw/</code>,檔名即其 SHA-256。</li>
<li>Telnet / FTP 連線的每一個位元組(雙向、含時間)保存在 <code>04_原始證據/sessions/</code>。</li>
<li>所有事件以 <b>SHA-256 雜湊鏈</b> 串接:每筆紀錄包含上一筆的雜湊值,任何一筆被修改、刪除、插入或調換順序都會使驗證失敗。原始檔與錄影檔的雜湊亦納入雜湊鏈。</li>
<li>報案人另有將雜湊鏈的值定時傳送至外部通訊平台(若有設定),可作為第三方時間佐證。</li>
<li>本資料夾所有檔案的 SHA-256 列於 <code>SHA256SUMS.txt</code>。驗證方法見 <code>05_驗證工具/驗證方法.txt</code>。</li>
</ol>

<h2>八、檔案清單與指紋(SHA-256)</h2>
<table><tr><th>檔案</th><th>大小</th><th>SHA-256</th></tr>${fileList.map(([n, size, h]) => `<tr><td class="m">${esc(n)}</td><td>${size}</td><td class="m">${h}</td></tr>`).join('')}</table>
<p style="margin-top:40px">報案人簽名:______________________  日期:______________</p>
</body></html>`;
}

const VERIFY_HELP = `證據驗證方法
============

方法一:檢查每個檔案有沒有被改過(不用裝任何東西)
  Windows (PowerShell),在案件資料夾裡執行:
    Get-FileHash -Algorithm SHA256 -Path "04_原始證據\\log.jsonl"
  然後跟 SHA256SUMS.txt 裡同一個檔案的值比對,必須一模一樣。
  Linux / Mac:
    sha256sum -c SHA256SUMS.txt

方法二:驗證整條雜湊鏈(需要安裝 Node.js 18 以上,https://nodejs.org)
  在案件資料夾裡執行:
    node 05_驗證工具/verify.js 04_原始證據
  會顯示「✅ 完整,沒有被竄改」或列出哪一筆有問題。

雜湊鏈原理:
  04_原始證據/log.jsonl 每一行是一筆事件,有三個欄位:
    seq  = 流水號,從 1 開始連續
    prev = 上一行的 hash(第一行為 64 個 0)
    hash = SHA-256( 這一行去掉 hash 欄位後的 JSON 文字 )
  事件中的 rawSha256 / transcriptSha256 是 raw/ 與 sessions/ 中對應檔案的 SHA-256。
  只要任何一個字被改,該行的 hash 就會對不上;刪除或插入任何一行,流水號和 prev 就會接不起來。
`;

// ---------- ZIP(UTF-8 檔名,Windows 10/11、Mac 都能直接解開) ----------
const CRC_TABLE = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files, date = new Date()) {
  const local = [], central = [];
  let offset = 0;
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  for (const [name, data] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(useDeflate ? 8 : 0, 8);
    h.writeUInt16LE(dosTime, 10); h.writeUInt16LE(dosDate, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(nameBuf.length, 26); h.writeUInt16LE(0, 28);
    local.push(h, nameBuf, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(0x0314, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(useDeflate ? 8 : 0, 10);
    c.writeUInt16LE(dosTime, 12); c.writeUInt16LE(dosDate, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE((0o100444 << 16) >>> 0, 38); c.writeUInt32LE(offset, 42); // 唯讀
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  if (offset > 0xffffffff || files.length > 0xffff) throw new Error('證據太大(超過 4GB 或 65535 個檔案),請改用 tar.gz 匯出');
  return Buffer.concat([...local, cd, end]);
}

// 產生案件資料夾,回傳 { name, zip, sha256, files }
function buildCase(dir, caseInfo = {}, { trapDir = __dirname } = {}) {
  const now = new Date().toISOString();
  const t = new Date(Date.now() + 8 * 3600e3);
  const name = `駭客入侵證據_${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}-${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}${pad(t.getUTCSeconds())}`;
  const events = loadEvents(dir);
  const v = verify(dir);
  const ips = ipSummary(events);
  const files = [];
  const add = (rel, data) => files.push([rel, Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')]);

  // 01 事件清單
  add('01_事件清單.csv', csv([
    ['證據編號(seq)', '時間(台灣)', '時間(UTC)', '來源IP', '來源埠', '本機埠', '服務', '行為', '內容', '攻擊手法', '瀏覽器/工具', 'X-Forwarded-For', '連線編號', '原文SHA-256', '本筆雜湊'],
    ...events.map((e) => [e.seq, tw(e.time), e.time, e.ip, e.remotePort, e.localPort, e.service, TYPE_ZH[e.type] || e.type, describe(e), (e.tags || []).map((x) => TAG_ZH[x] || x).join('、'), e.ua, e.forwardedFor, e.session, e.rawSha256, e.hash]),
  ]));
  // 02 IP
  add('02_攻擊者IP清單.csv', csv([
    ['IP', '第一次出現(台灣)', '最後一次出現(台灣)', '事件數', '服務', '登入次數', '指令數', '偷誘餌檔次數', '攻擊手法', '瀏覽器/工具'],
    ...ips.map((s) => [s.ip, tw(s.first), tw(s.last), s.count, [...s.services].join(' '), s.logins, s.commands, s.bait, [...s.tags].map((x) => TAG_ZH[x] || x).join('、'), [...s.uas].slice(0, 5).join(' | ')]),
  ]));
  // 03 連線錄影
  const transcripts = [...new Set(events.filter((e) => e.session).map((e) => e.session))];
  for (const id of transcripts) { const txt = transcriptText(dir, id); if (txt) add(`03_連線錄影/${id}.txt`, '﻿' + txt); }
  // 04 原始證據(原封不動)
  const walk = (d, rel) => { for (const n of fs.readdirSync(d).sort()) { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f, rel + n + '/'); else add('04_原始證據/' + rel + n, fs.readFileSync(f)); } };
  walk(dir, '');
  // 05 驗證工具
  add('05_驗證工具/驗證方法.txt', '﻿' + VERIFY_HELP.replace(/\n/g, '\r\n'));
  add('05_驗證工具/verify.js', fs.readFileSync(path.join(trapDir, 'verify.js')));
  add('05_驗證工具/evidence.js', fs.readFileSync(path.join(trapDir, 'evidence.js')));
  // 00 報告(含上面所有檔案的指紋)
  const fileList = files.map(([n, b]) => [n, b.length, sha256(b)]);
  add('00_請先看我_案件報告.html', reportHtml({ caseInfo, events, ips, v, pkgName: name, now, fileList, transcripts }));
  // 案件資訊另存一份純文字
  add('案件資訊.txt', '﻿' + [`案件資料夾:${name}`, `產生時間:${tw(now)}`, `報案人:${caseInfo.reporter || ''}`, `聯絡電話:${caseInfo.phone || ''}`, `Email:${caseInfo.email || ''}`, `設備所在地 / 網址:${caseInfo.location || ''}`, `發現時間:${caseInfo.discovered || ''}`, '事件說明:', caseInfo.description || '', ''].join('\r\n'));
  // SHA256SUMS
  const sums = files.map(([n, b]) => `${sha256(b)}  ${n}`).join('\n') + '\n';
  add('SHA256SUMS.txt', sums);

  const z = zip(files.map(([n, b]) => [`${name}/${n}`, b]));
  return { name, zip: z, sha256: sha256(z), files: files.length, events: events.length, ok: v.ok, head: v.head };
}

module.exports = { buildCase, zip, crc32, csvCell, esc, tw, describe, TYPE_ZH, TAG_ZH, transcriptText, loadEvents, notesOf };
