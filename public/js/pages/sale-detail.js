// Single invoice: items, reprint, return, record credit payment.
import { GET, POST, DEL, html, $, num, moneyH, money, isAdmin, dateTime, PAYMENT_LABELS, RECEIPT_LABELS, confirmDialog, modal, busy, toast, formData, soldQtyText } from '../core.js';
import { setHeader, refreshBadges } from '../main.js';
import { printReceipt } from '../receipt.js';
import { icon } from '../icons.js';
import { sendSaleWhatsApp } from '../whatsapp.js';

export default async function saleDetail(root, [id]) {
  async function render() {
    const s = await GET('/api/sales/' + id);
    const due = Math.round((s.total - s.paid) * 100) / 100;
    setHeader(`فاتورة رقم ${s.invoice_no}`, html`
      <button class="btn primary" id="print">${icon('print')} طباعة</button>
      <button class="btn" id="wa">إرسال واتساب</button>
      ${due > 0 && s.status === 'completed' ? html`<button class="btn" id="pay">تسجيل دفعة</button>` : ''}
      ${isAdmin() && s.status === 'completed' ? html`<button class="btn danger-outline" id="return">إرجاع الفاتورة</button>` : ''}
      <a class="btn" href="#/sales">رجوع</a>`);
    root.innerHTML = html`
      ${s.status === 'returned' ? html`<div class="alert-box danger">هذه الفاتورة مرتجعة بتاريخ ${dateTime(s.returned_at)} بواسطة ${s.returned_by_name || ''} — تمت إعادة الكميات للمخزون.</div>` : ''}
      <div class="cards" style="grid-template-columns: 2fr 1fr">
        <div class="card"><div class="table-wrap"><table class="tbl">
          <thead><tr><th>#</th><th>الصنف</th><th class="num">الكمية</th><th class="num">السعر</th><th class="num">المجموع</th>${isAdmin() ? html`<th class="num">التكلفة</th>` : ''}</tr></thead>
          <tbody>${s.items.map((i, n) => html`<tr><td>${n + 1}</td><td><a href="#/medicines/${i.medicine_id}">${i.name}</a></td>
            <td class="num">${soldQtyText(i)}</td><td class="num">${num(i.unit_price)}</td><td class="num"><b>${num(i.line_total)}</b></td>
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
          ${s.cash_out > 0 ? html`<dt>كاش للعميل مقابل بنكك</dt><dd>${moneyH(s.cash_out)} <small class="muted">(إجمالي التحويل ${num(s.total + s.cash_out)})</small>
            ${isAdmin() ? s.cash_exchanges.map((x) => x.shift_closed_at
              ? html`<br><small class="muted">لا يمكن الإلغاء: الوردية مغلقة</small>`
              : html`<button class="icon-btn" data-del-x="${x.id}" title="إلغاء الكاش مقابل بنكك">${icon('trash', 18)}</button>`) : ''}</dd>` : ''}
          ${due > 0 ? html`<dt>المتبقي (دين)</dt><dd class="text-danger">${moneyH(due)}</dd>` : ''}
          ${isAdmin() ? html`<dt>الربح</dt><dd class="text-ok">${moneyH(s.total - s.cost_total)}</dd>` : ''}
          ${s.notes ? html`<dt>ملاحظات</dt><dd>${s.notes}</dd>` : ''}
        </dl></div>
      </div>
      ${s.payments.length ? html`<div class="card" style="margin-top:16px"><header><h3>سجل المبالغ المستلمة</h3></header>
        <div class="table-wrap"><table class="tbl">
          <thead><tr><th>التاريخ</th><th>الطريقة</th><th>رقم عملية بنكك</th><th>استلمها</th><th>البيان</th><th class="num">المبلغ</th></tr></thead>
          <tbody>${s.payments.map((p) => html`<tr><td>${dateTime(p.created_at)}</td><td>${RECEIPT_LABELS[p.method] || p.method}</td><td>${p.bank_ref ? html`<b dir="ltr" style="letter-spacing:.15em">${p.bank_ref}</b>` : ''}</td><td>${p.user_name}</td>
            <td>${p.note || (p.amount < 0 ? 'مرتجع' : 'عند البيع')}</td>
            <td class="num ${p.amount < 0 ? 'text-danger' : ''}"><b>${num(p.amount)}</b></td></tr>`)}</tbody>
        </table></div></div>` : ''}`;

    $('#print').addEventListener('click', () => printReceipt(s));
    $('#wa').addEventListener('click', () => sendSaleWhatsApp(s));
    root.querySelectorAll('[data-del-x]').forEach((b) =>
      b.addEventListener('click', async () => {
        const x = s.cash_exchanges.find((r) => r.id === Number(b.dataset.delX));
        const msg = `إلغاء الكاش ${num(x.amount)} مقابل بنكك (رقم ${x.bank_ref}) من الفاتورة ${s.invoice_no}؟\nاستخدمه فقط إذا لم يخرج الكاش فعلاً من الدرج — الفاتورة نفسها تبقى كما هي.`;
        if (!(await confirmDialog(msg, { danger: true, okText: 'إلغاء الكاش' }))) return;
        await busy(null, async () => {
          await DEL('/api/cash-exchanges/' + x.id);
          toast('تم إلغاء الكاش مقابل بنكك');
          render();
        });
      })
    );
    $('#return')?.addEventListener('click', async () => {
      const reason = await confirmDialog(`إرجاع الفاتورة ${s.invoice_no} بالكامل؟\nسيتم إعادة كل الكميات إلى المخزون واستبعاد الفاتورة من المبيعات.`,
        { danger: true, okText: 'إرجاع', input: 'سبب الإرجاع' });
      if (reason === false) return;
      await busy(null, async () => {
        const r = await POST(`/api/sales/${s.id}/return`, { reason });
        const cashBack = -r.payments.filter((p) => p.amount < 0 && p.method === 'cash').reduce((a, p) => a + p.amount, 0);
        toast(cashBack > 0 ? `تم إرجاع الفاتورة — أعِد للعميل ${money(cashBack)} نقداً من الدرج` : 'تم إرجاع الفاتورة', cashBack > 0 ? 'warn' : undefined);
        refreshBadges();
        render();
      });
    });
    $('#pay')?.addEventListener('click', () =>
      modal({
        title: 'تسجيل دفعة من العميل',
        body: html`<form id="pf"><p>المتبقي: <b>${money(due)}</b></p>
          <label class="field"><span>المبلغ</span><input name="amount" type="text" inputmode="decimal" autocomplete="off" data-money min="1" max="${due}" value="${due}" required></label>
          <label class="field"><span>طريقة الدفع</span><select name="method">
            ${Object.entries(RECEIPT_LABELS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
          <label class="field hidden" id="bank-ref-field"><span>رقم عملية بنكك — أكثر من رقم؟ افصل بفاصلة (اختياري)</span>
            <input name="bank_ref" maxlength="250" autocapitalize="characters" spellcheck="false" title="كل رقم من 4 إلى 20 خانة: أرقام أو حروف إنجليزية" dir="ltr" autocomplete="off" placeholder="مثال: 4821, 7390" style="letter-spacing:.1em"></label>
          <button class="btn primary">حفظ</button></form>`,
        onMount(r, close) {
          const syncRef = () => {
            const off = $('[name=method]', r).value !== 'bank';
            $('#bank-ref-field', r).classList.toggle('hidden', off);
            $('[name=bank_ref]', r).disabled = off; // a hidden box must not block the form
          };
          $('[name=method]', r).addEventListener('change', syncRef);
          syncRef();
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
