import { GET, POST, PUT, html, $, num, moneyH, qs, modal, busy, toast, formData, empty, debounce, showError } from '../core.js';
import { setHeader } from '../main.js';
import { icon } from '../icons.js';

export function customerForm(c, onSaved) {
  modal({
    title: c ? 'تعديل بيانات العميل' : 'عميل جديد',
    body: html`<form id="cf">
      <label class="field"><span>الاسم *</span><input name="name" required value="${c?.name || ''}"></label>
      <label class="field"><span>الهاتف</span><input name="phone" dir="ltr" value="${c?.phone || ''}"></label>
      <label class="field"><span>العنوان</span><input name="address" value="${c?.address || ''}"></label>
      <label class="field"><span>ملاحظات (حساسية، أمراض مزمنة…)</span><textarea name="notes">${c?.notes || ''}</textarea></label>
      <button class="btn primary">حفظ</button></form>`,
    onMount(r, close) {
      $('#cf', r).addEventListener('submit', (e) => {
        e.preventDefault();
        busy(e.submitter, async () => {
          const saved = c ? await PUT('/api/customers/' + c.id, formData(e.target)) : await POST('/api/customers', formData(e.target));
          toast('تم الحفظ');
          close();
          onSaved?.(saved);
        });
      });
    },
  });
}

export default async function customers(root) {
  setHeader('العملاء', html`<button class="btn primary" id="add">${icon('plus')} عميل جديد</button>`);
  root.innerHTML = html`
    <div class="toolbar"><input type="search" id="q" class="search" placeholder="بحث بالاسم أو الهاتف"><span class="spacer"></span><span id="count" class="muted"></span></div>
    <div class="card"><div class="table-wrap"><table class="tbl">
      <thead><tr><th>الاسم</th><th>الهاتف</th><th class="num">عدد الفواتير</th><th class="num">إجمالي المشتريات</th><th class="num">الرصيد المستحق</th></tr></thead>
      <tbody id="rows"></tbody></table></div></div>`;
  async function load() {
    const rows = await GET('/api/customers' + qs({ q: $('#q').value.trim() })).catch((e) => (showError(e), []));
    $('#count').textContent = `${rows.length} عميل`;
    $('#rows').innerHTML = rows.length
      ? rows.map((c) => html`<tr class="clickable" data-id="${c.id}"><td><b>${c.name}</b></td><td dir="ltr" style="text-align:right">${c.phone || ''}</td>
          <td class="num">${num(c.sales_count)}</td><td class="num">${moneyH(c.sales_total)}</td>
          <td class="num">${c.balance > 0.001 ? html`<span class="text-danger">${moneyH(c.balance)}</span>` : '—'}</td></tr>`).join('')
      : html`<tr><td colspan="5">${empty()}</td></tr>`;
  }
  $('#q').addEventListener('input', debounce(load));
  $('#rows').addEventListener('click', (e) => {
    const tr = e.target.closest('[data-id]');
    if (tr) location.hash = '#/customers/' + tr.dataset.id;
  });
  $('#add').addEventListener('click', () => customerForm(null, (c) => (location.hash = '#/customers/' + c.id)));
  await load();
}
