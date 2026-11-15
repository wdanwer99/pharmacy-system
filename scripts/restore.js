'use strict';
// Restore the database from a backup file. STOP THE SERVER FIRST.
//   npm run restore -- backups/pharmacy-2026-01-01_10-00-00-auto.db
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DB_FILE = process.env.DB_FILE || path.join(ROOT, 'data', 'pharmacy.db');
const src = process.argv[2];

if (!src || !fs.existsSync(src)) {
  console.error('حدد ملف النسخة الاحتياطية. مثال:');
  console.error('  npm run restore -- backups\\pharmacy-2026-01-01_10-00-00-auto.db');
  process.exit(1);
}

// Make sure the file is a valid pharmacy database before replacing anything.
try {
  const test = new DatabaseSync(src, { readOnly: true });
  const ok = test.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='medicines'").get();
  const integrity = test.prepare('PRAGMA integrity_check').get();
  test.close();
  if (!ok || Object.values(integrity)[0] !== 'ok') throw new Error('invalid');
} catch {
  console.error('الملف ليس نسخة احتياطية صالحة لنظام الصيدلية.');
  process.exit(1);
}

fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
if (fs.existsSync(DB_FILE)) {
  const keep = DB_FILE.replace(/\.db$/, '') + `-before-restore-${Date.now()}.db`;
  fs.copyFileSync(DB_FILE, keep);
  console.log('تم حفظ نسخة من البيانات الحالية في: ' + keep);
}
for (const ext of ['-wal', '-shm']) {
  if (fs.existsSync(DB_FILE + ext)) fs.unlinkSync(DB_FILE + ext);
}
fs.copyFileSync(src, DB_FILE);
console.log('تمت الاستعادة بنجاح. شغّل النظام الآن.');
