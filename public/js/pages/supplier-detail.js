// Supplier account: what we owe him, payments (spread over the oldest unpaid orders), the next payment date,
// and a printable account statement with a running balance.
import {
  GET, POST, PUT, DEL, html, $, num, money, moneyH, modal, busy, toast, formData, empty, dateOnly, dateTime, today,
  confirmDialog, downloadCsv, state, PAYOUT_LABELS,
} from '../core.js';
import { setHeader } from '../main.js';
import { icon } from '../icons.js';
import { statCard } from '../widgets.js';

/** Days from today to an ISO date (negative = past). */
const daysUntil = (d) => Math.round((new Date(d + 'T00:00:00') - new Date(today() + 'T00:00:00')) / 86400000);

/** A saved date to pre-fill a date box with min=today: an overdue date would make the form invalid, so start empty. */
const notPast = (d) => (d && d >= today() ? d : '');

/** The next payment date as a badge: red when due today or overdue, amber within 3 days. */
export function nextPaymentBadge(date) {
  if (!date) return html`<span class="muted">—</span>`;
  const n = daysUntil(date);
  const [tone, text] = n < 0 ? ['danger', `متأخر ${-n} يوم`] : n === 0 ? ['danger', 'اليوم'] : n <= 3 ? ['warn', `بعد ${n} يوم`] : ['', ''];
  return html`<span dir="ltr">${dateOnly(date)}</span>${text ? html` <span class="badge ${tone}">${text}</span>` : ''}`;
}

/** The supplier's Bankak account with a copy button, or nothing when none is saved. */
export const bankAccountText = (s) => (s.bank_account
  ? html`<span>بنكك: <b dir="ltr">${s.bank_account}</b>${s.bank_account_name ? html` — ${s.bank_account_name}` : ''}
      <button type="button" class="icon-btn" data-copy="${s.bank_account}" title="نسخ رقم الحساب" aria-label="نسخ رقم حساب بنكك">${icon('copy', 16)}</button></span>`
  : '');

async function copyText(text) {
  // The clipboard API only works on https or this computer; the old way covers plain http from another device.
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const focused = document.activeElement;
  const box = document.createElement('textarea');
  box.value = text;
  box.style.cssText = 'position:fixed;opacity:0';
  document.body.append(box);
  box.select();
  const ok = document.execCommand('copy');
  box.remove();
  focused?.focus?.();
  if (!ok) throw new Error('copy failed');
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-copy]');
  if (!b) return;
  try {
    await copyText(b.dataset.copy);
    toast(`تم نسخ رقم الحساب ${b.dataset.copy}`);
  } catch {
    toast('تعذر النسخ — انسخ الرقم يدوياً', 'error');
  }
});

/** Record a payment to a supplier. onDone(result) after saving. */
export function supplierPaymentDialog(supplier, onDone) {
  const owed = supplier.balance;
  modal({
    title: `دفعة للمورد: ${supplier.name}`,
    body: html`<form id="spay">
      <p>المستحق له: <b>${money(owed)}</b></p>
      ${supplier.bank_account ? html`<p>${bankAccountText(supplier)}</p>` : ''}
      <label class="field"><span>المبلغ *</span>
        <div class="btn-row"><input name="amount" type="text" inputmode="decimal" autocomplete="off" data-money min="0.01" max="${owed}" required style="flex:1">
        <button type="button" class="btn sm" id="pay-all">المبلغ كاملاً</button></div></label>
      <p id="left" class="muted"></p>
      <label class="field"><span>مصدر الدفع *</span><select name="method">
        ${Object.entries(PAYOUT_LABELS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
      <label class="field" id="next-wrap"><span>موعد الدفعة القادمة (للمبلغ المتبقي)</span>
        <input name="next_payment_date" type="date" min="${today()}" value="${notPast(supplier.next_payment_date)}"></label>
      <label class="field"><span>ملاحظات</span><input name="notes" maxlength="300" placeholder="مثال: رقم إشعار التحويل"></label>
      <p class="muted"><small>تُسدَّد أقدم أوامر الشراء أولاً. الدفع من درج الكاشير يُخصم من الوردية المفتوحة الآن.</small></p>
      <button class="btn primary">حفظ الدفعة</button></form>`,
    onMount(r, close) {
      const form = $('#spay', r);
      const amount = form.elements.amount;
      const update = () => {
        const left = Math.round((owed - (Number(amount.value) || 0)) * 100) / 100;
        $('#left', r).innerHTML = left < 0
          ? html`<span class="text-danger">المبلغ أكبر من المستحق</span>`
          : html`المتبقي بعد الدفعة: <b class="${left > 0 ? 'text-danger' : 'text-ok'}">${money(left)}</b>`;
        const settled = !(left > 0.005);
        $('#next-wrap', r).hidden = settled;
        form.elements.next_payment_date.disabled = settled; // a hidden box must not block the form
      };
      amount.addEventListener('input', update);
      $('#pay-all', r).addEventListener('click', () => {
        amount.value = owed;
        update();
      });
      update();
      amount.focus();
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const body = formData(form);
        if ($('#next-wrap', r).hidden) body.next_payment_date = '';
        busy(e.submitter, async () => {
          const res = await POST(`/api/suppliers/${supplier.id}/payments`, body);
          toast(res.remaining > 0
            ? `تم تسجيل ${money(res.paid)} — المتبقي ${money(res.remaining)}${res.next_payment_date ? ` — الدفعة القادمة ${res.next_payment_date}` : ''}`
            : `تم تسجيل ${money(res.paid)} — تم سداد المورد بالكامل`);
          close();
          onDone(res);
        });
      });
    },
  });
}

/** Set or clear the next payment date. */
function nextDateDialog(supplier, onDone) {
  modal({
    title: 'موعد الدفعة القادمة',
    body: html`<form id="nd"><p>${supplier.name} — المستحق: <b>${money(supplier.balance)}</b></p>
      <label class="field"><span>التاريخ</span><input name="next_payment_date" type="date" min="${today()}" value="${notPast(supplier.next_payment_date)}"></label>
      <div class="btn-row"><button class="btn primary">حفظ</button><button type="button" class="btn" id="nd-clear">بدون موعد</button></div></form>`,
    onMount(r, close) {
      const save = (value, btn) =>
        busy(btn, async () => {
          await PUT(`/api/suppliers/${supplier.id}/next-payment`, { next_payment_date: value });
          toast('تم الحفظ');
          close();
          onDone();
        });
      $('#nd', r).addEventListener('submit', (e) => {
        e.preventDefault();
        save(e.target.elements.next_payment_date.value, e.submitter);
      });
      $('#nd-clear', r).addEventListener('click', (e) => save('', e.currentTarget));
    },
  });
}

export default async function supplierDetail(root, [id]) {
  let data;

  async function load() {
    data = await GET(`/api/suppliers/${id}/statement`);
    render();
  }

  function render() {
    const s = { ...data.supplier, balance: data.balance };
    setHeader(`كشف حساب: ${s.name}`, html`
      ${s.balance > 0.005 ? html`<button class="btn primary" id="pay">تسجيل دفعة</button>` : ''}
      <button class="btn" id="print">${icon('print')} طباعة</button>
      <button class="btn" id="csv">${icon('download')} تصدير</button>
      <a class="btn" href="#/suppliers">رجوع</a>`);
    root.innerHTML = html`
      <div class="print-only"><h2>${state.settings.pharmacy_name} — كشف حساب المورد: ${s.name}</h2><p>بتاريخ ${today()}</p></div>
      <div class="stats">
        ${statCard('المستحق له', moneyH(s.balance), { tone: s.balance > 0.005 ? 'danger' : 'ok' })}
        ${statCard('موعد الدفعة القادمة', s.balance > 0.005 ? nextPaymentBadge(s.next_payment_date) : '—', {
          sub: s.balance > 0.005 ? html`<button class="btn sm no-print" id="next" style="margin-top:6px">تعديل الموعد</button>` : '' })}
        ${statCard('إجمالي المشتريات المستلمة', moneyH(data.totals.received))}
        ${statCard('إجمالي المدفوع', moneyH(data.totals.paid))}
      </div>
      ${s.bank_account ? html`<p class="no-print" style="margin:-6px 0 14px">${bankAccountText(s)}</p>` : ''}
      <div class="card"><div class="table-wrap"><table class="tbl">
        <thead><tr><th>التاريخ</th><th>البيان</th><th class="num">مشتريات (له)</th><th class="num">دفعات (منا)</th><th class="num">الرصيد</th><th class="no-print"></th></tr></thead>
        <tbody>${data.entries.length
          ? data.entries.map((e) => e.kind === 'order'
            ? html`<tr class="clickable" data-po="${e.purchase_order_id}"><td>${dateOnly(e.date)}</td>
                <td>استلام أمر شراء رقم ${e.purchase_order_id}${e.invoice_no ? html` — فاتورة المورد ${e.invoice_no}` : ''}</td>
                <td class="num">${num(e.debit)}</td><td class="num"></td><td class="num"><b>${num(e.balance)}</b></td><td class="no-print"></td></tr>`
            : html`<tr><td>${dateTime(e.date)}</td>
                <td>دفعة — ${PAYOUT_LABELS[e.method] || e.method}${e.notes ? html` — ${e.notes}` : ''}
                  <div class="muted"><small>${e.user_name} · أمر ${e.orders.join('، ')}</small></div></td>
                <td class="num"></td><td class="num">${num(e.credit)}</td><td class="num"><b>${num(e.balance)}</b></td>
                <td class="no-print">${e.locked ? '' : html`<button class="icon-btn" data-del="${e.id}" title="حذف الدفعة">${icon('trash', 18)}</button>`}</td></tr>`)
          : html`<tr><td colspan="6">${empty('لا توجد مشتريات مستلمة أو دفعات بعد')}</td></tr>`}</tbody>
        <tfoot><tr><td colspan="2">الإجمالي</td><td class="num">${num(data.totals.received)}</td><td class="num">${num(data.totals.paid)}</td>
          <td class="num"><b>${num(s.balance)}</b></td><td class="no-print"></td></tr></tfoot>
      </table></div></div>`;

    $('#pay')?.addEventListener('click', () => supplierPaymentDialog(s, load));
    $('#next', root)?.addEventListener('click', () => nextDateDialog(s, load));
    $('#print').addEventListener('click', () => window.print());
    $('#csv').addEventListener('click', () =>
      downloadCsv(`كشف-حساب-${s.name}-${today()}.csv`, ['التاريخ', 'البيان', 'مشتريات (له)', 'دفعات (منا)', 'الرصيد'],
        data.entries.map((e) => [
          e.date,
          e.kind === 'order' ? `استلام أمر شراء رقم ${e.purchase_order_id}${e.invoice_no ? ` — فاتورة ${e.invoice_no}` : ''}`
            : `دفعة — ${PAYOUT_LABELS[e.method] || e.method}${e.notes ? ` — ${e.notes}` : ''}`,
          e.debit || '', e.credit || '', e.balance,
        ])));
    root.onclick = async (e) => {
      const del = e.target.closest('[data-del]');
      if (del) {
        if (!(await confirmDialog('حذف هذه الدفعة؟ يعود المبلغ مستحقاً للمورد.', { danger: true, okText: 'حذف' }))) return;
        return busy(null, async () => {
          await DEL('/api/supplier-payments/' + del.dataset.del);
          toast('تم حذف الدفعة');
          await load();
        });
      }
      const po = e.target.closest('[data-po]');
      if (po) location.hash = '#/purchases/' + po.dataset.po;
    };
  }

  await load();
}
