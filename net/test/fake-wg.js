#!/usr/bin/env node
// 測試用的假 wg 指令：把 peers 存在 JSON 檔裡
const fs = require('fs');
const F = process.env.FAKE_WG_STATE;
let s = { peers: {} };
try { s = JSON.parse(fs.readFileSync(F, 'utf8')); } catch (e) {}
const a = process.argv.slice(2);
const PUB = 'SERVERpubKEYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
if (a[0] === 'show' && a[2] === 'public-key') console.log(PUB);
else if (a[0] === 'show' && a[2] === 'listen-port') console.log(51820);
else if (a[0] === 'show' && a[2] === 'peers') console.log(Object.keys(s.peers).join('\n'));
else if (a[0] === 'show' && a[2] === 'dump') {
  console.log(['priv', PUB, 51820, 'off'].join('\t'));
  for (const [k, ip] of Object.entries(s.peers)) console.log([k, '(none)', '(none)', ip, 1700000000, 1000, 2000, 25].join('\t'));
} else if (a[0] === 'set' && a[4] === 'remove') delete s.peers[a[3]];
else if (a[0] === 'set' && a[4] === 'allowed-ips') s.peers[a[3]] = a[5];
else { console.error('unknown', a); process.exit(1); }
fs.writeFileSync(F, JSON.stringify(s));
