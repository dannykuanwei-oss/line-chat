// 雙 AI 助理 — 後端伺服器
// 網頁 / Google Play App（TWA 包網頁）--HTTPS--> 這台伺服器 --> Claude / ChatGPT
// API 金鑰只放在伺服器的環境變數，絕對不要放進網頁或 App 裡。
const http = require('http');
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const OpenAI = require('openai');

const PORT = process.env.PORT || 3000;
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const CLAUDE_EFFORT = process.env.CLAUDE_EFFORT || 'medium'; // low | medium | high | xhigh | max
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-5';
const RATE_PER_MIN = Number(process.env.RATE_PER_MIN || 20); // 每個 IP 每分鐘最多幾次提問
// Google Play 上架用（TWA）：App 的套件名稱與簽章指紋，讓 App 全螢幕顯示網頁、不出現網址列
const TWA_PACKAGE = process.env.TWA_PACKAGE || '';
const TWA_SHA256 = process.env.TWA_SHA256 || '';           // 多組用逗號分隔
const REPORT_FILE = process.env.REPORT_FILE || path.join(__dirname, 'reports.jsonl');

const MAX_MESSAGES = 60;
const MAX_CHARS = 20000;

const SYSTEM_PROMPT =
  '你是一個友善、可靠的 AI 助理，在一個手機 App 裡回答使用者。' +
  '除非使用者用其他語言提問，否則一律用繁體中文回答。' +
  '回答要清楚、重點先講；手機螢幕小，避免過長的表格。';

const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
const openai = process.env.OPENAI_API_KEY ? new OpenAI() : null;

if (!anthropic) console.error('⚠️  沒有設定 ANTHROPIC_API_KEY，Claude 無法使用');
if (!openai) console.error('⚠️  沒有設定 OPENAI_API_KEY，ChatGPT 無法使用');

// ---------- 小工具 ----------
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  return (fwd ? String(fwd).split(',')[0] : req.socket.remoteAddress || '').trim();
}

// 簡單的限流：每個 IP 一分鐘內的次數
const hits = new Map();
function allow(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  if (list.length >= RATE_PER_MIN) { hits.set(ip, list); return false; }
  list.push(now);
  hits.set(ip, list);
  return true;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of hits) if (!list.some((t) => now - t < 60_000)) hits.delete(ip);
}, 60_000).unref();

// 檢查 App 傳來的對話內容
function cleanMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) return null;
  const out = [];
  for (const m of messages) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null;
    if (typeof m.content !== 'string' || !m.content.trim() || m.content.length > MAX_CHARS) return null;
    out.push({ role: m.role, content: m.content });
  }
  if (out[0].role !== 'user' || out[out.length - 1].role !== 'user') return null;
  return out;
}

// ---------- 兩家 AI ----------
// 每個函式把文字一段一段交給 onText，結束時回傳（可能是空字串的）提示訊息
async function askClaude(messages, onText, signal) {
  const stream = anthropic.beta.messages.stream(
    {
      model: CLAUDE_MODEL,
      max_tokens: 32000,
      system: SYSTEM_PROMPT,
      output_config: { effort: CLAUDE_EFFORT },
      // 被安全機制拒答時，自動改用其他模型接手
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages,
    },
    { signal },
  );
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      onText(event.delta.text);
    }
  }
  const final = await stream.finalMessage();
  if (final.stop_reason === 'refusal') return '（Claude 無法回答這個問題）';
  if (final.stop_reason === 'max_tokens') return '（回答太長，已被截斷）';
  return '';
}

async function askChatGPT(messages, onText, signal) {
  const stream = await openai.chat.completions.create(
    {
      model: OPENAI_MODEL,
      stream: true,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
    },
    { signal },
  );
  let finish = '';
  for await (const chunk of stream) {
    const choice = chunk.choices && chunk.choices[0];
    if (!choice) continue;
    if (choice.delta && choice.delta.content) onText(choice.delta.content);
    if (choice.finish_reason) finish = choice.finish_reason;
  }
  if (finish === 'content_filter') return '（ChatGPT 無法回答這個問題）';
  if (finish === 'length') return '（回答太長，已被截斷）';
  return '';
}

const PROVIDERS = {
  claude: { name: 'Claude', ready: () => !!anthropic, ask: askClaude },
  chatgpt: { name: 'ChatGPT', ready: () => !!openai, ask: askChatGPT },
};

// ---------- API ----------
async function handleChat(req, res) {
  let body;
  try { body = await readBody(req); } catch { return sendJson(res, 400, { error: '資料格式錯誤' }); }

  const provider = PROVIDERS[body.provider];
  if (!provider) return sendJson(res, 400, { error: '不支援的 AI' });
  if (!provider.ready()) return sendJson(res, 503, { error: `${provider.name} 尚未設定` });
  const messages = cleanMessages(body.messages);
  if (!messages) return sendJson(res, 400, { error: '訊息內容不正確' });
  if (!allow(clientIp(req))) return sendJson(res, 429, { error: '問太快了，請稍等一分鐘' });

  // 用 Server-Sent Events 一段一段把答案傳回 App
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);

  const abort = new AbortController();
  res.on('close', () => abort.abort());

  try {
    const note = await provider.ask(messages, (t) => send({ t }), abort.signal);
    if (note) send({ note });
    send({ done: true });
  } catch (err) {
    if (!abort.signal.aborted) {
      console.error(`[${body.provider}]`, err && err.status, err && err.message);
      send({ error: friendlyError(err) });
    }
  }
  res.end();
}

function friendlyError(err) {
  const status = err && err.status;
  if (status === 429) return 'AI 目前太忙，請稍後再試';
  if (status === 401 || status === 403) return '伺服器的 AI 金鑰有問題';
  if (status >= 500) return 'AI 服務暫時無法使用';
  return '發生錯誤，請再試一次';
}

// Google Play 生成式 AI 政策：使用者要能在 App 內檢舉不當的 AI 回答
async function handleReport(req, res) {
  let body;
  try { body = await readBody(req, 100_000); } catch { return sendJson(res, 400, { error: '資料格式錯誤' }); }
  const text = typeof body.text === 'string' ? body.text.slice(0, 10000) : '';
  if (!text) return sendJson(res, 400, { error: '缺少內容' });
  const entry = {
    at: new Date().toISOString(),
    provider: PROVIDERS[body.provider] ? body.provider : 'unknown',
    reason: typeof body.reason === 'string' ? body.reason.slice(0, 500) : '',
    text,
  };
  fs.appendFile(REPORT_FILE, JSON.stringify(entry) + '\n', (e) => e && console.error('report', e.message));
  console.log('🚩 收到檢舉', entry.provider, entry.reason);
  sendJson(res, 200, { ok: true });
}

const PUBLIC_DIR = path.join(__dirname, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
};

function serveStatic(pathname, res) {
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/privacy') pathname = '/privacy.html';
  const file = path.join(PUBLIC_DIR, path.normalize(pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return false;
  let data;
  try { data = fs.readFileSync(file); } catch { return false; }
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': pathname === '/sw.js' || pathname.endsWith('.html') ? 'no-cache' : 'public, max-age=3600',
  });
  res.end(data);
  return true;
}

function assetLinks() {
  if (!TWA_PACKAGE || !TWA_SHA256) return [];
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: TWA_PACKAGE,
      sha256_cert_fingerprints: TWA_SHA256.split(',').map((s) => s.trim()).filter(Boolean),
    },
  }];
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { ok: true });
    if (req.method === 'GET' && url.pathname === '/.well-known/assetlinks.json') return sendJson(res, 200, assetLinks());
    if (req.method === 'GET' && url.pathname === '/api/status') {
      return sendJson(res, 200, { claude: !!anthropic, chatgpt: !!openai });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      // 只接受自己網頁送來的請求（別的網站無法偷偷加這個標頭）
      if (req.headers['x-duo'] !== '1') return sendJson(res, 403, { error: 'forbidden' });
      if (url.pathname === '/api/chat') return await handleChat(req, res);
      if (url.pathname === '/api/report') return await handleReport(req, res);
    }
    if (req.method === 'GET' && serveStatic(url.pathname, res)) return;
    sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: '伺服器錯誤' });
    else res.end();
  }
});

server.listen(PORT, () => console.log(`🤖 雙 AI 助理伺服器 http://localhost:${PORT}`));
module.exports = server;
