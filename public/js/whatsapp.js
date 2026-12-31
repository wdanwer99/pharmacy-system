// Send an invoice or a debt reminder as a WhatsApp text message (wa.me link). The pharmacist checks the
// number first; numbers written locally (0912 345 678) get Sudan's code 249. Sending needs internet on
// the device that opens the link (the system itself stays offline).
import { html, $, num, state, modal, toast, dateOnly, soldQtyText, splitParts, PAYMENT_LABELS } from './core.js';

const COUNTRY_CODE = '249';

/** Digits for wa.me (country code, no + or leading zeros), or '' when the number cannot be right. */
export function waNumber(phone) {
  let d = String(phone || '').replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = COUNTRY_CODE + d.slice(1);
  else if (d.length === 9) d = COUNTRY_CODE + d; // 912345678
  return d.length >= 10 && d.length <= 15 ? d : '';
}

const cur = () => state.settings.currency || 'ج.س';
const amount = (n) => `${num(n)} ${cur()}`;

/** The invoice as a WhatsApp message. */
export function saleMessage(sale) {
  const s = state.settings;
  const due = Math.max(0, Math.round((sale.total - sale.paid) * 100) / 100);
  const lines = [`*${s.pharmacy_name || 'الصيدلية'}*`, `فاتورة رقم ${sale.invoice_no} — ${dateOnly(sale.created_at)}`];
  if (sale.customer_name) lines.push(`العميل: ${sale.customer_name}`);
  if (sale.status === 'returned') lines.push('*فاتورة مرتجعة*');
  lines.push('');
  const items = sale.items.slice(0, 40);
  for (const i of items) {
    lines.push(`• ${i.name}: ${soldQtyText(i)} × ${num(i.unit_price)} = ${num(i.line_total)}`);
    if (i.returned_quantity > 0) lines.push(`   مرتجع: ${soldQtyText({ ...i, quantity: i.returned_quantity })} = -${num(i.returned_total)}`);
  }
  if (sale.items.length > items.length) lines.push(`… و${sale.items.length - items.length} صنف آخر`);
  lines.push('');
  if (sale.discount > 0) lines.push(`المجموع: ${amount(sale.subtotal)}`, `الخصم: ${amount(sale.discount)}`);
  if (sale.returned_total > 0) {
    lines.push(`الإجمالي قبل الإرجاع: ${amount(sale.total + sale.returned_total)}`, `المرتجع: ${amount(sale.returned_total)}`);
    lines.push(`*الإجمالي بعد الإرجاع: ${amount(sale.total)}*`);
  } else lines.push(`*الإجمالي: ${amount(sale.total)}*`);
  lines.push(`طريقة الدفع: ${PAYMENT_LABELS[sale.payment_method] || sale.payment_method}`);
  if (sale.payment_method === 'split') {
    const p = splitParts(sale);
    lines.push(`ببنكك ${amount(p.bank)} ونقداً ${amount(p.cash)}`);
  }
  if (sale.paid > 0 && due > 0) lines.push(`المدفوع: ${amount(sale.paid)}`);
  if (due > 0) lines.push(`*المتبقي عليكم: ${amount(due)}*`);
  if (s.receipt_footer) lines.push('', s.receipt_footer);
  if (s.pharmacy_phone) lines.push(`هاتف الصيدلية: ${s.pharmacy_phone}`);
  return lines.join('\n');
}

/** A polite reminder of what a customer owes, with the unpaid invoices. */
export function debtMessage(customer) {
  const s = state.settings;
  const unpaid = customer.sales.filter((x) => x.status === 'completed' && x.total - x.paid > 0.005);
  const lines = [
    `السلام عليكم ${customer.name}،`,
    `نود تذكيركم بأن المبلغ المتبقي في حسابكم لدى *${s.pharmacy_name || 'الصيدلية'}* هو *${amount(customer.balance)}*.`,
  ];
  if (unpaid.length) {
    lines.push('', 'الفواتير:');
    for (const x of unpaid.slice(0, 15)) lines.push(`• فاتورة ${x.invoice_no} (${dateOnly(x.created_at)}): ${amount(x.total - x.paid)}`);
    if (unpaid.length > 15) lines.push(`… و${unpaid.length - 15} فاتورة أخرى`);
  }
  if (customer.manual_balance > 0) lines.push('', `${unpaid.length ? 'ديون أخرى' : 'ديون سابقة'}: ${amount(customer.manual_balance)}`);
  lines.push('', 'يمكنكم السداد نقداً في الصيدلية أو بتحويل بنكك. شكراً لكم.');
  if (s.pharmacy_phone) lines.push(`هاتف الصيدلية: ${s.pharmacy_phone}`);
  return lines.join('\n');
}

/** Ask for / confirm the number and the text, then open WhatsApp. */
export function sendWhatsApp({ phone = '', text, title = 'إرسال عبر واتساب' }) {
  modal({
    title,
    body: html`<form id="wa-form">
      <label class="field"><span>رقم واتساب العميل</span>
        <input name="phone" type="tel" dir="ltr" value="${phone || ''}" placeholder="0912345678" autocomplete="off" required>
        <small class="hint">الرقم المحلي يبدأ بـ 0 (يُضاف رمز السودان 249 تلقائياً)، أو الرقم الدولي كاملاً.</small></label>
      <label class="field"><span>الرسالة — يمكنك تعديلها</span>
        <textarea name="text" rows="10" style="width:100%;font:inherit">${text}</textarea></label>
      <p class="muted" style="margin:0"><small>يفتح واتساب على هذا الجهاز أو الهاتف ليتم الإرسال منه — يحتاج إنترنت.</small></p>
    </form>`,
    actions: html`<button class="btn primary" type="submit" form="wa-form">فتح واتساب</button><button class="btn" data-close>إلغاء</button>`,
    onMount(r, close) {
      const input = $('[name=phone]', r);
      if (waNumber(phone)) $('[type=submit]', r)?.focus();
      $('#wa-form', r).addEventListener('submit', (e) => {
        e.preventDefault();
        const to = waNumber(input.value);
        if (!to) {
          toast('رقم الهاتف غير صحيح — اكتبه مثل 0912345678', 'error');
          return input.focus();
        }
        const msg = $('[name=text]', r).value.trim();
        window.open(`https://wa.me/${to}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
        close();
      });
    },
  });
}

export const sendSaleWhatsApp = (sale) =>
  sendWhatsApp({ phone: sale.customer_phone, text: saleMessage(sale), title: `إرسال الفاتورة ${sale.invoice_no} عبر واتساب` });
