import {
  GET, POST, DEL, html, $, num, money, moneyH, isAdmin, dateTime, dateOnly, today, empty, modal, formData, PAYMENT_LABELS, RECEIPT_LABELS,
  confirmDialog, busy, toast,
} from '../core.js';
import { setHeader } from '../main.js';
import { customerForm } from './customers.js';
import { prescriptionForm } from './prescriptions.js';
import { sendWhatsApp, debtMessage } from '../whatsapp.js';
import { icon } from '../icons.js';

const DEBT_SOURCE = { none: 'دين سابق (لا يخرج نقد الآن)', drawer: 'نقد من درج الكاشير الآن' };

/** Admin: record what the customer owes without an invoice. */
function debtForm(c, onSaved) {
  modal({
    title: `دين يدوي — ${c.name}`,
    body: html`<form id="df">
      <label class="field"><span>المبلغ *</span><input name="amount" type="text" inputmode="decimal" autocomplete="off" data-money min="1" required style="font-size:1.2rem"></label>
      <label class="field"><span>نوع الدين *</span><select name="method">
        ${Object.entries(DEBT_SOURCE).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
      <label class="field" id="debt-date"><span>تاريخ الدين</span><input type="date" name="entry_date" value="${today()}" max="${today()}"></label>
      <label class="field"><span>ملاحظات</span><input name="note" maxlength="300" placeholder="مثال: رصيد من الدفتر القديم"></label>
      <p class="muted"><small>لا يُحسب من المبيعات ولا يؤثر على المخزون أو الربح. إذا أخذ العميل أدوية فسجّلها بيعاً آجلاً من نقطة البيع.</small></p>
      <button class="btn primary">حفظ</button></form>`,
    onMount(r, close) {
      const method = $('[name=method]', r);
      method.addEventListener('change', () => $('#debt-date', r).classList.toggle('hidden', method.value === 'drawer'));
      $('#df', r).addEventListener('submit', (e) => {
        e.preventDefault();
        busy(e.submitter, async () => {
          await POST(`/api/customers/${c.id}/debts`, formData(e.target));
          toast('تم تسجيل الدين');
          close();
          onSaved();
        });
      });
    },
  });
}

/** Money received for manual debts (an invoice's debt is paid on the invoice). */
function debtPaymentForm(c, onSaved) {
  modal({
    title: `سداد دين يدوي — ${c.name}`,
    body: html`<form id="pf"><p>المتبقي من الدين اليدوي: <b>${money(c.manual_balance)}</b></p>
      <label class="field"><span>المبلغ *</span><input name="amount" type="text" inputmode="decimal" autocomplete="off" data-money min="0" max="${c.manual_balance}" value="${c.manual_balance}" required></label>
      <label class="field"><span>طريقة الدفع</span><select name="method">
        ${Object.entries(RECEIPT_LABELS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
      <label class="field hidden" id="bank-ref-field"><span>رقم عملية بنكك — أكثر من رقم؟ افصل بفاصلة (اختياري)</span>
        <input name="bank_ref" maxlength="250" autocapitalize="characters" spellcheck="false" dir="ltr" autocomplete="off" placeholder="مثال: 4821, 7390" style="letter-spacing:.1em"></label>
      <label class="field"><span>ملاحظات</span><input name="note" maxlength="300"></label>
      <button class="btn primary">حفظ</button></form>`,
    onMount(r, close) {
      const method = $('[name=method]', r);
      method.addEventListener('change', () => $('#bank-ref-field', r).classList.toggle('hidden', method.value !== 'bank'));
      $('#pf', r).addEventListener('submit', (e) => {
        e.preventDefault();
        busy(e.submitter, async () => {
          await POST(`/api/customers/${c.id}/debt-payments`, formData(e.target));
          toast('تم تسجيل السداد');
          close();
          onSaved();
        });
      });
    },
  });
}

const debtSourceText = (d) =>
  d.kind === 'debt' ? { none: 'دين سابق', drawer: 'نقد من الدرج' }[d.method] : `${RECEIPT_LABELS[d.method]}${d.bank_ref ? ` — ${d.bank_ref}` : ''}`;

export default async function customerDetail(root, [id]) {
  async function render() {
    const c = await GET('/api/customers/' + id);
    setHeader(c.name, html`${isAdmin() ? html`<button class="btn primary" id="add-debt">${icon('plus')} دين يدوي</button>` : ''}
      ${c.manual_balance > 0 ? html`<button class="btn" id="pay-debt">سداد دين يدوي</button>` : ''}
      ${c.balance > 0 ? html`<button class="btn" id="remind">تذكير بالدين (واتساب)</button>` : ''}<button class="btn" id="edit">تعديل</button><button class="btn" id="rx">وصفة جديدة</button>
      ${isAdmin() && !c.sales.length && !c.prescriptions.length && !c.debts.length ? html`<button class="btn danger-outline" id="del">حذف</button>` : ''}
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
          ${c.debts.length ? html`<div class="card"><header><h3>الديون اليدوية</h3><b class="${c.manual_balance > 0 ? 'text-danger' : 'text-ok'}">المتبقي: ${moneyH(c.manual_balance)}</b></header>
            <div class="table-wrap"><table class="tbl"><thead><tr><th>التاريخ</th><th>النوع</th><th>المصدر / الطريقة</th><th>ملاحظات</th><th>سجّله</th><th class="num">المبلغ</th><th></th></tr></thead>
            <tbody>${c.debts.map((d) => html`<tr><td style="white-space:nowrap">${d.entry_date}</td>
              <td><span class="badge ${d.kind === 'debt' ? 'danger' : 'ok'}">${d.kind === 'debt' ? 'دين' : 'سداد'}</span></td>
              <td>${debtSourceText(d)}</td><td>${d.note || ''}</td><td>${d.user_name}</td><td class="num"><b>${num(d.amount)}</b></td>
              <td>${isAdmin() && !d.locked ? html`<button class="icon-btn" data-del-debt="${d.id}" title="حذف">${icon('trash', 18)}</button>` : ''}</td></tr>`)}</tbody></table></div></div>` : ''}
          <div class="card"><header><h3>الوصفات (${c.prescriptions.length})</h3></header>
            <div class="table-wrap"><table class="tbl"><thead><tr><th>#</th><th>الطبيب</th><th>التاريخ</th><th>الحالة</th></tr></thead>
            <tbody>${c.prescriptions.length ? c.prescriptions.map((p) => html`<tr><td>${p.id}</td><td>${p.doctor_name || ''}</td><td>${dateOnly(p.rx_date)}</td>
              <td>${{ pending: 'بانتظار الصرف', dispensed: 'تم الصرف', cancelled: 'ملغاة' }[p.status]}</td></tr>`) : html`<tr><td colspan="4">${empty()}</td></tr>`}</tbody></table></div></div>
        </div>
      </div>`;
    $('#add-debt')?.addEventListener('click', () => debtForm(c, render));
    $('#pay-debt')?.addEventListener('click', () => debtPaymentForm(c, render));
    root.querySelectorAll('[data-del-debt]').forEach((b) => b.addEventListener('click', async () => {
      const d = c.debts.find((x) => x.id === Number(b.dataset.delDebt));
      if (!(await confirmDialog(`حذف ${d.kind === 'debt' ? 'دين' : 'سداد'} بمبلغ ${num(d.amount)}؟`, { danger: true, okText: 'حذف' }))) return;
      busy(null, async () => {
        await DEL('/api/customer-debts/' + d.id);
        toast('تم الحذف');
        await render();
      });
    }));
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
