// 自動測試：假的 wg 指令 + 節點小幫手 + 平台，跑一次註冊、開通、建立連線、到期斷線
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'net-test-'));
const wgState = path.join(tmp, 'wg.json');
const peers = () => { try { return JSON.parse(fs.readFileSync(wgState, 'utf8')).peers; } catch (e) { return {}; } };

// 節點小幫手跑在另一個程序（跟真的一樣）
const agentProc = spawn(process.execPath, [path.join(__dirname, 'agent/agent.js')], {
  env: { ...process.env, PORT: '3988', AGENT_SECRET: 'agent-secret-1234567890', WG_BIN: path.join(__dirname, 'test/fake-wg.js'), FAKE_WG_STATE: wgState, STATE_FILE: path.join(tmp, 'peers.json') },
  stdio: 'inherit',
});

process.env.PORT = '3989';
process.env.DATA_FILE = path.join(tmp, 'data.json');
process.env.SECURE_COOKIE = '0';
process.env.SYNC_MS = '600000';
const server = require('./server');
const base = 'http://localhost:3989';

const req = async (p, method = 'GET', body, cookie = '') => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Net': '1', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch (e) { data = text; }
  return { status: r.status, data, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  try {
    await wait(500);

    // 小幫手：沒簽名、簽錯都擋
    assert.equal((await fetch('http://localhost:3988/info')).status, 401);

    // 註冊：第一個人是管理員
    let r = await req('/api/register', 'POST', { account: 'Boss', nick: '老闆', password: 'secret1' });
    assert.equal(r.status, 200);
    assert.equal(r.data.me.role, 'admin');
    assert.equal(r.data.me.account, 'boss'); // 帳號不分大小寫
    const admin = r.cookie;

    // 沒有 X-Net 標頭（別的網站偷送）會被擋
    assert.equal((await fetch(base + '/api/login', { method: 'POST', body: '{}' })).status, 403);

    // 第二個人要等開通
    r = await req('/api/register', 'POST', { account: 'amy', nick: '小美', password: 'pass123' });
    assert.equal(r.data.me.role, 'pending');
    let amy = r.cookie;
    assert.equal((await req('/api/register', 'POST', { account: 'AMY', nick: 'x', password: 'pass123' })).status, 409);

    // 登入
    assert.equal((await req('/api/login', 'POST', { account: 'amy', password: 'wrong' })).status, 401);
    r = await req('/api/login', 'POST', { account: 'AMY', password: 'pass123' });
    assert.equal(r.status, 200);
    amy = r.cookie;

    // 一般會員不能進管理
    assert.equal((await req('/api/admin/users', 'GET', null, amy)).status, 403);

    // 新增地區：密碼錯會失敗
    const node = { flag: '🇯🇵', name: '日本 東京', endpoint: '203.0.113.5:51820', agentUrl: 'http://localhost:3988', secret: 'wrong-secret-1234567890' };
    r = await req('/api/admin/nodes', 'POST', node, admin);
    assert.equal(r.status, 400);
    r = await req('/api/admin/nodes', 'POST', { ...node, secret: 'agent-secret-1234567890' }, admin);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const nodeId = r.data.node.id;

    // 會員看得到地區，但還沒開通不能建立連線
    r = await req('/api/nodes', 'GET', null, amy);
    assert.equal(r.data.nodes[0].name, '日本 東京');
    assert.equal(r.data.nodes[0].endpoint, undefined); // 一般人看不到主機資訊
    assert.equal((await req('/api/devices', 'POST', { node: nodeId }, amy)).status, 403);

    // 管理員開通
    assert.equal((await req('/api/admin/users/amy', 'POST', { role: 'user' }, admin)).status, 200);
    r = await req('/api/devices', 'POST', { node: nodeId, name: '小美手機' }, amy);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const devId = r.data.device.id;
    assert.equal(Object.keys(peers()).length, 1);
    assert.equal(Object.values(peers())[0], '10.8.0.2/32');

    // 設定檔內容正確
    r = await req(`/api/devices/${devId}/config`, 'GET', null, amy);
    assert.match(r.data, /\[Interface\]\nPrivateKey = [A-Za-z0-9+/]{43}=\nAddress = 10\.8\.0\.2\/32/);
    assert.match(r.data, /PublicKey = SERVERpubKEY/);
    assert.match(r.data, /Endpoint = 203\.0\.113\.5:51820/);
    assert.match(r.data, /AllowedIPs = 0\.0\.0\.0\/0/);
    // 設定檔裡的私鑰要跟節點上的公鑰配對
    const crypto = require('crypto');
    const priv = /PrivateKey = (\S+)/.exec(r.data)[1];
    const kp = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), Buffer.from(priv, 'base64')]), format: 'der', type: 'pkcs8' });
    const derivedPub = Buffer.from(crypto.createPublicKey(kp).export({ format: 'jwk' }).x, 'base64url').toString('base64');
    assert.equal(Object.keys(peers())[0], derivedPub);

    // QR Code
    r = await fetch(`${base}/api/devices/${devId}/qr`, { headers: { Cookie: amy } });
    assert.equal(r.headers.get('content-type'), 'image/svg+xml');
    assert.match(await r.text(), /<svg/);

    // 別人拿不到小美的設定
    assert.equal((await req(`/api/devices/${devId}/config`, 'GET', null, admin)).status, 403);

    // 流量：同步後會更新
    await server.syncAll();
    r = await req('/api/devices', 'GET', null, amy);
    assert.equal(r.data.devices[0].rx + r.data.devices[0].tx, 3000);

    // 第二台裝置拿到下一個 IP
    r = await req('/api/devices', 'POST', { node: nodeId, name: '平板' }, amy);
    assert.equal(Object.keys(peers()).length, 2);
    const dev2 = r.data.device.id;

    // 停用 → 節點上馬上移除；恢復 → 加回來
    await req('/api/admin/users/amy', 'POST', { disabled: true }, admin);
    assert.equal(Object.keys(peers()).length, 0);
    assert.equal((await req(`/api/devices/${devId}/config`, 'GET', null, amy)).status, 403);
    await req('/api/admin/users/amy', 'POST', { disabled: false }, admin);
    assert.equal(Object.keys(peers()).length, 2);

    // 到期：設成過去的時間，下一次同步就斷線
    await req('/api/admin/users/amy', 'POST', { expires: Date.now() - 1000 }, admin);
    assert.equal(Object.keys(peers()).length, 0);
    r = await req('/api/me', 'GET', null, amy);
    assert.equal(r.data.me.active, false);
    await req('/api/admin/users/amy', 'POST', { expires: null, addDays: 30 }, admin);
    assert.equal(Object.keys(peers()).length, 2);

    // 刪除一台
    assert.equal((await req(`/api/devices/${dev2}`, 'DELETE', null, amy)).status, 200);
    assert.equal(Object.keys(peers()).length, 1);

    // 節點重開：小幫手從存檔把名單裝回去
    fs.writeFileSync(wgState, JSON.stringify({ peers: {} })); // 模擬主機重開、wg 名單清空
    await server.syncAll();
    assert.equal(Object.keys(peers()).length, 1);

    // 改密碼
    assert.equal((await req('/api/password', 'POST', { old: 'nope', password: 'newpass1' }, amy)).status, 401);
    assert.equal((await req('/api/password', 'POST', { old: 'pass123', password: 'newpass1' }, amy)).status, 200);
    assert.equal((await req('/api/login', 'POST', { account: 'amy', password: 'newpass1' })).status, 200);

    // 刪除會員 → 連線一起清掉
    await req('/api/admin/users/amy', 'DELETE', null, admin);
    assert.equal(Object.keys(peers()).length, 0);
    assert.equal((await req('/api/admin/users/boss', 'DELETE', null, admin)).status, 400); // 不能刪自己

    // 移除地區
    assert.equal((await req('/api/admin/nodes/' + nodeId, 'DELETE', null, admin)).status, 200);

    // 網頁本身
    r = await fetch(base + '/');
    assert.match(await r.text(), /WireGuard/);
    assert.equal((await fetch(base + '/../server.js')).status, 404);

    console.log('✅ 全部測試通過');
  } catch (e) {
    console.error('❌', e);
    process.exitCode = 1;
  } finally {
    agentProc.kill();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
