// Formal A4 print of the alerts page: header, counts, one numbered table per section that has rows
// (empty sections are left out), page numbers. Same look as the reports print (report-print.js).
import { html, num, state, stockText, packOf, BOX } from './core.js';
import { printDocument } from './receipt.js';

const unit = (m) => (packOf(m) > 1 ? BOX : m.unit || 'وحدة');
const d8 = (s) => html`<span class="d">${s}</span>`;
const supplier = (s) => (s ? s.supplier_name : '—');
const cover = (m) => (m.days_cover == null ? 'لا مبيعات' : m.days_cover < 1 ? 'أقل من يوم' : `${num(m.days_cover)} يوم`);
const orderState = (m) =>
  m.on_list != null ? `في الطلبية ${num(m.on_list)} ${unit(m)}` : m.on_order != null ? `في أمر شراء ${num(m.on_order)}` : '—';

function table(head, rows) {
  return html`<table class="data"><thead><tr><th class="i">#</th>${head.map((h) => html`<th class="${h.n ? 'n' : ''}">${h.t}</th>`)}</tr></thead>
    <tbody>${rows.map((r, i) => html`<tr><td class="i">${num(i + 1)}</td>${r.map((c, k) => html`<td class="${head[k].n ? 'n' : ''}">${c}</td>`)}</tr>`)}</tbody></table>`;
}

function alertsHtml(d) {
  const s = state.settings;
  const now = new Date();
  const sections = [
    {
      title: 'أصناف نفدت من المخزون', rows: d.out_of_stock,
      body: () => table(
        [{ t: 'الدواء' }, { t: 'الباركود' }, { t: 'الحالة' }, { t: 'مبيعات 30 يوماً', n: true }, { t: 'آخر مورد' }, { t: 'الطلبية' }],
        d.out_of_stock.map((m) => [html`<b>${m.name}</b>`, d8(m.barcode || '—'), m.was_stocked ? 'نفد' : 'لم يُستلم بعد',
          m.sold_30 ? stockText(m.sold_30, m) : '0', supplier(m.last_supply), orderState(m)])
      ),
    },
    {
      title: 'مخزون منخفض', rows: d.low_stock,
      body: () => table(
        [{ t: 'الدواء' }, { t: 'الباركود' }, { t: 'المخزون', n: true }, { t: 'الحد الأدنى', n: true }, { t: 'يكفي لـ', n: true }, { t: 'آخر مورد' }, { t: 'الطلبية' }],
        d.low_stock.map((m) => [html`<b>${m.name}</b>`, d8(m.barcode || '—'), stockText(m.stock, m), m.min_stock > 0 ? stockText(m.min_stock, m) : '—',
          cover(m), supplier(m.last_supply), orderState(m)])
      ),
    },
    {
      title: 'تشغيلات منتهية الصلاحية ما زالت في المخزون', rows: d.expired,
      note: 'تُسحب من الرف وتُسجّل كإتلاف أو تُرجع للمورد.',
      body: () => table(
        [{ t: 'الدواء' }, { t: 'التشغيلة' }, { t: 'تاريخ الانتهاء' }, { t: 'منذ', n: true }, { t: 'الكمية', n: true }, { t: 'المورد' }],
        d.expired.map((b) => [html`<b>${b.name}</b>`, d8(b.batch_no || '—'), d8(b.expiry_date), `${num(b.days_ago)} يوم`, stockText(b.quantity, b), supplier(b.supplier)])
      ),
    },
    {
      title: `تشغيلات تنتهي صلاحيتها خلال ${num(d.days)} يوم`, rows: d.expiring,
      note: '"قد يتبقى": الكمية التي لن تُباع قبل الانتهاء بسرعة البيع في آخر 30 يوماً.',
      body: () => table(
        [{ t: 'الدواء' }, { t: 'التشغيلة' }, { t: 'تاريخ الانتهاء' }, { t: 'المتبقي', n: true }, { t: 'الكمية', n: true }, { t: 'قد يتبقى', n: true }, { t: 'المورد' }],
        d.expiring.map((b) => {
          const left = Math.max(0, b.quantity - (b.sells_before_expiry || 0));
          return [html`<b>${b.name}</b>`, d8(b.batch_no || '—'), d8(b.expiry_date), b.days_left === 0 ? 'اليوم' : `${num(b.days_left)} يوم`,
            stockText(b.quantity, b), left ? stockText(left, b) : '—', supplier(b.supplier)];
        })
      ),
    },
  ];
  const shown = sections.filter((x) => x.rows.length);

  return html`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>تقرير التنبيهات ${now.toLocaleDateString('en-CA')}</title>
<style>
  @page {
    size: A4 portrait; margin: 11mm 11mm 13mm;
    @bottom-center { content: "صفحة " counter(page) " من " counter(pages); font: 8pt Tahoma, sans-serif; color: #555; }
  }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font-family: "Segoe UI", Tahoma, "Noto Sans Arabic", Arial, sans-serif; font-size: 9pt; color: #111; line-height: 1.35; }
  .d { direction: ltr; unicode-bidi: isolate; display: inline-block; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .n { text-align: left; font-variant-numeric: tabular-nums; white-space: nowrap; }

  .head { display: flex; justify-content: space-between; align-items: flex-end; gap: 8mm; padding-bottom: 2.5mm; border-bottom: 2pt solid #0f766e; }
  .head h1 { margin: 0; font-size: 15pt; color: #0f766e; }
  .head .org { font-size: 8.5pt; color: #444; margin-top: .5mm; }
  .head .doc { text-align: left; }
  .head .doc h2 { margin: 0; font-size: 12pt; }
  .head .doc div { font-size: 8.5pt; color: #444; }

  .counts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2mm; margin: 3mm 0 0; }
  .counts div { border: .75pt solid #9aa5a4; border-top: 2pt solid #0f766e; border-radius: 1mm; padding: 1.5mm 2.5mm; }
  .counts div.bad { border-top-color: #b42318; } .counts div.warn { border-top-color: #b45309; }
  .counts span { display: block; font-size: 8pt; color: #444; }
  .counts b { font-size: 12pt; font-variant-numeric: tabular-nums; }

  section { margin-top: 4mm; }
  section h3 { display: flex; align-items: center; gap: 2mm; margin: 0 0 1.5mm; font-size: 10.5pt; break-after: avoid; }
  section h3 i { font-style: normal; display: inline-grid; place-items: center; width: 5mm; height: 5mm; border-radius: 50%; background: #0f766e; color: #fff; font-size: 8pt; }
  section h3 small { font-weight: 400; color: #555; font-size: 8.5pt; }
  .note { margin: 1mm 0 0; font-size: 8pt; color: #444; }

  table { width: 100%; border-collapse: collapse; }
  table.data { border: .75pt solid #9aa5a4; }
  th, td { padding: 1mm 1.8mm; text-align: right; vertical-align: top; }
  table.data thead th { background: #e3efee; border-bottom: 1pt solid #6f7d7c; font-size: 8.5pt; font-weight: 700; }
  table.data tbody td { border-top: .5pt solid #d5dcdb; }
  table.data tbody tr:nth-child(even) td { background: #f8fafa; }
  th.i, td.i { width: 7mm; text-align: center; color: #555; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }

  .none { margin-top: 6mm; padding: 4mm; border: .75pt solid #9aa5a4; border-radius: 1mm; text-align: center; }
  .sign { margin-top: 9mm; display: grid; grid-template-columns: repeat(2, 1fr); gap: 20mm; break-inside: avoid; font-size: 9pt; }
  .sign div { border-top: .75pt solid #333; padding-top: 1mm; text-align: center; color: #333; }
</style></head><body>
  <header class="head">
    <div>
      <h1>${s.pharmacy_name || 'الصيدلية'}</h1>
      <div class="org">${[s.pharmacy_address, s.pharmacy_phone && `هاتف: ${s.pharmacy_phone}`].filter(Boolean).join(' · ')}</div>
    </div>
    <div class="doc">
      <h2>تقرير التنبيهات — المخزون والصلاحية</h2>
      <div>${d8(now.toLocaleDateString('en-CA'))} ${d8(now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }))} · طبع بواسطة: ${state.user?.full_name || ''}</div>
    </div>
  </header>
  <div class="counts">
    <div class="${d.out_of_stock.length ? 'bad' : ''}"><span>نفد من المخزون</span><b>${num(d.out_of_stock.length)}</b></div>
    <div class="${d.low_stock.length ? 'warn' : ''}"><span>مخزون منخفض</span><b>${num(d.low_stock.length)}</b></div>
    <div class="${d.expired.length ? 'bad' : ''}"><span>منتهية الصلاحية</span><b>${num(d.expired.length)}</b></div>
    <div class="${d.expiring.length ? 'warn' : ''}"><span>تنتهي خلال ${num(d.days)} يوم</span><b>${num(d.expiring.length)}</b></div>
  </div>
  ${shown.length
    ? shown.map((x, i) => html`<section><h3><i>${num(i + 1)}</i>${x.title} <small>(${num(x.rows.length)})</small></h3>${x.body()}
        ${x.note ? html`<p class="note">${x.note}</p>` : ''}</section>`)
    : html`<div class="none">لا توجد تنبيهات — المخزون والصلاحيات سليمة.</div>`}
  <div class="sign"><div>أعدّه</div><div>راجعه واعتمده</div></div>
</body></html>`.toString();
}

export function printAlerts(d) {
  printDocument(alertsHtml(d));
}
