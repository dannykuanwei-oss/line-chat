// 小綠聊天：文字訊息 + WebRTC 語音/視訊通話
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { handleGranny } = require('./granny');
const { handleLineWebhook, handleTwilioVoice, handleTwilioGather } = require('./bots');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

// ---------- 資料（存在 data.json） ----------
let db = { accounts: {}, chats: {} }; // accounts: name -> {salt, hash}; chats: "a|b" -> [msg]
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch {}
db.games ||= {}; // "a|b" -> 目前（或最後一場）的小遊戲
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
  if (url === '/api/granny') return handleGranny(req, res);
  if (url === '/api/line/webhook') return handleLineWebhook(req, res);
  if (url === '/api/twilio/voice') return handleTwilioVoice(req, res);
  if (url === '/api/twilio/gather') return handleTwilioGather(req, res);
  let p = decodeURIComponent(url);
  if (p.endsWith('/')) p += 'index.html'; // /prank/ → /prank/index.html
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

// ---------- 小遊戲：猜拳 / 井字遊戲 / 五子棋（伺服器判定，不能作弊） ----------
const GAMES = { rps: '猜拳', ttt: '井字遊戲', gomoku: '五子棋' };
const BOARD = { ttt: { n: 3, win: 3 }, gomoku: { n: 15, win: 5 } };
const RPS = { rock: '✊ 石頭', paper: '✋ 布', scissors: '✌️ 剪刀' };
const BEATS = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
const other = (g, name) => (g.players[0] === name ? g.players[1] : g.players[0]);

// 給某位玩家看的版本：猜拳在揭曉前看不到對方出什麼
function gameView(g, viewer) {
  if (!g) return null;
  const v = { ...g };
  if (g.type === 'rps' && g.status !== 'over') {
    v.picks = {};
    for (const p of g.players) if (g.picks[p]) v.picks[p] = p === viewer ? g.picks[p] : 'hidden';
  }
  return v;
}
function sendGame(g, k) {
  const [a, b] = k.split('|');
  send(online.get(a), { type: 'game', with: b, game: gameView(g, a) });
  send(online.get(b), { type: 'game', with: a, game: gameView(g, b) });
}

// 從剛下的位置往四個方向數，連成一線就回傳那條線的格子
function findLine(board, n, len, idx) {
  const who = board[idx], r = Math.floor(idx / n), c = idx % n;
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    const line = [idx];
    for (const s of [1, -1]) {
      let rr = r + dr * s, cc = c + dc * s;
      while (rr >= 0 && rr < n && cc >= 0 && cc < n && board[rr * n + cc] === who) {
        line.push(rr * n + cc); rr += dr * s; cc += dc * s;
      }
    }
    if (line.length >= len) return line;
  }
  return null;
}

function finishGame(g, k, winner, text) {
  g.status = 'over'; g.winner = winner; g.turn = null;
  save(); sendGame(g, k);
  const [a, b] = g.players;
  addMessage(a, b, text, 'game');
}

function handleGame(me, msg) {
  const to = msg.to;
  if (!to || to === me || !db.accounts[to]) return;
  const k = key(me, to);
  let g = db.games[k];
  const active = g && (g.status === 'invite' || g.status === 'playing');

  switch (msg.type) {
    case 'game-invite': {
      if (!GAMES[msg.game]) return;
      if (active) return send(online.get(me), { type: 'toast', text: '已經有一場遊戲進行中了' });
      g = db.games[k] = {
        id: crypto.randomUUID(), type: msg.game, players: [me, to], inviter: me, status: 'invite',
        board: BOARD[msg.game] ? Array(BOARD[msg.game].n ** 2).fill(null) : null,
        picks: {}, first: null, turn: null, last: null, line: null, winner: null, time: Date.now(),
      };
      save(); sendGame(g, k);
      return addMessage(me, to, `🎮 ${me} 發起了「${GAMES[g.type]}」挑戰！`, 'game');
    }
    case 'game-accept': {
      if (!g || g.status !== 'invite' || g.inviter === me) return;
      g.status = 'playing';
      if (g.board) g.turn = g.first = Math.random() < 0.5 ? me : to; // 隨機決定誰先
      save(); return sendGame(g, k);
    }
    case 'game-decline': { // 被邀請的人拒絕，或邀請的人取消
      if (!g || g.status !== 'invite') return;
      delete db.games[k]; save(); sendGame(null, k);
      return addMessage(me, to, g.inviter === me ? `🎮 ${me} 取消了「${GAMES[g.type]}」挑戰` : `🎮 ${me} 拒絕了「${GAMES[g.type]}」挑戰`, 'game');
    }
    case 'game-quit': {
      if (!g || g.status !== 'playing') return;
      return finishGame(g, k, to, `🏳️ ${GAMES[g.type]}：${me} 認輸，${to} 獲勝！`);
    }
    case 'game-move': {
      if (!g || g.status !== 'playing') return;
      if (g.type === 'rps') {
        if (!RPS[msg.pick] || g.picks[me]) return;
        g.picks[me] = msg.pick;
        const [a, b] = g.players, pa = g.picks[a], pb = g.picks[b];
        if (!pa || !pb) { save(); return sendGame(g, k); }
        const winner = pa === pb ? null : BEATS[pa] === pb ? a : b;
        return finishGame(g, k, winner, `✊ 猜拳：${a} 出${RPS[pa]}、${b} 出${RPS[pb]} → ${winner ? winner + ' 獲勝！' : '平手！'}`);
      }
      const { n, win } = BOARD[g.type];
      const i = msg.index;
      if (g.turn !== me || !Number.isInteger(i) || i < 0 || i >= n * n || g.board[i] !== null) return;
      g.board[i] = me === g.first ? 0 : 1; // 0 = 先手（❌ / 黑子），1 = 後手
      g.last = i;
      const line = findLine(g.board, n, win, i);
      if (line) { g.line = line; return finishGame(g, k, me, `🏆 ${GAMES[g.type]}：${me} 獲勝！`); }
      if (g.board.every((x) => x !== null)) return finishGame(g, k, null, `🤝 ${GAMES[g.type]}：平手！`);
      g.turn = to;
      save(); return sendGame(g, k);
    }
  }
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
      case 'delete-account': { // 刪除自己的暱稱（帳號）：要再輸入一次密碼
        const acc = db.accounts[me];
        if (!acc || hashPw(String(msg.password || ''), acc.salt) !== acc.hash) {
          return send(ws, { type: 'delete-error', text: '密碼錯誤，帳號沒有刪除' });
        }
        delete db.accounts[me];
        for (const k of Object.keys(db.chats)) if (k.split('|').includes(me)) delete db.chats[k];
        for (const k of Object.keys(db.games)) if (k.split('|').includes(me)) delete db.games[k];
        save();
        online.delete(me);
        send(ws, { type: 'deleted' });
        me = null;
        return sendUsers();
      }
      case 'chat':
        if (msg.to && db.accounts[msg.to] && msg.text) addMessage(me, msg.to, msg.text);
        return;
      case 'history':
        send(ws, { type: 'history', with: msg.with, messages: db.chats[key(me, msg.with)] || [] });
        return send(ws, { type: 'game', with: msg.with, game: gameView(db.games[key(me, msg.with)], me) });
      case 'game-invite': case 'game-accept': case 'game-decline': case 'game-quit': case 'game-move':
        return handleGame(me, msg);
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
