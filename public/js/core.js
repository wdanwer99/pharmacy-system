// Shared helpers: API calls, safe HTML templating, formatting, modals, toasts.

export const state = { user: null, settings: {} };

// ---------- API ----------
/** `background`: a timed refresh the page makes by itself — it does not count as the user being active. */
export async function api(method, url, body, { background = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (background) headers['X-Background'] = '1';
  const res = await fetch(url, {
    method,
    headers,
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
/** GET for timed refreshes (badges, alerts, price checks): keeps the session from counting as in use. */
export const bgGET = (u) => api('GET', u, undefined, { background: true });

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
export const money = (n) => `${Number(n) < 0 ? '\u200e' : ''}${num(n)} ${state.settings.currency || 'ج.س'}`;
export const moneyH = (n) => html`<span class="money"><span dir="ltr">${num(n)}</span> <small>${state.settings.currency || 'ج.س'}</small></span>`;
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
export const PAYMENT_LABELS = { cash: 'نقداً', bank: 'تحويل بنكي (بنكك)', card: 'بطاقة', credit: 'آجل (دين)', split: 'بنكك + نقداً' };
/** The Bankak and cash parts of a split-payment sale, from its payment rows. */
export function splitParts(sale) {
  const sum = (m) => (sale.payments || []).filter((p) => p.method === m && p.amount > 0).reduce((a, p) => a + p.amount, 0);
  return { bank: sum('bank'), cash: sum('cash') };
}
export const ROLE_LABELS = { admin: 'مدير', pharmacist: 'صيدلي' };
/** How a customer paid. */
export const RECEIPT_LABELS = { cash: 'نقداً', bank: 'تحويل بنكي (بنكك)', card: 'بطاقة' };
/** Where money paid out came from. */
export const PAYOUT_LABELS = { bank: 'تحويل بنكي', cash: 'نقداً من خارج الدرج', drawer: 'من درج الكاشير' };

export function expiryBadge(date) {
  if (!date) return '';
  const d = daysUntil(date);
  const days = Number(state.settings.expiry_alert_days) || 90;
  const cls = d < 0 ? 'danger' : d <= days ? 'warn' : 'ok';
  const label = d < 0 ? 'منتهي' : d <= days ? `${d} يوم` : '';
  return html`<span class="badge ${cls}" title="${date}">${ltr(date)}${label ? html` · ${label}` : ''}</span>`;
}

export const isAdmin = () => state.user?.role === 'admin';
/** May change the price of a line at the till: the admin, or a pharmacist the admin allowed (never below cost). */
export const canEditSalePrice = () => isAdmin() || state.user?.can_edit_sale_price === 1;

// ---------- Profit percentage (same rules as server/pricing.js) ----------
/** The step every sale price is rounded up to (setting price_round_to, e.g. 1,000: 1,200 -> 2,000); 0 = off. */
export const priceStep = () => {
  const n = Number(state.settings.price_round_to);
  return n > 0 ? n : 0;
};
export function roundPrice(price) {
  const p = Math.round((Number(price) + Number.EPSILON) * 100) / 100;
  const step = priceStep();
  return p > 0 && step > 0 ? Math.ceil(p / step) * step : p;
}
/** cost + percent, rounded up to the next step (so never below cost). */
export const markupPrice = (cost, percent) => roundPrice(cost * (1 + percent / 100));
/** Show a typed sale price as it will be saved (rounded up) once the admin leaves the box. */
export function roundPriceInputs(root) {
  root.addEventListener('change', (e) => {
    const el = e.target;
    if (!['sell_price', 'pack_price'].includes(el.name) || el.readOnly || el.value === '') return;
    const n = Number(el.value);
    if (!Number.isFinite(n) || roundPrice(n) === n) return;
    el.value = roundPrice(n);
    el.dispatchEvent(new Event('input', { bubbles: true })); // a strip price that follows the box price updates too
  });
}
/** One line telling the admin how a typed price will be rounded ('' when rounding is off). */
export function priceRoundHint() {
  const step = priceStep();
  if (!step) return '';
  const example = step * 1.2;
  return `تُقرَّب أسعار البيع لأعلى إلى أقرب ${num(step)} (مثال: ${num(example)} ← ${num(roundPrice(example))}).`;
}
/** The default profit percentage, or null when it is off (admins only; pharmacists never receive it). */
export function defaultMarkup() {
  const v = state.settings.default_markup_percent;
  return v == null || String(v).trim() === '' ? null : Number(v);
}
/**
 * How a medicine is priced: 'default' (the default percentage), 'offset' (the default with a difference,
 * markup_offset), 'custom' (its own fixed percentage) or 'manual'. Keep in sync with server/pricing.js.
 */
export const priceMode = (m) =>
  m?.price_manual ? 'manual' : m?.markup_percent != null ? 'custom' : m?.markup_offset != null ? 'offset' : 'default';
/** The default percentage with a difference: never below 0%, null without a default percentage. */
export function withOffset(offset) {
  const d = defaultMarkup();
  return d == null ? null : Math.max(0, d + Number(offset || 0));
}
/** The percentage that prices a medicine, or null when its price is typed by hand. */
export function markupOf(m) {
  const mode = priceMode(m);
  if (mode === 'manual') return null;
  if (mode === 'custom') return m.markup_percent;
  return mode === 'offset' ? withOffset(m.markup_offset) : defaultMarkup();
}
/** A difference from the default percentage as text: "+4.5" or "−4.82". */
export const offsetText = (o) => `${Number(o) < 0 ? '−' : '+'}${num(Math.abs(Math.round(Number(o) * 100) / 100))}`;
/** Short description of how a medicine is priced, for the admin. */
export function pricingLabel(m) {
  const mode = priceMode(m);
  if (mode === 'manual') return 'سعر يدوي';
  if (mode === 'custom') return `نسبة ربح خاصة ${num(Math.round(m.markup_percent * 100) / 100)}%`;
  const d = defaultMarkup();
  if (d == null) return 'سعر يدوي (لا توجد نسبة عامة)';
  if (mode === 'offset') {
    return `النسبة العامة ${num(d)}% ${offsetText(m.markup_offset)} = ${num(Math.round(withOffset(m.markup_offset) * 100) / 100)}%`;
  }
  return `النسبة العامة ${num(d)}%`;
}

// ---------- Boxes and strips ----------
// A medicine with boxes (pack_size > 1) keeps its stock, strip price (sell_price) and cost per strip;
// pack_price is the price of a whole box.
export const BOX = 'علبة';
/** Strips in one box (1 = the medicine has no boxes). */
export const packOf = (m) => (m && m.pack_size > 1 ? m.pack_size : 1);
/** Name of the small unit of a medicine with boxes. */
export const stripName = (m) => (m?.unit && m.unit !== BOX ? m.unit : 'شريط');
/** "10 شرائط", "2 شريطان", "12 شريطاً" — how many strips a box holds, in words a cashier reads naturally. */
export function stripsCount(n, m) {
  const name = stripName(m);
  if (name !== 'شريط') return `${num(n)} ${name}`;
  if (n === 1) return '1 شريط';
  if (n === 2) return 'شريطان';
  return `${num(n)} ${n <= 10 ? 'شرائط' : 'شريطاً'}`;
}
/** Label of the box option at the till: "علبة (10 شرائط)". */
export const boxLabel = (m) => `${BOX} (${stripsCount(packOf(m), m)})`;
/** A quantity of strips as boxes + strips, e.g. "3 علبة + 2 شريط". Plain number for medicines without boxes. */
export function stockText(qty, m) {
  const n = packOf(m);
  qty = Number(qty) || 0;
  if (n === 1 || qty < 0) return num(qty);
  const boxes = Math.floor(qty / n);
  const rest = qty - boxes * n;
  const parts = [boxes ? `${num(boxes)} ${BOX}` : '', rest || !boxes ? `${num(rest)} ${stripName(m)}` : ''];
  return parts.filter(Boolean).join(' + ');
}
/** A sold line (sale_items row) as "2 علبة" / "3 شريط" / "5". */
export function soldQtyText(item) {
  if (item.pack_size > 1) return `${num(item.quantity / item.pack_size)} ${BOX}`;
  return item.medicine_pack_size > 1 ? `${num(item.quantity)} ${stripName(item)}` : num(item.quantity);
}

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
  const rows = (err?.details || []).filter((d) => d && d.row !== undefined);
  if (rows.length) msg += '\n' + rows.map((d) => `سطر ${d.row}: ${d.message}`).join('\n');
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
  // Once something was typed, only ✕ / cancel / save close the dialog: Esc (often pressed to hide a field's
  // suggestion list or date picker) and clicks outside would throw the entry away.
  let dirty = false;
  wrap.addEventListener('input', () => (dirty = true));
  wrap.addEventListener('change', () => (dirty = true));
  const onKey = (e) => {
    if (e.key === 'Escape' && document.body.lastElementChild === wrap && !dirty) {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  // Close on the backdrop only when the press both started and ended on it (not a drag into or out of the dialog).
  let downOutside = false;
  let upOutside = false;
  wrap.addEventListener('mousedown', (e) => (downOutside = e.target === wrap));
  wrap.addEventListener('mouseup', (e) => (upOutside = e.target === wrap));
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]') || (e.target === wrap && downOutside && upOutside && !dirty)) close();
    downOutside = upOutside = false;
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

// ---- Money inputs: <input data-money> shows thousands separators while typing (1,250,000.50) ----
// The box shows the commas, but el.value still reads the plain number ("1250000.50"), and setting
// el.value = 1250 shows "1,250" — so page code and formData() work exactly as with type="number".
const nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

/** Plain number text from what was typed: Arabic digits → Latin, only digits and one dot, no commas. */
export function parseMoneyText(s) {
  const t = String(s ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/[^\d.]/g, '');
  const dot = t.indexOf('.');
  return dot < 0 ? t : t.slice(0, dot + 1) + t.slice(dot + 1).replace(/\./g, '');
}

/** "1250000.5" → "1,250,000.5" (the decimals stay as typed). */
function formatMoneyText(raw) {
  const [int, dec] = raw.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return dec === undefined ? grouped : `${grouped}.${dec}`;
}

/** A text box has no built-in min/max check, so report them as a custom validity message. */
function checkMoneyRange(el) {
  const raw = el.value;
  const n = Number(raw);
  const min = el.getAttribute('min');
  const max = el.getAttribute('max');
  let msg = '';
  if (raw !== '' && min !== null && n < Number(min)) msg = `القيمة يجب أن تكون ${num(min)} أو أكثر`;
  else if (raw !== '' && max !== null && n > Number(max)) msg = `القيمة يجب ألا تتجاوز ${num(max)}`;
  el.setCustomValidity(msg);
}

function enhanceMoneyInput(el) {
  if (el._money) return;
  el._money = true;
  Object.defineProperty(el, 'value', {
    configurable: true,
    get() {
      return parseMoneyText(nativeValue.get.call(this));
    },
    set(v) {
      nativeValue.set.call(this, formatMoneyText(parseMoneyText(v)));
      checkMoneyRange(this);
    },
  });
  el.value = nativeValue.get.call(el); // format the initial value
}

/** Reformat while typing and keep the caret after the same digit. */
function onMoneyInput(e) {
  const el = e.target;
  if (!el._money) return;
  const shown = nativeValue.get.call(el);
  const caret = el.selectionStart ?? shown.length;
  const before = parseMoneyText(shown.slice(0, caret)).length;
  el.value = shown;
  const out = nativeValue.get.call(el);
  let pos = 0;
  for (let seen = 0; pos < out.length && seen < before; pos++) if (out[pos] !== ',') seen++;
  el.setSelectionRange(pos, pos);
}

/** Turn every current and future <input data-money> into a comma-formatted money box. Call once at startup. */
export function installMoneyInputs() {
  const scan = (node) => {
    if (node.matches?.('input[data-money]')) enhanceMoneyInput(node);
    node.querySelectorAll?.('input[data-money]').forEach(enhanceMoneyInput);
  };
  scan(document.body);
  new MutationObserver((list) => {
    for (const m of list) m.addedNodes.forEach((n) => n.nodeType === 1 && scan(n));
  }).observe(document.body, { childList: true, subtree: true });
  document.addEventListener('input', onMoneyInput, true); // capture: format before page handlers read it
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

/**
 * Build an Excel workbook with one right-to-left sheet. Strings stay text (so "0042" keeps its zeros)
 * and numbers stay numbers (so Excel can sum them).
 */
export async function buildXlsx(sheetName, headers, rows, widths = []) {
  const XLSX = await loadXlsx();
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows.map((r) => r.map((v) => v ?? ''))]);
  ws['!cols'] = headers.map((_, i) => ({ wch: widths[i] || 16 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  wb.Workbook = { Views: [{ RTL: true }] };
  return { XLSX, wb };
}

/** Download rows as a real .xlsx file. */
export async function downloadXlsx(filename, sheetName, headers, rows, widths) {
  const { XLSX, wb } = await buildXlsx(sheetName, headers, rows, widths);
  XLSX.writeFile(wb, filename);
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
