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
  const n = Number(typeof v === 'string' ? v.replace(/,/g, '') : v); // accept "1,250.50"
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

/**
 * Bankak transaction number(s), or null. One sale can be paid by several transfers, so several numbers may be
 * given, separated by commas, spaces, "+" or "/". Each is 4-20 letters/digits (the last 4 digits or the full
 * number). Arabic digits become 0-9, letters are upper-cased and dashes removed, so the same number always
 * matches. Stored as "1234, 5678".
 */
function bankRef(v) {
  const s = (v == null ? '' : String(v))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/-/g, '')
    .toUpperCase();
  const refs = s.split(/[\s,،;+/]+/).filter(Boolean);
  if (!refs.length) return null;
  if (refs.length > 10) throw bad('أقصى عدد لأرقام عمليات بنكك في الحقل هو 10');
  const badRef = refs.find((r) => !/^[A-Z0-9]{4,20}$/.test(r));
  if (badRef) throw bad(`رقم عملية بنكك "${badRef}" غير صحيح: كل رقم من 4 إلى 20 خانة (أرقام أو حروف إنجليزية)، وافصل بين الأرقام بفاصلة أو مسافة`);
  return [...new Set(refs)].join(', ');
}

/** A Bankak account number, or null. Arabic digits become 0-9; spaces and dashes are removed. */
function bankAccount(v) {
  const s = (v == null ? '' : String(v))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/[\s-]/g, '')
    .toUpperCase();
  if (!s) return null;
  if (!/^[A-Z0-9]{4,30}$/.test(s)) throw bad('رقم حساب بنكك غير صحيح: من 4 إلى 30 خانة (أرقام أو حروف إنجليزية)');
  return s;
}

/** The separate numbers in a stored bank_ref ("1234, 5678" -> ["1234", "5678"]). */
const bankRefList = (s) => (s ? String(s).split(/,\s*/).filter(Boolean) : []);

const bool = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Local date as YYYY-MM-DD (server's timezone). */
function today(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

module.exports = { text, money, int, date, id, bankRef, bankRefList, bankAccount, bool, round2, today };
