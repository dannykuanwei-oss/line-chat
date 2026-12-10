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
assert.deepEqual(pbkdf2Manual(material('dad', '1111')), crypto.pbkdf2Sync(material('dad', '1111'), SALT, ITER, 32, 'sha256'));
console.log('✅ ESP32 的金鑰算法跟網頁一致');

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
  let pinKey = null;
  const pressed = [];
  const seen = [];
  const vTopic = (n) => base + '/v/' + sha('v:' + n).toString('hex').slice(0, 16);
  let dev = null;
  const regQueue = [];
  const pubV = (n) => dev.publish(vTopic(n), hmac(users[n].k, 'verify').toString('hex'), { retain: true });
  function pubInfo() {
    const pt = Buffer.from(JSON.stringify({ users: Object.entries(users).map(([n, u]) => ({ n, d: u.d, r: u.r })), log, pv: pinKey ? hmac(pinKey, 'pinverify').toString('hex') : '' }));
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
  function startDevice() {
    dev = mqtt.connect(URL, { clientId: 'gate-sim', will: { topic: base + '/status', payload: 'offline', retain: true, qos: 1 } });
    dev.on('connect', () => {
      dev.subscribe([base + '/cmd', base + '/reg/+'], { qos: 1 });
      dev.publish(base + '/status', 'online', { retain: true });
      Object.keys(users).forEach(pubV); pubInfo();
      setTimeout(() => {   // 上線後照時間先後處理先送出的註冊單
        regQueue.sort((a, b2) => a.ts - b2.ts).splice(0).forEach((q) => { handle(q.body, true); dev.publish(q.topic, '', { retain: true }); });
      }, 500);
    });
    dev.on('message', (topic, p) => {
      if (topic.startsWith(base + '/reg/')) { if (p.length) regQueue.push({ topic, body: p, ts: JSON.parse(p).ts }); return; }
      handle(p, false);
    });
    return new Promise((r) => dev.on('connect', r));
  }
  function handle(p, queued) {
    const d = JSON.parse(p.toString());
    const { u = '', c = '', n = '', t = '', k = '', r = '', h = '' } = d; const nick = d.d || ''; const pp = d.p || ''; const ts = d.ts || 0;
    const validAccount = (a) => /^[\x21-\x7e]{3,20}$/.test(a) && !/[A-Z|"]/.test(a); const validNick = (x) => x.length > 0 && Buffer.byteLength(x) <= 30 && !/[|"]/.test(x);
    if (n.length !== 16 || h.length !== 64) return;
    if (queued && c !== 'register') return;
    let key;
    if (c === 'register') key = houseKey; else if (users[u]) key = users[u].k; else return;
    if (hmac(key, `${u}|${c}|${ts.toFixed(0)}|${n}|${t}|${k}|${r}|${nick}|${pp}`).toString('hex') !== h) return;
    if (seen.includes(n)) return; seen.push(n);
    const ack = (ok, e) => dev.publish(base + '/ack', JSON.stringify({ n, ok, e }));
    if (Math.abs(Date.now() - ts) > (queued ? 30 * 86400000 : 90000)) return ack(false, '時間對不上');
    const role = users[u] && users[u].r;
    if (['open', 'stop', 'close'].includes(c)) {
      if (role !== 'admin' && role !== 'user') return ack(false, '還在等管理員核准，不能開門');
      if (pinKey && hmac(pinKey, 'pin:' + n).toString('hex') !== pp) return ack(false, '開門密碼不對，請重新輸入');
      pressed.push(`${u}:${c}`); ack(true); addLog(u, c); return pubInfo();
    }
    let newKey = null;
    if (k) { const pad = hmac(key, 'rekey:' + n); newKey = Buffer.from(Buffer.from(k, 'hex').map((x, i) => x ^ pad[i])); }
    if (c === 'register' && newKey) {
      if (!validAccount(u)) return ack(false, '帳號格式不對');
      if (!validNick(nick)) return ack(false, '暱稱格式不對');
      if (users[u]) return ack(false, '這個帳號已經有人用了');
      users[u] = { k: newKey, d: nick, r: Object.keys(users).length === 0 ? 'admin' : 'pending' };
      ack(true); pubV(u); addLog(u, 'reg'); pubInfo();
    } else if (c === 'setkey' && newKey) { users[u].k = newKey; ack(true); pubV(u); addLog(u, 'pw'); pubInfo(); }
    else if (c === 'adduser' && newKey) {
      if (role !== 'admin') return ack(false, '只有管理員可以新增家人');
      if (!validAccount(t)) return ack(false, '帳號格式不對');
      const exists = !!users[t];
      if (!exists && !validNick(nick)) return ack(false, '新帳號要填暱稱');
      users[t] = { k: newKey, d: exists ? (nick || users[t].d) : nick, r: exists ? users[t].r : 'user' };
      ack(true); pubV(t); addLog(u, exists ? 'reset' : 'add', t); pubInfo();
    } else if (c === 'setpin') {
      if (role !== 'admin') return ack(false, '只有管理員可以設定開門密碼');
      pinKey = newKey; ack(true); addLog(u, newKey ? 'pin' : 'nopin'); pubInfo();
    } else if (c === 'setnick') {
      if (!validNick(nick)) return ack(false, '暱稱格式不對');
      users[u].d = nick; ack(true); addLog(u, 'nick', nick); pubInfo();
    } else if (c === 'setrole') {
      if (role !== 'admin') return ack(false, '只有管理員可以改權限');
      if (t === u) return ack(false, '不能改自己的權限');
      users[t].r = r; ack(true); addLog(u, 'role-' + r, t); pubInfo();
    } else if (c === 'deluser') {
      if (role !== 'admin') return ack(false, '只有管理員可以刪除家人');
      if (t === u) return ack(false, '不能刪除自己');
      delete users[t]; ack(true); dev.publish(vTopic(t), '', { retain: true }); addLog(u, 'del', t); pubInfo();
    }
  }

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
  async function step1(p, acct, nick) {
    if (await p.isVisible('#backBtn')) await p.click('#backBtn');
    if (nick !== undefined) await p.fill('#nick', nick);
    await p.fill('#acct', acct); await p.click('#nextBtn');
    await p.waitForFunction(() => !document.getElementById('nextBtn').disabled, null, { timeout: 15000 });
    return p.isVisible('#step2');
  }
  async function login(p, acct, pw) {
    await p.waitForSelector('#login:not(.hidden)');
    if ((await p.textContent('#loginBtn')) !== '登入') await p.click('#modeBtn');
    if (!(await step1(p, acct))) return false;
    await p.fill('#pw', pw); await p.click('#loginBtn');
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

  async function register(p, nick, acct, pw) {
    await p.waitForSelector('#login:not(.hidden)');
    if ((await p.textContent('#loginBtn')) !== '註冊') await p.click('#modeBtn');
    if (!(await step1(p, acct, nick))) return false;
    assert.ok(await p.isVisible('#pw2'));
    assert.ok((await p.textContent('#who')).includes(acct));
    await p.fill('#pw', pw); await p.fill('#pw2', pw); await p.click('#loginBtn');
    await p.waitForFunction(() => !document.getElementById('loginBtn').disabled && document.getElementById('loginMsg').textContent !== '註冊中…', null, { timeout: 15000 });
  }

  // 控制器還沒燒好（不在線上）也能先註冊
  const dad = await phone();
  await dad.click('#modeBtn');
  assert.match(await text(dad, 'regHint'), /最早註冊的人會成為管理員/);
  await register(dad, '爸爸', 'Dad', '8934');
  await dad.waitForSelector('#panel:not(.hidden)');
  await dad.waitForSelector('#queuedBox:not(.hidden)');
  await dad.waitForFunction(() => document.getElementById('statusText').textContent.includes('等家裡控制器連上'), null, { timeout: 10000 });
  assert.ok(!(await text(dad, 'statusText')).includes('離線'));
  await dad.waitForTimeout(50);
  const mom = await phone();
  assert.equal(await register(mom, '冒牌', 'dad', '5555'), false);
  assert.match(await text(mom, 'loginMsg'), /已經有人用了/);
  await register(mom, '媽媽', 'Mom@Home!', '4444');
  await mom.waitForSelector('#queuedBox:not(.hidden)');
  await dad.reload(); await dad.waitForSelector('#queuedBox:not(.hidden)');
  // 控制器還沒上線，換一支手機也能用剛註冊的帳號登入
  const dad2 = await phone();
  await login(dad2, 'dad', '0000');
  assert.match(await text(dad2, 'loginMsg'), /密碼錯誤/);
  await login(dad2, 'DAD', '8934');
  await dad2.waitForSelector('#queuedBox:not(.hidden)');
  console.log('✅ 控制器還沒上線：剛註冊的帳號，換手機也登得進去（密碼錯還是擋）');
  console.log('✅ 控制器還沒上線也能註冊（先送出，畫面不會寫「離線」）');

  await startDevice();
  await dad.waitForSelector('#queuedBox.hidden', { state: 'attached', timeout: 15000 });
  await dad.waitForFunction(() => document.getElementById('me').textContent.includes('爸爸（帳號 dad・管理員）'), null, { timeout: 10000 });
  await mom.waitForFunction(() => document.getElementById('me').textContent.includes('媽媽（帳號 mom@home!・待核准）'), null, { timeout: 10000 });
  assert.equal(users.dad.r, 'admin'); assert.equal(users['mom@home!'].r, 'pending');
  await press(dad, 'open', '開門');
  assert.deepEqual(pressed, ['dad:open']);
  console.log('✅ 控制器一上線自動完成註冊：最早註冊的爸爸是管理員，媽媽待核准');

  // 打錯密碼 / 不存在的名字
  const me = await phone();
  await login(me, 'dad', '0000');
  assert.match(await text(me, 'loginMsg'), /密碼錯誤/);
  assert.equal(await login(me, 'nobody', '1234'), false);
  assert.match(await text(me, 'loginMsg'), /找不到這個帳號/);
  assert.equal(await login(me, '爸爸', '1234'), false);
  assert.match(await text(me, 'loginMsg'), /英文、數字、標點符號/);
  assert.ok(await me.isHidden('#panel'));
  console.log('✅ 打錯密碼、不存在的名字：進不去');

  // 帳號重複不能註冊（第一頁就擋）
  assert.equal(await register(me, '冒牌爸爸', 'dad', '5555'), false);
  assert.match(await text(me, 'loginMsg'), /已經有人用了/);
  // 兩次密碼不一樣
  await step1(me, 'xiaoming', '小明');
  await me.fill('#pw', '1111'); await me.fill('#pw2', '1112'); await me.click('#loginBtn');
  assert.match(await text(me, 'loginMsg'), /不一樣/);
  await me.click('#backBtn');
  console.log('✅ 兩頁式註冊：帳號重複、密碼打兩次不一樣都會擋');

  // 我自己註冊，名字自己取 → 待核准，不能開門
  await me.click('#modeBtn'); await me.click('#modeBtn');
  assert.match(await text(me, 'regHint'), /等管理員核准/);
  await register(me, '小明', 'xiaoming', '1111');
  await me.waitForSelector('#panel:not(.hidden)');
  await me.waitForSelector('#pendingBox:not(.hidden)');
  await me.waitForSelector('.dot.on');
  assert.ok(await me.isDisabled('.btn.open'));
  assert.ok(await me.isHidden('#adminBox'));
  console.log('✅ 第二個人「小明」自己取名註冊 → 待核准，按鈕不能按');


  // 爸爸核准小明
  await dad.click('#adminBox summary');
  await dad.waitForFunction(() => document.getElementById('users').textContent.includes('小明'));
  await dad.selectOption('#users li:has-text("xiaoming") select', 'user');
  await dad.waitForFunction(() => document.getElementById('addMsg').textContent.includes('改成一般'));
  await me.waitForSelector('#pendingBox.hidden', { state: 'attached', timeout: 10000 });
  await me.waitForFunction(() => !document.querySelector('.btn.open').disabled);
  await press(me, 'stop', '停止');
  assert.equal(pressed.at(-1), 'xiaoming:stop');
  assert.ok(await me.isHidden('#adminBox'));
  console.log('✅ 爸爸把小明設為「一般」→ 小明可以開門，但看不到管理功能');

  // 兩支手機都看得到紀錄
  for (const p of [me, dad]) await p.waitForFunction(() => {
    const t = document.getElementById('log').textContent;
    return /小明\s*停止/.test(t) && t.includes('註冊了帳號') && t.includes('把「小明」設為一般');
  });
  console.log('✅ 開門紀錄兩支手機都看得到');

  // 管理員設定開門密碼 → 其他人要輸入開門密碼才能按
  await dad.fill('#newPin', '2468'); await dad.fill('#newPin2', '2468'); await dad.click('#setPinBtn');
  await dad.waitForSelector('#setPinMsg.ok', { timeout: 15000 });
  assert.ok(pinKey);
  await me.waitForSelector('#pinForm:not(.hidden)', { timeout: 10000 });
  assert.ok(await me.isDisabled('.btn.open'));
  await me.fill('#pinIn', '1357'); await me.click('#pinBtn');
  await me.waitForFunction(() => document.getElementById('pinMsg').textContent.includes('不對'));
  assert.ok(await me.isDisabled('.btn.open'));
  await me.fill('#pinIn', '2468'); await me.click('#pinBtn');
  await me.waitForSelector('#pinForm.hidden', { state: 'attached' });
  await me.waitForTimeout(1100);   // 按鈕按完有 1 秒冷卻
  await press(me, 'open', '開門');
  assert.equal(pressed.at(-1), 'xiaoming:open');
  await press(dad, 'stop', '停止');   // 管理員設定時自己的手機已經記住
  assert.equal(pressed.at(-1), 'dad:stop');
  await me.waitForTimeout(1100);
  console.log('✅ 開門密碼由管理員設定，跟個人密碼分開；打錯開門密碼不能按');

  // 紀錄在轉送站上是加密的
  const spy = mqtt.connect(URL); const seenRaw = [];
  await new Promise((r) => spy.on('connect', r));
  spy.subscribe('#'); spy.on('message', (t, m) => seenRaw.push([t, m.toString()]));
  await me.waitForTimeout(500);
  assert.ok(seenRaw.some(([t]) => t.endsWith('/info')));
  assert.ok(!seenRaw.some(([, m]) => m.includes('xiaoming') || m.includes('stop')));
  console.log('✅ 轉送站上看不到名字和紀錄（有加密）');

  // 重播、冒名、假造
  seenRaw.length = 0;
  await me.waitForTimeout(1100);
  await press(me, 'open', '開門');
  await me.waitForTimeout(300);
  const cmdMsg = seenRaw.find(([t]) => t.endsWith('/cmd'));
  const count = pressed.length;
  spy.publish(cmdMsg[0], cmdMsg[1]);
  const fake = JSON.parse(cmdMsg[1]); fake.u = 'dad'; fake.n = 'aaaaaaaaaaaaaaaa'; spy.publish(cmdMsg[0], JSON.stringify(fake));
  const fake2 = JSON.parse(cmdMsg[1]); fake2.c = 'setrole'; fake2.t = 'xiaoming'; fake2.r = 'admin'; fake2.n = 'bbbbbbbbbbbbbbbb'; spy.publish(cmdMsg[0], JSON.stringify(fake2));
  const fake4 = JSON.parse(cmdMsg[1]); fake4.p = ''; fake4.n = 'dddddddddddddddd'; spy.publish(cmdMsg[0], JSON.stringify(fake4));
  const fake3 = JSON.parse(cmdMsg[1]); fake3.c = 'register'; fake3.u = 'badguy'; fake3.d = '壞人'; fake3.n = 'cccccccccccccccc'; spy.publish(cmdMsg[0], JSON.stringify(fake3));
  await me.waitForTimeout(500);
  assert.equal(pressed.length, count); assert.equal(users.xiaoming.r, 'user'); assert.ok(!users.badguy);
  console.log('✅ 重播、冒名、偷改權限、沒暗碼亂註冊：都被擋掉');

  // 小明改密碼
  await me.click('.box summary');
  await me.fill('#newPw', '2222'); await me.fill('#newPw2', '2222'); await me.click('#pwBtn');
  await me.waitForSelector('#pwMsg.ok', { timeout: 15000 });
  await me.waitForTimeout(800);
  assert.ok(await me.isVisible('#panel'));
  await press(me, 'close', '關門');
  assert.equal(pressed.at(-1), 'xiaoming:close');
  const me2 = await phone();
  await login(me2, 'xiaoming', '1111');
  assert.match(await text(me2, 'loginMsg'), /密碼錯誤/);
  await login(me2, 'XiaoMing', '2222');
  await me2.waitForSelector('#panel:not(.hidden)');
  console.log('✅ 小明自己改密碼，不用燒程式；舊密碼不能用、新密碼可以');

  // 小明改暱稱
  await me.fill('#newNick', '明明'); await me.click('#nickBtn');
  await me.waitForSelector('#nickMsg.ok', { timeout: 15000 });
  await dad.waitForFunction(() => document.getElementById('users').textContent.includes('明明') && document.getElementById('log').textContent.includes('暱稱改成「明明」'));
  await me.waitForFunction(() => document.getElementById('me').textContent.includes('明明'));
  console.log('✅ 小明自己改暱稱，爸爸那邊也看得到');

  // 爸爸幫奶奶建帳號
  await dad.fill('#addNick', '奶奶'); await dad.fill('#addName', 'Grandma'); await dad.fill('#addPw', '7777'); await dad.click('#addBtn');
  await dad.waitForFunction(() => document.getElementById('addMsg').textContent.includes('grandma'));
  await dad.waitForFunction(() => document.getElementById('users').textContent.includes('奶奶'));
  assert.equal(users.grandma.d, '奶奶'); assert.equal(users.grandma.r, 'user');
  const gm = await phone(); await login(gm, 'grandma', '7777'); await gm.waitForSelector('#panel:not(.hidden)');
  console.log('✅ 管理員幫家人建帳號（暱稱＋帳號＋密碼）');

  // 爸爸把小明升為管理員 → 小明看得到管理功能
  const xmSel = '#users li:has-text("xiaoming") select';
  await dad.selectOption(xmSel, 'admin');
  await me.waitForSelector('#adminBox:not(.hidden)', { timeout: 10000 });
  console.log('✅ 爸爸把小明設為管理員 → 小明也能管理');
  await dad.selectOption(xmSel, 'user');
  await me.waitForSelector('#adminBox.hidden', { state: 'attached', timeout: 10000 });

  // 爸爸刪掉小明 → 小明的手機自動登出
  await dad.click('#users li:has-text("xiaoming") .del'); await dad.click('#users li:has-text("xiaoming") .del');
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
