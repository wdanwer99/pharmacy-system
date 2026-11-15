import { POST, html, $, busy, toast, formData, showError, state, ROLE_LABELS } from '../core.js';
import { setHeader } from '../main.js';

export default async function account(root) {
  setHeader('حسابي');
  root.innerHTML = html`
    <form class="card card-pad" id="pf" style="max-width:460px">
      <p><b>${state.user.full_name}</b> — <span dir="ltr">${state.user.username}</span> (${ROLE_LABELS[state.user.role]})</p>
      <h3 style="margin:10px 0">تغيير كلمة المرور</h3>
      <label class="field"><span>كلمة المرور الحالية</span><input name="current_password" type="password" required dir="ltr"></label>
      <label class="field"><span>كلمة المرور الجديدة</span><input name="new_password" type="password" minlength="6" required dir="ltr"></label>
      <label class="field"><span>تأكيد كلمة المرور الجديدة</span><input name="confirm" type="password" minlength="6" required dir="ltr"></label>
      <button class="btn primary">حفظ</button>
    </form>`;
  $('#pf').addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (d.new_password !== d.confirm) return showError(new Error('كلمتا المرور غير متطابقتين'));
    busy(e.submitter, async () => {
      await POST('/api/me/password', d);
      toast('تم تغيير كلمة المرور');
      e.target.reset();
    });
  });
}
