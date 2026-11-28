import { GET, POST, PUT, html, $, busy, toast, formData, state, dateTime } from '../core.js';
import { setHeader, NAV, hiddenPages } from '../main.js';
import { printReceipt } from '../receipt.js';
import { icon } from '../icons.js';

export default async function settings(root) {
  setHeader('الإعدادات والنسخ الاحتياطي');
  const s = await GET('/api/settings');
  state.settings = s;
  const hidden = hiddenPages();
  root.innerHTML = html`
    <div class="cards c2">
      <form class="card" id="sf">
        <header><h3>بيانات الصيدلية والفاتورة</h3></header>
        <div class="card-pad">
          <label class="field"><span>اسم الصيدلية</span><input name="pharmacy_name" value="${s.pharmacy_name || ''}" required></label>
          <label class="field"><span>العنوان</span><input name="pharmacy_address" value="${s.pharmacy_address || ''}"></label>
          <div class="grid c2">
            <label class="field"><span>الهاتف</span><input name="pharmacy_phone" dir="ltr" value="${s.pharmacy_phone || ''}"></label>
            <label class="field"><span>الرقم الضريبي (اختياري)</span><input name="tax_number" dir="ltr" value="${s.tax_number || ''}"></label>
            <label class="field"><span>رمز العملة</span><input name="currency" value="${s.currency || 'ج.س'}"></label>
            <label class="field"><span>عرض ورق الطابعة الحرارية</span><select name="receipt_width_mm">
              <option value="80" ${s.receipt_width_mm === '80' ? 'selected' : ''}>80 مم</option>
              <option value="58" ${s.receipt_width_mm === '58' ? 'selected' : ''}>58 مم</option></select></label>
            <label class="field"><span>التنبيه قبل انتهاء الصلاحية بـ (يوم)</span><input name="expiry_alert_days" type="number" min="1" value="${s.expiry_alert_days || 90}"></label>
            <label class="field"><span>تنبيه عاجل منبثق قبل انتهاء الصلاحية بـ (يوم)</span><input name="critical_expiry_days" type="number" min="1" value="${s.critical_expiry_days || 7}"></label>
          </div>
          <label class="field"><span>رسالة أسفل الفاتورة</span><input name="receipt_footer" value="${s.receipt_footer || ''}"></label>
          <div class="btn-row"><button class="btn primary">حفظ الإعدادات</button><button type="button" class="btn" id="test-print">${icon('print')} طباعة فاتورة تجريبية</button></div>
        </div>
      </form>
      <div class="card">
        <header><h3>النسخ الاحتياطي</h3><button class="btn primary sm" id="backup-now">إنشاء نسخة الآن</button></header>
        <div class="card-pad">
          <p class="muted" style="margin-top:0">يقوم النظام بعمل نسخة احتياطية تلقائية عند التشغيل وكل 12 ساعة (يحتفظ بآخر 30 نسخة) في المجلد:</p>
          <p dir="ltr" style="text-align:left"><code id="bdir"></code></p>
          <div class="alert-box warn">مهم: انسخ ملف النسخة الاحتياطية بانتظام إلى فلاش USB أو جهاز آخر، حتى لا تفقد البيانات إذا تعطل الكمبيوتر.</div>
          <div class="table-wrap"><table class="tbl"><thead><tr><th>الملف</th><th>الحجم</th><th></th></tr></thead><tbody id="backups"></tbody></table></div>
        </div>
      </div>
      <form class="card" id="pf">
        <header><h3>صفحات الصيدلي في القائمة الجانبية</h3></header>
        <div class="card-pad">
          <p class="muted" style="margin-top:0">اختر الصفحات التي تظهر للصيدلي. الصفحات غير المحددة تختفي من قائمته ولا يمكنه فتحها.</p>
          <div class="grid c2">
            ${NAV.filter((n) => !n.admin).map((n) => html`<label class="check"><input type="checkbox" name="page" value="${n.id}"
              ${hidden.has(n.id) ? '' : 'checked'}> ${icon(n.icon, 18)} ${n.label}</label>`)}
          </div>
          <div class="btn-row"><button class="btn primary">حفظ صفحات الصيدلي</button></div>
        </div>
      </form>
    </div>`;

  async function loadBackups() {
    const b = await GET('/api/backups');
    $('#bdir').textContent = b.dir;
    $('#backups').innerHTML = b.backups.length
      ? b.backups.slice(0, 15).map((x) => html`<tr><td dir="ltr" style="text-align:right"><small>${x.name}</small></td><td>${(x.size / 1024).toFixed(0)} KB</td>
          <td><a class="btn sm" href="/api/backups/${encodeURIComponent(x.name)}" download>${icon('download', 16)} تنزيل</a></td></tr>`).join('')
      : html`<tr><td colspan="3" class="muted">لا توجد نسخ بعد</td></tr>`;
  }

  $('#sf').addEventListener('submit', (e) => {
    e.preventDefault();
    busy(e.submitter, async () => {
      state.settings = await PUT('/api/settings', formData(e.target));
      toast('تم حفظ الإعدادات');
      document.querySelector('.brand b').textContent = state.settings.pharmacy_name;
    });
  });
  $('#pf').addEventListener('submit', (e) => {
    e.preventDefault();
    const hide = [...e.target.querySelectorAll('[name=page]')].filter((c) => !c.checked).map((c) => c.value);
    busy(e.submitter, async () => {
      state.settings = await PUT('/api/settings', { pharmacist_hidden_pages: hide });
      toast('تم حفظ صفحات الصيدلي');
    });
  });
  $('#test-print').addEventListener('click', () =>
    printReceipt({
      invoice_no: '000000', created_at: new Date().toISOString(), user_name: state.user.full_name, customer_name: 'عميل تجريبي',
      status: 'completed', subtotal: 4500, discount: 500, total: 4000, paid: 5000, change_due: 1000, payment_method: 'cash',
      items: [{ name: 'بنادول 500 ملغ', quantity: 2, unit_price: 1500, line_total: 3000 }, { name: 'فيتامين سي', quantity: 1, unit_price: 1500, line_total: 1500 }],
    })
  );
  $('#backup-now').addEventListener('click', (e) =>
    busy(e.target, async () => {
      const r = await POST('/api/backups');
      toast('تم إنشاء النسخة: ' + r.name);
      loadBackups();
    })
  );
  await loadBackups();
}
