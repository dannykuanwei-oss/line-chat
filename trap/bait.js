// 誘餌檔案(金絲雀檔案):做一個看起來很重要的假檔案,放在自己的電腦 / 雲端硬碟。
// 駭客偷走後只要「打開」,檔案就會偷偷連回陷阱網址,陷阱記下他的 IP、時間、用什麼打開。
// 檔案裡還有一組「誘餌帳密」,駭客拿去登入陷阱後台時,也會被認出來是從這個檔案偷的。
//
// 檔案裡沒有任何病毒或攻擊程式,只是「打開時會載入一張看不見的小圖片」。
const crypto = require('crypto');
const { zip } = require('./casefile');

const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
const rand = (n) => Array.from(crypto.randomBytes(n), (b) => ALPHA[b % ALPHA.length]).join('');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const b64u = (s) => Buffer.from(String(s), 'utf8').toString('base64url');

// 誘餌密碼的格式:Tw + 兩位數字 + 8 碼編號 + !(例如 Tw47kd7qmz2a!)
// 陷阱看到這種密碼就知道是從哪個誘餌檔案偷的(編號就在密碼裡,伺服器重開也認得出來)
const BAIT_PASS = /^Tw\d{2}([a-z2-9]{8})!$/;
const baitIdFromPassword = (pass) => (BAIT_PASS.exec(String(pass || '')) || [])[1] || null;

// 1x1 透明 PNG
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

function content(title, creds, adminUrl) {
  return {
    title,
    lines: [
      '※ 內部資料,請勿外流 ※',
      '',
      `後台管理網址:${adminUrl}`,
      `帳號:${creds.user}`,
      `密碼:${creds.pass}`,
      '',
      '資料庫備份每週日 03:00 自動執行。',
      '有問題請聯絡系統管理員。',
    ],
  };
}

function htmlFile(c, pixelUrl) {
  return `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${esc(c.title)}</title>
<style>body{font-family:"Microsoft JhengHei",sans-serif;max-width:640px;margin:40px auto;line-height:1.8;padding:0 16px}h1{font-size:22px}</style></head>
<body><h1>${esc(c.title)}</h1>${c.lines.map((l) => (l ? `<p>${esc(l)}</p>` : '<br>')).join('')}
<img src="${esc(pixelUrl)}" width="1" height="1" alt="" style="position:absolute;opacity:0"></body></html>`;
}

// Word 文件:裡面有一張「連結到網址」的 1 像素圖片 + 一個 INCLUDEPICTURE 欄位,Word 打開時會去下載它
function docxFile(c, pixelUrl) {
  const p = (t) => `<w:p><w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
  const pic = `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="logo"/>
<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="logo.png"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip r:link="rIdImg"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>
<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>${esc(c.title)}</w:t></w:r></w:p>
${pic}${c.lines.map(p).join('')}
<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> INCLUDEPICTURE "${esc(pixelUrl + '&f=1')}" \\d </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`;
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${esc(pixelUrl)}" TargetMode="External"/></Relationships>`],
    ['word/document.xml', doc],
  ];
  return zip(files.map(([n, d]) => [n, Buffer.from(d, 'utf8')]));
}

// 建立一個誘餌檔案
// kind: html | docx | txt     label: 你自己的備註(例如「放在公司電腦桌面」)
function makeBait({ baseUrl, kind = 'html', title = '帳號密碼', label = '' }) {
  const id = rand(8);
  const creds = { user: 'admin', pass: `Tw${String(crypto.randomInt(10, 100))}${id}!` };
  const base = String(baseUrl).replace(/\/+$/, '');
  const pixelUrl = `${base}/s/${id}/logo.png?n=${b64u(String(label).slice(0, 60))}`;
  const c = content(String(title).slice(0, 60) || '帳號密碼', creds, `${base}/admin/`);
  const safeTitle = c.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  let buf, filename, type;
  if (kind === 'docx') { buf = docxFile(c, pixelUrl); filename = safeTitle + '.docx'; type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'; }
  else if (kind === 'txt') { buf = Buffer.from('\ufeff' + [c.title, '', ...c.lines].join('\r\n') + '\r\n', 'utf8'); filename = safeTitle + '.txt'; type = 'text/plain; charset=utf-8'; }
  else { kind = 'html'; buf = Buffer.from(htmlFile(c, pixelUrl), 'utf8'); filename = safeTitle + '.html'; type = 'text/html; charset=utf-8'; }
  return { id, kind, filename, type, buf, creds, pixelUrl };
}

const decodeLabel = (n) => { try { return Buffer.from(String(n || ''), 'base64url').toString('utf8').slice(0, 60); } catch { return ''; } };

module.exports = { makeBait, baitIdFromPassword, decodeLabel, PIXEL };
