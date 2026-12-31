// Stock and expiry alerts, most urgent first: out of stock, low stock, expired on the shelf, expiring soon.
// Each row says how urgent it is (sales pace, days of stock left) and who to order from, and an out-of-stock
// or low item can be added to the next order list from here, one at a time or several ticked together.
import { GET, POST, html, $, $$, num, ltr, expiryBadge, empty, downloadCsv, today, isAdmin, stockText, packOf, BOX, busy, toast } from '../core.js';
import { setHeader, refreshBadges } from '../main.js';
import { icon } from '../icons.js';
import { printAlerts } from '../alerts-print.js';

/** What the next order list counts in for a medicine: boxes when it has them. */
export const orderUnit = (m) => (packOf(m) > 1 ? BOX : m.unit || 'وحدة');
/** "≈ 5 أيام" of stock left at the last 30 days' pace. */
export const coverText = (m) => (m.days_cover == null ? 'لا مبيعات' : m.days_cover < 1 ? 'أقل من يوم' : `≈ ${num(m.days_cover)} يوم`);
/** Stock that may still be on the shelf when a batch expires, or 0 if it should all sell in time. */
export const leftAtExpiry = (b) => Math.max(0, b.quantity - (b.sells_before_expiry || 0));

export default async function alerts(root) {
  const d = await GET('/api/alerts');
  const admin = isAdmin();
  const short = d.out_of_stock.length + d.low_stock.length;
  setHeader('التنبيهات', html`<button class="btn" id="print">${icon('print')} طباعة</button>
    <button class="btn" id="csv">${icon('download')} تصدير</button>`);

  const SECTIONS = [
    { id: 'out', rows: d.out_of_stock, label: 'نفد من المخزون', tone: 'danger' },
    { id: 'low', rows: d.low_stock, label: 'مخزون منخفض', tone: 'warn' },
    { id: 'expired', rows: d.expired, label: 'منتهية الصلاحية', tone: 'danger' },
    { id: 'expiring', rows: d.expiring, label: `تنتهي خلال ${num(d.days)} يوم`, tone: 'warn' },
  ];

  const nameCell = (id, name, barcode) => html`<td><a href="#/medicines/${id}"><b>${name}</b></a>
    ${barcode ? html`<br><small class="muted" dir="ltr">${barcode}</small>` : ''}</td>`;
  const supplierText = (s) => (s ? html`${admin ? html`<a href="#/suppliers/${s.supplier_id}">${s.supplier_name}</a>` : s.supplier_name}` : html`<span class="muted">—</span>`);

  // The next order list: already on it, on an open purchase order, or a box to add it with a suggested quantity.
  const orderCell = (m) => {
    if (m.on_list != null) return html`<span class="badge ok">في الطلبية: ${num(m.on_list)} ${orderUnit(m)}</span>`;
    const po = m.on_order != null ? html`<small class="muted">في أمر شراء مفتوح: ${num(m.on_order)}</small><br>` : '';
    return html`${po}<span class="add-need"><input class="qty-edit" type="number" min="1" step="1" value="${m.suggested}"
        aria-label="كمية ${m.name}" data-qty="${m.id}"> ${orderUnit(m)}
      <button type="button" class="btn sm primary" data-add="${m.id}">أضف للطلبية</button></span>`;
  };

  // Tick box to add several items together; none once the item is on the next order list.
  const checkCell = (m) => (m.on_list != null ? '' : html`<input type="checkbox" data-check="${m.id}" aria-label="تحديد ${m.name}">`);

  const medTable = (rows, low) => html`<div class="table-wrap"><table class="tbl">
    <thead><tr><th style="width:36px"><input type="checkbox" data-check-all aria-label="تحديد الكل"></th>
      <th>الدواء</th><th class="num">${low ? 'المخزون' : 'الحالة'}</th><th class="num">الحد الأدنى</th>
      <th class="num">مبيعات 30 يوماً</th>${low ? html`<th class="num">يكفي لـ</th>` : ''}<th>آخر مورد</th><th>الطلبية القادمة</th></tr></thead>
    <tbody>${rows.map((m) => html`<tr>
      <td data-tick="${m.id}">${checkCell(m)}</td>
      ${nameCell(m.id, m.name, m.barcode)}
      <td class="num">${low
        ? html`<span class="badge warn">${stockText(m.stock, m)}</span>`
        : m.was_stocked ? html`<span class="badge danger">نفد</span>` : html`<span class="badge">لم يُستلم بعد</span>`}</td>
      <td class="num">${m.min_stock > 0 ? stockText(m.min_stock, m) : '—'}</td>
      <td class="num">${m.sold_30 ? stockText(m.sold_30, m) : html`<span class="muted">0</span>`}</td>
      ${low ? html`<td class="num ${m.days_cover != null && m.days_cover <= 7 ? 'text-danger' : ''}">${coverText(m)}</td>` : ''}
      <td>${supplierText(m.last_supply)}${m.last_supply ? html`<br><small class="muted">${m.last_supply.received_date ? ltr(m.last_supply.received_date) : ''}${admin && m.last_supply.box_cost ? html` · ${num(m.last_supply.box_cost)} لل${orderUnit(m)}` : ''}</small>` : ''}</td>
      <td data-order="${m.id}">${orderCell(m)}</td></tr>`)}</tbody></table></div>`;

  const batchTable = (rows, expiring) => html`<div class="table-wrap"><table class="tbl">
    <thead><tr><th>الدواء</th><th>التشغيلة</th><th>تاريخ الانتهاء</th><th class="num">${expiring ? 'المتبقي' : 'منذ'}</th>
      <th class="num">الكمية</th>${expiring ? html`<th class="num">مبيعات 30 يوماً</th><th>التوقع</th>` : ''}<th>المورد</th></tr></thead>
    <tbody>${rows.map((b) => {
      const left = expiring ? leftAtExpiry(b) : 0;
      return html`<tr>
      ${nameCell(b.medicine_id, b.name, b.barcode)}
      <td dir="ltr" style="text-align:right">${b.batch_no || '—'}</td><td>${expiryBadge(b.expiry_date)}</td>
      <td class="num">${expiring ? (b.days_left === 0 ? 'اليوم' : `${num(b.days_left)} يوم`) : `${num(b.days_ago)} يوم`}</td>
      <td class="num"><b>${stockText(b.quantity, b)}</b></td>
      ${expiring ? html`<td class="num">${b.sold_30 ? stockText(b.sold_30, b) : html`<span class="muted">0</span>`}</td>
        <td>${left > 0 ? html`<span class="badge warn">قد يتبقى ${stockText(left, b)}</span>` : html`<span class="badge ok">يُتوقع بيعها</span>`}</td>` : ''}
      <td>${supplierText(b.supplier)}</td></tr>`;
    })}</tbody></table></div>`;

  const hints = {
    out: html`<a href="#/needs">الطلبية القادمة</a>`,
    low: html`<small class="muted">"يكفي لـ" حسب سرعة البيع في آخر 30 يوماً</small>`,
    expired: html`<small class="muted">${admin ? 'اسحبها من الرف — افتح الدواء واختر "تعديل الكمية" ← إتلاف، أو أرجعها للمورد' : 'اسحبها من الرف وأبلغ المدير لتسجيل الإتلاف'}</small>`,
    expiring: html`<small class="muted">"قد يتبقى": ما لن يُباع قبل الانتهاء بسرعة البيع الحالية — فكّر في إرجاعه للمورد أو تقديمه في البيع</small>`,
  };
  const body = { out: () => medTable(d.out_of_stock, false), low: () => medTable(d.low_stock, true), expired: () => batchTable(d.expired, false), expiring: () => batchTable(d.expiring, true) };

  root.innerHTML = html`
    <div class="stats alert-jumps">
      ${SECTIONS.map((s) => html`<button type="button" class="stat ${s.rows.length ? s.tone : ''}" data-jump="${s.id}" ${s.rows.length ? '' : 'disabled'}>
        <div class="stat-label">${s.label}</div><div class="stat-value">${num(s.rows.length)}</div></button>`)}
    </div>
    ${short ? html`<p class="muted" style="margin:-6px 0 14px">${num(short)} صنف ناقص — حدد الأصناف التي تريدها وأضفها معاً للطلبية القادمة، أو أضف كل صنف وحده. يمكنك تعديل الكمية المقترحة قبل الإضافة.</p>` : ''}
    <div class="stack">
      ${SECTIONS.some((s) => s.rows.length)
        ? SECTIONS.filter((s) => s.rows.length).map((s) => html`<div class="card" id="sec-${s.id}">
            <header><h3 class="text-${s.tone}">${s.label} (${num(s.rows.length)})</h3>${hints[s.id]}</header>
            ${body[s.id]()}</div>`)
        : html`<div class="card">${empty('لا توجد تنبيهات — المخزون والصلاحيات سليمة')}</div>`}
    </div>
    <div class="card bulk-bar" id="bulk-bar" hidden>
      <b id="bulk-count" aria-live="polite"></b><span class="spacer"></span>
      <button type="button" class="btn" id="bulk-clear">إلغاء التحديد</button>
      <button type="button" class="btn primary" id="bulk-add">${icon('plus')} أضف المحدد للطلبية</button>
    </div>`;

  const shortItems = new Map([...d.out_of_stock, ...d.low_stock].map((m) => [m.id, m]));
  const quantityOf = (id) => Math.floor(Number($(`[data-qty="${id}"]`, root).value) || 0);
  const ticked = () => $$('[data-check]', root).filter((c) => c.checked).map((c) => Number(c.dataset.check));

  /** Match each table's "select all" box and the bulk bar to what is ticked. */
  function syncBulk() {
    $$('[data-check-all]', root).forEach((all) => {
      const boxes = $$('[data-check]', all.closest('table'));
      const n = boxes.filter((c) => c.checked).length;
      all.disabled = !boxes.length;
      all.checked = n > 0 && n === boxes.length;
      all.indeterminate = n > 0 && n < boxes.length;
    });
    const n = ticked().length;
    $('#bulk-bar', root).hidden = !n;
    $('#bulk-count', root).textContent = `المحدد: ${num(n)} صنف`;
  }
  /** Show an item as being on the next order list. */
  function markListed(id, quantity) {
    const m = shortItems.get(id);
    m.on_list = quantity;
    $(`[data-order="${id}"]`, root).innerHTML = orderCell(m).toString();
    $(`[data-tick="${id}"]`, root).innerHTML = '';
  }

  $$('[data-check-all]', root).forEach((all) =>
    all.addEventListener('change', () => {
      $$('[data-check]', all.closest('table')).forEach((c) => (c.checked = all.checked));
      syncBulk();
    })
  );
  $$('[data-check]', root).forEach((c) => c.addEventListener('change', syncBulk));
  $('#bulk-clear', root).addEventListener('click', () => {
    $$('[data-check]', root).forEach((c) => (c.checked = false));
    syncBulk();
  });
  $('#bulk-add', root).addEventListener('click', (e) => {
    const items = ticked().map((id) => ({ medicine_id: id, quantity: quantityOf(id) }));
    if (!items.length) return;
    const wrong = items.find((x) => x.quantity < 1);
    if (wrong) {
      $(`[data-qty="${wrong.medicine_id}"]`, root).focus();
      return toast(`أدخل كمية صحيحة لـ "${shortItems.get(wrong.medicine_id).name}"`, 'error');
    }
    busy(e.currentTarget, async () => {
      const res = await POST('/api/needs/bulk', { items });
      res.items.forEach((x) => markListed(x.medicine_id, x.quantity));
      syncBulk();
      toast(`تمت إضافة ${num(res.added)} صنف إلى الطلبية القادمة${res.skipped ? ` (${num(res.skipped)} موجود مسبقاً)` : ''}`);
      refreshBadges();
    });
  });
  syncBulk();

  root.querySelectorAll('[data-jump]').forEach((b) =>
    b.addEventListener('click', () => $(`#sec-${b.dataset.jump}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  );
  root.querySelectorAll('[data-add]').forEach((b) =>
    b.addEventListener('click', () => {
      const id = Number(b.dataset.add);
      const m = shortItems.get(id);
      const quantity = quantityOf(id);
      if (quantity < 1) return toast('أدخل كمية صحيحة', 'error');
      busy(b, async () => {
        const note = m.stock <= 0 ? 'من التنبيهات: نفد من المخزون' : `من التنبيهات: مخزون منخفض (${m.stock} من ${m.min_stock})`;
        await POST('/api/needs', { medicine_id: id, quantity, note });
        markListed(id, quantity);
        syncBulk();
        toast(`أُضيف "${m.name}" للطلبية القادمة`);
        refreshBadges();
      });
    })
  );
  $('#print').addEventListener('click', () => printAlerts(d));
  $('#csv').addEventListener('click', () =>
    downloadCsv(`تنبيهات-${today()}.csv`,
      ['النوع', 'الدواء', 'الباركود', 'التشغيلة', 'الانتهاء', 'الكمية', 'الحد الأدنى', 'مبيعات 30 يوماً', 'آخر مورد'], [
        ...d.out_of_stock.map((m) => ['نفد', m.name, m.barcode, '', '', m.stock, m.min_stock, m.sold_30, m.last_supply?.supplier_name || '']),
        ...d.low_stock.map((m) => ['مخزون منخفض', m.name, m.barcode, '', '', m.stock, m.min_stock, m.sold_30, m.last_supply?.supplier_name || '']),
        ...d.expired.map((b) => ['منتهي', b.name, b.barcode, b.batch_no, b.expiry_date, b.quantity, '', b.sold_30, b.supplier?.supplier_name || '']),
        ...d.expiring.map((b) => ['قارب على الانتهاء', b.name, b.barcode, b.batch_no, b.expiry_date, b.quantity, '', b.sold_30, b.supplier?.supplier_name || '']),
      ])
  );
}
