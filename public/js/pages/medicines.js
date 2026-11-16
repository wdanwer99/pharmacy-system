// Medicines list, add/edit form, CSV import/export.
import {
  GET, POST, PUT, html, $, num, moneyH, modal, formData, busy, toast, showError, debounce, qs, isAdmin,
  expiryBadge, empty, downloadCsv, readSpreadsheet, today,
} from '../core.js';
import { setHeader } from '../main.js';
import { icon } from '../icons.js';
import { listenForScanner } from '../widgets.js';

const FORMS = ['أقراص', 'كبسولات', 'شراب', 'معلق', 'حقن', 'مرهم', 'كريم', 'قطرة', 'بخاخ', 'تحاميل', 'محلول', 'أكياس', 'مستلزمات طبية', 'مستحضرات تجميل'];
const UNITS = ['علبة', 'شريط', 'زجاجة', 'أمبول', 'قطعة', 'أنبوب', 'كيس'];

export async function openMedicineForm(med, onSaved) {
  const meta = await GET('/api/medicines/meta').catch(() => ({ categories: [], forms: [], units: [], manufacturers: [] }));
  const isNew = !med?.id;
  const m = med || {};
  const opts = (list) => [...new Set(list)].map((x) => html`<option value="${x}">`);
  modal({
    title: isNew ? 'إضافة دواء جديد' : `تعديل: ${m.name}`,
    wide: true,
    body: html`<form id="mf">
      <div class="grid c3">
        <label class="field span-2"><span>اسم الدواء (التجاري) *</span><input name="name" required value="${m.name || ''}"></label>
        <label class="field"><span>الباركود</span><input name="barcode" dir="ltr" value="${m.barcode || ''}" placeholder="امسح الباركود هنا"></label>
        <label class="field span-2"><span>الاسم العلمي</span><input name="generic_name" dir="auto" value="${m.generic_name || ''}"></label>
        <label class="field"><span>التصنيف</span><input name="category" list="dl-cat" value="${m.category || ''}" placeholder="مثال: مضادات حيوية"></label>
        <label class="field"><span>الشكل الدوائي</span><input name="form" list="dl-form" value="${m.form || ''}"></label>
        <label class="field"><span>وحدة البيع</span><input name="unit" list="dl-unit" value="${m.unit || ''}"></label>
        <label class="field"><span>الشركة المصنعة</span><input name="manufacturer" list="dl-man" value="${m.manufacturer || ''}"></label>
        <label class="field"><span>سعر البيع *</span><input name="sell_price" type="number" min="0" step="any" required value="${m.sell_price ?? ''}"></label>
        <label class="field"><span>سعر الشراء</span><input name="cost_price" type="number" min="0" step="any" value="${m.cost_price ?? ''}"></label>
        <label class="field"><span>الحد الأدنى للمخزون (للتنبيه)</span><input name="min_stock" type="number" min="0" step="1" value="${m.min_stock ?? 5}"></label>
        <label class="field"><span>موقع الرف</span><input name="shelf" value="${m.shelf || ''}"></label>
        <label class="check span-2" style="align-self:end"><input type="checkbox" name="requires_prescription" ${m.requires_prescription ? 'checked' : ''}> يُصرف بوصفة طبية فقط</label>
      </div>
      ${isNew
        ? html`<fieldset class="card card-pad" style="margin:4px 0 14px;border-style:dashed">
            <legend class="muted">الرصيد الافتتاحي (اختياري)</legend>
            <div class="grid c3">
              <label class="field"><span>الكمية</span><input name="initial_quantity" type="number" min="0" step="1"></label>
              <label class="field"><span>تاريخ الانتهاء</span><input name="expiry_date" type="date" min="${today()}"></label>
              <label class="field"><span>رقم التشغيلة (Batch)</span><input name="batch_no" dir="ltr"></label>
            </div></fieldset>`
        : ''}
      <datalist id="dl-cat">${opts(meta.categories)}</datalist>
      <datalist id="dl-form">${opts([...meta.forms, ...FORMS])}</datalist>
      <datalist id="dl-unit">${opts([...meta.units, ...UNITS])}</datalist>
      <datalist id="dl-man">${opts(meta.manufacturers)}</datalist>
      <div class="btn-row"><button class="btn primary">حفظ</button><button type="button" class="btn" data-close>إلغاء</button></div>
    </form>`,
    onMount(r, close) {
      // Scanner presses Enter after the code; don't submit the form from the barcode field.
      $('[name=barcode]', r).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          $('[name=generic_name]', r).focus();
        }
      });
      $('#mf', r).addEventListener('submit', (e) => {
        e.preventDefault();
        const d = formData(e.target);
        if (Number(d.initial_quantity) > 0 && !d.expiry_date) return toast('أدخل تاريخ الانتهاء للرصيد الافتتاحي', 'error');
        busy(e.submitter, async () => {
          const saved = isNew ? await POST('/api/medicines', d) : await PUT('/api/medicines/' + m.id, { ...d, active: m.active });
          toast('تم الحفظ');
          close();
          onSaved?.(saved);
        });
      });
    },
  });
}

// Import columns: [field key, Arabic header]. The file itself only carries the Arabic headers.
const CSV_COLUMNS = [
  ['name', 'الاسم'], ['generic_name', 'الاسم العلمي'], ['barcode', 'الباركود'], ['category', 'التصنيف'],
  ['form', 'الشكل'], ['unit', 'الوحدة'], ['sell_price', 'سعر البيع'], ['cost_price', 'سعر الشراء'],
  ['min_stock', 'الحد الأدنى'], ['requires_prescription', 'بوصفة (1/0)'], ['quantity', 'الكمية'], ['expiry_date', 'تاريخ الانتهاء'],
];
const CSV_LABELS = CSV_COLUMNS.map(([, label]) => label);

/** Turn parsed CSV rows into import objects, matching columns by header (Arabic, or English keys from old files). */
function csvToRows(rows) {
  const byHeader = new Map(CSV_COLUMNS.flatMap(([key, label]) => [[label, key], [key, key]]));
  const isHeader = (r) => r && ['name', 'الاسم'].includes((r[0] || '').trim());
  let start = 0, header = null;
  while (isHeader(rows[start])) header = rows[start++];
  const index = header
    ? Object.fromEntries(header.map((h, i) => [byHeader.get(h.trim()), i]).filter(([k]) => k))
    : Object.fromEntries(CSV_COLUMNS.map(([key], i) => [key, i]));
  return rows
    .slice(start)
    .filter((cells) => cells.some((c) => c.trim()))
    .map((cells) => Object.fromEntries(CSV_COLUMNS.map(([key]) => [key, (cells[index[key]] ?? '').trim()])));
}

function importDialog(onDone) {
  modal({
    title: 'استيراد الأدوية من ملف Excel',
    wide: true,
    body: html`
      <p>جهّز ملف Excel بالأعمدة التالية (السطر الأول للعناوين)، واحفظه بصيغة <b>xlsx</b> أو <b>CSV UTF-8</b>:</p>
      <div class="table-wrap card" style="margin-bottom:12px"><table class="tbl"><thead><tr>${CSV_LABELS.map((l) => html`<th>${l}</th>`)}</tr></thead></table></div>
      <p class="muted">الحقل المطلوب: الاسم فقط. الصنف بدون سعر بيع يُحفظ بسعر 0 ولا يمكن بيعه حتى تحدد سعره (فلتر "بدون سعر").
        الكمية بدون تاريخ انتهاء تُضاف بتاريخ مؤقت بعد سنة — صحّحه من صفحة الدواء. التاريخ بصيغة YYYY-MM-DD.
        الأصناف الموجودة (بنفس الباركود) سيتم تحديثها، والأسعار الفارغة لا تغيّر أسعارها الحالية.</p>
      <div class="btn-row" style="margin-bottom:12px">
        <button class="btn" type="button" id="tpl">${icon('download')} تنزيل نموذج فارغ</button>
        <input type="file" id="csv-file" accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" style="max-width:340px">
      </div>
      <div id="preview"></div>`,
    onMount(r, close) {
      $('#tpl', r).addEventListener('click', () =>
        downloadCsv('نموذج-الأدوية.csv', CSV_LABELS, [['Panadol 500mg', 'Paracetamol', '6281234567890', 'مسكنات', 'أقراص', 'علبة', '1500', '1000', '10', '0', '50', today(365)]])
      );
      $('#csv-file', r).addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        let data;
        try {
          data = csvToRows(await readSpreadsheet(file));
        } catch (err) {
          e.target.value = '';
          return showError(err);
        }
        if (!data.length) {
          $('#preview', r).innerHTML = html`<div class="alert-box">الملف فارغ أو لا يحتوي على أصناف</div>`;
          return;
        }
        $('#preview', r).innerHTML = html`<div class="alert-box">تم قراءة <b>${data.length}</b> صنف. أول 5 أصناف:</div>
          <div class="table-wrap"><table class="tbl"><thead><tr><th>الاسم</th><th>الباركود</th><th>سعر البيع</th><th>الكمية</th><th>الانتهاء</th></tr></thead>
          <tbody>${data.slice(0, 5).map((d) => html`<tr><td>${d.name}</td><td dir="ltr">${d.barcode}</td><td>${d.sell_price}</td><td>${d.quantity}</td><td>${d.expiry_date}</td></tr>`)}</tbody></table></div>
          <button class="btn primary" id="do-import" style="margin-top:12px">استيراد ${data.length} صنف</button>`;
        $('#do-import', r).addEventListener('click', (ev) =>
          busy(ev.target, async () => {
            const res = await POST('/api/medicines/import', { rows: data });
            const notes = [
              res.no_price ? `${res.no_price} صنف بدون سعر بيع (لن يُباع حتى تحدد سعره)` : '',
              res.placeholder_expiry ? `${res.placeholder_expiry} رصيد بتاريخ انتهاء مؤقت (${today(365)}) يجب تصحيحه` : '',
            ].filter(Boolean);
            toast([`تم: ${res.created} جديد، ${res.updated} محدث، ${res.stocked} رصيد مضاف`, ...notes].join('\n'), notes.length ? 'warn' : undefined);
            close();
            onDone();
          })
        );
      });
    },
  });
}

export default async function medicines(root) {
  setHeader('الأدوية والمخزون', html`
    ${isAdmin() ? html`<button class="btn primary" id="add">${icon('plus')} إضافة دواء</button>
      <button class="btn" id="import">استيراد من Excel</button>` : ''}
    <button class="btn" id="export">${icon('download')} تصدير</button>`);

  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  let filter = params.get('filter') || '';
  let q = '';
  let rows = [];

  root.innerHTML = html`
    <div class="toolbar">
      <input type="search" id="q" class="search" placeholder="بحث بالاسم أو الاسم العلمي أو الباركود…">
      <div class="seg" id="filters">
        <button data-f="">الكل</button><button data-f="low">مخزون منخفض</button><button data-f="out">نفد من المخزون</button><button data-f="no_price">بدون سعر</button>
      </div>
      <label class="check" style="margin:0"><input type="checkbox" id="inactive"> إظهار الموقوفة</label>
      <span class="spacer"></span><span class="muted" id="count"></span>
    </div>
    <div class="card"><div class="table-wrap"><table class="tbl">
      <thead><tr><th>الاسم</th><th>الباركود</th><th>التصنيف</th><th class="num">سعر البيع</th><th class="num">المخزون</th><th>أقرب انتهاء</th><th></th></tr></thead>
      <tbody id="rows"></tbody></table></div></div>`;

  async function load() {
    try {
      rows = await GET('/api/medicines' + qs({ q, filter, inactive: $('#inactive', root).checked ? '1' : '' }));
    } catch (err) {
      return showError(err);
    }
    $$filters();
    $('#count', root).textContent = `${rows.length} صنف`;
    $('#rows', root).innerHTML = rows.length
      ? rows
          .map(
            (m) => html`<tr class="clickable ${m.active ? '' : 'muted-row'}" data-id="${m.id}">
            <td><b>${m.name}</b> ${m.requires_prescription ? html`<span class="badge warn">بوصفة</span>` : ''}
              ${m.sell_price > 0 ? '' : html`<span class="badge danger">بدون سعر</span>`}
              ${m.active ? '' : html`<span class="badge">موقوف</span>`}
              <div class="muted"><small>${[m.generic_name, m.form, m.unit].filter(Boolean).join(' · ')}</small></div></td>
            <td dir="ltr" style="text-align:right">${m.barcode || ''}</td>
            <td>${m.category || ''}</td>
            <td class="num">${moneyH(m.sell_price)}</td>
            <td class="num"><span class="badge ${m.stock <= 0 ? 'danger' : m.stock <= m.min_stock ? 'warn' : 'ok'}">${num(m.stock)}</span>
              ${m.expired_stock > 0 ? html`<div><small class="text-danger">منتهي: ${num(m.expired_stock)}</small></div>` : ''}</td>
            <td>${expiryBadge(m.nearest_expiry)}</td>
            <td>${isAdmin() ? html`<button class="btn sm" data-edit="${m.id}">تعديل</button>` : ''}</td>
          </tr>`
          )
          .join('')
      : html`<tr><td colspan="7">${empty(q ? 'لا توجد نتائج' : isAdmin() ? 'لا توجد أدوية بعد — اضغط "إضافة دواء" أو استورد من Excel' : 'لا توجد أدوية بعد')}</td></tr>`;
  }
  const $$filters = () =>
    root.querySelectorAll('#filters button').forEach((b) => b.classList.toggle('active', b.dataset.f === filter));

  $('#q', root).addEventListener('input', debounce((e) => {
    q = e.target.value.trim();
    load();
  }));
  $('#q', root).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      q = e.target.value.trim();
      load();
    }
  });
  $('#inactive', root).addEventListener('change', load);
  $('#filters', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    filter = b.dataset.f;
    load();
  });
  $('#rows', root).addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit]');
    if (edit) {
      const m = rows.find((x) => x.id === Number(edit.dataset.edit));
      return openMedicineForm(m, load);
    }
    const tr = e.target.closest('tr[data-id]');
    if (tr) location.hash = '#/medicines/' + tr.dataset.id;
  });
  $('#add')?.addEventListener('click', () => openMedicineForm(null, (m) => (location.hash = '#/medicines/' + m.id)));
  $('#import')?.addEventListener('click', () => importDialog(load));
  $('#export').addEventListener('click', () =>
    downloadCsv(`الأدوية-${today()}.csv`,
      ['الاسم', 'الاسم العلمي', 'الباركود', 'التصنيف', 'الشكل', 'الوحدة', 'سعر البيع', ...(isAdmin() ? ['سعر الشراء'] : []), 'المخزون', 'الحد الأدنى', 'أقرب انتهاء'],
      rows.map((m) => [m.name, m.generic_name, m.barcode, m.category, m.form, m.unit, m.sell_price, ...(isAdmin() ? [m.cost_price] : []), m.stock, m.min_stock, m.nearest_expiry]))
  );

  // Scanning on this page searches for the scanned barcode.
  const stop = listenForScanner((code) => {
    $('#q', root).value = code;
    q = code;
    load();
  });
  await load();
  $('#q', root).focus();
  return stop;
}
