// Single invoice: items, reprint, return, record credit payment.
import { GET, POST, html, $, num, moneyH, money, isAdmin, dateTime, PAYMENT_LABELS, confirmDialog, modal, busy, toast, formData } from '../core.js';
import { setHeader, refreshBadges } from '../main.js';
import { printReceipt } from '../receipt.js';
import { icon } from '../icons.js';

export default async function saleDetail(root, [id]) {
  async function render() {
    const s = await GET('/api/sales/' + id);
    const due = Math.round((s.total - s.paid) * 100) / 100;
    setHeader(`فاتورة رقم ${s.invoice_no}`, html`
      <button class="btn primary" id="print">${icon('print')} طباعة</button>
      ${due > 0 && s.status === 'completed' ? html`<button class="btn" id="pay">تسجيل دفعة</button>` : ''}
      ${isAdmin() && s.status === 'completed' ? html`<button class="btn danger-outline" id="return">إرجاع الفاتورة</button>` : ''}
      <a class="btn" href="#/sales">رجوع</a>`);
    root.innerHTML = html`
      ${s.status === 'returned' ? html`<div class="alert-box danger">هذه الفاتورة مرتجعة بتاريخ ${dateTime(s.returned_at)} بواسطة ${s.returned_by_name || ''} — تمت إعادة الكميات للمخزون.</div>` : ''}
      <div class="cards" style="grid-template-columns: 2fr 1fr">
        <div class="card"><div class="table-wrap"><table class="tbl">
          <thead><tr><th>#</th><th>الصنف</th><th class="num">الكمية</th><th class="num">السعر</th><th class="num">المجموع</th>${isAdmin() ? html`<th class="num">التكلفة</th>` : ''}</tr></thead>
          <tbody>${s.items.map((i, n) => html`<tr><td>${n + 1}</td><td><a href="#/medicines/${i.medicine_id}">${i.name}</a></td>
            <td class="num">${num(i.quantity)}</td><td class="num">${num(i.unit_price)}</td><td class="num"><b>${num(i.line_total)}</b></td>
            ${isAdmin() ? html`<td class="num muted">${num(i.cost_total)}</td>` : ''}</tr>`)}</tbody>
        </table></div></div>
        <div class="card card-pad"><dl class="kv">
          <dt>التاريخ</dt><dd>${dateTime(s.created_at)}</dd>
          <dt>الصيدلي</dt><dd>${s.user_name}</dd>
          <dt>العميل</dt><dd>${s.customer_id ? html`<a href="#/customers/${s.customer_id}">${s.customer_name}</a>` : '—'}</dd>
          ${s.prescription_id ? html`<dt>الوصفة</dt><dd>رقم ${s.prescription_id}</dd>` : ''}
          <dt>المجموع</dt><dd>${moneyH(s.subtotal)}</dd>
          <dt>الخصم</dt><dd>${moneyH(s.discount)}</dd>
          <dt>الإجمالي</dt><dd style="font-size:1.2rem">${moneyH(s.total)}</dd>
          <dt>طريقة الدفع</dt><dd>${PAYMENT_LABELS[s.payment_method]}</dd>
          <dt>المدفوع</dt><dd>${moneyH(s.paid + (s.change_due || 0))}</dd>
          ${s.change_due > 0 ? html`<dt>الباقي</dt><dd>${moneyH(s.change_due)}</dd>` : ''}
          ${due > 0 ? html`<dt>المتبقي (دين)</dt><dd class="text-danger">${moneyH(due)}</dd>` : ''}
          ${isAdmin() ? html`<dt>الربح</dt><dd class="text-ok">${moneyH(s.total - s.cost_total)}</dd>` : ''}
          ${s.notes ? html`<dt>ملاحظات</dt><dd>${s.notes}</dd>` : ''}
        </dl></div>
      </div>`;

    $('#print').addEventListener('click', () => printReceipt(s));
    $('#return')?.addEventListener('click', async () => {
      const reason = await confirmDialog(`إرجاع الفاتورة ${s.invoice_no} بالكامل؟\nسيتم إعادة كل الكميات إلى المخزون واستبعاد الفاتورة من المبيعات.`,
        { danger: true, okText: 'إرجاع', input: 'سبب الإرجاع' });
      if (reason === false) return;
      await busy(null, async () => {
        await POST(`/api/sales/${s.id}/return`, { reason });
        toast('تم إرجاع الفاتورة');
        refreshBadges();
        render();
      });
    });
    $('#pay')?.addEventListener('click', () =>
      modal({
        title: 'تسجيل دفعة من العميل',
        body: html`<form id="pf"><p>المتبقي: <b>${money(due)}</b></p>
          <label class="field"><span>المبلغ</span><input name="amount" type="number" min="1" max="${due}" step="any" value="${due}" required></label>
          <button class="btn primary">حفظ</button></form>`,
        onMount(r, close) {
          $('#pf', r).addEventListener('submit', (e) => {
            e.preventDefault();
            busy(e.submitter, async () => {
              await POST(`/api/sales/${s.id}/pay`, formData(e.target));
              toast('تم تسجيل الدفعة');
              close();
              render();
            });
          });
        },
      })
    );
  }
  await render();
}
