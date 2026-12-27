import { GET, POST, PUT, html, $, busy, toast, formData, state, dateTime, num, qs, confirmDialog, offsetText, modal } from '../core.js';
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
        <header><h3>النسخ الاحتياطي</h3><button class="btn sm" id="restore">${icon('undo', 16)} استعادة من ملف</button>
          <button class="btn primary sm" id="backup-now">إنشاء نسخة الآن</button></header>
        <div class="card-pad">
          <p class="muted" style="margin-top:0">يقوم النظام بعمل نسخة احتياطية تلقائية عند التشغيل وكل 12 ساعة (يحتفظ بآخر 30 نسخة) في المجلد:</p>
          <p dir="ltr" style="text-align:left"><code id="bdir"></code></p>
          <div class="alert-box warn">مهم: انسخ ملف النسخة الاحتياطية بانتظام إلى فلاش USB أو جهاز آخر، حتى لا تفقد البيانات إذا تعطل الكمبيوتر.</div>
          <div class="table-wrap"><table class="tbl"><thead><tr><th>الملف</th><th>الحجم</th><th></th></tr></thead><tbody id="backups"></tbody></table></div>
        </div>
      </div>
      <form class="card" id="mk">
        <header><h3>نسبة الربح على الأدوية</h3></header>
        <div class="card-pad">
          <label class="field"><span>تقريب كل أسعار البيع لأعلى إلى أقرب</span>
            <div class="btn-row"><input name="price_round_to" type="number" min="0" step="1" value="${s.price_round_to ?? ''}" placeholder="بدون تقريب" style="flex:1">
              <button type="button" class="btn" id="round-save">حفظ التقريب</button></div>
            <small class="hint">مثال: 1000 تجعل 1,200 ← 2,000. يشمل الأسعار المحسوبة بالنسبة والمكتوبة يدوياً والمستوردة، للعلبة والشريط.
              فارغ = بدون تقريب. تغييره لا يعدّل الأسعار المحفوظة؛ يُطبَّق على كل سعر يُحفظ أو يُحسب بعده.</small></label>
          <p class="muted" style="margin-top:0">سعر البيع = سعر الشراء + النسبة، مقرّباً لأعلى حسب التقريب أعلاه. يُعاد حساب السعر تلقائياً كلما تغير سعر الشراء
            (استلام أمر شراء، إضافة مخزون، أو تعديل الدواء). يمكن إعطاء أي صنف نسبة خاصة به أو سعراً يدوياً من نموذج تعديل الدواء.</p>
          <label class="field"><span>النسبة العامة لكل الأدوية %</span>
            <input name="percent" type="number" min="0" max="1000" step="any" value="${s.default_markup_percent ?? ''}" placeholder="مثال: 25">
            <small class="hint">اتركها فارغة لإيقاف التسعير التلقائي — تبقى الأسعار الحالية كما هي.</small></label>
          <div class="btn-row"><button class="btn primary">حفظ النسبة وتحديث الأسعار</button></div>
          <h4 style="margin:16px 0 6px">آخر التغييرات</h4>
          <div class="table-wrap"><table class="tbl"><thead><tr><th>التاريخ</th><th>النسبة</th><th class="num">أسعار تغيرت</th><th>المستخدم</th><th></th></tr></thead>
            <tbody id="mk-hist"></tbody></table></div>
        </div>
      </form>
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
  $('#round-save').addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      state.settings = await PUT('/api/settings', { price_round_to: $('#mk').price_round_to.value });
      $('#mk').price_round_to.value = state.settings.price_round_to;
      toast(state.settings.price_round_to ? `تُقرَّب الأسعار لأعلى إلى أقرب ${num(state.settings.price_round_to)}` : 'تم إيقاف تقريب الأسعار');
    })
  );
  $('#mk').price_round_to.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); // Enter here saves the rounding, not the percentage form around it
    $('#round-save').click();
  });
  $('#mk').addEventListener('submit', (e) => {
    e.preventDefault();
    const percent = e.target.percent.value.trim();
    busy(e.submitter, async () => {
      let message;
      if (percent === '') {
        message = 'إيقاف التسعير التلقائي بالنسبة العامة؟\nتبقى الأسعار الحالية كما هي، والأصناف ذات النسبة الخاصة تبقى تُسعَّر بنسبتها.';
      } else {
        const p = await GET('/api/pricing/markup/preview' + qs({ percent }));
        const price = (c) => (c.pack_size > 1 ? [c.old_pack_price, c.pack_price] : [c.old_sell_price, c.sell_price]);
        const lines = p.changes.slice(0, 8).map((c) => `• ${c.name}: ${num(price(c)[0])} ← ${num(price(c)[1])}`);
        // Medicines priced by hand with a difference from the default percentage move with it, keeping the difference.
        const pct = (x) => num(Math.round(x * 100) / 100);
        const offLines = p.offset_changes.slice(0, 8).map((c) =>
          `• ${c.name} (${num(p.percent)}% ${offsetText(c.offset)} = ${pct(c.percent)}%): ${num(price(c)[0])} ← ${num(price(c)[1])}`);
        message = [
          `سيتغير سعر ${num(p.changed_plain)} صنف (من ${num(p.following)} صنف يتبع النسبة العامة) إلى سعر الشراء + ${num(p.percent)}%.`,
          ...lines,
          p.changed_plain > lines.length ? `... و${num(p.changed_plain - lines.length)} صنف آخر` : '',
          p.with_offset
            ? `\nأصناف كتبت سعرها يدوياً (${num(p.with_offset)} صنف): تبقى بنفس الفرق عن النسبة العامة، فيتغير سعر ${num(p.changed_offset)} منها` +
              ' (لا تقل النسبة عن 0%):'
            : '',
          ...offLines,
          p.changed_offset > offLines.length ? `... و${num(p.changed_offset - offLines.length)} صنف آخر` : '',
          p.no_cost ? `\n${num(p.no_cost)} صنف بدون سعر شراء — يبقى سعره كما هو.` : '',
          p.own_percent || p.manual ? `لا تتأثر: ${num(p.own_percent)} صنف بنسبة ثابتة خاصة، ${num(p.manual)} صنف بسعر يدوي ثابت.` : '',
          'تُؤخذ نسخة احتياطية قبل التغيير.',
        ].filter(Boolean).join('\n');
      }
      if (!(await confirmDialog(message, { okText: 'حفظ' }))) return;
      const r = await PUT('/api/pricing/markup', { percent });
      state.settings.default_markup_percent = r.percent == null ? '' : String(r.percent);
      toast(r.percent == null ? 'تم إيقاف التسعير التلقائي' : `تم حفظ النسبة ${num(r.percent)}% وتحديث سعر ${num(r.changed)} صنف`);
      loadMarkupHistory();
    });
  });

  const pctText = (p) => (p == null ? 'بدون' : `${num(p)}%`);
  async function loadMarkupHistory() {
    const rows = await GET('/api/pricing/batches');
    $('#mk-hist').innerHTML = rows.length
      ? rows.map((b) => html`<tr><td><small>${dateTime(b.created_at)}</small></td>
          <td>${b.note || `${pctText(b.old_percent)} ← ${pctText(b.new_percent)}`}</td><td class="num">${num(b.changed)}</td><td>${b.user_name || ''}</td>
          <td>${b.undone_at
            ? html`<small class="muted">تم التراجع ${dateTime(b.undone_at)}${b.undone_by_name ? ` (${b.undone_by_name})` : ''}</small>`
            : html`<button type="button" class="btn sm" data-undo="${b.id}">${icon('undo', 16)} تراجع</button>`}</td></tr>`).join('')
      : html`<tr><td colspan="5" class="muted">لا توجد تغييرات بعد</td></tr>`;
  }
  $('#mk-hist').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-undo]');
    if (!btn) return;
    const b = { id: btn.dataset.undo };
    busy(btn, async () => {
      const ok = await confirmDialog(
        'التراجع عن هذا التغيير؟\nترجع الأسعار التي غيّرها إلى ما كانت عليه، وترجع النسبة العامة السابقة.\n' +
          'الأصناف التي تغير سعرها مرة أخرى بعده (يدوياً أو باستلام مشتريات) لا تتأثر.\nتُؤخذ نسخة احتياطية قبل التراجع.',
        { okText: 'تراجع' }
      );
      if (!ok) return;
      const r = await POST(`/api/pricing/batches/${b.id}/undo`);
      if (r.percent_restored) {
        state.settings.default_markup_percent = r.percent == null ? '' : String(r.percent);
        $('#mk').percent.value = r.percent ?? '';
      }
      toast(`تم إرجاع سعر ${num(r.restored)} صنف` + (r.skipped ? ` — ${num(r.skipped)} صنف تغير سعره بعد ذلك فبقي كما هو` : ''));
      loadMarkupHistory();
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
  $('#restore').addEventListener('click', () => restoreDialog(loadBackups));
  await Promise.all([loadBackups(), loadMarkupHistory()]);
}

const RESTORE_WORD = 'استعادة';

// Replace all data with a backup file (.db) chosen on this device. The server saves the current data first.
function restoreDialog(onFailed) {
  modal({
    title: 'استعادة البيانات من نسخة احتياطية',
    body: html`<form id="restore-form">
      <label class="field"><span>ملف النسخة الاحتياطية (.db)</span><input type="file" name="file" accept=".db" required></label>
      <div class="alert-box danger" style="margin:12px 0">تُستبدل <b>كل</b> البيانات الحالية (الأدوية، المخزون، المبيعات، المستخدمون...) بما في الملف.
        تُحفظ نسخة من البيانات الحالية أولاً باسم ينتهي بـ <span dir="ltr">prerestore</span> في قائمة النسخ الاحتياطية، فيمكن الرجوع إليها باستعادتها.
        بعد الاستعادة يُسجَّل خروج جميع المستخدمين، ويدخلون بأسماء وكلمات المرور الموجودة في النسخة.</div>
      <label class="field"><span>اكتب كلمة <b>${RESTORE_WORD}</b> للتأكيد</span><input name="confirm" autocomplete="off" required></label>
      <button class="btn danger" type="submit">${icon('undo')} استعادة</button></form>`,
    onMount(r, close) {
      $('#restore-form', r).addEventListener('submit', (e) => {
        e.preventDefault();
        const file = e.target.file.files[0];
        const confirm = e.target.confirm.value.trim();
        busy(e.submitter, async () => {
          if (!file) throw new Error('اختر ملف النسخة الاحتياطية');
          if (confirm !== RESTORE_WORD) throw new Error(`اكتب كلمة "${RESTORE_WORD}" للتأكيد`);
          const res = await fetch('/api/backups/restore' + qs({ confirm }), {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            credentials: 'same-origin',
            body: file,
          });
          const data = await res.json().catch(() => null);
          if (!res.ok) {
            onFailed();
            throw new Error(data?.error || `خطأ (${res.status})`);
          }
          close();
          toast('تمت استعادة البيانات. سجّل الدخول من جديد.');
          // The session ended with the old data: reloading shows the login screen.
          setTimeout(() => location.reload(), 2500);
        });
      });
    },
  });
}
