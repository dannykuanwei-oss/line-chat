#!/usr/bin/env node
/**
 * VirusShield 授權碼產生器(自家金流 / 序號方案用)
 *
 * 用法:
 *   node genlicense.js <私鑰.pem 路徑> <月數> [識別字]
 * 例:
 *   node genlicense.js license_private.pem 1            → 產生 1 個月的授權碼
 *   node genlicense.js license_private.pem 12 wang@x.co → 1 年,附識別字(方便你記是誰買的)
 *
 * 產出的授權碼拿給付款的人,他在 App 的「升級 → 輸入授權碼」貼上即可開通。
 * 到期後再賣一次、產一個新碼給他即可(這就是「每月訂閱」的手動版)。
 *
 * ⚠️ 私鑰(license_private.pem)是你的命根子,能簽出所有授權碼。
 *    千萬不要上傳 GitHub、不要外流。只有「公鑰」放在 App 裡(可公開)。
 */
'use strict';
const fs = require('fs');
const crypto = require('crypto');

const [, , keyPath, monthsArg, id = ''] = process.argv;
if (!keyPath || !monthsArg) {
  console.error('用法: node genlicense.js <私鑰.pem> <月數> [識別字]');
  process.exit(1);
}
const months = parseInt(monthsArg, 10);
if (!Number.isFinite(months) || months <= 0) {
  console.error('月數要是正整數');
  process.exit(1);
}

let privateKey;
try {
  privateKey = fs.readFileSync(keyPath, 'utf8');
} catch (e) {
  console.error('讀不到私鑰檔:' + keyPath);
  process.exit(1);
}

const now = new Date();
const expDate = new Date(now.getFullYear(), now.getMonth() + months, now.getDate(), now.getHours(), now.getMinutes());
const exp = Math.floor(expDate.getTime() / 1000);

const payload = Buffer.from('exp=' + exp + ';id=' + id, 'utf8');
const sig = crypto.sign('sha256', payload, privateKey); // RSA SHA256 (PKCS1v1.5) == Java SHA256withRSA
const b64u = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const license = b64u(payload) + '.' + b64u(sig);

console.log('識別字 :', id || '(無)');
console.log('到期日 :', expDate.toLocaleString());
console.log('授權碼 :');
console.log(license);
