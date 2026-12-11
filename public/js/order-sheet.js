// Order sheet for a supplier: the items picked on the next-order page, as an A4 page to save as PDF and send.
import { GET, html, $, num, state, modal, isAdmin, packOf, BOX, showError } from './core.js';
import { printDocument } from './receipt.js';

const SUPPLIER_KEY = 'pharmacy:order-sheet-supplier';
const unitOf = (r) => (packOf(r) > 1 ? BOX : r.unit || '');
/** Estimated cost per ordered unit (box or piece): cost_price is per strip. */
const unitCost = (r) => (r.cost_price ? r.cost_price * packOf(r) : null);

export function orderSheetHtml(items, { supplier = null, note = '', withCost = false } = {}) {
  const s = state.settings;
  const cur = s.currency || 'ج.س';
  const now = new Date();
  const date = now.toLocaleDateString('en-CA');
  const ref = `${date.replace(/-/g, '')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
  const total = items.reduce((sum, r) => sum + (unitCost(r) || 0) * r.quantity, 0);
  const missingCost = withCost && items.some((r) => !unitCost(r));
  // The PDF's file name comes from the title when saved from the print window.
  const title = ['طلبية', supplier?.name, date].filter(Boolean).join(' - ');
  const contact = [s.pharmacy_address, s.pharmacy_phone && `هاتف: ${s.pharmacy_phone}`, s.tax_number && `الرقم الضريبي: ${s.tax_number}`].filter(Boolean);
  return html`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${title}</title>
<style>
  @page { size: A4 portrait; margin: 14mm 13mm 16mm;
    @bottom-center { content: "صفحة " counter(page) " من " counter(pages); font: 8.5pt Tahoma, sans-serif; color: #555; } }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font-family: "Segoe UI", Tahoma, "Noto Sans Arabic", Arial, sans-serif; font-size: 10.5pt; color: #111; line-height: 1.5; }
  .ltr { direction: ltr; unicode-bidi: isolate; display: inline-block; }
  .n { text-align: left; direction: ltr; font-variant-numeric: tabular-nums; white-space: nowrap; }

  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10mm; padding-bottom: 4mm; border-bottom: 2.5pt solid #0f766e; }
  .head h1 { margin: 0; font-size: 18pt; color: #0f766e; }
  .head .org { margin-top: 1.5mm; font-size: 9pt; color: #333; }
  .head .org div + div { margin-top: .5mm; }
  .doc { text-align: left; min-width: 52mm; }
  .doc h2 { margin: 0 0 2mm; font-size: 15pt; text-align: left; }
  .doc table { border-collapse: collapse; margin-inline-start: auto; font-size: 9pt; }
  .doc th { font-weight: 400; color: #555; padding: .5mm 0 .5mm 3mm; text-align: right; }
  .doc td { font-weight: 700; padding: .5mm 0; text-align: left; }

  .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm; margin: 5mm 0; }
  .box { border: .75pt solid #b9c4c3; border-radius: 1.5mm; padding: 3mm 4mm; background: #f6f9f9; }
  .box > span { display: block; font-size: 8.5pt; color: #555; margin-bottom: 1mm; }
  .box b { font-size: 11.5pt; }
  .box div { font-size: 9pt; color: #333; }
  .box.empty b { color: #888; font-weight: 400; }

  table.items { width: 100%; border-collapse: collapse; border: .75pt solid #9aa5a4; }
  .items thead th { background: #e3efee; border-bottom: 1pt solid #6f7d7c; font-size: 9pt; padding: 2mm 2.5mm; text-align: right; }
  .items td { padding: 2.2mm 2.5mm; border-top: .5pt solid #d5dcdb; vertical-align: top; }
  .items tbody tr:nth-child(even) td { background: #f8fafa; }
  .items td.idx { width: 9mm; color: #555; }
  .items td.qty { font-weight: 700; font-size: 11pt; }
  .items td.note { color: #333; font-size: 9.5pt; }
  .items tfoot td { border-top: 1.2pt solid #333; font-weight: 700; background: #eef3f3; padding: 2.2mm 2.5mm; }
  thead { display: table-header-group; } tfoot { display: table-footer-group; }
  tr { break-inside: avoid; }

  .summary { margin-top: 2mm; font-size: 9pt; color: #444; }
  .note-box { margin-top: 5mm; border-inline-start: 2pt solid #0f766e; padding: 2mm 4mm; background: #f6f9f9; white-space: pre-line; break-inside: avoid; }
  .note-box span { display: block; font-size: 8.5pt; color: #555; }
  .sign { margin-top: 14mm; display: grid; grid-template-columns: 1fr 1fr; gap: 20mm; break-inside: avoid; font-size: 9.5pt; }
  .sign div { border-top: .75pt solid #333; padding-top: 1.5mm; text-align: center; color: #333; }
  .end { margin-top: 6mm; text-align: center; font-size: 8pt; color: #666; }
</style></head><body>
  <header class="head">
    <div>
      <h1>${s.pharmacy_name || 'الصيدلية'}</h1>
      ${contact.length ? html`<div class="org">${contact.map((c) => html`<div>${c}</div>`)}</div>` : ''}
    </div>
    <div class="doc">
      <h2>طلب شراء</h2>
      <table>
        <tr><th>رقم الطلب</th><td class="ltr">${ref}</td></tr>
        <tr><th>التاريخ</th><td class="ltr">${date}</td></tr>
        <tr><th>عدد الأصناف</th><td>${num(items.length)}</td></tr>
      </table>
    </div>
  </header>

  <div class="parties">
    <div class="box ${supplier ? '' : 'empty'}"><span>إلى المورد</span>
      <b>${supplier ? supplier.name : '..............................'}</b>
      ${supplier?.contact_person ? html`<div>عناية: ${supplier.contact_person}</div>` : ''}
      ${supplier?.phone ? html`<div>هاتف: <span class="ltr">${supplier.phone}</span></div>` : ''}
    </div>
    <div class="box"><span>من</span>
      <b>${s.pharmacy_name || 'الصيدلية'}</b>
      <div>مقدم الطلب: ${state.user?.full_name || ''}</div>
      ${s.pharmacy_phone ? html`<div>للتواصل: <span class="ltr">${s.pharmacy_phone}</span></div>` : ''}
    </div>
  </div>

  <table class="items">
    <thead><tr><th>#</th><th>الصنف</th><th class="n">الكمية</th><th>الوحدة</th><th>ملاحظة</th>
      ${withCost ? html`<th class="n">سعر الوحدة التقديري</th><th class="n">التكلفة التقديرية</th>` : ''}</tr></thead>
    <tbody>${items.map((r, i) => html`<tr>
      <td class="idx">${i + 1}</td><td><b>${r.name}</b></td><td class="n qty">${num(r.quantity)}</td><td>${unitOf(r)}</td>
      <td class="note">${r.note || ''}</td>
      ${withCost ? html`<td class="n">${unitCost(r) ? num(unitCost(r)) : '—'}</td><td class="n">${unitCost(r) ? num(unitCost(r) * r.quantity) : '—'}</td>` : ''}
    </tr>`)}</tbody>
    ${withCost ? html`<tfoot><tr><td colspan="6">إجمالي التكلفة التقديرية (${cur})</td><td class="n">${num(total)}</td></tr></tfoot>` : ''}
  </table>
  ${withCost ? html`<div class="summary">التكلفة تقديرية بآخر سعر شراء${missingCost ? '، والأصناف المعلّمة بـ — ليس لها سعر شراء سابق' : ''}.</div>` : ''}
  ${note ? html`<div class="note-box"><span>ملاحظات</span>${note}</div>` : ''}

  <div class="sign"><div>توقيع مقدم الطلب</div><div>ختم الصيدلية</div></div>
  <div class="end">يرجى تأكيد توفر الأصناف والكميات والأسعار قبل التوريد.</div>
</body></html>`.toString();
}

/** Ask for the supplier (optional), cost column (admin) and a note, then open the sheet in the print window. */
export async function orderSheetDialog(items) {
  const admin = isAdmin();
  let suppliers = [];
  try {
    suppliers = await GET('/api/suppliers');
  } catch (err) {
    showError(err);
  }
  let last = '';
  try {
    last = localStorage.getItem(SUPPLIER_KEY) || '';
  } catch {}
  modal({
    title: 'إنشاء طلبية PDF',
    body: html`<form id="sheet-form">
      <p class="muted" style="margin-top:0">${num(items.length)} صنف محدد. سيفتح نموذج الطلبية في نافذة الطباعة:
        اختر <b>"حفظ بتنسيق PDF"</b> (Save as PDF) كطابعة، ثم أرسل الملف للمورد.</p>
      <label class="field"><span>المورد (اختياري)</span>
        <select name="supplier"><option value="">— بدون مورد —</option>
          ${suppliers.map((x) => html`<option value="${x.id}" ${String(x.id) === last ? 'selected' : ''}>${x.name}</option>`)}</select></label>
      ${admin ? html`<label class="check"><input type="checkbox" name="cost" checked> <span>إظهار التكلفة التقديرية (بآخر سعر شراء)</span></label>` : ''}
      <label class="field"><span>ملاحظات للمورد (اختياري)</span>
        <textarea name="note" rows="3" maxlength="500" placeholder="مثال: يرجى التوريد قبل يوم الخميس"></textarea></label>
    </form>`,
    actions: html`<button class="btn primary" type="submit" form="sheet-form">إنشاء PDF</button><button class="btn" type="button" data-close>إلغاء</button>`,
    onMount(root, close) {
      $('#sheet-form', root).addEventListener('submit', (e) => {
        e.preventDefault();
        const f = e.target.elements;
        const supplier = suppliers.find((x) => String(x.id) === f.supplier.value) || null;
        try {
          localStorage.setItem(SUPPLIER_KEY, f.supplier.value);
        } catch {}
        close();
        printDocument(orderSheetHtml(items, { supplier, note: f.note.value.trim(), withCost: admin && f.cost.checked }));
      });
    },
  });
}
