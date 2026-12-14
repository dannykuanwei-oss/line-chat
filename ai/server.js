// 三合一 AI 助理 — 後端伺服器
// 一個 AI、三種專長：聊天陪伴交給 ChatGPT、知識問答交給 Gemini、寫程式交給 Claude，自動判斷
// 網頁 / Google Play App（TWA 包網頁）--HTTPS--> 這台伺服器 --> ChatGPT / Gemini / Claude
// API 金鑰只放在伺服器的環境變數，絕對不要放進網頁或 App 裡。
const http = require('http');
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const OpenAI = require('openai');
const { GoogleGenAI } = require('@google/genai');

const PORT = process.env.PORT || 3000;
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const CLAUDE_EFFORT = process.env.CLAUDE_EFFORT || 'medium'; // low | medium | high | xhigh | max
const ROUTER_MODEL = process.env.ROUTER_MODEL || 'claude-haiku-5-5'; // 判斷要交給誰的小模型（便宜、快）
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-5';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const RATE_PER_MIN = Number(process.env.RATE_PER_MIN || 20); // 每個 IP 每分鐘最多幾次提問
// Google Play 上架用（TWA）：App 的套件名稱與簽章指紋，讓 App 全螢幕顯示網頁、不出現網址列
const TWA_PACKAGE = process.env.TWA_PACKAGE || '';
const TWA_SHA256 = process.env.TWA_SHA256 || '';           // 多組用逗號分隔
const REPORT_FILE = process.env.REPORT_FILE || path.join(__dirname, 'reports.jsonl');

const MAX_MESSAGES = 60;
const MAX_CHARS = 20000;

const BASE_PROMPT =
  '你是「三合一 AI 助理」，一個在手機 App 裡陪伴使用者、回答問題、幫忙寫程式的 AI。' +
  '除非使用者用其他語言，否則一律用繁體中文回答。手機螢幕小，重點先講，避免過寬的表格。';

const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
const openai = process.env.OPENAI_API_KEY ? new OpenAI() : null;
const gemini = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    ...(process.env.GEMINI_BASE_URL ? { httpOptions: { baseUrl: process.env.GEMINI_BASE_URL } } : {}),
  })
  : null;

if (!anthropic) console.error('⚠️  沒有設定 ANTHROPIC_API_KEY，寫程式（Claude）與自動分類無法使用');
if (!openai) console.error('⚠️  沒有設定 OPENAI_API_KEY，聊天陪伴（ChatGPT）無法使用');
if (!gemini) console.error('⚠️  沒有設定 GEMINI_API_KEY，知識問答（Gemini）無法使用');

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

// 檢查網頁傳來的對話內容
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

// ---------- 三個專長 ----------
// 每個函式把文字一段一段交給 onText，結束時回傳（可能是空字串的）提示訊息
async function askClaude(messages, system, onText, signal) {
  const stream = anthropic.beta.messages.stream(
    {
      model: CLAUDE_MODEL,
      max_tokens: 32000,
      system,
      output_config: { effort: CLAUDE_EFFORT },
      // 被安全機制拒答時，自動改用其他模型接手
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages,
    },
    { signal },
  );
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') onText(event.delta.text);
  }
  const final = await stream.finalMessage();
  if (final.stop_reason === 'refusal') return '（無法回答這個問題）';
  if (final.stop_reason === 'max_tokens') return '（回答太長，已被截斷）';
  return '';
}

async function askChatGPT(messages, system, onText, signal) {
  const stream = await openai.chat.completions.create(
    { model: OPENAI_MODEL, stream: true, messages: [{ role: 'system', content: system }, ...messages] },
    { signal },
  );
  let finish = '';
  for await (const chunk of stream) {
    const choice = chunk.choices && chunk.choices[0];
    if (!choice) continue;
    if (choice.delta && choice.delta.content) onText(choice.delta.content);
    if (choice.finish_reason) finish = choice.finish_reason;
  }
  if (finish === 'content_filter') return '（無法回答這個問題）';
  if (finish === 'length') return '（回答太長，已被截斷）';
  return '';
}

async function askGemini(messages, system, onText, signal) {
  const stream = await gemini.models.generateContentStream({
    model: GEMINI_MODEL,
    contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    config: { systemInstruction: system, abortSignal: signal },
  });
  let finish = '';
  for await (const chunk of stream) {
    if (chunk.text) onText(chunk.text);
    const reason = chunk.candidates && chunk.candidates[0] && chunk.candidates[0].finishReason;
    if (reason) finish = reason;
  }
  if (finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT') return '（無法回答這個問題）';
  if (finish === 'MAX_TOKENS') return '（回答太長，已被截斷）';
  return '';
}

// 三種專長：誰負責、怎麼回答
const SKILLS = {
  chat: {
    label: '聊天陪伴', engine: 'ChatGPT', ready: () => !!openai, ask: askChatGPT,
    prompt: '現在使用者想聊天或抒發心情。請像溫暖、真誠的好朋友一樣回應：先同理對方的感受，再給予鼓勵或溫和的建議。' +
      '語氣自然口語，不說教、不長篇大論。如果對方提到想傷害自己或他人，溫柔地建議對方撥打 1925（安心專線）或 110 / 119 尋求協助。',
  },
  ask: {
    label: '知識問答', engine: 'Gemini', ready: () => !!gemini, ask: askGemini,
    prompt: '現在使用者在問問題或查資料。請給出正確、有條理的答案：先一句話直接回答，再補充重點說明。' +
      '不確定的事情要說明不確定，不要編造。',
  },
  code: {
    label: '寫程式', engine: 'Claude', ready: () => !!anthropic, ask: askClaude,
    prompt: '現在使用者需要寫程式或處理技術問題。請給出可以直接執行的完整程式碼（用 ``` 標明語言），' +
      '並用簡短的文字說明怎麼使用、重點在哪裡。',
  },
};

// ---------- 自動分類：這句話該交給誰 ----------
const CODE_HINT = /```|程式|代碼|代码|code|coding|bug|debug|報錯|報錯|錯誤訊息|error|exception|function|函式|函數|python|javascript|typescript|java\b|kotlin|swift|c\+\+|c#|html|css|sql|api|git|npm|react|vue|node|linux|指令|腳本|script|正則|regex|演算法|algorithm|編譯|部署/i;
const CHAT_HINT = /難過|傷心|好累|好煩|心情|壓力|焦慮|孤單|寂寞|失戀|分手|想哭|哭了|不開心|開心|生氣|委屈|鬱悶|憂鬱|崩潰|無聊|陪我|聊聊|聊天|安慰|加油|謝謝你|晚安|早安|你好|嗨|哈囉|喜歡你|愛你|好想/;

// 分類模型掛掉時的備案：看關鍵字
function guessSkill(text) {
  if (CODE_HINT.test(text)) return 'code';
  if (CHAT_HINT.test(text)) return 'chat';
  return 'ask';
}

const ROUTER_PROMPT =
  '你是分類器。根據使用者最新的一句話（必要時參考前文），決定交給哪一種專長處理：\n' +
  '- code：寫程式、改程式、除錯、技術指令、軟體開發相關\n' +
  '- chat：聊天、打招呼、抒發心情、需要安慰鼓勵、閒聊陪伴\n' +
  '- ask：問知識、查資料、請教問題、翻譯、生活建議、其他所有情況\n' +
  '追問時延續前文的主題（例如前面在寫程式，「改成 Python」仍然是 code）。';

async function chooseSkill(messages, signal) {
  const fallback = guessSkill(messages[messages.length - 1].content);
  if (!anthropic) return fallback;
  // 只給最近幾則、每則截短，分類又快又便宜
  const context = messages.slice(-5, -1).map((m) => `${m.role === 'user' ? '使用者' : 'AI'}：${m.content.slice(0, 600)}`).join('\n\n');
  const latest = messages[messages.length - 1].content.slice(0, 2000);
  const recent = (context ? `【前文】\n${context}\n\n` : '') + `【最新一句】\n${latest}`;
  try {
    const res = await anthropic.messages.create(
      {
        model: ROUTER_MODEL,
        max_tokens: 1024,
        system: ROUTER_PROMPT,
        output_config: {
          effort: 'low',
          format: {
            type: 'json_schema',
            schema: {
              type: 'object',
              properties: { skill: { type: 'string', enum: ['code', 'chat', 'ask'] } },
              required: ['skill'],
              additionalProperties: false,
            },
          },
        },
        messages: [{ role: 'user', content: recent }],
      },
      { signal, timeout: 15_000, maxRetries: 1 },
    );
    if (res.stop_reason !== 'end_turn') return fallback;
    const block = res.content.find((b) => b.type === 'text');
    const skill = block && JSON.parse(block.text).skill;
    return SKILLS[skill] ? skill : fallback;
  } catch (err) {
    if (signal.aborted) throw err;
    console.error('[router]', err && err.status, err && err.message);
    return fallback;
  }
}

// ---------- API ----------
async function handleChat(req, res) {
  let body;
  try { body = await readBody(req); } catch { return sendJson(res, 400, { error: '資料格式錯誤' }); }

  const messages = cleanMessages(body.messages);
  if (!messages) return sendJson(res, 400, { error: '訊息內容不正確' });
  if (!Object.values(SKILLS).some((s) => s.ready())) return sendJson(res, 503, { error: 'AI 尚未設定' });
  if (!allow(clientIp(req))) return sendJson(res, 429, { error: '問太快了，請稍等一分鐘' });

  // 用 Server-Sent Events 一段一段把答案傳回網頁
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
    let key = await chooseSkill(messages, abort.signal);
    // 負責的 AI 沒設定金鑰時，交給其他有設定的
    if (!SKILLS[key].ready()) key = ['ask', 'chat', 'code'].find((k) => SKILLS[k].ready());
    const skill = SKILLS[key];
    send({ skill: key, label: skill.label, engine: skill.engine });
    const note = await skill.ask(messages, `${BASE_PROMPT}\n\n${skill.prompt}`, (t) => send({ t }), abort.signal);
    if (note) send({ note });
    send({ done: true });
  } catch (err) {
    if (!abort.signal.aborted) {
      console.error('[chat]', err && err.status, err && err.message);
      send({ error: friendlyError(err) });
    }
  }
  res.end();
}

function friendlyError(err) {
  const status = err && (err.status || err.code);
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
    skill: SKILLS[body.skill] ? body.skill : 'unknown',
    reason: typeof body.reason === 'string' ? body.reason.slice(0, 500) : '',
    text,
  };
  fs.appendFile(REPORT_FILE, JSON.stringify(entry) + '\n', (e) => e && console.error('report', e.message));
  console.log('🚩 收到檢舉', entry.skill, entry.reason);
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
      return sendJson(res, 200, Object.fromEntries(Object.entries(SKILLS).map(([k, v]) => [k, v.ready()])));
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

server.listen(PORT, () => console.log(`🤖 三合一 AI 助理伺服器 http://localhost:${PORT}`));
module.exports = server;
