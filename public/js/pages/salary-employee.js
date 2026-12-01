// One employee's salary history and advances.
import { GET, DEL, html, $, num, money, moneyH, busy, toast, empty, dateOnly, confirmDialog, downloadCsv, PAYOUT_LABELS } from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';
import { icon } from '../icons.js';
import { employeeForm, advanceForm, payForm } from './salaries.js';

const METHOD = { ...PAYOUT_LABELS, carry: 'مرحّل من راتب سابق' };

export default async function salaryEmployee(root, [id]) {
  let e;
  async function render() {
    e = await GET('/api/employees/' + id);
    const unused = !e.payments.length && !e.advances.length;
    setHeader(e.name, html`
      ${e.active ? html`<button class="btn primary" id="pay">صرف راتب</button><button class="btn" id="adv">سلفة</button>` : ''}
      <button class="btn" id="edit">${icon('edit', 18)} تعديل</button>
      <button class="btn" id="csv">${icon('download')} كشف</button>
      ${unused ? html`<button class="btn danger-outline" id="del">حذف</button>` : ''}
      <a class="btn" href="#/salaries">رجوع</a>`);
    root.innerHTML = html`
      <div class="stats">
        ${statCard('الراتب الأساسي', moneyH(e.base_salary), { sub: [e.job_title, e.active ? '' : 'موقوف'].filter(Boolean).join(' — ') })}
        ${statCard('سلف لم تُخصم', moneyH(e.open_advances), { tone: e.open_advances > 0 ? 'warn' : '', sub: 'تُخصم من الراتب القادم' })}
        ${statCard('مجموع الرواتب المصروفة', moneyH(e.total_paid), { sub: `${e.payments.length} شهر` })}
        ${statCard('مجموع السلف', moneyH(e.total_advances))}
      </div>
      ${e.phone || e.hired_at || e.notes ? html`<div class="card card-pad" style="margin-bottom:16px"><dl class="kv">
        ${e.phone ? html`<dt>الهاتف</dt><dd dir="ltr" style="text-align:right">${e.phone}</dd>` : ''}
        ${e.hired_at ? html`<dt>تاريخ التعيين</dt><dd>${e.hired_at}</dd>` : ''}
        ${e.notes ? html`<dt>ملاحظات</dt><dd class="pre">${e.notes}</dd>` : ''}</dl></div>` : ''}
      <div class="stack">
        <div class="card"><header><h3>سجل الرواتب</h3></header><div class="table-wrap"><table class="tbl">
          <thead><tr><th>الشهر</th><th>تاريخ الصرف</th><th class="num">الأساسي</th><th class="num">حوافز</th><th class="num">خصومات</th>
            <th class="num">سلف مخصومة</th><th class="num">الصافي</th><th>مصدر الدفع</th><th>صرفه</th><th></th></tr></thead>
          <tbody>${e.payments.length
            ? e.payments.map((p) => html`<tr><td><b>${p.period}</b></td><td>${p.pay_date}</td><td class="num">${num(p.base_salary)}</td>
                <td class="num">${p.bonus ? num(p.bonus) : '—'}</td><td class="num">${p.deduction ? num(p.deduction) : '—'}</td>
                <td class="num">${p.advances_deducted ? html`<span class="text-danger">${num(p.advances_deducted)}</span>` : '—'}</td>
                <td class="num"><b>${num(p.net_paid)}</b></td><td>${PAYOUT_LABELS[p.method]}</td><td>${p.user_name}</td>
                <td><button class="icon-btn" data-del-pay="${p.id}" title="إلغاء الصرف">${icon('trash', 18)}</button></td></tr>`)
            : html`<tr><td colspan="10">${empty('لم يُصرف أي راتب بعد')}</td></tr>`}</tbody></table></div></div>

        <div class="card"><header><h3>السلف</h3></header><div class="table-wrap"><table class="tbl">
          <thead><tr><th>التاريخ</th><th class="num">المبلغ</th><th>مصدر الدفع</th><th>الحالة</th><th>ملاحظات</th><th>سجّلها</th><th></th></tr></thead>
          <tbody>${e.advances.length
            ? e.advances.map((a) => html`<tr class="${a.salary_payment_id ? 'muted-row' : ''}"><td>${dateOnly(a.advance_date)}</td>
                <td class="num"><b>${num(a.amount)}</b></td><td>${METHOD[a.method]}</td>
                <td>${a.salary_payment_id ? html`<span class="badge ok">خُصمت من راتب ${a.deducted_in}</span>` : html`<span class="badge warn">لم تُخصم</span>`}</td>
                <td>${a.notes || ''}</td><td>${a.user_name}</td>
                <td>${a.salary_payment_id || a.method === 'carry' ? '' : html`<button class="icon-btn" data-del-adv="${a.id}" title="حذف">${icon('trash', 18)}</button>`}</td></tr>`)
            : html`<tr><td colspan="7">${empty('لا توجد سلف')}</td></tr>`}</tbody></table></div></div>
      </div>`;

    $('#edit').addEventListener('click', () => employeeForm(e, render));
    $('#pay')?.addEventListener('click', () => payForm(e, null, render));
    $('#adv')?.addEventListener('click', () => advanceForm(e, render));
    $('#del')?.addEventListener('click', async () => {
      if (!(await confirmDialog(`حذف الموظف "${e.name}"؟`, { danger: true, okText: 'حذف' }))) return;
      busy(null, async () => {
        await DEL('/api/employees/' + e.id);
        toast('تم الحذف');
        location.hash = '#/salaries';
      });
    });
    $('#csv').addEventListener('click', () =>
      downloadCsv(`رواتب-${e.name}.csv`, ['النوع', 'الشهر/التاريخ', 'الأساسي', 'حوافز', 'خصومات', 'سلف مخصومة', 'المبلغ', 'مصدر الدفع'], [
        ...e.payments.map((p) => ['راتب', p.period, p.base_salary, p.bonus, p.deduction, p.advances_deducted, p.net_paid, PAYOUT_LABELS[p.method]]),
        ...e.advances.map((a) => ['سلفة', dateOnly(a.advance_date), '', '', '', '', a.amount, METHOD[a.method]]),
      ])
    );
  }

  root.addEventListener('click', async (ev) => {
    const dp = ev.target.closest('[data-del-pay]');
    const da = ev.target.closest('[data-del-adv]');
    if (dp) {
      const p = e.payments.find((x) => x.id === Number(dp.dataset.delPay));
      const msg = `إلغاء صرف راتب ${p.period} (${money(p.net_paid)})؟\nيُحذف من المصروفات، والسلف التي خُصمت منه تعود غير مخصومة.`;
      if (!(await confirmDialog(msg, { danger: true, okText: 'إلغاء الصرف' }))) return;
      busy(null, async () => {
        await DEL('/api/salary-payments/' + p.id);
        toast('تم إلغاء الصرف');
        render();
      });
    } else if (da) {
      const a = e.advances.find((x) => x.id === Number(da.dataset.delAdv));
      if (!(await confirmDialog(`حذف السلفة ${money(a.amount)}؟ تُحذف من المصروفات أيضاً.`, { danger: true, okText: 'حذف' }))) return;
      busy(null, async () => {
        await DEL('/api/salary-advances/' + a.id);
        toast('تم الحذف');
        render();
      });
    }
  });

  await render();
}
