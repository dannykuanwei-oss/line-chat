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
  const houseKey = sha('house:' + SECRET);
  const users = {};   // 一開始沒有帳號
  const log = [];
  const pressed = [];
  const seen = [];
  const vTopic = (n) => base + '/v/' + sha('v:' + n).toString('hex').slice(0, 16);
  const dev = mqtt.connect(URL, { clientId: 'gate-sim', will: { topic: base + '/status', payload: 'offline', retain: true, qos: 1 } });
  const pubV = (n) => dev.publish(vTopic(n), hmac(users[n].k, 'verify').toString('hex'), { retain: true });
  function pubInfo() {
    const pt = Buffer.from(JSON.stringify({ users: Object.entries(users).map(([n, u]) => ({ n, r: u.r })), log }));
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
    const { u = '', c = '', n = '', t = '', k = '', r = '', h = '' } = d; const ts = d.ts || 0;
    if (n.length !== 16 || h.length !== 64) return;
    let key;
    if (c === 'register') key = houseKey; else if (users[u]) key = users[u].k; else return;
    if (hmac(key, `${u}|${c}|${ts.toFixed(0)}|${n}|${t}|${k}|${r}`).toString('hex') !== h) return;
    if (seen.includes(n)) return; seen.push(n);
    const ack = (ok, e) => dev.publish(base + '/ack', JSON.stringify({ n, ok, e }));
    if (Math.abs(Date.now() - ts) > 90000) return ack(false, '時間對不上');
    const role = users[u] && users[u].r;
    if (['open', 'stop', 'close'].includes(c)) {
      if (role !== 'admin' && role !== 'user') return ack(false, '還在等管理員核准，不能開門');
      pressed.push(`${u}:${c}`); ack(true); addLog(u, c); return pubInfo();
    }
    let newKey = null;
    if (k) { const pad = hmac(key, 'rekey:' + n); newKey = Buffer.from(Buffer.from(k, 'hex').map((x, i) => x ^ pad[i])); }
    if (c === 'register' && newKey) {
      if (users[u]) return ack(false, '這個名字已經有人用了');
      users[u] = { k: newKey, r: Object.keys(users).length === 0 ? 'admin' : 'pending' };
      ack(true); pubV(u); addLog(u, 'reg'); pubInfo();
    } else if (c === 'setkey' && newKey) { users[u].k = newKey; ack(true); pubV(u); addLog(u, 'pw'); pubInfo(); }
    else if (c === 'adduser' && newKey) {
      if (role !== 'admin') return ack(false, '只有管理員可以新增家人');
      const exists = !!users[t];
      users[t] = { k: newKey, r: exists ? users[t].r : 'user' };
      ack(true); pubV(t); addLog(u, exists ? 'reset' : 'add', t); pubInfo();
    } else if (c === 'setrole') {
      if (role !== 'admin') return ack(false, '只有管理員可以改權限');
      if (t === u) return ack(false, '不能改自己的權限');
      users[t].r = r; ack(true); addLog(u, 'role-' + r, t); pubInfo();
    } else if (c === 'deluser') {
      if (role !== 'admin') return ack(false, '只有管理員可以刪除家人');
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

  async function register(p, name, pw) {
    await p.waitForSelector('#login:not(.hidden)');
    if ((await p.textContent('#loginBtn')) !== '註冊') await p.click('#modeBtn');
    await p.fill('#name', name); await p.fill('#pw', pw); await p.fill('#pw2', pw); await p.click('#loginBtn');
    await p.waitForFunction(() => !document.getElementById('loginBtn').disabled && document.getElementById('loginMsg').textContent !== '註冊中…', null, { timeout: 15000 });
  }

  // 爸爸第一個註冊 → 管理員
  const dad = await phone();
  await dad.waitForFunction(() => document.getElementById('regHint').textContent.includes('還沒有人註冊'));
  await dad.click('#modeBtn');
  assert.match(await text(dad, 'regHint'), /第一個註冊的人，會成為管理員/);
  await register(dad, '爸爸', '8934');
  await dad.waitForSelector('#panel:not(.hidden)');
  await dad.waitForFunction(() => document.getElementById('me').textContent.includes('爸爸（管理員）'));
  await press(dad, 'open', '開門');
  assert.deepEqual(pressed, ['爸爸:open']);
  console.log('✅ 第一個註冊的「爸爸」自動變成管理員，可以開門');

  // 打錯密碼 / 不存在的名字
  const me = await phone();
  await login(me, '爸爸', '0000');
  assert.match(await text(me, 'loginMsg'), /密碼錯誤/);
  await login(me, '路人', '1234');
  assert.match(await text(me, 'loginMsg'), /找不到這個名字/);
  assert.ok(await me.isHidden('#panel'));
  console.log('✅ 打錯密碼、不存在的名字：進不去');

  // 名字重複不能註冊
  await register(me, '爸爸', '5555');
  assert.match(await text(me, 'loginMsg'), /已經有人用了/);

  // 我自己註冊，名字自己取 → 待核准，不能開門
  await me.click('#modeBtn'); await me.click('#modeBtn');
  assert.match(await text(me, 'regHint'), /等管理員核准/);
  await register(me, '小明', '1111');
  await me.waitForSelector('#panel:not(.hidden)');
  await me.waitForSelector('#pendingBox:not(.hidden)');
  await me.waitForSelector('.dot.on');
  assert.ok(await me.isDisabled('.btn.open'));
  assert.ok(await me.isHidden('#adminBox'));
  console.log('✅ 第二個人「小明」自己取名註冊 → 待核准，按鈕不能按');


  // 爸爸核准小明
  await dad.click('#adminBox summary');
  await dad.waitForFunction(() => document.getElementById('users').textContent.includes('小明'));
  await dad.selectOption('#users select', 'user');
  await dad.waitForFunction(() => document.getElementById('addMsg').textContent.includes('改成一般'));
  await me.waitForSelector('#pendingBox.hidden', { state: 'attached', timeout: 10000 });
  await me.waitForFunction(() => !document.querySelector('.btn.open').disabled);
  await press(me, 'stop', '停止');
  assert.equal(pressed.at(-1), '小明:stop');
  assert.ok(await me.isHidden('#adminBox'));
  console.log('✅ 爸爸把小明設為「一般」→ 小明可以開門，但看不到管理功能');

  // 兩支手機都看得到紀錄
  for (const p of [me, dad]) await p.waitForFunction(() => {
    const t = document.getElementById('log').textContent;
    return /小明\s*停止/.test(t) && t.includes('註冊了帳號') && t.includes('把「小明」設為一般');
  });
  console.log('✅ 開門紀錄兩支手機都看得到');

  // 紀錄在轉送站上是加密的
  const spy = mqtt.connect(URL); const seenRaw = [];
  await new Promise((r) => spy.on('connect', r));
  spy.subscribe('#'); spy.on('message', (t, m) => seenRaw.push([t, m.toString()]));
  await me.waitForTimeout(500);
  assert.ok(seenRaw.some(([t]) => t.endsWith('/info')));
  assert.ok(!seenRaw.some(([, m]) => m.includes('小明') || m.includes('stop')));
  console.log('✅ 轉送站上看不到名字和紀錄（有加密）');

  // 重播、冒名、假造
  seenRaw.length = 0;
  await me.waitForTimeout(1100);
  await press(me, 'open', '開門');
  await me.waitForTimeout(300);
  const cmdMsg = seenRaw.find(([t]) => t.endsWith('/cmd'));
  const count = pressed.length;
  spy.publish(cmdMsg[0], cmdMsg[1]);
  const fake = JSON.parse(cmdMsg[1]); fake.u = '爸爸'; fake.n = 'aaaaaaaaaaaaaaaa'; spy.publish(cmdMsg[0], JSON.stringify(fake));
  const fake2 = JSON.parse(cmdMsg[1]); fake2.c = 'setrole'; fake2.t = '小明'; fake2.r = 'admin'; fake2.n = 'bbbbbbbbbbbbbbbb'; spy.publish(cmdMsg[0], JSON.stringify(fake2));
  const fake3 = JSON.parse(cmdMsg[1]); fake3.c = 'register'; fake3.u = '壞人'; fake3.n = 'cccccccccccccccc'; spy.publish(cmdMsg[0], JSON.stringify(fake3));
  await me.waitForTimeout(500);
  assert.equal(pressed.length, count); assert.equal(users['小明'].r, 'user'); assert.ok(!users['壞人']);
  console.log('✅ 重播、冒名、偷改權限、沒暗碼亂註冊：都被擋掉');

  // 小明改密碼
  await me.click('.box summary');
  await me.fill('#newPw', '2222'); await me.fill('#newPw2', '2222'); await me.click('#pwBtn');
  await me.waitForSelector('#pwMsg.ok', { timeout: 15000 });
  await me.waitForTimeout(800);
  assert.ok(await me.isVisible('#panel'));
  await press(me, 'close', '關門');
  assert.equal(pressed.at(-1), '小明:close');
  const me2 = await phone();
  await login(me2, '小明', '1111');
  assert.match(await text(me2, 'loginMsg'), /密碼錯誤/);
  await login(me2, '小明', '2222');
  await me2.waitForSelector('#panel:not(.hidden)');
  console.log('✅ 小明自己改密碼，不用燒程式；舊密碼不能用、新密碼可以');

  // 爸爸把小明升為管理員 → 小明看得到管理功能
  await dad.selectOption('#users select', 'admin');
  await me.waitForSelector('#adminBox:not(.hidden)', { timeout: 10000 });
  console.log('✅ 爸爸把小明設為管理員 → 小明也能管理');
  await dad.selectOption('#users select', 'user');
  await me.waitForSelector('#adminBox.hidden', { state: 'attached', timeout: 10000 });

  // 爸爸刪掉小明 → 小明的手機自動登出
  await dad.click('#users .del'); await dad.click('#users .del');
  await dad.waitForFunction(() => document.getElementById('addMsg').textContent.includes('已刪除'));
  await me.waitForSelector('#login:not(.hidden)', { timeout: 10000 });
  assert.match(await text(me, 'loginMsg'), /刪除/);
  console.log('✅ 刪除家人後，他的手機自動登出');

  // 重新整理：記得登入
  await dad.reload(); await dad.waitForSelector('.dot.on', { timeout: 10000 });
  console.log('✅ 重新整理後還是登入狀態');

  assert.ok(!(await dad.isDisabled('.btn.open')));
  await me.waitForTimeout(400);
  if (process.env.SHOT) await dad.screenshot({ path: process.env.SHOT, fullPage: true });
  console.log('errors', errs);
  assert.deepEqual(errs, []);
  await b.close(); spy.end(true); dev.end(true); process.exit(0);
})().catch((e) => { console.error('❌', e); process.exit(1); });
