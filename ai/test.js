// 自動測試：用假的 Anthropic / OpenAI / Gemini 伺服器，測試自動分類、串流回答、檢舉、限流
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const reportFile = path.join(os.tmpdir(), `duo-ai-reports-${process.pid}.jsonl`);
Object.assign(process.env, {
  PORT: '3899',
  RATE_PER_MIN: '8',
  REPORT_FILE: reportFile,
  TWA_PACKAGE: 'tw.example.duoai',
  TWA_SHA256: 'AA:BB',
  ANTHROPIC_API_KEY: 'test-anthropic',
  ANTHROPIC_BASE_URL: 'http://localhost:3898',
  OPENAI_API_KEY: 'test-openai',
  OPENAI_BASE_URL: 'http://localhost:3897/v1',
  GEMINI_API_KEY: 'test-gemini',
  GEMINI_BASE_URL: 'http://localhost:3896',
});

const seen = { router: [], claude: null, openai: null, gemini: null };
let routerAnswer = 'code';   // 假分類器要回答哪一類（'broken' = 模擬分類器故障）
const sse = (res, events) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write(e);
  res.end();
};
const readJson = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(JSON.parse(b))); });

// 假的 Anthropic：分類器（非串流）+ Claude 回答（串流）
http.createServer(async (req, res) => {
  const body = await readJson(req);
  if (!body.stream) {
    seen.router.push(body);
    if (routerAnswer === 'broken') { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end('{"type":"error","error":{"type":"api_error","message":"x"}}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      id: 'msg_r', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: JSON.stringify({ skill: routerAnswer }) }], usage: { input_tokens: 5, output_tokens: 3 },
    }));
  }
  seen.claude = { headers: req.headers, body };
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  sse(res, [
    ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } }),
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'print(' } }),
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '"hi")' } }),
    ev('content_block_stop', { index: 0 }),
    ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 6 } }),
    ev('message_stop', {}),
  ]);
}).listen(3898).unref();

// 假的 OpenAI（串流）
http.createServer(async (req, res) => {
  seen.openai = { body: await readJson(req) };
  const chunk = (delta, finish = null) =>
    `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'gpt-5', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  sse(res, [chunk({ role: 'assistant', content: '' }), chunk({ content: '抱抱你，' }), chunk({ content: '辛苦了' }), chunk({}, 'stop'), 'data: [DONE]\n\n']);
}).listen(3897).unref();

// 假的 Gemini（串流）
http.createServer(async (req, res) => {
  seen.gemini = { url: req.url, body: await readJson(req) };
  const chunk = (text, finishReason) => `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] }, ...(finishReason ? { finishReason } : {}) }] })}\r\n\r\n`;
  sse(res, [chunk('台北 101 '), chunk('高 508 公尺', 'STOP')]);
}).listen(3896).unref();

const server = require('./server');
const base = 'http://localhost:3899';
const post = (p, body, duo = '1') => fetch(base + p, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Duo': duo },
  body: JSON.stringify(body),
});
const readEvents = async (res) => (await res.text())
  .split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
const textOf = (events) => events.filter((e) => e.t).map((e) => e.t).join('');

async function chat(question, route) {
  routerAnswer = route;
  const res = await post('/api/chat', { messages: [{ role: 'user', content: question }] });
  assert.strictEqual(res.status, 200);
  return readEvents(res);
}

(async () => {
  // 首頁、PWA 檔案、Google Play 驗證檔
  assert.strictEqual((await fetch(base + '/health')).status, 200);
  assert.ok((await (await fetch(base + '/')).text()).includes('三合一 AI'));
  assert.ok((await (await fetch(base + '/privacy')).text()).includes('隱私權政策'));
  assert.strictEqual((await fetch(base + '/manifest.webmanifest')).status, 200);
  assert.strictEqual((await fetch(base + '/sw.js')).status, 200);
  assert.strictEqual((await fetch(base + '/icon-512.png')).status, 200);
  assert.strictEqual((await fetch(base + '/../server.js')).status, 404);
  const links = await (await fetch(base + '/.well-known/assetlinks.json')).json();
  assert.strictEqual(links[0].target.package_name, 'tw.example.duoai');
  assert.deepStrictEqual(await (await fetch(base + '/api/status')).json(), { chat: true, ask: true, code: true });

  // 沒有網頁標頭的請求會被擋
  assert.strictEqual((await post('/api/chat', { messages: [{ role: 'user', content: 'x' }] }, '')).status, 403);

  // 寫程式 → Claude
  let ev = await chat('幫我寫一個 hello world', 'code');
  assert.deepStrictEqual(ev[0], { skill: 'code', label: '寫程式', engine: 'Claude' });
  assert.strictEqual(textOf(ev), 'print("hi")');
  assert.ok(ev.at(-1).done);
  assert.strictEqual(seen.router.at(-1).model, 'claude-haiku-5-5');
  assert.strictEqual(seen.router.at(-1).output_config.format.type, 'json_schema');
  assert.strictEqual(seen.claude.body.model, 'claude-opus-5-5');
  assert.strictEqual(seen.claude.body.fallbacks, 'default');
  assert.ok(String(seen.claude.headers['anthropic-beta']).includes('server-side-fallback-2026-07-01'));
  assert.ok(seen.claude.body.system.includes('程式碼'));

  // 聊天陪伴 → ChatGPT
  ev = await chat('今天好累喔', 'chat');
  assert.strictEqual(ev[0].engine, 'ChatGPT');
  assert.strictEqual(textOf(ev), '抱抱你，辛苦了');
  assert.strictEqual(seen.openai.body.messages[0].role, 'system');
  assert.ok(seen.openai.body.messages[0].content.includes('同理'));

  // 知識問答 → Gemini
  ev = await chat('台北 101 多高？', 'ask');
  assert.strictEqual(ev[0].engine, 'Gemini');
  assert.strictEqual(textOf(ev), '台北 101 高 508 公尺');
  assert.ok(seen.gemini.url.includes('gemini-3.8-flash:streamGenerateContent'));
  assert.deepStrictEqual(seen.gemini.body.contents, [{ role: 'user', parts: [{ text: '台北 101 多高？' }] }]);
  assert.ok(JSON.stringify(seen.gemini.body.systemInstruction).includes('正確'));

  // 分類器故障時，用關鍵字判斷
  ev = await chat('我失戀了好難過', 'broken');
  assert.strictEqual(ev[0].engine, 'ChatGPT');
  ev = await chat('這段 python 報錯怎麼辦', 'broken');
  assert.strictEqual(ev[0].engine, 'Claude');

  // 錯誤的輸入
  assert.strictEqual((await post('/api/chat', { messages: [] })).status, 400);
  assert.strictEqual((await post('/api/chat', { messages: [{ role: 'system', content: 'x' }] })).status, 400);
  assert.strictEqual((await post('/api/chat', { messages: [{ role: 'user', content: 'x'.repeat(20001) }] })).status, 400);

  // 檢舉
  const res = await post('/api/report', { skill: 'chat', reason: '不當內容', text: '某則回答' });
  assert.strictEqual(res.status, 200);
  await new Promise((r) => setTimeout(r, 100));
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8').trim());
  assert.strictEqual(report.skill, 'chat');
  assert.strictEqual(report.text, '某則回答');

  // 限流：每分鐘 8 次（前面已經用了 5 次）
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await post('/api/chat', { messages: [{ role: 'user', content: 'hi' }] })).status);
  assert.deepStrictEqual(codes, [200, 200, 200, 429]);

  fs.unlinkSync(reportFile);
  console.log('✅ 全部測試通過');
  server.close();
  process.exit(0);
})().catch((e) => { console.error('❌', e); process.exit(1); });
