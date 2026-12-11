// 隨時網：連線節點小幫手（裝在國外雲端主機上，跟 WireGuard 放在一起）
// 只做三件事：回報節點資訊、照平台給的名單增減使用者、回報流量。
// 只用 Node 內建模組，不用 npm install。
'use strict';
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PORT = Number(process.env.PORT || 8443);
const SECRET = process.env.AGENT_SECRET || '';
const IFACE = process.env.WG_IFACE || 'wg0';
const WG = process.env.WG_BIN || 'wg';
const STATE = process.env.STATE_FILE || '/var/lib/net-agent/peers.json';
const SUBNET = process.env.WG_SUBNET || '10.8.0';

if (SECRET.length < 16) {
  console.error('請設定 AGENT_SECRET（至少 16 個字）');
  process.exit(1);
}

const KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/; // WireGuard 公鑰（32 bytes base64）
const ipOk = (ip) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  return !!m && m.slice(1).every((n) => Number(n) <= 255) && ip.startsWith(SUBNET + '.');
};

const wg = (args) => new Promise((resolve, reject) => {
  execFile(WG, args, { timeout: 10000 }, (err, out, errOut) => (err ? reject(new Error(errOut || err.message)) : resolve(String(out))));
});

// ---------- 使用者名單 ----------
let wanted = [];
try { wanted = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { /* 第一次執行 */ }
const saveState = () => {
  try { fs.mkdirSync(require('path').dirname(STATE), { recursive: true }); } catch (e) { /* 已存在 */ }
  fs.writeFileSync(STATE, JSON.stringify(wanted));
};

let applying = Promise.resolve();
function apply() {
  // 一次只跑一個，避免兩個請求同時改
  applying = applying.then(async () => {
    const now = (await wg(['show', IFACE, 'peers'])).split('\n').map((s) => s.trim()).filter(Boolean);
    const want = new Map(wanted.map((p) => [p.publicKey, p.ip]));
    for (const pub of now) if (!want.has(pub)) await wg(['set', IFACE, 'peer', pub, 'remove']);
    for (const [pub, ip] of want) await wg(['set', IFACE, 'peer', pub, 'allowed-ips', ip + '/32']);
  });
  return applying;
}

async function stats() {
  const lines = (await wg(['show', IFACE, 'dump'])).split('\n').filter(Boolean).slice(1);
  return lines.map((l) => {
    const f = l.split('\t');
    return { publicKey: f[0], lastHandshake: Number(f[4]) * 1000 || 0, rx: Number(f[5]) || 0, tx: Number(f[6]) || 0 };
  });
}

// ---------- 簽名檢查：平台用共同密碼簽每個請求，別人假冒不了 ----------
const usedSigs = new Map();
function verify(req, body) {
  const t = Number(req.headers['x-time']);
  const sig = String(req.headers['x-sig'] || '');
  if (!t || Math.abs(Date.now() - t) > 60000) return false;
  const expect = crypto.createHmac('sha256', SECRET).update(`${req.method}\n${req.url}\n${t}\n${body}`).digest('hex');
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return false;
  if (usedSigs.has(sig)) return false; // 同一個請求不能重送
  usedSigs.set(sig, t);
  for (const [s, at] of usedSigs) if (Date.now() - at > 120000) usedSigs.delete(s);
  return true;
}

const reply = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
  req.on('end', async () => {
    if (req.url === '/health') return reply(res, 200, { ok: true });
    if (!verify(req, body)) return reply(res, 401, { error: 'bad signature' });
    try {
      if (req.method === 'GET' && req.url === '/info') {
        const [publicKey, port] = await Promise.all([wg(['show', IFACE, 'public-key']), wg(['show', IFACE, 'listen-port'])]);
        return reply(res, 200, { publicKey: publicKey.trim(), listenPort: Number(port), subnet: SUBNET, peers: wanted.length });
      }
      if (req.method === 'PUT' && req.url === '/peers') {
        const peers = JSON.parse(body).peers;
        if (!Array.isArray(peers) || peers.some((p) => !KEY_RE.test(p.publicKey) || !ipOk(p.ip))) return reply(res, 400, { error: 'bad peers' });
        wanted = peers.map((p) => ({ publicKey: p.publicKey, ip: p.ip }));
        saveState();
        await apply();
        return reply(res, 200, { ok: true, peers: wanted.length });
      }
      if (req.method === 'GET' && req.url === '/stats') return reply(res, 200, { peers: await stats() });
      reply(res, 404, { error: 'not found' });
    } catch (e) {
      console.error(e.message);
      reply(res, 500, { error: 'wg failed' });
    }
  });
});

// 開機時把上次的名單裝回去（主機重開後使用者不會消失）
apply().catch((e) => console.error('啟動時套用名單失敗：', e.message));
server.listen(PORT, () => console.log(`節點小幫手啟動：port ${PORT}，介面 ${IFACE}`));
module.exports = server;
