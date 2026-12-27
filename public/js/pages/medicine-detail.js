// One medicine: details, stock batches, adjustments, movement history.
import {
  GET, POST, PUT, html, $, num, moneyH, modal, formData, busy, toast, confirmDialog, isAdmin,
  expiryBadge, dateTime, today, empty, packOf, stockText, stripName, BOX, pricingLabel, markupOf, defaultMarkup, roundPrice, roundPriceInputs, priceRoundHint,
} from '../core.js';
import { setHeader, refreshBadges } from '../main.js';
import { openMedicineForm, medicinesListHref } from './medicines.js';
import { icon } from '../icons.js';

export default async function medicineDetail(root, [id]) {
  async function render() {
    const m = await GET('/api/medicines/' + id);
    const n = packOf(m);
    const qty = (q) => stockText(q, m);
    const boxHistory = n > 1 || m.price_history.some((p) => p.old_pack_price != null || p.new_pack_price != null);
    setHeader(m.name, html`
      ${isAdmin() ? html`<button class="btn primary" id="add-stock">${icon('plus')} إضافة مخزون</button>
        <button class="btn" id="edit">تعديل البيانات</button>
        <button class="btn danger-outline" id="toggle">${m.active ? 'إيقاف الصنف' : 'تفعيل الصنف'}</button>` : ''}
      <button class="btn" id="add-need">${icon('list')} إضافة للطلبية القادمة</button>
      <a class="btn" href="${medicinesListHref()}">رجوع</a>`);

    root.innerHTML = html`
      <div class="stats">
        <div class="stat ${m.stock <= 0 ? 'danger' : m.stock <= m.min_stock ? 'warn' : 'ok'}"><div class="stat-label">المخزون الصالح</div><div class="stat-value">${qty(m.stock)}</div><div class="stat-sub">الحد الأدنى: ${qty(m.min_stock)}${n > 1 ? html` · المجموع ${num(m.stock)} ${stripName(m)}` : ''}</div></div>
        <div class="stat ${m.expired_stock ? 'danger' : ''}"><div class="stat-label">كمية منتهية الصلاحية</div><div class="stat-value">${qty(m.expired_stock)}</div></div>
        <div class="stat"><div class="stat-label">${n > 1 ? `سعر ال${BOX}` : 'سعر البيع'}</div><div class="stat-value">${moneyH(n > 1 ? m.pack_price : m.sell_price)}</div>
          ${n > 1 ? html`<div class="stat-sub">سعر ال${stripName(m)}: <b>${num(m.sell_price)}</b> — ${BOX} = ${n} ${stripName(m)}</div>` : ''}
          ${isAdmin() ? html`<div class="stat-sub">سعر الشراء${n > 1 ? ` لل${BOX}` : ''}: ${num(m.cost_price * n)}
            <button class="btn sm" id="change-price" style="margin-inline-start:6px">تغيير السعر</button></div>
            <div class="stat-sub">التسعير: ${pricingLabel(m)}</div>` : ''}</div>
        <div class="stat"><div class="stat-label">المبيعات آخر 30 يوم</div><div class="stat-value">${qty(m.sold_last_30_days)}</div></div>
      </div>
      <div class="cards c3" style="grid-template-columns: 1fr 2fr">
        <div class="card card-pad">
          <dl class="kv">
            <dt>الاسم العلمي</dt><dd>${m.generic_name || '—'}</dd>
            <dt>الباركود</dt><dd dir="ltr" style="text-align:right">${m.barcode || '—'}</dd>
            <dt>التصنيف</dt><dd>${m.category || '—'}</dd>
            <dt>الشكل</dt><dd>${m.form || '—'}</dd>
            <dt>الوحدة</dt><dd>${m.unit || '—'}</dd>
            <dt>التعبئة</dt><dd>${n > 1 ? `${BOX} = ${n} ${stripName(m)} — تُباع بالعلبة وبال${stripName(m)}` : 'لا تُباع بالشريط'}</dd>
            <dt>الشركة</dt><dd>${m.manufacturer || '—'}</dd>
            <dt>الرف</dt><dd>${m.shelf || '—'}</dd>
            <dt>بوصفة طبية</dt><dd>${m.requires_prescription ? 'نعم' : 'لا'}</dd>
            <dt>الحالة</dt><dd>${m.active ? html`<span class="badge ok">فعال</span>` : html`<span class="badge">موقوف</span>`}</dd>
          </dl>
        </div>
        <div class="card">
          <header><h3>التشغيلات (Batches)</h3><span class="muted"><small>البيع يتم تلقائياً من الأقرب انتهاءً</small></span></header>
          <div class="table-wrap"><table class="tbl">
            <thead><tr><th>رقم التشغيلة</th><th>تاريخ الانتهاء</th><th class="num">الكمية</th>${isAdmin() ? html`<th class="num">سعر الشراء${n > 1 ? ` لل${BOX}` : ''}</th>` : ''}<th>تاريخ الاستلام</th><th></th></tr></thead>
            <tbody>${m.batches.length
              ? m.batches.map((b) => html`<tr class="${b.quantity ? '' : 'muted-row'}">
                  <td dir="ltr" style="text-align:right">${b.batch_no || '—'}</td>
                  <td>${expiryBadge(b.expiry_date)}</td>
                  <td class="num"><b>${qty(b.quantity)}</b> <small class="muted">/ ${qty(b.initial_quantity)}</small></td>
                  ${isAdmin() ? html`<td class="num">${num(b.cost_price * n)}</td>` : ''}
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
          <thead><tr><th>التاريخ</th><th>التشغيلة</th><th class="num">الكمية${n > 1 ? ` (${stripName(m)})` : ''}</th><th>السبب</th><th>المستخدم</th></tr></thead>
          <tbody>${m.movements.length
            ? m.movements.map((a) => html`<tr><td>${dateTime(a.created_at)}</td><td dir="ltr" style="text-align:right">${a.batch_no || ''}</td>
                <td class="num ${a.quantity_change < 0 ? 'text-danger' : 'text-ok'}">${a.quantity_change > 0 ? '+' : ''}${a.quantity_change}</td>
                <td>${a.reason}</td><td>${a.user_name || ''}</td></tr>`)
            : html`<tr><td colspan="5">${empty('لا توجد حركات (المبيعات تظهر في الفواتير)')}</td></tr>`}</tbody></table></div>
      </div>
      <div class="card" style="margin-top:16px">
        <header><h3>سجل تغيير سعر البيع</h3>${isAdmin() && m.price_history[0]?.old_price > 0
          ? html`<button class="btn sm" id="undo-price">${icon('undo', 16)} إرجاع السعر السابق</button>` : ''}</header>
        <div class="table-wrap"><table class="tbl">
          <thead><tr><th>التاريخ</th>${boxHistory ? html`<th class="num">سعر العلبة القديم</th><th class="num">سعر العلبة الجديد</th>` : ''}
            <th class="num">${boxHistory ? 'سعر الشريط القديم' : 'السعر القديم'}</th><th class="num">${boxHistory ? 'سعر الشريط الجديد' : 'السعر الجديد'}</th><th>المستخدم</th></tr></thead>
          <tbody>${m.price_history.length
            ? m.price_history.map((p) => html`<tr><td>${dateTime(p.created_at)}</td>
                ${boxHistory ? html`<td class="num">${p.old_pack_price == null ? '—' : num(p.old_pack_price)}</td>
                  <td class="num ${p.new_pack_price > p.old_pack_price ? 'text-danger' : 'text-ok'}"><b>${p.new_pack_price == null ? '—' : num(p.new_pack_price)}</b></td>` : ''}
                <td class="num">${num(p.old_price)}</td>
                <td class="num ${p.new_price > p.old_price ? 'text-danger' : 'text-ok'}"><b>${num(p.new_price)}</b></td>
                <td>${p.user_name || ''}</td></tr>`)
            : html`<tr><td colspan="${boxHistory ? 6 : 4}">${empty('لم يتغير السعر منذ إضافة الصنف')}</td></tr>`}</tbody></table></div>
      </div>`;

    $('#change-price')?.addEventListener('click', () => changePrice(m));
    $('#undo-price')?.addEventListener('click', (e) => {
      const p = m.price_history[0];
      const was = p.old_pack_price != null ? `ال${BOX} ${num(p.old_pack_price)}، ال${stripName(m)} ${num(p.old_price)}` : num(p.old_price);
      busy(e.currentTarget, async () => {
        if (!(await confirmDialog(`إرجاع سعر "${m.name}" إلى ما كان عليه قبل آخر تغيير (${was})؟`, { okText: 'إرجاع' }))) return;
        await POST(`/api/medicines/${m.id}/price/undo`);
        toast('تم إرجاع السعر السابق');
        render();
      });
    });
    $('#add-need').addEventListener('click', () => addNeed(m));
    $('#add-stock')?.addEventListener('click', () => addStock(m));
    $('#edit')?.addEventListener('click', () => openMedicineForm(m, render));
    $('#toggle')?.addEventListener('click', async () => {
      if (m.active) {
        if (!(await confirmDialog(`إيقاف "${m.name}"؟ لن يظهر في البحث ونقطة البيع، ويمكن تفعيله لاحقاً.`, { danger: true, okText: 'إيقاف' }))) return;
        await PUT('/api/medicines/' + m.id, { ...m, active: false });
        toast('تم إيقاف الصنف');
        location.hash = medicinesListHref();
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

  function addNeed(m) {
    modal({
      title: `إضافة "${m.name}" للطلبية القادمة`,
      body: html`<form id="need-form">
        <p class="muted">المخزون الحالي: <b>${stockText(m.stock, m)}</b> ${packOf(m) > 1 ? '' : m.unit || ''}. إذا كان الصنف في القائمة مسبقاً تُضاف الكمية إليه.</p>
        <label class="field"><span>الكمية المطلوبة${packOf(m) > 1 ? ` (${BOX})` : ''} *</span><input name="quantity" type="number" min="1" step="1" value="1" required autofocus></label>
        <label class="field"><span>ملاحظة (اختياري)</span><input name="note" maxlength="300"></label>
        <button class="btn primary">إضافة</button> <a href="#/needs" data-close>عرض الطلبية القادمة</a></form>`,
      onMount(r, close) {
        $('#need-form', r).addEventListener('submit', (e) => {
          e.preventDefault();
          busy(e.submitter, async () => {
            const res = await POST('/api/needs', { medicine_id: m.id, ...formData(e.target) });
            toast(res.merged ? 'الصنف موجود في الطلبية القادمة — تمت زيادة الكمية' : 'تمت الإضافة للطلبية القادمة');
            close();
            refreshBadges();
          });
        });
      },
    });
  }

  function changePrice(m) {
    const n = packOf(m);
    modal({
      title: `تغيير سعر بيع "${m.name}"`,
      body: html`<form id="price-form">
        ${markupOf(m) != null && m.cost_price > 0
          ? html`<div class="alert-box">هذا الصنف يُسعَّر تلقائياً (${pricingLabel(m)}). السعر الذي تكتبه يُحفظ كما هو،
              وتُحسب منه نسبة ربح هذا الصنف${n > 1 ? ` (من سعر ال${BOX})` : ''} ${defaultMarkup() == null
                ? 'وتُحفظ كنسبة ربح خاصة به، فعند تغير سعر الشراء يُحسب السعر بنفس النسبة.'
                : 'وتُحفظ كفرق عن النسبة العامة، فعند تغير سعر الشراء أو النسبة العامة يُحسب السعر بنفس الفرق.'}</div>`
          : ''}
        ${n > 1
          ? html`<p class="muted">الحالي: ال${BOX} <b>${num(m.pack_price)}</b>، ال${stripName(m)} <b>${num(m.sell_price)}</b> — شراء ال${BOX}: ${num(m.cost_price * n)}.
              السعر الجديد يُطبق فوراً على نقطة البيع لكل المستخدمين.</p>
            <label class="field"><span>سعر ال${BOX} (${n} ${stripName(m)}) *</span>
              <input name="pack_price" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required autofocus value="${m.pack_price || ''}" style="font-size:1.2rem"></label>
            <label class="field"><span>سعر ال${stripName(m)} *</span>
              <input name="sell_price" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required value="${m.sell_price || ''}" style="font-size:1.2rem">
              <small class="hint">يتغير تلقائياً مع سعر العلبة (÷ ${n}) ما لم تكتب سعراً خاصاً.</small></label>`
          : html`<p class="muted">السعر الحالي: <b>${num(m.sell_price)}</b> — سعر الشراء: ${num(m.cost_price)}.
              السعر الجديد يُطبق فوراً على نقطة البيع لكل المستخدمين.</p>
            <label class="field"><span>سعر البيع الجديد *</span>
              <input name="sell_price" type="text" inputmode="decimal" autocomplete="off" data-money min="0" required autofocus value="${m.sell_price || ''}" style="font-size:1.2rem"></label>`}
        <p class="hint"><small>${priceRoundHint()}</small></p>
        <button class="btn primary">حفظ السعر</button></form>`,
      onMount(r, close) {
        roundPriceInputs(r);
        const f = $('#price-form', r).elements;
        if (n > 1) {
          let touched = m.sell_price !== roundPrice(m.pack_price / n);
          f.sell_price.addEventListener('input', () => (touched = true));
          f.pack_price.addEventListener('input', () => {
            if (!touched && Number(f.pack_price.value) > 0) f.sell_price.value = roundPrice(f.pack_price.value / n);
          });
        }
        $('#price-form', r).addEventListener('submit', (e) => {
          e.preventDefault();
          busy(e.submitter, async () => {
            const res = await PUT(`/api/medicines/${m.id}/price`, formData(e.target));
            toast(n > 1
              ? `تم: ال${BOX} ${num(res.pack_price)}، ال${stripName(m)} ${num(res.sell_price)}`
              : `تم تغيير السعر من ${num(m.sell_price)} إلى ${num(res.sell_price)}`);
            close();
            render();
          });
        });
      },
    });
  }

  function addStock(m) {
    const n = packOf(m);
    // A medicine with boxes: added by the box (quantity and cost per box), or by the strip.
    const unitChoice = n > 1
      ? html`<div class="field span-2"><span>الإضافة بـ</span><div class="seg"><button type="button" class="active" data-by="box">${BOX} (${n} ${stripName(m)})</button>
          <button type="button" data-by="strip">${stripName(m)}</button></div></div>`
      : '';
    modal({
      title: `إضافة مخزون: ${m.name}`,
      body: html`<form id="sf"><div class="grid c2">
        ${unitChoice}
        <label class="field"><span id="sq-label">الكمية${n > 1 ? ` (${BOX})` : ''} *</span><input name="quantity" type="number" min="1" step="1" required></label>
        <label class="field"><span>تاريخ الانتهاء *</span><input name="expiry_date" type="date" required min="${today()}"></label>
        <label class="field"><span>رقم التشغيلة</span><input name="batch_no" dir="ltr"></label>
        <label class="field"><span id="sc-label">سعر الشراء ${n > 1 ? `لل${BOX}` : 'للوحدة'}</span><input name="cost_price" type="text" inputmode="decimal" autocomplete="off" data-money min="0" value="${Math.round(m.cost_price * n * 100) / 100}"></label>
        <label class="field span-2"><span>ملاحظة</span><input name="reason" placeholder="مثال: شراء نقدي من السوق"></label></div>
        <p class="muted"><small>للمشتريات من الموردين يُفضل استخدام "أوامر الشراء".</small></p>
        <button class="btn primary">إضافة</button></form>`,
      onMount(r, close) {
        let byBox = n > 1;
        r.querySelectorAll('[data-by]').forEach((btn) =>
          btn.addEventListener('click', () => {
            byBox = btn.dataset.by === 'box';
            r.querySelectorAll('[data-by]').forEach((x) => x.classList.toggle('active', x === btn));
            $('#sq-label', r).textContent = `الكمية (${byBox ? BOX : stripName(m)}) *`;
            $('#sc-label', r).textContent = `سعر الشراء لل${byBox ? BOX : stripName(m)}`;
            $('[name=cost_price]', r).value = Math.round(m.cost_price * (byBox ? n : 1) * 100) / 100;
          })
        );
        $('#sf', r).addEventListener('submit', (e) => {
          e.preventDefault();
          busy(e.submitter, async () => {
            await POST(`/api/medicines/${m.id}/batches`, { ...formData(e.target), in_packs: byBox });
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
        <p>التشغيلة: <b dir="ltr">${b.batch_no || '—'}</b> — الكمية الحالية: <b>${stockText(b.quantity, m)}</b></p>
        <div class="seg" style="margin-bottom:12px"><button type="button" class="active" data-sign="-1">خصم</button><button type="button" data-sign="1">إضافة</button></div>
        <label class="field"><span>الكمية${packOf(m) > 1 ? ` (بال${stripName(m)} — ال${BOX} = ${packOf(m)})` : ''}</span><input name="qty" type="number" min="1" step="1" required></label>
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
