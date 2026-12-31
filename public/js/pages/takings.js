// What the pharmacists took (admin): cash each one took from the drawer for himself, day by day.
// They record it on the shift page; every amount is a salary advance that comes off the next salary.
import { GET, DEL, html, $, num, money, moneyH, busy, toast, today, empty, qs, showError, dateTime, confirmDialog, downloadCsv } from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';
import { icon } from '../icons.js';

const sum = (rows) => Math.round(rows.reduce((t, r) => t + r.amount, 0) * 100) / 100;

/** Rows grouped by `key`, in the order they come. */
function groupBy(rows, key) {
  const groups = new Map();
  for (const r of rows) groups.set(r[key], [...(groups.get(r[key]) || []), r]);
  return [...groups.entries()];
}

export default async function takings(root) {
  setHeader('ما أخذه الصيادلة', html`<button class="btn" id="csv">${icon('download')} تصدير</button>
    <a class="btn" href="#/salaries">الرواتب والسلف</a>`);
  let data = { rows: [] };
  let person = '';
  root.innerHTML = html`
    <div class="toolbar">
      <label>من <input type="date" id="from" value="${today().slice(0, 8) + '01'}"></label>
      <label>إلى <input type="date" id="to" value="${today()}"></label>
      <label>الصيدلي <select id="person"></select></label>
    </div>
    <p class="muted" style="margin-top:-6px"><small>يسجّله الصيدلي من صفحة "الوردية والصندوق"، ويُخصم من راتبه القادم. لربط حساب الصيدلي بموظف: الرواتب والسلف ← الموظف ← تعديل.</small></p>
    <div id="out"></div>`;

  const shown = () => data.rows.filter((r) => !person || String(r.employee_id) === person);

  function render() {
    const people = groupBy(data.rows, 'employee_id');
    if (!people.some(([id]) => String(id) === person)) person = '';
    $('#person', root).innerHTML = html`<option value="">الكل</option>
      ${people.map(([id, rs]) => html`<option value="${id}" ${String(id) === person ? 'selected' : ''}>${rs[0].employee_name}</option>`)}`;
    const rows = shown();
    const open = rows.filter((r) => !r.deducted_in);
    $('#out', root).innerHTML = html`
      <div class="stats">
        ${statCard('المجموع في الفترة', moneyH(sum(rows)), { sub: `${rows.length} مرة` })}
        ${statCard('لم يُخصم من الراتب بعد', moneyH(sum(open)), { tone: open.length ? 'warn' : 'ok' })}
        ${person ? '' : people.map(([, rs]) => statCard(rs[0].employee_name, moneyH(sum(rs)), { sub: `${rs.length} مرة` }))}
      </div>
      <div class="card"><div class="table-wrap"><table class="tbl">
        <thead><tr><th>الوقت</th><th>الصيدلي</th><th>الوردية</th><th class="num">المبلغ</th><th>الحالة</th><th>ملاحظات</th><th></th></tr></thead>
        <tbody>${rows.length
          ? groupBy(rows, 'advance_date').map(([day, rs]) => html`
              <tr style="background:var(--surface-2)"><td colspan="3"><b>${day}</b></td><td class="num"><b>${num(sum(rs))}</b></td><td colspan="3" class="muted">مجموع اليوم</td></tr>
              ${rs.map((r) => html`<tr>
                <td>${dateTime(r.created_at).slice(11)}</td>
                <td><a href="#/salaries/${r.employee_id}">${r.employee_name}</a></td><td>${r.shift_id ?? '—'}</td>
                <td class="num">${num(r.amount)}</td>
                <td>${r.deducted_in ? html`<span class="badge ok">خُصم من راتب ${r.deducted_in}</span>` : html`<span class="badge warn">لم يُخصم</span>`}</td>
                <td>${r.notes || ''}</td>
                <td>${r.shift_closed_at || r.deducted_in ? '' : html`<button class="icon-btn" data-del="${r.id}" title="حذف (خطأ في الإدخال)">${icon('trash', 18)}</button>`}</td></tr>`)}`)
          : html`<tr><td colspan="7">${empty('لم يأخذ أحد نقداً في هذه الفترة')}</td></tr>`}</tbody>
        ${rows.length ? html`<tfoot><tr><td colspan="3">المجموع</td><td class="num">${num(sum(rows))}</td><td colspan="3"></td></tr></tfoot>` : ''}
      </table></div></div>`;
  }

  async function load() {
    try {
      data = await GET('/api/shift-takings' + qs({ from: $('#from', root).value, to: $('#to', root).value }));
    } catch (err) {
      return showError(err);
    }
    render();
  }

  root.addEventListener('change', (e) => {
    if (e.target.id === 'person') {
      person = e.target.value;
      render();
    } else if (['from', 'to'].includes(e.target.id)) load();
  });
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    const r = data.rows.find((x) => x.id === Number(b.dataset.del));
    const msg = `حذف ${money(r.amount)} المسجّلة على ${r.employee_name}؟\nاستخدمه فقط إذا لم يخرج النقد فعلاً — يعود المبلغ إلى المتوقع في الدرج.`;
    if (!(await confirmDialog(msg, { danger: true, okText: 'حذف' }))) return;
    busy(null, async () => {
      await DEL('/api/salary-advances/' + r.id);
      toast('تم الحذف');
      load();
    });
  });
  $('#csv').addEventListener('click', () =>
    downloadCsv(`ما-أخذه-الصيادلة-${data.from}-${data.to}.csv`, ['التاريخ', 'الصيدلي', 'الوردية', 'المبلغ', 'خُصم من راتب', 'ملاحظات'],
      shown().map((r) => [dateTime(r.created_at), r.employee_name, r.shift_id ?? '', r.amount, r.deducted_in || '', r.notes || '']))
  );
  await load();
}
