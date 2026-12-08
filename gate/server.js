// 家裡大門遙控網站
// 手機網頁 --HTTPS--> 這台伺服器 <--WebSocket-- 家裡的 ESP32（接繼電器 → 遙控器按鈕）
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const GATE_PASSWORD = process.env.GATE_PASSWORD || '';   // 開門密碼（必填）
const DEVICE_TOKEN = process.env.DEVICE_TOKEN || '';     // ESP32 連線用的金鑰（必填）
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
// LINE 機器人（選填）：到 LINE Developers 建立 Messaging API channel 取得
const LINE_CHANNEL_SECRET = process.env.LINE_CHANNEL_SECRET || '';
const LINE_CHANNEL_ACCESS_TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN || '';
const LINE_API = process.env.LINE_API_BASE || 'https://api.line.me';

if (!GATE_PASSWORD || !DEVICE_TOKEN) {
  console.error('⚠️  請設定環境變數 GATE_PASSWORD 和 DEVICE_TOKEN，否則無法開門');
}

const COMMANDS = { open: '開', stop: '停', close: '關' };

// ---------- 小工具 ----------
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb) && a.length > 0 && b.length > 0;
}

function sign(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('base64url');
}

// ---------- 開門密碼 ----------
// 一開始用 GATE_PASSWORD；在網頁上改過之後，新密碼（只存雜湊）會存進家裡的 ESP32，
// 所以雲端伺服器重開也不會忘記。
function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
function verifyPassword(pw, stored) {
  if (!stored || typeof pw !== 'string' || !pw) return false;
  const [salt] = stored.split(':');
  return safeEqual(hashPassword(pw, salt), stored);
}
const isHash = (h) => typeof h === 'string' && /^[0-9a-f]{32}:[0-9a-f]{64}$/.test(h);

let passwordHash = GATE_PASSWORD ? hashPassword(GATE_PASSWORD) : '';
// 換密碼後舊的登入全部失效：簽章裡含密碼的雜湊
let pwTag = '';
function setPasswordHash(h) {
  passwordHash = h;
  pwTag = crypto.createHash('sha256').update('pw:' + h).digest('base64url').slice(0, 10);
}
setPasswordHash(passwordHash);

function makeSession() {
  const exp = Date.now() + SESSION_DAYS * 86400e3;
  const body = `${exp}.${pwTag}`;
  return `${body}.${sign(body)}`;
}

function checkSession(req) {
  const m = /(?:^|;\s*)gate=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return false;
  const parts = decodeURIComponent(m[1]).split('.');
  if (parts.length !== 3) return false;
  const [exp, tag, sig] = parts;
  if (!safeEqual(sig, sign(`${exp}.${tag}`))) return false;
  return tag === pwTag && Number(exp) > Date.now();
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  return (fwd ? fwd.split(',')[0] : req.socket.remoteAddress || '').trim();
}

function send(res, status, obj, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 10_000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}

// ---------- 防暴力猜密碼：同一個 IP 連錯 5 次鎖 15 分鐘 ----------
const failures = new Map(); // ip -> { count, lockedUntil }
const MAX_FAIL = 5, LOCK_MS = 15 * 60e3;

function isLocked(ip) {
  const f = failures.get(ip);
  return f && f.lockedUntil > Date.now() ? Math.ceil((f.lockedUntil - Date.now()) / 60e3) : 0;
}
function recordFail(ip) {
  const f = failures.get(ip) || { count: 0, lockedUntil: 0 };
  f.count += 1;
  if (f.count >= MAX_FAIL) { f.lockedUntil = Date.now() + LOCK_MS; f.count = 0; }
  failures.set(ip, f);
}
setInterval(() => { // 清掉過期紀錄
  for (const [ip, f] of failures) if (f.lockedUntil < Date.now() && f.count === 0) failures.delete(ip);
}, 60e3).unref();

// ---------- 操作紀錄（記憶體，最近 50 筆） ----------
const history = [];
function log(entry) {
  history.unshift({ time: Date.now(), ...entry });
  history.length = Math.min(history.length, 50);
  console.log(new Date().toISOString(), JSON.stringify(entry));
}

// ---------- ESP32 裝置連線 ----------
let device = null;          // 目前連線中的 ESP32
let deviceSeen = 0;
const pending = new Map();  // id -> { resolve, timer }
let lastPress = 0;

function sendToDevice(cmd) {
  return new Promise((resolve) => {
    if (!device || device.readyState !== 1) return resolve({ ok: false, error: '家裡的控制器沒有連線' });
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { pending.delete(id); resolve({ ok: false, error: '控制器沒有回應' }); }, 5000);
    pending.set(id, { resolve, timer });
    device.send(JSON.stringify({ type: 'press', id, cmd }));
  });
}

// ---------- 按門的共用流程（網頁和 LINE 都走這裡） ----------
async function pressGate(cmd, who) {
  if (Date.now() - lastPress < 1000) return { ok: false, error: '按太快了，等一下再按' };
  lastPress = Date.now();
  const result = await sendToDevice(cmd);
  log({ action: 'press', cmd, ip: who, ok: result.ok, error: result.error });
  return result;
}

// ---------- LINE 機器人 ----------
// 只有「綁定」過的 LINE 帳號可以開門；名單也存在家裡的 ESP32，網站重開不會忘記。
const lineUsers = new Set((process.env.LINE_ALLOWED_USERS || '').split(',').map((x) => x.trim()).filter(Boolean));
const isLineId = (x) => /^U[0-9a-f]{32}$/.test(x);

function saveLineUsersToDevice() {
  if (!device || device.readyState !== 1) return false;
  device.send(JSON.stringify({ type: 'setline', users: [...lineUsers].join(',') }));
  return true;
}

const LINE_WORDS = {
  open: ['開門', '開', 'open'],
  stop: ['停止', '停', 'stop'],
  close: ['關門', '關', 'close'],
};
const LINE_NAMES = { open: '開門', stop: '停止', close: '關門' };
const lineButtons = {
  items: ['開門', '停止', '關門'].map((t) => ({ type: 'action', action: { type: 'message', label: t, text: t } })),
};

async function lineReply(replyToken, text, withButtons = true) {
  if (!LINE_CHANNEL_ACCESS_TOKEN || !replyToken) return;
  const message = { type: 'text', text };
  if (withButtons) message.quickReply = lineButtons;
  try {
    const r = await fetch(`${LINE_API}/v2/bot/message/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}` },
      body: JSON.stringify({ replyToken, messages: [message] }),
    });
    if (!r.ok) console.error('LINE 回覆失敗', r.status, await r.text());
  } catch (e) { console.error('LINE 回覆失敗', e.message); }
}

async function handleLineEvent(ev) {
  const userId = ev.source && ev.source.userId;
  if (!userId || !isLineId(userId)) return;
  const bound = lineUsers.has(userId);

  if (ev.type === 'follow') {
    return lineReply(ev.replyToken, bound
      ? '歡迎回來！按下面的按鈕控制大門。'
      : '你好！第一次使用請傳：\n綁定 你的開門密碼\n\n例如：綁定 abc123', bound);
  }
  if (ev.type !== 'message' || !ev.message || ev.message.type !== 'text') return;
  const text = ev.message.text.trim();

  // 綁定：綁定 密碼
  const m = /^綁定\s*(.+)$/.exec(text);
  if (m) {
    if (bound) return lineReply(ev.replyToken, '你已經綁定過了，可以直接按下面的按鈕。');
    const key = 'line:' + userId;
    const locked = isLocked(key);
    if (locked) return lineReply(ev.replyToken, `錯太多次，請 ${locked} 分鐘後再試`, false);
    if (!verifyPassword(m[1].trim(), passwordHash)) {
      recordFail(key);
      log({ action: 'line_bind_fail', ip: 'LINE' });
      return lineReply(ev.replyToken, '密碼錯誤 ❌', false);
    }
    failures.delete(key);
    lineUsers.add(userId);
    const saved = saveLineUsersToDevice();
    log({ action: 'line_bind', ip: 'LINE', savedOnDevice: saved });
    return lineReply(ev.replyToken, '✅ 綁定成功！以後按下面的按鈕就能控制大門。' +
      (saved ? '' : '\n\n⚠️ 家裡控制器目前離線，網站重開後要重新綁定一次。') +
      '\n\n建議把剛剛那則含密碼的訊息收回或刪除。');
  }

  if (!bound) return lineReply(ev.replyToken, '請先傳「綁定 你的開門密碼」才能使用。', false);

  if (text === '解除綁定') {
    lineUsers.delete(userId);
    saveLineUsersToDevice();
    log({ action: 'line_unbind', ip: 'LINE' });
    return lineReply(ev.replyToken, '已解除綁定，這個 LINE 帳號不能再開門了。', false);
  }

  if (text === '狀態') {
    const online = device && device.readyState === 1;
    return lineReply(ev.replyToken, online ? '🟢 家裡控制器在線上' : '🔴 家裡控制器離線（停電或沒網路？）');
  }

  const cmd = Object.keys(LINE_WORDS).find((k) => LINE_WORDS[k].includes(text.toLowerCase()));
  if (!cmd) return lineReply(ev.replyToken, '按下面的按鈕：開門／停止／關門\n也可以傳「狀態」看家裡控制器有沒有在線上。');

  const r = await pressGate(cmd, 'LINE');
  return lineReply(ev.replyToken, r.ok ? `✅ 已送出「${LINE_NAMES[cmd]}」` : `❌ ${r.error}`);
}

function readRaw(req, limit = 1_000_000) {
  return new Promise((resolve) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) req.destroy(); else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(Buffer.alloc(0)));
  });
}

// ---------- HTTP ----------
const indexHtml = path.join(__dirname, 'public', 'index.html');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const secureCookie = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';

  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });

  // LINE 傳進來的訊息
  if (req.method === 'POST' && url.pathname === '/line') {
    const raw = await readRaw(req);
    const sig = req.headers['x-line-signature'] || '';
    const expected = LINE_CHANNEL_SECRET
      ? crypto.createHmac('sha256', LINE_CHANNEL_SECRET).update(raw).digest('base64') : '';
    if (!expected || !safeEqual(sig, expected)) return send(res, 401, { error: 'bad signature' });
    let body; try { body = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'bad json' }); }
    send(res, 200, { ok: true }); // 先回 LINE，再慢慢處理
    for (const ev of body.events || []) handleLineEvent(ev).catch((e) => console.error('LINE 事件錯誤', e));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    return fs.createReadStream(indexHtml).pipe(res);
  }

  if (url.pathname.startsWith('/api/')) {
    // 擋掉其他網站偷偷送請求（CSRF）
    if (req.method === 'POST' && req.headers['x-gate'] !== '1') return send(res, 403, { error: 'forbidden' });

    if (req.method === 'POST' && url.pathname === '/api/login') {
      const ip = clientIp(req);
      const locked = isLocked(ip);
      if (locked) return send(res, 429, { error: `錯太多次，請 ${locked} 分鐘後再試` });
      const { password } = await readJson(req);
      if (!verifyPassword(password, passwordHash)) {
        recordFail(ip);
        log({ action: 'login_fail', ip });
        return send(res, 401, { error: '密碼錯誤' });
      }
      failures.delete(ip);
      log({ action: 'login', ip });
      return send(res, 200, { ok: true }, {
        'Set-Cookie': `gate=${encodeURIComponent(makeSession())}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secureCookie}`,
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/logout') {
      return send(res, 200, { ok: true }, { 'Set-Cookie': `gate=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureCookie}` });
    }

    if (!checkSession(req)) return send(res, 401, { error: '請先登入' });

    if (req.method === 'POST' && url.pathname === '/api/password') {
      const ip = clientIp(req);
      const locked = isLocked(ip);
      if (locked) return send(res, 429, { error: `錯太多次，請 ${locked} 分鐘後再試` });
      const { oldPassword, newPassword } = await readJson(req);
      if (!verifyPassword(oldPassword, passwordHash)) {
        recordFail(ip);
        return send(res, 401, { error: '目前的密碼不對' });
      }
      if (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 100) {
        return send(res, 400, { error: '新密碼至少要 6 個字' });
      }
      const h = hashPassword(newPassword);
      setPasswordHash(h);
      const saved = device && device.readyState === 1;
      if (saved) device.send(JSON.stringify({ type: 'setpw', hash: h }));
      log({ action: 'password_changed', ip, savedOnDevice: saved });
      return send(res, 200, {
        ok: true,
        warning: saved ? '' : '家裡控制器離線，新密碼還沒存到家裡，網站重開後會變回舊密碼。等控制器上線後再改一次。',
      }, {
        'Set-Cookie': `gate=${encodeURIComponent(makeSession())}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secureCookie}`,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      return send(res, 200, {
        online: !!device && device.readyState === 1,
        lastSeen: deviceSeen,
        history: history.filter((h) => h.action === 'press').slice(0, 10),
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/press') {
      const { cmd } = await readJson(req);
      if (!COMMANDS[cmd]) return send(res, 400, { error: '未知的指令' });
      const result = await pressGate(cmd, clientIp(req));
      return send(res, result.ok ? 200 : (result.error.includes('太快') ? 429 : 503), result);
    }
  }

  send(res, 404, { error: 'not found' });
});

// ---------- WebSocket：給 ESP32 連 ----------
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const token = url.searchParams.get('token') || '';
  if (url.pathname !== '/device' || !DEVICE_TOKEN || !safeEqual(token, DEVICE_TOKEN)) {
    log({ action: 'device_reject', ip: clientIp(req) });
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws, req) => {
  if (device) device.terminate(); // 只保留最新的那一台
  device = ws;
  deviceSeen = Date.now();
  ws.isAlive = true;
  log({ action: 'device_online', ip: clientIp(req) });

  ws.on('pong', () => { ws.isAlive = true; deviceSeen = Date.now(); });
  ws.on('message', (raw) => {
    deviceSeen = Date.now();
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'hello' && isHash(msg.pw) && msg.pw !== passwordHash) {
      setPasswordHash(msg.pw); // 用家裡存的密碼（之前在網頁上改過的）
      log({ action: 'password_loaded_from_device' });
    }
    if (msg.type === 'hello' && typeof msg.line === 'string') {
      const ids = msg.line.split(',').filter(isLineId);
      ids.forEach((id) => lineUsers.add(id)); // 之前綁定過的 LINE 帳號
      if (ids.length) log({ action: 'line_users_loaded_from_device', count: ids.length });
    }
    if (msg.type === 'ack' && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      clearTimeout(p.timer);
      pending.delete(msg.id);
      p.resolve({ ok: true });
    }
  });
  ws.on('close', () => {
    if (device === ws) { device = null; log({ action: 'device_offline' }); }
  });
});

// 每 20 秒確認 ESP32 還活著（也讓 Render 不會把連線斷掉）
setInterval(() => {
  if (!device) return;
  if (!device.isAlive) return device.terminate();
  device.isAlive = false;
  device.ping();
}, 20e3).unref();

server.listen(PORT, () => console.log(`大門遙控網站啟動：http://localhost:${PORT}`));

module.exports = server;
