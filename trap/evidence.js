// 證據保存:把所有東西「完整、原封不動、防竄改」地存下來
//
// evidence/
//   log.jsonl           每一筆事件一行。每行都有 seq(流水號)、prev(上一行的雜湊)、hash(這一行的雜湊)
//                       → 形成「雜湊鏈」:任何一行被改、被刪、被插入、順序被調換,驗證都會失敗
//   raw/<sha256>.bin    原始資料(完整 HTTP 請求原文、POST 內容…),檔名就是內容的 SHA-256
//   sessions/<id>.jsonl 每一條 Telnet / FTP 連線的完整錄影:每一包資料的時間、方向(in=駭客送來 / out=我們回的)、原始位元組
//                       連線結束時,整個錄影檔的 SHA-256 會寫進 log.jsonl,被雜湊鏈保護
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const ZERO = '0'.repeat(64);
const entryHash = (entry) => { const { hash, ...rest } = entry; return sha256(JSON.stringify(rest)); };

function createStore(dir) {
  for (const d of ['', 'raw', 'sessions']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const logFile = path.join(dir, 'log.jsonl');
  const loaded = [];
  let seq = 0;
  let prev = ZERO;
  try {
    for (const line of fs.readFileSync(logFile, 'utf8').split('\n')) {
      if (!line) continue;
      const e = JSON.parse(line);
      loaded.push(e);
      seq = e.seq;
      prev = e.hash;
    }
  } catch (e) { if (e.code !== 'ENOENT') throw new Error('證據紀錄檔讀取失敗,為了不破壞證據,停止啟動:' + e.message); }

  // 寫入一筆事件(同步寫入,確保順序正確、當機也不會掉)
  function append(ev) {
    const entry = { seq: ++seq, time: new Date().toISOString(), ...ev, prev };
    entry.hash = entryHash(entry);
    fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');
    prev = entry.hash;
    return entry;
  }

  // 保存原始資料,回傳 { sha256, size }
  function saveRaw(buf) {
    if (!Buffer.isBuffer(buf)) buf = Buffer.from(String(buf));
    const h = sha256(buf);
    const f = path.join(dir, 'raw', h + '.bin');
    if (!fs.existsSync(f)) fs.writeFileSync(f, buf, { flag: 'wx' });
    return { sha256: h, size: buf.length };
  }

  // 開始錄一條 TCP 連線
  function session(id, meta) {
    const file = path.join(dir, 'sessions', id + '.jsonl');
    const start = Date.now();
    let bytesIn = 0, bytesOut = 0, closed = false;
    fs.writeFileSync(file, JSON.stringify({ t: new Date(start).toISOString(), meta }) + '\n', { flag: 'wx' });
    const write = (dirn, data) => {
      if (closed || data == null) return;
      const b = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
      if (!b.length) return;
      if (dirn === 'in') bytesIn += b.length; else bytesOut += b.length;
      fs.appendFileSync(file, JSON.stringify({ t: new Date().toISOString(), dir: dirn, b64: b.toString('base64') }) + '\n');
    };
    return {
      id,
      in: (d) => write('in', d),
      out: (d) => write('out', d),
      close() {
        if (closed) return null;
        closed = true;
        return { session: id, durationMs: Date.now() - start, bytesIn, bytesOut, transcriptSha256: sha256(fs.readFileSync(file)) };
      },
    };
  }

  return { dir, logFile, loaded, append, saveRaw, session, head: () => ({ seq, hash: prev }) };
}

// 驗證整個證據資料夾:雜湊鏈 + 每個原始檔 + 每個錄影檔
function verify(dir) {
  const problems = [];
  let count = 0, prev = ZERO, expectSeq = 1;
  const refs = [];
  let lines;
  try { lines = fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').split('\n'); } catch (e) { return { ok: false, count: 0, problems: ['找不到 log.jsonl:' + e.message] }; }
  lines.forEach((line, i) => {
    if (!line) { if (i !== lines.length - 1) problems.push(`第 ${i + 1} 行是空白(可能被刪過內容)`); return; }
    let e;
    try { e = JSON.parse(line); } catch { problems.push(`第 ${i + 1} 行不是正確的 JSON`); return; }
    count++;
    if (e.seq !== expectSeq) problems.push(`第 ${i + 1} 行流水號是 ${e.seq},應該是 ${expectSeq}(有紀錄被刪除或插入)`);
    if (e.prev !== prev) problems.push(`第 ${i + 1} 行(seq ${e.seq})跟上一行接不起來(順序被改或前面被刪)`);
    if (entryHash(e) !== e.hash) problems.push(`第 ${i + 1} 行(seq ${e.seq})內容被修改過`);
    expectSeq = (e.seq || expectSeq) + 1;
    prev = e.hash;
    if (e.rawSha256) refs.push([path.join(dir, 'raw', e.rawSha256 + '.bin'), e.rawSha256, e.seq]);
    if (e.transcriptSha256) refs.push([path.join(dir, 'sessions', e.session + '.jsonl'), e.transcriptSha256, e.seq]);
  });
  for (const [f, h, s] of refs) {
    if (!fs.existsSync(f)) problems.push(`seq ${s} 參照的檔案不見了:${path.relative(dir, f)}`);
    else if (sha256(fs.readFileSync(f)) !== h) problems.push(`seq ${s} 參照的檔案被修改過:${path.relative(dir, f)}`);
  }
  return { ok: problems.length === 0, count, files: refs.length, head: prev, problems };
}

// 打包成 .tar.gz(含 SHA256SUMS.txt 和說明),交給警方 / 律師用
function bundle(dir, extra = {}) {
  const files = [];
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const f = path.join(d, n);
      if (fs.statSync(f).isDirectory()) walk(f); else files.push(f);
    }
  };
  walk(dir);
  const entries = files.map((f) => ['evidence/' + path.relative(dir, f).split(path.sep).join('/'), fs.readFileSync(f)]);
  const v = verify(dir);
  const sums = entries.map(([n, b]) => `${sha256(b)}  ${n}`).join('\n') + '\n';
  const readme = [
    '駭客陷阱 證據包',
    `匯出時間:${new Date().toISOString()}`,
    `匯出主機:${extra.host || ''}`,
    `事件筆數:${v.count}`,
    `雜湊鏈最後一筆:${v.head}`,
    `匯出時驗證結果:${v.ok ? '完整,未被竄改' : '有問題:\n  ' + v.problems.join('\n  ')}`,
    '',
    '內容說明:',
    '  evidence/log.jsonl      所有事件,依時間順序。每行的 hash = SHA-256(這一行去掉 hash 欄位後的 JSON),prev = 上一行的 hash',
    '  evidence/raw/           原始資料(HTTP 請求原文等),檔名即 SHA-256',
    '  evidence/sessions/      Telnet / FTP 連線完整錄影,b64 欄位是 base64 編碼的原始位元組,dir=in 為對方送來、out 為本機回應',
    '  SHA256SUMS.txt          每個檔案的 SHA-256,可用 sha256sum -c SHA256SUMS.txt 檢查',
    '',
    '自行驗證:node verify.js <解壓縮後的 evidence 資料夾>',
    '',
  ].join('\n');
  entries.push(['SHA256SUMS.txt', Buffer.from(sums)], ['README.txt', Buffer.from(readme)]);
  const mtime = Math.floor(Date.now() / 1000);
  const parts = entries.map(([name, data]) => tarEntry(name, data, mtime));
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}

function tarEntry(name, data, mtime) {
  const h = Buffer.alloc(512);
  const oct = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
  h.write(name.slice(0, 99), 0);
  h.write(oct(0o644, 8), 100);
  h.write(oct(0, 8), 108);
  h.write(oct(0, 8), 116);
  h.write(oct(data.length, 12), 124);
  h.write(oct(mtime, 12), 136);
  h.write('        ', 148);
  h.write('0', 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([h, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

// 把錄影檔還原成看得懂的文字
function readTranscript(dir, id) {
  if (!/^[\w-]+$/.test(id)) return null;
  let text;
  try { text = fs.readFileSync(path.join(dir, 'sessions', id + '.jsonl'), 'utf8'); } catch { return null; }
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => (r.meta ? { t: r.t, meta: r.meta } : { t: r.t, dir: r.dir, text: Buffer.from(r.b64, 'base64').toString('latin1') }));
}

module.exports = { createStore, verify, bundle, readTranscript, sha256 };
