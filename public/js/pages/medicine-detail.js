// One medicine: details, stock batches, adjustments, movement history.
import {
  GET, POST, PUT, html, $, num, moneyH, modal, formData, busy, toast, confirmDialog, isAdmin,
  expiryBadge, dateTime, today, empty,
} from '../core.js';
import { setHeader } from '../main.js';
import { openMedicineForm } from './medicines.js';
import { icon } from '../icons.js';

export default async function medicineDetail(root, [id]) {
  async function render() {
    const m = await GET('/api/medicines/' + id);
    setHeader(m.name, html`
      ${isAdmin() ? html`<button class="btn primary" id="add-stock">${icon('plus')} إضافة مخزون</button>
        <button class="btn" id="edit">تعديل البيانات</button>
        <button class="btn danger-outline" id="toggle">${m.active ? 'إيقاف الصنف' : 'تفعيل الصنف'}</button>` : ''}
      <a class="btn" href="#/medicines">رجوع</a>`);

    root.innerHTML = html`
      <div class="stats">
        <div class="stat ${m.stock <= 0 ? 'danger' : m.stock <= m.min_stock ? 'warn' : 'ok'}"><div class="stat-label">المخزون الصالح</div><div class="stat-value">${num(m.stock)}</div><div class="stat-sub">الحد الأدنى: ${m.min_stock}</div></div>
        <div class="stat ${m.expired_stock ? 'danger' : ''}"><div class="stat-label">كمية منتهية الصلاحية</div><div class="stat-value">${num(m.expired_stock)}</div></div>
        <div class="stat"><div class="stat-label">سعر البيع</div><div class="stat-value">${moneyH(m.sell_price)}</div>
          ${isAdmin() ? html`<div class="stat-sub">سعر الشراء: ${num(m.cost_price)}</div>` : ''}</div>
        <div class="stat"><div class="stat-label">المبيعات آخر 30 يوم</div><div class="stat-value">${num(m.sold_last_30_days)}</div></div>
      </div>
      <div class="cards c3" style="grid-template-columns: 1fr 2fr">
        <div class="card card-pad">
          <dl class="kv">
            <dt>الاسم العلمي</dt><dd>${m.generic_name || '—'}</dd>
            <dt>الباركود</dt><dd dir="ltr" style="text-align:right">${m.barcode || '—'}</dd>
            <dt>التصنيف</dt><dd>${m.category || '—'}</dd>
            <dt>الشكل</dt><dd>${m.form || '—'}</dd>
            <dt>الوحدة</dt><dd>${m.unit || '—'}</dd>
            <dt>الشركة</dt><dd>${m.manufacturer || '—'}</dd>
            <dt>الرف</dt><dd>${m.shelf || '—'}</dd>
            <dt>بوصفة طبية</dt><dd>${m.requires_prescription ? 'نعم' : 'لا'}</dd>
            <dt>الحالة</dt><dd>${m.active ? html`<span class="badge ok">فعال</span>` : html`<span class="badge">موقوف</span>`}</dd>
          </dl>
        </div>
        <div class="card">
          <header><h3>التشغيلات (Batches)</h3><span class="muted"><small>البيع يتم تلقائياً من الأقرب انتهاءً</small></span></header>
          <div class="table-wrap"><table class="tbl">
            <thead><tr><th>رقم التشغيلة</th><th>تاريخ الانتهاء</th><th class="num">الكمية</th>${isAdmin() ? html`<th class="num">سعر الشراء</th>` : ''}<th>تاريخ الاستلام</th><th></th></tr></thead>
            <tbody>${m.batches.length
              ? m.batches.map((b) => html`<tr class="${b.quantity ? '' : 'muted-row'}">
                  <td dir="ltr" style="text-align:right">${b.batch_no || '—'}</td>
                  <td>${expiryBadge(b.expiry_date)}</td>
                  <td class="num"><b>${num(b.quantity)}</b> <small class="muted">/ ${num(b.initial_quantity)}</small></td>
                  ${isAdmin() ? html`<td class="num">${num(b.cost_price)}</td>` : ''}
                  <td>${dateTime(b.received_at).slice(0, 10)}</td>
                  <td class="btn-row">${isAdmin() ? html`<button class="btn sm" data-adjust="${b.id}">تعديل الكمية</button>
                    <button class="btn sm" data-batch="${b.id}">تعديل</button>` : ''}</td></tr>`)
              : html`<tr><td colspan="6">${empty(isAdmin() ? 'لا يوجد مخزون — اضغط "إضافة مخزون"' : 'لا يوجد مخزون')}</td></tr>`}
            </tbody></table></div>
        </div>
      </div>
      <div class="card" style="margin-top:16px">
        <header><h3>حركة المخزون (آخر 100)</h3></header>
        <div class="table-wrap"><table class="tbl">
          <thead><tr><th>التاريخ</th><th>التشغيلة</th><th class="num">الكمية</th><th>السبب</th><th>المستخدم</th></tr></thead>
          <tbody>${m.movements.length
            ? m.movements.map((a) => html`<tr><td>${dateTime(a.created_at)}</td><td dir="ltr" style="text-align:right">${a.batch_no || ''}</td>
                <td class="num ${a.quantity_change < 0 ? 'text-danger' : 'text-ok'}">${a.quantity_change > 0 ? '+' : ''}${a.quantity_change}</td>
                <td>${a.reason}</td><td>${a.user_name || ''}</td></tr>`)
            : html`<tr><td colspan="5">${empty('لا توجد حركات (المبيعات تظهر في الفواتير)')}</td></tr>`}</tbody></table></div>
      </div>`;

    $('#add-stock')?.addEventListener('click', () => addStock(m));
    $('#edit')?.addEventListener('click', () => openMedicineForm(m, render));
    $('#toggle')?.addEventListener('click', async () => {
      if (m.active) {
        if (!(await confirmDialog(`إيقاف "${m.name}"؟ لن يظهر في البحث ونقطة البيع، ويمكن تفعيله لاحقاً.`, { danger: true, okText: 'إيقاف' }))) return;
        await PUT('/api/medicines/' + m.id, { ...m, active: false });
        toast('تم إيقاف الصنف');
        location.hash = '#/medicines';
      } else {
        await PUT('/api/medicines/' + m.id, { ...m, active: true });
        render();
      }
    });
    root.onclick = (e) => {
      const a = e.target.closest('[data-adjust]');
      if (a) adjust(m, m.batches.find((b) => b.id === Number(a.dataset.adjust)));
      const eb = e.target.closest('[data-batch]');
      if (eb) editBatch(m.batches.find((b) => b.id === Number(eb.dataset.batch)));
    };
  }

  function addStock(m) {
    modal({
      title: `إضافة مخزون: ${m.name}`,
      body: html`<form id="sf"><div class="grid c2">
        <label class="field"><span>الكمية *</span><input name="quantity" type="number" min="1" step="1" required></label>
        <label class="field"><span>تاريخ الانتهاء *</span><input name="expiry_date" type="date" required min="${today()}"></label>
        <label class="field"><span>رقم التشغيلة</span><input name="batch_no" dir="ltr"></label>
        <label class="field"><span>سعر الشراء للوحدة</span><input name="cost_price" type="number" min="0" step="any" value="${m.cost_price}"></label>
        <label class="field span-2"><span>ملاحظة</span><input name="reason" placeholder="مثال: شراء نقدي من السوق"></label></div>
        <p class="muted"><small>للمشتريات من الموردين يُفضل استخدام "أوامر الشراء".</small></p>
        <button class="btn primary">إضافة</button></form>`,
      onMount(r, close) {
        $('#sf', r).addEventListener('submit', (e) => {
          e.preventDefault();
          busy(e.submitter, async () => {
            await POST(`/api/medicines/${m.id}/batches`, formData(e.target));
            toast('تمت إضافة المخزون');
            close();
            render();
          });
        });
      },
    });
  }

  function adjust(m, b) {
    modal({
      title: 'تعديل كمية التشغيلة',
      body: html`<form id="af">
        <p>التشغيلة: <b dir="ltr">${b.batch_no || '—'}</b> — الكمية الحالية: <b>${b.quantity}</b></p>
        <div class="seg" style="margin-bottom:12px"><button type="button" class="active" data-sign="-1">خصم</button><button type="button" data-sign="1">إضافة</button></div>
        <label class="field"><span>الكمية</span><input name="qty" type="number" min="1" step="1" required></label>
        <label class="field"><span>السبب *</span><select name="reason_sel">
          <option>تالف</option><option>منتهي الصلاحية — إتلاف</option><option>إرجاع للمورد</option><option>تصحيح جرد</option><option>استخدام داخلي</option><option value="">سبب آخر…</option></select></label>
        <label class="field hidden" id="other"><span>اكتب السبب</span><input name="reason_other"></label>
        <button class="btn primary">حفظ</button></form>`,
      onMount(r, close) {
        let sign = -1;
        r.querySelectorAll('[data-sign]').forEach((btn) =>
          btn.addEventListener('click', () => {
            sign = Number(btn.dataset.sign);
            r.querySelectorAll('[data-sign]').forEach((x) => x.classList.toggle('active', x === btn));
          })
        );
        $('[name=reason_sel]', r).addEventListener('change', (e) => $('#other', r).classList.toggle('hidden', e.target.value !== ''));
        $('#af', r).addEventListener('submit', (e) => {
          e.preventDefault();
          const d = formData(e.target);
          busy(e.submitter, async () => {
            await POST(`/api/batches/${b.id}/adjust`, { quantity_change: sign * Number(d.qty), reason: d.reason_sel || d.reason_other });
            toast('تم التعديل');
            close();
            render();
          });
        });
      },
    });
  }

  function editBatch(b) {
    modal({
      title: 'تعديل بيانات التشغيلة',
      body: html`<form id="bf">
        <label class="field"><span>رقم التشغيلة</span><input name="batch_no" dir="ltr" value="${b.batch_no || ''}"></label>
        <label class="field"><span>تاريخ الانتهاء</span><input name="expiry_date" type="date" required value="${b.expiry_date}"></label>
        <button class="btn primary">حفظ</button></form>`,
      onMount(r, close) {
        $('#bf', r).addEventListener('submit', (e) => {
          e.preventDefault();
          busy(e.submitter, async () => {
            await PUT('/api/batches/' + b.id, formData(e.target));
            close();
            render();
          });
        });
      },
    });
  }

  await render();
}
