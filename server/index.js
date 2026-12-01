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
// By default: this computer, plus this computer's Tailscale address if Tailscale is running, so the
// owner's own phone can connect over the encrypted private Tailscale network (never the local Wi-Fi).
// HOST overrides this and may list several addresses separated by commas, e.g. "127.0.0.1,100.x.y.z".
function tailscaleAddresses() {
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (!/tailscale|utun/i.test(name)) continue;
    for (const a of list || []) {
      const [o1, o2] = a.address.split('.').map(Number);
      if (a.family === 'IPv4' && o1 === 100 && o2 >= 64 && o2 <= 127) found.push(a.address); // 100.64.0.0/10
    }
  }
  return found;
}
const HOSTS = process.env.HOST
  ? process.env.HOST.split(',').map((h) => h.trim()).filter(Boolean)
  : ['127.0.0.1', ...tailscaleAddresses()];
const DB_FILE = process.env.DB_FILE || path.join(ROOT, 'data', 'pharmacy.db');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(ROOT, 'backups');

const db = openDatabase(DB_FILE, { backupDir: BACKUP_DIR });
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

function onRequest(req, res) {
  handler(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
}

const isLoopback = (h) => h === '127.0.0.1' || h === 'localhost' || h === '::1';
const servers = HOSTS.map((host) => {
  const server = http.createServer(onRequest);
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`المنفذ ${PORT} مستخدم — ربما النظام يعمل بالفعل. افتح المتصفح على http://localhost:${PORT}`);
    } else if (err.code === 'EADDRNOTAVAIL') {
      console.error(`العنوان ${host} غير متاح على هذا الجهاز (هل Tailscale يعمل؟)`);
      console.error(`Address ${host} is not available on this computer (is Tailscale running?)`);
    } else console.error(err);
    process.exit(1);
  });
  server.listen(PORT, host);
  return server;
});

Promise.all(servers.map((s) => new Promise((r) => s.once('listening', r)))).then(() => {
  console.log('==============================================');
  console.log('  نظام إدارة الصيدلية يعمل الآن');
  console.log(`  على هذا الجهاز:  http://localhost:${PORT}`);
  for (const host of HOSTS) {
    if (host === '0.0.0.0') {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const a of list || []) {
          if (a.family === 'IPv4' && !a.internal) console.log(`  من جهاز آخر في الشبكة: http://${a.address}:${PORT}`);
        }
      }
    } else if (!isLoopback(host)) {
      console.log(`  من الهاتف / جهاز آخر:  http://${host}:${PORT}`);
    }
  }
  console.log('  لا تغلق هذه النافذة أثناء العمل');
  console.log('==============================================');
});

function shutdown() {
  console.log('\nإيقاف النظام...');
  for (const s of servers) s.close();
  try {
    db.close();
  } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
