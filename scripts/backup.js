'use strict';
// Make a backup copy of the database: `npm run backup` (or backup.bat).
// Optional argument: a folder to copy the backup to, e.g. a USB drive: `npm run backup -- E:\\`
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../server/db');
const { createBackup } = require('../server/backup');

const ROOT = path.join(__dirname, '..');
const DB_FILE = process.env.DB_FILE || path.join(ROOT, 'data', 'pharmacy.db');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(ROOT, 'backups');

if (!fs.existsSync(DB_FILE)) {
  console.error('لا توجد قاعدة بيانات بعد: ' + DB_FILE);
  process.exit(1);
}
const db = openDatabase(DB_FILE);
const name = createBackup(db, BACKUP_DIR, 'manual');
db.close();
console.log('تم إنشاء النسخة الاحتياطية: ' + path.join(BACKUP_DIR, name));

const target = process.argv[2];
if (target) {
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(path.join(BACKUP_DIR, name), path.join(target, name));
  console.log('وتم نسخها إلى: ' + path.join(target, name));
}
