// Invoices list.
import { GET, html, $, num, moneyH, qs, today, dateTime, empty, PAYMENT_LABELS, downloadCsv, debounce, showError, isAdmin } from '../core.js';
import { setHeader } from '../main.js';
import { icon } from '../icons.js';

export default async function sales(root) {
  setHeader('الفواتير', html`<button class="btn" id="csv">${icon('download')} تصدير</button>`);
  let data = { rows: [] };
  // Admins can narrow the list to one pharmacist (pharmacists only ever see their own invoices).
  let users = [];
  if (isAdmin()) {
    try {
      users = await GET('/api/users');
    } catch {}
  }
  root.innerHTML = html`
    <div class="toolbar">
      <label>من <input type="date" id="from" value="${today()}"></label>
      <label>إلى <input type="date" id="to" value="${today()}"></label>
      ${isAdmin() ? html`<label>الصيدلي <select id="user"><option value="">الكل</option>
        ${users.map((u) => html`<option value="${u.id}">${u.full_name}${u.active ? '' : ' (موقوف)'}</option>`)}</select></label>` : ''}
      <input type="search" id="q" class="search" placeholder="رقم الفاتورة أو اسم/هاتف العميل">
      <span class="spacer"></span><span id="sum" class="muted"></span>
    </div>
    <div class="card"><div class="table-wrap"><table class="tbl">
      <thead><tr><th>رقم الفاتورة</th><th>التاريخ</th><th>العميل</th><th>الصيدلي</th><th>الدفع</th><th class="num">الأصناف</th><th class="num">الإجمالي</th><th>الحالة</th></tr></thead>
      <tbody id="rows"></tbody></table></div></div>`;

  async function load() {
    try {
      data = await GET('/api/sales' + qs({ from: $('#from').value, to: $('#to').value, q: $('#q').value.trim(), user_id: $('#user')?.value || '' }));
    } catch (err) {
      return showError(err);
    }
    const completed = data.rows.filter((s) => s.status === 'completed');
    $('#sum').innerHTML = html`${completed.length} فاتورة — الإجمالي: <b>${moneyH(completed.reduce((a, s) => a + s.total, 0))}</b>`;
    $('#rows').innerHTML = data.rows.length
      ? data.rows.map((s) => html`<tr class="clickable" data-id="${s.id}">
          <td><b>${s.invoice_no}</b></td><td>${dateTime(s.created_at)}</td><td>${s.customer_name || html`<span class="muted">—</span>`}</td>
          <td>${s.user_name}</td><td>${PAYMENT_LABELS[s.payment_method]}${s.cash_out > 0 ? html`<br><small class="muted">+ كاش ${num(s.cash_out)}</small>` : ''}</td><td class="num">${s.item_count}</td>
          <td class="num">${moneyH(s.total)}</td>
          <td>${s.status === 'returned' ? html`<span class="badge danger">مرتجع</span>` : s.returned_total > 0 ? html`<span class="badge warn">مرتجع جزئي</span>${s.total - s.paid > 0.001 ? html` <span class="badge warn">عليه ${num(s.total - s.paid)}</span>` : ''}` : s.total - s.paid > 0.001 ? html`<span class="badge warn">عليه ${num(s.total - s.paid)}</span>` : html`<span class="badge ok">مكتمل</span>`}</td></tr>`).join('')
      : html`<tr><td colspan="8">${empty('لا توجد فواتير في هذه الفترة')}</td></tr>`;
  }

  root.addEventListener('change', (e) => ['from', 'to', 'user'].includes(e.target.id) && load());
  $('#q').addEventListener('input', debounce(load));
  $('#rows').addEventListener('click', (e) => {
    const tr = e.target.closest('[data-id]');
    if (tr) location.hash = '#/sales/' + tr.dataset.id;
  });
  $('#csv').addEventListener('click', () =>
    downloadCsv(`الفواتير-${data.from}-${data.to}.csv`, ['رقم الفاتورة', 'التاريخ', 'العميل', 'الصيدلي', 'طريقة الدفع', 'المجموع', 'الخصم', 'الإجمالي', 'المدفوع', 'كاش مقابل بنكك', 'الحالة'],
      data.rows.map((s) => [s.invoice_no, s.created_at, s.customer_name, s.user_name, PAYMENT_LABELS[s.payment_method], s.subtotal, s.discount, s.total, s.paid, s.cash_out, s.status === 'returned' ? 'مرتجع' : 'مكتمل']))
  );
  await load();
}
