// 誘餌檔案(金絲雀檔案):做一個看起來很重要的假檔案,放在自己的電腦 / 雲端硬碟。
// 駭客偷走後只要「打開」,檔案就會載入一張看不見的小圖片(連到陷阱),陷阱記下他的 IP、時間、用什麼打開。
//
// 內容是一份「員工薪資表」(駭客最想看的東西),裡面全部是假的:
//   - 姓名只寫「姓 + 職稱」(例如陳經理),不會是任何人的全名
//   - 電話是公司分機 200~899(從外面打不到,也避開 110、119 等特殊號碼)
//   - 地址只寫到「區」,對應不到任何一戶人家
//   - 薪水、年終隨機
//   - 沒有任何網址、帳號、密碼
// 檔案裡沒有病毒,唯一會連外的就是那張看不見的小圖片。
const crypto = require('crypto');
const { zip } = require('./casefile');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const b64u = (s) => Buffer.from(String(s), 'utf8').toString('base64url');
const pick = (arr) => arr[crypto.randomInt(arr.length)];

// 舊版誘餌檔案裡的誘餌密碼(Tw47kd7qmz2a!),有人拿去登入陷阱時還是認得
const OLD_PASS = /^Tw\d{2}([a-z2-9]{8})!$/;
const baitIdFromPassword = (pass) => (OLD_PASS.exec(String(pass || '')) || [])[1] || null;

// 1x1 透明 PNG
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

// ---------- 假員工 ----------
const SURNAMES = '陳林黃張李王吳劉蔡楊許鄭謝洪郭邱曾廖賴徐周葉蘇莊呂江何蕭羅高潘簡朱鍾彭游詹胡施沈余盧梁趙顏柯翁魏孫戴'.split('');
// [職稱, 部門, 月薪下限, 月薪上限]
const TITLES = [
  ['經理', '業務部', 80000, 120000], ['副理', '業務部', 65000, 90000], ['專員', '業務部', 36000, 50000],
  ['會計', '財務部', 38000, 55000], ['出納', '財務部', 34000, 45000], ['主任', '行政部', 50000, 70000],
  ['助理', '行政部', 30000, 38000], ['工程師', '資訊部', 50000, 85000], ['課長', '採購部', 55000, 75000], ['組長', '倉管部', 45000, 60000],
];
const PLACES = {
  台北市: ['大安區', '信義區', '中山區', '內湖區', '士林區', '松山區', '文山區', '北投區'],
  新北市: ['板橋區', '新莊區', '中和區', '永和區', '三重區', '新店區', '土城區', '蘆洲區'],
  桃園市: ['桃園區', '中壢區', '平鎮區', '八德區', '龜山區'],
  台中市: ['西屯區', '北屯區', '南屯區', '西區', '北區', '大里區', '太平區'],
  台南市: ['東區', '北區', '中西區', '永康區', '安南區'],
  高雄市: ['三民區', '苓雅區', '左營區', '鼓山區', '前鎮區', '鳳山區'],
};
const fakeArea = () => { const city = pick(Object.keys(PLACES)); return city + pick(PLACES[city]); };
const money = (lo, hi) => Math.round(crypto.randomInt(lo, hi + 1) / 100) * 100;

function fakeStaff(n) {
  const usedSurname = new Set();
  const exts = new Set();
  const out = [];
  while (out.length < n) {
    const [title, dept, lo, hi] = out.length === 0 ? ['總經理', '總經理室', 150000, 220000] : pick(TITLES);
    const s = pick(SURNAMES);
    if (usedSurname.has(s)) continue; // 同一份表不重複姓氏
    usedSurname.add(s);
    let ext;
    do { ext = crypto.randomInt(200, 900); } while (exts.has(ext)); // 不用 1 開頭:110、119、165 等特殊號碼都是 1 開頭
    exts.add(ext);
    out.push({ name: s + title, title, dept, ext: String(ext), area: fakeArea(), salary: money(lo, hi), bonus: (crypto.randomInt(10, 36) / 10).toFixed(1) });
  }
  // 依部門排序,比較像真的表
  const order = ['總經理室', '業務部', '財務部', '行政部', '資訊部', '採購部', '倉管部'];
  return out.sort((a, b) => order.indexOf(a.dept) - order.indexOf(b.dept) || b.salary - a.salary);
}

const COLUMNS = ['部門', '姓名', '分機', '居住地區', '月薪', '年終(月)'];
const fmtMoney = (n) => n.toLocaleString('en-US');

function content(title) {
  const year = new Date().getFullYear();
  const staff = fakeStaff(crypto.randomInt(8, 15));
  return {
    title,
    subtitle: `${year} 年度 ／ 人事室製表 ／ 機密文件,請勿外流`,
    rows: staff.map((p) => [p.dept, p.name, p.ext, p.area, fmtMoney(p.salary), p.bonus]),
    total: fmtMoney(staff.reduce((a, p) => a + p.salary, 0)),
  };
}

function htmlFile(c, pixelUrl) {
  return `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${esc(c.title)}</title>
<style>body{font-family:"Microsoft JhengHei","PingFang TC",sans-serif;max-width:820px;margin:36px auto;padding:0 16px;color:#222}h1{font-size:22px;margin:0 0 4px}
.sub{color:#666;font-size:13px;margin-bottom:14px}table{border-collapse:collapse;width:100%;font-size:14px}th,td{border:1px solid #999;padding:6px 9px;text-align:left}
th{background:#eee}td.n{text-align:right}tfoot td{font-weight:bold}</style></head>
<body><h1>${esc(c.title)}</h1><div class="sub">${esc(c.subtitle)}</div>
<table><thead><tr>${COLUMNS.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>
${c.rows.map((r) => `<tr>${r.map((v, i) => `<td${i >= 4 ? ' class="n"' : ''}>${esc(v)}</td>`).join('')}</tr>`).join('\n')}
</tbody><tfoot><tr><td colspan="4">月薪合計</td><td class="n">${esc(c.total)}</td><td></td></tr></tfoot></table>
<img src="${esc(pixelUrl)}" width="1" height="1" alt="" style="position:absolute;opacity:0"></body></html>`;
}

// Word 文件:裡面有一張「連結到網址」的 1 像素圖片 + 一個 INCLUDEPICTURE 欄位,Word 打開時會去下載它
function docxFile(c, pixelUrl) {
  const run = (t, bold) => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
  const cell = (t, bold) => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr><w:p>${run(t, bold)}</w:p></w:tc>`;
  const trow = (cells, bold) => `<w:tr>${cells.map((t) => cell(t, bold)).join('')}</w:tr>`;
  const border = (n) => `<w:${n} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`;
  const table = `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders></w:tblPr>
${trow(COLUMNS, true)}${c.rows.map((r) => trow(r)).join('')}${trow(['月薪合計', '', '', '', c.total, ''], true)}</w:tbl>`;
  const pic = `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="logo"/>
<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="logo.png"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip r:link="rIdImg"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const field = `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> INCLUDEPICTURE "${esc(pixelUrl + '&f=1')}" \\d </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>
<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>${esc(c.title)}</w:t></w:r></w:p>
<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>${esc(c.subtitle)}</w:t></w:r></w:p>
${pic}${table}${field}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1200" w:right="1100" w:bottom="1200" w:left="1100"/></w:sectPr></w:body></w:document>`;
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
// kind: html | docx     label: 你自己的備註(例如「Google 雲端硬碟」)
function makeBait({ baseUrl, kind = 'html', title = '', label = '' }) {
  const id = 'w' + crypto.randomInt(0, 1 << 24).toString(16).padStart(6, '0');
  const base = String(baseUrl).replace(/\/+$/, '');
  const pixelUrl = `${base}/s/${id}/logo.png?n=${b64u(String(label).slice(0, 60))}`;
  const c = content(String(title).slice(0, 60) || `${new Date().getFullYear()}年員工薪資表`);
  const safeTitle = c.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  let buf, filename, type;
  if (kind === 'docx') { buf = docxFile(c, pixelUrl); filename = safeTitle + '.docx'; type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'; }
  else { kind = 'html'; buf = Buffer.from(htmlFile(c, pixelUrl), 'utf8'); filename = safeTitle + '.html'; type = 'text/html; charset=utf-8'; }
  return { id, kind, filename, type, buf, pixelUrl };
}

const decodeLabel = (n) => { try { return Buffer.from(String(n || ''), 'base64url').toString('utf8').slice(0, 60); } catch { return ''; } };

module.exports = { fakeStaff, makeBait, baitIdFromPassword, decodeLabel, PIXEL };
