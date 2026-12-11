// Owners' debts (مديونية), admin only: every amount an admin took from the pharmacy (from the till drawer or by
// Bankak) and every repayment, with what each one still owes. Not an expense: profit is unchanged.
import {
  GET, POST, PUT, DEL, html, $, num, moneyH, modal, busy, toast, formData, today, empty, qs, showError, confirmDialog,
  downloadCsv, dateTime,
} from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';
import { icon } from '../icons.js';

const KIND = { withdrawal: 'سحب', repayment: 'سداد' };
const METHOD = { drawer: 'من درج الكاشير', bank: 'تحويل بنكك' };
const REPAY_METHOD = { drawer: 'نقداً إلى درج الكاشير', bank: 'تحويل بنكك' };

const sourceText = (r) =>
  r.method === 'drawer'
    ? `${r.kind === 'repayment' ? 'إلى الدرج' : 'من الدرج'}${r.shift_id ? ` (وردية ${r.shift_id}${r.at_close ? '، عند الإغلاق' : ''})` : ''}`
    : `بنكك${r.bank_ref ? ` — ${r.bank_ref}` : ''}`;

/** New entry (kind + owner preset) or edit of an existing row. */
function entryForm({ data, kind, ownerId, row, onSaved }) {
  const editing = !!row;
  kind = row?.kind || kind;
  const locked = !!row?.locked;
  const methods = kind === 'repayment' ? REPAY_METHOD : METHOD;
  const owners = data.owners.filter((o) => o.active || o.id === row?.owner_id || o.id === ownerId);
  const balanceOf = (id) => data.owners.find((o) => o.id === Number(id))?.balance || 0;
  modal({
    title: editing ? `تعديل ${KIND[kind]}` : kind === 'repayment' ? 'سداد مديونية' : 'سحب جديد (مديونية)',
    body: html`<form id="df"><div class="grid c2">
      <label class="field"><span>الشخص *</span><select name="owner_id" required>
        <option value="">— اختر —</option>
        ${owners.map((o) => html`<option value="${o.id}" ${o.id === (row?.owner_id ?? ownerId) ? 'selected' : ''}>${o.full_name}</option>`)}</select></label>
      <label class="field"><span>المبلغ *</span><input name="amount" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required
        value="${row ? row.amount : ''}" ${locked ? 'disabled' : ''}></label>
      <label class="field"><span>${kind === 'repayment' ? 'طريقة السداد' : 'المصدر'} *</span><select name="method" ${locked ? 'disabled' : ''}>
        ${Object.entries(methods).map(([k, l]) => html`<option value="${k}" ${k === (row?.method || 'drawer') ? 'selected' : ''}>${l}</option>`)}</select></label>
      <label class="field bank-only"><span>التاريخ</span><input name="entry_date" type="date" value="${row?.entry_date || today()}" max="${today()}" ${locked ? 'disabled' : ''}></label>
      <label class="field bank-only span-2"><span>رقم عملية بنكك</span><input name="bank_ref" maxlength="200" value="${row?.bank_ref || ''}" placeholder="آخر 4 أرقام أو الرقم كاملاً" ${locked ? 'disabled' : ''}></label>
      <label class="field span-2"><span>ملاحظات</span><input name="note" maxlength="300" value="${row?.note || ''}" placeholder="مثال: لمصاريف المنزل"></label></div>
      <p class="muted" id="balance-hint" style="margin-top:0"></p>
      ${locked
        ? html`<p class="alert-box">هذا المبلغ محسوب ضمن وردية مغلقة (رقم ${row.shift_id})، لذلك لا يمكن تغيير المبلغ أو المصدر. يمكن تغيير الشخص والملاحظات.</p>`
        : html`<p class="muted drawer-only"><small>${kind === 'repayment'
          ? 'المبلغ المسدَّد نقداً يُضاف إلى الدرج في الوردية المفتوحة الآن، ويُسجَّل بتاريخ اليوم.'
          : 'المبلغ المسحوب من الدرج يُخصم من النقد المتوقع في الوردية المفتوحة الآن، ويُسجَّل بتاريخ اليوم.'}
          ${data.shift_open ? '' : html` <b class="text-danger">لا توجد وردية مفتوحة: افتح الوردية أولاً أو اختر تحويل بنكك.</b>`}</small></p>`}
      <button class="btn primary">حفظ</button></form>`,
    onMount(r, close) {
      const form = $('#df', r);
      const sync = () => {
        const bank = form.method.value === 'bank';
        r.querySelectorAll('.bank-only').forEach((el) => el.classList.toggle('hidden', !bank));
        r.querySelectorAll('.drawer-only').forEach((el) => el.classList.toggle('hidden', bank));
        const id = form.owner_id.value;
        // When editing, the balance shown is without this entry.
        let bal = id ? balanceOf(id) : 0;
        if (row && Number(id) === row.owner_id) bal += row.kind === 'withdrawal' ? -row.amount : row.amount;
        $('#balance-hint', r).textContent = id ? `عليه الآن${row ? ' (بدون هذا القيد)' : ''}: ${num(bal)}` : '';
      };
      form.addEventListener('change', sync);
      sync();
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        busy(e.submitter, async () => {
          const body = formData(form);
          const res = editing ? await PUT('/api/owner-debts/' + row.id, body) : await POST('/api/owner-debts', { ...body, kind });
          toast(`تم الحفظ — المتبقي عليه ${num(res.balance)}`);
          close();
          onSaved();
        });
      });
    },
  });
}

export default async function debts(root) {
  setHeader('المديونية', html`<button class="btn primary" id="add">${icon('plus')} سحب جديد</button>
    <button class="btn" id="repay">سداد</button>
    <button class="btn" id="csv">${icon('download')} تصدير</button>`);
  let data = { owners: [], rows: [], summary: {} };
  root.innerHTML = html`
    <p class="muted" style="margin-top:0"><small>كل مبلغ يأخذه المدير أو المالك من الصيدلية (من درج الكاشير أو بتحويل بنكك) يُسجَّل هنا ديناً عليه حتى يُسدِّده.
      لا يُحسب من المصروفات ولا يؤثر على الربح.</small></p>
    <div id="owners"></div>
    <div class="toolbar">
      <label>من <input type="date" id="from" value="${today().slice(0, 8) + '01'}"></label>
      <label>إلى <input type="date" id="to" value="${today()}"></label>
      <label>الشخص <select id="who"><option value="">الكل</option></select></label>
    </div>
    <div id="out"></div>`;

  async function load() {
    try {
      data = await GET('/api/owner-debts' + qs({ from: $('#from').value, to: $('#to').value, owner_id: $('#who').value }));
    } catch (err) {
      return showError(err);
    }
    const who = $('#who');
    const picked = who.value;
    who.innerHTML = html`<option value="">الكل</option>${data.owners.map((o) => html`<option value="${o.id}">${o.full_name}</option>`)}`;
    who.value = picked;

    $('#owners').innerHTML = html`<div class="stats">
      ${statCard('إجمالي المديونية الآن', moneyH(data.summary.balance), { tone: data.summary.balance > 0 ? 'warn' : 'ok' })}
      ${data.owners.map((o) => html`<div class="stat ${o.balance > 0 ? 'warn' : ''}">
        <div class="stat-label">${o.full_name}${o.active ? '' : ' (موقوف)'}</div>
        <div class="stat-value">${moneyH(o.balance)}</div>
        <div class="stat-sub">سحب ${num(o.withdrawn)} · سداد ${num(o.repaid)}</div>
        <div class="btn-row" style="margin-top:8px">
          <button class="btn sm" data-new="withdrawal" data-owner="${o.id}" ${o.active ? '' : 'disabled'}>سحب</button>
          <button class="btn sm" data-new="repayment" data-owner="${o.id}" ${o.balance > 0 ? '' : 'disabled'}>سداد</button>
        </div></div>`)}
    </div>`;

    const s = data.summary;
    $('#out').innerHTML = html`
      <div class="card"><div class="table-wrap"><table class="tbl">
        <thead><tr><th>التاريخ</th><th>الشخص</th><th>النوع</th><th>المصدر</th><th>ملاحظات</th><th>سجّله</th><th class="num">المبلغ</th><th></th></tr></thead>
        <tbody>${data.rows.length
          ? data.rows.map((r) => html`<tr>
              <td>${r.entry_date}<br><small class="muted">${dateTime(r.created_at).slice(11)}</small></td>
              <td><b>${r.owner_name}</b></td>
              <td><span class="badge ${r.kind === 'withdrawal' ? 'danger' : 'ok'}">${KIND[r.kind]}</span></td>
              <td>${sourceText(r)}</td>
              <td>${r.note || ''}${r.updated_at ? html`<br><small class="muted">عُدِّل ${dateTime(r.updated_at)}${r.updated_by_name ? ` — ${r.updated_by_name}` : ''}</small>` : ''}</td>
              <td>${r.user_name}</td>
              <td class="num"><b class="${r.kind === 'withdrawal' ? 'text-danger' : 'text-ok'}">${num(r.amount)}</b></td>
              <td style="white-space:nowrap"><button class="icon-btn" data-edit="${r.id}" title="تعديل">${icon('edit', 18)}</button>
                ${r.locked && !r.at_close ? '' : html`<button class="icon-btn" data-del="${r.id}" title="حذف">${icon('trash', 18)}</button>`}</td></tr>`)
          : html`<tr><td colspan="8">${empty('لا توجد قيود في هذه الفترة')}</td></tr>`}</tbody>
        ${data.rows.length ? html`<tfoot>
          <tr><td colspan="6">مجموع السحب في الفترة</td><td class="num text-danger">${num(s.withdrawn)}</td><td></td></tr>
          <tr><td colspan="6">مجموع السداد في الفترة</td><td class="num text-ok">${num(s.repaid)}</td><td></td></tr></tfoot>` : ''}
      </table></div></div>`;
  }

  const open = (kind, ownerId = Number($('#who').value) || null) => entryForm({ data, kind, ownerId, onSaved: load });

  root.addEventListener('change', (e) => ['from', 'to', 'who'].includes(e.target.id) && load());
  root.addEventListener('click', async (e) => {
    const nb = e.target.closest('[data-new]');
    if (nb) return open(nb.dataset.new, Number(nb.dataset.owner));
    const eb = e.target.closest('[data-edit]');
    if (eb) return entryForm({ data, row: data.rows.find((x) => x.id === Number(eb.dataset.edit)), onSaved: load });
    const db = e.target.closest('[data-del]');
    if (!db) return;
    const r = data.rows.find((x) => x.id === Number(db.dataset.del));
    const extra = r.at_close ? '\nسيبقى المبلغ مسجلاً في الوردية كمبلغ أُخذ من الدرج، لكنه لن يُحسب ديناً على أحد.' : '';
    if (!(await confirmDialog(`حذف ${KIND[r.kind]} ${r.owner_name} بمبلغ ${num(r.amount)}؟${extra}`, { danger: true, okText: 'حذف' }))) return;
    busy(null, async () => {
      await DEL('/api/owner-debts/' + r.id);
      toast('تم الحذف');
      load();
    });
  });
  $('#add').addEventListener('click', () => open('withdrawal'));
  $('#repay').addEventListener('click', () => open('repayment'));
  $('#csv').addEventListener('click', () =>
    downloadCsv(`المديونية-${data.from}-${data.to}.csv`, ['التاريخ', 'الشخص', 'النوع', 'المصدر', 'ملاحظات', 'سجّله', 'المبلغ'],
      data.rows.map((r) => [r.entry_date, r.owner_name, KIND[r.kind], sourceText(r), r.note, r.user_name, r.amount]))
  );
  await load();
}
