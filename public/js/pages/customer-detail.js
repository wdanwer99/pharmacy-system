import { GET, DEL, html, $, moneyH, isAdmin, dateTime, dateOnly, empty, PAYMENT_LABELS, confirmDialog, busy, toast } from '../core.js';
import { setHeader } from '../main.js';
import { customerForm } from './customers.js';
import { prescriptionForm } from './prescriptions.js';
import { sendWhatsApp, debtMessage } from '../whatsapp.js';

export default async function customerDetail(root, [id]) {
  async function render() {
    const c = await GET('/api/customers/' + id);
    setHeader(c.name, html`${c.balance > 0 ? html`<button class="btn" id="remind">تذكير بالدين (واتساب)</button>` : ''}<button class="btn" id="edit">تعديل</button><button class="btn" id="rx">وصفة جديدة</button>
      ${isAdmin() && !c.sales.length && !c.prescriptions.length ? html`<button class="btn danger-outline" id="del">حذف</button>` : ''}
      <a class="btn" href="#/customers">رجوع</a>`);
    root.innerHTML = html`
      <div class="cards" style="grid-template-columns: 1fr 2fr">
        <div class="card card-pad"><dl class="kv">
          <dt>الهاتف</dt><dd dir="ltr" style="text-align:right">${c.phone || '—'}</dd>
          <dt>العنوان</dt><dd>${c.address || '—'}</dd>
          <dt>ملاحظات</dt><dd class="pre">${c.notes || '—'}</dd>
          <dt>الرصيد المستحق</dt><dd class="${c.balance > 0 ? 'text-danger' : ''}">${moneyH(c.balance)}</dd>
          <dt>عميل منذ</dt><dd>${dateOnly(c.created_at)}</dd></dl></div>
        <div class="stack">
          <div class="card"><header><h3>الفواتير (${c.sales.length})</h3></header>
            <div class="table-wrap"><table class="tbl"><thead><tr><th>رقم</th><th>التاريخ</th><th>الدفع</th><th class="num">الإجمالي</th><th class="num">المتبقي</th><th>الحالة</th></tr></thead>
            <tbody>${c.sales.length ? c.sales.map((s) => html`<tr class="clickable" onclick="location.hash='#/sales/${s.id}'"><td>${s.invoice_no}</td><td>${dateTime(s.created_at)}</td>
              <td>${PAYMENT_LABELS[s.payment_method]}</td><td class="num">${moneyH(s.total)}</td>
              <td class="num">${s.status === 'completed' && s.total - s.paid > 0.001 ? html`<span class="text-danger">${moneyH(s.total - s.paid)}</span>` : '—'}</td>
              <td>${s.status === 'returned' ? html`<span class="badge danger">مرتجع</span>` : html`<span class="badge ok">مكتمل</span>`}</td></tr>`) : html`<tr><td colspan="6">${empty()}</td></tr>`}</tbody></table></div></div>
          <div class="card"><header><h3>الوصفات (${c.prescriptions.length})</h3></header>
            <div class="table-wrap"><table class="tbl"><thead><tr><th>#</th><th>الطبيب</th><th>التاريخ</th><th>الحالة</th></tr></thead>
            <tbody>${c.prescriptions.length ? c.prescriptions.map((p) => html`<tr><td>${p.id}</td><td>${p.doctor_name || ''}</td><td>${dateOnly(p.rx_date)}</td>
              <td>${{ pending: 'بانتظار الصرف', dispensed: 'تم الصرف', cancelled: 'ملغاة' }[p.status]}</td></tr>`) : html`<tr><td colspan="4">${empty()}</td></tr>`}</tbody></table></div></div>
        </div>
      </div>`;
    $('#edit').addEventListener('click', () => customerForm(c, render));
    $('#remind')?.addEventListener('click', () =>
      sendWhatsApp({ phone: c.phone, text: debtMessage(c), title: `تذكير ${c.name} بالدين` }));
    $('#rx').addEventListener('click', () => prescriptionForm(null, render, { customer: { id: c.id, name: c.name } }));
    $('#del')?.addEventListener('click', async () => {
      if (!(await confirmDialog(`حذف العميل "${c.name}"؟`, { danger: true, okText: 'حذف' }))) return;
      busy(null, async () => {
        await DEL('/api/customers/' + c.id);
        toast('تم الحذف');
        location.hash = '#/customers';
      });
    });
  }
  await render();
}
