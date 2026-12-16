// 驗證證據有沒有被竄改:node verify.js [evidence 資料夾]
const path = require('path');
const { verify } = require('./evidence');

const dir = path.resolve(process.argv[2] || process.env.EVIDENCE_DIR || path.join(__dirname, 'evidence'));
const r = verify(dir);
console.log(`證據資料夾:${dir}`);
console.log(`事件筆數:${r.count}   參照檔案:${r.files ?? 0}`);
console.log(`雜湊鏈最後一筆:${r.head ?? '-'}`);
if (r.ok) {
  console.log('✅ 完整,沒有被竄改');
} else {
  console.log('❌ 發現問題:');
  for (const p of r.problems) console.log('   - ' + p);
  process.exit(1);
}
