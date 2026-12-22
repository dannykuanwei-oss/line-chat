// 測試 Email 通知:用假的 Resend 伺服器,確認有紀錄就寄信、信裡有完整紀錄、寄失敗會重試
const assert = require('assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trap-notify-'));
const mails = [];
let failNext = 0;
const fake = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    assert.strictEqual(req.url, '/emails');
    assert.strictEqual(req.headers.authorization, 'Bearer re_test_key');
    if (failNext > 0) { failNext--; res.writeHead(500); return res.end('boom'); }
    mails.push(JSON.parse(b));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"id":"x"}');
  });
}).listen(3889);
process.env.GEO_LOOKUP = '0';
const { start } = require('./server');
const { createMailer, worthNotifying } = require('./notify');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(50); } return false; };

(async () => {
  // 沒設定金鑰或信箱就不寄
  assert.strictEqual(createMailer({ apiKey: '', to: 'a@b.c' }), null);
  assert.strictEqual(createMailer({ apiKey: 'k', to: '' }), null);
  // 只通知真的有人踩到的紀錄
  assert.ok(worthNotifying({ ip: '1.2.3.4', service: 'bait', type: 'bait-opened' }));
  assert.ok(!worthNotifying({ ip: '1.2.3.4', service: 'http', type: 'probe' }));
  assert.ok(!worthNotifying({ service: 'trap', type: 'start' }));

  const trap = start({
    httpPort: 3881, telnetPort: 0, ftpPort: 0, evidenceDir: dir, exportsDir: dir + '-exports', dashPath: '/dash', dashPassword: 'pw', tarpitSeconds: 0, quiet: true, geoLookup: false,
    email: { apiKey: 're_test_key', to: 'me@example.com', apiUrl: 'http://localhost:3889', firstDelayMs: 200, gapMs: 600, retryMs: 300 },
  });
  const base = 'http://localhost:3881';

  // 開機信
  assert.ok(await until(() => mails.length === 1), '應該收到開機信');
  assert.match(mails[0].subject, /陷阱已啟動/);
  assert.deepStrictEqual(mails[0].to, ['me@example.com']);
  assert.match(mails[0].from, /onboarding@resend\.dev/);

  // 路過的掃描(首頁)不寄信
  await fetch(base + '/');
  await sleep(400);
  assert.strictEqual(mails.length, 1);

  // 有人在假登入頁輸入帳密 + 打開誘餌檔案 → 同一封信
  await fetch(base + '/s/w1a2b3c/logo.png?n=' + encodeURIComponent('測試誘餌'));
  await fetch(base + '/admin/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'username=root&password=letmein' });
  assert.ok(await until(() => mails.length === 2), '應該收到通知信');
  const m = mails[1];
  assert.match(m.subject, /^\[陷阱通知\]/);
  assert.match(m.text, /輸入的帳號:root/);
  assert.match(m.text, /輸入的密碼:letmein/);
  assert.match(m.text, /誘餌檔案被打開/);
  const att = JSON.parse(Buffer.from(m.attachments[0].content, 'base64').toString('utf8'));
  assert.strictEqual(m.attachments[0].filename, '陷阱紀錄.json');
  const login = att.events.find((e) => e.type === 'login');
  assert.ok(login && login.hash && trap.events.some((e) => e.seq === login.seq && e.hash === login.hash), '附件要有原本的證據雜湊');
  assert.ok(att.events.some((e) => e.type === 'bait-opened'));
  assert.ok(att.chainHead && att.chainHead.hash);

  // 寄失敗會重試,紀錄不會丟
  failNext = 1;
  await fetch(base + '/.env');
  assert.ok(await until(() => mails.length === 3, 8000), '失敗後應該重試成功');
  assert.ok(JSON.parse(Buffer.from(mails[2].attachments[0].content, 'base64')).events.some((e) => e.path === '/.env'));
  assert.strictEqual(trap.mailer.pending(), 0);

  trap.close();
  fake.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dir + '-exports', { recursive: true, force: true });
  console.log('✅ Email 通知測試通過');
  process.exit(0);
})().catch((e) => { console.error('❌', e); fs.rmSync(dir, { recursive: true, force: true }); process.exit(1); });
