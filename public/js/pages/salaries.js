// Salaries (admin): staff list, advances given before payday, and paying a month's salary.
// Open advances are subtracted from the salary automatically; what is paid is also recorded as an expense.
import {
  GET, POST, PUT, html, $, num, money, moneyH, modal, busy, toast, formData, today, empty, showError, downloadCsv,
  PAYOUT_LABELS,
} from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';
import { icon } from '../icons.js';

const thisMonth = () => today().slice(0, 7);
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

const methodSelect = () => html`<select name="method">
  ${Object.entries(PAYOUT_LABELS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select>`;

/** Hide the date box when paying from the drawer (that money always leaves today, from the open shift). */
function syncDrawerDate(r) {
  const sync = () => {
    const drawer = $('[name=method]', r).value === 'drawer';
    $('[data-date]', r).classList.toggle('hidden', drawer);
    $('[data-drawer-hint]', r).classList.toggle('hidden', !drawer);
  };
  $('[name=method]', r).addEventListener('change', sync);
  sync();
}

const drawerHint = html`<p class="muted hidden" data-drawer-hint><small>الدفع من درج الكاشير يُخصم من الوردية المفتوحة الآن ويُسجَّل بتاريخ اليوم.</small></p>`;

/** Add or edit an employee. */
export async function employeeForm(emp, onSaved) {
  const e = emp || { active: 1 };
  let users;
  try {
    users = (await GET('/api/users')).filter((u) => (u.role === 'pharmacist' && u.active) || u.id === e.user_id);
  } catch (err) {
    return showError(err);
  }
  modal({
    title: emp ? `تعديل: ${emp.name}` : 'موظف جديد',
    body: html`<form id="emp"><div class="grid c2">
      <label class="field"><span>الاسم *</span><input name="name" required maxlength="100" value="${e.name || ''}"></label>
      <label class="field"><span>الوظيفة</span><input name="job_title" maxlength="100" placeholder="مثال: صيدلي" value="${e.job_title || ''}"></label>
      <label class="field"><span>الراتب الأساسي الشهري *</span><input name="base_salary" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required value="${e.base_salary ?? ''}"></label>
      <label class="field"><span>الهاتف</span><input name="phone" dir="ltr" maxlength="30" value="${e.phone || ''}"></label>
      <label class="field"><span>تاريخ التعيين</span><input name="hired_at" type="date" value="${e.hired_at || ''}"></label>
      ${emp ? html`<label class="field"><span>الحالة</span><select name="active">
        <option value="1" ${e.active ? 'selected' : ''}>يعمل</option><option value="0" ${e.active ? '' : 'selected'}>موقوف</option></select></label>` : ''}
      <label class="field span-2"><span>حساب الدخول (ليسجّل ما يأخذه من الدرج في ورديته)</span><select name="user_id">
        <option value="">— بدون حساب —</option>
        ${users.map((u) => html`<option value="${u.id}" ${u.id === e.user_id ? 'selected' : ''}>${u.full_name} (${u.username})</option>`)}</select></label>
      <label class="field span-2"><span>ملاحظات</span><input name="notes" maxlength="500" value="${e.notes || ''}"></label></div>
      <button class="btn primary">حفظ</button></form>`,
    onMount(r, close) {
      $('#emp', r).addEventListener('submit', (ev) => {
        ev.preventDefault();
        busy(ev.submitter, async () => {
          const saved = emp ? await PUT('/api/employees/' + emp.id, formData(ev.target)) : await POST('/api/employees', formData(ev.target));
          toast('تم الحفظ');
          close();
          onSaved(saved);
        });
      });
    },
  });
}

/** Give an employee an advance on the salary. */
export function advanceForm(emp, onSaved) {
  modal({
    title: `سلفة: ${emp.name}`,
    body: html`<form id="adv">
      <p>سلف لم تُخصم بعد: <b>${money(emp.open_advances)}</b> — الراتب الأساسي: <b>${money(emp.base_salary)}</b></p>
      <div class="grid c2">
        <label class="field"><span>المبلغ *</span><input name="amount" type="text" inputmode="decimal" autocomplete="off" data-money min="0.01" required></label>
        <label class="field"><span>مصدر الدفع *</span>${methodSelect()}</label>
        <label class="field" data-date><span>التاريخ</span><input name="advance_date" type="date" value="${today()}" max="${today()}"></label>
        <label class="field"><span>ملاحظات</span><input name="notes" maxlength="300"></label>
      </div>
      <p id="over" class="text-danger hidden"><small>مجموع السلف سيتجاوز الراتب الأساسي؛ الباقي يُرحَّل للشهر التالي.</small></p>
      ${drawerHint}
      <p class="muted"><small>تُخصم السلفة تلقائياً من الراتب القادم، وتُسجَّل الآن ضمن المصروفات (رواتب وأجور).</small></p>
      <button class="btn primary">حفظ السلفة</button></form>`,
    onMount(r, close) {
      syncDrawerDate(r);
      const amount = $('[name=amount]', r);
      amount.addEventListener('input', () =>
        $('#over', r).classList.toggle('hidden', emp.open_advances + (Number(amount.value) || 0) <= emp.base_salary)
      );
      $('#adv', r).addEventListener('submit', (ev) => {
        ev.preventDefault();
        busy(ev.submitter, async () => {
          await POST(`/api/employees/${emp.id}/advances`, formData(ev.target));
          toast('تم تسجيل السلفة');
          close();
          onSaved();
        });
      });
    },
  });
}

/** Pay one month's salary: base + bonus − deductions − open advances. */
export function payForm(emp, period, onSaved) {
  modal({
    title: `صرف راتب: ${emp.name}`,
    body: html`<form id="pay"><div class="grid c2">
      <label class="field"><span>عن شهر *</span><input name="period" type="month" required value="${period || thisMonth()}"></label>
      <label class="field"><span>الراتب الأساسي</span><input name="base_salary" type="text" inputmode="decimal" autocomplete="off" data-money min="0" value="${emp.base_salary}"></label>
      <label class="field"><span>حوافز / إضافي</span><input name="bonus" type="text" inputmode="decimal" autocomplete="off" data-money min="0" placeholder="0"></label>
      <label class="field"><span>خصومات أخرى (غياب...)</span><input name="deduction" type="text" inputmode="decimal" autocomplete="off" data-money min="0" placeholder="0"></label>
      <label class="field"><span>مصدر الدفع *</span>${methodSelect()}</label>
      <label class="field" data-date><span>تاريخ الصرف</span><input name="pay_date" type="date" value="${today()}" max="${today()}"></label>
      <label class="field span-2"><span>ملاحظات</span><input name="notes" maxlength="300"></label></div>
      <div class="card card-pad" id="sum" style="margin:10px 0"></div>
      ${drawerHint}
      <button class="btn primary">صرف الراتب</button></form>`,
    onMount(r, close) {
      syncDrawerDate(r);
      const f = $('#pay', r).elements;
      const update = () => {
        const gross = round2((Number(f.base_salary.value) || 0) + (Number(f.bonus.value) || 0) - (Number(f.deduction.value) || 0));
        const taken = Math.max(0, Math.min(emp.open_advances, gross));
        const carried = round2(emp.open_advances - taken);
        $('#sum', r).innerHTML = html`<dl class="kv">
          <dt>الراتب بعد الحوافز والخصومات</dt><dd class="${gross < 0 ? 'text-danger' : ''}">${money(gross)}</dd>
          <dt>السلف المخصومة</dt><dd class="${taken > 0 ? 'text-danger' : ''}">− ${money(taken)}</dd>
          <dt>الصافي المدفوع</dt><dd class="text-ok" style="font-size:1.2em">${money(Math.max(0, gross - taken))}</dd>
          ${carried > 0 ? html`<dt>يُرحَّل للشهر القادم</dt><dd class="text-danger">${money(carried)}</dd>` : ''}</dl>`;
      };
      $('#pay', r).addEventListener('input', update);
      update();
      $('#pay', r).addEventListener('submit', (ev) => {
        ev.preventDefault();
        busy(ev.submitter, async () => {
          const s = await POST(`/api/employees/${emp.id}/salaries`, formData(ev.target));
          toast(`تم صرف ${money(s.net_paid)}`);
          close();
          onSaved();
        });
      });
    },
  });
}

export default async function salaries(root) {
  setHeader('الرواتب والسلف', html`<button class="btn primary" id="add">${icon('plus')} موظف جديد</button>
    <button class="btn" id="csv">${icon('download')} تصدير</button>`);
  let data = { rows: [], totals: {} };
  root.innerHTML = html`
    <div class="toolbar"><label>الشهر <input type="month" id="period" value="${thisMonth()}"></label></div>
    <div id="out"></div>`;

  async function load() {
    try {
      data = await GET('/api/employees?period=' + ($('#period').value || thisMonth()));
    } catch (err) {
      return showError(err);
    }
    const t = data.totals;
    $('#out').innerHTML = html`
      <div class="stats">
        ${statCard('الرواتب الشهرية', moneyH(t.payroll), { sub: `${data.rows.filter((r) => r.active).length} موظف` })}
        ${statCard('صُرف لهذا الشهر', moneyH(t.paid), { tone: 'ok' })}
        ${statCard('لم يُصرف بعد', String(t.unpaid), { tone: t.unpaid ? 'warn' : '', sub: 'موظف' })}
        ${statCard('سلف لم تُخصم', moneyH(t.open_advances), { tone: t.open_advances > 0 ? 'warn' : '' })}
      </div>
      <div class="card"><div class="table-wrap"><table class="tbl">
        <thead><tr><th>الموظف</th><th>الوظيفة</th><th class="num">الراتب الأساسي</th><th class="num">سلف لم تُخصم</th>
          <th>راتب ${data.period}</th><th></th></tr></thead>
        <tbody>${data.rows.length
          ? data.rows.map((e) => html`<tr class="clickable ${e.active ? '' : 'muted-row'}" data-open="${e.id}">
              <td><b>${e.name}</b>${e.active ? '' : html` <span class="badge">موقوف</span>`}</td><td>${e.job_title || ''}</td>
              <td class="num">${num(e.base_salary)}</td>
              <td class="num">${e.open_advances > 0 ? html`<span class="text-danger">${num(e.open_advances)}</span>` : '—'}</td>
              <td>${e.payment_id
                ? html`<span class="badge ok">صُرف ${num(e.net_paid)}</span> <small class="muted">${e.pay_date}</small>`
                : e.active ? html`<span class="badge warn">لم يُصرف</span>` : '—'}</td>
              <td class="btn-row">${e.active ? html`
                <button class="btn sm" data-adv="${e.id}">سلفة</button>
                ${e.payment_id ? '' : html`<button class="btn sm primary" data-pay="${e.id}">صرف الراتب</button>`}` : ''}</td></tr>`)
          : html`<tr><td colspan="6">${empty('لا يوجد موظفون بعد — أضف أول موظف')}</td></tr>`}</tbody>
      </table></div></div>`;
  }

  root.addEventListener('change', (e) => e.target.id === 'period' && load());
  root.addEventListener('click', (e) => {
    const find = (id) => data.rows.find((x) => x.id === Number(id));
    const adv = e.target.closest('[data-adv]');
    const pay = e.target.closest('[data-pay]');
    if (adv) return advanceForm(find(adv.dataset.adv), load);
    if (pay) return payForm(find(pay.dataset.pay), data.period, load);
    const row = e.target.closest('[data-open]');
    if (row) location.hash = '#/salaries/' + row.dataset.open;
  });
  $('#add').addEventListener('click', () => employeeForm(null, (emp) => (location.hash = '#/salaries/' + emp.id)));
  $('#csv').addEventListener('click', () =>
    downloadCsv(`الرواتب-${data.period}.csv`, ['الموظف', 'الوظيفة', 'الراتب الأساسي', 'سلف لم تُخصم', `صافي راتب ${data.period}`, 'تاريخ الصرف'],
      data.rows.map((e) => [e.name, e.job_title, e.base_salary, e.open_advances, e.net_paid ?? '', e.pay_date ?? '']))
  );
  await load();
}
