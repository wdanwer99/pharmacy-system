'use strict';
// Entry point: `node server/index.js` (or start.bat / start.sh).
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('./db');
const { createApp } = require('./app');
const backup = require('./backup');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`يتطلب النظام Node.js الإصدار 22.13 أو أحدث (المثبت: ${process.versions.node}).`);
  console.error('Node.js 22.13 or newer is required. Download the LTS version from https://nodejs.org');
  process.exit(1);
}

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT) || 3000;
// Only this computer can connect by default. The connection is plain HTTP (no encryption), so
// set HOST=0.0.0.0 only if other devices on a trusted, private network really need access.
const HOST = process.env.HOST || '127.0.0.1';
const DB_FILE = process.env.DB_FILE || path.join(ROOT, 'data', 'pharmacy.db');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(ROOT, 'backups');

const db = openDatabase(DB_FILE);
const handler = createApp({ db, config: { backupDir: BACKUP_DIR } });

function autoBackup() {
  try {
    const name = backup.createBackup(db, BACKUP_DIR, 'auto');
    backup.pruneBackups(BACKUP_DIR, 30);
    console.log(`[backup] ${name}`);
  } catch (err) {
    console.error('[backup] failed:', err.message);
  }
}
autoBackup();
setInterval(autoBackup, 12 * 60 * 60 * 1000).unref();

const server = http.createServer((req, res) => {
  handler(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`المنفذ ${PORT} مستخدم — ربما النظام يعمل بالفعل. افتح المتصفح على http://localhost:${PORT}`);
  } else console.error(err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('==============================================');
  console.log('  نظام إدارة الصيدلية يعمل الآن');
  console.log(`  على هذا الجهاز:  http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && HOST === '0.0.0.0') console.log(`  من جهاز آخر في الشبكة: http://${a.address}:${PORT}`);
    }
  }
  console.log('  لا تغلق هذه النافذة أثناء العمل');
  console.log('==============================================');
});

function shutdown() {
  console.log('\nإيقاف النظام...');
  server.close();
  try {
    db.close();
  } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
