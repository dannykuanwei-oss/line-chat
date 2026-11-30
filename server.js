// 小綠聊天：文字訊息 + WebRTC 語音/視訊通話
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

// ---------- 資料（存在 data.json） ----------
let db = { accounts: {}, chats: {} }; // accounts: name -> {salt, hash}; chats: "a|b" -> [msg]
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch {}
let saveTimer = null;
const save = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DATA_FILE, JSON.stringify(db), () => {}), 500);
};
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const key = (a, b) => [a, b].sort().join('|');

// ---------- ICE 設定（可用環境變數加 TURN 伺服器，讓手機網路也能接通） ----------
function iceServers() {
  const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (process.env.TURN_URLS) {
    list.push({ urls: process.env.TURN_URLS.split(','), username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
  }
  return list;
}

// ---------- HTTP ----------
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ iceServers: iceServers() }));
  }
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  const p = url === '/' ? '/index.html' : decodeURIComponent(url);
  const file = path.join(PUBLIC, path.normalize(p));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
const online = new Map(); // name -> ws
const send = (ws, obj) => ws && ws.readyState === 1 && ws.send(JSON.stringify(obj));

function sendUsers() {
  const all = Object.keys(db.accounts);
  for (const [name, ws] of online) {
    const friends = all.filter((u) => u !== name).map((u) => {
      const msgs = db.chats[key(name, u)] || [];
      const last = msgs[msgs.length - 1];
      return { name: u, online: online.has(u), last: last ? { text: last.text, time: last.time, kind: last.kind } : null };
    });
    send(ws, { type: 'users', users: friends });
  }
}

function addMessage(from, to, text, kind = 'text') {
  const m = { id: crypto.randomUUID(), from, to, text: String(text).slice(0, 2000), kind, time: Date.now() };
  const k = key(from, to);
  (db.chats[k] ||= []).push(m);
  if (db.chats[k].length > 500) db.chats[k].shift();
  save();
  send(online.get(to), { type: 'chat', ...m });
  send(online.get(from), { type: 'chat', ...m });
  sendUsers();
}

wss.on('connection', (ws) => {
  let me = null;
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'login') {
      const name = String(msg.name || '').trim().slice(0, 20);
      const pw = String(msg.password || '');
      if (!name || pw.length < 4) return send(ws, { type: 'login-error', text: '請輸入暱稱和至少 4 位數的密碼' });
      const acc = db.accounts[name];
      if (acc) {
        if (hashPw(pw, acc.salt) !== acc.hash) return send(ws, { type: 'login-error', text: '密碼錯誤（或這個暱稱已被別人註冊）' });
      } else {
        const salt = crypto.randomBytes(16).toString('hex');
        db.accounts[name] = { salt, hash: hashPw(pw, salt) };
        save();
      }
      const old = online.get(name);
      if (old && old !== ws) { send(old, { type: 'kicked' }); old.close(); }
      me = name;
      online.set(me, ws);
      send(ws, { type: 'login-ok', name: me });
      return sendUsers();
    }
    if (!me) return;

    switch (msg.type) {
      case 'chat':
        if (msg.to && db.accounts[msg.to] && msg.text) addMessage(me, msg.to, msg.text);
        return;
      case 'history':
        return send(ws, { type: 'history', with: msg.with, messages: db.chats[key(me, msg.with)] || [] });
      case 'call-log': // 通話紀錄寫進聊天室（只由撥打方送出）
        if (msg.to && db.accounts[msg.to]) addMessage(me, msg.to, msg.text, 'call');
        return;
      case 'call': case 'accept': case 'reject': case 'hangup':
      case 'offer': case 'answer': case 'ice': case 'renegotiate': {
        const target = online.get(msg.to);
        if (!target) {
          if (msg.type === 'call') send(ws, { type: 'reject', from: msg.to, reason: '對方不在線上', offline: true });
          return;
        }
        send(target, { ...msg, from: me });
        return;
      }
    }
  });

  ws.on('close', () => {
    if (me && online.get(me) === ws) { online.delete(me); sendUsers(); }
  });
});

// 保持連線（雲端平台會關掉閒置的連線）
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`小綠聊天啟動： http://localhost:${PORT}`));
