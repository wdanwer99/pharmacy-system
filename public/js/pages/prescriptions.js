// Prescriptions: record doctor prescriptions, then dispense them from the POS.
import { GET, POST, PUT, html, $, num, qs, modal, busy, toast, confirmDialog, dateOnly, today, empty, debounce, formData, showError, stockText, packOf, stripName } from '../core.js';
import { setHeader, refreshBadges } from '../main.js';
import { medicinePicker, customerPicker } from '../widgets.js';
import { icon } from '../icons.js';

const STATUS = { pending: ['بانتظار الصرف', 'warn'], dispensed: ['تم الصرف', 'ok'], cancelled: ['ملغاة', ''] };

export function prescriptionForm(rx, onSaved, preset = {}) {
  const items = (rx?.items || []).map((i) => ({ medicine: { id: i.medicine_id, name: i.name, stock: i.stock, unit: i.unit, pack_size: i.pack_size }, quantity: i.quantity, dosage: i.dosage || '' }));
  let customer = rx?.customer_id ? { id: rx.customer_id, name: rx.customer_name } : preset.customer || null;
  modal({
    title: rx ? `تعديل الوصفة رقم ${rx.id}` : 'وصفة طبية جديدة',
    wide: true,
    body: html`<form id="rxf">
      <div class="grid c3">
        <div class="field"><span>العميل</span><div id="cust-box"></div></div>
        <label class="field"><span>اسم المريض (إن لم يكن عميلاً مسجلاً)</span><input name="patient_name" value="${rx?.patient_name || ''}"></label>
        <label class="field"><span>تاريخ الوصفة</span><input type="date" name="rx_date" value="${rx?.rx_date || today()}"></label>
        <label class="field"><span>اسم الطبيب</span><input name="doctor_name" value="${rx?.doctor_name || ''}"></label>
        <label class="field"><span>المستشفى / العيادة</span><input name="clinic" value="${rx?.clinic || ''}"></label>
        <label class="field"><span>ملاحظات</span><input name="notes" value="${rx?.notes || ''}"></label>
      </div>
      <div class="field"><span>الأدوية</span><input id="rx-med" placeholder="ابحث أو امسح باركود الدواء لإضافته"></div>
      <div class="card" style="margin-bottom:14px"><table class="tbl"><thead><tr><th>الدواء</th><th>المخزون</th><th>الكمية</th><th>الجرعة / طريقة الاستعمال</th><th></th></tr></thead>
        <tbody id="rx-items"></tbody></table></div>
      <div class="btn-row"><button class="btn primary">حفظ الوصفة</button><button type="button" class="btn" data-close>إلغاء</button></div>
    </form>`,
    onMount(r, close) {
      const paintCustomer = () => {
        const box = $('#cust-box', r);
        if (customer) {
          box.innerHTML = html`<span class="chip">${customer.name}<button type="button" id="clr">✕</button></span>`;
          $('#clr', r).addEventListener('click', () => {
            customer = null;
            paintCustomer();
          });
        } else {
          box.innerHTML = '<input id="rx-cust" placeholder="ابحث بالاسم أو الهاتف">';
          customerPicker($('#rx-cust', r), (c) => {
            customer = c;
            paintCustomer();
          });
        }
      };
      const paint = () => {
        $('#rx-items', r).innerHTML = items.length
          ? items.map((it, i) => html`<tr><td><b>${it.medicine.name}</b></td>
              <td><span class="badge ${it.medicine.stock >= it.quantity ? 'ok' : 'danger'}">${stockText(it.medicine.stock, it.medicine)}</span></td>
              <td><input type="number" min="1" step="1" value="${it.quantity}" data-q="${i}" style="width:80px">
                ${packOf(it.medicine) > 1 ? html`<small class="muted">${stripName(it.medicine)} (العلبة = ${packOf(it.medicine)})</small>` : ''}</td>
              <td><input value="${it.dosage}" data-d="${i}" placeholder="مثال: قرص كل 8 ساعات بعد الأكل"></td>
              <td><button type="button" class="icon-btn" data-x="${i}">${icon('trash', 18)}</button></td></tr>`).join('')
          : html`<tr><td colspan="5">${empty('لم تتم إضافة أدوية')}</td></tr>`;
      };
      medicinePicker($('#rx-med', r), (m) => {
        const ex = items.find((i) => i.medicine.id === m.id);
        if (ex) ex.quantity++;
        else items.push({ medicine: m, quantity: 1, dosage: '' });
        paint();
      });
      r.addEventListener('input', (e) => {
        if (e.target.dataset.q !== undefined) items[e.target.dataset.q].quantity = Math.max(1, Number(e.target.value) || 1);
        if (e.target.dataset.d !== undefined) items[e.target.dataset.d].dosage = e.target.value;
      });
      r.addEventListener('click', (e) => {
        const x = e.target.closest('[data-x]');
        if (x) {
          items.splice(Number(x.dataset.x), 1);
          paint();
        }
      });
      $('#rxf', r).addEventListener('submit', (e) => {
        e.preventDefault();
        const d = formData(e.target);
        const body = { ...d, customer_id: customer?.id, items: items.map((i) => ({ medicine_id: i.medicine.id, quantity: i.quantity, dosage: i.dosage })) };
        busy(e.submitter, async () => {
          const saved = rx ? await PUT('/api/prescriptions/' + rx.id, body) : await POST('/api/prescriptions', body);
          toast('تم حفظ الوصفة');
          close();
          refreshBadges();
          onSaved?.(saved);
        });
      });
      paintCustomer();
      paint();
    },
  });
}

function viewPrescription(id, reload) {
  GET('/api/prescriptions/' + id).then((rx) => {
    const [label, tone] = STATUS[rx.status];
    modal({
      title: `وصفة رقم ${rx.id}`,
      wide: true,
      body: html`<dl class="kv" style="margin-bottom:14px">
          <dt>الحالة</dt><dd><span class="badge ${tone}">${label}</span> ${rx.invoice_no ? html`— <a href="#/sales/${rx.sale_id}" data-close>فاتورة ${rx.invoice_no}</a>` : ''}</dd>
          <dt>المريض</dt><dd>${rx.customer_name || rx.patient_name || '—'} ${rx.customer_phone ? html`<span dir="ltr">(${rx.customer_phone})</span>` : ''}</dd>
          <dt>الطبيب</dt><dd>${rx.doctor_name || '—'} ${rx.clinic ? `— ${rx.clinic}` : ''}</dd>
          <dt>التاريخ</dt><dd>${dateOnly(rx.rx_date)}</dd>
          <dt>سجّلها</dt><dd>${rx.created_by_name || ''}</dd>
          ${rx.notes ? html`<dt>ملاحظات</dt><dd>${rx.notes}</dd>` : ''}
        </dl>
        <div class="card"><table class="tbl"><thead><tr><th>الدواء</th><th class="num">الكمية</th><th>الجرعة</th><th class="num">المخزون</th></tr></thead>
        <tbody>${rx.items.map((i) => html`<tr><td>${i.name}</td><td class="num">${stockText(i.quantity, i)}</td><td>${i.dosage || ''}</td>
          <td class="num"><span class="badge ${i.stock >= i.quantity ? 'ok' : 'danger'}">${stockText(i.stock, i)}</span></td></tr>`)}</tbody></table></div>`,
      actions: rx.status === 'pending'
        ? html`<a class="btn primary" href="#/pos" data-close>صرف من نقطة البيع ← "صرف وصفة"</a>
            <button class="btn" data-edit>تعديل</button><button class="btn danger-outline" data-cancel>إلغاء الوصفة</button>`
        : html`<button class="btn" data-close>إغلاق</button>`,
      onMount(r, close) {
        $('[data-edit]', r)?.addEventListener('click', () => {
          close();
          prescriptionForm(rx, reload);
        });
        $('[data-cancel]', r)?.addEventListener('click', async () => {
          if (!(await confirmDialog('إلغاء هذه الوصفة؟', { danger: true }))) return;
          await busy(null, async () => {
            await POST(`/api/prescriptions/${rx.id}/cancel`);
            close();
            refreshBadges();
            reload();
          });
        });
      },
    });
  }, showError);
}

export default async function prescriptions(root) {
  setHeader('الوصفات الطبية', html`<button class="btn primary" id="add">${icon('plus')} وصفة جديدة</button>`);
  let status = 'pending';
  root.innerHTML = html`
    <div class="toolbar">
      <div class="seg" id="st"><button data-s="pending">بانتظار الصرف</button><button data-s="dispensed">تم الصرف</button><button data-s="cancelled">ملغاة</button><button data-s="">الكل</button></div>
      <input type="search" id="q" class="search" placeholder="بحث بالمريض أو الطبيب أو الهاتف">
    </div>
    <div class="card"><div class="table-wrap"><table class="tbl">
      <thead><tr><th>#</th><th>المريض</th><th>الطبيب</th><th>التاريخ</th><th class="num">الأصناف</th><th>الحالة</th></tr></thead>
      <tbody id="rows"></tbody></table></div></div>`;

  async function load() {
    root.querySelectorAll('#st button').forEach((b) => b.classList.toggle('active', b.dataset.s === status));
    const rows = await GET('/api/prescriptions' + qs({ status, q: $('#q').value.trim() })).catch((e) => (showError(e), []));
    $('#rows').innerHTML = rows.length
      ? rows.map((p) => html`<tr class="clickable" data-id="${p.id}"><td>${p.id}</td><td><b>${p.customer_name || p.patient_name}</b></td>
          <td>${p.doctor_name || ''}${p.clinic ? html` <small class="muted">— ${p.clinic}</small>` : ''}</td><td>${dateOnly(p.rx_date)}</td>
          <td class="num">${p.item_count}</td><td><span class="badge ${STATUS[p.status][1]}">${STATUS[p.status][0]}</span>
          ${p.invoice_no ? html` <small class="muted">فاتورة ${p.invoice_no}</small>` : ''}</td></tr>`).join('')
      : html`<tr><td colspan="6">${empty()}</td></tr>`;
  }
  $('#st').addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]');
    if (b) {
      status = b.dataset.s;
      load();
    }
  });
  $('#q').addEventListener('input', debounce(load));
  $('#rows').addEventListener('click', (e) => {
    const tr = e.target.closest('[data-id]');
    if (tr) viewPrescription(tr.dataset.id, load);
  });
  $('#add').addEventListener('click', () => prescriptionForm(null, load));
  await load();
}
