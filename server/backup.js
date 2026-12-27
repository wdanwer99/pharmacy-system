'use strict';
// Database backups: a consistent copy of the SQLite file via `VACUUM INTO`.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { bad } = require('./http');

const NAME_RE = /^pharmacy-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(-[a-z]+)?\.db$/;

function stamp() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function createBackup(db, dir, tag = '') {
  fs.mkdirSync(dir, { recursive: true });
  let file = path.join(dir, `pharmacy-${stamp()}${tag ? '-' + tag : ''}.db`);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  // Backups travel on USB drives: they must not carry login sessions.
  const copy = new DatabaseSync(file);
  try {
    copy.exec('PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON; DELETE FROM sessions; VACUUM;');
  } finally {
    copy.close();
  }
  return path.basename(file);
}

function listBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => NAME_RE.test(f))
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { name: f, size: st.size, created_at: st.mtime.toISOString() };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** Keep the newest `keep` automatic backups; manual ones are never pruned. */
function pruneBackups(dir, keep = 30) {
  const autos = listBackups(dir).filter((b) => b.name.endsWith('-auto.db'));
  for (const b of autos.slice(keep)) fs.unlinkSync(path.join(dir, b.name));
}

function isValidName(name) {
  return NAME_RE.test(name);
}

const SQLITE_HEADER = 'SQLite format 3\0';
const REQUIRED_TABLES = ['users', 'settings', 'medicines'];
const NOT_A_BACKUP = 'الملف ليس نسخة احتياطية صالحة لنظام الصيدلية';

/** Throws (400) unless `file` is an intact pharmacy database; leaves it as one self-contained file. */
function checkPharmacyDatabase(file) {
  let db;
  try {
    db = new DatabaseSync(file);
    const integrity = Object.values(db.prepare('PRAGMA integrity_check').get())[0];
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name));
    if (integrity !== 'ok' || !REQUIRED_TABLES.every((t) => tables.has(t))) throw new Error('invalid');
    db.exec('PRAGMA journal_mode = DELETE');
  } catch {
    throw bad(NOT_A_BACKUP);
  } finally {
    db?.close();
  }
}

function removeJournal(dbFile) {
  for (const ext of ['-wal', '-shm', '-journal']) fs.rmSync(dbFile + ext, { force: true });
}

/**
 * Replace the live database with an uploaded backup file (`data`, a Buffer) while the server runs.
 * The file is checked first. The current data is saved as a "prerestore" backup, so a restore can itself
 * be undone by restoring that file. Everyone is logged out: the restored data has its own users.
 * `live` = db.swappableDatabase(...); `open(file)` opens and upgrades a database (db.openDatabase).
 * Returns the name of the prerestore backup.
 */
function restoreDatabase(live, data, { dbFile, backupDir, open }) {
  if (data.length < 512 || data.subarray(0, 16).toString('latin1') !== SQLITE_HEADER) throw bad(NOT_A_BACKUP);
  const upload = `${dbFile}.upload-${Date.now()}`; // next to the database, so it can be renamed into place
  fs.writeFileSync(upload, data);
  try {
    checkPharmacyDatabase(upload);
  } catch (err) {
    fs.rmSync(upload, { force: true });
    removeJournal(upload);
    throw err;
  }

  const saved = createBackup(live.db, backupDir, 'prerestore');
  // All synchronous from here to the swap: no other request can run against the closed connection.
  live.db.close();
  try {
    removeJournal(dbFile);
    fs.renameSync(upload, dbFile);
    const next = open(dbFile);
    next.exec('DELETE FROM sessions');
    live.swap(next);
  } catch (err) {
    // The file passed the checks but could not be put in place, opened or upgraded: put the previous data back.
    console.error('[restore] failed, putting the previous data back:', err);
    fs.rmSync(upload, { force: true });
    removeJournal(dbFile);
    fs.copyFileSync(path.join(backupDir, saved), dbFile);
    live.swap(open(dbFile));
    throw bad('تعذر استعادة النسخة الاحتياطية — بقيت البيانات كما كانت');
  }
  return saved;
}

module.exports = { createBackup, listBackups, pruneBackups, isValidName, restoreDatabase };
