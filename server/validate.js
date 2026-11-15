'use strict';
const { bad } = require('./http');

/** Trimmed string or null. Throws if `required` and empty. */
function text(v, label, { required = false, max = 500 } = {}) {
  const s = v == null ? '' : String(v).trim();
  if (!s) {
    if (required) throw bad(`الحقل "${label}" مطلوب`);
    return null;
  }
  if (s.length > max) throw bad(`الحقل "${label}" طويل جداً`);
  return s;
}

function money(v, label, { required = false, min = 0 } = {}) {
  if (v === '' || v == null) {
    if (required) throw bad(`الحقل "${label}" مطلوب`);
    return 0;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min) throw bad(`قيمة "${label}" غير صحيحة`);
  return Math.round(n * 100) / 100;
}

function int(v, label, { required = false, min = 0 } = {}) {
  if (v === '' || v == null) {
    if (required) throw bad(`الحقل "${label}" مطلوب`);
    return 0;
  }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw bad(`قيمة "${label}" يجب أن تكون عدداً صحيحاً`);
  return n;
}

function date(v, label, { required = false } = {}) {
  const s = v == null ? '' : String(v).trim();
  if (!s) {
    if (required) throw bad(`الحقل "${label}" مطلوب`);
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) {
    throw bad(`تاريخ "${label}" غير صحيح`);
  }
  return s;
}

function id(v, label) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad(`قيمة "${label}" غير صحيحة`);
  return n;
}

const bool = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Local date as YYYY-MM-DD (server's timezone). */
function today(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

module.exports = { text, money, int, date, id, bool, round2, today };
