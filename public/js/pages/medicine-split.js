// Selling by the strip: split medicines counted in boxes or cartons into strips, many at once.
// The admin types how many strips each box holds; stock so far (in boxes) becomes strips, the old price
// becomes the box price, and the strip price is box ÷ strips unless typed. Empty rows are left as they are.
import { GET, POST, html, $, num, money, busy, toast, showError, confirmDialog, empty, debounce, roundPrice } from '../core.js';
import { setHeader } from '../main.js';

const SPLIT_UNITS = ['علبة', 'كرتونة'];

/** Default name of the small unit: sachets for sachet medicines, strips otherwise. */
const defaultUnit = (m) => (/كيس|أكياس|اكياس/.test(m.form || '') ? 'كيس' : 'شريط');

export default async function medicineSplit(root) {
  setHeader('البيع بالشريط — تقسيم العلب', html`<a class="btn" href="#/medicines">رجوع إلى الأدوية</a>`);

  root.innerHTML = html`
    <div class="alert-box">
      اكتب <b>عدد الشرائط في العلبة</b> لكل صنف تريد بيعه بالعلبة أو بشريط واحد أو أكثر، ثم اضغط "حفظ".
      <ul style="margin:6px 0 0;padding-inline-start:20px">
        <li>المخزون الحالي يُحسب علباً ويتحول إلى شرائط (مثال: 3 علب × 10 = 30 شريط).</li>
        <li>السعر الحالي يصبح سعر العلبة، وسعر الشريط = سعر العلبة ÷ عدد الشرائط — ويمكنك كتابة سعر آخر للشريط.</li>
        <li>الأصناف المتروكة فارغة لا تتغير. تؤخذ نسخة احتياطية قبل الحفظ.</li>
      </ul>
    </div>
    <div class="toolbar">
      <input type="search" id="q" class="search" placeholder="بحث بالاسم أو الاسم العلمي…">
      <div class="seg" id="units"><button data-u="">الكل</button>${SPLIT_UNITS.map((u) => html`<button data-u="${u}">${u}</button>`)}</div>
      <span class="spacer"></span><span class="muted" id="count"></span>
    </div>
    <div class="card"><div class="table-wrap"><table class="tbl">
      <thead><tr><th>الصنف</th><th>الوحدة</th><th class="num">المخزون الحالي</th><th class="num">السعر الحالي</th>
        <th>عدد الشرائط في العلبة</th><th>اسم الوحدة الصغيرة</th><th>سعر الشريط</th><th>بعد التقسيم</th></tr></thead>
      <tbody id="rows"></tbody></table></div></div>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn primary" id="save" disabled>حفظ</button>
      <span class="muted" id="save-hint"></span>
    </div>`;

  let all = [];
  let q = '';
  let unitFilter = '';
  const entries = new Map(); // medicine id -> { pack_size, unit, sell_price } typed by the admin

  async function load() {
    try {
      const meds = await GET('/api/medicines?limit=5000');
      all = meds.filter((m) => m.active && !(m.pack_size > 1) && SPLIT_UNITS.includes(m.unit));
    } catch (err) {
      return showError(err);
    }
    render();
  }

  const visible = () =>
    all.filter((m) => (!unitFilter || m.unit === unitFilter) &&
      (!q || [m.name, m.generic_name, m.barcode].some((s) => s && s.toLowerCase().includes(q.toLowerCase()))));

  /** The typed values of a medicine, or null when its strips-per-box box is empty or invalid. */
  function entryOf(m) {
    const e = entries.get(m.id);
    const n = Number(e?.pack_size);
    return e && Number.isInteger(n) && n >= 2 ? { ...e, n } : null;
  }

  function afterText(m) {
    const e = entryOf(m);
    if (!e) return '';
    const unit = e.unit?.trim() || defaultUnit(m);
    const strip = e.sell_price !== '' && e.sell_price != null ? roundPrice(Number(e.sell_price)) : roundPrice(m.sell_price / e.n);
    return html`<small><b>${num(m.stock * e.n)} ${unit}</b> — العلبة ${money(m.sell_price)}، ${unit} ${money(strip)}</small>`;
  }

  function render() {
    root.querySelectorAll('#units button').forEach((b) => b.classList.toggle('active', b.dataset.u === unitFilter));
    const rows = visible();
    $('#count', root).textContent = `${rows.length} صنف لم يُقسم بعد`;
    $('#rows', root).innerHTML = rows.length
      ? rows.map((m) => {
          const e = entries.get(m.id) || {};
          return html`<tr data-id="${m.id}">
            <td><b>${m.name}</b><div class="muted"><small>${[m.generic_name, m.form].filter(Boolean).join(' · ')}</small></div></td>
            <td>${m.unit}</td>
            <td class="num">${num(m.stock)}</td>
            <td class="num">${m.sell_price > 0 ? money(m.sell_price) : html`<span class="badge danger">بدون سعر</span>`}</td>
            <td><input class="price-edit" style="width:90px" type="number" min="2" step="1" inputmode="numeric" data-k="pack_size"
              value="${e.pack_size ?? ''}" placeholder="مثال: 10" aria-label="عدد الشرائط في علبة ${m.name}"></td>
            <td><input style="width:90px" maxlength="50" data-k="unit" value="${e.unit ?? ''}" placeholder="${defaultUnit(m)}"
              aria-label="اسم الوحدة الصغيرة لـ ${m.name}"></td>
            <td><input class="price-edit" style="width:110px" type="text" inputmode="decimal" autocomplete="off" data-money min="0" data-k="sell_price"
              value="${e.sell_price ?? ''}" placeholder="العلبة ÷ العدد" aria-label="سعر الشريط لـ ${m.name}"></td>
            <td data-after>${afterText(m)}</td>
          </tr>`;
        }).join('')
      : html`<tr><td colspan="8">${empty(all.length ? 'لا توجد نتائج' : 'كل العلب والكراتين مقسمة إلى شرائط')}</td></tr>`;
    updateSave();
  }

  function ready() {
    return all.filter(entryOf);
  }

  function updateSave() {
    const n = ready().length;
    $('#save', root).disabled = !n;
    $('#save', root).textContent = n ? `حفظ (${n} صنف)` : 'حفظ';
    $('#save-hint', root).textContent = n ? '' : 'اكتب عدد الشرائط (2 أو أكثر) لصنف واحد على الأقل';
  }

  $('#rows', root).addEventListener('input', (ev) => {
    const input = ev.target.closest('[data-k]');
    const tr = ev.target.closest('tr[data-id]');
    if (!input || !tr) return;
    const id = Number(tr.dataset.id);
    const e = entries.get(id) || {};
    e[input.dataset.k] = input.value;
    entries.set(id, e);
    const m = all.find((x) => x.id === id);
    $('[data-after]', tr).innerHTML = afterText(m);
    updateSave();
  });

  $('#q', root).addEventListener('input', debounce((ev) => {
    q = ev.target.value.trim();
    render();
  }));
  $('#units', root).addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-u]');
    if (!b) return;
    unitFilter = b.dataset.u;
    render();
  });

  $('#save', root).addEventListener('click', (ev) => {
    const list = ready();
    if (!list.length) return;
    busy(ev.currentTarget, async () => {
      const names = list.slice(0, 15).map((m) => `• ${m.name}: ${entryOf(m).n} في العلبة`).join('\n');
      const more = list.length > 15 ? `\n… و${list.length - 15} صنف آخر` : '';
      const ok = await confirmDialog(
        `سيتم تقسيم ${list.length} صنف إلى شرائط وتحويل مخزونها من علب إلى شرائط:\n${names}${more}\n\nلا يمكن التراجع عن ذلك من هنا (تؤخذ نسخة احتياطية أولاً).`,
        { okText: 'تقسيم' }
      );
      if (!ok) return;
      try {
        const res = await POST('/api/medicines/split', {
          items: list.map((m) => {
            const e = entryOf(m);
            return { id: m.id, pack_size: e.n, unit: e.unit?.trim() || defaultUnit(m), sell_price: e.sell_price ?? '' };
          }),
        });
        toast(`تم تقسيم ${res.split} صنف — يمكن بيعها الآن بالعلبة أو بالشريط`);
        for (const m of list) entries.delete(m.id);
        await load();
      } catch (err) {
        if (err.details?.length) err.message += '\n' + err.details.map((d) => `${d.name}: ${d.message}`).join('\n');
        showError(err);
      }
    });
  });

  await load();
}
