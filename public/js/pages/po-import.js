// Fill a purchase order from an Excel/CSV sheet: read the rows, match each one to a medicine
// (barcode, then name), let the admin fix unmatched rows in a preview, then hand the lines back.
import { GET, html, $, modal, toast, showError, downloadCsv, readSpreadsheet, qs, today } from '../core.js';
import { medicinePicker } from '../widgets.js';
import { icon } from '../icons.js';

// Accepted headers for each column (supplier invoices use different words, e.g. "إسم الصنف" / "الدفعة").
const COLUMNS = {
  name: ['الاسم', 'اسم الصنف', 'الصنف', 'اسم الدواء', 'الدواء', 'name'],
  barcode: ['الباركود', 'barcode'],
  quantity: ['الكمية', 'qty', 'quantity'],
  cost_price: ['سعر الشراء', 'السعر', 'cost_price', 'price'],
  batch_no: ['رقم التشغيلة', 'التشغيلة', 'الدفعة', 'batch', 'batch_no'],
  expiry_date: ['تاريخ الانتهاء', 'الانتهاء', 'expiry', 'expiry_date'],
};
const TEMPLATE = ['الاسم', 'الباركود', 'الكمية', 'سعر الشراء', 'رقم التشغيلة', 'تاريخ الانتهاء'];

const normHeader = (s) => String(s).trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/\s+/g, '');
/** Name key that ignores case, spaces and punctuation: "Cetrine 10mg" == "cetrine-10mg". */
const nameKey = (s) => String(s).toLowerCase().replace(/[أإآ]/g, 'ا').replace(/[\s\-_.,()[\]/\\+]+/g, '');
// Dosage-form words, each mapped to one canonical form, so "Syp" and "Syrup" are the same form.
const FORMS = {
  tab: 'tab', tabs: 'tab', tablet: 'tab', tablets: 'tab', cap: 'cap', caps: 'cap', capsule: 'cap', capsules: 'cap',
  syp: 'syrup', syrup: 'syrup', susp: 'susp', suspension: 'susp', oint: 'oint', ointment: 'oint', drop: 'drop', drops: 'drop',
  inj: 'inj', injection: 'inj', infusion: 'inf', cream: 'cream', lotion: 'lotion', gel: 'gel', soap: 'soap',
  sachet: 'sachet', sachets: 'sachet', spray: 'spray', sol: 'sol', solution: 'sol',
};
const words = (s) => String(s).toLowerCase().replace(/\(\s*[\d\s-]+\)/g, ' ').split(/[^a-z0-9؀-ۿ%]+/).filter(Boolean);
/** The dosage forms a name mentions, e.g. "B-LACT Syp" -> {syrup}. */
const formsOf = (s) => new Set(words(s).map((w) => FORMS[w]).filter(Boolean));
/**
 * Looser key that drops supplier codes "(44-57)", a leading "CD", units and dosage-form words:
 * "CETRINE-10 (44-57)" ~ "Cetrine 10mg", "Amloscot 10 mg Tab" ~ "Amloscot 10mg".
 */
function looseKey(s) {
  const w = words(String(s).replace(/(\d)\s*(mg|mcg|ml|gm|g|iu)\b/gi, '$1')).filter((x) => !FORMS[x]);
  if (w[0] === 'cd' && w.length > 1) w.shift();
  return nameKey(w.join(''));
}
/** A file row naming a form (e.g. Tablets) must not match a medicine of a different form (e.g. Syrup). */
const formsAgree = (a, b) => !a.size || !b.size || [...a].some((f) => b.has(f));

const toNumber = (s) => (String(s).trim() === '' ? null : Number(String(s).replace(/,/g, '').trim()));

/** YYYY-MM-DD from YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY or YYYY/MM/DD. '' if empty, null if invalid. */
function toDate(s) {
  s = String(s).trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  let y, mo, d;
  if (m) [, y, mo, d] = m;
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) [, d, mo, y] = m;
  else return null;
  const p = (x) => String(x).padStart(2, '0');
  const iso = `${y}-${p(mo)}-${p(d)}`;
  const dt = new Date(iso + 'T00:00:00');
  return Number.isNaN(dt.getTime()) || dt.getDate() !== Number(d) ? null : iso;
}

/** Find the header row (first row with a name or barcode column and a quantity column) and map columns. */
function locateColumns(rows) {
  const aliases = Object.entries(COLUMNS).flatMap(([key, list]) => list.map((h) => [normHeader(h), key]));
  const lookup = new Map(aliases);
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    const index = {};
    rows[r].forEach((cell, i) => {
      const key = lookup.get(normHeader(cell));
      if (key && index[key] === undefined) index[key] = i;
    });
    if ((index.name !== undefined || index.barcode !== undefined) && index.quantity !== undefined) return { headerRow: r, index };
  }
  return null;
}

/** Match file rows to medicines. Returns preview rows. */
function matchRows(rows, medicines) {
  const found = locateColumns(rows);
  if (!found) throw new Error('لم يتم العثور على عمود "الاسم" (أو "الباركود") وعمود "الكمية" في السطر الأول للعناوين');
  const { headerRow, index } = found;
  const byBarcode = new Map(), byName = new Map(), byLoose = new Map();
  for (const m of medicines) {
    if (m.barcode) byBarcode.set(String(m.barcode).trim(), m);
    byName.set(nameKey(m.name), m);
    const k = looseKey(m.name);
    if (!byLoose.has(k)) byLoose.set(k, []);
    byLoose.get(k).push(m);
  }
  // Approximate match only when exactly one medicine fits and its form agrees with the file's name.
  const approx = (name) => {
    const fileForms = formsOf(name);
    const fits = (byLoose.get(looseKey(name)) || []).filter((m) => formsAgree(fileForms, formsOf(m.name)));
    return fits.length === 1 ? fits[0] : null;
  };
  const cell = (cells, key) => (index[key] === undefined ? '' : String(cells[index[key]] ?? '').trim());
  return rows.slice(headerRow + 1).filter((cells) => cells.some((c) => String(c).trim())).map((cells, i) => {
    const src = Object.fromEntries(Object.keys(COLUMNS).map((k) => [k, cell(cells, k)]));
    const row = { line: headerRow + i + 2, src, med: null, how: null, skip: false, error: null };
    const qty = toNumber(src.quantity);
    const price = toNumber(src.cost_price);
    const expiry = toDate(src.expiry_date);
    if (!src.name && !src.barcode) row.error = 'لا يوجد اسم أو باركود';
    else if (!Number.isInteger(qty) || qty < 1) row.error = 'الكمية يجب أن تكون عدداً صحيحاً أكبر من صفر';
    else if (price !== null && (!Number.isFinite(price) || price < 0)) row.error = 'سعر الشراء غير صحيح';
    else if (expiry === null) row.error = 'تاريخ الانتهاء غير صحيح (استخدم YYYY-MM-DD أو DD-MM-YYYY)';
    else if (expiry && expiry < today()) row.error = 'تاريخ الانتهاء في الماضي';
    row.quantity = qty;
    row.cost_price = price;
    row.expiry_date = expiry || '';
    if (row.error) {
      row.skip = true;
      return row;
    }
    let m;
    if (src.barcode && (m = byBarcode.get(src.barcode))) [row.med, row.how] = [m, 'barcode'];
    else if (src.name && (m = byName.get(nameKey(src.name)))) [row.med, row.how] = [m, 'name'];
    else if (src.name && (m = approx(src.name))) [row.med, row.how] = [m, 'approx'];
    return row;
  });
}

const HOW = { barcode: ['بالباركود', 'ok'], name: ['بالاسم', 'ok'], approx: ['تقريبي — تأكد', 'warn'], manual: ['اختيار يدوي', 'info'] };

/** Open the import dialog. onAdd(lines) receives [{ medicine, quantity, cost_price|null, batch_no, expiry_date }]. */
export function poImportDialog(onAdd) {
  let rows = [];
  modal({
    title: 'إضافة أصناف أمر الشراء من ملف Excel',
    wide: true,
    body: html`<div class="po-import">
      <p>الأعمدة: ${TEMPLATE.map((h, i) => html`${i ? '، ' : ''}<b>${h}</b>`)}. المطلوب: الاسم (أو الباركود) والكمية.
        يمكن استخدام فاتورة المورد مباشرة إذا كانت عناوينها مثل "إسم الصنف" و"الدفعة" و"السعر".
        التاريخ بصيغة YYYY-MM-DD أو DD-MM-YYYY. إذا كان الصنف موجوداً في الأمر تُضاف الكمية إليه.
        للأصناف التي تُباع بالعلبة والشريط: الكمية <b>بالعلب</b> وسعر الشراء <b>للعلبة</b>.</p>
      <div class="btn-row" style="margin-bottom:12px">
        <button class="btn" type="button" id="poi-tpl">${icon('download')} تنزيل نموذج فارغ</button>
        <input type="file" id="poi-file" accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" style="max-width:340px">
      </div>
      <div id="poi-preview"></div></div>`,
    onMount(r, close) {
      $('#poi-tpl', r).addEventListener('click', () =>
        downloadCsv('نموذج-أمر-شراء.csv', TEMPLATE, [['Panadol 500mg', '6281234567890', '10', '1000', 'B123', today(365)]])
      );
      $('#poi-file', r).addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          const [sheet, medicines] = await Promise.all([readSpreadsheet(file), GET('/api/medicines' + qs({ limit: 5000 }))]);
          rows = matchRows(sheet, medicines);
          if (!rows.length) throw new Error('الملف لا يحتوي على أصناف');
        } catch (err) {
          e.target.value = '';
          $('#poi-preview', r).innerHTML = '';
          return showError(err);
        }
        paint();
      });

      function paint() {
        const ready = rows.filter((x) => x.med && !x.skip);
        const unmatched = rows.filter((x) => !x.med && !x.skip);
        const box = $('#poi-preview', r);
        box.innerHTML = html`
          <div class="alert-box">${rows.length} سطر: <b>${ready.length}</b> جاهز للإضافة،
            ${unmatched.length ? html`<b class="text-danger">${unmatched.length}</b> بدون مطابقة — اختر الدواء أو تجاهل السطر،` : ''}
            ${rows.length - ready.length - unmatched.length} متجاهل.</div>
          <div class="table-wrap"><table class="tbl">
            <thead><tr><th>سطر</th><th>في الملف</th><th class="num">الكمية</th><th class="num">سعر الشراء</th><th>التشغيلة</th><th>الانتهاء</th>
              <th>الدواء في النظام</th><th>تجاهل</th></tr></thead>
            <tbody>${rows.map((x, i) => html`<tr class="${x.skip ? 'muted-row' : ''}">
              <td>${x.line}</td>
              <td>${x.src.name}${x.src.barcode ? html`<div><small dir="ltr">${x.src.barcode}</small></div>` : ''}</td>
              <td class="num">${x.src.quantity}</td><td class="num">${x.src.cost_price}</td>
              <td dir="ltr">${x.src.batch_no}</td><td>${x.expiry_date || x.src.expiry_date}</td>
              <td style="min-width:240px">${x.error
                ? html`<span class="text-danger">${x.error}</span>`
                : x.med
                  ? html`<b>${x.med.name}</b> <span class="badge ${HOW[x.how][1]}">${HOW[x.how][0]}</span>
                      <button type="button" class="btn sm" data-change="${i}">تغيير</button>`
                  : html`<input data-pick="${i}" placeholder="ابحث عن الدواء…">`}</td>
              <td>${x.error ? '' : html`<input type="checkbox" data-skip="${i}" ${x.skip ? 'checked' : ''} aria-label="تجاهل السطر">`}</td>
            </tr>`)}</tbody></table></div>
          <div class="btn-row" style="margin-top:12px">
            <button class="btn primary" id="poi-add" ${ready.length ? '' : 'disabled'}>إضافة ${ready.length} صنف للأمر</button>
            ${unmatched.length ? html`<span class="muted">الأسطر بدون مطابقة لن تُضاف</span>` : ''}</div>`;

        box.querySelectorAll('[data-pick]').forEach((input) => {
          const i = Number(input.dataset.pick);
          medicinePicker(input, (m) => {
            Object.assign(rows[i], { med: m, how: 'manual' });
            paint();
          }, { showCost: true });
        });
        box.querySelectorAll('[data-change]').forEach((b) =>
          b.addEventListener('click', () => {
            Object.assign(rows[Number(b.dataset.change)], { med: null, how: null });
            paint();
            $(`[data-pick="${b.dataset.change}"]`, box)?.focus();
          })
        );
        box.querySelectorAll('[data-skip]').forEach((c) =>
          c.addEventListener('change', () => {
            rows[Number(c.dataset.skip)].skip = c.checked;
            paint();
          })
        );
        $('#poi-add', box).addEventListener('click', () => {
          onAdd(ready.map((x) => ({
            medicine: x.med, quantity: x.quantity, cost_price: x.cost_price, batch_no: x.src.batch_no, expiry_date: x.expiry_date,
          })));
          toast(`تمت إضافة ${ready.length} صنف — راجع الأمر ثم احفظه`);
          close();
        });
      }
    },
  });
}

export const _test = { matchRows, toDate, looseKey };
