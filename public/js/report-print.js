// Formal A4 print of the reports page: header, numbered sections, bordered tables, page numbers, signatures.
import { html, num, state, modal, $, PAYMENT_LABELS, RECEIPT_LABELS, PAYOUT_LABELS } from './core.js';
import { printDocument } from './receipt.js';

/** Sections the admin can pick before printing, in print order. `has` hides a section with nothing in it. */
export const PRINT_SECTIONS = [
  { id: 'summary', label: 'ملخص الفترة' },
  { id: 'profit', label: 'صافي الربح' },
  { id: 'cash', label: 'حركة النقد' },
  { id: 'balances', label: 'الديون والصندوق' },
  { id: 'owners', label: 'مديونية الملاك والمديرين', has: (d) => d.fin.owner_debts.by_owner.length },
  { id: 'expenses', label: 'المصروفات حسب البند', has: (d) => d.fin.expenses_by_category.length },
  { id: 'daily', label: 'المبيعات اليومية' },
  { id: 'channels', label: 'المبيعات حسب طريقة الدفع والمستخدم' },
  { id: 'top', label: 'الأصناف الأكثر مبيعاً' },
  { id: 'inventory', label: 'قيمة المخزون والتصنيفات' },
];
const STORE_KEY = 'pharmacy:report-print';

function loadChoice() {
  try {
    const c = JSON.parse(localStorage.getItem(STORE_KEY));
    if (c && Array.isArray(c.sections)) return c;
  } catch {}
  return { sections: PRINT_SECTIONS.map((s) => s.id), top: 20 };
}

/** Negative amounts in parentheses, as accountants print them. */
const amt = (n) => (Number(n) < 0 ? `(${num(-n)})` : num(n));
const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : '—');

function row(label, value, { strong = false, sub = false } = {}) {
  return html`<tr class="${strong ? 'strong' : ''}${sub ? ' sub' : ''}"><th scope="row">${label}</th><td class="n">${value}</td></tr>`;
}

function sectionHtml(id, { r, inv, fin }, top) {
  const t = r.totals;
  const pf = fin.profit;
  const cf = fin.cash_flow;
  switch (id) {
    case 'summary':
      return html`<div class="kpis">
          <div class="kpi"><span>صافي المبيعات</span><b>${amt(t.revenue)}</b><small>${num(t.count)} فاتورة</small></div>
          <div class="kpi"><span>إجمالي الربح</span><b>${amt(t.profit)}</b><small>هامش ${pct(t.profit, t.revenue)}</small></div>
          <div class="kpi"><span>صافي الربح</span><b>${amt(pf.net_profit)}</b><small>بعد المصروفات والتالف</small></div>
          <div class="kpi"><span>صافي حركة النقد</span><b>${amt(cf.net)}</b><small>الداخل − الخارج</small></div>
        </div>
        <table class="grid"><tbody>
          <tr><th scope="row">تكلفة البضاعة المباعة</th><td class="n">${amt(t.cost)}</td><th scope="row">الخصومات</th><td class="n">${amt(t.discount)}</td></tr>
          <tr><th scope="row">ديون غير محصلة (من مبيعات الفترة)</th><td class="n">${amt(t.unpaid)}</td><th scope="row">المرتجعات (${num(r.returned.count)} عملية)</th><td class="n">${amt(r.returned.total)}</td></tr>
          <tr><th scope="row">المشتريات المستلمة (${num(r.purchases.count)} أمر)</th><td class="n">${amt(r.purchases.total)}</td><th scope="row">التالف والمُتلف (${num(r.losses.quantity)} وحدة)</th><td class="n">${amt(r.losses.value)}</td></tr>
        </tbody></table>`;
    case 'profit':
      return html`<table class="stmt"><tbody>
          ${row('إجمالي الربح من المبيعات', amt(pf.gross_profit))}
          ${row('يُخصم: المصروفات', amt(-pf.expenses))}
          ${row('يُخصم: التالف والمُتلف', amt(-pf.stock_losses))}
          ${row('صافي الربح', amt(pf.net_profit), { strong: true })}
        </tbody></table>
        <p class="note">الربح يُحسب عند البيع حتى لو لم يُحصَّل المبلغ بعد (البيع الآجل).</p>`;
    case 'cash':
      return html`<table class="stmt"><tbody>
          ${cf.receipts.map((x) => row(`مستلم — ${RECEIPT_LABELS[x.method] || x.method}`, amt(x.net), { sub: true }))}
          ${row('إجمالي المستلم من العملاء', amt(cf.money_in))}
          ${row('يُخصم: مدفوع للموردين', amt(-cf.supplier_paid))}
          ${row('يُخصم: المصروفات', amt(-cf.expenses))}
          ${cf.customer_loans ? row('يُخصم: نقد أُعطي لعملاء (دين)', amt(-cf.customer_loans)) : ''}
          ${row('صافي حركة النقد', amt(cf.net), { strong: true })}
          ${cf.owner_withdrawn || cf.owner_repaid ? html`
            ${row('يُخصم: سحب الملاك (مديونية)', amt(-cf.owner_withdrawn))}
            ${row('يُضاف: سداد الملاك', amt(cf.owner_repaid))}
            ${row('الصافي بعد المديونية', amt(cf.net_after_owners), { strong: true })}` : ''}
        </tbody></table>
        ${cf.cash_exchanged ? html`<p class="note">يشمل كاش مقابل بنكك ${num(cf.cash_exchanged)}: خرج من النقدي ودخل في بنكك.</p>` : ''}
        ${cf.supplier_by_method.length ? html`<p class="note">مدفوعات الموردين: ${cf.supplier_by_method.map((x) => `${PAYOUT_LABELS[x.method] || x.method} ${num(x.total)}`).join(' · ')}</p>` : ''}`;
    case 'balances':
      return html`<table class="grid"><tbody>
          <tr><th scope="row">ديون على العملاء (الآن)</th><td class="n">${amt(fin.receivables)}</td><th scope="row">مستحق للموردين (الآن)</th><td class="n">${amt(fin.payables)}</td></tr>
          <tr><th scope="row">النقد في الدرج (الآن)</th><td class="n">${fin.shifts.drawer_now == null ? '—' : amt(fin.shifts.drawer_now)}</td><th scope="row">أُخذ من الدرج في الفترة</th><td class="n">${amt(fin.shifts.taken_out)}</td></tr>
          <tr><th scope="row">ورديات مغلقة في الفترة</th><td class="n">${num(fin.shifts.count)}</td><th scope="row">عجز / زيادة الصندوق</th><td class="n">${amt(fin.shifts.shortage)} / ${amt(fin.shifts.surplus)}</td></tr>
        </tbody></table>`;
    case 'owners':
      return html`<table class="data">
          <thead><tr><th>الشخص</th><th class="n">سحب في الفترة</th><th class="n">سداد في الفترة</th><th class="n">المتبقي عليه الآن</th></tr></thead>
          <tbody>${fin.owner_debts.by_owner.map((o) => html`<tr><td>${o.full_name}</td><td class="n">${amt(o.withdrawn)}</td><td class="n">${amt(o.repaid)}</td><td class="n">${amt(o.balance)}</td></tr>`)}</tbody>
          <tfoot><tr><td>المجموع</td><td class="n">${amt(fin.owner_debts.withdrawn)}</td><td class="n">${amt(fin.owner_debts.repaid)}</td><td class="n">${amt(fin.owner_debts.balance)}</td></tr></tfoot>
        </table>
        <p class="note">المديونية ليست من المصروفات ولا تُخصم من الربح.</p>`;
    case 'expenses':
      return html`<table class="data">
          <thead><tr><th>البند</th><th class="n">عدد المرات</th><th class="n">المبلغ</th><th class="n">النسبة</th></tr></thead>
          <tbody>${fin.expenses_by_category.map((c) => html`<tr><td>${c.category}</td><td class="n">${num(c.count)}</td><td class="n">${amt(c.total)}</td><td class="n">${pct(c.total, pf.expenses)}</td></tr>`)}</tbody>
          <tfoot><tr><td>المجموع</td><td class="n"></td><td class="n">${amt(pf.expenses)}</td><td class="n">100%</td></tr></tfoot>
        </table>`;
    case 'daily':
      return r.by_day.length
        ? html`<table class="data">
            <thead><tr><th>اليوم</th><th class="n">الفواتير</th><th class="n">المبيعات</th><th class="n">التكلفة</th><th class="n">الربح</th><th class="n">الهامش</th></tr></thead>
            <tbody>${r.by_day.map((d) => html`<tr><td><span class="d">${d.day}</span></td><td class="n">${num(d.count)}</td><td class="n">${amt(d.revenue)}</td><td class="n">${amt(d.cost)}</td><td class="n">${amt(d.profit)}</td><td class="n">${pct(d.profit, d.revenue)}</td></tr>`)}</tbody>
            <tfoot><tr><td>المجموع</td><td class="n">${num(t.count)}</td><td class="n">${amt(t.revenue)}</td><td class="n">${amt(t.cost)}</td><td class="n">${amt(t.profit)}</td><td class="n">${pct(t.profit, t.revenue)}</td></tr></tfoot>
          </table>`
        : html`<p class="note">لا توجد مبيعات في هذه الفترة.</p>`;
    case 'channels': {
      const payRevenue = r.by_payment.reduce((s, p) => s + p.revenue, 0);
      const userRevenue = r.by_user.reduce((s, u) => s + u.revenue, 0);
      return html`<div class="two">
          <table class="data">
            <thead><tr><th>طريقة الدفع</th><th class="n">الفواتير</th><th class="n">المبيعات</th><th class="n">النسبة</th></tr></thead>
            <tbody>${r.by_payment.map((p) => html`<tr><td>${PAYMENT_LABELS[p.payment_method] || p.payment_method}</td><td class="n">${num(p.count)}</td><td class="n">${amt(p.revenue)}</td><td class="n">${pct(p.revenue, payRevenue)}</td></tr>`)}</tbody>
          </table>
          <table class="data">
            <thead><tr><th>المستخدم</th><th class="n">الفواتير</th><th class="n">المبيعات</th><th class="n">النسبة</th></tr></thead>
            <tbody>${r.by_user.map((u) => html`<tr><td>${u.user_name}</td><td class="n">${num(u.count)}</td><td class="n">${amt(u.revenue)}</td><td class="n">${pct(u.revenue, userRevenue)}</td></tr>`)}</tbody>
          </table>
        </div>`;
    }
    case 'top': {
      const list = r.top_medicines.slice(0, top);
      return list.length
        ? html`<table class="data">
            <thead><tr><th class="n">#</th><th>الصنف</th><th class="n">الكمية</th><th class="n">المبيعات</th><th class="n">الربح</th></tr></thead>
            <tbody>${list.map((m, i) => html`<tr><td class="n">${i + 1}</td><td>${m.name}</td><td class="n">${num(m.quantity)}</td><td class="n">${amt(m.revenue)}</td><td class="n">${amt(m.profit)}</td></tr>`)}</tbody>
          </table>`
        : html`<p class="note">لا توجد مبيعات في هذه الفترة.</p>`;
    }
    case 'inventory':
      return html`<table class="grid"><tbody>
          <tr><th scope="row">عدد الوحدات</th><td class="n">${num(inv.units)}</td><th scope="row">القيمة بسعر الشراء</th><td class="n">${amt(inv.cost_value)}</td></tr>
          <tr><th scope="row">القيمة بسعر البيع</th><td class="n">${amt(inv.sell_value)}</td><th scope="row">الربح المتوقع</th><td class="n">${amt(inv.sell_value - inv.cost_value)}</td></tr>
          <tr><th scope="row">قيمة منتهي الصلاحية</th><td class="n">${amt(inv.expired_value)}</td><th scope="row"></th><td class="n"></td></tr>
        </tbody></table>
        ${inv.by_category.length ? html`<table class="data">
          <thead><tr><th>التصنيف</th><th class="n">الأصناف</th><th class="n">الوحدات</th><th class="n">القيمة بسعر الشراء</th><th class="n">النسبة</th></tr></thead>
          <tbody>${inv.by_category.map((c) => html`<tr><td>${c.category}</td><td class="n">${num(c.items)}</td><td class="n">${num(c.units)}</td><td class="n">${amt(c.cost_value)}</td><td class="n">${pct(c.cost_value, inv.cost_value)}</td></tr>`)}</tbody>
        </table>` : ''}`;
    default:
      return '';
  }
}

export function reportHtml(data, { sections, top }) {
  const s = state.settings;
  const cur = s.currency || 'ج.س';
  const now = new Date();
  const printedAt = now.toLocaleDateString('en-CA') + ' ' + now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const chosen = PRINT_SECTIONS.filter((x) => sections.includes(x.id) && (!x.has || x.has(data)));
  const title = 'التقرير المالي والمبيعات';
  const org = [s.pharmacy_address, s.pharmacy_phone && `هاتف: ${s.pharmacy_phone}`, s.tax_number && `الرقم الضريبي: ${s.tax_number}`]
    .filter(Boolean).join(' · ');
  return html`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${title} ${data.r.from} — ${data.r.to}</title>
<style>
  @page {
    size: A4 portrait; margin: 14mm 13mm 16mm;
    @bottom-center { content: "صفحة " counter(page) " من " counter(pages); font: 8.5pt Tahoma, sans-serif; color: #555; }
  }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font-family: "Segoe UI", Tahoma, "Noto Sans Arabic", Arial, sans-serif; font-size: 10pt; color: #111; line-height: 1.45; }
  .n { text-align: left; direction: ltr; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .d, .ltr { direction: ltr; unicode-bidi: isolate; display: inline-block; font-variant-numeric: tabular-nums; white-space: nowrap; }

  .head { display: flex; justify-content: space-between; align-items: flex-end; gap: 12mm; padding-bottom: 4mm; border-bottom: 2.5pt solid #0f766e; }
  .head h1 { margin: 0; font-size: 17pt; color: #0f766e; }
  .head .org { font-size: 9pt; color: #444; margin-top: 1mm; }
  .head .doc { text-align: left; }
  .head .doc h2 { margin: 0; font-size: 13pt; }
  .meta { display: grid; grid-template-columns: repeat(4, auto); justify-content: space-between; gap: 2mm 6mm; margin: 4mm 0 2mm;
          padding: 2.5mm 4mm; background: #f2f6f6; border: 0.75pt solid #cfdcdb; border-radius: 1.5mm; font-size: 9pt; }
  .meta span { color: #555; } .meta b { margin-inline-start: 1.5mm; }

  section { margin-top: 6mm; }
  section h3 { display: flex; align-items: center; gap: 2.5mm; margin: 0 0 2.5mm; font-size: 11.5pt; break-after: avoid; }
  section h3 i { font-style: normal; display: inline-grid; place-items: center; width: 6mm; height: 6mm; border-radius: 50%;
                 background: #0f766e; color: #fff; font-size: 9pt; }
  section.keep { break-inside: avoid; }

  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 1.6mm 2.4mm; text-align: right; vertical-align: top; }
  table.data { border: 0.75pt solid #9aa5a4; }
  table.data thead th { background: #e3efee; border-bottom: 1pt solid #6f7d7c; font-size: 9pt; font-weight: 700; }
  table.data tbody td { border-top: 0.5pt solid #d5dcdb; }
  table.data tbody tr:nth-child(even) td { background: #f8fafa; }
  table.data tfoot td { border-top: 1.2pt solid #333; font-weight: 700; background: #eef3f3; }
  thead { display: table-header-group; } tfoot { display: table-footer-group; }
  tr { break-inside: avoid; }

  table.stmt { max-width: 125mm; border-top: 0.75pt solid #9aa5a4; border-bottom: 0.75pt solid #9aa5a4; }
  table.stmt th { font-weight: 400; } table.stmt tr + tr th, table.stmt tr + tr td { border-top: 0.5pt solid #e1e6e6; }
  table.stmt tr.sub th { padding-inline-start: 7mm; color: #444; }
  table.stmt tr.strong th, table.stmt tr.strong td { font-weight: 700; border-top: 1.2pt solid #333; background: #eef3f3; }

  table.grid { border: 0.75pt solid #9aa5a4; }
  table.grid th { font-weight: 400; color: #333; width: 32%; background: #f8fafa; border: 0.5pt solid #d5dcdb; }
  table.grid td { width: 18%; font-weight: 700; border: 0.5pt solid #d5dcdb; }

  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 3mm; margin-bottom: 3mm; }
  .kpi { border: 0.75pt solid #9aa5a4; border-top: 2pt solid #0f766e; border-radius: 1.5mm; padding: 2.5mm 3mm; break-inside: avoid; }
  .kpi span { display: block; font-size: 8.5pt; color: #444; }
  .kpi b { display: block; font-size: 14pt; direction: ltr; text-align: right; font-variant-numeric: tabular-nums; margin: 0.5mm 0; }
  .kpi small { font-size: 8pt; color: #555; }

  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; align-items: start; }
  .note { margin: 1.5mm 0 0; font-size: 8.5pt; color: #444; }

  .sign { margin-top: 12mm; display: grid; grid-template-columns: repeat(3, 1fr); gap: 10mm; break-inside: avoid; font-size: 9.5pt; }
  .sign div { border-top: 0.75pt solid #333; padding-top: 1.5mm; text-align: center; color: #333; }
  .end { margin-top: 5mm; text-align: center; font-size: 8pt; color: #666; }
</style></head><body>
  <header class="head">
    <div>
      <h1>${s.pharmacy_name || 'الصيدلية'}</h1>
      ${org ? html`<div class="org">${org}</div>` : ''}
    </div>
    <div class="doc"><h2>${title}</h2></div>
  </header>
  <div class="meta">
    <div><span>الفترة:</span> من <b class="ltr">${data.r.from}</b> إلى <b class="ltr">${data.r.to}</b></div>
    <div><span>العملة:</span> <b>${cur}</b></div>
    <div><span>تاريخ الطباعة:</span> <b class="ltr">${printedAt}</b></div>
    <div><span>بواسطة:</span> <b>${state.user?.full_name || ''}</b></div>
  </div>
  ${chosen.map((x, i) => html`<section class="${['summary', 'profit', 'cash', 'balances'].includes(x.id) ? 'keep' : ''}">
    <h3><i>${i + 1}</i>${x.label}${x.id === 'top' ? ` (أعلى ${Math.min(top, data.r.top_medicines.length)})` : ''}</h3>
    ${sectionHtml(x.id, data, top)}
  </section>`)}
  <div class="sign"><div>أعدّه</div><div>راجعه</div><div>اعتماد المدير / الختم</div></div>
  <div class="end">جميع المبالغ بـ${cur} · المبالغ بين قوسين ( ) سالبة · تقرير صادر من نظام إدارة الصيدلية</div>
</body></html>`.toString();
}

/** Ask which sections to print (remembered for next time), then print. */
export function printReportDialog(data) {
  const choice = loadChoice();
  const available = PRINT_SECTIONS.filter((x) => !x.has || x.has(data));
  modal({
    title: 'طباعة التقرير',
    body: html`<form id="print-form" class="print-pick">
      <p class="muted" style="margin-top:0">الفترة من <b class="ltr">${data.r.from}</b> إلى <b class="ltr">${data.r.to}</b> · ورق A4 عمودي</p>
      <div class="print-pick-head">
        <b>الأقسام المطلوبة</b>
        <span><button type="button" class="btn sm" data-all="1">تحديد الكل</button> <button type="button" class="btn sm" data-all="0">إلغاء الكل</button></span>
      </div>
      <div class="print-pick-list">
        ${available.map((x) => html`<label class="check"><input type="checkbox" name="s" value="${x.id}" ${choice.sections.includes(x.id) ? 'checked' : ''}> <span>${x.label}</span></label>`)}
      </div>
      <label class="field" style="margin-top:12px"><span>عدد الأصناف الأكثر مبيعاً</span>
        <select name="top">${[10, 20, 50].map((n) => html`<option value="${n}" ${choice.top === n ? 'selected' : ''}>${n}</option>`)}</select></label>
      <p class="text-danger" data-err hidden style="margin-bottom:0">اختر قسماً واحداً على الأقل.</p>
    </form>`,
    actions: html`<button class="btn primary" type="submit" form="print-form">طباعة</button><button class="btn" type="button" data-close>إلغاء</button>`,
    onMount(root, close) {
      const form = $('#print-form', root);
      root.addEventListener('click', (e) => {
        const b = e.target.closest('[data-all]');
        if (b) form.querySelectorAll('[name=s]').forEach((c) => (c.checked = b.dataset.all === '1'));
      });
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const sections = [...form.querySelectorAll('[name=s]:checked')].map((c) => c.value);
        if (!sections.length) return void ($('[data-err]', root).hidden = false);
        // Keep the choice of sections that are hidden today (nothing to show) for next time.
        const kept = choice.sections.filter((id) => !available.some((x) => x.id === id));
        const next = { sections: [...kept, ...sections], top: Number(form.elements.top.value) || 20 };
        try {
          localStorage.setItem(STORE_KEY, JSON.stringify(next));
        } catch {}
        close();
        printDocument(reportHtml(data, next));
      });
    },
  });
}
