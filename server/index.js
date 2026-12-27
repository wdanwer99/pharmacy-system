'use strict';
// Entry point: `node server/index.js` (or start.bat / start.sh).
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, swappableDatabase } = require('./db');
const { createApp } = require('./app');
const backup = require('./backup');
const { loadCertificate } = require('./tls');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`يتطلب النظام Node.js الإصدار 22.13 أو أحدث (المثبت: ${process.versions.node}).`);
  console.error('Node.js 22.13 or newer is required. Download the LTS version from https://nodejs.org');
  process.exit(1);
}

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT) || 3000;
// A second, HTTPS port for the phone scanner page (phones only allow the camera over HTTPS). 0 turns it off.
const HTTPS_PORT = process.env.HTTPS_PORT === undefined ? 3443 : Number(process.env.HTTPS_PORT) || 0;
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
// Where the HTTPS port listens: the same as HOST unless HTTPS_HOST says otherwise. HTTPS_HOST=0.0.0.0 lets
// phones on the pharmacy Wi-Fi reach the (encrypted) scanner page while plain http stays on this computer.
const HTTPS_HOSTS = process.env.HTTPS_HOST
  ? process.env.HTTPS_HOST.split(',').map((h) => h.trim()).filter(Boolean)
  : HOSTS;
const DB_FILE = process.env.DB_FILE || path.join(ROOT, 'data', 'pharmacy.db');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(ROOT, 'backups');

const openDb = (file) => openDatabase(file, { backupDir: BACKUP_DIR });
// Swappable, so Settings → restore can replace the data while the server runs (see backup.restoreDatabase).
const live = swappableDatabase(openDb(DB_FILE));
const { db } = live;

let tlsOptions = null;
if (HTTPS_PORT) {
  try {
    tlsOptions = loadCertificate(path.dirname(DB_FILE));
  } catch (err) {
    console.error('[https] could not prepare the certificate, the phone scanner will not work:', err.message);
  }
}
const isLoopback = (h) => h === '127.0.0.1' || h === 'localhost' || h === '::1';
/** The addresses other devices can reach this computer at, for servers listening on `hosts`. */
function otherDeviceAddresses(hosts = HOSTS) {
  const out = [];
  for (const host of hosts) {
    if (host === '0.0.0.0') {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
      }
    } else if (!isLoopback(host)) out.push(host);
  }
  return [...new Set(out)];
}
const handler = createApp({
  db,
  config: {
    backupDir: BACKUP_DIR,
    httpsPort: tlsOptions ? HTTPS_PORT : 0,
    phoneAddresses: () => otherDeviceAddresses(HTTPS_HOSTS),
    restoreDatabase: (data) => backup.restoreDatabase(live, data, { dbFile: DB_FILE, backupDir: BACKUP_DIR, open: openDb }),
  },
});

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

// HTTPS is an extra: if its port is taken the system still runs; only the phone camera page does not.
// 0.0.0.0 already covers every address; binding others next to it would clash.
const httpsBind = HTTPS_HOSTS.includes('0.0.0.0') ? ['0.0.0.0'] : HTTPS_HOSTS;
const httpsServers = tlsOptions
  ? httpsBind.map((host) => {
      const server = https.createServer(tlsOptions, onRequest);
      server.on('error', (err) => {
        console.error(`[https] ${host}:${HTTPS_PORT} ${err.code === 'EADDRINUSE' ? 'المنفذ مستخدم' : err.message}`);
        console.error('        ماسح الباركود بكاميرا الهاتف لن يعمل. The phone camera scanner will not work.');
      });
      server.listen(HTTPS_PORT, host);
      return server;
    })
  : [];

Promise.all(servers.map((s) => new Promise((r) => s.once('listening', r)))).then(() => {
  console.log('==============================================');
  console.log('  نظام إدارة الصيدلية يعمل الآن');
  console.log(`  على هذا الجهاز:  http://localhost:${PORT}`);
  for (const a of otherDeviceAddresses()) {
    console.log(`  من الهاتف / جهاز آخر:  http://${a}:${PORT}`);
  }
  if (tlsOptions) {
    for (const a of otherDeviceAddresses(HTTPS_HOSTS)) {
      console.log(`  ماسح الباركود بالهاتف:  https://${a}:${HTTPS_PORT}/#/scanner`);
    }
  }
  console.log('  لا تغلق هذه النافذة أثناء العمل');
  console.log('==============================================');
});

function shutdown() {
  console.log('\nإيقاف النظام...');
  for (const s of [...servers, ...httpsServers]) s.close();
  try {
    db.close();
  } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
