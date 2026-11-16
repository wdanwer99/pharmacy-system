'use strict';
// Database backups: a consistent copy of the SQLite file via `VACUUM INTO`.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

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

module.exports = { createBackup, listBackups, pruneBackups, isValidName };
