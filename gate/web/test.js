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
const SECRET = '0123456789abcdef0123456789abcdef';
const OWNER = '管理員', OWNER_PW = '8934';
const PAGE = __dirname + '/index.html';

// ---- 照 C++ 寫法手動實作 PBKDF2，並跟標準實作比對 ----
const hmac = (k, m) => crypto.createHmac('sha256', k).update(m).digest();
const sha = (s) => crypto.createHash('sha256').update(s).digest();
function pbkdf2Manual(pw) {
  const p = Buffer.from(pw);
  let u = hmac(p, Buffer.concat([Buffer.from(SALT), Buffer.from([0, 0, 0, 1])]));
  const out = Buffer.from(u);
  for (let i = 1; i < ITER; i++) { u = hmac(p, u); for (let j = 0; j < 32; j++) out[j] ^= u[j]; }
  return out;
}
const material = (name, pw) => `${SECRET}:${name}:${pw}`;
assert.deepEqual(pbkdf2Manual(material('爸爸', '1111')), crypto.pbkdf2Sync(material('爸爸', '1111'), SALT, ITER, 32, 'sha256'));
console.log('✅ ESP32 的金鑰算法跟網頁一致（含中文名字）');

(async () => {
  // ---- 本機轉送站 ----
  const broker = require('aedes')();
  const srv = http.createServer();
  new WebSocketServer({ server: srv }).on('connection', (ws) => broker.handle(createWebSocketStream(ws)));
  await new Promise((r) => srv.listen(18083, r));
  const URL = 'ws://localhost:18083';

  // ---- 模擬 ESP32（照 gate_simple.ino） ----
  const base = 'hg2/' + sha('topic:' + SECRET).toString('hex').slice(0, 32);
  const logKey = sha('log:' + SECRET);
  const users = { [OWNER]: { k: pbkdf2Manual(material(OWNER, OWNER_PW)), a: true } };
  const log = [];
  const pressed = [];
  const seen = [];
  const vTopic = (n) => base + '/v/' + sha('v:' + n).toString('hex').slice(0, 16);
  const dev = mqtt.connect(URL, { clientId: 'gate-sim', will: { topic: base + '/status', payload: 'offline', retain: true, qos: 1 } });
  const pubV = (n) => dev.publish(vTopic(n), hmac(users[n].k, 'verify').toString('hex'), { retain: true });
  function pubInfo() {
    const pt = Buffer.from(JSON.stringify({ users: Object.entries(users).map(([n, u]) => ({ n, a: u.a })), log }));
    const nh = crypto.randomBytes(8).toString('hex');
    const ct = Buffer.alloc(pt.length);
    for (let off = 0, blk = 0; off < pt.length; off += 32, blk++) {
      const ks = hmac(logKey, `${nh}:${blk}`);
      for (let j = 0; j < 32 && off + j < pt.length; j++) ct[off + j] = pt[off + j] ^ ks[j];
    }
    const c = ct.toString('hex');
    dev.publish(base + '/info', JSON.stringify({ n: nh, c, t: hmac(logKey, `tag:${nh}:${c}`).toString('hex').slice(0, 32) }), { retain: true });
  }
  const addLog = (u, c, x) => { log.push({ t: Math.floor(Date.now() / 1000), u, c, ...(x ? { x } : {}) }); while (log.length > 15) log.shift(); };
  dev.on('connect', () => {
    dev.subscribe(base + '/cmd', { qos: 1 });
    dev.publish(base + '/status', 'online', { retain: true });
    Object.keys(users).forEach(pubV); pubInfo();
  });
  dev.on('message', (topic, p) => {
    const d = JSON.parse(p.toString());
    const { u = '', c = '', n = '', t = '', k = '', h = '' } = d; const ts = d.ts || 0;
    if (n.length !== 16 || h.length !== 64 || !users[u]) return;
    const key = users[u].k;
    if (hmac(key, `${u}|${c}|${ts.toFixed(0)}|${n}|${t}|${k}`).toString('hex') !== h) return;
    if (seen.includes(n)) return; seen.push(n);
    const ack = (ok, e) => dev.publish(base + '/ack', JSON.stringify({ n, ok, e }));
    if (Math.abs(Date.now() - ts) > 90000) return ack(false, '時間對不上');
    if (['open', 'stop', 'close'].includes(c)) { pressed.push(`${u}:${c}`); ack(true); addLog(u, c); return pubInfo(); }
    let newKey = null;
    if (k) { const pad = hmac(key, 'rekey:' + n); newKey = Buffer.from(Buffer.from(k, 'hex').map((x, i) => x ^ pad[i])); }
    if (c === 'setkey' && newKey) { users[u].k = newKey; ack(true); pubV(u); addLog(u, 'pw'); pubInfo(); }
    else if (c === 'adduser' && newKey) {
      if (!users[u].a) return ack(false, '只有管理員可以新增家人');
      const exists = !!users[t];
      users[t] = { k: newKey, a: exists ? users[t].a : false };
      ack(true); pubV(t); addLog(u, exists ? 'reset' : 'add', t); pubInfo();
    } else if (c === 'deluser') {
      if (!users[u].a) return ack(false, '只有管理員可以刪除家人');
      if (t === u) return ack(false, '不能刪除自己');
      delete users[t]; ack(true); dev.publish(vTopic(t), '', { retain: true }); addLog(u, 'del', t); pubInfo();
    }
  });
  await new Promise((r) => dev.on('connect', r));

  // ---- 網頁 ----
  const html = fs.readFileSync(PAGE, 'utf8').replace('wss://broker.emqx.io:8084/mqtt', URL)
    .replace('https://unpkg.com/mqtt@5.10.1/dist/mqtt.min.js', '/mqtt.js');
  const web = http.createServer((req, res) => {
    if (req.url.startsWith('/mqtt.js')) { res.setHeader('Content-Type', 'application/javascript'); return res.end(fs.readFileSync(__dirname + '/../node_modules/mqtt/dist/mqtt.min.js')); }
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html);
  });
  await new Promise((r) => web.listen(18084, r));
  const PAGE_URL = 'http://localhost:18084/#' + SECRET;

  const b = await chromium.launch();
  const errs = [];
  async function phone() {
    const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1 });
    const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(PAGE_URL); return p;
  }
  const text = (p, id) => p.textContent('#' + id);
  async function login(p, name, pw) {
    await p.waitForSelector('#login:not(.hidden)');
    await p.fill('#name', name); await p.fill('#pw', pw); await p.click('#loginBtn');
    await p.waitForFunction(() => !document.getElementById('loginBtn').disabled && document.getElementById('loginMsg').textContent !== '檢查中…', null, { timeout: 15000 });
  }
  async function press(p, cmd, label) {
    await p.waitForSelector('.dot.on', { timeout: 10000 });
    await p.waitForFunction(() => !document.querySelector('.btn.open').disabled);
    await p.click('.btn.' + cmd);
    await p.waitForFunction((l) => document.getElementById('msg').textContent.includes(`已送出「${l}」`), label);
  }

  // 沒有暗碼的網址
  const ctx0 = await b.newContext(); const p0 = await ctx0.newPage();
  await p0.goto('http://localhost:18084/'); await p0.waitForSelector('#nosecret:not(.hidden)');
  console.log('✅ 沒有專屬暗碼的網址：不能用');

  const me = await phone();
  await login(me, OWNER, '0000');
  assert.match(await text(me, 'loginMsg'), /密碼錯誤/);
  assert.ok(await me.isHidden('#panel'));
  await login(me, '路人', '1234');
  assert.match(await text(me, 'loginMsg'), /找不到這個名字/);
  console.log('✅ 打錯密碼、不存在的名字：進不去');

  await login(me, OWNER, OWNER_PW);
  await me.waitForSelector('#panel:not(.hidden)');
  await press(me, 'open', '開門');
  await me.waitForTimeout(1100);
  await press(me, 'close', '關門');
  assert.deepEqual(pressed, [`${OWNER}:open`, `${OWNER}:close`]);
  console.log('✅ 管理員登入，開門、關門送到 ESP32');

  // 新增家人
  await me.waitForSelector('#adminBox:not(.hidden)');
  await me.click('#adminBox summary');
  await me.fill('#addName', '爸爸'); await me.fill('#addPw', '1111'); await me.click('#addBtn');
  await me.waitForSelector('#addMsg.ok', { timeout: 15000 });
  await me.waitForFunction(() => document.getElementById('users').textContent.includes('爸爸'));
  console.log('✅ 管理員新增家人「爸爸」');

  // 爸爸用另一支手機登入
  const dad = await phone();
  await login(dad, '爸爸', '1111');
  await dad.waitForSelector('#panel:not(.hidden)');
  await press(dad, 'stop', '停止');
  assert.equal(pressed.at(-1), '爸爸:stop');
  assert.ok(await dad.isHidden('#adminBox'));
  console.log('✅ 爸爸登入、可以按，但看不到管理功能');

  // 兩支手機都看得到紀錄
  for (const p of [me, dad]) await p.waitForFunction(() => /爸爸\s*停止/.test(document.getElementById('log').textContent) && document.getElementById('log').textContent.includes('新增家人「爸爸」'));
  console.log('✅ 開門紀錄兩支手機都看得到');

  // 紀錄在轉送站上是加密的
  const spy = mqtt.connect(URL); const seenRaw = [];
  await new Promise((r) => spy.on('connect', r));
  spy.subscribe('#'); spy.on('message', (t, m) => seenRaw.push([t, m.toString()]));
  await me.waitForTimeout(500);
  assert.ok(seenRaw.some(([t]) => t.endsWith('/info')));
  assert.ok(!seenRaw.some(([, m]) => m.includes('爸爸') || m.includes('stop')));
  console.log('✅ 轉送站上看不到名字和紀錄（有加密）');

  // 重播、假造
  seenRaw.length = 0;
  await dad.waitForTimeout(1100);
  await press(dad, 'open', '開門');
  await dad.waitForTimeout(300);
  const cmdMsg = seenRaw.find(([t]) => t.endsWith('/cmd'));
  const count = pressed.length;
  spy.publish(cmdMsg[0], cmdMsg[1]);
  const fake = JSON.parse(cmdMsg[1]); fake.u = OWNER; fake.n = 'aaaaaaaaaaaaaaaa'; spy.publish(cmdMsg[0], JSON.stringify(fake));
  const fake2 = JSON.parse(cmdMsg[1]); fake2.c = 'adduser'; fake2.t = '壞人'; fake2.n = 'bbbbbbbbbbbbbbbb'; spy.publish(cmdMsg[0], JSON.stringify(fake2));
  await dad.waitForTimeout(500);
  assert.equal(pressed.length, count); assert.ok(!users['壞人']);
  console.log('✅ 重播、冒名、假造新增帳號：都被擋掉');

  // 爸爸改密碼 → 自己不會被踢出去，還能按
  await dad.click('.box summary');
  await dad.fill('#newPw', '2222'); await dad.fill('#newPw2', '2222'); await dad.click('#pwBtn');
  await dad.waitForSelector('#pwMsg.ok', { timeout: 15000 });
  await dad.waitForTimeout(800);
  assert.ok(await dad.isVisible('#panel'));
  await press(dad, 'close', '關門');
  assert.equal(pressed.at(-1), '爸爸:close');
  console.log('✅ 爸爸自己改密碼，不用燒程式，改完還能按');

  const dad2 = await phone();
  await login(dad2, '爸爸', '1111');
  assert.match(await text(dad2, 'loginMsg'), /密碼錯誤/);
  await login(dad2, '爸爸', '2222');
  await dad2.waitForSelector('#panel:not(.hidden)');
  console.log('✅ 舊密碼不能用、新密碼可以');

  // 管理員刪掉爸爸 → 爸爸的手機自動登出
  await me.click('#users .del'); await me.click('#users .del');
  await me.waitForFunction(() => document.getElementById('addMsg').textContent.includes('已刪除'));
  await dad.waitForSelector('#login:not(.hidden)', { timeout: 10000 });
  assert.match(await text(dad, 'loginMsg'), /刪除/);
  await login(dad, '爸爸', '2222');
  assert.match(await text(dad, 'loginMsg'), /找不到/);
  console.log('✅ 刪除家人後，他的手機自動登出、也登不進來');

  // 重新整理：記得登入
  await me.reload(); await me.waitForSelector('.dot.on', { timeout: 10000 });
  console.log('✅ 重新整理後還是登入狀態');

  console.log('buttons disabled after reload:', await me.isDisabled('.btn.open'));
  await me.waitForTimeout(400);
  if (process.env.SHOT) await me.screenshot({ path: process.env.SHOT, fullPage: true });
  console.log('errors', errs);
  assert.deepEqual(errs, []);
  await b.close(); spy.end(true); dev.end(true); process.exit(0);
})().catch((e) => { console.error('❌', e); process.exit(1); });
