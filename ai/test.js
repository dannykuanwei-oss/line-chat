// 自動測試：用假的 Anthropic / OpenAI 伺服器，測試串流回答、檢舉、驗證與限流
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const reportFile = path.join(os.tmpdir(), `duo-ai-reports-${process.pid}.jsonl`);
Object.assign(process.env, {
  PORT: '3899',
  TWA_PACKAGE: 'tw.example.duoai',
  TWA_SHA256: 'AA:BB',
  RATE_PER_MIN: '5',
  REPORT_FILE: reportFile,
  ANTHROPIC_API_KEY: 'test-anthropic',
  ANTHROPIC_BASE_URL: 'http://localhost:3898',
  OPENAI_API_KEY: 'test-openai',
  OPENAI_BASE_URL: 'http://localhost:3897/v1',
});

const seen = { anthropic: null, openai: null };
const sse = (res, events) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write(e);
  res.end();
};

// 假的 Anthropic Messages API（串流）
http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    seen.anthropic = { url: req.url, headers: req.headers, body: JSON.parse(b) };
    const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    sse(res, [
      ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } }),
      ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '你好，' } }),
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '我是 Claude' } }),
      ev('content_block_stop', { index: 0 }),
      ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 6 } }),
      ev('message_stop', {}),
    ]);
  });
}).listen(3898).unref();

// 假的 OpenAI Chat Completions API（串流）
http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    seen.openai = { url: req.url, body: JSON.parse(b) };
    const chunk = (delta, finish = null) =>
      `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'gpt-5', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    sse(res, [chunk({ role: 'assistant', content: '' }), chunk({ content: '嗨，' }), chunk({ content: '我是 ChatGPT' }), chunk({}, 'stop'), 'data: [DONE]\n\n']);
  });
}).listen(3897).unref();

const server = require('./server');
const base = 'http://localhost:3899';
const post = (p, body, duo = '1') => fetch(base + p, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Duo': duo },
  body: JSON.stringify(body),
});
const readEvents = async (res) => (await res.text())
  .split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));

(async () => {
  const msgs = [{ role: 'user', content: '你是誰？' }];

  assert.strictEqual((await fetch(base + '/health')).status, 200);
  const privacy = await fetch(base + '/privacy');
  assert.ok((await privacy.text()).includes('隱私權政策'));
  assert.deepStrictEqual(await (await fetch(base + '/api/status')).json(), { claude: true, chatgpt: true });

  // 首頁、PWA 檔案、Google Play 驗證檔
  assert.ok((await (await fetch(base + '/')).text()).includes('雙 AI 助理'));
  assert.strictEqual((await fetch(base + '/manifest.webmanifest')).status, 200);
  assert.strictEqual((await fetch(base + '/sw.js')).status, 200);
  assert.strictEqual((await fetch(base + '/icon-512.png')).status, 200);
  assert.strictEqual((await fetch(base + '/../server.js')).status, 404);
  const links = await (await fetch(base + '/.well-known/assetlinks.json')).json();
  assert.strictEqual(links[0].target.package_name, 'tw.example.duoai');
  assert.deepStrictEqual(links[0].target.sha256_cert_fingerprints, ['AA:BB']);

  // 沒有網頁標頭的請求會被擋
  assert.strictEqual((await post('/api/chat', { provider: 'claude', messages: msgs }, '')).status, 403);

  // Claude
  let res = await post('/api/chat', { provider: 'claude', messages: msgs });
  assert.strictEqual(res.status, 200);
  let events = await readEvents(res);
  assert.strictEqual(events.filter((e) => e.t).map((e) => e.t).join(''), '你好，我是 Claude');
  assert.ok(events.at(-1).done);
  assert.strictEqual(seen.anthropic.body.model, 'claude-opus-5-5');
  assert.strictEqual(seen.anthropic.body.fallbacks, 'default');
  assert.ok(String(seen.anthropic.headers['anthropic-beta']).includes('server-side-fallback-2026-07-01'));
  assert.ok(seen.anthropic.body.system.includes('繁體中文'));
  assert.deepStrictEqual(seen.anthropic.body.messages, msgs);

  // ChatGPT
  res = await post('/api/chat', { provider: 'chatgpt', messages: msgs });
  events = await readEvents(res);
  assert.strictEqual(events.filter((e) => e.t).map((e) => e.t).join(''), '嗨，我是 ChatGPT');
  assert.ok(events.at(-1).done);
  assert.strictEqual(seen.openai.body.messages[0].role, 'system');
  assert.deepStrictEqual(seen.openai.body.messages.slice(1), msgs);

  // 錯誤的輸入
  assert.strictEqual((await post('/api/chat', { provider: 'gemini', messages: msgs })).status, 400);
  assert.strictEqual((await post('/api/chat', { provider: 'claude', messages: [] })).status, 400);
  assert.strictEqual((await post('/api/chat', { provider: 'claude', messages: [{ role: 'system', content: 'x' }] })).status, 400);
  assert.strictEqual((await post('/api/chat', { provider: 'claude', messages: [{ role: 'user', content: 'x'.repeat(20001) }] })).status, 400);

  // 檢舉
  res = await post('/api/report', { provider: 'claude', reason: '不當內容', text: '某則回答' });
  assert.strictEqual(res.status, 200);
  await new Promise((r) => setTimeout(r, 100));
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8').trim());
  assert.strictEqual(report.reason, '不當內容');
  assert.strictEqual(report.text, '某則回答');

  // 限流：每分鐘 5 次（前面已經用了 2 次）
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await post('/api/chat', { provider: 'claude', messages: msgs })).status);
  assert.deepStrictEqual(codes, [200, 200, 200, 429]);

  fs.unlinkSync(reportFile);
  console.log('✅ 全部測試通過');
  server.close();
  process.exit(0);
})().catch((e) => { console.error('❌', e); process.exit(1); });
