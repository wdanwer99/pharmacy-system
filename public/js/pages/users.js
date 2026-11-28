import { GET, POST, PUT, html, $, modal, busy, toast, formData, ROLE_LABELS, dateOnly, state } from '../core.js';
import { setHeader } from '../main.js';
import { icon } from '../icons.js';

function userForm(u, onSaved) {
  modal({
    title: u ? `تعديل المستخدم: ${u.username}` : 'مستخدم جديد',
    body: html`<form id="uf">
      ${u ? '' : html`<label class="field"><span>اسم المستخدم (بالإنجليزية) *</span><input name="username" dir="ltr" required pattern="[A-Za-z0-9_.\\-]+"></label>`}
      <label class="field"><span>الاسم الكامل *</span><input name="full_name" required value="${u?.full_name || ''}"></label>
      <label class="field"><span>الصلاحية</span><select name="role">
        <option value="pharmacist" ${u?.role === 'pharmacist' ? 'selected' : ''}>صيدلي — البيع، المخزون، الوصفات، العملاء، المشتريات</option>
        <option value="admin" ${u?.role === 'admin' ? 'selected' : ''}>مدير — كل الصلاحيات + التقارير والأرباح والمستخدمين والإعدادات</option></select></label>
      <label class="field"><span>${u ? 'كلمة مرور جديدة (اتركها فارغة لعدم التغيير)' : 'كلمة المرور *'}</span>
        <input name="password" type="password" dir="ltr" minlength="6" ${u ? '' : 'required'}></label>
      <label class="check" id="price-perm" style="align-items:flex-start"><input type="checkbox" name="can_edit_sale_price" ${u?.can_edit_sale_price ? 'checked' : ''}>
        <span><b>يستطيع تعديل سعر البيع في نقطة البيع</b> — لهذه الفاتورة فقط، ولا يقل عن سعر الشراء. يُكتب السعر المعدّل في ملاحظات الفاتورة.</span></label>
      ${u ? html`<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''} ${u.id === state.user.id ? 'disabled' : ''}> الحساب مفعل</label>` : ''}
      <p class="muted"><small>سيُطلب من المستخدم تغيير كلمة المرور عند أول دخول.</small></p>
      <button class="btn primary">حفظ</button></form>`,
    onMount(r, close) {
      // The price permission is for pharmacists; an admin can always change prices.
      const role = $('[name=role]', r);
      const syncPerm = () => {
        const pharmacist = role.value === 'pharmacist';
        $('#price-perm', r).classList.toggle('hidden', !pharmacist);
        $('[name=can_edit_sale_price]', r).disabled = !pharmacist;
      };
      role.addEventListener('change', syncPerm);
      syncPerm();
      $('#uf', r).addEventListener('submit', (e) => {
        e.preventDefault();
        const d = formData(e.target);
        if (d.can_edit_sale_price === undefined) d.can_edit_sale_price = false;
        if (u && u.id === state.user.id) d.active = true;
        busy(e.submitter, async () => {
          u ? await PUT('/api/users/' + u.id, d) : await POST('/api/users', d);
          toast('تم الحفظ');
          close();
          onSaved();
        });
      });
    },
  });
}

export default async function users(root) {
  setHeader('المستخدمون', html`<button class="btn primary" id="add">${icon('plus')} مستخدم جديد</button>`);
  let rows = [];
  async function load() {
    rows = await GET('/api/users');
    root.innerHTML = html`<div class="card"><div class="table-wrap"><table class="tbl">
      <thead><tr><th>الاسم</th><th>اسم المستخدم</th><th>الصلاحية</th><th>الحالة</th><th>تاريخ الإنشاء</th><th></th></tr></thead>
      <tbody>${rows.map((u) => html`<tr class="${u.active ? '' : 'muted-row'}"><td><b>${u.full_name}</b>${u.id === state.user.id ? html` <span class="badge info">أنت</span>` : ''}</td>
        <td dir="ltr" style="text-align:right">${u.username}</td><td>${ROLE_LABELS[u.role]}${u.role === 'pharmacist' && u.can_edit_sale_price ? html` <span class="badge warn">يعدّل سعر البيع</span>` : ''}</td>
        <td>${u.active ? html`<span class="badge ok">مفعل</span>` : html`<span class="badge">معطل</span>`}</td><td>${dateOnly(u.created_at)}</td>
        <td><button class="btn sm" data-edit="${u.id}">تعديل</button></td></tr>`)}</tbody></table></div></div>`;
  }
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-edit]');
    if (b) userForm(rows.find((u) => u.id === Number(b.dataset.edit)), load);
  });
  $('#add').addEventListener('click', () => userForm(null, load));
  await load();
}
