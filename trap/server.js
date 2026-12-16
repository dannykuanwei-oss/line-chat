// 駭客陷阱(Honeypot):假裝成有漏洞的伺服器,把來亂的人做了什麼全部記下來
// 只用 Node 內建模組,不用裝任何套件。
//
// 陷阱:
//   HTTP   假後台登入頁、假 .env / .git / 備份檔、SQL 注入 / XSS / 路徑穿越偵測、慢速拖延(tarpit)
//   Telnet 假登入 + 假 Linux 終端機,記下帳密和每一個指令(不會真的執行任何東西)
//   FTP    假登入,記下帳密
// 管理後台:/<DASH_PATH>  (帳號 admin,密碼 DASH_PASSWORD)
//
// 重要:這個程式「只記錄、不反擊」。不會下載駭客給的網址、不會執行他的指令、不會攻擊對方。

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 設定 ----------
const env = process.env;
const CFG = {
  httpPort: +(env.PORT || env.HTTP_PORT || 8080),
  telnetPort: +(env.TELNET_PORT ?? 2323), // 0 = 關閉
  ftpPort: +(env.FTP_PORT ?? 2121), // 0 = 關閉
  logFile: env.LOG_FILE || path.join(__dirname, 'trap-log.jsonl'),
  dashPath: '/' + (env.DASH_PATH || '_trap-' + crypto.randomBytes(4).toString('hex')).replace(/^\/+/, ''),
  dashPassword: env.DASH_PASSWORD || crypto.randomBytes(9).toString('base64url'),
  tarpitSeconds: +(env.TARPIT_SECONDS ?? 60), // 0 = 不拖延
  trustProxy: env.TRUST_PROXY === '1' || !!env.RENDER,
  webhook: env.ALERT_WEBHOOK || '', // Discord / Slack / 自己的網址,有人中陷阱就通知
  hostname: env.FAKE_HOSTNAME || 'prod-db-01',
};

// ---------- 紀錄 ----------
const MAX_MEM = 5000;
const events = [];
try {
  const lines = fs.readFileSync(CFG.logFile, 'utf8').trim().split('\n').slice(-MAX_MEM);
  for (const l of lines) { try { events.push(JSON.parse(l)); } catch {} }
} catch {}

const lastAlert = new Map(); // ip -> time,同一個 IP 10 分鐘只通知一次
function record(ev) {
  ev = { time: new Date().toISOString(), ...ev };
  for (const k of Object.keys(ev)) if (typeof ev[k] === 'string') ev[k] = ev[k].slice(0, 2000);
  events.push(ev);
  if (events.length > MAX_MEM) events.shift();
  fs.appendFile(CFG.logFile, JSON.stringify(ev) + '\n', () => {});
  if (!CFG.quiet) console.log(`[${ev.service}] ${ev.ip} ${ev.type}` + (ev.user != null ? ` user=${ev.user} pass=${ev.pass}` : '') + (ev.path ? ` ${ev.method || ''} ${ev.path}` : '') + (ev.cmd ? ` $ ${ev.cmd}` : '') + (ev.tags?.length ? ` [${ev.tags.join(',')}]` : ''));
  alert(ev);
  return ev;
}

function alert(ev) {
  if (!CFG.webhook || ev.type === 'probe') return;
  const now = Date.now();
  if (now - (lastAlert.get(ev.ip) || 0) < 10 * 60 * 1000) return;
  lastAlert.set(ev.ip, now);
  const text = `🪤 陷阱觸發:${ev.service} ${ev.type} 來自 ${ev.ip}` + (ev.user != null ? `(帳號 ${ev.user})` : '') + (ev.path ? ` ${ev.path}` : '');
  fetch(CFG.webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, content: text }) }).catch(() => {});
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
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 10240) { b = b.slice(0, 10240); req.destroy(); } });
    req.on('end', () => resolve(b));
    req.on('close', () => resolve(b));
  });
}

function checkDashAuth(req) {
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m) return false;
  const [, pass = ''] = Buffer.from(m[1], 'base64').toString().split(/:(.*)/s);
  const a = crypto.createHash('sha256').update(pass).digest();
  const b = crypto.createHash('sha256').update(CFG.dashPassword).digest();
  return crypto.timingSafeEqual(a, b);
}

async function handleHttp(req, res) {
  const ip = clientIp(req);
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  res.setHeader('Server', 'Apache/2.4.29 (Ubuntu)'); // 假裝是舊版 Apache
  res.setHeader('X-Powered-By', 'PHP/7.2.24');

  if (p === '/health') { res.writeHead(200); return res.end('ok'); }

  // 管理後台
  if (p === CFG.dashPath || p.startsWith(CFG.dashPath + '/')) {
    if (!checkDashAuth(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="trap"' });
      return res.end('Unauthorized');
    }
    res.setHeader('Cache-Control', 'no-store');
    if (p === CFG.dashPath + '/api/events') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ stats: stats(), events: events.slice(-300).reverse() }));
    }
    if (p === CFG.dashPath + '/download') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Content-Disposition': 'attachment; filename="trap-log.jsonl"' });
      return res.end(events.map((e) => JSON.stringify(e)).join('\n'));
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(DASHBOARD);
  }

  const body = req.method === 'POST' ? await readBody(req) : '';
  const base = { service: 'http', ip, method: req.method, path: (p + url.search).slice(0, 500), ua: req.headers['user-agent'] || '' };
  const tags = detect(req.url, body, req.headers['user-agent'], req.headers.referer, req.headers.cookie);

  // 假登入頁
  if (LOGIN_PATHS.test(p)) {
    if (req.method === 'POST') {
      const f = new URLSearchParams(body);
      const user = f.get('username') ?? f.get('log') ?? f.get('user') ?? f.get('pma_username') ?? '';
      const pass = f.get('password') ?? f.get('pwd') ?? f.get('pass') ?? f.get('pma_password') ?? '';
      record({ ...base, type: 'login', user, pass, tags });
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
    record({ ...base, type: tags.length ? 'attack' : 'scan', tags, body: body.slice(0, 1000) });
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
  if (limitCounter.n >= max) { socket.destroy(); return false; }
  limitCounter.n++;
  socket.on('close', () => limitCounter.n--);
  return true;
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
  const ip = (socket.remoteAddress || '').replace(/^::ffff:/, '');
  const sess = { ip, stage: 'user', tries: 0, user: '', cwd: '/', history: [] };
  record({ service: 'telnet', ip, type: 'connect' });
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
      record({ service: 'telnet', ip, type: 'login', user: sess.user, pass: line });
      // 弱密碼 or 試了 3 次 → 放他進假終端機,看他想幹嘛
      if (EASY.has(`${sess.user}:${line}`) || sess.tries >= 3) {
        sess.stage = 'shell';
        sess.cwd = sess.user === 'root' ? '/root' : '/home/' + sess.user;
        record({ service: 'telnet', ip, type: 'shell-open', user: sess.user, pass: line });
        socket.write(`\r\nWelcome to Ubuntu 18.04.5 LTS (GNU/Linux 4.15.0-112-generic x86_64)\r\n\r\nLast login: ${new Date(Date.now() - 86400000 * 3).toUTCString()} from 10.0.3.5\r\n`);
        return prompt();
      }
      return setTimeout(() => { sess.stage = 'user'; socket.write(`\r\nLogin incorrect\r\n${CFG.hostname} login: `); }, 2000);
    }
    // 假終端機:把每個指令都記下來
    const cmd = line.slice(0, 1000);
    if (cmd.trim()) {
      sess.history.push(cmd);
      record({ service: 'telnet', ip, type: 'command', user: sess.user, cmd, tags: detect(cmd) });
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
  const ip = (socket.remoteAddress || '').replace(/^::ffff:/, '');
  let user = '';
  record({ service: 'ftp', ip, type: 'connect' });
  socket.write('220 (vsFTPd 2.3.4)\r\n');
  lineReader(socket, (line) => {
    const [cmd, ...rest] = line.split(' ');
    const arg = rest.join(' ');
    switch (cmd.toUpperCase()) {
      case 'USER': user = arg.slice(0, 64); return socket.write('331 Please specify the password.\r\n');
      case 'PASS':
        record({ service: 'ftp', ip, type: 'login', user, pass: arg });
        return setTimeout(() => socket.write('530 Login incorrect.\r\n'), 2000);
      case 'QUIT': return socket.end('221 Goodbye.\r\n');
      case 'SYST': return socket.write('215 UNIX Type: L8\r\n');
      case 'FEAT': return socket.write('211-Features:\r\n PASV\r\n UTF8\r\n211 End\r\n');
      default:
        if (line.trim()) record({ service: 'ftp', ip, type: 'command', cmd: line.slice(0, 500) });
        return socket.write('530 Please login with USER and PASS.\r\n');
    }
  });
}

// ---------- 統計 ----------
function top(field, filter = () => true, n = 10) {
  const c = new Map();
  for (const e of events) if (filter(e) && e[field] != null && e[field] !== '') c.set(e[field], (c.get(e[field]) || 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1]).slice(0, n);
}
function stats() {
  const logins = (e) => e.type === 'login';
  return {
    total: events.length,
    ips: new Set(events.map((e) => e.ip)).size,
    logins: events.filter(logins).length,
    commands: events.filter((e) => e.type === 'command').length,
    attacks: events.filter((e) => e.tags?.length).length,
    topIps: top('ip'),
    topUsers: top('user', logins),
    topPasses: top('pass', logins),
    topPaths: top('path', (e) => e.service === 'http'),
    topCmds: top('cmd', (e) => e.type === 'command'),
    topTags: (() => { const c = new Map(); for (const e of events) for (const t of e.tags || []) c.set(t, (c.get(t) || 0) + 1); return [...c].sort((a, b) => b[1] - a[1]); })(),
  };
}

const DASHBOARD = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>陷阱監控台</title><style>
body{margin:0;background:#0d1117;color:#c9d1d9;font:14px/1.5 -apple-system,"Noto Sans TC",sans-serif}header{padding:14px 18px;border-bottom:1px solid #30363d;display:flex;gap:12px;align-items:center}
h1{font-size:18px;margin:0}a{color:#58a6ff}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;padding:14px 18px}
.card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:10px 14px}.card b{display:block;font-size:24px;color:#fff}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;padding:0 18px 14px}.box{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:10px 14px;overflow:hidden}
.box h3{margin:0 0 6px;font-size:14px;color:#8b949e}.row{display:flex;justify-content:space-between;gap:8px;font-family:ui-monospace,monospace;font-size:12.5px;white-space:nowrap}.row span:first-child{overflow:hidden;text-overflow:ellipsis}
table{width:100%;border-collapse:collapse;font-size:12.5px}td,th{padding:5px 8px;border-bottom:1px solid #21262d;text-align:left;vertical-align:top}th{color:#8b949e;position:sticky;top:0;background:#0d1117}
td.d{font-family:ui-monospace,monospace;word-break:break-all}.tag{background:#da3633;color:#fff;border-radius:4px;padding:0 5px;margin-right:3px;font-size:11px}
.t-login,.t-shell-open{color:#f0883e}.t-command{color:#ff7b72}.t-attack{color:#ff7b72}.t-bait-file{color:#d2a8ff}.wrap{padding:0 18px 30px;overflow-x:auto}
</style></head><body><header><h1>🪤 駭客陷阱監控台</h1><span id="upd" style="color:#8b949e;font-size:12px"></span><a href="download" style="margin-left:auto">下載完整紀錄</a></header>
<div class="cards" id="cards"></div><div class="grid" id="grid"></div>
<div class="wrap"><table><thead><tr><th>時間</th><th>服務</th><th>IP</th><th>類型</th><th>內容</th></tr></thead><tbody id="tb"></tbody></table></div>
<script>
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const base=location.pathname.replace(/\\/$/,'');
const list=(t,a)=>'<div class="box"><h3>'+t+'</h3>'+(a.length?a.map(([k,v])=>'<div class="row"><span title="'+esc(k)+'">'+esc(k)+'</span><span>'+v+'</span></div>').join(''):'<div style="color:#6e7681">還沒有</div>')+'</div>';
async function load(){
  const r=await fetch(base+'/api/events');if(!r.ok)return;const {stats:s,events:ev}=await r.json();
  cards.innerHTML=[['總事件',s.total],['不同 IP',s.ips],['登入嘗試',s.logins],['終端機指令',s.commands],['攻擊特徵',s.attacks]].map(([k,v])=>'<div class="card">'+k+'<b>'+v+'</b></div>').join('');
  grid.innerHTML=list('最常來的 IP',s.topIps)+list('最常試的帳號',s.topUsers)+list('最常試的密碼',s.topPasses)+list('最常掃的網址',s.topPaths)+list('駭客打的指令',s.topCmds)+list('攻擊手法',s.topTags);
  tb.innerHTML=ev.map(e=>{
    const d=e.cmd!=null?'$ '+esc(e.cmd):e.user!=null?'帳號 <b>'+esc(e.user)+'</b> 密碼 <b>'+esc(e.pass)+'</b>':esc((e.method||'')+' '+(e.path||''));
    return '<tr><td>'+new Date(e.time).toLocaleString()+'</td><td>'+esc(e.service)+'</td><td class="d">'+esc(e.ip)+'</td><td class="t-'+esc(e.type)+'">'+esc(e.type)+'</td><td class="d">'+(e.tags||[]).map(t=>'<span class="tag">'+esc(t)+'</span>').join('')+d+(e.ua?'<div style="color:#6e7681">'+esc(e.ua)+'</div>':'')+'</td></tr>';
  }).join('');
  upd.textContent='更新於 '+new Date().toLocaleTimeString();
}
load();setInterval(load,5000);
</script></body></html>`;

// ---------- 啟動 ----------
function start(overrides = {}) {
  Object.assign(CFG, overrides);
  const servers = [];
  const httpServer = http.createServer((req, res) => handleHttp(req, res).catch(() => { try { res.writeHead(500); res.end(); } catch {} }));
  httpServer.headersTimeout = 20000;
  servers.push(httpServer.listen(CFG.httpPort));
  if (CFG.telnetPort) servers.push(net.createServer(handleTelnet).listen(CFG.telnetPort).on('error', (e) => console.log('Telnet 陷阱沒開成:', e.message)));
  if (CFG.ftpPort) servers.push(net.createServer(handleFtp).listen(CFG.ftpPort).on('error', (e) => console.log('FTP 陷阱沒開成:', e.message)));
  if (!CFG.quiet) {
    console.log(`🪤 駭客陷阱啟動`);
    console.log(`   HTTP   :${CFG.httpPort}` + (CFG.telnetPort ? `   Telnet :${CFG.telnetPort}` : '') + (CFG.ftpPort ? `   FTP :${CFG.ftpPort}` : ''));
    console.log(`   監控台 http://localhost:${CFG.httpPort}${CFG.dashPath}   帳號 admin   密碼 ${env.DASH_PASSWORD ? '(你設定的 DASH_PASSWORD)' : CFG.dashPassword}`);
  }
  return { servers, close: () => servers.forEach((s) => s.close()), events, CFG, CANARY };
}

if (require.main === module) start();
module.exports = { start, detect };
