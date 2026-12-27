// Single invoice: items, reprint, return items (some or all), record credit payment.
import { GET, POST, DEL, html, $, num, moneyH, money, isAdmin, state, dateTime, PAYMENT_LABELS, RECEIPT_LABELS, confirmDialog, modal, busy, toast, formData, soldQtyText } from '../core.js';
import { setHeader, refreshBadges } from '../main.js';
import { printReceipt } from '../receipt.js';
import { icon } from '../icons.js';
import { sendSaleWhatsApp } from '../whatsapp.js';

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
/** A number of strips of a sold line, said the way the line was sold ("1 علبة", "3 شريط"). */
const qtyText = (item, strips) => soldQtyText({ ...item, quantity: strips });
/** How a line is counted when returning: boxes for a line sold by the box, else strips/units. */
const perOf = (item) => (item.pack_size > 1 ? item.pack_size : 1);
const REFUND_LABELS = { ...RECEIPT_LABELS, split: 'نقداً + بنكك', debt: 'خصم من الدين' };

export default async function saleDetail(root, [id]) {
  async function render() {
    const s = await GET('/api/sales/' + id);
    const due = round2(s.total - s.paid);
    const canReturn = s.status === 'completed' && (isAdmin() || s.user_id === state.user?.id);
    const anyReturned = s.items.some((i) => i.returned_quantity > 0);
    setHeader(`فاتورة رقم ${s.invoice_no}`, html`
      <button class="btn primary" id="print">${icon('print')} طباعة</button>
      <button class="btn" id="wa">إرسال واتساب</button>
      ${due > 0 && s.status === 'completed' ? html`<button class="btn" id="pay">تسجيل دفعة</button>` : ''}
      ${canReturn ? html`<button class="btn" id="return-items">إرجاع أصناف</button>
        <button class="btn danger-outline" id="return">إرجاع الفاتورة كاملة</button>` : ''}
      <a class="btn" href="#/sales">رجوع</a>`);
    root.innerHTML = html`
      ${s.status === 'returned' ? html`<div class="alert-box danger">هذه الفاتورة مرتجعة بالكامل بتاريخ ${dateTime(s.returned_at)} بواسطة ${s.returned_by_name || ''} — تمت إعادة الكميات للمخزون.</div>` : ''}
      ${s.status === 'completed' && s.returned_total > 0 ? html`<div class="alert-box warn">أُرجعت أصناف من هذه الفاتورة بقيمة ${money(s.returned_total)} — الإجمالي بعد الإرجاع ${money(s.total)}.</div>` : ''}
      <div class="cards" style="grid-template-columns: 2fr 1fr">
        <div class="card"><div class="table-wrap"><table class="tbl">
          <thead><tr><th>#</th><th>الصنف</th><th class="num">الكمية</th><th class="num">السعر</th><th class="num">المجموع</th>
            ${anyReturned ? html`<th class="num">المرتجع</th>` : ''}${isAdmin() ? html`<th class="num">التكلفة</th>` : ''}</tr></thead>
          <tbody>${s.items.map((i, n) => html`<tr class="${i.returned_quantity >= i.quantity ? 'muted-row' : ''}"><td>${n + 1}</td><td><a href="#/medicines/${i.medicine_id}">${i.name}</a></td>
            <td class="num">${soldQtyText(i)}</td><td class="num">${num(i.unit_price)}</td><td class="num"><b>${num(i.line_total)}</b></td>
            ${anyReturned ? html`<td class="num ${i.returned_quantity ? 'text-danger' : 'muted'}">${i.returned_quantity ? html`${qtyText(i, i.returned_quantity)}<br><small>${num(i.returned_total)}</small>` : '—'}</td>` : ''}
            ${isAdmin() ? html`<td class="num muted">${num(i.cost_total)}</td>` : ''}</tr>`)}</tbody>
        </table></div></div>
        <div class="card card-pad"><dl class="kv">
          <dt>التاريخ</dt><dd>${dateTime(s.created_at)}</dd>
          <dt>الصيدلي</dt><dd>${s.user_name}</dd>
          <dt>العميل</dt><dd>${s.customer_id ? html`<a href="#/customers/${s.customer_id}">${s.customer_name}</a>` : '—'}</dd>
          ${s.prescription_id ? html`<dt>الوصفة</dt><dd>رقم ${s.prescription_id}</dd>` : ''}
          <dt>المجموع</dt><dd>${moneyH(s.subtotal)}</dd>
          <dt>الخصم</dt><dd>${moneyH(s.discount)}</dd>
          ${s.returned_total > 0 ? html`<dt>الإجمالي قبل الإرجاع</dt><dd>${moneyH(s.total + s.returned_total)}</dd>
            <dt>المرتجع</dt><dd class="text-danger">− ${moneyH(s.returned_total)}</dd>` : ''}
          <dt>${s.returned_total > 0 ? 'الإجمالي بعد الإرجاع' : 'الإجمالي'}</dt><dd style="font-size:1.2rem">${moneyH(s.total)}</dd>
          <dt>طريقة الدفع</dt><dd>${PAYMENT_LABELS[s.payment_method]}</dd>
          <dt>المدفوع</dt><dd>${moneyH(s.paid + (s.change_due || 0))}</dd>
          ${s.change_due > 0 ? html`<dt>الباقي</dt><dd>${moneyH(s.change_due)}</dd>` : ''}
          ${s.cash_out > 0 ? html`<dt>كاش للعميل مقابل بنكك</dt><dd>${moneyH(s.cash_out)} <small class="muted">(إجمالي التحويل ${num(s.total + s.returned_total + s.cash_out)})</small>
            ${isAdmin() ? s.cash_exchanges.map((x) => x.shift_closed_at
              ? html`<br><small class="muted">لا يمكن الإلغاء: الوردية مغلقة</small>`
              : html`<button class="icon-btn" data-del-x="${x.id}" title="إلغاء الكاش مقابل بنكك">${icon('trash', 18)}</button>`) : ''}</dd>` : ''}
          ${due > 0 ? html`<dt>المتبقي (دين)</dt><dd class="text-danger">${moneyH(due)}</dd>` : ''}
          ${isAdmin() ? html`<dt>الربح</dt><dd class="text-ok">${moneyH(s.total - s.cost_total)}</dd>` : ''}
          ${s.notes ? html`<dt>ملاحظات</dt><dd>${s.notes}</dd>` : ''}
        </dl></div>
      </div>
      ${s.returns.length ? html`<div class="card" style="margin-top:16px"><header><h3>سجل الإرجاع</h3></header>
        <div class="table-wrap"><table class="tbl">
          <thead><tr><th>التاريخ</th><th>بواسطة</th><th>الأصناف المرتجعة</th><th class="num">القيمة</th><th>المبلغ المُعاد</th><th>السبب</th></tr></thead>
          <tbody>${s.returns.map((r) => html`<tr><td>${dateTime(r.created_at)}</td><td>${r.user_name}</td>
            <td>${r.items.map((i) => html`${i.name}: ${qtyText(i, i.quantity)}`).map((x, n) => html`${n ? html`<br>` : ''}${x}`)}</td>
            <td class="num text-danger"><b>${num(r.amount)}</b></td>
            <td>${r.refunded > 0 ? html`${num(r.refunded)} ${REFUND_LABELS[r.refund_method] || r.refund_method || ''}` : ''}
              ${r.debt_reduced > 0 ? html`${r.refunded > 0 ? html`<br>` : ''}${num(r.debt_reduced)} خُصمت من الدين` : ''}</td>
            <td>${r.reason || ''}</td></tr>`)}</tbody>
        </table></div></div>` : ''}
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
      const what = s.returned_total > 0 ? 'كل الأصناف المتبقية في الفاتورة' : 'كل الكميات';
      const reason = await confirmDialog(`إرجاع الفاتورة ${s.invoice_no} بالكامل؟\nسيتم إعادة ${what} إلى المخزون، وإعادة كل ما دفعه العميل بنفس طريقة الدفع، وإلغاء أي دين متبقٍ عليها.`,
        { danger: true, okText: 'إرجاع', input: 'سبب الإرجاع' });
      if (reason === false) return;
      await busy(null, async () => {
        const before = s.payments.length;
        const r = await POST(`/api/sales/${s.id}/return`, { reason });
        afterReturn(r.payments.slice(before), 'تم إرجاع الفاتورة');
      });
    });
    $('#return-items')?.addEventListener('click', () => returnItemsDialog(s, due));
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

  /** Tell the cashier what to hand back (new refund rows), then show the updated invoice. */
  function afterReturn(refunds, doneText) {
    const cashBack = -refunds.filter((p) => p.amount < 0 && p.method === 'cash').reduce((a, p) => a + p.amount, 0);
    const bankBack = -refunds.filter((p) => p.amount < 0 && p.method === 'bank').reduce((a, p) => a + p.amount, 0);
    const parts = [cashBack > 0 && `${money(cashBack)} نقداً من الدرج`, bankBack > 0 && `${money(bankBack)} بتحويل بنكك`].filter(Boolean);
    toast(parts.length ? `${doneText} — أعِد للعميل ${parts.join(' و')}` : doneText, parts.length ? 'warn' : undefined);
    refreshBadges();
    render();
  }

  // Choose items and quantities to give back; the value (after the invoice discount) and how the money
  // goes back are worked out as the cashier types. The server does the same sums and has the last word.
  function returnItemsDialog(s, due) {
    const factor = s.subtotal > 0 ? (s.total + s.returned_total) / s.subtotal : 0;
    const lines = s.items
      .map((item) => ({ item, per: perOf(item), left: Math.floor((item.quantity - item.returned_quantity) / perOf(item)) }))
      .filter((l) => l.left > 0);
    const methods = { ...RECEIPT_LABELS, ...(due > 0 ? { debt: 'خصم من دين الفاتورة' } : {}) };
    const firstMethod = due > 0 && s.paid <= 0 ? 'debt' : s.payment_method === 'bank' ? 'bank' : 'cash';
    modal({
      title: `إرجاع أصناف من الفاتورة ${s.invoice_no}`,
      wide: true,
      body: html`<form id="rf">
        <div class="table-wrap"><table class="tbl">
          <thead><tr><th>الصنف</th><th class="num">المُباع</th><th class="num">المتبقي</th><th class="num">الكمية المرتجعة</th><th class="num">القيمة</th></tr></thead>
          <tbody>${lines.map((l, n) => html`<tr><td>${l.item.name}</td>
            <td class="num">${soldQtyText(l.item)}</td>
            <td class="num">${qtyText(l.item, l.left * l.per)}</td>
            <td class="num"><input class="qty-edit" type="number" min="0" max="${l.left}" step="1" value="0" data-line="${n}" aria-label="الكمية المرتجعة من ${l.item.name}">
              <button type="button" class="btn sm" data-all="${n}">الكل</button></td>
            <td class="num" data-value="${n}">—</td></tr>`)}</tbody>
        </table></div>
        <div class="cards c2" style="margin-top:12px">
          <div>
            <label class="field"><span>طريقة إرجاع المبلغ</span><select name="refund_method">
              ${Object.entries(methods).map(([k, l]) => html`<option value="${k}" ${k === firstMethod ? 'selected' : ''}>${l}</option>`)}</select></label>
            <label class="field hidden" id="rf-bank"><span>رقم عملية بنكك (اختياري)</span>
              <input name="bank_ref" maxlength="250" autocapitalize="characters" spellcheck="false" dir="ltr" autocomplete="off" placeholder="مثال: 4821" style="letter-spacing:.1em"></label>
            <label class="field"><span>سبب الإرجاع</span><input name="reason" maxlength="200"></label>
          </div>
          <div class="card card-pad"><dl class="kv" id="rf-sum"></dl></div>
        </div>
        <button class="btn primary" id="rf-go" disabled>تأكيد الإرجاع</button>
      </form>`,
      onMount(r, close) {
        const inputs = [...r.querySelectorAll('[data-line]')];
        const picked = () =>
          inputs
            .map((el) => ({ l: lines[Number(el.dataset.line)], q: Math.max(0, Math.floor(Number(el.value) || 0)) }))
            .filter((x) => x.q > 0);
        const update = () => {
          const chosen = picked();
          let amount = 0;
          for (const el of inputs) {
            const l = lines[Number(el.dataset.line)];
            const q = Math.min(l.left, Math.max(0, Math.floor(Number(el.value) || 0)));
            const strips = q * l.per;
            const all = q === l.left;
            const value = !q ? 0 : round2(all
              ? l.item.line_total * factor - l.item.returned_total
              : (l.item.line_total * factor * strips) / l.item.quantity);
            $(`[data-value="${el.dataset.line}"]`, r).textContent = q ? num(value) : '—';
            amount += value;
          }
          // Everything left on the invoice: it goes to exactly zero.
          const whole = chosen.length === lines.length && chosen.every((x) => x.q === x.l.left);
          amount = whole ? s.total : round2(amount);
          const method = $('[name=refund_method]', r).value;
          let back = 0;
          let debt = 0;
          if (method === 'debt') {
            debt = Math.min(amount, due);
            back = round2(amount - debt);
          } else {
            back = Math.min(amount, s.paid);
            debt = round2(amount - back);
          }
          const moneyBy = method === 'debt' ? RECEIPT_LABELS.cash : RECEIPT_LABELS[method];
          const tooMuch = chosen.some((x) => x.q > x.l.left);
          $('#rf-bank', r).classList.toggle('hidden', method !== 'bank');
          $('#rf-go', r).disabled = !chosen.length || tooMuch;
          $('#rf-sum', r).innerHTML = html`
            <dt>قيمة الأصناف المرتجعة</dt><dd><b>${moneyH(amount)}</b>${s.discount > 0 ? html` <small class="muted">(بعد خصم الفاتورة)</small>` : ''}</dd>
            ${back > 0 ? html`<dt>يُعاد للعميل</dt><dd class="text-danger"><b>${moneyH(back)}</b> ${moneyBy}</dd>` : ''}
            ${debt > 0 ? html`<dt>يُخصم من الدين</dt><dd>${moneyH(debt)}</dd>` : ''}
            <dt>إجمالي الفاتورة بعد الإرجاع</dt><dd>${moneyH(round2(s.total - amount))}</dd>
            ${tooMuch ? html`<dt></dt><dd class="text-danger">الكمية أكبر من المتبقي في الفاتورة</dd>` : ''}`.toString();
        };
        inputs.forEach((el) => el.addEventListener('input', update));
        r.querySelectorAll('[data-all]').forEach((b) =>
          b.addEventListener('click', () => {
            const el = inputs[Number(b.dataset.all)];
            el.value = lines[Number(b.dataset.all)].left;
            update();
          })
        );
        $('[name=refund_method]', r).addEventListener('change', update);
        update();
        $('#rf', r).addEventListener('submit', (e) => {
          e.preventDefault();
          const f = formData(e.target);
          busy(e.submitter, async () => {
            const before = s.payments.length;
            const res = await POST(`/api/sales/${s.id}/return-items`, {
              items: picked().map((x) => ({ sale_item_id: x.l.item.id, quantity: x.q })),
              refund_method: f.refund_method,
              bank_ref: f.refund_method === 'bank' ? f.bank_ref : '',
              reason: f.reason,
            });
            close();
            afterReturn(res.payments.slice(before), res.status === 'returned' ? 'تم إرجاع كل أصناف الفاتورة' : 'تم إرجاع الأصناف');
          });
        });
      },
    });
  }

  await render();
}
