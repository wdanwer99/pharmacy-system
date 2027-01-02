import { GET, POST, PUT, html, $, num, moneyH, modal, busy, toast, formData, empty, showError, dateOnly, isAdmin } from '../core.js';
import { setHeader } from '../main.js';
import { icon } from '../icons.js';
import { supplierPaymentDialog, nextPaymentBadge, bankAccountText } from './supplier-detail.js';

function supplierForm(s, onSaved) {
  modal({
    title: s ? 'تعديل المورد' : 'مورد جديد',
    body: html`<form id="sf"><div class="grid c2">
      <label class="field span-2"><span>اسم المورد / الشركة *</span><input name="name" required value="${s?.name || ''}"></label>
      <label class="field"><span>الشخص المسؤول</span><input name="contact_person" value="${s?.contact_person || ''}"></label>
      <label class="field"><span>الهاتف</span><input name="phone" dir="ltr" value="${s?.phone || ''}"></label>
      <label class="field"><span>البريد الإلكتروني</span><input name="email" dir="ltr" type="email" value="${s?.email || ''}"></label>
      <label class="field"><span>العنوان</span><input name="address" value="${s?.address || ''}"></label>
      <label class="field"><span>رقم حساب بنكك</span><input name="bank_account" dir="ltr" inputmode="numeric" autocomplete="off" maxlength="40" value="${s?.bank_account || ''}"></label>
      <label class="field"><span>اسم صاحب الحساب</span><input name="bank_account_name" autocomplete="off" maxlength="150" value="${s?.bank_account_name || ''}"></label>
      <label class="field span-2"><span>ملاحظات</span><textarea name="notes">${s?.notes || ''}</textarea></label>
      ${s ? html`<label class="check"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> مورد فعال</label>` : ''}
      </div><button class="btn primary">حفظ</button></form>`,
    onMount(r, close) {
      $('#sf', r).addEventListener('submit', (e) => {
        e.preventDefault();
        busy(e.submitter, async () => {
          s ? await PUT('/api/suppliers/' + s.id, formData(e.target)) : await POST('/api/suppliers', formData(e.target));
          toast('تم الحفظ');
          close();
          onSaved();
        });
      });
    },
  });
}

export default async function suppliers(root) {
  const admin = isAdmin(); // only an admin edits suppliers, creates orders and sees purchase totals
  setHeader('الموردون', admin ? html`<button class="btn primary" id="add">${icon('plus')} مورد جديد</button>` : '');
  root.innerHTML = html`<div class="toolbar"><label class="check" style="margin:0"><input type="checkbox" id="all"> إظهار غير الفعالين</label></div>
    <div class="card"><div class="table-wrap"><table class="tbl">
    <thead><tr><th>المورد</th><th>المسؤول</th><th>الهاتف</th><th class="num">أوامر الشراء</th>${admin ? html`<th class="num">إجمالي المستلم</th><th class="num">المستحق له</th><th>الدفعة القادمة</th>` : ''}<th></th></tr></thead>
    <tbody id="rows"></tbody></table></div></div>`;
  let rows = [];
  async function load() {
    rows = await GET('/api/suppliers' + ($('#all').checked ? '?all=1' : '')).catch((e) => (showError(e), []));
    $('#rows').innerHTML = rows.length
      ? rows.map((s) => html`<tr class="${s.active ? '' : 'muted-row'}"><td><b>${s.name}</b>${s.address ? html`<div class="muted"><small>${s.address}</small></div>` : ''}
            ${s.bank_account ? html`<div class="muted"><small>${bankAccountText(s)}</small></div>` : ''}</td>
          <td>${s.contact_person || ''}</td><td dir="ltr" style="text-align:right">${s.phone || ''}</td>
          <td class="num">${num(s.orders_count)}</td>${admin ? html`<td class="num">${moneyH(s.received_total)}</td>
            <td class="num">${s.balance > 0.005 ? html`<b class="text-danger">${moneyH(s.balance)}</b>` : '—'}</td>
            <td>${s.balance > 0.005 ? nextPaymentBadge(s.next_payment_date) : html`<span class="muted">—</span>`}</td>` : ''}
          <td class="btn-row">${admin ? html`${s.balance > 0.005 ? html`<button class="btn sm primary" data-pay="${s.id}">دفعة</button>` : ''}
              <a class="btn sm" href="#/suppliers/${s.id}">كشف حساب</a><button class="btn sm" data-edit="${s.id}">تعديل</button>`
            : html`<button class="btn sm" data-orders="${s.id}">السجل</button>`}
            ${admin ? html`<a class="btn sm" href="#/purchases/new?supplier=${s.id}">أمر شراء</a>` : ''}</td></tr>`).join('')
      : html`<tr><td colspan="8">${empty('لا يوجد موردون بعد')}</td></tr>`;
  }
  $('#all').addEventListener('change', load);
  $('#add')?.addEventListener('click', () => supplierForm(null, load));
  $('#rows').addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-edit]');
    if (ed) supplierForm(rows.find((s) => s.id === Number(ed.dataset.edit)), load);
    const pay = e.target.closest('[data-pay]');
    if (pay) supplierPaymentDialog(rows.find((s) => s.id === Number(pay.dataset.pay)), load);
    const or = e.target.closest('[data-orders]');
    if (or) {
      const s = await GET('/api/suppliers/' + or.dataset.orders);
      const ST = { draft: 'مسودة', ordered: 'تم الطلب', received: 'مستلم', cancelled: 'ملغي' };
      modal({
        title: `سجل المورد: ${s.name}`,
        wide: true,
        body: s.orders.length
          ? html`<table class="tbl"><thead><tr><th>#</th><th>تاريخ الطلب</th><th>الاستلام</th><th>الحالة</th>${admin ? html`<th class="num">الإجمالي</th><th class="num">المتبقي</th>` : ''}</tr></thead><tbody>
            ${s.orders.map((o) => html`<tr class="clickable" onclick="location.hash='#/purchases/${o.id}'"><td>${o.id}</td><td>${dateOnly(o.order_date)}</td><td>${dateOnly(o.received_date) || '—'}</td><td>${ST[o.status]}</td>${admin ? html`<td class="num">${moneyH(o.total)}</td><td class="num">${o.status === 'received' && o.total - o.paid > 0.005 ? html`<b class="text-danger">${num(o.total - o.paid)}</b>` : '—'}</td>` : ''}</tr>`)}</tbody></table>`
          : empty('لا توجد أوامر شراء'),
      });
    }
  });
  await load();
}
