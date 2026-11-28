// Cash drawer shift: open with a counted float, close with a blind count, review history (admin).
import {
  GET, POST, html, $, num, money, modal, busy, toast, formData, isAdmin, dateTime, today, empty, qs,
  showError, confirmDialog, RECEIPT_LABELS,
} from '../core.js';
import { setHeader } from '../main.js';

/** How the expected drawer amount is built up. */
function breakdown(s) {
  const line = (label, value, sign = '') => html`<dt>${label}</dt><dd class="num">${sign}${num(value)}</dd>`;
  return html`<dl class="kv">
    ${line('رصيد بداية الوردية', s.opening_cash)}
    ${line('نقد مستلم (مبيعات وسداد ديون)', s.cash_received, '+ ')}
    ${line('مرتجعات نقدية', s.cash_refunded, '− ')}
    ${line('مصروفات من الدرج', s.drawer_expenses, '− ')}
    ${line('مدفوعات موردين من الدرج', s.drawer_supplier_payments, '− ')}
    <dt><b>المتوقع في الدرج</b></dt><dd class="num" style="font-size:1.15rem">${money(s.expected_cash)}</dd>
  </dl>
  <hr style="border:0;border-top:1px solid var(--border);margin:12px 0">
  <dl class="kv">
    <dt>عدد الفواتير</dt><dd class="num">${num(s.sales_count)} — ${money(s.sales_total)}</dd>
    <dt>تحويلات بنكية مستلمة</dt><dd class="num">${num(s.bank_received)}</dd>
    <dt>مدفوعات بالبطاقة</dt><dd class="num">${num(s.card_received)}</dd>
    <dt>مبيعات آجلة لم تُحصّل</dt><dd class="num">${num(s.unpaid_credit)}</dd>
  </dl>`;
}

function differenceBadge(d) {
  if (d == null) return html`<span class="badge info">مفتوحة</span>`;
  if (Math.abs(d) < 0.005) return html`<span class="badge ok">مطابق</span>`;
  return d < 0 ? html`<span class="badge danger">عجز ${num(-d)}</span>` : html`<span class="badge warn">زيادة ${num(d)}</span>`;
}

function closedResult(shift) {
  const d = shift.difference;
  const tone = Math.abs(d) < 0.005 ? '' : d < 0 ? 'danger' : 'warn';
  const text = Math.abs(d) < 0.005 ? 'الدرج مطابق تماماً' : d < 0 ? `يوجد عجز في الدرج: ${money(-d)}` : `توجد زيادة في الدرج: ${money(d)}`;
  modal({
    title: `تم إغلاق الوردية رقم ${shift.id}`,
    body: html`<div class="alert-box ${tone}"><b>${text}</b></div>
      <dl class="kv">
        <dt>المتوقع في الدرج</dt><dd>${money(shift.expected_cash)}</dd>
        <dt>المعدود فعلياً</dt><dd>${money(shift.counted_cash)}</dd>
        <dt>الفرق</dt><dd>${differenceBadge(d)}</dd>
        ${shift.notes ? html`<dt>ملاحظات</dt><dd>${shift.notes}</dd>` : ''}
      </dl>`,
    actions: html`<button class="btn primary" data-close>تم</button>`,
  });
}

async function showShift(id) {
  let d;
  try {
    d = await GET('/api/shifts/' + id);
  } catch (err) {
    return showError(err);
  }
  const { shift: s } = d;
  modal({
    title: `الوردية رقم ${s.id} — ${s.user_name}`,
    wide: true,
    body: html`
      <p class="muted" style="margin-top:0">من ${dateTime(s.opened_at)} ${s.closed_at ? html`إلى ${dateTime(s.closed_at)} (أغلقها ${s.closed_by_name || ''})` : '— ما زالت مفتوحة'}</p>
      <div class="cards c2">
        <div>${breakdown(d.summary)}</div>
        <div>
          ${s.closed_at ? html`<dl class="kv">
            <dt>المتوقع عند الإغلاق</dt><dd>${money(s.expected_cash)}</dd>
            <dt>المعدود فعلياً</dt><dd>${money(s.counted_cash)}</dd>
            <dt>الفرق</dt><dd>${differenceBadge(s.difference)}</dd>
            <dt>ملاحظات</dt><dd>${s.notes || '—'}</dd></dl>` : ''}
          ${d.expenses.length ? html`<h4 style="margin:14px 0 6px">مصروفات من الدرج</h4>
            <table class="tbl"><tbody>${d.expenses.map((e) => html`<tr><td>${e.category}</td><td>${e.description || ''}</td><td class="num">${num(e.amount)}</td></tr>`)}</tbody></table>` : ''}
          ${d.supplier_payments.length ? html`<h4 style="margin:14px 0 6px">مدفوعات موردين من الدرج</h4>
            <table class="tbl"><tbody>${d.supplier_payments.map((p) => html`<tr><td>${p.supplier_name}</td><td>أمر شراء ${p.purchase_order_id}</td><td class="num">${num(p.amount)}</td></tr>`)}</tbody></table>` : ''}
        </div>
      </div>
      <h4 style="margin:14px 0 6px">حركة المبالغ المستلمة (${d.payments.length})</h4>
      <div class="table-wrap" style="max-height:260px;overflow:auto"><table class="tbl">
        <thead><tr><th>الوقت</th><th>الفاتورة</th><th>الطريقة</th><th>المستخدم</th><th>البيان</th><th class="num">المبلغ</th></tr></thead>
        <tbody>${d.payments.length
          ? d.payments.map((p) => html`<tr><td>${dateTime(p.created_at).slice(11)}</td><td><a href="#/sales/${p.sale_id}" data-close>${p.invoice_no}</a></td>
              <td>${RECEIPT_LABELS[p.method] || p.method}</td><td>${p.user_name}</td><td>${p.note || ''}</td>
              <td class="num ${p.amount < 0 ? 'text-danger' : ''}">${num(p.amount)}</td></tr>`)
          : html`<tr><td colspan="6">${empty('لا توجد حركة')}</td></tr>`}</tbody></table></div>`,
  });
}

export default async function shiftPage(root) {
  setHeader('الوردية والصندوق');
  const admin = isAdmin();

  async function render() {
    const { shift, summary } = await GET('/api/shifts/current');
    root.innerHTML = html`
      <div class="cards c2">
        ${shift
          ? html`<div class="card">
              <header><h3>الوردية الحالية (رقم ${shift.id})</h3><span class="badge ok">مفتوحة</span></header>
              <div class="card-pad">
                <dl class="kv" style="margin-bottom:12px">
                  <dt>فُتحت</dt><dd>${dateTime(shift.opened_at)} — ${shift.user_name}</dd>
                  ${admin ? '' : html`<dt>رصيد البداية</dt><dd>${money(summary.opening_cash)}</dd><dt>عدد الفواتير</dt><dd>${num(summary.sales_count)}</dd>`}
                </dl>
                ${admin ? breakdown(summary) : ''}
              </div>
            </div>
            <form class="card" id="close-form">
              <header><h3>إغلاق الوردية</h3></header>
              <div class="card-pad">
                <div class="alert-box">عدّ النقد الموجود في الدرج فعلياً وأدخل المبلغ. ${admin ? '' : 'سيظهر لك الفرق بعد الإغلاق.'}</div>
                <label class="field"><span>النقد المعدود في الدرج *</span><input name="counted_cash" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required style="font-size:1.2rem"></label>
                <label class="field"><span>ملاحظات (سبب الفرق إن وُجد)</span><input name="notes" maxlength="500"></label>
                <button class="btn primary">إغلاق الوردية</button>
              </div>
            </form>`
          : html`<form class="card" id="open-form">
              <header><h3>فتح وردية جديدة</h3><span class="badge">لا توجد وردية مفتوحة</span></header>
              <div class="card-pad">
                <div class="alert-box">لا يمكن البيع أو استلام نقد قبل فتح الوردية. عدّ النقد الموجود في الدرج الآن (الفكّة) وأدخله.</div>
                <label class="field"><span>النقد الموجود في الدرج الآن</span><input name="opening_cash" type="text" inputmode="decimal" autocomplete="off" data-money min="0" value="0" required style="font-size:1.2rem"></label>
                <button class="btn primary">فتح الوردية</button>
              </div>
            </form>`}
      </div>
      ${admin
        ? html`<div class="card" style="margin-top:16px">
            <header><h3>سجل الورديات</h3>
              <div class="toolbar" style="margin:0"><label>من <input type="date" id="from" value="${today(-29)}"></label><label>إلى <input type="date" id="to" value="${today()}"></label></div></header>
            <div class="table-wrap"><table class="tbl">
              <thead><tr><th>#</th><th>الفتح</th><th>الإغلاق</th><th>المستخدم</th><th class="num">الفواتير</th><th class="num">المتوقع</th><th class="num">المعدود</th><th>النتيجة</th><th>ملاحظات</th></tr></thead>
              <tbody id="history"></tbody></table></div>
          </div>`
        : ''}`;

    $('#open-form', root)?.addEventListener('submit', (e) => {
      e.preventDefault();
      busy(e.submitter, async () => {
        await POST('/api/shifts/open', formData(e.target));
        toast('تم فتح الوردية');
        await render();
      });
    });
    $('#close-form', root)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      if (!(await confirmDialog(`إغلاق الوردية بمبلغ معدود ${money(Number(d.counted_cash) || 0)}؟\nلا يمكن التراجع عن الإغلاق.`, { okText: 'إغلاق الوردية' }))) return;
      busy(e.submitter, async () => {
        const res = await POST('/api/shifts/close', d);
        await render();
        closedResult(res.shift);
      });
    });
    if (admin) {
      root.querySelectorAll('#from, #to').forEach((el) => el.addEventListener('change', loadHistory));
      $('#history', root).addEventListener('click', (e) => {
        const tr = e.target.closest('[data-id]');
        if (tr) showShift(tr.dataset.id);
      });
      await loadHistory();
    }
  }

  async function loadHistory() {
    let rows = [];
    try {
      ({ rows } = await GET('/api/shifts' + qs({ from: $('#from', root).value, to: $('#to', root).value })));
    } catch (err) {
      showError(err);
    }
    $('#history', root).innerHTML = rows.length
      ? rows.map((s) => html`<tr class="clickable" data-id="${s.id}"><td>${s.id}</td><td>${dateTime(s.opened_at)}</td><td>${s.closed_at ? dateTime(s.closed_at) : '—'}</td>
          <td>${s.user_name}</td><td class="num">${num(s.sales_count)}</td>
          <td class="num">${s.closed_at ? num(s.expected_cash) : '—'}</td><td class="num">${s.closed_at ? num(s.counted_cash) : '—'}</td>
          <td>${differenceBadge(s.closed_at ? s.difference : null)}</td><td>${s.notes || ''}</td></tr>`).join('')
      : html`<tr><td colspan="9">${empty('لا توجد ورديات في هذه الفترة')}</td></tr>`;
  }

  await render();
}
