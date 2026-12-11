// 隨時網：連線平台（會員網站 + 管理後台）
// 會員選地區 → 拿到專屬 QR Code → 用 WireGuard App 掃一下就連上那個國家的網路。
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');

const PORT = Number(process.env.PORT || 3000);
const BRAND = process.env.BRAND_NAME || '隨時網';
const DNS = process.env.CLIENT_DNS || '1.1.1.1, 8.8.8.8';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const PUBLIC = path.join(__dirname, 'public');
const SYNC_MS = Number(process.env.SYNC_MS || 60000);
const DAY = 86400000;

// ---------- 資料 ----------
let db = { users: {}, nodes: {}, devices: {} };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) { /* 第一次執行 */ }
db.secret = db.secret || process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
let saveTimer = null;
const save = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DATA_FILE, JSON.stringify(db, null, 1), { mode: 0o600 }, () => {}), 200);
};
save();

const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const newId = () => crypto.randomBytes(6).toString('hex');

// ---------- 金鑰（Node 內建，不用另外裝 wg） ----------
function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const b64 = (k) => Buffer.from(k.export({ format: 'jwk' })[k.type === 'public' ? 'x' : 'd'], 'base64url').toString('base64');
  return { pub: b64(publicKey), priv: b64(privateKey) };
}

// ---------- 帳號狀態 ----------
const isActive = (u) => !!u && u.role !== 'pending' && !u.disabled && (!u.expires || u.expires > Date.now());
function userView(acc) {
  const u = db.users[acc];
  return { account: acc, nick: u.nick, role: u.role, disabled: !!u.disabled, expires: u.expires || null, active: isActive(u), created: u.created };
}

// ---------- 登入（簽名 cookie） ----------
const sign = (s) => crypto.createHmac('sha256', db.secret).update(s).digest('base64url');
function makeSession(acc, remember) {
  const exp = Date.now() + (remember ? 30 * DAY : DAY);
  const v = Buffer.from(acc).toString('base64url') + '.' + exp;
  return `sid=${v}.${sign(v)}; HttpOnly; Path=/; SameSite=Lax${remember ? '; Max-Age=' + 30 * 86400 : ''}${process.env.SECURE_COOKIE === '0' ? '' : '; Secure'}`;
}
function sessionUser(req) {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [a, exp, sig] = m[1].split('.');
  const v = a + '.' + exp;
  if (!sig || sig !== sign(v) || Number(exp) < Date.now()) return null;
  const acc = Buffer.from(a, 'base64url').toString();
  return db.users[acc] ? acc : null;
}

// 登入失敗太多次先擋一下
const fails = new Map();
const tooMany = (k) => (fails.get(k) || []).filter((t) => Date.now() - t < 10 * 60000).length >= 8;
const addFail = (k) => fails.set(k, [...(fails.get(k) || []), Date.now()].slice(-10));

// ---------- 跟節點溝通 ----------
async function agent(node, method, p, body) {
  const t = Date.now();
  const b = body ? JSON.stringify(body) : '';
  const sig = crypto.createHmac('sha256', node.secret).update(`${method}\n${p}\n${t}\n${b}`).digest('hex');
  const r = await fetch(node.agentUrl.replace(/\/$/, '') + p, {
    method, body: b || undefined, signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json', 'X-Time': String(t), 'X-Sig': sig },
  });
  if (!r.ok) throw new Error(`節點回應 ${r.status}`);
  return r.json();
}

// 把「誰可以連這個節點」整份送過去；有效會員的裝置才會在名單上
async function syncNode(id) {
  const node = db.nodes[id];
  if (!node) return;
  const peers = Object.values(db.devices)
    .filter((d) => d.node === id && isActive(db.users[d.user]))
    .map((d) => ({ publicKey: d.pub, ip: d.ip }));
  try {
    await agent(node, 'PUT', '/peers', { peers });
    const st = await agent(node, 'GET', '/stats');
    for (const s of st.peers) {
      const d = Object.values(db.devices).find((x) => x.node === id && x.pub === s.publicKey);
      if (d) Object.assign(d, { rx: s.rx, tx: s.tx, lastHandshake: s.lastHandshake });
    }
    node.online = true;
    node.lastSeen = Date.now();
  } catch (e) {
    node.online = false;
    node.error = e.message;
  }
  save();
}
const syncAll = () => Promise.all(Object.keys(db.nodes).map(syncNode));
const syncUser = (acc) => Promise.all([...new Set(Object.values(db.devices).filter((d) => d.user === acc).map((d) => d.node))].map(syncNode));

function nextIp(nodeId) {
  const used = new Set(Object.values(db.devices).filter((d) => d.node === nodeId).map((d) => d.ip));
  const subnet = db.nodes[nodeId].subnet || '10.8.0';
  for (let i = 2; i < 255; i++) if (!used.has(`${subnet}.${i}`)) return `${subnet}.${i}`;
  return null;
}

function clientConfig(d) {
  const n = db.nodes[d.node];
  return `# ${BRAND}｜${n.name}｜${d.name}
[Interface]
PrivateKey = ${d.priv}
Address = ${d.ip}/32
DNS = ${DNS}

[Peer]
PublicKey = ${n.serverPub}
Endpoint = ${n.endpoint}
AllowedIPs = 0.0.0.0/0, ::/0
PersistentKeepalive = 25
`;
}

const deviceView = (d) => ({
  id: d.id, name: d.name, node: d.node, nodeName: db.nodes[d.node] ? db.nodes[d.node].name : '（已移除）',
  flag: db.nodes[d.node] ? db.nodes[d.node].flag : '', created: d.created, rx: d.rx || 0, tx: d.tx || 0, lastHandshake: d.lastHandshake || 0, user: d.user,
});
const nodeView = (n, admin) => ({
  id: n.id, name: n.name, flag: n.flag, online: !!n.online,
  ...(admin ? { endpoint: n.endpoint, agentUrl: n.agentUrl, lastSeen: n.lastSeen || 0, error: n.online ? '' : n.error || '', devices: Object.values(db.devices).filter((d) => d.node === n.id).length } : {}),
});

// ---------- HTTP ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const readBody = (req) => new Promise((resolve) => {
  let b = '';
  req.on('data', (c) => { b += c; if (b.length > 1e5) req.destroy(); });
  req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve(null); } });
});
const ACC_RE = /^[\x21-\x7e]{3,32}$/;

async function api(req, res, url) {
  const method = req.method;
  // 擋別的網站偷偷代送請求
  if (method !== 'GET' && req.headers['x-net'] !== '1') return json(res, 403, { error: '請從網站操作' });
  const body = method === 'GET' ? {} : await readBody(req);
  if (body === null) return json(res, 400, { error: '資料格式錯誤' });
  const me = sessionUser(req);
  const u = me && db.users[me];

  if (url === '/api/brand') return json(res, 200, { brand: BRAND });

  if (url === '/api/register' && method === 'POST') {
    const account = String(body.account || '').trim().toLowerCase();
    const nick = String(body.nick || '').trim().slice(0, 20);
    const pw = String(body.password || '');
    if (!ACC_RE.test(account)) return json(res, 400, { error: '帳號要 3～32 個英文、數字或符號' });
    if (!nick) return json(res, 400, { error: '請填暱稱' });
    if (pw.length < 6) return json(res, 400, { error: '密碼至少 6 個字' });
    if (db.users[account]) return json(res, 409, { error: '這個帳號已經有人用了' });
    const first = Object.keys(db.users).length === 0;
    const salt = crypto.randomBytes(16).toString('hex');
    db.users[account] = { nick, salt, hash: hashPw(pw, salt), role: first ? 'admin' : 'pending', created: Date.now() };
    save();
    res.setHeader('Set-Cookie', makeSession(account, false));
    return json(res, 200, { me: userView(account) });
  }

  if (url === '/api/login' && method === 'POST') {
    const account = String(body.account || '').trim().toLowerCase();
    const ip = req.socket.remoteAddress;
    if (tooMany(account) || tooMany(ip)) return json(res, 429, { error: '錯太多次了，10 分鐘後再試' });
    const x = db.users[account];
    if (!x || hashPw(String(body.password || ''), x.salt) !== x.hash) {
      addFail(account); addFail(ip);
      return json(res, 401, { error: '帳號或密碼錯誤' });
    }
    res.setHeader('Set-Cookie', makeSession(account, !!body.remember));
    return json(res, 200, { me: userView(account) });
  }

  if (url === '/api/logout' && method === 'POST') {
    res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
    return json(res, 200, { ok: true });
  }

  if (!u) return json(res, 401, { error: '請先登入' });

  if (url === '/api/me') return json(res, 200, { me: userView(me) });

  if (url === '/api/password' && method === 'POST') {
    if (hashPw(String(body.old || ''), u.salt) !== u.hash) return json(res, 401, { error: '舊密碼錯誤' });
    if (String(body.password || '').length < 6) return json(res, 400, { error: '新密碼至少 6 個字' });
    u.salt = crypto.randomBytes(16).toString('hex');
    u.hash = hashPw(String(body.password), u.salt);
    save();
    return json(res, 200, { ok: true });
  }

  if (url === '/api/nodes' && method === 'GET') return json(res, 200, { nodes: Object.values(db.nodes).map((n) => nodeView(n, false)) });

  if (url === '/api/devices' && method === 'GET') {
    return json(res, 200, { devices: Object.values(db.devices).filter((d) => d.user === me).map(deviceView) });
  }

  if (url === '/api/devices' && method === 'POST') {
    if (!isActive(u)) return json(res, 403, { error: u.role === 'pending' ? '帳號還在等管理員開通' : '帳號已停用或過期，請聯絡管理員' });
    const node = db.nodes[body.node];
    if (!node) return json(res, 400, { error: '請選擇地區' });
    if (Object.values(db.devices).filter((d) => d.user === me).length >= 10) return json(res, 400, { error: '每個帳號最多 10 個連線' });
    const ip = nextIp(node.id);
    if (!ip) return json(res, 400, { error: '這個地區已經滿了，請選別的地區' });
    const k = keyPair();
    const d = { id: newId(), user: me, node: node.id, name: String(body.name || '我的手機').trim().slice(0, 20) || '我的手機', pub: k.pub, priv: k.priv, ip, created: Date.now() };
    db.devices[d.id] = d;
    save();
    await syncNode(node.id);
    if (!node.online) return json(res, 200, { device: deviceView(d), warning: '這個地區的伺服器現在連不上，先幫你建好了，伺服器恢復後就能用' });
    return json(res, 200, { device: deviceView(d) });
  }

  let m = /^\/api\/devices\/([0-9a-f]{12})(\/config|\/qr)?$/.exec(url);
  if (m) {
    const d = db.devices[m[1]];
    if (!d || (d.user !== me && u.role !== 'admin')) return json(res, 404, { error: '找不到這個連線' });
    if (method === 'DELETE' && !m[2]) {
      delete db.devices[d.id];
      save();
      await syncNode(d.node);
      return json(res, 200, { ok: true });
    }
    if (method === 'GET' && m[2]) {
      if (d.user !== me) return json(res, 403, { error: '只有本人能看連線設定' });
      if (!isActive(u)) return json(res, 403, { error: '帳號已停用或過期' });
      if (!db.nodes[d.node]) return json(res, 404, { error: '這個地區已經移除' });
      const conf = clientConfig(d);
      if (m[2] === '/qr') {
        const svg = await QRCode.toString(conf, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
        return res.end(svg);
      }
      const fname = `${BRAND}-${db.nodes[d.node].name}-${d.name}`.replace(/[^\w一-鿿-]/g, '_').slice(0, 30) + '.conf';
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="net.conf"; filename*=UTF-8''${encodeURIComponent(fname)}` });
      return res.end(conf);
    }
  }

  // ---------- 管理員 ----------
  if (!url.startsWith('/api/admin/')) return json(res, 404, { error: 'not found' });
  if (u.role !== 'admin') return json(res, 403, { error: '只有管理員可以' });

  if (url === '/api/admin/users' && method === 'GET') {
    return json(res, 200, {
      users: Object.keys(db.users).map((acc) => ({ ...userView(acc), devices: Object.values(db.devices).filter((d) => d.user === acc).map(deviceView) })),
    });
  }
  m = /^\/api\/admin\/users\/([^/]+)$/.exec(url);
  if (m) {
    const acc = decodeURIComponent(m[1]);
    const x = db.users[acc];
    if (!x) return json(res, 404, { error: '找不到這個帳號' });
    if (acc === me && (method === 'DELETE' || body.role === 'user' || body.disabled)) return json(res, 400, { error: '不能停用或刪除自己' });
    if (method === 'DELETE') {
      for (const d of Object.values(db.devices)) if (d.user === acc) delete db.devices[d.id];
      delete db.users[acc];
      save();
      await syncAll();
      return json(res, 200, { ok: true });
    }
    if (method === 'POST') {
      if (['admin', 'user', 'pending'].includes(body.role)) x.role = body.role;
      if ('disabled' in body) x.disabled = !!body.disabled;
      if ('expires' in body) x.expires = body.expires ? Number(body.expires) : null;
      if (body.addDays) x.expires = Math.max(x.expires || 0, Date.now()) + Number(body.addDays) * DAY;
      save();
      await syncUser(acc);
      return json(res, 200, { user: userView(acc) });
    }
  }

  if (url === '/api/admin/nodes' && method === 'GET') return json(res, 200, { nodes: Object.values(db.nodes).map((n) => nodeView(n, true)) });

  if (url === '/api/admin/nodes' && method === 'POST') {
    const n = {
      id: newId(),
      name: String(body.name || '').trim().slice(0, 20),
      flag: String(body.flag || '🌐').trim().slice(0, 8),
      endpoint: String(body.endpoint || '').trim(),
      agentUrl: String(body.agentUrl || '').trim(),
      secret: String(body.secret || '').trim(),
    };
    if (!n.name) return json(res, 400, { error: '請填地區名稱' });
    if (!/^[\w.-]+:\d{1,5}$/.test(n.endpoint)) return json(res, 400, { error: '連線位址格式像 1.2.3.4:51820' });
    if (!/^https?:\/\/[\w.-]+(:\d+)?\/?$/.test(n.agentUrl)) return json(res, 400, { error: '小幫手網址格式像 http://1.2.3.4:8443' });
    if (n.secret.length < 16) return json(res, 400, { error: '小幫手密碼不對（安裝完成時畫面上那串）' });
    try {
      const info = await agent(n, 'GET', '/info');
      n.serverPub = info.publicKey;
      n.subnet = info.subnet || '10.8.0';
    } catch (e) {
      return json(res, 400, { error: '連不到小幫手：' + e.message + '。請檢查網址、密碼和防火牆' });
    }
    n.online = true;
    n.lastSeen = Date.now();
    db.nodes[n.id] = n;
    save();
    return json(res, 200, { node: nodeView(n, true) });
  }

  m = /^\/api\/admin\/nodes\/([0-9a-f]{12})$/.exec(url);
  if (m && method === 'DELETE') {
    const n = db.nodes[m[1]];
    if (!n) return json(res, 404, { error: '找不到這個地區' });
    // 先清空節點上的名單再移除
    try { await agent(n, 'PUT', '/peers', { peers: [] }); } catch (e) { /* 節點不在線就算了 */ }
    for (const d of Object.values(db.devices)) if (d.node === n.id) delete db.devices[d.id];
    delete db.nodes[n.id];
    save();
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url.startsWith('/api/')) {
    try { return await api(req, res, url); } catch (e) { console.error(e); return json(res, 500, { error: '伺服器出錯了' }); }
  }
  const file = path.join(PUBLIC, path.normalize(url === '/' ? '/index.html' : decodeURIComponent(url)));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

// 定時同步：到期的會員自動斷線、節點重開後自動補回名單、更新流量
const timer = setInterval(syncAll, SYNC_MS);
timer.unref();
server.listen(PORT, () => { console.log(`${BRAND} 平台啟動：http://localhost:${PORT}`); syncAll(); });
server.syncAll = syncAll;
module.exports = server;
