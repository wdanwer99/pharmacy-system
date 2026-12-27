// Medicines list, add/edit form, CSV import/export.
import {
  GET, POST, PUT, html, $, num, moneyH, modal, formData, busy, toast, showError, debounce, qs, isAdmin,
  expiryBadge, empty, downloadCsv, readSpreadsheet, today, packOf, stockText, stripName, BOX, boxLabel,
  markupPrice, defaultMarkup, priceMode, roundPrice, roundPriceInputs, priceRoundHint, priceStep, withOffset, offsetText,
} from '../core.js';
import { setHeader } from '../main.js';
import { icon } from '../icons.js';
import { listenForScanner, medicinePicker } from '../widgets.js';

const FORMS = ['أقراص', 'كبسولات', 'شراب', 'معلق', 'حقن', 'مرهم', 'كريم', 'قطرة', 'بخاخ', 'تحاميل', 'محلول', 'أكياس', 'مستلزمات طبية', 'مستحضرات تجميل'];
const UNITS = ['علبة', 'شريط', 'زجاجة', 'أمبول', 'قطعة', 'أنبوب', 'كيس'];

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export async function openMedicineForm(med, onSaved) {
  const meta = await GET('/api/medicines/meta').catch(() => ({ categories: [], forms: [], units: [], manufacturers: [] }));
  const isNew = !med?.id;
  const m = med || {};
  const opts = (list) => [...new Set(list)].map((x) => html`<option value="${x}">`);
  // Stock, strip price, cost and minimum are stored per strip; the form shows cost and minimum per box.
  const n0 = packOf(m);
  const hasStock = (m.stock || 0) + (m.expired_stock || 0) > 0;
  const mode0 = priceMode(m);
  const def0 = defaultMarkup();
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
        <label class="field"><span id="unit-label">وحدة البيع</span><input name="unit" list="dl-unit" value="${m.unit || ''}"></label>
        <label class="field"><span>الشركة المصنعة</span><input name="manufacturer" list="dl-man" value="${m.manufacturer || ''}"></label>
        <label class="field"><span>موقع الرف</span><input name="shelf" value="${m.shelf || ''}"></label>
      </div>
      <fieldset class="card card-pad" style="margin:4px 0 14px">
        <legend class="muted">التعبئة والسعر</legend>
        <div class="grid c3">
          <label class="field"><span>عدد الشرائط في العلبة</span>
            <input name="pack_size" type="number" min="1" max="1000" step="1" required value="${n0}">
            <small class="hint">1 = الصنف يُباع كوحدة واحدة فقط. أكثر من 1 = يُباع بالعلبة وبالشريط.</small></label>
          <label class="field pack-only"><span>سعر العلبة *</span><input name="pack_price" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required value="${n0 > 1 ? m.pack_price : ''}"></label>
          <label class="field"><span id="sell-label">سعر البيع *</span><input name="sell_price" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required value="${m.sell_price ?? ''}">
            <small class="hint pack-only">يُحسب تلقائياً = سعر العلبة ÷ عدد الشرائط، ويمكنك تغييره.</small></label>
          <label class="field"><span id="cost-label">سعر الشراء</span><input name="cost" type="text" inputmode="decimal" autocomplete="off" data-money min="0" value="${m.cost_price != null ? round2(m.cost_price * n0) : ''}"></label>
          <label class="field"><span id="min-label">الحد الأدنى للمخزون (للتنبيه)</span><input name="min_stock_in" type="number" min="0" step="any" value="${m.min_stock != null ? round2(m.min_stock / n0) : 5}"></label>
          <label class="check" style="align-self:end"><input type="checkbox" name="requires_prescription" ${m.requires_prescription ? 'checked' : ''}> يُصرف بوصفة طبية فقط</label>
          <label class="field"><span>طريقة التسعير</span><select name="price_mode">
            <option value="default" ${mode0 === 'default' ? 'selected' : ''}>${def0 == null ? 'النسبة العامة (غير محددة)' : `النسبة العامة (${num(def0)}%)`}</option>
            <option value="offset" ${mode0 === 'offset' ? 'selected' : ''}>النسبة العامة مع فرق لهذا الصنف</option>
            <option value="custom" ${mode0 === 'custom' ? 'selected' : ''}>نسبة ربح ثابتة خاصة بهذا الصنف</option>
            <option value="manual" ${mode0 === 'manual' ? 'selected' : ''}>سعر يدوي ثابت (لا يتغير أبداً)</option></select></label>
          <label class="field" id="pct-field"><span>نسبة الربح %</span>
            <input name="markup_percent" type="number" min="0" max="1000" step="any" value="${m.markup_percent != null ? round2(m.markup_percent) : ''}"></label>
          <label class="field" id="off-field"><span>الفرق عن النسبة العامة (+ أو −)</span>
            <input name="markup_offset" type="number" min="-1000" max="1000" step="any" dir="ltr" value="${m.markup_offset != null ? round2(m.markup_offset) : ''}">
            <small class="hint">مثال: −5 تعني النسبة العامة ناقص 5. يتحرك مع النسبة العامة إذا تغيرت.</small></label>
        </div>
        <small class="hint" id="auto-hint"></small> <small class="hint">${priceRoundHint()}</small>
        ${!isNew && n0 === 1 && hasStock
          ? html`<div class="alert-box hidden" id="convert-box" style="margin-top:10px">
              <p style="margin:0 0 6px">المخزون الحالي لهذا الصنف <b>${num((m.stock || 0) + (m.expired_stock || 0))}</b>. هل هذا العدد بالعلب أم بالشرائط؟</p>
              <label class="check"><input type="radio" name="convert_stock" value="1" ${m.unit === 'شريط' ? '' : 'checked'}>
                <span>بالعلب — يتحول إلى <b id="convert-to"></b> شريط، وكذلك الفواتير والوصفات السابقة</span></label>
              <label class="check"><input type="radio" name="convert_stock" value="0" ${m.unit === 'شريط' ? 'checked' : ''}>
                <span>بالشرائط — يبقى كما هو</span></label></div>`
          : ''}
      </fieldset>
      ${isNew
        ? html`<fieldset class="card card-pad" style="margin:4px 0 14px;border-style:dashed">
            <legend class="muted">الرصيد الافتتاحي (اختياري)</legend>
            <div class="grid c3">
              <label class="field"><span id="qty-label">الكمية</span><input name="initial_quantity" type="number" min="0" step="1"></label>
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
      roundPriceInputs(r);
      // Scanner presses Enter after the code; don't submit the form from the barcode field.
      $('[name=barcode]', r).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          $('[name=generic_name]', r).focus();
        }
      });
      const f = $('#mf', r).elements;
      const packN = () => Math.max(1, Math.floor(Number(f.pack_size.value)) || 1);
      const converting = () => !!f.convert_stock && f.convert_stock.value === '1';
      // The strip price follows the box price until the admin types a strip price of their own.
      let stripTouched = n0 > 1 && m.sell_price !== roundPrice(m.pack_price / n0);
      // Priced by a percentage with a purchase price: the sale prices are calculated from it. A price typed
      // over them is kept, and the percentage it gives is remembered as a difference from the default one
      // (fromPrice: saved with price_mode 'price', the server works out the exact difference).
      let autoOn = false;
      let fromPrice = false;
      // Percentages worked out from a typed price are stored unrounded and shown rounded: the box showing
      // the stored value means that exact value, so the prices it gave do not move.
      let pctExact = m.markup_percent ?? null;
      let offExact = m.markup_offset ?? null;
      const exactOr = (typed, exact) => (exact != null && Number(typed) === round2(exact) ? exact : Number(typed));
      const autoStrip = () => {
        const n = packN();
        if (autoOn) return;
        if (n > 1 && !stripTouched && Number(f.pack_price.value) > 0) f.sell_price.value = roundPrice(f.pack_price.value / n);
      };
      const percentNow = () => {
        const mode = f.price_mode.value;
        if (mode === 'manual') return null;
        if (mode === 'custom') {
          const typed = f.markup_percent.value.trim();
          return typed === '' ? null : exactOr(typed, pctExact);
        }
        if (mode === 'offset') {
          const typed = f.markup_offset.value.trim();
          return typed === '' ? defaultMarkup() : withOffset(exactOr(typed, offExact));
        }
        return defaultMarkup();
      };
      // keepPrices: only show the mode and hint (the prices were just typed and are kept as they are).
      const applyAuto = ({ keepPrices = false } = {}) => {
        if (!keepPrices) fromPrice = false;
        const mode = f.price_mode.value;
        f.markup_percent.disabled = mode !== 'custom';
        $('#pct-field', r).classList.toggle('hidden', mode !== 'custom');
        f.markup_offset.disabled = mode !== 'offset';
        $('#off-field', r).classList.toggle('hidden', mode !== 'offset');
        const pct = percentNow();
        const n = packN();
        const cost = Number(f.cost.value) || 0; // per box when the medicine has boxes
        autoOn = pct != null && pct >= 0 && cost > 0;
        const hint = $('#auto-hint', r);
        if (fromPrice) {
          const typedPct = round2(((n > 1 ? Number(f.pack_price.value) : Number(f.sell_price.value)) / cost - 1) * 100);
          hint.textContent = `السعر الذي كتبته = سعر الشراء + ${num(typedPct)}%` +
            (mode === 'offset' ? ` (النسبة العامة ${num(defaultMarkup())}% ${offsetText(offExact)})` : '') +
            '. يُحفظ كما هو، وعند تغير سعر الشراء' + (mode === 'offset' ? ' أو النسبة العامة' : '') + ' يُحسب بهذه النسبة.';
        } else if (autoOn) {
          if (n > 1) f.pack_price.value = markupPrice(cost, pct);
          f.sell_price.value = markupPrice(cost / n, pct);
          hint.textContent = `السعر يُحسب تلقائياً = سعر الشراء + ${num(pct)}% ${priceStep() ? `(مقرّب لأعلى إلى أقرب ${num(priceStep())})` : ""}، ويتغير وحده كلما تغير سعر الشراء.`;
        } else if (mode === 'default' && pct == null) {
          hint.textContent = 'لا توجد نسبة ربح عامة (تُحدد من الإعدادات) — أدخل سعر البيع يدوياً.';
        } else if (pct != null) {
          hint.textContent = 'أدخل سعر الشراء ليُحسب سعر البيع تلقائياً، أو أدخل سعر البيع يدوياً.';
        } else {
          hint.textContent = mode === 'manual' ? 'السعر يدوي: لا يتغير عند تغير سعر الشراء.' : '';
        }
      };
      // A medicine without boxes that gets them: start from its old prices, read as box or strip prices
      // depending on whether its stock was counted in boxes.
      const fromOld = () => {
        if (isNew || n0 > 1 || packN() === 1) return;
        const n = packN();
        const asBoxes = !f.convert_stock || converting();
        stripTouched = !asBoxes;
        f.pack_price.value = asBoxes ? m.sell_price || '' : roundPrice(m.sell_price * n) || '';
        f.sell_price.value = asBoxes ? roundPrice(m.sell_price / n) || '' : m.sell_price || '';
        f.cost.value = asBoxes ? m.cost_price ?? '' : round2((m.cost_price || 0) * n);
        f.min_stock_in.value = asBoxes ? m.min_stock ?? 0 : round2((m.min_stock || 0) / n);
      };
      let shownPack = n0 > 1;
      const paint = () => {
        const n = packN();
        const pack = n > 1;
        r.querySelectorAll('.pack-only').forEach((el) => el.classList.toggle('hidden', !pack));
        f.pack_price.disabled = !pack;
        $('#sell-label', r).textContent = pack ? 'سعر الشريط *' : 'سعر البيع *';
        $('#unit-label', r).textContent = pack ? 'الوحدة الصغرى (داخل العلبة)' : 'وحدة البيع';
        $('#cost-label', r).textContent = pack ? 'سعر شراء العلبة' : 'سعر الشراء';
        $('#min-label', r).textContent = pack ? 'الحد الأدنى للمخزون (بالعلب)' : 'الحد الأدنى للمخزون (للتنبيه)';
        if ($('#qty-label', r)) $('#qty-label', r).textContent = pack ? `الكمية (علب × ${n})` : 'الكمية';
        if (pack && (!f.unit.value.trim() || f.unit.value.trim() === BOX)) f.unit.value = 'شريط';
        const box = $('#convert-box', r);
        if (box) {
          box.classList.toggle('hidden', !pack);
          $('#convert-to', r).textContent = num(((m.stock || 0) + (m.expired_stock || 0)) * n);
          r.querySelectorAll('[name=convert_stock]').forEach((x) => (x.disabled = !pack));
        }
        if (pack !== shownPack) {
          shownPack = pack;
          if (pack) fromOld();
        }
        autoStrip();
        applyAuto();
      };
      f.pack_size.addEventListener('input', paint);
      f.pack_price.addEventListener('input', autoStrip);
      f.sell_price.addEventListener('input', () => (stripTouched = true));
      r.querySelectorAll('[name=convert_stock]').forEach((x) => x.addEventListener('change', () => (fromOld(), applyAuto())));
      f.price_mode.addEventListener('change', () => {
        if (f.price_mode.value === 'custom' && !f.markup_percent.value) f.markup_percent.value = defaultMarkup() ?? '';
        if (f.price_mode.value === 'offset' && !f.markup_offset.value) f.markup_offset.value = 0;
        applyAuto();
      });
      f.markup_percent.addEventListener('input', () => applyAuto());
      f.markup_offset.addEventListener('input', () => applyAuto());
      f.cost.addEventListener('input', () => applyAuto());
      // A price typed over a calculated one (once the box is left, after roundPriceInputs rounded it): keep it,
      // and show the percentage it gives as a difference from the default one (or as the medicine's own
      // percentage when there is no default). The box price sets it; a new box price moves the strip price.
      r.addEventListener('change', (e) => {
        const field = e.target.name;
        if (!['sell_price', 'pack_price'].includes(field) || !autoOn) return;
        const n = packN();
        const cost = Number(f.cost.value) || 0;
        const price = Number(n > 1 ? f.pack_price.value : f.sell_price.value);
        if (!(cost > 0) || !(price > 0)) return;
        const typedPct = (price / cost - 1) * 100;
        if (n > 1 && field === 'pack_price') f.sell_price.value = markupPrice(cost / n, typedPct);
        const def = defaultMarkup();
        if (def != null) {
          offExact = typedPct - def;
          f.price_mode.value = 'offset';
          f.markup_offset.value = round2(offExact);
        } else {
          pctExact = typedPct;
          f.price_mode.value = 'custom';
          f.markup_percent.value = round2(pctExact);
        }
        fromPrice = true;
        applyAuto({ keepPrices: true });
      });
      paint();

      $('#mf', r).addEventListener('submit', (e) => {
        e.preventDefault();
        const { cost, min_stock_in, ...d } = formData(e.target);
        if (Number(d.initial_quantity) > 0 && !d.expiry_date) return toast('أدخل تاريخ الانتهاء للرصيد الافتتاحي', 'error');
        const n = packN();
        d.pack_size = n;
        d.min_stock = Math.round((Number(min_stock_in) || 0) * n);
        if (n > 1) d.pack_cost_price = cost;
        else d.cost_price = cost;
        if (d.initial_quantity) d.initial_quantity = Number(d.initial_quantity) * n;
        d.convert_stock = converting();
        if (fromPrice) d.price_mode = 'price'; // the server keeps the prices typed and works out the exact difference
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
  ['pack_size', 'عدد الشرائط في العلبة'], ['unit_price', 'سعر الشريط'],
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

/**
 * Give barcodes to many medicines quickly: the medicines without a barcode come up one at a time, and scanning
 * the box (USB scanner or a phone scanner app, which types the code and presses Enter) saves it and moves on.
 * The search box picks any other medicine, e.g. to replace a wrong barcode.
 */
async function barcodeDialog(onSaved) {
  let queue;
  try {
    queue = await GET('/api/medicines' + qs({ filter: 'no_barcode', limit: 5000 }));
  } catch (err) {
    return showError(err);
  }
  const done = new Set();
  let i = 0;
  let saved = 0;
  let saving = false;
  const nextInQueue = () => {
    while (i < queue.length && done.has(queue[i].id)) i++;
    return queue[i] || null;
  };
  let current = nextInQueue();

  const { root: r } = modal({
    title: 'ربط الباركود بالأدوية',
    body: html`
      <p class="muted">امسح باركود علبة الدواء الظاهر أدناه (بالماسح أو بتطبيق الهاتف). يُحفظ مباشرة ويظهر الدواء التالي الذي ليس له باركود.</p>
      <div class="card card-pad" id="bc-current" style="margin-bottom:12px"></div>
      <label class="field"><span>الباركود</span><input id="bc-code" dir="ltr" autocomplete="off" placeholder="امسح الباركود هنا"></label>
      <div id="bc-msg" role="status" style="min-height:1.5em"></div>
      <div class="btn-row" style="margin:8px 0 16px">
        <button class="btn" type="button" id="bc-skip">تخطي هذا الدواء</button>
        <span class="muted" id="bc-count"></span>
      </div>
      <label class="field"><span>أو ابحث عن دواء آخر (لإضافة أو تغيير باركوده)</span>
        <input id="bc-find" placeholder="اكتب اسم الدواء…"></label>`,
  });
  const code = $('#bc-code', r);
  const msg = (text, cls) => ($('#bc-msg', r).innerHTML = html`<span class="${cls}">${text}</span>`);

  function show() {
    const m = current;
    $('#bc-current', r).innerHTML = m
      ? html`<b style="font-size:1.15em">${m.name}</b>
          <div class="muted"><small>${[m.generic_name, m.form, m.unit].filter(Boolean).join(' · ')}</small></div>
          ${m.barcode ? html`<div class="muted"><small>الباركود الحالي: <span dir="ltr">${m.barcode}</span></small></div>` : ''}`
      : html`<b>انتهت القائمة — لا توجد أدوية أخرى بدون باركود</b>`;
    const left = queue.slice(i).filter((m) => !done.has(m.id)).length;
    $('#bc-count', r).textContent = `تم حفظ ${saved} — المتبقي ${left}`;
    code.disabled = !m;
    $('#bc-skip', r).disabled = !m;
    code.value = '';
    if (m) code.focus();
  }

  function advance() {
    if (current && current === queue[i]) i++;
    current = nextInQueue();
    show();
  }

  code.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const value = code.value.trim();
    if (!value || !current || saving) return;
    saving = true;
    try {
      const m = await PUT(`/api/medicines/${current.id}/barcode`, { barcode: value });
      done.add(m.id);
      saved++;
      msg(`✓ ${m.name}: ${m.barcode}`, 'text-ok');
      onSaved();
      advance();
    } catch (err) {
      msg(err.message, 'text-danger');
      code.value = '';
      code.focus();
    } finally {
      saving = false;
    }
  });
  $('#bc-skip', r).addEventListener('click', () => {
    msg('', '');
    advance();
  });
  medicinePicker($('#bc-find', r), (m) => {
    current = m;
    msg('', '');
    show();
  });
  show();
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
      <p class="muted"><b>العلب والشرائط:</b> اكتب في "عدد الشرائط في العلبة" عدد الشرائط (اتركه فارغاً أو 1 للأصناف التي لا تُباع بالشريط).
        عندها يكون سعر البيع وسعر الشراء والكمية والحد الأدنى <b>للعلبة</b>، و"سعر الشريط" اختياري (الافتراضي = سعر العلبة ÷ عدد الشرائط).
        إذا أعطيت عدد شرائط لصنف موجود له مخزون بدون شرائط، يُعتبر مخزونه الحالي بالعلب ويُحوّل إلى شرائط.</p>
      <label class="check" style="align-items:flex-start"><input type="checkbox" id="no-qty">
        <span><b>بدون الكميات</b> — استيراد الأدوية وأسعارها فقط وتجاهل عمودي الكمية وتاريخ الانتهاء.
        استخدمه عندما ستُضاف الكميات من نفس الملف عبر أمر شراء، حتى لا يتكرر المخزون.</span></label>
      <div class="btn-row" style="margin-bottom:12px">
        <button class="btn" type="button" id="tpl">${icon('download')} تنزيل نموذج فارغ</button>
        <input type="file" id="csv-file" accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" style="max-width:340px">
      </div>
      <div id="preview"></div>`,
    onMount(r, close) {
      $('#tpl', r).addEventListener('click', () =>
        downloadCsv('نموذج-الأدوية.csv', CSV_LABELS, [
          ['Panadol 500mg', 'Paracetamol', '6281234567890', 'مسكنات', 'أقراص', 'علبة', '1500', '1000', '10', '0', '50', today(365), '', ''],
          ['Amoxil 500mg', 'Amoxicillin', '6281234567891', 'مضادات حيوية', 'كبسولات', 'شريط', '5000', '3500', '2', '1', '20', today(365), '10', '550'],
        ])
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
        importReview(r, data, () => {
          close();
          onDone();
        });
      });
    },
  });
}

/**
 * The review step of the import: every medicine of the file in one editable table. The server runs the import
 * without saving (dry_run) and says for each row whether it adds a new medicine or updates one (with the old
 * prices and current stock), or what is wrong with it. The admin fixes cells or leaves rows out; the import
 * button stays off until every row that is kept is valid.
 */
function importReview(r, file, onImported) {
  const PAGE = 100;
  const data = file.map((d) => ({ ...d, _on: true }));
  let review = new Map(); // row index in `data` -> review line from the server
  let totals = null;
  let checking = false, stale = true, failed = null, seq = 0;
  let filter = 'all', page = 0, search = '';

  // Choosing another file starts a new review: drop the listeners the last one put outside #preview.
  r._importReview?.abort();
  const live = new AbortController();
  r._importReview = live;
  r.style.maxWidth = 'min(1500px, 96vw)';
  $('#preview', r).innerHTML = html`
    <div class="alert-box" id="rv-summary" role="status"></div>
    <div class="btn-row" style="margin:10px 0;flex-wrap:wrap;gap:8px">
      <div class="tabs" id="rv-tabs" style="margin:0;flex:1"></div>
      <input id="rv-search" placeholder="بحث بالاسم أو الباركود…" style="max-width:220px">
    </div>
    <div class="btn-row" style="margin-bottom:8px;gap:8px">
      <button class="btn" type="button" id="rv-all">تحديد الكل</button>
      <button class="btn" type="button" id="rv-drop-errors">استبعاد الأصناف التي فيها أخطاء</button>
      <span class="muted"><small>عدّل أي خانة مباشرة، أو ألغِ تحديد الصنف لاستبعاده من الاستيراد.</small></span>
    </div>
    <div class="table-wrap card" style="max-height:60vh;overflow:auto"><table class="tbl" id="rv-table"></table></div>
    <div class="btn-row" style="margin-top:12px;align-items:center;gap:12px">
      <button class="btn primary" type="button" id="rv-import"></button>
      <span id="rv-pages"></span>
    </div>`;
  const table = $('#rv-table', r);

  const toHtml = (h) => html`${h}`.s;
  const isOn = (i) => data[i]._on;
  const lineOf = (i) => review.get(i);
  const matches = (i) => {
    const d = data[i], line = lineOf(i);
    if (search && !`${d.name} ${d.barcode} ${d.generic_name}`.toLowerCase().includes(search)) return false;
    if (filter === 'off') return !isOn(i);
    if (!isOn(i)) return filter === 'all';
    if (filter === 'error') return !!line?.error;
    if (filter === 'warn') return !!(line && (line.no_price || line.placeholder_expiry || line.converted));
    if (filter === 'new' || filter === 'update') return line?.action === filter;
    return true;
  };
  const visible = () => data.map((_, i) => i).filter(matches);

  // Editable columns, in the file's order. w = input width in characters.
  const COLS = [
    ['name', 'الاسم', 22], ['generic_name', 'الاسم العلمي', 16], ['barcode', 'الباركود', 14, 'ltr'], ['category', 'التصنيف', 10],
    ['form', 'الشكل', 8], ['unit', 'الوحدة', 6], ['pack_size', 'شرائط/علبة', 4, 'ltr'], ['sell_price', 'سعر البيع', 8, 'ltr'],
    ['unit_price', 'سعر الشريط', 7, 'ltr'], ['cost_price', 'سعر الشراء', 8, 'ltr'], ['min_stock', 'الحد الأدنى', 4, 'ltr'],
    ['requires_prescription', 'بوصفة', 2, 'ltr'], ['quantity', 'الكمية', 5, 'ltr'], ['expiry_date', 'الانتهاء', 10, 'ltr'],
  ];
  const noQty = () => $('#no-qty', r).checked;

  function statusCell(i) {
    if (!isOn(i)) return html`<span class="badge">مستبعد</span>`;
    const line = lineOf(i);
    if (!line || stale) return html`<span class="muted">…</span>`;
    if (line.error) return html`<span class="badge danger">خطأ</span><div class="text-danger"><small>${line.error}</small></div>`;
    return html`${line.action === 'new' ? html`<span class="badge info">جديد</span>` : html`<span class="badge ok">تحديث</span>`}
      ${line.no_price ? html` <span class="badge warn" title="لن يُباع حتى تحدد سعره">بدون سعر</span>` : ''}
      ${line.placeholder_expiry ? html` <span class="badge warn" title="تاريخ انتهاء مؤقت بعد سنة — صحّحه لاحقاً">تاريخ مؤقت</span>` : ''}
      ${line.converted ? html` <span class="badge warn" title="مخزونه الحالي يُعتبر علباً ويُحوّل إلى شرائط">تحويل لشرائط</span>` : ''}`;
  }

  // What the row changes compared with the medicine in stock, under the price, cost and quantity cells.
  function hint(i, key) {
    const line = lineOf(i);
    if (!isOn(i) || !line || line.error || stale) return '';
    const typed = String(data[i][key] ?? '').trim();
    const b = line.before;
    if (key === 'sell_price' || key === 'cost_price') {
      const k = key === 'sell_price' ? 'price' : 'cost';
      const now = line.after[k];
      let text = '';
      if (b && b[k] !== now) text = `كان ${num(b[k])} ← سيصبح ${num(now)}`;
      else if (!typed) text = b ? `يبقى ${num(now)}` : now ? `تلقائي ${num(now)}` : '';
      else if (Number(typed.replace(/,/g, '')) !== now) text = `سيصبح ${num(now)}`; // rounded to the price step
      return text ? html`<div class="muted"><small>${text}</small></div>` : '';
    }
    if (key === 'quantity') {
      const med = { pack_size: line.pack_size, unit: line.unit };
      const parts = [];
      if (b) parts.push(`الحالي ${stockText(b.stock, { pack_size: b.pack_size, unit: b.unit })}`);
      if (line.quantity > 0) parts.push(`+ ${stockText(line.quantity, med)}`);
      return parts.length ? html`<div class="muted"><small>${parts.join(' ')}</small></div>` : '';
    }
    return '';
  }

  function rowHtml(i) {
    const d = data[i];
    const err = isOn(i) && !stale && lineOf(i)?.error;
    return html`<tr data-i="${i}" style="${!isOn(i) ? 'opacity:.5' : err ? 'background:#fff1f1' : ''}">
      <td><input type="checkbox" data-on ${isOn(i) ? 'checked' : ''} aria-label="استيراد هذا الصنف"></td>
      <td class="num muted">${i + 1}</td>
      <td class="rv-st" style="min-width:120px">${statusCell(i)}</td>
      ${COLS.map(([k, , w, dir]) => html`<td data-k="${k}">
        <input data-k="${k}" value="${d[k] ?? ''}" size="${w}" ${dir ? html`dir="${dir}"` : ''}
          ${noQty() && (k === 'quantity' || k === 'expiry_date') ? 'disabled' : ''}>
        <span class="rv-h">${hint(i, k)}</span></td>`)}
    </tr>`;
  }

  /** Update the status and hints of the rows on screen without touching the inputs (keeps focus while typing). */
  function paintRows() {
    for (const tr of table.querySelectorAll('tr[data-i]')) {
      const i = Number(tr.dataset.i);
      const err = isOn(i) && !stale && lineOf(i)?.error;
      tr.style.cssText = !isOn(i) ? 'opacity:.5' : err ? 'background:#fff1f1' : '';
      $('.rv-st', tr).innerHTML = toHtml(statusCell(i));
      for (const td of tr.querySelectorAll('td[data-k]')) $('.rv-h', td).innerHTML = toHtml(hint(i, td.dataset.k));
    }
  }

  function renderTable() {
    const rows = visible();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    page = Math.min(page, pages - 1);
    table.innerHTML = html`<thead><tr><th></th><th>#</th><th>الحالة</th>${COLS.map(([, label]) => html`<th>${label}</th>`)}</tr></thead>
      <tbody>${rows.length
        ? rows.slice(page * PAGE, (page + 1) * PAGE).map(rowHtml)
        : html`<tr><td colspan="${COLS.length + 3}">${empty('لا توجد أصناف في هذا التصنيف')}</td></tr>`}</tbody>`;
    $('#rv-pages', r).innerHTML = pages > 1
      ? html`<button class="btn" type="button" data-page="-1" ${page === 0 ? 'disabled' : ''}>السابق</button>
          <span class="muted"> صفحة ${page + 1} من ${pages} (${rows.length} صنف) </span>
          <button class="btn" type="button" data-page="1" ${page >= pages - 1 ? 'disabled' : ''}>التالي</button>`
      : '';
  }

  function renderSummary() {
    const on = data.filter((d) => d._on).length;
    const off = data.length - on;
    const errs = totals && !stale ? totals.errors : 0;
    const count = (pred) => [...review.entries()].filter(([i, l]) => isOn(i) && pred(l)).length;
    const warns = count((l) => !l.error && (l.no_price || l.placeholder_expiry || l.converted));
    const tabs = [
      ['all', `الكل (${data.length})`], ['new', `جديد (${count((l) => l.action === 'new')})`],
      ['update', `تحديث (${count((l) => l.action === 'update')})`], ['error', `أخطاء (${errs})`],
      ['warn', `تنبيهات (${warns})`], ['off', `مستبعد (${off})`],
    ];
    $('#rv-tabs', r).innerHTML = tabs.map(([k, label]) => html`<button type="button" data-filter="${k}" class="${filter === k ? 'active' : ''}">${label}</button>`);
    const box = $('#rv-summary', r);
    if (failed) box.innerHTML = html`<span class="text-danger">تعذر فحص الملف: ${failed}</span>`;
    else if (!on) box.innerHTML = html`لم يتم تحديد أي صنف للاستيراد.`;
    else if (stale || checking || !totals) box.innerHTML = html`جارٍ فحص ${on} صنف…`;
    else {
      box.innerHTML = html`راجع الأصناف قبل الاستيراد — <b>${on}</b> صنف محدد:
        <b>${totals.created}</b> جديد، <b>${totals.updated}</b> تحديث، <b>${totals.stocked}</b> رصيد يُضاف
        ${totals.no_price ? html`، <span class="text-warn">${totals.no_price} بدون سعر بيع</span>` : ''}
        ${totals.placeholder_expiry ? html`، <span class="text-warn">${totals.placeholder_expiry} بتاريخ انتهاء مؤقت</span>` : ''}
        ${totals.converted ? html`، <span class="text-warn">${totals.converted} يتحول مخزونه إلى شرائط</span>` : ''}
        ${errs ? html`<div class="text-danger" style="margin-top:4px"><b>${errs}</b> صنف فيه أخطاء — صحّحها أو استبعدها لتفعيل الاستيراد.</div>` : ''}`;
    }
    const btn = $('#rv-import', r);
    btn.disabled = !on || stale || checking || !!failed || errs > 0;
    btn.textContent = `تأكيد واستيراد ${on} صنف`;
  }

  /** The rows to send: the ticked ones, without quantities when the stock will come from a purchase order. */
  function outgoing() {
    const idx = data.map((_, i) => i).filter(isOn);
    const rows = idx.map((i) => {
      const { _on, ...d } = data[i];
      return noQty() ? { ...d, quantity: '', expiry_date: '' } : d;
    });
    return { idx, rows };
  }

  async function check() {
    const mine = ++seq;
    const { idx, rows } = outgoing();
    failed = null;
    if (!rows.length) {
      review = new Map();
      totals = null;
      stale = false;
      renderSummary();
      paintRows();
      return;
    }
    checking = true;
    renderSummary();
    try {
      const res = await POST('/api/medicines/import', { rows, dry_run: true });
      if (!res.dry_run) {
        // A server older than this page ignores dry_run and really imports: stop checking at once.
        live.abort();
        failed = 'الخادم يعمل بنسخة قديمة وقام بالاستيراد فعلاً. أعد تشغيل البرنامج ثم راجع الأصناف المستوردة.';
        checking = false;
        return renderSummary();
      }
      if (mine !== seq) return; // an edit came in meanwhile; its own check will paint
      review = new Map(res.review.map((line) => [idx[line.index], line]));
      totals = res;
      stale = false;
    } catch (err) {
      if (mine !== seq) return;
      failed = err.message;
    } finally {
      if (mine === seq) checking = false;
    }
    renderSummary();
    paintRows();
  }
  const recheckSoon = debounce(() => !live.signal.aborted && check(), 700);
  const changed = () => {
    stale = true;
    seq++; // drop any check already on its way
    renderSummary();
    paintRows();
    recheckSoon();
  };

  table.addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    if (!k) return;
    data[Number(e.target.closest('tr').dataset.i)][k] = e.target.value;
    changed();
  });
  table.addEventListener('change', (e) => {
    if (!('on' in e.target.dataset)) return;
    data[Number(e.target.closest('tr').dataset.i)]._on = e.target.checked;
    changed();
  });
  $('#rv-tabs', r).addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    filter = b.dataset.filter;
    page = 0;
    renderSummary();
    renderTable();
  });
  $('#rv-pages', r).addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (!b) return;
    page += Number(b.dataset.page);
    renderTable();
    table.parentElement.scrollTop = 0;
  });
  $('#rv-search', r).addEventListener('input', debounce((e) => {
    search = e.target.value.trim().toLowerCase();
    page = 0;
    renderTable();
  }, 250));
  $('#rv-all', r).addEventListener('click', () => {
    data.forEach((d) => (d._on = true));
    changed();
    renderTable();
  });
  $('#rv-drop-errors', r).addEventListener('click', () => {
    if (stale) return toast('انتظر حتى ينتهي الفحص', 'warn');
    for (const [i, line] of review) if (line.error) data[i]._on = false;
    changed();
    renderTable();
  });
  $('#no-qty', r).addEventListener('change', () => {
    changed();
    renderTable();
  }, { signal: live.signal });
  $('#rv-import', r).addEventListener('click', (ev) =>
    busy(ev.target, async () => {
      const { rows } = outgoing();
      const res = await POST('/api/medicines/import', { rows });
      const notes = [
        res.no_price ? `${res.no_price} صنف بدون سعر بيع (لن يُباع حتى تحدد سعره)` : '',
        res.placeholder_expiry ? `${res.placeholder_expiry} رصيد بتاريخ انتهاء مؤقت (${today(365)}) يجب تصحيحه` : '',
        res.converted ? `${res.converted} صنف تحوّل مخزونه من علب إلى شرائط` : '',
      ].filter(Boolean);
      toast([`تم: ${res.created} جديد، ${res.updated} محدث، ${res.stocked} رصيد مضاف`, ...notes].join('\n'), notes.length ? 'warn' : undefined);
      onImported();
    }).finally(renderSummary)
  );

  renderSummary();
  renderTable();
  check();
}

// Clear stock (or medicines + stock) before a fresh import. The server refuses once any sale exists.
function resetDialog(onDone) {
  modal({
    title: 'حذف المخزون للبدء باستيراد جديد',
    body: html`<form id="reset-form">
      <label class="check" style="align-items:flex-start"><input type="radio" name="mode" value="stock" checked>
        <span><b>حذف المخزون فقط</b> — تُحذف كل الكميات والتشغيلات وسجل حركتها. تبقى الأدوية بأسمائها وأسعارها،
        ثم استورد ملفاً فيه الكميات فيُضاف المخزون من جديد.</span></label>
      <label class="check" style="align-items:flex-start"><input type="radio" name="mode" value="all">
        <span><b>حذف الأدوية والمخزون (بداية من الصفر)</b> — تُحذف كل الأدوية والمخزون وأوامر الشراء.</span></label>
      <div class="alert-box" style="margin:12px 0">متاح فقط قبل تسجيل أي عملية بيع. تُؤخذ نسخة احتياطية تلقائياً قبل الحذف
        (تظهر في الإعدادات ← النسخ الاحتياطي). لا يمكن التراجع إلا باستعادة تلك النسخة.</div>
      <label class="field"><span>اكتب كلمة <b>حذف</b> للتأكيد</span><input name="confirm" autocomplete="off" required></label>
      <button class="btn danger" type="submit">${icon('trash')} حذف</button></form>`,
    onMount(r, close) {
      $('#reset-form', r).addEventListener('submit', (e) => {
        e.preventDefault();
        const body = formData(e.target);
        busy(e.submitter, async () => {
          const res = await POST('/api/inventory/reset', body);
          toast(res.mode === 'all'
            ? `تم حذف ${res.medicines} دواء و${res.batches} تشغيلة و${res.purchase_orders} أمر شراء`
            : `تم حذف ${res.batches} تشغيلة — الأدوية باقية`);
          close();
          onDone();
        });
      });
    },
  });
}

/** Page links: « 1 … 4 5 [6] 7 8 … 20 » */
// Stock count: the admin types what is really on the shelf; the server records the difference.
async function stockDialog(id, onSaved) {
  let m;
  try {
    m = await GET('/api/medicines/' + id);
  } catch (err) {
    return showError(err);
  }
  const n = packOf(m);
  const hasValidBatch = m.batches.some((b) => b.expiry_date >= today());
  const boxes = Math.floor(m.stock / n);
  modal({
    title: 'تعديل الكمية — ' + m.name,
    body: html`<form id="stf">
      <p style="margin-top:0">الكمية الصالحة في النظام: <b>${stockText(m.stock, m)}</b></p>
      ${m.expired_stock > 0 ? html`<div class="alert-box warn">الكمية المنتهية الصلاحية (${num(m.expired_stock)}) لا تدخل في هذا العد، وتُتلف من صفحة الدواء.</div>` : ''}
      <div class="grid c2">
        ${n > 1
          ? html`<label class="field"><span>العدد الفعلي — ${BOX} (${n} ${stripName(m)})</span><input name="boxes" type="number" min="0" step="1" value="${boxes}" required autofocus></label>
            <label class="field"><span>+ ${stripName(m)} منفردة</span><input name="strips" type="number" min="0" step="1" value="${m.stock - boxes * n}"></label>`
          : html`<label class="field"><span>العدد الفعلي على الرف</span><input name="boxes" type="number" min="0" step="1" value="${m.stock}" required autofocus></label>`}
      </div>
      <p class="muted" id="st-diff" style="margin-top:0">لا يوجد تغيير</p>
      ${hasValidBatch ? '' : html`<label class="field hidden" id="st-exp"><span>تاريخ الانتهاء للكمية المضافة *</span><input name="expiry_date" type="date" min="${today()}"></label>`}
      <label class="field"><span>السبب (اختياري)</span><input name="reason" placeholder="تعديل جرد" list="st-reasons">
        <datalist id="st-reasons"><option value="تعديل جرد"><option value="تالف"><option value="مفقود"><option value="إرجاع للمورد"><option value="استخدام داخلي"></datalist></label>
      <button class="btn primary">حفظ</button></form>`,
    onMount(r, close) {
      const f = $('#stf', r);
      const target = () => (Number(f.boxes.value) || 0) * n + (n > 1 ? Number(f.strips.value) || 0 : 0);
      const update = () => {
        const d = target() - m.stock;
        const el = $('#st-diff', r);
        el.textContent = d === 0 ? 'لا يوجد تغيير' : d > 0 ? `سيُضاف ${stockText(d, m)}` : `سيُخصم ${stockText(-d, m)}`;
        el.className = d === 0 ? 'muted' : d > 0 ? 'text-ok' : 'text-danger';
        const exp = $('#st-exp', r);
        if (exp) {
          exp.classList.toggle('hidden', d <= 0);
          f.expiry_date.required = d > 0;
        }
      };
      f.addEventListener('input', update);
      f.boxes.select();
      f.addEventListener('submit', (e) => {
        e.preventDefault();
        if (target() === m.stock) return close();
        busy(e.submitter, async () => {
          await POST(`/api/medicines/${m.id}/stock`, { quantity: target(), reason: f.reason.value, expiry_date: f.expiry_date?.value });
          toast('تم تعديل الكمية');
          close();
          onSaved();
        });
      });
    },
  });
}

function pager({ page, pages, total, page_size }) {
  if (!total) return '';
  const from = (page - 1) * page_size + 1;
  const to = Math.min(page * page_size, total);
  const nums = [...new Set([1, page - 2, page - 1, page, page + 1, page + 2, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const links = nums.flatMap((n, i) => [
    i && n - nums[i - 1] > 1 ? html`<span class="muted">…</span>` : '',
    html`<button class="btn sm ${n === page ? 'primary' : ''}" data-page="${n}" ${n === page ? 'aria-current="page"' : ''}>${n}</button>`,
  ]);
  return html`<span class="muted">عرض ${from}–${to} من ${total}</span><span class="spacer"></span>
    ${pages > 1 ? html`<button class="btn sm" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>السابق</button>${links}
      <button class="btn sm" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>التالي</button>` : ''}`;
}

const PAGE_SIZE = 50;

/** Sell price cell: editable for the admin. A medicine with boxes has a box price and a strip price. */
function priceCell(m) {
  const n = packOf(m);
  const input = (field, value, label) => html`<input class="price-edit" type="text" inputmode="decimal" autocomplete="off" data-money min="0"
    value="${value || ''}" data-price="${m.id}" data-field="${field}" placeholder="السعر" title="اكتب السعر الجديد ثم اضغط Enter"
    aria-label="${label} ${m.name}">`;
  if (!isAdmin()) {
    return n > 1
      ? html`${moneyH(m.pack_price)} <small class="muted">/ ${boxLabel(m)}</small><div><small class="muted">${num(m.sell_price)} / ${stripName(m)}</small></div>`
      : moneyH(m.sell_price);
  }
  if (n === 1) {
    return html`${input('sell_price', m.sell_price, 'سعر بيع')}<div class="muted"><small>شراء: ${num(m.cost_price)}</small></div>`;
  }
  return html`<div class="pack-prices">
      <label><small class="muted">${boxLabel(m)}</small>${input('pack_price', m.pack_price, 'سعر علبة')}</label>
      <label><small class="muted">${stripName(m)}</small>${input('sell_price', m.sell_price, 'سعر شريط')}</label></div>
    <div class="muted"><small>شراء العلبة: ${num(m.cost_price * n)}</small></div>`;
}

// The list's search, filter and page are kept in its address (and for this tab), so coming back from a
// medicine — with the browser's back button or the medicine's "رجوع" button — shows the same list again.
const LIST_KEY = 'pharmacy:medicines-list';
export function medicinesListHref() {
  try {
    const saved = sessionStorage.getItem(LIST_KEY);
    if (saved && /^#\/medicines(\?|$)/.test(saved)) return saved;
  } catch {}
  return '#/medicines';
}

export default async function medicines(root) {
  setHeader('الأدوية والمخزون', html`
    ${isAdmin() ? html`<button class="btn primary" id="add">${icon('plus')} إضافة دواء</button>
      <button class="btn" id="import">استيراد من Excel</button>
      <button class="btn" id="assign-barcodes" title="امسح باركود الأدوية واحداً تلو الآخر">${icon('barcode')} ربط الباركود</button>
      <a class="btn" href="#/medicines/split" title="تقسيم العلب والكراتين إلى شرائط لبيعها بالشريط">البيع بالشريط</a>` : ''}
    <button class="btn" id="export">${icon('download')} تصدير</button>
    ${isAdmin() ? html`<button class="btn" id="price-catalog"
      title="ملف واحد يفتح على الجوال بدون إنترنت وبدون الكمبيوتر للبحث عن سعر أي دواء">${icon('download')} قائمة الأسعار للجوال</button>` : ''}
    ${isAdmin() ? html`<button class="btn danger-outline" id="reset">${icon('trash')} حذف المخزون</button>` : ''}`);

  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  let filter = params.get('filter') || '';
  let q = params.get('q') || '';
  let rows = [];
  let page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const listQuery = () => ({ q, filter, inactive: $('#inactive', root).checked ? '1' : '' });

  root.innerHTML = html`
    <div class="toolbar">
      <input type="search" id="q" class="search" placeholder="بحث بالاسم أو الاسم العلمي أو الباركود…">
      <div class="seg" id="filters">
        <button data-f="">الكل</button><button data-f="low">مخزون منخفض</button><button data-f="out">نفد من المخزون</button><button data-f="no_price">بدون سعر</button><button data-f="no_barcode">بدون باركود</button>
      </div>
      <label class="check" style="margin:0"><input type="checkbox" id="inactive"> إظهار الموقوفة</label>
      <span class="spacer"></span><span class="muted" id="count"></span>
    </div>
    <div class="card"><div class="table-wrap"><table class="tbl">
      <thead><tr><th>الاسم</th><th>الباركود</th><th>التصنيف</th><th class="num">سعر البيع</th><th class="num">المخزون</th><th>أقرب انتهاء</th><th></th></tr></thead>
      <tbody id="rows"></tbody></table></div></div>
    <div class="pager" id="pager"></div>`;
  $('#q', root).value = q;
  $('#inactive', root).checked = params.get('inactive') === '1';

  function saveListState() {
    // Only while this list is still the page on screen (the answer may arrive after the user moved on).
    if (location.hash.split('?')[0] !== '#/medicines') return;
    const addr = '#/medicines' + qs({ ...listQuery(), page: page > 1 ? page : '' });
    if (location.hash !== addr) history.replaceState(null, '', addr);
    try {
      sessionStorage.setItem(LIST_KEY, addr);
    } catch {}
  }

  // Search, filters and the "show inactive" box start again from page 1.
  const reload = () => {
    page = 1;
    return load();
  };

  async function load() {
    let res;
    try {
      res = await GET('/api/medicines' + qs({ ...listQuery(), page, page_size: PAGE_SIZE }));
    } catch (err) {
      return showError(err);
    }
    rows = res.rows;
    page = res.page;
    saveListState();
    $$filters();
    $('#count', root).textContent = `${res.total} صنف`;
    $('#pager', root).innerHTML = pager(res);
    $('#rows', root).innerHTML = rows.length
      ? rows
          .map(
            (m) => html`<tr class="clickable ${m.active ? '' : 'muted-row'}" data-id="${m.id}">
            <td><b>${m.name}</b> ${m.requires_prescription ? html`<span class="badge warn">بوصفة</span>` : ''}
              ${m.sell_price > 0 ? '' : html`<span class="badge danger">بدون سعر</span>`}
              ${m.active ? '' : html`<span class="badge">موقوف</span>`}
              <div class="muted"><small>${[m.generic_name, m.form, m.unit].filter(Boolean).join(' · ')}</small></div></td>
            <td dir="ltr" style="text-align:right">${isAdmin()
              ? html`<input class="barcode-edit" dir="ltr" autocomplete="off" value="${m.barcode || ''}" data-barcode="${m.id}"
                  placeholder="+ باركود" title="امسح الباركود أو اكتبه ثم اضغط Enter" aria-label="باركود ${m.name}">`
              : m.barcode || ''}</td>
            <td>${m.category || ''}</td>
            <td class="num">${priceCell(m)}</td>
            <td class="num"><span class="badge ${m.stock <= 0 ? 'danger' : m.stock <= m.min_stock ? 'warn' : 'ok'}">${stockText(m.stock, m)}</span>
              ${isAdmin() ? html`<button class="icon-btn" data-stock="${m.id}" title="تعديل الكمية" aria-label="تعديل كمية ${m.name}">${icon('edit', 16)}</button>` : ''}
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
    reload();
  }));
  $('#q', root).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      q = e.target.value.trim();
      reload();
    }
  });
  $('#inactive', root).addEventListener('change', reload);
  $('#filters', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    filter = b.dataset.f;
    reload();
  });
  $('#pager', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (!b || b.disabled) return;
    page = Number(b.dataset.page);
    load().then(() => root.scrollIntoView({ block: 'start' }));
  });
  // Admin quick price edit: Enter (or leaving the box) saves, Esc puts the old price back.
  // data-field: sell_price (strip price, or the only price) or pack_price (box price).
  async function savePrice(input) {
    const m = rows.find((x) => x.id === Number(input.dataset.price));
    if (!m || input.classList.contains('saving')) return;
    const field = input.dataset.field || 'sell_price';
    const value = Number(input.value);
    if (input.value === '' || value === m[field]) {
      input.value = m[field] || '';
      return;
    }
    if (!(value > 0)) {
      toast('السعر يجب أن يكون أكبر من صفر', 'error');
      input.value = m[field] || '';
      return;
    }
    input.classList.add('saving');
    try {
      const updated = await PUT(`/api/medicines/${m.id}/price`, { [field]: value });
      const what = packOf(m) > 1 ? (field === 'pack_price' ? ` (${BOX})` : ` (${stripName(m)})`) : '';
      const notes = [`تم تغيير سعر "${m.name}"${what} من ${num(m[field])} إلى ${num(updated[field])}`];
      if (field === 'pack_price' && updated.sell_price !== m.sell_price) {
        notes.push(`وسعر ${stripName(m)} إلى ${num(updated.sell_price)}`);
      }
      toast(notes.join('\n'));
      Object.assign(m, { sell_price: updated.sell_price, pack_price: updated.pack_price });
      input.closest('td').querySelectorAll('[data-field]').forEach((x) => (x.value = m[x.dataset.field] || ''));
      input.classList.add('saved');
      setTimeout(() => input.classList.remove('saved'), 1500);
      if (filter === 'no_price') load();
    } catch (err) {
      showError(err);
      input.value = m[field] || '';
    } finally {
      input.classList.remove('saving');
    }
  }
  $('#rows', root).addEventListener('keydown', (e) => {
    const input = e.target.closest('[data-price]');
    if (!input) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      input.blur(); // saves through the change/blur handler below
    } else if (e.key === 'Escape') {
      const m = rows.find((x) => x.id === Number(input.dataset.price));
      input.value = m?.[input.dataset.field || 'sell_price'] || '';
      input.blur();
    }
  });
  $('#rows', root).addEventListener('focusout', (e) => {
    if (e.target.matches?.('[data-price]')) savePrice(e.target);
    if (e.target.matches?.('[data-barcode]')) saveBarcode(e.target);
  });

  // Admin quick barcode: scan (or type + Enter) into a row's barcode box; it saves and the next row's box
  // gets the focus, so a whole page can be scanned one box after another. Esc puts the old barcode back.
  async function saveBarcode(input) {
    const m = rows.find((x) => x.id === Number(input.dataset.barcode));
    if (!m || input.classList.contains('saving')) return;
    const value = input.value.trim();
    if (value === (m.barcode || '')) return;
    if (!value) {
      toast('لحذف الباركود استخدم زر "تعديل"', 'error');
      input.value = m.barcode || '';
      return;
    }
    input.classList.add('saving');
    try {
      const updated = await PUT(`/api/medicines/${m.id}/barcode`, { barcode: value });
      m.barcode = updated.barcode;
      input.value = m.barcode;
      toast(`تم حفظ باركود "${m.name}"`);
      input.classList.add('saved');
      setTimeout(() => input.classList.remove('saved'), 1500);
    } catch (err) {
      showError(err);
      input.value = m.barcode || '';
    } finally {
      input.classList.remove('saving');
    }
  }
  // A scan replaces the barcode in the box instead of being added after it.
  $('#rows', root).addEventListener('focusin', (e) => {
    if (e.target.matches?.('[data-barcode]')) e.target.select();
  });
  $('#rows', root).addEventListener('keydown', (e) => {
    const input = e.target.closest('[data-barcode]');
    if (!input) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const all = [...root.querySelectorAll('#rows [data-barcode]')];
      const next = all[all.indexOf(input) + 1];
      if (next) next.focus(); // moving the focus saves this one through the focusout handler
      else input.blur();
    } else if (e.key === 'Escape') {
      const m = rows.find((x) => x.id === Number(input.dataset.barcode));
      input.value = m?.barcode || '';
      input.blur();
    }
  });

  $('#rows', root).addEventListener('click', (e) => {
    if (e.target.matches('[data-barcode]')) return e.target.select(); // a click would otherwise drop the selection
    if (e.target.closest('[data-price]')) return; // editing in the row, not opening the medicine
    const stock = e.target.closest('[data-stock]');
    if (stock) return stockDialog(Number(stock.dataset.stock), load);
    const edit = e.target.closest('[data-edit]');
    if (edit) {
      const m = rows.find((x) => x.id === Number(edit.dataset.edit));
      return openMedicineForm(m, load);
    }
    const tr = e.target.closest('tr[data-id]');
    if (tr) location.hash = '#/medicines/' + tr.dataset.id;
  });
  $('#add')?.addEventListener('click', () => openMedicineForm(null, (m) => (location.hash = '#/medicines/' + m.id)));
  $('#import')?.addEventListener('click', () => importDialog(reload));
  $('#assign-barcodes')?.addEventListener('click', () => barcodeDialog(load));
  $('#reset')?.addEventListener('click', () => resetDialog(reload));
  // Fetched rather than a plain download link, so a failure shows its reason instead of a silent "Failed" download.
  $('#price-catalog')?.addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      const res = await fetch('/api/medicines/price-catalog', { credentials: 'same-origin' });
      if (!res.ok || !(res.headers.get('content-type') || '').includes('text/html')) {
        const data = await res.json().catch(() => null);
        throw new Error(res.ok || res.status === 404 || res.status === 400
          ? 'الخادم لا يعرف قائمة الأسعار بعد — أغلق نافذة النظام وشغّله من جديد ثم حاول مرة أخرى.'
          : data?.error || `تعذر تنزيل قائمة الأسعار (${res.status})`);
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = `قائمة-الأسعار-${today()}.html`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      toast('تم تنزيل قائمة الأسعار — أرسل الملف إلى الجوال وافتحه بالمتصفح');
    })
  );

  // Export every medicine matching the current search/filter, not just the page on screen.
  $('#export').addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      const all = await GET('/api/medicines' + qs({ ...listQuery(), limit: 5000 }));
      // Like the import file: for a medicine with boxes, prices and the minimum are per box, stock is in strips.
      const round2 = (x) => Math.round(x * 100) / 100;
      downloadCsv(`الأدوية-${today()}.csv`,
        ['الاسم', 'الاسم العلمي', 'الباركود', 'التصنيف', 'الشكل', 'الوحدة', 'سعر البيع', ...(isAdmin() ? ['سعر الشراء'] : []),
          'عدد الشرائط في العلبة', 'سعر الشريط', 'المخزون (بالوحدة الصغرى)', 'الحد الأدنى', 'أقرب انتهاء'],
        all.map((m) => {
          const n = packOf(m);
          return [m.name, m.generic_name, m.barcode, m.category, m.form, m.unit, n > 1 ? m.pack_price : m.sell_price,
            ...(isAdmin() ? [round2(m.cost_price * n)] : []), n > 1 ? n : '', n > 1 ? m.sell_price : '', m.stock,
            round2(m.min_stock / n), m.nearest_expiry];
        }));
    })
  );

  // Scanning on this page searches for the scanned barcode.
  const stop = listenForScanner((code) => {
    $('#q', root).value = code;
    q = code;
    reload();
  });
  await load();
  $('#q', root).focus();
  return stop;
}
