// Cash drawer shift. Cash can stay in the drawer for days: every shift opens by counting the drawer
// (compared with what the last shift left) and closes by counting it again and saying how much cash
// is taken out; the rest stays for the next shift. Admin: drawer balance now and the shift history.
import {
  GET, POST, html, $, num, money, modal, busy, toast, formData, isAdmin, dateTime, today, empty, qs,
  showError, confirmDialog, RECEIPT_LABELS,
} from '../core.js';
import { setHeader } from '../main.js';

const near = (d) => Math.abs(d) < 0.005;
const daysSince = (s) => Math.max(0, Math.floor((Date.now() - new Date(String(s).replace(' ', 'T'))) / 86400000));
const plainNumber = (s) => Number(String(s ?? '').replace(/,/g, '')) || 0;

/** How the expected drawer amount is built up: physical cash only. */
function breakdown(s, shift) {
  const line = (label, value, sign = '') => html`<dt>${label}</dt><dd class="num">${sign}${num(value)}</dd>`;
  return html`<dl class="kv">
    ${shift?.carried_cash != null ? html`<dt>تركته الوردية السابقة في الدرج</dt><dd class="num">${num(shift.carried_cash)}</dd>` : ''}
    ${line('النقد المعدود عند فتح الوردية', s.opening_cash)}
    ${shift?.opening_difference ? html`<dt>فرق الاستلام</dt><dd>${differenceBadge(shift.opening_difference)}</dd>` : ''}
    ${line('نقد مستلم (مبيعات وسداد ديون)', s.cash_received, '+ ')}
    ${line('مرتجعات نقدية', s.cash_refunded, '− ')}
    ${line('مصروفات من الدرج', s.drawer_expenses, '− ')}
    ${line('مدفوعات موردين من الدرج', s.drawer_supplier_payments, '− ')}
    ${s.cash_exchanged ? line('كاش مقابل بنكك (خرج من الدرج)', s.cash_exchanged, '− ') : ''}
    ${s.owner_withdrawals ? line('سحب مديونية من الدرج', s.owner_withdrawals, '− ') : ''}
    ${s.owner_repayments ? line('سداد مديونية نقداً', s.owner_repayments, '+ ') : ''}
    ${s.customer_loans ? line('نقد أُعطي لعملاء (دين يدوي)', s.customer_loans, '− ') : ''}
    <dt><b>المتوقع في الدرج</b></dt><dd class="num" style="font-size:1.15rem">${money(s.expected_cash)}</dd>
  </dl>
  <details style="margin-top:12px">
    <summary class="muted">معلومات أخرى — لا تدخل في حساب الدرج</summary>
    <dl class="kv" style="margin-top:8px">
      <dt>عدد الفواتير</dt><dd class="num">${num(s.sales_count)} — ${money(s.sales_total)}</dd>
      <dt>تحويلات بنكية مستلمة</dt><dd class="num">${num(s.bank_received)}</dd>
      ${s.cash_exchanged ? html`<dt>تحويلات بنكك مقابل كاش</dt><dd class="num">${num(s.cash_exchanged)}</dd>` : ''}
      <dt>مدفوعات بالبطاقة</dt><dd class="num">${num(s.card_received)}</dd>
      <dt>مبيعات آجلة لم تُحصّل</dt><dd class="num">${num(s.unpaid_credit)}</dd>
    </dl>
  </details>`;
}

function differenceBadge(d) {
  if (d == null) return html`<span class="badge info">—</span>`;
  if (near(d)) return html`<span class="badge ok">مطابق</span>`;
  return d < 0 ? html`<span class="badge danger">عجز ${num(-d)}</span>` : html`<span class="badge warn">زيادة ${num(d)}</span>`;
}

function resultBox(d, what) {
  const tone = near(d) ? 'ok' : d < 0 ? 'danger' : 'warn';
  const text = near(d) ? `${what}: الدرج مطابق تماماً` : d < 0 ? `${what}: يوجد عجز ${money(-d)}` : `${what}: توجد زيادة ${money(d)}`;
  return html`<div class="alert-box ${tone}"><b>${text}</b></div>`;
}

function openedResult(shift) {
  if (shift.carried_cash == null) return toast('تم فتح الوردية');
  modal({
    title: `تم فتح الوردية رقم ${shift.id}`,
    body: html`${resultBox(shift.opening_difference, 'عند الاستلام')}
      <dl class="kv">
        <dt>تركته الوردية السابقة</dt><dd>${money(shift.carried_cash)}</dd>
        <dt>المعدود الآن</dt><dd>${money(shift.opening_cash)}</dd>
        <dt>الفرق</dt><dd>${differenceBadge(shift.opening_difference)}</dd>
      </dl>
      ${near(shift.opening_difference) ? '' : html`<p class="muted" style="margin-bottom:0">أبلغ المدير بالفرق. سيُحسب الدرج من المبلغ المعدود الآن.</p>`}`,
    actions: html`<button class="btn primary" data-close>تم</button>`,
  });
}

function closedResult(shift) {
  modal({
    title: `تم إغلاق الوردية رقم ${shift.id}`,
    body: html`${resultBox(shift.difference, 'عند الإغلاق')}
      <dl class="kv">
        <dt>المتوقع في الدرج</dt><dd>${money(shift.expected_cash)}</dd>
        <dt>المعدود فعلياً</dt><dd>${money(shift.counted_cash)}</dd>
        <dt>الفرق</dt><dd>${differenceBadge(shift.difference)}</dd>
        <dt>أُخذ من الدرج</dt><dd>${money(shift.taken_out)}${shift.taken_out_note ? ` — ${shift.taken_out_note}` : ''}</dd>
        <dt><b>بقي في الدرج للوردية التالية</b></dt><dd><b>${money(shift.left_in_drawer)}</b></dd>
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
        <div>${breakdown(d.summary, s)}</div>
        <div>
          ${s.closed_at ? html`<dl class="kv">
            <dt>المتوقع عند الإغلاق</dt><dd>${money(s.expected_cash)}</dd>
            <dt>المعدود فعلياً</dt><dd>${money(s.counted_cash)}</dd>
            <dt>الفرق</dt><dd>${differenceBadge(s.difference)}</dd>
            <dt>أُخذ من الدرج</dt><dd>${money(s.taken_out)}${s.taken_out_note ? ` — ${s.taken_out_note}` : ''}</dd>
            <dt>بقي في الدرج</dt><dd>${s.left_in_drawer == null ? '—' : money(s.left_in_drawer)}</dd>
            <dt>ملاحظات</dt><dd>${s.notes || '—'}</dd></dl>` : ''}
          ${d.expenses.length ? html`<h4 style="margin:14px 0 6px">مصروفات من الدرج</h4>
            <table class="tbl"><tbody>${d.expenses.map((e) => html`<tr><td>${e.category}</td><td>${e.description || ''}</td><td class="num">${num(e.amount)}</td></tr>`)}</tbody></table>` : ''}
          ${d.supplier_payments.length ? html`<h4 style="margin:14px 0 6px">مدفوعات موردين من الدرج</h4>
            <table class="tbl"><tbody>${d.supplier_payments.map((p) => html`<tr><td>${p.supplier_name}</td><td>أمر شراء ${p.purchase_order_id}</td><td class="num">${num(p.amount)}</td></tr>`)}</tbody></table>` : ''}
          ${d.owner_debts?.length ? html`<h4 style="margin:14px 0 6px">المديونية (<a href="#/debts" data-close>التفاصيل</a>)</h4>
            <table class="tbl"><tbody>${d.owner_debts.map((x) => html`<tr><td>${x.owner_name}</td>
              <td>${x.kind === 'withdrawal' ? (x.at_close ? 'سحب عند الإغلاق' : 'سحب من الدرج') : 'سداد نقداً'}</td>
              <td class="num ${x.kind === 'withdrawal' ? 'text-danger' : 'text-ok'}">${num(x.amount)}</td></tr>`)}</tbody></table>` : ''}
          ${d.customer_debts?.length ? html`<h4 style="margin:14px 0 6px">ديون العملاء اليدوية</h4>
            <table class="tbl"><tbody>${d.customer_debts.map((x) => html`<tr><td><a href="#/customers/${x.customer_id}" data-close>${x.customer_name}</a></td>
              <td>${x.kind === 'debt' ? 'نقد من الدرج' : `سداد — ${RECEIPT_LABELS[x.method]}`}</td>
              <td class="num ${x.kind === 'debt' ? 'text-danger' : 'text-ok'}">${num(x.amount)}</td></tr>`)}</tbody></table>` : ''}
        </div>
      </div>
      <h4 style="margin:14px 0 6px">حركة المبالغ المستلمة (${d.payments.length})</h4>
      <div class="table-wrap" style="max-height:260px;overflow:auto"><table class="tbl">
        <thead><tr><th>الوقت</th><th>الفاتورة</th><th>الطريقة</th><th>المستخدم</th><th>البيان</th><th class="num">المبلغ</th></tr></thead>
        <tbody>${d.payments.length
          ? d.payments.map((p) => html`<tr class="${p.method === 'cash' ? '' : 'muted'}"><td>${dateTime(p.created_at).slice(11)}</td><td><a href="#/sales/${p.sale_id}" data-close>${p.invoice_no}</a></td>
              <td>${RECEIPT_LABELS[p.method] || p.method}${p.method === 'cash' ? '' : ' (خارج الدرج)'}</td><td>${p.user_name}</td><td>${p.note || ''}</td>
              <td class="num ${p.amount < 0 ? 'text-danger' : ''}">${num(p.amount)}</td></tr>`)
          : html`<tr><td colspan="6">${empty('لا توجد حركة')}</td></tr>`}</tbody></table></div>`,
  });
}

/** Admin: the cash in the drawer now (it builds up over days until someone takes it out). */
function drawerCard(drawer) {
  const last = drawer.last_taken_out;
  return html`<div class="card" style="margin-bottom:16px">
    <header><h3>النقد في الدرج الآن</h3></header>
    <div class="card-pad">
      <div style="font-size:1.6rem;font-weight:700">${drawer.cash == null ? 'غير معروف' : money(drawer.cash)}</div>
      <p class="muted" style="margin:6px 0 0">
        ${last
          ? html`آخر سحب من الدرج: ${money(last.taken_out)}${last.taken_out_note ? ` (${last.taken_out_note})` : ''} — ${dateTime(last.closed_at)}،
              منذ ${num(daysSince(last.closed_at))} يوم`
          : 'لم يُسحب نقد من الدرج بعد.'}
      </p>
    </div>
  </div>`;
}

/** Pharmacist: cash he takes from the drawer for himself, kept as an advance on his salary. */
function takeCashForm(linked) {
  return html`<form class="card" id="take-form" style="margin-top:16px">
    <header><h3>أخذتُ نقداً لنفسي</h3></header>
    <div class="card-pad">
      ${linked
        ? html`<div class="alert-box">سجّل هنا أي مبلغ تأخذه لنفسك من الدرج قبل إغلاق الوردية. يُسجَّل سلفة عليك وتُخصم من راتبك القادم. لا تُدخله مرة أخرى عند الإغلاق.</div>
          <label class="field"><span>المبلغ *</span><input name="amount" type="text" inputmode="decimal" autocomplete="off" data-money min="0.01" required></label>
          <label class="field"><span>ملاحظات</span><input name="notes" maxlength="300"></label>
          <button class="btn primary">تسجيل المبلغ</button>`
        : html`<p class="muted" style="margin:0">حسابك غير مرتبط بموظف في صفحة الرواتب. اطلب من المدير ربطه لتتمكن من تسجيل ما تأخذه.</p>`}
    </div>
  </form>`;
}

export default async function shiftPage(root) {
  setHeader('الوردية والصندوق');
  const admin = isAdmin();

  async function render() {
    const { shift, summary, drawer, owners = [], can_take_cash } = await GET('/api/shifts/current');
    root.innerHTML = html`
      ${admin && drawer ? drawerCard(drawer) : ''}
      <div class="cards c2">
        ${shift
          ? html`<div class="card">
              <header><h3>الوردية الحالية (رقم ${shift.id})</h3><span class="badge ok">مفتوحة</span></header>
              <div class="card-pad">
                <dl class="kv" style="margin-bottom:12px">
                  <dt>فُتحت</dt><dd>${dateTime(shift.opened_at)} — ${shift.user_name}</dd>
                  ${admin ? '' : html`<dt>النقد عند الفتح</dt><dd>${money(summary.opening_cash)}</dd><dt>عدد الفواتير</dt><dd>${num(summary.sales_count)}</dd>`}
                </dl>
                ${admin ? breakdown(summary, shift) : ''}
              </div>
            </div>
            <form class="card" id="close-form">
              <header><h3>إغلاق الوردية</h3></header>
              <div class="card-pad">
                <div class="alert-box">عدّ كل النقد الموجود في الدرج فعلياً وأدخله. ثم أدخل المبلغ الذي ستأخذه من الدرج (إن وُجد)، والباقي يبقى في الدرج للوردية التالية. ${admin ? '' : 'سيظهر لك الفرق بعد الإغلاق.'}</div>
                <label class="field"><span>النقد المعدود في الدرج *</span><input name="counted_cash" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required style="font-size:1.2rem"></label>
                <label class="field"><span>المبلغ المأخوذ من الدرج (للمالك / الخزنة / البنك)</span><input name="taken_out" type="text" inputmode="decimal" autocomplete="off" data-money min="0" value="0"></label>
                <label class="field" id="taken-by" hidden><span>أخذه</span><select name="taken_by">
                  <option value="">— ليس مديونية (الخزنة، إيداع بنكي…) —</option>
                  ${owners.map((o) => html`<option value="${o.id}">${o.full_name} — يُسجَّل مديونية عليه</option>`)}</select></label>
                <label class="field" id="taken-note" hidden><span>ملاحظة عن المبلغ المأخوذ</span><input name="taken_out_note" maxlength="200" placeholder="مثال: الخزنة، إيداع بنكي"></label>
                <p id="left-preview" class="muted" style="margin-top:0"></p>
                <label class="field"><span>ملاحظات (سبب الفرق إن وُجد)</span><input name="notes" maxlength="500"></label>
                <button class="btn primary">إغلاق الوردية</button>
              </div>
            </form>`
          : html`<form class="card" id="open-form">
              <header><h3>فتح وردية جديدة</h3><span class="badge">لا توجد وردية مفتوحة</span></header>
              <div class="card-pad">
                <div class="alert-box">لا يمكن البيع أو استلام نقد قبل فتح الوردية. عدّ كل النقد الموجود في الدرج الآن وأدخله — سيُقارن بما تركته الوردية السابقة.</div>
                ${admin && drawer?.cash != null ? html`<p class="muted">تركت الوردية السابقة في الدرج: <b>${money(drawer.cash)}</b></p>` : ''}
                <label class="field"><span>النقد الموجود في الدرج الآن *</span><input name="opening_cash" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required style="font-size:1.2rem"></label>
                <button class="btn primary">فتح الوردية</button>
              </div>
            </form>`}
      </div>
      ${!admin && shift ? takeCashForm(can_take_cash) : ''}
      ${admin
        ? html`<div class="card" style="margin-top:16px">
            <header><h3>سجل الورديات</h3>
              <div class="toolbar" style="margin:0"><label>من <input type="date" id="from" value="${today(-29)}"></label><label>إلى <input type="date" id="to" value="${today()}"></label></div></header>
            <div class="table-wrap"><table class="tbl">
              <thead><tr><th>#</th><th>الفتح</th><th>الإغلاق</th><th>المستخدم</th><th class="num">الفواتير</th><th>عند الاستلام</th>
                <th class="num">المتوقع</th><th class="num">المعدود</th><th>عند الإغلاق</th><th class="num">أُخذ من الدرج</th><th class="num">بقي في الدرج</th><th>ملاحظات</th></tr></thead>
              <tbody id="history"></tbody><tfoot id="history-total"></tfoot></table></div>
          </div>`
        : ''}`;

    $('#open-form', root)?.addEventListener('submit', (e) => {
      e.preventDefault();
      busy(e.submitter, async () => {
        const res = await POST('/api/shifts/open', formData(e.target));
        await render();
        openedResult(res.shift);
      });
    });

    $('#take-form', root)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const d = formData(form);
      const msg = `تسجيل ${money(plainNumber(d.amount))} أخذتها لنفسك من الدرج؟\nتُخصم من راتبك القادم، ولا يمكن حذفها إلا من المدير.`;
      if (!(await confirmDialog(msg, { okText: 'تسجيل' }))) return;
      busy(e.submitter, async () => {
        await POST('/api/shift-takings', d);
        form.reset();
        toast('تم تسجيل المبلغ');
      });
    });

    const closeForm = $('#close-form', root);
    if (closeForm) {
      const preview = () => {
        const counted = plainNumber(closeForm.counted_cash.value);
        const taken = plainNumber(closeForm.taken_out.value);
        $('#taken-note', root).hidden = !(taken > 0);
        $('#taken-by', root).hidden = !(taken > 0 && owners.length);
        const p = $('#left-preview', root);
        p.className = taken > counted ? 'text-danger' : 'muted';
        p.textContent = closeForm.counted_cash.value === ''
          ? ''
          : taken > counted ? 'المبلغ المأخوذ أكبر من النقد المعدود' : `سيبقى في الدرج للوردية التالية: ${money(counted - taken)}`;
      };
      closeForm.addEventListener('input', preview);
      closeForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const d = formData(e.target);
        const counted = plainNumber(d.counted_cash);
        const taken = plainNumber(d.taken_out);
        if (!(taken > 0)) delete d.taken_by;
        const owner = owners.find((o) => String(o.id) === String(d.taken_by));
        const msg = `إغلاق الوردية:\nالمعدود في الدرج ${money(counted)}\nالمأخوذ ${money(taken)}${owner ? ` — مديونية على ${owner.full_name}` : ''}\nيبقى في الدرج ${money(counted - taken)}\nلا يمكن التراجع عن الإغلاق.`;
        if (!(await confirmDialog(msg, { okText: 'إغلاق الوردية' }))) return;
        busy(e.submitter, async () => {
          const res = await POST('/api/shifts/close', d);
          await render();
          closedResult(res.shift);
        });
      });
    }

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
      ? rows.map((s) => html`<tr class="clickable" data-id="${s.id}"><td>${s.id}</td><td>${dateTime(s.opened_at)}</td><td>${s.closed_at ? dateTime(s.closed_at) : html`<span class="badge info">مفتوحة</span>`}</td>
          <td>${s.user_name}</td><td class="num">${num(s.sales_count)}</td><td>${s.carried_cash == null ? '—' : differenceBadge(s.opening_difference)}</td>
          <td class="num">${s.closed_at ? num(s.expected_cash) : '—'}</td><td class="num">${s.closed_at ? num(s.counted_cash) : '—'}</td>
          <td>${s.closed_at ? differenceBadge(s.difference) : '—'}</td>
          <td class="num">${s.closed_at && s.taken_out ? num(s.taken_out) : '—'}</td>
          <td class="num">${s.left_in_drawer == null ? '—' : num(s.left_in_drawer)}</td><td>${[s.taken_out_note, s.notes].filter(Boolean).join(' — ')}</td></tr>`).join('')
      : html`<tr><td colspan="12">${empty('لا توجد ورديات في هذه الفترة')}</td></tr>`;
    const taken = rows.reduce((t, s) => t + (s.taken_out || 0), 0);
    $('#history-total', root).innerHTML = taken
      ? html`<tr><td colspan="9"><b>مجموع ما أُخذ من الدرج في هذه الفترة</b></td><td class="num"><b>${num(taken)}</b></td><td colspan="2"></td></tr>`
      : '';
  }

  await render();
}
