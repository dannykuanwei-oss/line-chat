'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const { execFile } = require('child_process');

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

/* ============================================================
   勒索病毒家族 + 免費解藥(「解藥」)資料庫 — 與手機版一致
   辨識是哪一隻勒索病毒,再指向官方/資安社群釋出的免費解密工具。
   ⚠️ 沒有工具能破解所有勒索病毒;只有設計有瑕疵的才有免費解藥。
   ============================================================ */
const NO_MORE_RANSOM = 'https://www.nomoreransom.org/';
const NMR_TOOLS = 'https://www.nomoreransom.org/en/decryption-tools.html';
const NMR_SHERIFF = 'https://www.nomoreransom.org/crypto-sheriff.php';
const EMSISOFT_DJVU = 'https://www.emsisoft.com/en/ransomware-decryption/stop-djvu/';

const RANSOM_BY_EXT = {
  wncry: 'WannaCry', wcry: 'WannaCry',
  locky: 'Locky', zepto: 'Locky', odin: 'Locky',
  vvv: 'TeslaCrypt', ecc: 'TeslaCrypt', ezz: 'TeslaCrypt', micro: 'TeslaCrypt',
  cerber: 'Cerber',
  djvu: 'STOP/Djvu', stop: 'STOP/Djvu',
  phobos: 'Phobos', ryk: 'Ryuk', ryuk: 'Ryuk',
  crab: 'GandCrab', sage: 'Sage',
  lockbit: 'LockBit', makop: 'Makop', mallox: 'Mallox', venus: 'Venus',
  conti: 'Conti', dharma: 'Dharma'
};

const RANSOM_FAMILIES = {
  'WannaCry': { name: 'WannaCry', decryptorAvailable: true, note: '部分情況可用 wanakiwi/wannakey 從記憶體搶救金鑰(需未重開機)。', url: NMR_TOOLS },
  'TeslaCrypt': { name: 'TeslaCrypt', decryptorAvailable: true, note: '作者已公開主金鑰,有免費官方解密工具可完整還原。', url: NMR_TOOLS },
  'GandCrab': { name: 'GandCrab', decryptorAvailable: true, note: 'No More Ransom 提供多版本免費解密工具。', url: NMR_TOOLS },
  'STOP/Djvu': { name: 'STOP/Djvu', decryptorAvailable: true, note: '離線金鑰加密的檔案可用 Emsisoft 解密工具還原(線上金鑰則不行)。', url: EMSISOFT_DJVU },
  'Sage': { name: 'Sage', decryptorAvailable: true, note: 'No More Ransom 提供 Sage 的免費解密工具。', url: NMR_TOOLS },
  'Locky': { name: 'Locky', decryptorAvailable: false, note: '加密嚴謹,目前沒有免費解密工具,只能靠乾淨備份還原。', url: NMR_SHERIFF },
  'Cerber': { name: 'Cerber', decryptorAvailable: false, note: '新版無已知弱點,無法破解,只能靠備份還原。', url: NMR_SHERIFF },
  'Phobos': { name: 'Phobos', decryptorAvailable: false, note: '無已知通用解法,只能靠備份還原。', url: NMR_SHERIFF },
  'Ryuk': { name: 'Ryuk', decryptorAvailable: false, note: '針對性攻擊、加密嚴謹,無免費解法。', url: NMR_SHERIFF },
  'LockBit': { name: 'LockBit', decryptorAvailable: false, note: '加密嚴謹,無通用免費解法,只能靠備份還原。', url: NMR_SHERIFF },
  'Makop': { name: 'Makop', decryptorAvailable: false, note: '無已知通用解法,只能靠備份還原。', url: NMR_SHERIFF },
  'Mallox': { name: 'Mallox', decryptorAvailable: false, note: '無已知通用解法,只能靠備份還原。', url: NMR_SHERIFF },
  'Venus': { name: 'Venus', decryptorAvailable: false, note: '無已知通用解法,只能靠備份還原。', url: NMR_SHERIFF },
  'Conti': { name: 'Conti', decryptorAvailable: false, note: '無已知通用解法,只能靠備份還原。', url: NMR_SHERIFF },
  'Dharma': { name: 'Dharma', decryptorAvailable: false, note: '無已知通用解法,只能靠備份還原。', url: NMR_SHERIFF }
};

const RANSOM_UNKNOWN = {
  name: '未知家族', decryptorAvailable: false,
  note: '無法辨識家族。建議用 No More Ransom 的 Crypto Sheriff 上傳樣本比對,並保留檔案等待未來可能釋出的解密工具。',
  url: NMR_SHERIFF
};

function identifyFamily(flagged) {
  if (!Array.isArray(flagged)) return RANSOM_UNKNOWN;
  for (const r of flagged) {
    const nm = (r && r.name ? String(r.name) : '').toLowerCase();
    const ext = nm.includes('.') ? nm.slice(nm.lastIndexOf('.') + 1) : '';
    if (RANSOM_BY_EXT[ext]) return RANSOM_FAMILIES[RANSOM_BY_EXT[ext]] || RANSOM_UNKNOWN;
  }
  for (const r of flagged) {
    if (r && r.category === 'RANSOM_NOTE' && String(r.name).toLowerCase().includes('_readme')) {
      return RANSOM_FAMILIES['STOP/Djvu'];
    }
  }
  return RANSOM_UNKNOWN;
}

function lookupFamily(input) {
  const q = String(input || '').trim().toLowerCase().replace(/^[.*\s]+/, '');
  if (!q) return null;
  const ext = q.includes('.') ? q.slice(q.lastIndexOf('.') + 1) : q;
  if (RANSOM_BY_EXT[ext]) return RANSOM_FAMILIES[RANSOM_BY_EXT[ext]];
  if (RANSOM_BY_EXT[q]) return RANSOM_FAMILIES[RANSOM_BY_EXT[q]];
  if (q.includes('_readme')) return RANSOM_FAMILIES['STOP/Djvu'];
  for (const key of Object.keys(RANSOM_FAMILIES)) {
    const nl = key.toLowerCase();
    if (q === nl || q.includes(nl) || nl.includes(q)) return RANSOM_FAMILIES[key];
  }
  return null;
}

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

// 有 magic-byte 規則可驗證的副檔名(結構化檔:圖片/文件/壓縮)
const MAGIC_KNOWN = new Set(['jpg', 'jpeg', 'png', 'gif', 'pdf', 'zip', 'docx', 'xlsx', 'pptx', 'rar', 'mp3', 'mp4']);

// 高風險位置:下載 / 暫存 / 桌面。放在這些地方的執行檔才提醒,
// 避免把 Program Files 等正常位置成千上萬個程式與腳本全部誤判成病毒。
function inRiskyLocation(fp) {
  const p = String(fp).toLowerCase().replace(/\\/g, '/');
  return /\/(downloads?|temp|tmp|desktop|appdata\/local\/temp)\//.test(p);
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

  // 1) 勒索通知檔(特徵明確)
  for (const re of RANSOM_NOTE) {
    if (re.test(name)) return mk('RANSOM_NOTE', '勒索通知檔', name, fp,
      '這像是勒索病毒留下的「付贖金說明」檔。看到它代表電腦可能已被勒索病毒感染。', st.size);
  }
  // 2) 已知勒索病毒副檔名(特徵明確)
  if (RANSOM_EXT.has(ext)) return mk('ENCRYPTED', '疑似被勒索病毒加密', name, fp,
    '副檔名「.' + ext + '」是已知勒索病毒會加上的。檔案可能已被加密鎖住。', st.size);

  // 3) 雙副檔名偽裝:看似文件,其實是執行檔/腳本 —— 真正危險,一律標記
  if (prevExt && DOCUMENT_EXT.has(prevExt) && EXEC_EXT.has(ext)) {
    return mk('DOUBLE_EXT', '雙副檔名偽裝(危險)', name, fp,
      '檔名看起來像「.' + prevExt + '」文件,實際上是可執行檔「.' + ext + '」。這是木馬常見偽裝,別點開。', st.size);
  }
  // 4) 可執行檔/腳本:只有在「下載 / 暫存 / 桌面」等高風險位置才提醒。
  //    正常安裝位置(Program Files…)的程式不報,避免大量誤判。
  if (EXEC_EXT.has(ext)) {
    if (inRiskyLocation(fp)) {
      return mk('EXECUTABLE', '下載區的執行檔 / 腳本', name, fp,
        '在下載/暫存/桌面發現可執行檔(.' + ext + ')。若不是你自己下載要用的程式,請勿執行。', st.size);
    }
    return mk('HEALTHY', '', name, fp, '', st.size);
  }

  // 5) 讀檔頭做內容判斷
  let head = Buffer.alloc(0);
  try {
    const fd = fs.openSync(fp, 'r');
    const b = Buffer.alloc(Math.min(4096, st.size));
    const n = fs.readSync(fd, b, 0, b.length, 0);
    fs.closeSync(fd);
    head = b.slice(0, n);
  } catch (_) { /* 讀不到就跳過內容判斷 */ }

  if (head.length >= 32) {
    const entropy = shannonEntropy(head);
    const normalHighEntropy = HIGH_ENTROPY_NORMAL.has(ext);
    const known = MAGIC_KNOWN.has(ext);
    const mismatch = known && magicMismatch(head, ext);
    // 結構化檔(圖片/文件)內容卻是高亂度亂碼 → 典型被加密特徵
    if (mismatch && entropy >= 7.9) {
      return mk('ENCRYPTED', '疑似加密 / 內容異常', name, fp,
        '自稱 .' + ext + ' 但內容是高亂度亂碼,符合被加密的特徵(也可能是檔案損毀)。', st.size);
    }
    // 結構化檔內容不符但非高亂度 → 多半是改名/損毀,未必是病毒
    if (mismatch) {
      return mk('SUSPICIOUS', '副檔名與內容不符', name, fp,
        '檔頭顯示它其實不是「.' + ext + '」,可能被改過副檔名或檔案損毀(未必是病毒)。', st.size);
    }
    // 未知副檔名、亂度極高、又不是本來就該高亂度的壓縮/影音 → 提醒但說明未必是病毒
    if (!normalHighEntropy && !known && ext !== '' && entropy >= 7.95) {
      return mk('SUSPICIOUS', '內容幾乎完全隨機', name, fp,
        '內容亂度極高(壓縮檔或加密檔都會這樣)。你認得這個檔就沒關係,不認得才需留意。', st.size);
    }
  }
  return mk('HEALTHY', '', name, fp, '', st.size);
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
  const hasRansom = (counts.ENCRYPTED || 0) > 0 || (counts.RANSOM_NOTE || 0) > 0;
  return {
    scanned, counts,
    flagged: flagged.slice(0, 500),
    truncated: flagged.length > 500,
    reachedCap: scanned >= maxFiles,
    family: hasRansom ? identifyFamily(flagged) : null
  };
}

ipcMain.handle('scan-folder', async (e, dir) => {
  return runScan([dir], e.sender, 60000);
});

/* ============================================================
   應用程式掃描 — 檢查「開機自動啟動項」與使用者區的可疑執行檔
   重點:正常程式裝在 Program Files;躲在 AppData/Temp/Downloads
   又會開機自動啟動的,風險高。
   ============================================================ */
function regQuery(hive) {
  return new Promise((resolve) => {
    execFile('reg', ['query', hive], { timeout: 8000, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) return resolve([]);
      const out = [];
      stdout.split(/\r?\n/).forEach((line) => {
        // 格式:    名稱    REG_SZ    值
        const m = line.match(/^\s+(.+?)\s+REG_[A-Z_]+\s+(.+)$/);
        if (m) out.push({ name: m[1].trim(), command: m[2].trim() });
      });
      resolve(out);
    });
  });
}

function autorunSuspect(cmd) {
  const c = (cmd || '').toLowerCase();
  const reasons = [];
  if (/\\appdata\\|\\temp\\|\\tmp\\|\\downloads\\|\\公用\\|\\users\\public\\/i.test(c))
    reasons.push('從使用者暫存/下載區自動啟動(正常程式通常在 Program Files)');
  if (/\.(bat|cmd|vbs|js|jse|ps1|scr|hta|wsf|pif|com)(\b|"|\s|$)/i.test(c))
    reasons.push('自動執行的是腳本/非常規執行檔');
  if (/-enc|encodedcommand|-w hidden|-windowstyle hidden|frombase64|iex |invoke-expression|downloadstring|mshta|rundll32 javascript/i.test(c))
    reasons.push('含隱藏視窗 / 編碼指令 / 遠端下載執行等可疑參數');
  if (/[a-z0-9]{16,}\.exe/i.test(c))
    reasons.push('執行檔名是一長串亂碼(惡意程式常見)');
  return reasons;
}

function listDir(d) { try { return fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return []; } }

ipcMain.handle('app-scan', async () => {
  const items = [];          // 開機自動啟動項
  const flaggedFiles = [];   // 使用者區可疑檔
  const push = (location, name, command, remove) => {
    const reasons = autorunSuspect(command);
    items.push({ location, name, command, suspicious: reasons.length > 0, reasons, remove });
  };

  if (process.platform === 'win32') {
    const RUN = [
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
      'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce',
      'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce'
    ];
    for (const hive of RUN) {
      const rows = await regQuery(hive);
      rows.forEach((r) => push(
        '登錄檔 Run (' + (hive.startsWith('HKCU') ? '目前使用者' : '本機') + ')',
        r.name, r.command,
        { type: 'reg', hive, valueName: r.name, admin: hive.startsWith('HKLM') }
      ));
    }
    // 啟動資料夾
    const startups = [];
    if (process.env.APPDATA) startups.push(path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'));
    if (process.env.ProgramData) startups.push(path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'));
    startups.forEach((sf) => listDir(sf).forEach((ent) => {
      if (ent.isFile() && !/^desktop\.ini$/i.test(ent.name)) {
        const full = path.join(sf, ent.name);
        push('啟動資料夾', ent.name, full, { type: 'file', path: full });
      }
    }));
  } else {
    // macOS / Linux:LaunchAgents / LaunchDaemons
    const home = app.getPath('home');
    const agentDirs = [
      path.join(home, 'Library', 'LaunchAgents'),
      '/Library/LaunchAgents',
      '/Library/LaunchDaemons'
    ];
    agentDirs.forEach((d) => listDir(d).forEach((ent) => {
      if (ent.isFile() && ent.name.endsWith('.plist')) {
        const full = path.join(d, ent.name);
        let cmd = ent.name;
        try {
          const txt = fs.readFileSync(full, 'utf8');
          const pm = txt.match(/<key>Program(Arguments)?<\/key>\s*<(string|array)>([\s\S]*?)<\/(string|array)>/i);
          if (pm) cmd = pm[3].replace(/<\/?string>/g, ' ').replace(/\s+/g, ' ').trim();
        } catch (_) {}
        push('LaunchAgent/Daemon', ent.name, cmd, { type: 'file', path: full, admin: d.startsWith('/Library') });
      }
    }));
  }

  // 掃使用者可寫區的可疑執行檔(惡意程式常落腳處)
  const hotspots = [];
  const addHot = (p) => { try { if (p && fs.existsSync(p)) hotspots.push(p); } catch (_) {} };
  if (process.platform === 'win32') {
    addHot(process.env.TEMP);
    addHot(process.env.APPDATA);
    addHot(process.env.LOCALAPPDATA);
    addHot(app.getPath('downloads'));
  } else {
    addHot(app.getPath('downloads'));
    addHot('/tmp');
    addHot(path.join(app.getPath('home'), 'Downloads'));
  }
  const EXEC = new Set(['exe','scr','bat','cmd','com','pif','vbs','vbe','js','jse','wsf','ps1','msi','jar','hta','apk','dmg','pkg','sh','command']);
  const DOCX = new Set(['pdf','doc','docx','xls','xlsx','ppt','pptx','txt','jpg','jpeg','png','gif','mp4','mp3','zip']);
  let checked = 0;
  for (const root of hotspots) {
    const walk = (d, depth) => {
      if (depth > 3 || checked > 20000) return;
      for (const ent of listDir(d)) {
        if (checked > 20000) return;
        const full = path.join(d, ent.name);
        try {
          if (ent.isSymbolicLink()) continue;
          if (ent.isDirectory()) {
            if (SKIP_DIRS.test(ent.name)) continue;
            walk(full, depth + 1);
          } else if (ent.isFile()) {
            checked++;
            const parts = ent.name.toLowerCase().split('.');
            const ext = parts.length > 1 ? parts[parts.length - 1] : '';
            const prev = parts.length > 2 ? parts[parts.length - 2] : '';
            if (prev && DOCX.has(prev) && EXEC.has(ext)) {
              flaggedFiles.push({ name: ent.name, path: full, reason: '雙副檔名偽裝:看似「.' + prev + '」文件,其實是「.' + ext + '」執行檔。' });
            } else if (ext && EXEC.has(ext) && /[a-z0-9]{16,}\.(exe|scr|js|vbs|bat|cmd|com|ps1)$/i.test(ent.name)) {
              flaggedFiles.push({ name: ent.name, path: full, reason: '檔名像一串亂碼的執行檔,常見於惡意程式。' });
            }
          }
        } catch (_) {}
      }
    };
    walk(root, 0);
  }

  const suspectCount = items.filter((i) => i.suspicious).length + flaggedFiles.length;
  return { items, flaggedFiles, total: items.length, checked, suspectCount };
});

/* ============================================================
   🌐 家庭網路防護 —— 一鍵把整台電腦的 DNS 切到會過濾
   惡意 / 釣魚 / 詐騙網域的安全伺服器。全機所有程式一起受保護。
   可隨時一鍵還原成「自動取得(DHCP)」。切換需系統管理員權限。
   ============================================================ */
const SAFE_DNS = {
  secure: { name: '安全 DNS（擋惡意・釣魚）', p: '9.9.9.9', s: '149.112.112.112',
    desc: 'Quad9：阻擋已知的惡意程式、釣魚與詐騙網域。' },
  family: { name: '安全＋兒少守護', p: '1.1.1.3', s: '1.0.0.3',
    desc: 'Cloudflare for Families：除了惡意網站,另過濾成人內容。' }
};

function dnsStateFile() {
  try { return path.join(app.getPath('userData'), 'dns-state.json'); }
  catch (_) { return path.join(require('os').tmpdir(), 'vs-dns-state.json'); }
}
function readDnsState() {
  try { return JSON.parse(fs.readFileSync(dnsStateFile(), 'utf8')); } catch (_) { return { mode: 'unknown' }; }
}
function writeDnsState(obj) { try { fs.writeFileSync(dnsStateFile(), JSON.stringify(obj)); } catch (_) {} }

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: (stdout || '') + (stderr || ''), err: err && (err.message || String(err)) });
    });
  });
}

// 找出目前「已連線」的網路介面 / 服務
async function activeInterfaces() {
  if (process.platform === 'win32') {
    const r = await run('netsh', ['interface', 'show', 'interface']);
    const names = [];
    r.out.split(/\r?\n/).forEach((l) => {
      // 欄位:Admin State / State / Type / Interface Name(英文或中文系統皆試)
      const m = l.match(/^\s*(?:Enabled|已啟用)\s+(?:Connected|已連線)\s+\S+\s+(.+?)\s*$/i);
      if (m) names.push(m[1].trim());
    });
    return names;
  }
  if (process.platform === 'darwin') {
    const r = await run('networksetup', ['-listallnetworkservices']);
    // 跳過第一行說明,星號開頭代表停用
    return r.out.split(/\r?\n/).slice(1)
      .filter((s) => s && !s.startsWith('*'))
      .map((s) => s.trim())
      .filter((s) => /wi-?fi|ethernet|乙太|無線|airport|usb|thunderbolt/i.test(s));
  }
  return [];
}

async function applyDns(primary, secondary) {
  const ifaces = await activeInterfaces();
  if (!ifaces.length) return { ok: false, error: '找不到使用中的網路介面(請確認已連上網路)。', needAdmin: false };
  let done = 0; const errs = [];
  for (const nm of ifaces) {
    if (process.platform === 'win32') {
      const a = await run('netsh', ['interface', 'ipv4', 'set', 'dnsservers', 'name=' + nm, 'static', primary, 'primary']);
      if (!a.ok) { errs.push(nm + ': ' + (a.err || a.out)); continue; }
      await run('netsh', ['interface', 'ipv4', 'add', 'dnsservers', 'name=' + nm, secondary, 'index=2']);
      done++;
    } else if (process.platform === 'darwin') {
      const a = await run('networksetup', ['-setdnsservers', nm, primary, secondary]);
      if (!a.ok) { errs.push(nm + ': ' + (a.err || a.out)); continue; }
      done++;
    }
  }
  if (done === 0) {
    const needAdmin = errs.some((e) => /admin|elevat|requires|權限|denied|拒絕/i.test(e));
    return { ok: false, error: errs.join('；') || '無法套用。', needAdmin };
  }
  return { ok: true, interfaces: ifaces, applied: done };
}

async function restoreDns() {
  const ifaces = await activeInterfaces();
  if (!ifaces.length) return { ok: false, error: '找不到使用中的網路介面。' };
  let done = 0; const errs = [];
  for (const nm of ifaces) {
    if (process.platform === 'win32') {
      const a = await run('netsh', ['interface', 'ipv4', 'set', 'dnsservers', 'name=' + nm, 'dhcp']);
      if (a.ok) done++; else errs.push(nm + ': ' + (a.err || a.out));
    } else if (process.platform === 'darwin') {
      const a = await run('networksetup', ['-setdnsservers', nm, 'empty']);
      if (a.ok) done++; else errs.push(nm + ': ' + (a.err || a.out));
    }
  }
  if (done === 0) {
    const needAdmin = errs.some((e) => /admin|elevat|requires|權限|denied|拒絕/i.test(e));
    return { ok: false, error: errs.join('；') || '無法還原。', needAdmin };
  }
  return { ok: true, interfaces: ifaces };
}

ipcMain.handle('dns-status', async () => {
  const st = readDnsState();
  const ifaces = await activeInterfaces();
  return { mode: st.mode || 'unknown', profile: st.profile || null, interfaces: ifaces, options: SAFE_DNS, platform: process.platform };
});

ipcMain.handle('dns-apply', async (_e, key) => {
  const cfg = SAFE_DNS[key];
  if (!cfg) return { ok: false, error: '未知的 DNS 方案' };
  const r = await applyDns(cfg.p, cfg.s);
  if (r.ok) writeDnsState({ mode: 'safe', profile: key });
  return r;
});

ipcMain.handle('dns-restore', async () => {
  const r = await restoreDns();
  if (r.ok) writeDnsState({ mode: 'auto', profile: null });
  return r;
});

// 🔑 解藥查詢:手動輸入副檔名/勒索信檔名/家族名稱 → 回家族與免費解藥資訊
ipcMain.handle('ransom-lookup', async (_e, input) => {
  const fam = lookupFamily(input);
  return { matched: !!fam, family: fam || RANSOM_UNKNOWN };
});

// 用系統預設瀏覽器開啟外部連結(只允許 https，避免被塞惡意協定)
ipcMain.handle('open-url', async (_e, url) => {
  try {
    const u = String(url || '');
    if (!/^https:\/\//i.test(u)) return { ok: false, error: '只允許 https 連結' };
    await shell.openExternal(u);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
});

// 刪除應用程式掃描標記的可疑檔
ipcMain.handle('delete-file', async (_e, filePath) => {
  try { fs.unlinkSync(filePath); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// 移除一個開機自動啟動項(讓病毒無法開機復活):刪登錄檔值或刪啟動檔
ipcMain.handle('remove-autorun', async (_e, remove) => {
  try {
    if (!remove) return { ok: false, error: '沒有可移除的目標' };
    if (remove.type === 'reg') {
      await new Promise((resolve, reject) => {
        execFile('reg', ['delete', remove.hive, '/v', remove.valueName, '/f'],
          { timeout: 8000, windowsHide: true },
          (err) => err ? reject(err) : resolve());
      });
      return { ok: true };
    }
    if (remove.type === 'file') {
      fs.unlinkSync(remove.path);
      return { ok: true };
    }
    return { ok: false, error: '未知的移除類型' };
  } catch (err) {
    const admin = remove && remove.admin;
    return { ok: false, error: (err && err.message) || String(err), needAdmin: admin };
  }
});

// 全面掃描:整台電腦(所有磁碟 + 使用者資料夾)
ipcMain.handle('full-scan', async (e, roots) => {
  const list = Array.isArray(roots) && roots.length ? roots : [app.getPath('home')];
  return runScan(list, e.sender, 300000);
});
