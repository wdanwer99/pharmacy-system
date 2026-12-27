// Thermal receipt printing (58mm / 80mm roll printers) from the browser.
import { html, num, state, PAYMENT_LABELS, dateTime, soldQtyText, splitParts } from './core.js';

function receiptHtml(sale) {
  const s = state.settings;
  const width = s.receipt_width_mm === '58' ? 58 : 80;
  const cur = s.currency || 'ج.س';
  const due = Math.max(0, Math.round((sale.total - sale.paid) * 100) / 100);
  return html`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>فاتورة ${sale.invoice_no}</title>
<style>
  @page { size: ${width}mm auto; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 3mm 3mm 6mm; width: ${width}mm; font-family: Tahoma, "Segoe UI", Arial, sans-serif;
         font-size: ${width === 58 ? 10 : 12}px; color: #000; line-height: 1.35; }
  h1 { font-size: 1.4em; margin: 0 0 2px; text-align: center; }
  .c { text-align: center; } .muted { font-size: .9em; }
  hr { border: 0; border-top: 1px dashed #000; margin: 5px 0; }
  table { width: 100%; border-collapse: collapse; }
  td, th { padding: 2px 0; vertical-align: top; }
  th { text-align: right; border-bottom: 1px solid #000; font-size: .9em; }
  .n { text-align: left; white-space: nowrap; direction: ltr; }
  .item-name { font-weight: bold; }
  .tot td { padding: 1px 0; }
  .grand td { font-size: 1.3em; font-weight: bold; border-top: 1px solid #000; padding-top: 3px; }
  .returned { border: 2px solid #000; text-align: center; font-weight: bold; padding: 3px; margin: 4px 0; }
</style></head><body>
  <h1>${s.pharmacy_name || 'الصيدلية'}</h1>
  ${s.pharmacy_address ? html`<div class="c muted">${s.pharmacy_address}</div>` : ''}
  ${s.pharmacy_phone ? html`<div class="c muted">هاتف: <span dir="ltr">${s.pharmacy_phone}</span></div>` : ''}
  ${s.tax_number ? html`<div class="c muted">الرقم الضريبي: ${s.tax_number}</div>` : ''}
  <hr>
  <table class="tot">
    <tr><td>رقم الفاتورة:</td><td class="n">${sale.invoice_no}</td></tr>
    <tr><td>التاريخ:</td><td class="n">${dateTime(sale.created_at)}</td></tr>
    <tr><td>الصيدلي:</td><td style="text-align:left">${sale.user_name || ''}</td></tr>
    ${sale.customer_name ? html`<tr><td>العميل:</td><td style="text-align:left">${sale.customer_name}</td></tr>` : ''}
  </table>
  ${sale.status === 'returned' ? html`<div class="returned">فاتورة مرتجعة</div>` : sale.returned_total > 0 ? html`<div class="returned">أُرجعت أصناف من هذه الفاتورة</div>` : ''}
  <hr>
  <table>
    <tr><th>الصنف</th><th class="n">الكمية × السعر</th><th class="n">المجموع</th></tr>
    ${sale.items.map(
      (i) => html`<tr><td colspan="3" class="item-name">${i.name}</td></tr>
        <tr><td></td><td class="n">${soldQtyText(i)} × ${num(i.unit_price)}</td><td class="n">${num(i.line_total)}</td></tr>
        ${i.returned_quantity > 0 ? html`<tr><td>مرتجع</td><td class="n">${soldQtyText({ ...i, quantity: i.returned_quantity })}</td><td class="n">- ${num(i.returned_total)}</td></tr>` : ''}`
    )}
  </table>
  <hr>
  <table class="tot">
    <tr><td>المجموع</td><td class="n">${num(sale.subtotal)} ${cur}</td></tr>
    ${sale.discount > 0 ? html`<tr><td>الخصم</td><td class="n">- ${num(sale.discount)} ${cur}</td></tr>` : ''}
    ${sale.returned_total > 0 ? html`<tr><td>الإجمالي قبل الإرجاع</td><td class="n">${num(sale.total + sale.returned_total)} ${cur}</td></tr>
      <tr><td>المرتجع</td><td class="n">- ${num(sale.returned_total)} ${cur}</td></tr>` : ''}
    <tr class="grand"><td>${sale.returned_total > 0 ? 'الإجمالي بعد الإرجاع' : 'الإجمالي'}</td><td class="n">${num(sale.total)} ${cur}</td></tr>
    <tr><td>طريقة الدفع</td><td style="text-align:left">${PAYMENT_LABELS[sale.payment_method] || sale.payment_method}</td></tr>
    ${sale.payment_method === 'split' ? html`<tr><td>منها ببنكك</td><td class="n">${num(splitParts(sale).bank)} ${cur}</td></tr>
      <tr><td>ونقداً</td><td class="n">${num(splitParts(sale).cash)} ${cur}</td></tr>` : ''}
    <tr><td>المدفوع</td><td class="n">${num(sale.paid + (sale.change_due || 0))} ${cur}</td></tr>
    ${sale.change_due > 0 ? html`<tr><td>الباقي للعميل</td><td class="n">${num(sale.change_due)} ${cur}</td></tr>` : ''}
    ${sale.cash_out > 0 ? html`<tr><td>كاش للعميل مقابل بنكك</td><td class="n">${num(sale.cash_out)} ${cur}</td></tr>
      <tr><td>إجمالي التحويل ببنكك</td><td class="n">${num(sale.total + (sale.returned_total || 0) + sale.cash_out)} ${cur}</td></tr>` : ''}
    ${due > 0 ? html`<tr><td><b>المتبقي (دين)</b></td><td class="n"><b>${num(due)} ${cur}</b></td></tr>` : ''}
  </table>
  <hr>
  ${s.receipt_footer ? html`<div class="c">${s.receipt_footer}</div>` : ''}
  <div class="c muted" style="margin-top:4px">عدد الأصناف: ${sale.items.length}</div>
</body></html>`.toString();
}

/** Print a whole HTML document through a hidden iframe so the app page stays put. */
export function printDocument(documentHtml) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;left:-9999px';
  document.body.append(frame);
  const doc = frame.contentDocument;
  doc.open();
  doc.write(documentHtml);
  doc.close();
  const go = () => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 2000);
  };
  if (doc.readyState === 'complete') setTimeout(go, 50);
  else frame.onload = go;
}

export function printReceipt(sale) {
  printDocument(receiptHtml(sale));
}

export { receiptHtml };
