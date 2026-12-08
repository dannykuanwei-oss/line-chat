// 自動測試：啟動伺服器 + 假裝成 ESP32，跑一次登入、開門流程
process.env.PORT = '3999';
process.env.GATE_PASSWORD = 'test-password-123';
process.env.DEVICE_TOKEN = 'test-device-token';
process.env.LINE_CHANNEL_SECRET = 'line-secret';
process.env.LINE_CHANNEL_ACCESS_TOKEN = 'line-token';
process.env.LINE_API_BASE = 'http://localhost:3997';

// 假的 LINE 伺服器：記下機器人回了什麼
const http = require('http');
const replies = [];
let onReply = () => {};
http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    replies.push({ auth: req.headers.authorization, ...JSON.parse(b) }); res.end('{}'); onReply();
  });
}).listen(3997).unref();

const assert = require('assert');
const WebSocket = require('ws');
const server = require('./server');
const base = 'http://localhost:3999';

const post = (p, body, cookie = '') => fetch(base + p, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Gate': '1', Cookie: cookie },
  body: JSON.stringify(body),
});

(async () => {
  await new Promise((r) => server.listening ? r() : server.once('listening', r));

  // 沒登入不能開門
  assert.equal((await post('/api/press', { cmd: 'open' })).status, 401);

  // 沒有 X-Gate 標頭（別的網站偷送）會被擋
  const csrf = await fetch(base + '/api/login', { method: 'POST', body: '{}' });
  assert.equal(csrf.status, 403);

  // 密碼錯
  assert.equal((await post('/api/login', { password: 'wrong' })).status, 401);

  // 密碼對
  const login = await post('/api/login', { password: 'test-password-123' });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  // 控制器還沒連線
  let r = await post('/api/press', { cmd: 'open' }, cookie);
  assert.equal(r.status, 503);

  // 錯的 token 連不上
  await new Promise((res) => {
    const bad = new WebSocket('ws://localhost:3999/device?token=nope');
    bad.on('error', res); bad.on('unexpected-response', res);
  });

  // 假 ESP32 連線，收到指令就回 ack
  const got = [];
  const dev = new WebSocket('ws://localhost:3999/device?token=test-device-token');
  await new Promise((res) => dev.on('open', res));
  dev.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type !== 'press') return;
    got.push(m.cmd);
    dev.send(JSON.stringify({ type: 'ack', id: m.id }));
  });

  const status = await (await fetch(base + '/api/status', { headers: { Cookie: cookie } })).json();
  assert.equal(status.online, true);

  await new Promise((res) => setTimeout(res, 1100)); // 避開「按太快」限制
  r = await post('/api/press', { cmd: 'open' }, cookie);
  assert.equal(r.status, 200);
  assert.deepEqual(got, ['open']);

  // 未知指令
  await new Promise((res) => setTimeout(res, 1100));
  assert.equal((await post('/api/press', { cmd: 'explode' }, cookie)).status, 400);

  // 偽造 cookie
  assert.equal((await post('/api/press', { cmd: 'open' }, 'gate=9999999999999.x.y')).status, 401);

  // 改密碼：舊密碼錯
  await new Promise((res) => setTimeout(res, 50));
  assert.equal((await post('/api/password', { oldPassword: 'xx', newPassword: 'new-pass-456' }, cookie)).status, 401);
  // 改密碼：成功，並且送到 ESP32 存起來
  const setpw = new Promise((res) => dev.once('message', (raw) => res(JSON.parse(raw))));
  r = await post('/api/password', { oldPassword: 'test-password-123', newPassword: 'new-pass-456' }, cookie);
  assert.equal(r.status, 200);
  const newCookie = r.headers.get('set-cookie').split(';')[0];
  const m = await setpw;
  assert.equal(m.type, 'setpw');
  // 舊的登入失效、舊密碼不能用、新密碼可以
  assert.equal((await fetch(base + '/api/status', { headers: { Cookie: cookie } })).status, 401);
  assert.equal((await fetch(base + '/api/status', { headers: { Cookie: newCookie } })).status, 200);
  assert.equal((await post('/api/login', { password: 'test-password-123' })).status, 401);
  assert.equal((await post('/api/login', { password: 'new-pass-456' })).status, 200);

  // ---------- LINE ----------
  const crypto = require('crypto');
  const U = 'U' + 'a'.repeat(32);
  async function line(events, sig) {
    const body = JSON.stringify({ events });
    return fetch(base + '/line', { method: 'POST', body, headers: {
      'x-line-signature': sig || crypto.createHmac('sha256', 'line-secret').update(body).digest('base64') } });
  }
  async function say(text) {
    const got = new Promise((res) => (onReply = res));
    const r = await line([{ type: 'message', replyToken: 'tok' + Math.random(), source: { userId: U }, message: { type: 'text', text } }]);
    assert.equal(r.status, 200);
    await got;
    return replies[replies.length - 1].messages[0].text;
  }
  // 假簽章會被擋
  assert.equal((await line([], 'fake')).status, 401);
  // 沒綁定不能開
  got.length = 0;
  assert.match(await say('開門'), /綁定/);
  assert.deepEqual(got, []);
  assert.match(await say('綁定 wrong'), /密碼錯誤/);
  const lineSave = new Promise((res) => dev.once('message', (raw) => res(JSON.parse(raw))));
  assert.match(await say('綁定 new-pass-456'), /綁定成功/);
  const ls = await lineSave;
  assert.equal(ls.type, 'setline'); assert.equal(ls.users, U);
  assert.equal(replies[replies.length - 1].auth, 'Bearer line-token');
  await new Promise((res) => setTimeout(res, 1100));
  assert.match(await say('開門'), /已送出「開門」/);
  await new Promise((res) => setTimeout(res, 1100));
  assert.match(await say('關'), /已送出「關門」/);
  assert.deepEqual(got, ['open', 'close']);
  assert.ok(replies[replies.length - 1].messages[0].quickReply.items.length === 3);
  assert.match(await say('狀態'), /在線上/);
  assert.match(await say('解除綁定'), /已解除/);
  assert.match(await say('開門'), /綁定/);

  // 連錯 5 次會被鎖
  for (let i = 0; i < 5; i++) await post('/api/login', { password: 'wrong' });
  assert.equal((await post('/api/login', { password: 'test-password-123' })).status, 429);

  dev.close();
  console.log('✅ 全部測試通過');
  process.exit(0);
})().catch((e) => { console.error('❌ 測試失敗', e); process.exit(1); });
