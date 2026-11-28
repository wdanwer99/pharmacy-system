// Expenses (admin): rent, salaries, utilities... They turn gross profit into net profit.
import {
  GET, POST, DEL, html, $, num, moneyH, modal, busy, toast, formData, today, empty, qs, showError, confirmDialog,
  downloadCsv, PAYOUT_LABELS,
} from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';
import { icon } from '../icons.js';

const CATEGORIES = ['إيجار', 'رواتب وأجور', 'كهرباء ومياه', 'إنترنت واتصالات', 'نقل وترحيل', 'صيانة', 'ضرائب ورسوم', 'مستلزمات ونظافة', 'أخرى'];

function expenseForm(known, onSaved) {
  const list = [...new Set([...CATEGORIES, ...known])];
  modal({
    title: 'مصروف جديد',
    body: html`<form id="ef"><div class="grid c2">
      <label class="field"><span>البند *</span><input name="category" list="dl-exp" required placeholder="مثال: إيجار">
        <datalist id="dl-exp">${list.map((c) => html`<option value="${c}">`)}</datalist></label>
      <label class="field"><span>المبلغ *</span><input name="amount" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required></label>
      <label class="field"><span>مصدر الدفع *</span><select name="method">
        ${Object.entries(PAYOUT_LABELS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
      <label class="field" id="date-field"><span>التاريخ</span><input name="expense_date" type="date" value="${today()}" max="${today()}"></label>
      <label class="field span-2"><span>البيان</span><input name="description" maxlength="300" placeholder="مثال: إيجار شهر نوفمبر"></label></div>
      <p class="muted" id="drawer-hint"><small>المصروف من درج الكاشير يُخصم من الوردية المفتوحة الآن ويُسجَّل بتاريخ اليوم.</small></p>
      <button class="btn primary">حفظ</button></form>`,
    onMount(r, close) {
      const sync = () => {
        const drawer = $('[name=method]', r).value === 'drawer';
        $('#date-field', r).classList.toggle('hidden', drawer);
        $('#drawer-hint', r).classList.toggle('hidden', !drawer);
      };
      $('[name=method]', r).addEventListener('change', sync);
      sync();
      $('#ef', r).addEventListener('submit', (e) => {
        e.preventDefault();
        busy(e.submitter, async () => {
          await POST('/api/expenses', formData(e.target));
          toast('تم تسجيل المصروف');
          close();
          onSaved();
        });
      });
    },
  });
}

export default async function expenses(root) {
  setHeader('المصروفات', html`<button class="btn primary" id="add">${icon('plus')} مصروف جديد</button>
    <button class="btn" id="csv">${icon('download')} تصدير</button>`);
  const first = today().slice(0, 8) + '01';
  let data = { rows: [], by_category: [], categories: [], total: 0 };
  root.innerHTML = html`
    <div class="toolbar">
      <label>من <input type="date" id="from" value="${first}"></label>
      <label>إلى <input type="date" id="to" value="${today()}"></label>
    </div>
    <div id="out"></div>`;

  async function load() {
    try {
      data = await GET('/api/expenses' + qs({ from: $('#from').value, to: $('#to').value }));
    } catch (err) {
      return showError(err);
    }
    $('#out').innerHTML = html`
      <div class="stats">
        ${statCard('إجمالي المصروفات', moneyH(data.total), { tone: data.total > 0 ? 'warn' : '', sub: `${data.rows.length} مصروف` })}
        ${data.by_category.slice(0, 3).map((c) => statCard(c.category, moneyH(c.total), { sub: `${c.count} مرة` }))}
      </div>
      <div class="card"><div class="table-wrap"><table class="tbl">
        <thead><tr><th>التاريخ</th><th>البند</th><th>البيان</th><th>مصدر الدفع</th><th>سجّله</th><th class="num">المبلغ</th><th></th></tr></thead>
        <tbody>${data.rows.length
          ? data.rows.map((e) => html`<tr><td>${e.expense_date}</td><td><b>${e.category}</b></td><td>${e.description || ''}</td>
              <td>${PAYOUT_LABELS[e.method] || e.method}${e.shift_id ? html` <small class="muted">(وردية ${e.shift_id})</small>` : ''}</td>
              <td>${e.user_name}</td><td class="num"><b>${num(e.amount)}</b></td>
              <td><button class="icon-btn" data-del="${e.id}" title="حذف">${icon('trash', 18)}</button></td></tr>`)
          : html`<tr><td colspan="7">${empty('لا توجد مصروفات في هذه الفترة')}</td></tr>`}</tbody>
        ${data.rows.length ? html`<tfoot><tr><td colspan="5">المجموع</td><td class="num">${num(data.total)}</td><td></td></tr></tfoot>` : ''}
      </table></div></div>`;
  }

  root.addEventListener('change', (e) => ['from', 'to'].includes(e.target.id) && load());
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    const exp = data.rows.find((x) => x.id === Number(b.dataset.del));
    if (!(await confirmDialog(`حذف المصروف "${exp.category}" بمبلغ ${num(exp.amount)}؟`, { danger: true, okText: 'حذف' }))) return;
    busy(null, async () => {
      await DEL('/api/expenses/' + exp.id);
      toast('تم الحذف');
      load();
    });
  });
  $('#add').addEventListener('click', () => expenseForm(data.categories, load));
  $('#csv').addEventListener('click', () =>
    downloadCsv(`المصروفات-${data.from}-${data.to}.csv`, ['التاريخ', 'البند', 'البيان', 'مصدر الدفع', 'المبلغ', 'سجّله'],
      data.rows.map((e) => [e.expense_date, e.category, e.description, PAYOUT_LABELS[e.method], e.amount, e.user_name]))
  );
  await load();
}
