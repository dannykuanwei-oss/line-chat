// 誘餌檔案(金絲雀檔案):做一個看起來很重要的假檔案,放在自己的電腦 / 雲端硬碟。
// 駭客偷走後只要「打開」,檔案就會偷偷連回陷阱網址,陷阱記下他的 IP、時間、用什麼打開。
// 檔案裡還有一組「誘餌帳密」,駭客拿去登入陷阱後台時,也會被認出來是從這個檔案偷的。
//
// 檔案裡沒有任何病毒或攻擊程式,只是「打開時會載入一張看不見的小圖片」。
const crypto = require('crypto');
const { zip } = require('./casefile');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const b64u = (s) => Buffer.from(String(s), 'utf8').toString('base64url');

// 誘餌密碼要像「真人設的密碼」,駭客才會相信,例如 LuckyPanda@40312
// 編號藏在裡面:兩個單字 = 編號的前兩個位元組,數字 = 第三個位元組 + 檢查碼。陷阱伺服器重開也認得出來。
const WORDS = 'Apple Amber Angel Arrow Autumn Baby Bacon Banana Bear Berry Bird Black Blue Bonnie Brave Bread Breeze Bright Brown Bubble Bunny Butter Cake Candy Captain Card Castle Cat Cherry Chess Chicken City Cloud Clover Coco Coffee Cookie Coral Cotton Cozy Cream Crystal Cupcake Daisy Dance Dark Dawn Delta Diamond Dolphin Dragon Dream Duck Eagle Earth Echo Ember Emerald Falcon Fancy Feather Fire Fish Flash Flower Forest Fox Frog Galaxy Garden Ghost Ginger Glory Gold Golden Grace Grape Green Happy Harbor Hawk Heart Hello Hero Honey Horse Ice Island Ivory Jade Jasmine Jelly Jewel Jolly Juice Jungle Kevin Kiwi Koala Lady Lake Lemon Leo Light Lily Lion Lotus Lucky Lunar Magic Mango Maple Marble Max Melody Mercury Milk Mint Misty Monkey Moon Morning Mountain Music Nature Night Ninja Noble North Ocean Olive Onyx Orange Orchid Owl Panda Paper Peace Peach Pearl Pepper Phoenix Piano Pink Pixel Planet Plum Polar Pony Poppy Prince Puppy Purple Queen Rabbit Rain Rainbow Raven Red River Robin Rocket Rose Ruby Sailor Sakura Salt Sandy Shadow Shark Silver Simple Sky Smile Snow Soda Sonic Spark Spring Star Storm Strong Sugar Summer Sun Sunny Super Sweet Tango Tiger Toast Tokyo Tomato Tower Tulip Turtle Unicorn Valley Velvet Venus Victory Violet Wave Whale White Wild Willow Wind Winter Wolf Wonder Yellow Zebra Zen Alpha Beta Gamma Bamboo Cedar Comet Crane Dusty Eden Frost Glow Hazel Iris Jazz Kitty Lava Luna Mars Nova Oasis Pine Quartz Rover Sage Sierra Tofu Ultra Vivid Winnie Yoyo Zoom Bingo Buddy Charlie Lucy Oscar Rocky Teddy Toby Mochi Boba Kimchi'.split(' ');
const checkByte = (t) => crypto.createHash('sha256').update('bait:' + t).digest()[0];
function passwordFor(t) {
  return WORDS[(t >> 16) & 255] + WORDS[(t >> 8) & 255] + '@' + (((t & 255) << 8) | checkByte(t));
}
const NEW_PASS = /^([A-Z][a-z]+)([A-Z][a-z]+)@(\d{1,5})$/;
const OLD_PASS = /^Tw\d{2}([a-z2-9]{8})!$/; // 舊格式(Tw47kd7qmz2a!),之前做的誘餌檔案還是認得
function baitIdFromPassword(pass) {
  pass = String(pass || '');
  const old = OLD_PASS.exec(pass);
  if (old) return old[1];
  const m = NEW_PASS.exec(pass);
  if (!m) return null;
  const a = WORDS.indexOf(m[1]), b = WORDS.indexOf(m[2]), n = Number(m[3]);
  if (a < 0 || b < 0 || n > 65535) return null;
  const t = (a << 16) | (b << 8) | (n >> 8);
  if ((n & 255) !== checkByte(t)) return null;
  return 'w' + t.toString(16).padStart(6, '0');
}
// 其他幾筆假資料用的「像真的」密碼(不需要被認出來)
const looksReal = () => WORDS[crypto.randomInt(256)] + crypto.randomInt(1970, 2010) + ['!', '#', '@', '$', ''][crypto.randomInt(5)];

// 1x1 透明 PNG
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

// ---------- 假的員工通訊錄:姓名、職稱、手機、地址全部隨機產生,每個檔案都不一樣 ----------
const pick = (arr) => arr[crypto.randomInt(arr.length)];
const SURNAMES = '陳林黃張李王吳劉蔡楊許鄭謝洪郭邱曾廖賴徐周葉蘇莊呂江何蕭羅高潘簡朱鍾彭游詹胡施沈余盧梁趙顏柯翁魏孫戴'.split('');
const GIVEN = '家志明俊宏怡婷雅惠美淑芳建偉文佳欣柏宇庭瑋冠廷子涵思妤承恩品彥鈞詠心慧玲豪傑嘉育哲鈺琪珮宗翰書瑜雯郁凱'.split('');
const TITLES = ['總經理', '經理', '副理', '主任', '會計', '出納', '業務', '業務專員', '行政助理', '工程師', '採購', '人資專員'];
const PLACES = {
  台北市: ['大安區', '信義區', '中山區', '內湖區', '士林區', '松山區', '文山區', '北投區'],
  新北市: ['板橋區', '新莊區', '中和區', '永和區', '三重區', '新店區', '土城區', '蘆洲區'],
  桃園市: ['桃園區', '中壢區', '平鎮區', '八德區', '龜山區'],
  台中市: ['西屯區', '北屯區', '南屯區', '西區', '北區', '大里區', '太平區'],
  台南市: ['東區', '北區', '中西區', '永康區', '安南區'],
  高雄市: ['三民區', '苓雅區', '左營區', '鼓山區', '前鎮區', '鳳山區'],
};
const ROADS = ['中正路', '中山路', '民生路', '民權路', '民族路', '復興路', '建國路', '和平路', '光復路', '文化路', '自由路', '成功路', '忠孝路', '仁愛路', '信義路', '公園路', '大同路', '中華路', '勝利路', '博愛路'];
const SECTIONS = ['', '', '一段', '二段', '三段'];
function fakeName() { return pick(SURNAMES) + pick(GIVEN) + (crypto.randomInt(10) < 9 ? pick(GIVEN) : ''); }
function fakeMobile() { return `09${crypto.randomInt(10, 90)}-${String(crypto.randomInt(0, 1000)).padStart(3, '0')}-${String(crypto.randomInt(0, 1000)).padStart(3, '0')}`; }
function fakeAddress() {
  const city = pick(Object.keys(PLACES));
  const lane = crypto.randomInt(3) === 0 ? `${crypto.randomInt(2, 300)}巷` : '';
  const alley = lane && crypto.randomInt(3) === 0 ? `${crypto.randomInt(1, 30)}弄` : '';
  const floor = crypto.randomInt(2) === 0 ? `${crypto.randomInt(2, 15)}樓` : '';
  return `${city}${pick(PLACES[city])}${pick(ROADS)}${pick(SECTIONS)}${lane}${alley}${crypto.randomInt(1, 400)}號${floor}`;
}
function fakeStaff(n) {
  const used = new Set();
  const out = [];
  while (out.length < n) {
    const name = fakeName();
    if (used.has(name)) continue;
    used.add(name);
    out.push({ name, title: out.length === 0 ? '總經理' : pick(TITLES.slice(1)), mobile: fakeMobile(), address: fakeAddress() });
  }
  return out;
}

// 一份像真的密碼備忘:只有「公司網站後台」那一筆連到陷阱,其他都是內部網路位址,駭客無法查證真假
function content(title, creds, adminUrl) {
  const d = new Date(Date.now() - crypto.randomInt(20, 90) * 86400e3);
  const updated = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  const ssid = ['Office', 'Office-5G', 'Company_WiFi', 'MeetingRoom'][crypto.randomInt(4)];
  const staff = fakeStaff(crypto.randomInt(3, 6));
  const nasIp = `192.168.${[1, 0, 10][crypto.randomInt(3)]}.${crypto.randomInt(10, 60)}`;
  return {
    title,
    lines: [
      `最後更新:${updated}`,
      '',
      '【公司網站後台】',
      `網址:${adminUrl}`,
      `帳號:${creds.user}`,
      `密碼:${creds.pass}`,
      '',
      '【辦公室 Wi-Fi】',
      `名稱:${ssid}`,
      `密碼:${looksReal()}`,
      '',
      '【NAS 備份】',
      `網址:http://${nasIp}:5000`,
      '帳號:backup',
      `密碼:${looksReal()}`,
      '',
      '【VPN】',
      `伺服器:vpn.local`,
      `帳號:${['manager', 'office', 'service'][crypto.randomInt(3)]}`,
      `密碼:${looksReal()}`,
      '',
      '【員工通訊錄】',
      ...staff.flatMap((p) => [`${p.name}(${p.title})`, `手機:${p.mobile}`, `地址:${p.address}`, '']),
      '※ 密碼每季更換,請勿外流',
    ],
  };
}

function htmlFile(c, pixelUrl) {
  return `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${esc(c.title)}</title>
<style>body{font-family:"Microsoft JhengHei",sans-serif;max-width:640px;margin:40px auto;line-height:1.8;padding:0 16px}h1{font-size:22px}h3{font-size:16px;margin:18px 0 4px}</style></head>
<body><h1>${esc(c.title)}</h1>${c.lines.map((l) => (!l ? '' : l.startsWith('【') ? `<h3>${esc(l)}</h3>` : `<div>${esc(l)}</div>`)).join('')}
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
function makeBait({ baseUrl, kind = 'html', title = '密碼備忘', label = '' }) {
  const t = crypto.randomInt(0, 1 << 24);
  const id = 'w' + t.toString(16).padStart(6, '0');
  const creds = { user: 'admin', pass: passwordFor(t) };
  const base = String(baseUrl).replace(/\/+$/, '');
  const pixelUrl = `${base}/s/${id}/logo.png?n=${b64u(String(label).slice(0, 60))}`;
  const c = content(String(title).slice(0, 60) || '密碼備忘', creds, `${base}/admin/`);
  const safeTitle = c.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  let buf, filename, type;
  if (kind === 'docx') { buf = docxFile(c, pixelUrl); filename = safeTitle + '.docx'; type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'; }
  else if (kind === 'txt') { buf = Buffer.from('\ufeff' + [c.title, '', ...c.lines].join('\r\n') + '\r\n', 'utf8'); filename = safeTitle + '.txt'; type = 'text/plain; charset=utf-8'; }
  else { kind = 'html'; buf = Buffer.from(htmlFile(c, pixelUrl), 'utf8'); filename = safeTitle + '.html'; type = 'text/html; charset=utf-8'; }
  return { id, kind, filename, type, buf, creds, pixelUrl };
}

const decodeLabel = (n) => { try { return Buffer.from(String(n || ''), 'base64url').toString('utf8').slice(0, 60); } catch { return ''; } };

module.exports = { fakeStaff, makeBait, baitIdFromPassword, decodeLabel, PIXEL };
