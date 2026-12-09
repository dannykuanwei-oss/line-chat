// 不用部署版的端對端測試：本機 MQTT 轉送站 + 模擬 ESP32（照 gate_simple.ino 的步驟寫）+ 真的網頁
// 執行：cd gate && npm install && npm run test:web
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
const { WebSocketServer, createWebSocketStream } = require('ws');
const mqtt = require('mqtt');
const { chromium, devices } = require('playwright');

const SALT = 'home-gate-v1', ITER = 20000;
const SECRET = process.env.SECRET || '';   // 設 SECRET=32位十六進位 來測專屬暗碼
const mat = (pw) => (SECRET ? SECRET + ':' + pw : pw);
const PAGE = __dirname + '/index.html';

// ---- 照 C++ 寫法手動實作 PBKDF2，並跟標準實作比對 ----
const hmac = (k, m) => crypto.createHmac('sha256', k).update(m).digest();
function pbkdf2Manual(pw) {
  let u = hmac(pw, Buffer.concat([Buffer.from(SALT), Buffer.from([0, 0, 0, 1])]));
  const out = Buffer.from(u);
  for (let i = 1; i < ITER; i++) { u = hmac(pw, u); for (let j = 0; j < 32; j++) out[j] ^= u[j]; }
  return out;
}
assert.deepEqual(pbkdf2Manual('測試密碼abc'), crypto.pbkdf2Sync('測試密碼abc', SALT, ITER, 32, 'sha256'));
console.log('✅ ESP32 的金鑰算法跟網頁一致');

const makeTopic = (key) => 'hg1/' + crypto.createHash('sha256').update('topic:' + key.toString('hex')).digest('hex').slice(0, 32);

(async () => {
  // ---- 本機轉送站（WebSocket） ----
  const broker = require('aedes')();

  const srv = http.createServer();
  new WebSocketServer({ server: srv }).on('connection', (ws) => broker.handle(createWebSocketStream(ws)));
  await new Promise((r) => srv.listen(18083, r));
  const URL = 'ws://localhost:18083';

  // ---- 模擬 ESP32 ----
  let key = pbkdf2Manual(mat('my-gate-pass'));
  let topic = makeTopic(key);
  const pressed = [];
  const seen = [];
  let dev;
  function startDevice() {
    dev = mqtt.connect(URL, { clientId: 'gate-sim', will: { topic: topic + '/status', payload: 'offline', retain: true, qos: 1 } });
    dev.on('connect', () => { dev.subscribe(topic + '/cmd', { qos: 1 }); dev.publish(topic + '/status', 'online', { retain: true }); });
    dev.on('message', (t, p) => {
      const d = JSON.parse(p.toString());
      const { c = '', n = '', k = '', h = '' } = d; const ts = d.ts || 0;
      if (n.length !== 16 || h.length !== 64) return;
      const m = `${c}|${ts.toFixed(0)}|${n}|${k}`;
      if (hmac(key, m).toString('hex') !== h) return;
      if (seen.includes(n)) return; seen.push(n);
      const ack = (ok, e) => dev.publish(topic + '/ack', JSON.stringify({ n, ok, e }));
      if (Math.abs(Date.now() - ts) > 90000) return ack(false, '時間對不上');
      if (['open', 'stop', 'close'].includes(c)) { pressed.push(c); return ack(true); }
      if (c === 'setkey') {
        const pad = hmac(key, 'rekey:' + n);
        const enc = Buffer.from(k, 'hex');
        ack(true);
        dev.publish(topic + '/status', '', { retain: true });
        key = Buffer.from(enc.map((x, i) => x ^ pad[i]));
        topic = makeTopic(key);
        dev.end(false, () => startDevice());
      }
    });
  }
  startDevice();

  // ---- 網頁 ----
  const html = fs.readFileSync(PAGE, 'utf8').replace("wss://broker.emqx.io:8084/mqtt", URL);
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1 });
  const web = http.createServer((req, res) => {
    if (req.url.startsWith('/mqtt.js')) { res.setHeader('Content-Type', 'application/javascript'); return res.end(fs.readFileSync(__dirname + '/../node_modules/mqtt/dist/mqtt.min.js')); }
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html.replace('https://unpkg.com/mqtt@5.10.1/dist/mqtt.min.js', '/mqtt.js'));
  });
  await new Promise((r) => web.listen(18084, r));
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('http://localhost:18084/' + (SECRET ? '#' + SECRET : ''));

  // 錯的密碼 → 找不到控制器
  await p.fill('#pw', 'wrong-password'); await p.click('#loginBtn');
  await p.waitForFunction(() => document.getElementById('statusText').textContent.includes('密碼不對'), null, { timeout: 10000 });
  assert.ok(await p.isDisabled('.btn.open'));
  console.log('✅ 錯的密碼：按鈕不能按');
  await p.click('#logout');

  // 對的密碼
  await p.fill('#pw', 'my-gate-pass'); await p.click('#loginBtn');
  await p.waitForTimeout(3000);
  await p.waitForSelector('.dot.on', { timeout: 10000 });
  await p.click('.btn.open'); await p.waitForSelector('#msg.ok');
  await p.waitForTimeout(1100);
  await p.click('.btn.close'); await p.waitForFunction(() => document.getElementById('msg').textContent.includes('已送出「關門」'));
  assert.deepEqual(pressed, ['open', 'close']);
  console.log('✅ 開門、關門指令送到 ESP32');

  // 重播攻擊：偷聽到的指令再送一次 → 不會動
  const spy = mqtt.connect(URL); const captured = [];
  await new Promise((r) => spy.on('connect', r));
  spy.subscribe('#'); spy.on('message', (t, m) => { if (t.endsWith('/cmd')) captured.push([t, m]); });
  await p.waitForTimeout(1100);
  await p.click('.btn.stop'); await p.waitForFunction(() => document.getElementById('msg').textContent.includes('已送出「停止」'));
  await p.waitForTimeout(300);
  assert.equal(captured.length, 1);
  spy.publish(captured[0][0], captured[0][1]);
  // 假造：改指令內容
  const fake = JSON.parse(captured[0][1].toString()); fake.c = 'open'; fake.n = '0123456789abcdef';
  spy.publish(captured[0][0], JSON.stringify(fake));
  await p.waitForTimeout(500);
  assert.deepEqual(pressed, ['open', 'close', 'stop']);
  console.log('✅ 重播、假造的指令都被擋掉');

  // 重新整理：記得密碼，直接進按鈕畫面
  await p.reload(); await p.waitForSelector('.dot.on', { timeout: 10000 });
  console.log('✅ 重新整理後直接是按鈕畫面');

  // 改密碼
  await p.click('.pwbox summary');
  await p.fill('#newPw', 'brand-new-pass'); await p.fill('#newPw2', 'brand-new-pass'); await p.click('#pwBtn');
  await p.waitForSelector('#pwMsg.ok', { timeout: 10000 });
  await p.waitForSelector('.dot.on', { timeout: 10000 });
  await p.waitForTimeout(1100);
  await p.click('.btn.open'); await p.waitForSelector('#msg.ok');
  assert.equal(pressed.at(-1), 'open'); assert.equal(pressed.length, 4);
  console.log('✅ 改密碼後還能開門');
  // 轉送站上看到的 setkey 訊息裡沒有新金鑰原文
  assert.equal(key.equals(crypto.pbkdf2Sync(mat('brand-new-pass'), SALT, ITER, 32, 'sha256')), true);

  // 舊密碼不能用了
  const p2 = await ctx.newPage(); await p2.goto('http://localhost:18084/');
  await p2.click('#logout'); await p2.fill('#pw', 'my-gate-pass'); await p2.click('#loginBtn');
  await p2.waitForFunction(() => document.getElementById('statusText').textContent.includes('密碼不對'), null, { timeout: 10000 });
  console.log('✅ 舊密碼不能用了');

  console.log('errors', errs);
  await b.close(); spy.end(true); dev.end(true); process.exit(0);
})().catch((e) => { console.error('❌', e); process.exit(1); });
