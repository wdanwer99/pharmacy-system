// Expiry and low-stock alerts.
import { GET, html, $, num, expiryBadge, empty, downloadCsv, today, isAdmin, stockText, packOf } from '../core.js';
import { setHeader } from '../main.js';
import { icon } from '../icons.js';

export default async function alerts(root) {
  const d = await GET('/api/alerts');
  setHeader('التنبيهات', html`<button class="btn" id="print">${icon('print')} طباعة</button>
    <button class="btn" id="csv">${icon('download')} تصدير</button>`);

  const batchTable = (rows, showDays) => html`<div class="table-wrap"><table class="tbl">
    <thead><tr><th>الدواء</th><th>الباركود</th><th>رقم التشغيلة</th><th>تاريخ الانتهاء</th>${showDays ? html`<th class="num">الأيام المتبقية</th>` : ''}<th class="num">الكمية</th></tr></thead>
    <tbody>${rows.length
      ? rows.map((b) => html`<tr class="clickable" onclick="location.hash='#/medicines/${b.medicine_id}'">
          <td><b>${b.name}</b></td><td dir="ltr" style="text-align:right">${b.barcode || ''}</td>
          <td dir="ltr" style="text-align:right">${b.batch_no || '—'}</td><td>${expiryBadge(b.expiry_date)}</td>
          ${showDays ? html`<td class="num">${b.days_left}</td>` : ''}<td class="num"><b>${stockText(b.quantity, b)}</b> ${packOf(b) > 1 ? '' : b.unit || ''}</td></tr>`)
      : html`<tr><td colspan="6">${empty('لا يوجد')}</td></tr>`}</tbody></table></div>`;

  root.innerHTML = html`
    <div class="stack">
      <div class="card">
        <header><h3 class="text-danger">منتهية الصلاحية (${d.expired.length})</h3>
          <small class="muted">${isAdmin() ? 'يجب سحبها من الرفوف — افتح الدواء واختر "تعديل الكمية" ← إتلاف' : 'يجب سحبها من الرفوف وإبلاغ المدير لتسجيل الإتلاف'}</small></header>
        ${batchTable(d.expired, false)}
      </div>
      <div class="card">
        <header><h3 class="text-warn">تنتهي خلال ${d.days} يوم (${d.expiring.length})</h3>
          <small class="muted">يمكن تغيير المدة من الإعدادات</small></header>
        ${batchTable(d.expiring, true)}
      </div>
      <div class="card">
        <header><h3>مخزون منخفض أو نافد (${d.low_stock.length})</h3>${isAdmin() ? html`<a href="#/purchases/new">إنشاء أمر شراء</a>` : ''}</header>
        <div class="table-wrap"><table class="tbl">
          <thead><tr><th>الدواء</th><th>الباركود</th><th class="num">المخزون</th><th class="num">الحد الأدنى</th></tr></thead>
          <tbody>${d.low_stock.length
            ? d.low_stock.map((m) => html`<tr class="clickable" onclick="location.hash='#/medicines/${m.id}'">
                <td><b>${m.name}</b></td><td dir="ltr" style="text-align:right">${m.barcode || ''}</td>
                <td class="num"><span class="badge ${m.stock <= 0 ? 'danger' : 'warn'}">${stockText(m.stock, m)}</span></td><td class="num">${stockText(m.min_stock, m)}</td></tr>`)
            : html`<tr><td colspan="4">${empty('لا يوجد')}</td></tr>`}</tbody></table></div>
      </div>
    </div>`;

  $('#print').addEventListener('click', () => window.print());
  $('#csv').addEventListener('click', () =>
    downloadCsv(`تنبيهات-${today()}.csv`, ['النوع', 'الدواء', 'الباركود', 'التشغيلة', 'الانتهاء', 'الكمية', 'الحد الأدنى'], [
      ...d.expired.map((b) => ['منتهي', b.name, b.barcode, b.batch_no, b.expiry_date, b.quantity, '']),
      ...d.expiring.map((b) => ['قارب على الانتهاء', b.name, b.barcode, b.batch_no, b.expiry_date, b.quantity, '']),
      ...d.low_stock.map((m) => ['مخزون منخفض', m.name, m.barcode, '', '', m.stock, m.min_stock]),
    ])
  );
}
