'use strict';
// Settings → restore: an uploaded backup file replaces the live data while the server runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase, swappableDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const backup = require('../server/backup');

let server, base, db, dir, backupDir, dbFile;
let cookie = '';

async function call(method, url, body, headers = { 'Content-Type': 'application/json' }) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, Cookie: cookie },
    body: body === undefined ? undefined : headers['Content-Type'] === 'application/json' ? JSON.stringify(body) : body,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, data: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const restore = (data, confirm = 'استعادة') =>
  call('POST', '/api/backups/restore?confirm=' + encodeURIComponent(confirm), data, { 'Content-Type': 'application/octet-stream' });
const names = () => db.prepare('SELECT name FROM medicines ORDER BY name').all().map((m) => m.name);

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharm-restore-'));
  backupDir = path.join(dir, 'backups');
  dbFile = path.join(dir, 'data', 'pharmacy.db');
  const open = (f) => openDatabase(f, { backupDir });
  const live = swappableDatabase(open(dbFile));
  db = live.db;
  const restoreDatabase = (data) => backup.restoreDatabase(live, data, { dbFile, backupDir, open });
  server = http.createServer(createApp({ db, config: { backupDir, restoreDatabase } }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;

  await call('POST', '/api/login', { username: 'admin', password: 'admin123' });
  await call('POST', '/api/me/password', { current_password: 'admin123', new_password: 'secret1' });
});
test.after(() => {
  server.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('restoring an uploaded backup replaces the data, keeps the old data as a backup and logs everyone out', async () => {
  db.prepare("INSERT INTO medicines (name) VALUES ('Amoxil')").run();
  const made = await call('POST', '/api/backups');
  assert.equal(made.status, 200);
  const file = (await call('GET', '/api/backups/' + made.data.name)).data;
  db.prepare("INSERT INTO medicines (name) VALUES ('Brufen')").run();
  assert.deepEqual(names(), ['Amoxil', 'Brufen']);

  const res = await restore(file);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.deepEqual(names(), ['Amoxil'], 'the data is the uploaded backup');
  assert.equal((await call('GET', '/api/me')).status, 401, 'the session ended with the old data');

  // The data from before the restore is kept as a backup that can be restored back.
  assert.match(res.data.saved, /-prerestore\.db$/);
  const before = new DatabaseSync(path.join(backupDir, res.data.saved), { readOnly: true });
  assert.equal(before.prepare('SELECT COUNT(*) AS n FROM medicines').get().n, 2);
  before.close();

  // The restored database is the one on disk, and it keeps working for writes.
  assert.equal((await call('POST', '/api/login', { username: 'admin', password: 'secret1' })).status, 200);
  db.prepare("INSERT INTO medicines (name) VALUES ('Cetal')").run();
  const disk = new DatabaseSync(dbFile, { readOnly: true });
  assert.deepEqual(disk.prepare('SELECT name FROM medicines ORDER BY name').all().map((m) => m.name), ['Amoxil', 'Cetal']);
  disk.close();
});

test('restore refuses files that are not pharmacy backups and leaves the data alone', async () => {
  const kept = names();
  const empty = path.join(dir, 'other.db');
  const other = new DatabaseSync(empty);
  other.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT); INSERT INTO notes (text) VALUES (zeroblob(1000));');
  other.close();

  assert.equal((await restore(Buffer.from('not a database at all'.repeat(50)))).status, 400);
  assert.equal((await restore(fs.readFileSync(empty))).status, 400, 'an SQLite file without the pharmacy tables');
  const header = Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(4096, 7)]);
  assert.equal((await restore(header)).status, 400, 'a damaged file');
  assert.deepEqual(names(), kept);
  assert.equal((await call('GET', '/api/me')).status, 200, 'still logged in');
  assert.deepEqual(fs.readdirSync(path.dirname(dbFile)).filter((f) => f.includes('upload')), [], 'no upload left behind');
});

test('a restore that fails after the checks puts the previous data back', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pharm-restore-fail-'));
  const file = path.join(d, 'pharmacy.db');
  const bdir = path.join(d, 'backups');
  let fail = true;
  const open = (f) => {
    if (fail && f === file && live) {
      fail = false;
      throw new Error('cannot open');
    }
    return openDatabase(f, { backupDir: bdir });
  };
  let live = null;
  live = swappableDatabase(open(file));
  live.db.prepare("INSERT INTO medicines (name) VALUES ('Keep')").run();
  const upload = fs.readFileSync(path.join(bdir, backup.createBackup(live.db, bdir, 'manual')));
  live.db.prepare("INSERT INTO medicines (name) VALUES ('Keep too')").run();

  assert.throws(() => backup.restoreDatabase(live, upload, { dbFile: file, backupDir: bdir, open }), /بقيت البيانات كما كانت/);
  assert.deepEqual(live.db.prepare('SELECT name FROM medicines ORDER BY name').all().map((m) => m.name), ['Keep', 'Keep too']);
  live.db.close();
  fs.rmSync(d, { recursive: true, force: true });
});

test('restore needs the confirmation word and a file upload, not JSON', async () => {
  const file = fs.readFileSync(dbFile);
  assert.equal((await restore(file, 'نعم')).status, 400);
  assert.equal((await call('POST', '/api/backups/restore?confirm=x', {})).status, 415);
  assert.equal((await call('POST', '/api/backups/restore', 'x', { 'Content-Type': 'text/plain' })).status, 415);
});
