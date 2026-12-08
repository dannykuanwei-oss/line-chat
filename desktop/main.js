'use strict';
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');

/* ============================================================
   視窗
   ============================================================ */
function createWindow() {
  const win = new BrowserWindow({
    width: 860,
    height: 920,
    minWidth: 640,
    minHeight: 600,
    backgroundColor: '#0A121C',
    title: 'VirusShield',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/* ============================================================
   密碼外洩檢查 — 真正的線上 HIBP（k-匿名)
   只送 SHA-1 的前 5 碼,完整密碼不離開本機。
   ============================================================ */
ipcMain.handle('pwned-check', async (_e, password) => {
  if (!password) return { error: '沒有輸入密碼' };
  const sha1 = crypto.createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  const data = await new Promise((resolve) => {
    const req = https.get({
      host: 'api.pwnedpasswords.com',
      path: '/range/' + prefix,
      headers: { 'Add-Padding': 'true', 'User-Agent': 'Guardian-PC' },
      timeout: 12000
    }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return resolve({ error: 'HTTP ' + res.statusCode }); }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => body += c);
      res.on('end', () => resolve({ body }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.on('error', (err) => resolve({ error: err.message }));
  });
  if (data.error) return { online: false, error: data.error };
  let count = 0;
  const lines = data.body.split('\n');
  for (const line of lines) {
    const [suf, cnt] = line.trim().split(':');
    if (suf === suffix) { count = parseInt(cnt, 10) || 0; break; }
  }
  return { online: true, leaked: count > 0, count };
});

/* ============================================================
   檔案掃描 — 掃資料夾裡的勒索/可疑/偽裝檔
   ============================================================ */
ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog({
    title: '選擇要掃描的資料夾',
    properties: ['openDirectory']
  });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

ipcMain.handle('default-folders', async () => {
  const out = [];
  const tryDir = (label, p) => { try { if (p && fs.existsSync(p)) out.push({ label, path: p }); } catch (_) {} };
  tryDir('下載', app.getPath('downloads'));
  tryDir('文件', app.getPath('documents'));
  tryDir('桌面', app.getPath('desktop'));
  return out;
});

// 全面掃描要掃的根目錄:整個使用者資料夾 + 每一顆磁碟
ipcMain.handle('full-scan-roots', async () => {
  const roots = [];
  const add = (p) => { try { if (p && fs.existsSync(p) && !roots.includes(p)) roots.push(p); } catch (_) {} };
  if (process.platform === 'win32') {
    // 每一個磁碟機代號 C:\ D:\ …
    for (let i = 67; i <= 90; i++) { // C..Z
      add(String.fromCharCode(i) + ':\\');
    }
    add(app.getPath('home'));
  } else {
    add(app.getPath('home'));
    add('/Applications');
    add('/Users/Shared');
  }
  return roots;
});

// 已知勒索病毒副檔名(明確的,避免誤判正常檔)
const RANSOM_EXT = new Set(['locked','wncry','wcry','crypted','crypto','cerber','locky','zepto',
  'odin','aesir','thor','zzzzz','micro','encrypted','ezz','exx','ecc','vvv','ccc','abc','xyz',
  'ryk','ryuk','conti','phobos','dharma','wallet','onion','crinf','r5a','xtbl','pzdc','good',
  'lol!','enc','djvu','lockbit','makop','mallox','venus']);
// 勒索通知檔名特徵
const RANSOM_NOTE = [/how[_\s-]*to[_\s-]*decrypt/i, /decrypt[_\s-]*instruction/i, /recover[_\s-]*files?/i,
  /help[_\s-]*decrypt/i, /restore[_\s-]*files?/i, /_readme\.txt$/i, /!!!.*readme/i,
  /your[_\s-]*files.*encrypted/i, /ransom/i, /解密/, /贖金/, /檔案.*加密/];
// 可執行 / 腳本副檔名
const EXEC_EXT = new Set(['exe','scr','bat','cmd','com','pif','vbs','vbe','js','jse','wsf','wsh',
  'ps1','msi','jar','app','command','sh','hta','cpl','msc','reg']);
// 正常就會「看起來很亂(高熵)」的檔,別誤判成加密
const HIGH_ENTROPY_NORMAL = new Set(['zip','rar','7z','gz','bz2','xz','tar','jpg','jpeg','png',
  'gif','webp','mp4','mkv','avi','mov','mp3','aac','ogg','flac','pdf','docx','xlsx','pptx','apk',
  'epub','dmg','iso','woff','woff2','heic','webm','m4a','odt']);
// 看起來像文件、但常被偽裝的「安全」副檔名(雙副檔名攻擊用)
const DOCUMENT_EXT = new Set(['pdf','doc','docx','xls','xlsx','ppt','pptx','txt','jpg','jpeg',
  'png','gif','mp4','mp3','zip','rar']);

function shannonEntropy(buf) {
  if (!buf.length) return 0;
  const freq = new Array(256).fill(0);
  for (let i = 0; i < buf.length; i++) freq[buf[i]]++;
  let e = 0;
  for (let i = 0; i < 256; i++) {
    if (!freq[i]) continue;
    const p = freq[i] / buf.length;
    e -= p * Math.log2(p);
  }
  return e; // 0..8
}

// 用檔頭 magic bytes 粗略判斷真實類型,看看跟副檔名是否不符
function magicMismatch(buf, ext) {
  if (buf.length < 4) return false;
  const hex = buf.slice(0, 8).toString('hex').toUpperCase();
  const starts = (s) => hex.startsWith(s);
  const map = {
    jpg: () => starts('FFD8FF'), jpeg: () => starts('FFD8FF'),
    png: () => starts('89504E47'),
    gif: () => starts('474946'),
    pdf: () => buf.slice(0,5).toString('latin1') === '%PDF-',
    zip: () => starts('504B0304') || starts('504B0506'),
    docx: () => starts('504B0304'), xlsx: () => starts('504B0304'), pptx: () => starts('504B0304'),
    rar: () => starts('526172211A07'),
    mp3: () => starts('494433') || starts('FFFB'),
    mp4: () => buf.slice(4,8).toString('latin1') === 'ftyp'
  };
  const check = map[ext];
  if (!check) return false;       // 沒有規則就不判斷
  return !check();                 // 有規則但檔頭對不上 → 不符
}

function classifyFile(fp) {
  let st;
  try { st = fs.statSync(fp); } catch (_) { return null; }
  if (!st.isFile()) return null;
  const name = path.basename(fp);
  const lower = name.toLowerCase();
  const parts = lower.split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1] : '';
  const prevExt = parts.length > 2 ? parts[parts.length - 2] : '';

  // 勒索通知檔
  for (const re of RANSOM_NOTE) {
    if (re.test(name)) return mk('RANSOM_NOTE', '勒索通知檔', name, fp,
      '這像是勒索病毒留下的「付贖金說明」檔。看到它代表電腦可能已被勒索病毒感染。', st.size);
  }
  // 勒索副檔名
  if (RANSOM_EXT.has(ext)) return mk('ENCRYPTED', '疑似被勒索病毒加密', name, fp,
    '副檔名「.' + ext + '」是已知勒索病毒會加上的。檔案可能已被加密鎖住。', st.size);

  // 雙副檔名偽裝:看似文件,其實是執行檔/腳本
  if (prevExt && DOCUMENT_EXT.has(prevExt) && EXEC_EXT.has(ext)) {
    return mk('DOUBLE_EXT', '雙副檔名偽裝(危險)', name, fp,
      '檔名看起來像「.' + prevExt + '」文件,實際上是可執行檔「.' + ext + '」。這是木馬常見偽裝,別點開。', st.size);
  }
  // 可執行檔(提醒,非一定是病毒)
  if (EXEC_EXT.has(ext)) {
    return mk('EXECUTABLE', '可執行檔 / 腳本', name, fp,
      '這是可執行檔或腳本(.' + ext + ')。若來路不明請勿執行;確定是你要的程式才開。', st.size);
  }

  // 讀檔頭做進一步判斷
  let head = Buffer.alloc(0);
  try {
    const fd = fs.openSync(fp, 'r');
    const b = Buffer.alloc(Math.min(4096, st.size));
    const n = fs.readSync(fd, b, 0, b.length, 0);
    fs.closeSync(fd);
    head = b.slice(0, n);
  } catch (_) { /* 讀不到就跳過內容判斷 */ }

  if (head.length >= 16) {
    const entropy = shannonEntropy(head);
    const mismatch = magicMismatch(head, ext);
    const normalHighEntropy = HIGH_ENTROPY_NORMAL.has(ext);
    // 高熵 + 不是本來就該高熵的格式 → 疑似被加密
    if (entropy > 7.5 && !normalHighEntropy && ext !== '') {
      return mk('ENCRYPTED', '疑似加密 / 內容異常', name, fp,
        '檔案內容亂度極高(像被加密),而「.' + ext + '」正常不該這樣。未必是病毒,但建議確認來源與是否能正常開啟。', st.size);
    }
    // 檔頭與副檔名不符(但沒有高熵)→ 可疑偽裝
    if (mismatch && !normalHighEntropy) {
      return mk('SUSPICIOUS', '副檔名與實際內容不符', name, fp,
        '檔頭顯示它其實不是「.' + ext + '」。可能被改過副檔名偽裝,未必是病毒,開啟前請留意。', st.size);
    }
  }
  return mk('HEALTHY', '正常', name, fp, '', st.size);
}

function mk(category, label, name, filePath, reason, size) {
  return { category, label, name, path: filePath, reason, size };
}

// 全面掃描時跳過的系統 / 快取大目錄(否則掃一整顆碟會卡死又全是雜訊)
const SKIP_DIRS = /^(node_modules|\.git|\$RECYCLE\.BIN|System Volume Information|\.cache|Library|Windows|Windows\.old|\$WinREAgent|Program Files|Program Files \(x86\)|ProgramData|PerfLogs|MSOCache|Recovery|AppData|\.Trash|\.npm|\.gradle|\.m2|proc|sys|dev|run|snap|\.local)$/i;

function runScan(roots, sender, maxFiles) {
  const flagged = [];
  let scanned = 0;
  const counts = { HEALTHY: 0, SUSPICIOUS: 0, ENCRYPTED: 0, RANSOM_NOTE: 0, DOUBLE_EXT: 0, EXECUTABLE: 0 };

  function walk(d, depth) {
    if (scanned >= maxFiles || depth > 14) return;
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const ent of entries) {
      if (scanned >= maxFiles) return;
      const full = path.join(d, ent.name);
      try {
        if (ent.isSymbolicLink()) continue;
        if (ent.isDirectory()) {
          if (SKIP_DIRS.test(ent.name)) continue;
          walk(full, depth + 1);
        } else if (ent.isFile()) {
          const r = classifyFile(full);
          scanned++;
          if (r) {
            counts[r.category] = (counts[r.category] || 0) + 1;
            if (r.category !== 'HEALTHY') flagged.push(r);
          }
          if (scanned % 400 === 0) {
            try { sender.send('scan-progress', { scanned, dir: d }); } catch (_) {}
          }
        }
      } catch (_) { /* 個別檔案出錯就略過 */ }
    }
  }
  for (const root of roots) {
    if (scanned >= maxFiles) break;
    walk(root, 0);
  }

  const rank = { RANSOM_NOTE: 0, ENCRYPTED: 1, DOUBLE_EXT: 2, SUSPICIOUS: 3, EXECUTABLE: 4 };
  flagged.sort((a, b) => (rank[a.category] ?? 9) - (rank[b.category] ?? 9));
  return {
    scanned, counts,
    flagged: flagged.slice(0, 500),
    truncated: flagged.length > 500,
    reachedCap: scanned >= maxFiles
  };
}

ipcMain.handle('scan-folder', async (e, dir) => {
  return runScan([dir], e.sender, 60000);
});

// 全面掃描:整台電腦(所有磁碟 + 使用者資料夾)
ipcMain.handle('full-scan', async (e, roots) => {
  const list = Array.isArray(roots) && roots.length ? roots : [app.getPath('home')];
  return runScan(list, e.sender, 300000);
});
