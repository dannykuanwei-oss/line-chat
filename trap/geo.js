// IP 位置查詢:國家、地區、城市、網路業者(ISP)、ASN、反查主機名稱
//
// 注意:IP 位置只是「大概位置」(通常到城市),不是對方的住址。
// 真正找到人,要靠警方拿「IP + 精確時間」向網路業者調閱當時是誰在使用。所以 ISP 和時間最重要。
//
// 查詢服務:預設 ipwho.is(免費、免金鑰),失敗再用 ip-api.com。可用 GEO_API 換成自己的服務。
const dns = require('dns').promises;
const net = require('net');

const cache = new Map(); // ip -> 結果
const pending = new Map(); // ip -> Promise

function isPrivate(ip) {
  if (!net.isIP(ip)) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fe80') || l.startsWith('fc') || l.startsWith('fd');
}

async function getJson(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

const PROVIDERS = [
  {
    name: 'ipwho.is',
    url: (ip) => `${process.env.GEO_API || 'https://ipwho.is'}/${encodeURIComponent(ip)}`,
    parse: (d) => (d && d.success !== false ? {
      country: d.country, countryCode: d.country_code, region: d.region, city: d.city,
      latitude: d.latitude, longitude: d.longitude, timezone: d.timezone?.id,
      isp: d.connection?.isp, org: d.connection?.org, asn: d.connection?.asn ? 'AS' + d.connection.asn : undefined, domain: d.connection?.domain,
    } : null),
  },
  {
    name: 'ip-api.com',
    url: (ip) => `http://ip-api.com/json/${encodeURIComponent(ip)}?lang=zh-CN&fields=status,country,countryCode,regionName,city,lat,lon,timezone,isp,org,as,proxy,hosting`,
    parse: (d) => (d && d.status === 'success' ? {
      country: d.country, countryCode: d.countryCode, region: d.regionName, city: d.city, latitude: d.lat, longitude: d.lon, timezone: d.timezone,
      isp: d.isp, org: d.org, asn: (d.as || '').split(' ')[0] || undefined, proxy: d.proxy, hosting: d.hosting,
    } : null),
  },
];

async function lookupUncached(ip) {
  if (isPrivate(ip)) return { ip, private: true, note: '內部網路或本機位址,無法查詢位置' };
  let hostname;
  try { hostname = (await Promise.race([dns.reverse(ip), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]))[0]; } catch {}
  const errors = [];
  for (const p of process.env.GEO_API ? PROVIDERS.slice(0, 1) : PROVIDERS) {
    try {
      const info = p.parse(await getJson(p.url(ip)));
      if (info) return { ip, ...info, hostname, source: p.name, lookedUpAt: new Date().toISOString() };
      errors.push(p.name + ': 查無資料');
    } catch (e) { errors.push(p.name + ': ' + e.message); }
  }
  return { ip, hostname, failed: true, errors, lookedUpAt: new Date().toISOString() };
}

// 查詢(同一個 IP 只查一次)
function lookup(ip) {
  if (cache.has(ip)) return Promise.resolve(cache.get(ip));
  if (pending.has(ip)) return pending.get(ip);
  const p = lookupUncached(ip).then((r) => { if (!r.failed) cache.set(ip, r); pending.delete(ip); return r; });
  pending.set(ip, p);
  return p;
}

const remember = (info) => { if (info && info.ip && !info.failed) cache.set(info.ip, info); };
const cached = (ip) => cache.get(ip);

// 給人看的一行位置文字
function placeText(g) {
  if (!g) return '查詢中';
  if (g.private) return '內部網路 / 本機';
  if (g.failed) return '查詢失敗';
  return [g.country, g.region, g.city].filter((x, i, a) => x && a.indexOf(x) === i).join(' ') || '未知';
}

module.exports = { lookup, remember, cached, placeText, isPrivate };
