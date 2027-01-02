// AI 阿嬤接 LINE 官方帳號（文字）與 Twilio 來電（語音）。兩者都叫 granny.js 產生回覆。
// LINE 需要：LINE_CHANNEL_SECRET、LINE_CHANNEL_ACCESS_TOKEN
// 電話需要：Twilio 門號指到 /api/twilio/voice；可設 TWILIO_AUTH_TOKEN 驗證來源、TWILIO_PUBLIC_URL 指定對外網址
// 共用：BOT_PERSONA（granny/grandpa/dad/mom，預設 granny）、BOT_MOOD（chat/deaf/slow/pig，預設 chat）
const crypto = require('crypto');
const { PERSONAS, grannyReply, localLine, readBody } = require('./granny');

const PERSONA = PERSONAS[process.env.BOT_PERSONA] ? process.env.BOT_PERSONA : 'granny';
const MOOD = ['chat', 'deaf', 'slow', 'pig'].includes(process.env.BOT_MOOD) ? process.env.BOT_MOOD : 'chat';
const MAX_TURNS = 16;

// 每個對話對象（LINE 使用者 / 來電）的近期歷史，放記憶體即可，定時清掉舊的
const convos = new Map(); // id -> { msgs:[{who,text}], time }
function history(id, scammerText) {
  const now = Date.now();
  for (const [k, v] of convos) if (now - v.time > 30 * 60000) convos.delete(k);
  const c = convos.get(id) || { msgs: [], time: now };
  c.msgs.push({ who: 'scammer', text: String(scammerText).slice(0, 2000) });
  c.msgs = c.msgs.slice(-MAX_TURNS);
  c.time = now; convos.set(id, c);
  return c;
}
function remember(id, grannyText) {
  const c = convos.get(id); if (c) { c.msgs.push({ who: 'granny', text: grannyText }); c.msgs = c.msgs.slice(-MAX_TURNS); }
}
const toApi = (msgs) => msgs.map((m) => ({ role: m.who === 'scammer' ? 'user' : 'assistant', content: m.text }));

// 產生一句回覆：先試 AI，失敗或沒金鑰就用內建台詞。回傳 { text, ai }
async function replyFor(id, scammerText) {
  const c = history(id, scammerText);
  let text, ai = false;
  try {
    const t = await grannyReply({ persona: PERSONA, mood: MOOD, messages: toApi(c.msgs) });
    if (t) { text = t; ai = true; }
  } catch (e) { /* 到上限或 API 出錯，往下用內建台詞 */ }
  if (!text) text = localLine(PERSONA, MOOD, id);
  remember(id, text);
  return { text, ai };
}

// ---------- LINE 官方帳號 ----------
async function handleLineWebhook(req, res) {
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  const secret = process.env.LINE_CHANNEL_SECRET, token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  let raw;
  try { raw = await readBody(req); } catch { res.writeHead(413); return res.end(); }
  if (!secret || !token) { console.error('LINE 未設定金鑰'); res.writeHead(503); return res.end(); }
  const sig = crypto.createHmac('sha256', secret).update(raw).digest('base64');
  const given = req.headers['x-line-signature'] || '';
  if (given.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(given))) {
    res.writeHead(403); return res.end('bad signature');
  }
  // 先回 200 給 LINE，再非同步處理（LINE 要求快速回應）
  res.writeHead(200); res.end('ok');
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return; }
  for (const ev of body.events || []) {
    if (ev.type !== 'message' || !ev.message || ev.message.type !== 'text' || !ev.replyToken) continue;
    const id = (ev.source && (ev.source.userId || ev.source.groupId || ev.source.roomId)) || ev.replyToken;
    try {
      const { text } = await replyFor('line:' + id, ev.message.text);
      await lineReply(token, ev.replyToken, text);
    } catch (e) { console.error('LINE 回覆失敗', e.message); }
  }
}
async function lineReply(token, replyToken, text) {
  const base = process.env.LINE_API_BASE || 'https://api.line.me';
  const r = await fetch(base + '/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ replyToken, messages: [{ type: 'text', text: text.slice(0, 5000) }] }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error('LINE API ' + r.status);
}

// ---------- Twilio 來電（語音）----------
const xmlEscape = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
function twiml(res, inner) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;
  res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' }); res.end(xml);
}
// 一段：先說話，再用語音辨識聽對方講，結果送回 /api/twilio/gather
function sayAndGather(res, text) {
  twiml(res, `<Gather input="speech" language="zh-TW" speechTimeout="auto" action="/api/twilio/gather" method="POST">`
    + `<Say language="zh-TW">${xmlEscape(text)}</Say></Gather>`
    + `<Redirect method="POST">/api/twilio/gather</Redirect>`); // 對方沒出聲時，再回來繼續
}
function parseForm(buf) {
  const p = new URLSearchParams(buf.toString('utf8')); const o = {};
  for (const [k, v] of p) o[k] = v;
  return o;
}
// Twilio 簽章驗證：base64(HMAC-SHA1(authToken, fullUrl + 依 key 排序後的 key+value 串接))
function twilioOk(req, form) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return true; // 沒設就不驗（方便測試；正式站建議設定）
  const proto = (req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = req.headers['host'];
  const url = process.env.TWILIO_PUBLIC_URL
    ? process.env.TWILIO_PUBLIC_URL.replace(/\/$/, '') + req.url.split('?')[0]
    : `${proto}://${host}${req.url}`;
  const data = url + Object.keys(form).sort().map((k) => k + form[k]).join('');
  const expected = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64');
  const given = req.headers['x-twilio-signature'] || '';
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}
async function handleTwilioVoice(req, res) {
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  let form;
  try { form = parseForm(await readBody(req)); } catch { res.writeHead(413); return res.end(); }
  if (!twilioOk(req, form)) { res.writeHead(403); return res.end('bad signature'); }
  const P = PERSONAS[PERSONA];
  convos.delete('tel:' + form.CallSid); // 新來電，清掉舊歷史
  sayAndGather(res, P.greet);
}
async function handleTwilioGather(req, res) {
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  let form;
  try { form = parseForm(await readBody(req)); } catch { res.writeHead(413); return res.end(); }
  if (!twilioOk(req, form)) { res.writeHead(403); return res.end('bad signature'); }
  const heard = (form.SpeechResult || '').trim();
  const id = 'tel:' + (form.CallSid || 'x');
  if (!heard) return sayAndGather(res, '喂？你還在嗎？我這邊聽不太到，你再講一次啦。');
  const { text } = await replyFor(id, heard);
  sayAndGather(res, text);
}

module.exports = { handleLineWebhook, handleTwilioVoice, handleTwilioGather };
