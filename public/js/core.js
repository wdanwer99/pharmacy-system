// Shared helpers: API calls, safe HTML templating, formatting, modals, toasts.

export const state = { user: null, settings: {} };

// ---------- API ----------
export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (res.status === 401 && url !== '/api/login') {
    state.user = null;
    window.dispatchEvent(new Event('auth-required'));
  }
  if (!res.ok) {
    const err = new Error(data?.error || `خطأ (${res.status})`);
    err.status = res.status;
    err.details = data?.details;
    throw err;
  }
  return data;
}
export const GET = (u) => api('GET', u);
export const POST = (u, b = {}) => api('POST', u, b);
export const PUT = (u, b = {}) => api('PUT', u, b);
export const DEL = (u) => api('DELETE', u, {});

export function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}

// ---------- Safe HTML ----------
class Raw {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}
export const raw = (s) => new Raw(String(s));
export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function renderVal(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(renderVal).join('');
  return esc(v);
}
/** Tagged template that escapes every interpolated value unless wrapped in raw() / html``. */
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < vals.length) out += renderVal(vals[i]);
  });
  return new Raw(out);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- Formatting ----------
const numFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
export const num = (n) => numFmt.format(Number(n) || 0);
export const money = (n) => `${num(n)} ${state.settings.currency || 'ج.س'}`;
export const moneyH = (n) => html`<span class="money">${num(n)} <small>${state.settings.currency || 'ج.س'}</small></span>`;
export const ltr = (s) => html`<span dir="ltr" class="ltr">${s ?? ''}</span>`;
export const dateOnly = (s) => (s ? String(s).slice(0, 10) : '');
export const dateTime = (s) => (s ? String(s).replace('T', ' ').slice(0, 16) : '');
export function today(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function daysUntil(dateStr) {
  const a = new Date(today() + 'T00:00:00');
  const b = new Date(dateStr + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}
export const PAYMENT_LABELS = { cash: 'نقداً', bank: 'تحويل بنكي (بنكك)', card: 'بطاقة', credit: 'آجل (دين)' };
export const ROLE_LABELS = { admin: 'مدير', pharmacist: 'صيدلي' };

export function expiryBadge(date) {
  if (!date) return '';
  const d = daysUntil(date);
  const days = Number(state.settings.expiry_alert_days) || 90;
  const cls = d < 0 ? 'danger' : d <= days ? 'warn' : 'ok';
  const label = d < 0 ? 'منتهي' : d <= days ? `${d} يوم` : '';
  return html`<span class="badge ${cls}" title="${date}">${ltr(date)}${label ? html` · ${label}` : ''}</span>`;
}

export const isAdmin = () => state.user?.role === 'admin';

// ---------- Toasts ----------
export function toast(message, type = 'ok') {
  let box = $('#toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    document.body.append(box);
  }
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = message;
  box.append(t);
  const ms = type === 'error' || type === 'warn' ? 5000 : 2500;
  setTimeout(() => t.classList.add('hide'), ms);
  setTimeout(() => t.remove(), ms + 600);
}
export function showError(err) {
  let msg = err?.message || String(err);
  if (err?.details?.length) msg += '\n' + err.details.map((d) => `سطر ${d.row}: ${d.message}`).join('\n');
  toast(msg, 'error');
}

// ---------- Modals ----------
export function modal({ title, body, wide = false, onMount, actions }) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = html`
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <header><h3>${title}</h3><button type="button" class="icon-btn" data-close aria-label="إغلاق">✕</button></header>
      <div class="modal-body">${body}</div>
      ${actions ? html`<footer>${actions}</footer>` : ''}
    </div>`;
  const prevFocus = document.activeElement;
  const close = () => {
    wrap.remove();
    document.removeEventListener('keydown', onKey, true);
    prevFocus?.focus?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && document.body.lastElementChild === wrap) {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  wrap.addEventListener('mousedown', (e) => {
    if (e.target === wrap) wrap.dataset.downOutside = '1';
  });
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]') || (e.target === wrap && wrap.dataset.downOutside)) close();
    delete wrap.dataset.downOutside;
  });
  document.body.append(wrap);
  const root = $('.modal', wrap);
  onMount?.(root, close);
  const first = $('[autofocus], input:not([type=hidden]), select, textarea', root);
  first?.focus();
  return { root, close };
}

export function confirmDialog(message, { okText = 'تأكيد', danger = false, input = null } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const { root, close } = modal({
      title: 'تأكيد',
      body: html`<p class="pre">${message}</p>${input ? html`<label class="field"><span>${input}</span><input name="answer"></label>` : ''}`,
      actions: html`<button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${okText}</button>
        <button class="btn" data-close>إلغاء</button>`,
      onMount(r, c) {
        $('[data-ok]', r).addEventListener('click', () => {
          done = true;
          const v = input ? $('[name=answer]', r).value : true;
          c();
          resolve(v);
        });
      },
    });
    const obs = new MutationObserver(() => {
      if (!root.isConnected) {
        obs.disconnect();
        if (!done) resolve(false);
      }
    });
    obs.observe(document.body, { childList: true });
    if (!input) $('[data-ok]', root).focus();
    void close;
  });
}

/** Read a <form> into a plain object (checkboxes become booleans). */
export function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'radio') {
      if (el.checked) o[el.name] = el.value;
    } else o[el.name] = el.value;
  }
  return o;
}

/** Disable the submit button while an async action runs. */
export async function busy(btn, fn) {
  if (btn) btn.disabled = true;
  try {
    return await fn();
  } catch (err) {
    showError(err);
  } finally {
    if (btn) btn.disabled = false;
  }
}

export function debounce(fn, ms = 250) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function field(label, input, hint) {
  return html`<label class="field"><span>${label}</span>${input}${hint ? html`<small class="hint">${hint}</small>` : ''}</label>`;
}

export function empty(msg = 'لا توجد بيانات') {
  return html`<div class="empty">${msg}</div>`;
}

export function setTitle(t) {
  document.title = `${t} — ${state.settings.pharmacy_name || 'الصيدلية'}`;
}

/** Download rows as CSV (opens in Excel with Arabic intact thanks to the BOM). */
export function downloadCsv(filename, headers, rows) {
  const escCell = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = '﻿' + [headers, ...rows].map((r) => r.map(escCell).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// SheetJS (public/vendor/xlsx.full.min.js, v0.20.3, Apache-2.0) is ~1 MB, so it is loaded only when needed.
let xlsxLib = null;
function loadXlsx() {
  xlsxLib ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/xlsx.full.min.js';
    s.onload = () => resolve(window.XLSX);
    s.onerror = () => {
      xlsxLib = null;
      s.remove();
      reject(new Error('تعذر تحميل قارئ ملفات Excel'));
    };
    document.head.append(s);
  });
  return xlsxLib;
}

/** Read the first sheet of a .xlsx/.xls file, or a .csv file, as rows of trimmed strings. Dates become YYYY-MM-DD. */
export async function readSpreadsheet(file) {
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') return parseCsv(await file.text());
  const XLSX = await loadXlsx();
  let wb;
  try {
    wb = XLSX.read(await file.arrayBuffer(), { cellNF: true, cellDates: false, dense: false });
  } catch {
    throw new Error('تعذر قراءة الملف — تأكد أنه ملف Excel صحيح (.xlsx) أو CSV');
  }
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws || !ws['!ref']) return [];
  const pad = (n) => String(n).padStart(2, '0');
  const cellText = (cell) => {
    if (!cell || cell.v == null) return '';
    if (cell.t === 'n' && cell.z && XLSX.SSF.is_date(cell.z)) {
      const d = XLSX.SSF.parse_date_code(cell.v);
      return `${d.y}-${pad(d.m)}-${pad(d.d)}`;
    }
    if (cell.t === 'b') return cell.v ? '1' : '0';
    if (cell.t === 'e') return '';
    return String(cell.v).trim();
  };
  const range = XLSX.utils.decode_range(ws['!ref']);
  const rows = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const row = [];
    for (let c = range.s.c; c <= range.e.c; c++) row.push(cellText(ws[XLSX.utils.encode_cell({ r, c })]));
    if (row.some((x) => x !== '')) rows.push(row);
  }
  return rows;
}

/** Minimal CSV parser (handles quotes, commas, newlines). */
export function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === ';' || c === '\t') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}
