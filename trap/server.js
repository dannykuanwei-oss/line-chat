// 駭客陷阱(Honeypot):假裝成有漏洞的伺服器,把來亂的人做了什麼全部記下來
// 只用 Node 內建模組,不用裝任何套件。
//
// 陷阱:
//   HTTP   假後台登入頁、假 .env / .git / 備份檔、SQL 注入 / XSS / 路徑穿越偵測、慢速拖延(tarpit)
//   Telnet 假登入 + 假 Linux 終端機,記下帳密和每一個指令(不會真的執行任何東西)
//   FTP    假登入,記下帳密
// 管理後台:/<DASH_PATH>  (帳號 admin,密碼 DASH_PASSWORD)
// 證據:所有事件、完整請求原文、每條連線的完整錄影都存在 evidence/,用雜湊鏈防竄改(見 evidence.js)
//
// 重要:這個程式「只記錄、不反擊」。不會下載駭客給的網址、不會執行他的指令、不會攻擊對方。

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const evidence = require('./evidence');
const casefile = require('./casefile');
const bait = require('./bait');
// 誘餌帳密:密碼是從誘餌檔案來的就標記出來
const baitTag = (pass) => { const id = bait.baitIdFromPassword(pass); return id ? { baitId: id } : {}; };
const withBait = (tags, pass) => (bait.baitIdFromPassword(pass) ? [...(tags || []), 'bait-credential'] : tags);

// ---------- 設定 ----------
const env = process.env;
const CFG = {
  httpPort: +(env.PORT || env.HTTP_PORT || 8080),
  telnetPort: +(env.TELNET_PORT ?? 2323), // 0 = 關閉
  ftpPort: +(env.FTP_PORT ?? 2121), // 0 = 關閉
  evidenceDir: env.EVIDENCE_DIR || path.join(__dirname, 'evidence'),
  exportsDir: env.EXPORTS_DIR || path.join(__dirname, 'exports'), // 每次打包的案件資料夾也留一份在這裡
  maxBodyBytes: +(env.MAX_BODY_BYTES || 1024 * 1024), // 每個請求最多保存多少內容
  dashPath: '/' + (env.DASH_PATH || '_trap-' + crypto.randomBytes(4).toString('hex')).replace(/^\/+/, ''),
  dashPassword: env.DASH_PASSWORD || crypto.randomBytes(9).toString('base64url'),
  owner: null, // owner.json:固定的監控台網址 + 密碼雜湊(有這個檔案就優先用它)
  tarpitSeconds: +(env.TARPIT_SECONDS ?? 60), // 0 = 不拖延
  trustProxy: env.TRUST_PROXY === '1' || !!env.RENDER,
  webhook: env.ALERT_WEBHOOK || '', // Discord / Slack / 自己的網址,有人中陷阱就通知
  hostname: env.FAKE_HOSTNAME || 'prod-db-01',
};

// ---------- 紀錄(全部交給證據保存區) ----------
const MAX_MEM = 5000;
const events = []; // 給監控台看的(最近 5000 筆);完整的在 evidence/log.jsonl
let store = null;
const newId = (service) => `${service}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

const lastAlert = new Map(); // ip -> time,同一個 IP 10 分鐘只通知一次
function record(ev) {
  for (const k of Object.keys(ev)) if (typeof ev[k] === 'string' && ev[k].length > 8000) { ev[k] = ev[k].slice(0, 8000); ev.truncated = true; } // 完整內容在 raw/ 或 sessions/
  const entry = store.append(ev);
  events.push(entry);
  if (events.length > MAX_MEM) events.shift();
  if (!CFG.quiet) console.log(`#${entry.seq} [${ev.service}] ${ev.ip || ''} ${ev.type}` + (ev.user != null ? ` user=${ev.user}` : '') + (ev.pass != null ? ` pass=${ev.pass}` : '') + (ev.path ? ` ${ev.method || ''} ${ev.path}` : '') + (ev.cmd ? ` $ ${ev.cmd}` : '') + (ev.tags?.length ? ` [${ev.tags.join(',')}]` : ''));
  alert(entry);
  return entry;
}

// 把雜湊鏈的最新值送到外部(Webhook),當作「第三方時間戳記」:之後就算整台機器被改,也對不上外部那份
function sendWebhook(text) {
  if (!CFG.webhook) return;
  fetch(CFG.webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, content: text }) }).catch(() => {});
}
let lastAnchorSeq = 0;
function anchor() {
  const h = store.head();
  if (h.seq === lastAnchorSeq) return;
  lastAnchorSeq = h.seq;
  sendWebhook(`🔐 證據錨點 ${new Date().toISOString()}:第 ${h.seq} 筆,雜湊 ${h.hash}`);
}

function alert(ev) {
  if (!CFG.webhook || !ev.ip || ev.type === 'probe' || ev.type === 'connect' || ev.type === 'disconnect') return;
  const now = Date.now();
  if (now - (lastAlert.get(ev.ip) || 0) < 10 * 60 * 1000) return;
  lastAlert.set(ev.ip, now);
  sendWebhook(`🪤 陷阱觸發:${ev.service} ${ev.type} 來自 ${ev.ip}` + (ev.user != null ? `(帳號 ${ev.user})` : '') + (ev.path ? ` ${ev.path}` : '') + `\n證據 #${ev.seq} 雜湊 ${ev.hash}`);
}

// ---------- 攻擊手法偵測 ----------
const PATTERNS = [
  ['sql-injection', /(\bunion\b.+\bselect\b|\bor\b\s+['"]?\d+['"]?\s*=\s*['"]?\d+|'\s*or\s*'|--\s*$|;\s*drop\s+table|\bsleep\s*\(|benchmark\s*\(|information_schema)/i],
  ['xss', /(<script|javascript:|onerror\s*=|onload\s*=|<svg[^>]*on\w+=|alert\s*\()/i],
  ['path-traversal', /(\.\.\/|\.\.\\|%2e%2e|\/etc\/passwd|win\.ini|boot\.ini)/i],
  ['command-injection', /(;|\||`|\$\()\s*(cat|ls|id|whoami|wget|curl|nc|bash|sh|uname|ping)\b/i],
  ['log4shell', /\$\{jndi:/i],
  ['php-exploit', /(php:\/\/|allow_url_include|auto_prepend_file|base64_decode\s*\(|eval\s*\()/i],
  ['shellshock', /\(\)\s*\{\s*:;\s*\}/],
];
function detect(...parts) {
  const s = parts.filter(Boolean).map((p) => { try { return p + ' ' + decodeURIComponent(p); } catch { return p; } }).join(' ');
  return PATTERNS.filter(([, re]) => re.test(s)).map(([n]) => n);
}

// ---------- HTTP 陷阱 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fakeKey = (n) => crypto.randomBytes(n).toString('hex');
// 假的機密檔(每次啟動產生一組,如果之後在別處看到這些值,就知道是從陷阱偷走的)
const CANARY = { db: 'Pr0d_' + fakeKey(6), aws: 'AKIA' + fakeKey(8).toUpperCase(), secret: fakeKey(20), jwt: fakeKey(32) };

const LOGIN_PAGE = (title, msg = '') => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{background:#f0f0f1;font-family:Arial,sans-serif;display:flex;justify-content:center;padding-top:8vh}
form{background:#fff;padding:26px 24px;width:300px;box-shadow:0 1px 3px rgba(0,0,0,.13)}h1{font-size:20px;text-align:center;color:#3c434a}
label{font-size:14px;color:#3c434a}input{width:100%;box-sizing:border-box;padding:8px;margin:4px 0 14px;font-size:16px;border:1px solid #8c8f94;border-radius:4px}
button{background:#2271b1;color:#fff;border:0;padding:8px 14px;border-radius:3px;cursor:pointer;float:right}.err{background:#fff;border-left:4px solid #d63638;padding:10px;margin-bottom:14px;font-size:13px}</style></head>
<body><form method="post"><h1>${esc(title)}</h1>${msg ? `<div class="err">${esc(msg)}</div>` : ''}
<label>Username</label><input name="username" autocomplete="username"><label>Password</label><input name="password" type="password" autocomplete="current-password">
<button>Log In</button><div style="clear:both"></div></form></body></html>`;

const FAKE_FILES = {
  '/.env': () => `APP_ENV=production\nAPP_KEY=base64:${Buffer.from(CANARY.jwt).toString('base64')}\nDB_HOST=10.0.3.12\nDB_DATABASE=prod\nDB_USERNAME=root\nDB_PASSWORD=${CANARY.db}\nAWS_ACCESS_KEY_ID=${CANARY.aws}\nAWS_SECRET_ACCESS_KEY=${CANARY.secret}\n`,
  '/.git/config': () => `[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n[remote "origin"]\n\turl = https://deploy:${CANARY.secret.slice(0, 20)}@git.internal.local/prod/web.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
  '/config.php': () => `<?php\n$db_host = 'localhost';\n$db_user = 'root';\n$db_pass = '${CANARY.db}';\n`,
  '/robots.txt': () => `User-agent: *\nDisallow: /admin/\nDisallow: /backup/\nDisallow: /phpmyadmin/\n`,
};
const LOGIN_PATHS = /^\/(admin|administrator|wp-login\.php|wp-admin|phpmyadmin|pma|login|user\/login|manager\/html|cpanel|webmail)(\/|$|\.)/i;
const TARPIT_PATHS = /(\.php|\.asp|\.jsp|cgi-bin|backup|\.sql|\.zip|\.tar|\.bak|shell|xmlrpc|\.aws|actuator|server-status|vendor\/phpunit)/i;

let tarpits = 0;
function tarpit(res, seconds) {
  if (!seconds || tarpits >= 50) { res.writeHead(404); return res.end('Not Found'); }
  tarpits++;
  res.writeHead(200, { 'Content-Type': 'text/html' });
  const end = Date.now() + seconds * 1000;
  let done = false;
  const stop = () => { if (done) return; done = true; clearInterval(t); tarpits--; };
  const t = setInterval(() => {
    if (Date.now() > end || res.destroyed) { stop(); return res.end('</html>'); }
    res.write(' '); // 每 2 秒吐一個空白,讓掃描器一直等
  }, 2000);
  res.on('close', stop);
}

function clientIp(req) {
  if (CFG.trustProxy && req.headers['x-forwarded-for']) return req.headers['x-forwarded-for'].split(',')[0].trim();
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0, truncated = false, done = false;
    const finish = () => { if (!done) { done = true; resolve({ buf: Buffer.concat(chunks), size, truncated }); } };
    req.on('data', (c) => {
      size += c.length;
      if (size > CFG.maxBodyBytes) { truncated = true; const keep = CFG.maxBodyBytes - (size - c.length); if (keep > 0) chunks.push(c.subarray(0, keep)); return req.destroy(); }
      chunks.push(c);
    });
    req.on('end', finish);
    req.on('close', finish);
    req.on('error', finish);
  });
}

// 監控台登入:同一個 IP 15 分鐘內錯 10 次就先鎖住,防止猜密碼
// 監控台登入:只要輸入密碼。登入後發一張「通行證」cookie,30 天內不用再輸入
// 同一個 IP 15 分鐘內錯 10 次就先鎖住,防止猜密碼
const authFails = new Map(); // ip -> [時間...]
const sessions = new Map(); // 通行證 -> 到期時間(伺服器重開就要重新登入)
const SESSION_DAYS = 30;
const isLocked = (ip) => (authFails.get(ip) || []).filter((t) => Date.now() - t < 15 * 60 * 1000).length >= 10;
function checkPassword(pass, ip) {
  if (isLocked(ip)) return 'locked';
  let ok;
  if (CFG.owner) {
    const got = crypto.scryptSync(String(pass), Buffer.from(CFG.owner.salt, 'hex'), 32);
    ok = crypto.timingSafeEqual(got, Buffer.from(CFG.owner.scrypt, 'hex'));
  } else {
    ok = crypto.timingSafeEqual(crypto.createHash('sha256').update(String(pass)).digest(), crypto.createHash('sha256').update(CFG.dashPassword).digest());
  }
  if (ok) { authFails.delete(ip); return true; }
  const now = Date.now();
  authFails.set(ip, [...(authFails.get(ip) || []).filter((t) => now - t < 15 * 60 * 1000), now]);
  return false;
}
function getCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
const basicCache = new Set();
function checkDashAuth(req, ip) {
  const tok = getCookie(req, 'trap_session');
  if (tok && sessions.get(tok) > Date.now()) return true;
  // 給程式用的:Authorization: Basic(帳號隨便,只看密碼)
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m) return isLocked(ip) ? 'locked' : false;
  const key = crypto.createHash('sha256').update(m[1]).digest('hex');
  if (basicCache.has(key)) return true;
  const [, pass = ''] = Buffer.from(m[1], 'base64').toString().split(/:(.*)/s);
  const r = checkPassword(pass, ip);
  if (r === true) { if (basicCache.size > 100) basicCache.clear(); basicCache.add(key); }
  return r;
}
const LOGIN_HTML = (msg = '') => `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>登入</title><style>body{margin:0;background:#0d1117;color:#c9d1d9;font:16px/1.5 -apple-system,"Noto Sans TC",sans-serif;display:flex;justify-content:center;padding-top:18vh}
form{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:26px;width:min(320px,86vw)}h1{font-size:20px;margin:0 0 14px}
input{width:100%;box-sizing:border-box;background:#0d1117;color:#fff;border:1px solid #30363d;border-radius:8px;padding:12px;font-size:18px;margin-bottom:12px}
button{width:100%;background:#238636;color:#fff;border:0;border-radius:8px;padding:12px;font-size:17px;cursor:pointer}.err{color:#ff7b72;font-size:14px;margin-bottom:10px}</style></head>
<body><form method="post" action="${CFG.dashPath}/login"><h1>🪤 陷阱監控台</h1>${msg ? `<div class="err">${msg}</div>` : ''}
<input type="password" name="password" placeholder="請輸入密碼" autocomplete="current-password" autofocus required><button>進入</button></form></body></html>`;

async function handleHttp(req, res) {
  const ip = clientIp(req);
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  res.setHeader('Server', 'Apache/2.4.29 (Ubuntu)'); // 假裝是舊版 Apache
  res.setHeader('X-Powered-By', 'PHP/7.2.24');

  if (p === '/health') { res.writeHead(200); return res.end('ok'); }

  // 管理後台
  if (p === CFG.dashPath || p.startsWith(CFG.dashPath + '/')) {
    res.setHeader('Cache-Control', 'no-store');
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    if (p === CFG.dashPath + '/login' && req.method === 'POST') {
      const pass = new URLSearchParams((await readBody(req)).buf.toString('utf8')).get('password') || '';
      const r = checkPassword(pass, ip);
      if (r === true) {
        const tok = crypto.randomBytes(32).toString('hex');
        sessions.set(tok, Date.now() + SESSION_DAYS * 86400e3);
        res.writeHead(303, { Location: CFG.dashPath, 'Set-Cookie': `trap_session=${tok}; Path=${CFG.dashPath}; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure}` });
        return res.end();
      }
      res.writeHead(r === 'locked' ? 429 : 401, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(LOGIN_HTML(r === 'locked' ? '密碼錯太多次,請 15 分鐘後再試' : '密碼不對,再試一次'));
    }
    if (p === CFG.dashPath + '/logout') {
      sessions.delete(getCookie(req, 'trap_session'));
      res.writeHead(303, { Location: CFG.dashPath, 'Set-Cookie': `trap_session=; Path=${CFG.dashPath}; Max-Age=0; HttpOnly; SameSite=Strict${secure}` });
      return res.end();
    }
    const auth = checkDashAuth(req, ip);
    if (auth !== true) {
      if (p === CFG.dashPath || p === CFG.dashPath + '/') {
        res.writeHead(auth === 'locked' ? 429 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(LOGIN_HTML(auth === 'locked' ? '密碼錯太多次,請 15 分鐘後再試' : ''));
      }
      res.writeHead(auth === 'locked' ? 429 : 401, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('請先登入');
    }
    if (p === CFG.dashPath + '/api/events') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ stats: stats(), notes: ownerNotes(), events: events.slice(-300).reverse() }));
    }
    if (p === CFG.dashPath + '/evidence.tar.gz') {
      const name = `trap-evidence-${new Date().toISOString().replace(/[:.]/g, '-')}.tar.gz`;
      res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${name}"` });
      return res.end(evidence.bundle(CFG.evidenceDir, { host: os.hostname() }));
    }
    // 📦 打包案件資料夾(給警方 / 調查局)
    if (p === CFG.dashPath + '/case' && req.method === 'POST') {
      if (!/^application\/json/.test(req.headers['content-type'] || '')) { res.writeHead(415); return res.end(); } // 擋跨站偽造請求
      let info = {};
      try { info = JSON.parse((await readBody(req)).buf.toString('utf8') || '{}'); } catch {}
      const caseInfo = {};
      for (const k of ['reporter', 'phone', 'email', 'location', 'discovered', 'description']) caseInfo[k] = String(info[k] ?? '').slice(0, k === 'description' ? 5000 : 200);
      const c = casefile.buildCase(CFG.evidenceDir, caseInfo);
      fs.mkdirSync(CFG.exportsDir, { recursive: true });
      fs.writeFileSync(path.join(CFG.exportsDir, c.name + '.zip'), c.zip);
      fs.writeFileSync(path.join(CFG.exportsDir, c.name + '.sha256.txt'), `${c.sha256}  ${c.name}.zip\n`);
      // 匯出這件事本身也記進雜湊鏈(證據保管紀錄)
      const ev = record({ service: 'trap', type: 'export', packageName: c.name, packageSha256: c.sha256, packageFiles: c.files, eventsIncluded: c.events, chainHeadAtExport: c.head, integrityAtExport: c.ok });
      sendWebhook(`📦 已匯出案件資料夾 ${c.name}.zip\nZIP 指紋 SHA-256:${c.sha256}\n證據 #${ev.seq}`);
      anchor();
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="evidence.zip"; filename*=UTF-8''${encodeURIComponent(c.name + '.zip')}`,
        'X-Package-Name': encodeURIComponent(c.name), 'X-Package-Sha256': c.sha256, 'X-Package-Files': String(c.files), 'X-Package-Events': String(c.events), 'X-Package-Ok': c.ok ? '1' : '0',
      });
      return res.end(c.zip);
    }
    // 🧀 做誘餌檔案
    if (p === CFG.dashPath + '/bait' && req.method === 'POST') {
      if (!/^application\/json/.test(req.headers['content-type'] || '')) { res.writeHead(415); return res.end(); }
      let info = {};
      try { info = JSON.parse((await readBody(req)).buf.toString('utf8') || '{}'); } catch {}
      const proto = CFG.trustProxy && req.headers['x-forwarded-proto'] ? req.headers['x-forwarded-proto'].split(',')[0] : 'http';
      const baseUrl = /^https?:\/\/[\w.:-]+$/.test(info.baseUrl || '') ? info.baseUrl : `${proto}://${req.headers.host}`;
      const b = bait.makeBait({ baseUrl, kind: info.kind, title: info.title, label: info.label });
      record({ service: 'trap', type: 'bait-created', baitId: b.id, baitKind: b.kind, baitFile: b.filename, baitLabel: String(info.label || '').slice(0, 60), baitUrl: b.pixelUrl, baitPassword: b.creds.pass, fileSha256: evidence.sha256(b.buf) });
      res.writeHead(200, { 'Content-Type': b.type, 'Content-Disposition': `attachment; filename="bait"; filename*=UTF-8''${encodeURIComponent(b.filename)}`, 'X-Bait-Name': encodeURIComponent(b.filename), 'X-Bait-Id': b.id });
      return res.end(b.buf);
    }
    // ✋ 標記「這是我自己」:不刪原紀錄,另外記一筆註記(刪掉會破壞防竄改)
    if (p === CFG.dashPath + '/note' && req.method === 'POST') {
      if (!/^application\/json/.test(req.headers['content-type'] || '')) { res.writeHead(415); return res.end(); }
      let info = {};
      try { info = JSON.parse((await readBody(req)).buf.toString('utf8') || '{}'); } catch {}
      const target = events.find((e) => e.seq === Number(info.seq));
      if (!target || target.service === 'trap') { res.writeHead(404); return res.end(); }
      if (!ownerNotes()[target.seq]) record({ service: 'trap', type: 'owner-note', refSeq: target.seq, refHash: target.hash, refType: target.type, refIp: target.ip, note: String(info.note || '報案人自己操作(誤開),不是攻擊').slice(0, 200) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"ok":true}');
    }
    if (p === CFG.dashPath + '/verify') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(evidence.verify(CFG.evidenceDir)));
    }
    if (p.startsWith(CFG.dashPath + '/session/')) {
      const t = evidence.readTranscript(CFG.evidenceDir, p.slice(CFG.dashPath.length + 9));
      res.writeHead(t ? 200 : 404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(t));
    }
    if (p.startsWith(CFG.dashPath + '/raw/')) {
      const h = p.slice(CFG.dashPath.length + 5);
      if (!/^[0-9a-f]{64}$/.test(h)) { res.writeHead(404); return res.end(); }
      return fs.readFile(path.join(CFG.evidenceDir, 'raw', h + '.bin'), (err, d) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
        res.end(d);
      });
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(DASHBOARD);
  }

  // 證據:把整個 HTTP 請求「原文」(請求行 + 所有標頭原樣 + 內容)存起來
  const recvAt = new Date().toISOString();
  const bodyInfo = await readBody(req);
  const body = bodyInfo.buf.toString('utf8');
  const head = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n` + req.rawHeaders.reduce((a, v, i) => a + (i % 2 ? `: ${v}\r\n` : v), '') + '\r\n';
  const raw = store.saveRaw(Buffer.concat([Buffer.from(head, 'latin1'), bodyInfo.buf]));
  const base = {
    service: 'http', ip, method: req.method, path: (p + url.search).slice(0, 2000), ua: req.headers['user-agent'] || '',
    receivedAt: recvAt,
    socketIp: (req.socket.remoteAddress || '').replace(/^::ffff:/, ''), remotePort: req.socket.remotePort, localPort: req.socket.localPort,
    forwardedFor: req.headers['x-forwarded-for'], httpVersion: req.httpVersion, headers: req.headers,
    bodySize: bodyInfo.size, bodyTruncated: bodyInfo.truncated || undefined, rawSha256: raw.sha256,
  };
  const tags = detect(req.url, body, req.headers['user-agent'], req.headers.referer, req.headers.cookie);

  // 🧀 誘餌檔案被打開了(檔案裡那張看不見的小圖片被載入)
  const bm = /^\/s\/([a-z2-9]{8})\//.exec(p);
  if (bm) {
    record({ ...base, service: 'bait', type: 'bait-opened', baitId: bm[1], baitLabel: bait.decodeLabel(url.searchParams.get('n')), tags });
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store, no-cache, must-revalidate', Pragma: 'no-cache' });
    return res.end(bait.PIXEL);
  }

  // 假登入頁
  if (LOGIN_PATHS.test(p)) {
    if (req.method === 'POST') {
      const f = new URLSearchParams(body);
      const user = f.get('username') ?? f.get('log') ?? f.get('user') ?? f.get('pma_username') ?? '';
      const pass = f.get('password') ?? f.get('pwd') ?? f.get('pass') ?? f.get('pma_password') ?? '';
      record({ ...base, type: 'login', user, pass, tags: withBait(tags, pass), ...baitTag(pass) });
      // 故意慢慢回,拖慢暴力破解
      await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(LOGIN_PAGE('Admin Login', 'Error: The username or password you entered is incorrect.'));
    }
    record({ ...base, type: 'login-page', tags });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(LOGIN_PAGE('Admin Login'));
  }

  // 假機密檔
  const fake = FAKE_FILES[p];
  if (fake) {
    record({ ...base, type: p === '/robots.txt' ? 'probe' : 'bait-file', tags });
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end(fake());
  }

  // 有攻擊特徵 or 掃描常見路徑 → 記下來並拖延
  if (tags.length || TARPIT_PATHS.test(p) || p.startsWith('/.')) {
    record({ ...base, type: tags.length ? 'attack' : 'scan', tags, body: body.slice(0, 4000) });
    return tarpit(res, CFG.tarpitSeconds);
  }

  if (p === '/' || p === '/index.html') {
    record({ ...base, type: 'probe', tags });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end('<!DOCTYPE html><html><head><title>Welcome</title></head><body><h1>It works!</h1><p>Internal server. <a href="/admin/">Admin</a></p></body></html>');
  }

  if (p !== '/favicon.ico') record({ ...base, type: 'probe', tags });
  res.writeHead(404, { 'Content-Type': 'text/html' });
  res.end('<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN"><html><head><title>404 Not Found</title></head><body><h1>Not Found</h1><p>The requested URL was not found on this server.</p><hr><address>Apache/2.4.29 (Ubuntu) Server</address></body></html>');
}

// ---------- 逐行讀取 TCP(處理 Telnet 控制碼) ----------
function lineReader(socket, onLine) {
  let buf = '';
  socket.on('data', (d) => {
    // 去掉 Telnet IAC 協商(0xFF 開頭)
    const clean = [];
    for (let i = 0; i < d.length; i++) {
      if (d[i] === 0xff) { i += d[i + 1] === 0xfa ? d.indexOf(0xf0, i) - i : 2; if (i < 0) break; continue; }
      if (d[i] !== 0) clean.push(d[i]);
    }
    buf += Buffer.from(clean).toString('utf8');
    if (buf.length > 4096) buf = buf.slice(-4096);
    let m;
    while ((m = /\r\n|\n|\r/.exec(buf))) {
      const line = buf.slice(0, m.index);
      buf = buf.slice(m.index + m[0].length);
      onLine(line);
    }
  });
}

function guardSocket(socket, limitCounter, max) {
  socket.setTimeout(5 * 60 * 1000, () => socket.destroy());
  socket.on('error', () => {});
  if (limitCounter.n >= max) {
    record({ service: 'tcp', ip: (socket.remoteAddress || '').replace(/^::ffff:/, ''), remotePort: socket.remotePort, localPort: socket.localPort, type: 'rejected-too-many' });
    socket.destroy();
    return false;
  }
  limitCounter.n++;
  socket.on('close', () => limitCounter.n--);
  return true;
}

// 證據:錄下這條連線的每一個位元組(雙向、含時間),連線結束時把錄影檔雜湊寫進雜湊鏈
function openSession(socket, service) {
  const ip = (socket.remoteAddress || '').replace(/^::ffff:/, '');
  const conn = { ip, remotePort: socket.remotePort, localIp: (socket.localAddress || '').replace(/^::ffff:/, ''), localPort: socket.localPort };
  const rec = store.session(newId(service), { service, ...conn });
  socket.on('data', (d) => rec.in(d));
  const write = socket.write.bind(socket);
  const end = socket.end.bind(socket);
  socket.write = (d, ...a) => { if (d != null && typeof d !== 'function') rec.out(d); return write(d, ...a); };
  socket.end = (d) => { if (d != null && typeof d !== 'function') socket.write(d); return end(); }; // 先寫(會被錄到)再關
  socket.on('close', () => { const sum = rec.close(); if (sum) record({ service, ip, type: 'disconnect', ...sum }); });
  record({ service, ...conn, type: 'connect', session: rec.id });
  return { ip, id: rec.id };
}

// ---------- Telnet 陷阱:假登入 + 假終端機 ----------
const telnetCount = { n: 0 };
const EASY = new Set(['root:root', 'admin:admin', 'root:123456', 'admin:password', 'root:toor', 'pi:raspberry', 'root:admin', 'admin:1234', 'ubuntu:ubuntu', 'user:user']);

function fakeShell(cmd, sess) {
  const c = cmd.trim();
  const [bin, ...args] = c.split(/\s+/);
  const u = sess.user;
  switch (bin) {
    case '': return '';
    case 'whoami': return u;
    case 'id': return u === 'root' ? 'uid=0(root) gid=0(root) groups=0(root)' : `uid=1000(${u}) gid=1000(${u}) groups=1000(${u}),27(sudo)`;
    case 'pwd': return sess.cwd;
    case 'hostname': return CFG.hostname;
    case 'uname': return args.includes('-a') ? `Linux ${CFG.hostname} 4.15.0-112-generic #113-Ubuntu SMP x86_64 x86_64 x86_64 GNU/Linux` : 'Linux';
    case 'ls': return sess.cwd === '/' ? 'bin  boot  dev  etc  home  lib  opt  root  srv  tmp  usr  var' : 'backup.sql  config.yml  deploy.sh';
    case 'cd': sess.cwd = args[0] && args[0] !== '~' ? (args[0].startsWith('/') ? args[0] : (sess.cwd.replace(/\/$/, '') + '/' + args[0])) : (u === 'root' ? '/root' : '/home/' + u); return '';
    case 'cat':
      if (/passwd/.test(args[0] || '')) return `root:x:0:0:root:/root:/bin/bash\ndaemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin\nwww-data:x:33:33:www-data:/var/www:/usr/sbin/nologin\nmysql:x:111:116:MySQL Server,,,:/nonexistent:/bin/false\n${u}:x:1000:1000::/home/${u}:/bin/bash`;
      if (/shadow/.test(args[0] || '')) return u === 'root' ? 'root:$6$Zp3l$' + fakeKey(20) + ':18500:0:99999:7:::' : `cat: ${args[0]}: Permission denied`;
      return args[0] ? `cat: ${args[0]}: No such file or directory` : '';
    case 'uptime': return ' 14:22:01 up 213 days,  3:12,  1 user,  load average: 0.08, 0.03, 0.01';
    case 'w': case 'who': return `${u}     pts/0        ${new Date().toISOString().slice(0, 16).replace('T', ' ')} (${sess.ip})`;
    case 'ps': return '  PID TTY          TIME CMD\n    1 ?        00:00:12 systemd\n  842 ?        00:01:03 mysqld\n  901 ?        00:00:40 apache2\n 2231 pts/0    00:00:00 bash\n 2290 pts/0    00:00:00 ps';
    case 'free': return '              total        used        free      shared  buff/cache   available\nMem:        8167848     2312004     1203384       19512     4652460     5538212\nSwap:       2097148           0     2097148';
    case 'nproc': return '4';
    case 'echo': return args.join(' ');
    case 'history': return sess.history.map((h, i) => `  ${i + 1}  ${h}`).join('\n');
    case 'sudo': return u === 'root' ? fakeShell(args.join(' '), sess) : `[sudo] password for ${u}: \nSorry, try again.`;
    // 下載類指令:只記下網址,假裝連不上,絕不真的下載
    case 'wget': case 'curl': case 'tftp': case 'ftpget':
      return { delay: 8000, out: `${bin}: unable to resolve host address '${(args.find((a) => !a.startsWith('-')) || '').replace(/^https?:\/\//, '').split('/')[0]}'` };
    case 'chmod': case 'rm': case 'mkdir': case 'touch': case 'cp': case 'mv': case 'export': case 'kill': case 'history -c': return '';
    case 'exit': case 'logout': case 'quit': return null;
    default: return `-bash: ${bin}: command not found`;
  }
}

function handleTelnet(socket) {
  if (!guardSocket(socket, telnetCount, 50)) return;
  const { ip, id: sid } = openSession(socket, 'telnet');
  const sess = { ip, stage: 'user', tries: 0, user: '', cwd: '/', history: [] };
  socket.write(`Ubuntu 18.04.5 LTS\r\n${CFG.hostname} login: `);
  const prompt = () => socket.write(`${sess.user}@${CFG.hostname}:${sess.cwd === '/root' || sess.cwd === '/home/' + sess.user ? '~' : sess.cwd}${sess.user === 'root' ? '#' : '$'} `);

  lineReader(socket, (line) => {
    if (sess.stage === 'user') {
      sess.user = line.trim().slice(0, 64) || 'root';
      sess.stage = 'pass';
      // 關閉回顯(假裝在打密碼)
      socket.write(Buffer.from([0xff, 0xfb, 0x01]));
      return socket.write('Password: ');
    }
    if (sess.stage === 'pass') {
      socket.write(Buffer.from([0xff, 0xfc, 0x01]));
      sess.tries++;
      record({ service: 'telnet', ip, session: sid, type: 'login', user: sess.user, pass: line, tags: withBait([], line), ...baitTag(line) });
      // 弱密碼 or 試了 3 次 → 放他進假終端機,看他想幹嘛
      if (EASY.has(`${sess.user}:${line}`) || sess.tries >= 3) {
        sess.stage = 'shell';
        sess.cwd = sess.user === 'root' ? '/root' : '/home/' + sess.user;
        record({ service: 'telnet', ip, session: sid, type: 'shell-open', user: sess.user, pass: line });
        socket.write(`\r\nWelcome to Ubuntu 18.04.5 LTS (GNU/Linux 4.15.0-112-generic x86_64)\r\n\r\nLast login: ${new Date(Date.now() - 86400000 * 3).toUTCString()} from 10.0.3.5\r\n`);
        return prompt();
      }
      return setTimeout(() => { sess.stage = 'user'; socket.write(`\r\nLogin incorrect\r\n${CFG.hostname} login: `); }, 2000);
    }
    // 假終端機:把每個指令都記下來
    const cmd = line.slice(0, 1000);
    if (cmd.trim()) {
      sess.history.push(cmd);
      record({ service: 'telnet', ip, session: sid, type: 'command', user: sess.user, cmd, tags: detect(cmd) });
    }
    // 一行可能用 ; 或 && 串很多指令
    const parts = cmd.split(/;|&&|\|\|/);
    let delay = 0;
    const outs = [];
    for (const part of parts) {
      const r = fakeShell(part, sess);
      if (r === null) { socket.end('logout\r\n'); return; }
      if (typeof r === 'object') { delay += r.delay; outs.push(r.out); } else if (r) outs.push(r);
    }
    setTimeout(() => {
      if (socket.destroyed) return;
      if (outs.length) socket.write(outs.join('\n').replace(/\n/g, '\r\n') + '\r\n');
      prompt();
    }, Math.min(delay, 15000));
  });
}

// ---------- FTP 陷阱 ----------
const ftpCount = { n: 0 };
function handleFtp(socket) {
  if (!guardSocket(socket, ftpCount, 50)) return;
  const { ip, id: sid } = openSession(socket, 'ftp');
  let user = '';
  socket.write('220 (vsFTPd 2.3.4)\r\n');
  lineReader(socket, (line) => {
    const [cmd, ...rest] = line.split(' ');
    const arg = rest.join(' ');
    switch (cmd.toUpperCase()) {
      case 'USER': user = arg.slice(0, 64); return socket.write('331 Please specify the password.\r\n');
      case 'PASS':
        record({ service: 'ftp', ip, session: sid, type: 'login', user, pass: arg, tags: withBait([], arg), ...baitTag(arg) });
        return setTimeout(() => socket.write('530 Login incorrect.\r\n'), 2000);
      case 'QUIT': return socket.end('221 Goodbye.\r\n');
      case 'SYST': return socket.write('215 UNIX Type: L8\r\n');
      case 'FEAT': return socket.write('211-Features:\r\n PASV\r\n UTF8\r\n211 End\r\n');
      default:
        if (line.trim()) record({ service: 'ftp', ip, session: sid, type: 'command', cmd: line.slice(0, 500) });
        return socket.write('530 Please login with USER and PASS.\r\n');
    }
  });
}

// ---------- 統計 ----------
// 你自己標記「這是我自己」的事件(原紀錄不刪,另外加一筆註記)
function ownerNotes() {
  const m = {};
  for (const e of events) if (e.type === 'owner-note') m[e.refSeq] = e.note;
  return m;
}
function top(field, filter = () => true, n = 10) {
  const c = new Map();
  const notes = ownerNotes();
  for (const e of events) if (!notes[e.seq] && filter(e) && e[field] != null && e[field] !== '') c.set(e[field], (c.get(e[field]) || 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1]).slice(0, n);
}
function stats() {
  const notes = ownerNotes();
  const logins = (e) => e.type === 'login';
  const evs = events.filter((e) => !notes[e.seq]); // 不算你自己
  return {
    baitOpened: evs.filter((e) => e.type === 'bait-opened').length,
    total: evs.length,
    ips: new Set(evs.filter((e) => e.ip).map((e) => e.ip)).size,
    logins: evs.filter(logins).length,
    commands: evs.filter((e) => e.type === 'command').length,
    attacks: evs.filter((e) => e.tags?.length).length,
    topIps: top('ip'),
    topUsers: top('user', logins),
    topPasses: top('pass', logins),
    topPaths: top('path', (e) => e.service === 'http'),
    topCmds: top('cmd', (e) => e.type === 'command'),
    topTags: (() => { const c = new Map(); for (const e of evs) for (const t of e.tags || []) c.set(t, (c.get(t) || 0) + 1); return [...c].sort((a, b) => b[1] - a[1]); })(),
  };
}

const DASHBOARD = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>陷阱監控台</title><style>
body{margin:0;background:#0d1117;color:#c9d1d9;font:14px/1.5 -apple-system,"Noto Sans TC",sans-serif}header{padding:14px 18px;border-bottom:1px solid #30363d;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
h1{font-size:18px;margin:0}a{color:#58a6ff;cursor:pointer}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;padding:14px 18px}
.card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:10px 14px}.card b{display:block;font-size:24px;color:#fff}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;padding:0 18px 14px}.box{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:10px 14px;overflow:hidden}
.box h3{margin:0 0 6px;font-size:14px;color:#8b949e}.row{display:flex;justify-content:space-between;gap:8px;font-family:ui-monospace,monospace;font-size:12.5px;white-space:nowrap}.row span:first-child{overflow:hidden;text-overflow:ellipsis}
table{width:100%;border-collapse:collapse;font-size:12.5px}td,th{padding:5px 8px;border-bottom:1px solid #21262d;text-align:left;vertical-align:top}th{color:#8b949e;position:sticky;top:0;background:#0d1117}
td.d{font-family:ui-monospace,monospace;word-break:break-all}.tag{background:#da3633;color:#fff;border-radius:4px;padding:0 5px;margin-right:3px;font-size:11px}
.t-login,.t-shell-open{color:#f0883e}.t-command{color:#ff7b72}.t-attack{color:#ff7b72}.t-bait-file{color:#d2a8ff}.t-start,.t-stop{color:#3fb950}.t-bait-opened{color:#fff;background:#9e6a03;border-radius:4px;padding:0 4px}.wrap{padding:0 18px 30px;overflow-x:auto}
.ev{background:#161b22;border:1px solid #30363d;border-radius:8px;margin:0 18px 14px;padding:10px 14px;font-size:13px}.ev code{font-size:11.5px;word-break:break-all;color:#8b949e}
.ok{color:#3fb950}button.btn{border:0;cursor:pointer;font:inherit}#baitm,#pkg{display:none;position:fixed;inset:0;background:rgba(0,0,0,.7);overflow:auto;padding:4vh 4vw}
#baitm form,#pkg form{background:#161b22;border:1px solid #30363d;border-radius:10px;max-width:560px;margin:auto;padding:18px 22px}#baitm label,#pkg label{display:block;margin:10px 0 3px;color:#8b949e;font-size:13px}
#baitm select,#baitm input,#pkg input,#pkg textarea{width:100%;box-sizing:border-box;background:#0d1117;color:#c9d1d9;border:1px solid #30363d;border-radius:6px;padding:7px 9px;font:inherit}#pkg textarea{height:110px}
#bres,#pres{display:none;background:#0d1117;border:1px solid #238636;border-radius:8px;padding:10px 12px;margin-top:12px;font-size:13px}#pres code{word-break:break-all;color:#3fb950;font-size:13px}.bad{color:#ff7b72}.btn{background:#238636;color:#fff;border-radius:6px;padding:5px 12px;text-decoration:none}
#modal{display:none;position:fixed;inset:0;background:rgba(0,0,0,.7);padding:4vh 4vw}#modal>div{background:#0d1117;border:1px solid #30363d;border-radius:8px;height:100%;display:flex;flex-direction:column}
#modal header{border-bottom:1px solid #30363d}#mbody{flex:1;overflow:auto;margin:0;padding:12px 16px;font:12.5px/1.45 ui-monospace,monospace;white-space:pre-wrap;word-break:break-all}.in{color:#ff7b72}.out{color:#8b949e}.ts{color:#484f58}
</style></head><body><header><h1>🪤 駭客陷阱監控台</h1><span id="upd" style="color:#8b949e;font-size:12px"></span><button id="baitbtn" class="btn" style="margin-left:auto;font-size:15px;background:#9e6a03">🧀 做誘餌檔案</button><button id="pkgbtn" class="btn" style="font-size:15px">📦 打包證據(給警方 / 調查局)</button><a id="bundle" style="font-size:12px">技術用 tar.gz</a><a id="logout" style="font-size:12px">登出</a></header>
<div class="ev">🔐 證據完整性:<span id="vstat">檢查中…</span> <a id="vbtn">重新驗證</a><br><code id="vhead"></code></div>
<div class="cards" id="cards"></div><div class="grid" id="grid"></div>
<div class="wrap"><table><thead><tr><th>#</th><th>時間</th><th>服務</th><th>IP</th><th>類型</th><th>內容</th><th>證據</th></tr></thead><tbody id="tb"></tbody></table></div>
<div id="baitm" class="dlg"><form id="baitform">
<h2 style="margin:0 0 4px">🧀 做誘餌檔案</h2><div style="color:#8b949e;font-size:13px">做一個看起來很重要的假檔案,放在你的電腦、隨身碟或雲端硬碟。<b>駭客偷走後一打開</b>,這裡就會記下他的 IP 和時間。<br>檔案裡還有一組假帳密,駭客拿去登入時也會被抓到。檔案裡沒有病毒。</div>
<label>檔案種類</label><select name="kind"><option value="docx">Word 文件(.docx)</option><option value="html">網頁檔(.html)最準</option><option value="txt">文字檔(.txt)只靠假帳密</option></select>
<label>檔名 / 標題(駭客會看到)</label><input name="title" value="公司帳號密碼">
<label>你自己的備註:放在哪裡(駭客看不到)</label><input name="label" placeholder="例如:公司電腦桌面、Google 雲端硬碟">
<div style="display:flex;gap:10px;margin-top:14px"><button class="btn" id="baitgo" style="font-size:15px;background:#9e6a03">🧀 產生並下載</button><a id="baitclose" style="margin-left:auto;align-self:center">關閉</a></div>
<div id="bres" class="res"></div></form></div>
<div id="pkg"><form id="pkgform">
<h2 style="margin:0 0 4px">📦 打包證據</h2><div style="color:#8b949e;font-size:13px">會產生一個 ZIP,解開就是整理好的案件資料夾:案件報告(可列印)、事件清單(Excel)、攻擊者 IP、連線錄影、原始證據、驗證工具。可以直接交給警方或調查局。<br>下面的資料只會寫進這份報告,都可以不填。</div>
<label>報案人姓名</label><input name="reporter"><label>聯絡電話</label><input name="phone"><label>Email</label><input name="email">
<label>設備所在地 / 陷阱網址</label><input name="location" placeholder="例如:台北市… / http://1.2.3.4"><label>發現時間</label><input name="discovered" placeholder="例如:2026/12/15 晚上 10 點">
<label>事件說明</label><textarea name="description" placeholder="例如:架設誘捕系統後,發現有人持續嘗試登入並下載惡意程式…"></textarea>
<div style="display:flex;gap:10px;margin-top:14px"><button class="btn" id="pkggo" style="font-size:15px">📦 開始打包並下載</button><a id="pkgclose" style="margin-left:auto;align-self:center">關閉</a></div>
<div id="pres"></div></form></div>
<div id="modal"><div><header><b id="mtitle"></b><a id="mclose" style="margin-left:auto">✕ 關閉</a></header><pre id="mbody"></pre></div></div>
<script>
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const base=location.pathname.replace(/\\/$/,'');
bundle.href=base+'/evidence.tar.gz';logout.href=base+'/logout';
const list=(t,a)=>'<div class="box"><h3>'+t+'</h3>'+(a.length?a.map(([k,v])=>'<div class="row"><span title="'+esc(k)+'">'+esc(k)+'</span><span>'+v+'</span></div>').join(''):'<div style="color:#6e7681">還沒有</div>')+'</div>';
async function verify(){
  vstat.textContent='檢查中…';
  const v=await (await fetch(base+'/verify')).json();
  vstat.innerHTML=v.ok?'<b class="ok">✅ 完整,沒有被竄改</b>('+v.count+' 筆事件、'+v.files+' 個原始檔/錄影檔)':'<b class="bad">❌ 發現問題</b><br>'+v.problems.map(esc).join('<br>');
  vhead.textContent='雜湊鏈最後一筆:'+v.head;
}
vbtn.onclick=verify;
function show(title,html){mtitle.textContent=title;mbody.innerHTML=html;modal.style.display='block';}
mclose.onclick=()=>modal.style.display='none';
async function session(id){
  const t=await (await fetch(base+'/session/'+id)).json();
  show('連線錄影 '+id,(t||[]).map(r=>r.meta?'<span class="ts">開始 '+esc(r.t)+'  '+esc(JSON.stringify(r.meta))+'</span>\\n':'<span class="ts">['+esc(r.t.slice(11,23))+'] '+(r.dir==='in'?'駭客 →':'陷阱 ←')+'</span> <span class="'+r.dir+'">'+esc(r.text.replace(/[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f-\\xff]/g,c=>'\\\\x'+c.charCodeAt(0).toString(16).padStart(2,'0')))+'</span>\\n').join(''));
}
baitbtn.onclick=()=>{baitm.style.display='block';bres.style.display='none';};
baitclose.onclick=()=>baitm.style.display='none';
baitform.onsubmit=async(ev)=>{
  ev.preventDefault();baitgo.disabled=true;
  try{
    const r=await fetch(base+'/bait',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(baitform)))});
    if(!r.ok)throw new Error('HTTP '+r.status);
    const name=decodeURIComponent(r.headers.get('X-Bait-Name'));const blob=await r.blob();
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();setTimeout(()=>a.remove(),60000);
    bres.style.display='block';bres.innerHTML='✅ 已下載 <b>'+esc(name)+'</b>(編號 '+esc(r.headers.get('X-Bait-Id'))+')<br>把它放到你想保護的地方。有人打開時,下面的清單會出現「🧀 誘餌檔案被打開」。<br><span style="color:#8b949e">自己不要打開它,不然會記到你自己。</span>';
    load();
  }catch(e){bres.style.display='block';bres.innerHTML='<span class="bad">失敗:'+esc(e.message)+'</span>';}
  baitgo.disabled=false;
};
pkgbtn.onclick=()=>{pkg.style.display='block';pres.style.display='none';};
pkgclose.onclick=()=>pkg.style.display='none';
pkgform.onsubmit=async(ev)=>{
  ev.preventDefault();pkggo.disabled=true;pkggo.textContent='打包中…';
  try{
    const r=await fetch(base+'/case',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(pkgform)))});
    if(!r.ok)throw new Error('HTTP '+r.status);
    const name=decodeURIComponent(r.headers.get('X-Package-Name')),h=r.headers.get('X-Package-Sha256');
    const blob=await r.blob();const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name+'.zip';document.body.appendChild(a);a.click();setTimeout(()=>{a.remove();URL.revokeObjectURL(a.href);},60000);
    pres.style.display='block';
    pres.innerHTML='✅ 已下載 <b>'+esc(name)+'.zip</b>('+esc(r.headers.get('X-Package-Files'))+' 個檔案、'+esc(r.headers.get('X-Package-Events'))+' 筆事件,'+(r.headers.get('X-Package-Ok')==='1'?'證據完整':'<span class="bad">證據驗證有問題,請看報告</span>')+')<br><br>這個 ZIP 的指紋(SHA-256),請<b>抄下來或截圖</b>,交證據時一起附上:<br><code>'+esc(h)+'</code><br><br>伺服器的 exports 資料夾也留了一份,這次打包也已記進證據紀錄。';
    load();
  }catch(e){pres.style.display='block';pres.innerHTML='<span class="bad">打包失敗:'+esc(e.message)+'</span>';}
  pkggo.disabled=false;pkggo.textContent='📦 開始打包並下載';
};
async function raw(h){show('請求原文 SHA-256 '+h,esc(await (await fetch(base+'/raw/'+h)).text()));}
document.addEventListener('click',async e=>{const m=e.target.closest('[data-me]');if(m){
  if(!confirm('確定第 '+m.dataset.me+' 筆是你自己操作的嗎?\\n\\n原本的紀錄不會刪掉(刪掉會破壞防竄改),會另外加一筆註記「這是我自己」,統計和報告都不會把它算成攻擊。'))return;
  await fetch(base+'/note',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({seq:+m.dataset.me})});load();return;}
  const a=e.target.closest('[data-s],[data-r]');if(!a)return;a.dataset.s?session(a.dataset.s):raw(a.dataset.r);});
async function load(){
  const r=await fetch(base+'/api/events');if(!r.ok)return;const {stats:s,events:ev,notes}=await r.json();
  cards.innerHTML=[['總事件',s.total],['不同 IP',s.ips],['登入嘗試',s.logins],['終端機指令',s.commands],['誘餌被打開',s.baitOpened],['攻擊特徵',s.attacks]].map(([k,v])=>'<div class="card">'+k+'<b>'+v+'</b></div>').join('');
  grid.innerHTML=list('最常來的 IP',s.topIps)+list('最常試的帳號',s.topUsers)+list('最常試的密碼',s.topPasses)+list('最常掃的網址',s.topPaths)+list('駭客打的指令',s.topCmds)+list('攻擊手法',s.topTags);
  tb.innerHTML=ev.map(e=>{
    const d=e.type==='owner-note'?'✋ 註記:第 '+e.refSeq+' 筆是你自己('+esc(e.note)+')':e.type==='bait-opened'?'🧀 誘餌檔案被打開!編號 '+esc(e.baitId)+(e.baitLabel?'('+esc(e.baitLabel)+')':''):e.type==='bait-created'?'建立誘餌檔案 '+esc(e.baitFile)+'(編號 '+esc(e.baitId)+(e.baitLabel?','+esc(e.baitLabel):'')+')':e.cmd!=null?'$ '+esc(e.cmd):e.user!=null?'帳號 <b>'+esc(e.user)+'</b> 密碼 <b>'+esc(e.pass)+'</b>':e.type==='disconnect'?'連線 '+Math.round(e.durationMs/1000)+' 秒,收 '+e.bytesIn+' / 送 '+e.bytesOut+' bytes':esc((e.method||'')+' '+(e.path||''));
    const me=notes[e.seq];
    const links=(me?'<div style="color:#3fb950">✔ 你自己</div>':(e.ip&&e.service!=='trap'?'<a data-me="'+e.seq+'" style="color:#d29922">✋ 這是我自己</a><br>':''))+(e.session?'<a data-s="'+esc(e.session)+'">▶ 錄影</a> ':'')+(e.rawSha256?'<a data-r="'+esc(e.rawSha256)+'">原文</a>':'');
    return '<tr'+(me?' style="opacity:.45"':'')+'><td>'+e.seq+'</td><td>'+new Date(e.time).toLocaleString()+'</td><td>'+esc(e.service)+'</td><td class="d">'+esc(e.ip||'')+(e.remotePort?':'+e.remotePort:'')+'</td><td class="t-'+esc(e.type)+'">'+esc(e.type)+'</td><td class="d">'+(e.tags||[]).map(t=>'<span class="tag">'+esc(t)+'</span>').join('')+d+(e.ua?'<div style="color:#6e7681">'+esc(e.ua)+'</div>':'')+'</td><td style="white-space:nowrap">'+links+'<div style="color:#484f58;font-family:monospace" title="'+esc(e.hash)+'">'+esc((e.hash||'').slice(0,10))+'…</div></td></tr>';
  }).join('');
  upd.textContent='更新於 '+new Date().toLocaleTimeString();
}
load();verify();setInterval(load,5000);
</script></body></html>`;

// ---------- 啟動 ----------
function start(overrides = {}) {
  Object.assign(CFG, overrides);
  // owner.json:固定的監控台網址和密碼(測試時傳入 dashPassword 就不用它)
  if (!overrides.dashPassword && !env.IGNORE_OWNER_FILE) {
    try {
      CFG.owner = JSON.parse(fs.readFileSync(path.join(__dirname, 'owner.json'), 'utf8'));
      if (CFG.owner.path) CFG.dashPath = '/' + CFG.owner.path.replace(/^\/+/, '');
    } catch { CFG.owner = null; }
  }
  // 開證據保存區,先檢查之前的證據有沒有被動過
  const check = fs.existsSync(path.join(CFG.evidenceDir, 'log.jsonl')) ? evidence.verify(CFG.evidenceDir) : null;
  store = evidence.createStore(CFG.evidenceDir);
  events.length = 0;
  events.push(...store.loaded.slice(-MAX_MEM));
  if (check && !check.ok) console.log('⚠️ 舊的證據驗證失敗,可能被竄改:\n   ' + check.problems.join('\n   '));
  // 開機紀錄:主機資訊 + 這次的誘餌值(之後在外面看到這些值,就能證明是從這台偷的)
  record({
    service: 'trap', type: 'start', host: os.hostname(), pid: process.pid, node: process.version, platform: `${os.type()} ${os.release()}`,
    addresses: Object.values(os.networkInterfaces()).flat().filter((a) => !a.internal).map((a) => a.address),
    ports: { http: CFG.httpPort, telnet: CFG.telnetPort, ftp: CFG.ftpPort }, canary: CANARY,
    previousIntegrity: check ? (check.ok ? 'ok' : check.problems) : 'new',
  });
  const anchorTimer = setInterval(anchor, 60 * 60 * 1000);
  anchorTimer.unref();
  anchor();
  const servers = [];
  const httpServer = http.createServer((req, res) => handleHttp(req, res).catch(() => { try { res.writeHead(500); res.end(); } catch {} }));
  httpServer.headersTimeout = 20000;
  servers.push(httpServer.listen(CFG.httpPort));
  if (CFG.telnetPort) servers.push(net.createServer(handleTelnet).listen(CFG.telnetPort).on('error', (e) => console.log('Telnet 陷阱沒開成:', e.message)));
  if (CFG.ftpPort) servers.push(net.createServer(handleFtp).listen(CFG.ftpPort).on('error', (e) => console.log('FTP 陷阱沒開成:', e.message)));
  if (!CFG.quiet) {
    console.log(`🪤 駭客陷阱啟動`);
    console.log(`   HTTP   :${CFG.httpPort}` + (CFG.telnetPort ? `   Telnet :${CFG.telnetPort}` : '') + (CFG.ftpPort ? `   FTP :${CFG.ftpPort}` : ''));
    console.log(`   監控台 http://localhost:${CFG.httpPort}${CFG.dashPath}   只要輸入密碼 ${CFG.owner ? '(owner.json 設定的密碼)' : env.DASH_PASSWORD ? '(你設定的 DASH_PASSWORD)' : CFG.dashPassword}`);
  }
  return { servers, close: () => { clearInterval(anchorTimer); servers.forEach((s) => s.close()); }, events, CFG, CANARY, store };
}

if (require.main === module) {
  start();
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { record({ service: 'trap', type: 'stop', signal: sig }); anchor(); setTimeout(() => process.exit(0), 300); });
}
module.exports = { start, detect };
