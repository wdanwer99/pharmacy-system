// Create / edit / receive a purchase order.
import {
  GET, POST, PUT, DEL, html, $, num, money, moneyH, busy, toast, confirmDialog, dateOnly, dateTime, today, empty, state, isAdmin,
  modal, formData, PAYOUT_LABELS, packOf, stockText, stripName, BOX,
} from '../core.js';
import { setHeader } from '../main.js';
import { medicinePicker } from '../widgets.js';
import { PO_STATUS } from './purchases.js';
import { icon } from '../icons.js';
import { poImportDialog } from './po-import.js';

export default async function purchaseDetail(root, [id]) {
  const isNew = id === 'new';
  // Only an admin creates/edits orders and sees purchase prices; other users can receive the ordered goods.
  const admin = isAdmin();
  if (isNew && !admin) {
    setHeader('أمر شراء جديد', html`<a class="btn" href="#/purchases">رجوع</a>`);
    root.innerHTML = html`<div class="empty">إنشاء أوامر الشراء متاح للمدير فقط</div>`;
    return;
  }
  const suppliers = await GET('/api/suppliers');
  let po = isNew
    ? { status: 'draft', supplier_id: Number(new URLSearchParams(location.hash.split('?')[1] || '').get('supplier')) || '', order_date: today(), notes: '', items: [] }
    : await GET('/api/purchase-orders/' + id);
  let receiving = false;
  const editable = () => ['draft', 'ordered'].includes(po.status);
  // Lines of medicines with boxes are in boxes: quantity = boxes, cost_price = per box. An open order follows the
  // medicine's current strips per box (the server takes it again on save); a received one keeps what it had.
  const per = (it) => (editable() ? it.medicine_pack_size ?? it.pack_size : it.pack_size) || 1;
  const packHint = (it) => per(it) > 1
    ? html`<div><small class="muted">${BOX} × ${per(it)} = ${num((Number(it.quantity) || 0) * per(it))} ${stripName(it)}</small></div>` : '';
  /** A new order line for a medicine: cost per box, stock shown as boxes + strips. */
  const newLine = (m, quantity) => ({
    medicine_id: m.id, name: m.name, unit: m.unit, stock: m.stock, medicine_pack_size: packOf(m), pack_size: packOf(m),
    quantity, cost_price: Math.round(m.cost_price * packOf(m) * 100) / 100, batch_no: '', expiry_date: '',
  });

  function render() {
    const [stLabel, stTone] = PO_STATUS[po.status];
    const canEdit = editable();
    setHeader(isNew ? 'أمر شراء جديد' : `أمر شراء رقم ${po.id}`, html`
      ${canEdit && admin && !receiving ? html`<button class="btn" id="save-draft">حفظ كمسودة</button><button class="btn primary" id="save-ordered">حفظ (تم الطلب)</button>` : ''}
      ${canEdit && !isNew && !receiving ? html`<button class="btn primary" id="receive">${icon('box')} استلام البضاعة</button>` : ''}
      ${receiving ? html`<button class="btn primary" id="confirm-receive">تأكيد الاستلام وإضافة للمخزون</button><button class="btn" id="cancel-receive">إلغاء الاستلام</button>` : ''}
      ${!isNew ? html`<button class="btn" id="print">${icon('print')} طباعة</button>` : ''}
      ${canEdit && admin && !isNew && !receiving ? html`<button class="btn danger-outline" id="cancel-po">إلغاء الأمر</button>` : ''}
      <a class="btn" href="#/purchases">رجوع</a>`);

    const showBatch = receiving || po.status === 'received';
    const inputsOn = canEdit && admin; // order header, prices, adding medicines
    const qtyOn = canEdit && (admin || receiving); // received quantities, removing lines that did not arrive
    const total = po.items.reduce((a, i) => a + (Number(i.quantity) || 0) * (Number(i.cost_price) || 0), 0);
    root.innerHTML = html`
      <div class="print-only"><h2>${state.settings.pharmacy_name} — أمر شراء رقم ${po.id || ''}</h2></div>
      ${receiving ? html`<div class="alert-box">${admin
        ? 'أدخل الكميات المستلمة فعلياً وسعر الشراء وتاريخ الانتهاء ورقم التشغيلة لكل صنف، ثم اضغط "تأكيد الاستلام". الأصناف التي لها علب: الكمية بالعلب والسعر للعلبة.'
        : 'أدخل الكميات المستلمة فعلياً (لا تزيد عن المطلوبة) وتاريخ الانتهاء ورقم التشغيلة لكل صنف، واحذف الأصناف التي لم تصل، ثم اضغط "تأكيد الاستلام".'}</div>` : ''}
      <div class="card card-pad" style="margin-bottom:16px"><div class="grid c4">
        <label class="field"><span>المورد *</span>${inputsOn
          ? html`<select id="supplier"><option value="">— اختر —</option>${suppliers.map((s) => html`<option value="${s.id}" ${s.id === Number(po.supplier_id) ? 'selected' : ''}>${s.name}</option>`)}</select>
             ${suppliers.length ? '' : html`<small class="hint"><a href="#/suppliers">أضف مورداً أولاً</a></small>`}`
          : html`<b>${po.supplier_name}</b>`}</label>
        <label class="field"><span>تاريخ الطلب</span>${inputsOn ? html`<input type="date" id="order_date" value="${po.order_date}">` : html`<b>${dateOnly(po.order_date)}</b>`}</label>
        <div class="field"><span>الحالة</span><div><span class="badge ${stTone}">${stLabel}</span></div></div>
        ${receiving ? html`<label class="field"><span>رقم فاتورة المورد</span><input id="sup_inv" dir="ltr"></label>`
          : po.status === 'received' ? html`<div class="field"><span>الاستلام</span><b>${dateOnly(po.received_date)} — ${po.received_by_name || ''} ${po.supplier_invoice_no ? html`(فاتورة ${po.supplier_invoice_no})` : ''}</b></div>` : ''}
        <label class="field span-all"><span>ملاحظات</span>${inputsOn ? html`<input id="notes" value="${po.notes || ''}">` : html`<span>${po.notes || '—'}</span>`}</label>
      </div></div>
      ${inputsOn ? html`<div class="toolbar no-print"><div style="flex:1;max-width:520px"><input id="po-med" placeholder="ابحث أو امسح باركود الدواء لإضافته للأمر"></div>
        <button class="btn" id="add-low">إضافة الأصناف ذات المخزون المنخفض</button>
        <button class="btn" id="import-xlsx">${icon('plus')} إضافة من ملف Excel</button></div>` : ''}
      <div class="card"><div class="table-wrap"><table class="tbl">
        <thead><tr><th>#</th><th>الدواء</th><th class="num">الكمية</th>${admin ? html`<th class="num">سعر الشراء</th>` : ''}
          ${showBatch ? html`<th>رقم التشغيلة</th><th>تاريخ الانتهاء</th>` : ''}${admin ? html`<th class="num">المجموع</th>` : ''}${qtyOn ? html`<th></th>` : ''}</tr></thead>
        <tbody>${po.items.length
          ? po.items.map((it, i) => html`<tr><td>${i + 1}</td><td><b>${it.name}</b>${it.stock !== undefined ? html` <small class="muted">(المخزون ${stockText(it.stock, { ...it, pack_size: per(it) })})</small>` : ''}</td>
              <td class="num">${qtyOn ? html`<input type="number" min="1" step="1" data-k="quantity" data-i="${i}" value="${it.quantity}" style="width:90px">` : num(it.quantity)}
                ${per(it) > 1 ? html`<small class="muted">${BOX}</small>` : ''}<span data-hint="${i}">${packHint(it)}</span></td>
              ${admin ? html`<td class="num">${inputsOn ? html`<input type="text" inputmode="decimal" autocomplete="off" data-money min="0" data-k="cost_price" data-i="${i}" value="${it.cost_price}" style="width:110px">` : num(it.cost_price)}</td>` : ''}
              ${showBatch ? html`<td>${receiving ? html`<input data-k="batch_no" data-i="${i}" value="${it.batch_no || ''}" dir="ltr" style="width:120px">` : it.batch_no || '—'}</td>
                <td>${receiving ? html`<input type="date" data-k="expiry_date" data-i="${i}" value="${it.expiry_date || ''}" min="${today()}" required>` : dateOnly(it.expiry_date)}</td>` : ''}
              ${admin ? html`<td class="num" data-line="${i}">${num(it.quantity * it.cost_price)}</td>` : ''}
              ${qtyOn ? html`<td><button class="icon-btn" data-x="${i}">${icon('trash', 18)}</button></td>` : ''}</tr>`)
          : html`<tr><td colspan="8">${empty('أضف أصنافاً للأمر')}</td></tr>`}</tbody>
        ${admin ? html`<tfoot><tr><td colspan="${showBatch ? 6 : 4}">الإجمالي</td><td class="num" id="po-total">${money(total)}</td>${qtyOn ? html`<td></td>` : ''}</tr></tfoot>` : ''}
      </table></div></div>
      ${admin && po.status === 'received' ? paymentsCard() : ''}`;

    const medInput = $('#po-med', root);
    if (medInput) medicinePicker(medInput, (m) => {
      const ex = po.items.find((i) => i.medicine_id === m.id);
      if (ex) ex.quantity++;
      else po.items.push(newLine(m, 1));
      collect();
      render();
      $('#po-med', root)?.focus();
    }, { showCost: true });
    bind();
  }

  // What the pharmacy still owes the supplier for this order, and every payment made against it.
  function paymentsCard() {
    const due = Math.round((po.total - po.paid) * 100) / 100;
    return html`<div class="card no-print" style="margin-top:16px">
      <header><h3>المدفوعات للمورد</h3>
        ${due > 0 ? html`<button class="btn primary sm" id="pay-supplier">تسجيل دفعة</button>` : html`<span class="badge ok">مسدد بالكامل</span>`}</header>
      <div class="card-pad"><dl class="kv">
        <dt>إجمالي الأمر</dt><dd>${moneyH(po.total)}</dd>
        <dt>المدفوع</dt><dd>${moneyH(po.paid)}</dd>
        <dt>المتبقي للمورد</dt><dd class="${due > 0 ? 'text-danger' : 'text-ok'}">${moneyH(due)}</dd></dl></div>
      ${po.payments.length ? html`<div class="table-wrap"><table class="tbl">
        <thead><tr><th>التاريخ</th><th>مصدر الدفع</th><th>سجّلها</th><th>ملاحظات</th><th class="num">المبلغ</th><th></th></tr></thead>
        <tbody>${po.payments.map((p) => html`<tr><td>${dateTime(p.created_at)}</td><td>${PAYOUT_LABELS[p.method] || p.method}</td><td>${p.user_name}</td>
          <td>${p.notes || ''}</td><td class="num"><b>${num(p.amount)}</b></td>
          <td>${p.shift_closed_at ? '' : html`<button class="icon-btn" data-del-payment="${p.id}" title="حذف الدفعة">${icon('trash', 18)}</button>`}</td></tr>`)}</tbody>
      </table></div>` : ''}
    </div>`;
  }

  function paySupplier() {
    const due = Math.round((po.total - po.paid) * 100) / 100;
    modal({
      title: `دفعة للمورد: ${po.supplier_name}`,
      body: html`<form id="spf"><p>المتبقي: <b>${money(due)}</b></p>
        <label class="field"><span>المبلغ *</span><input name="amount" type="text" inputmode="decimal" autocomplete="off" data-money min="0" max="${due}" value="${due}" required></label>
        <label class="field"><span>مصدر الدفع *</span><select name="method">
          ${Object.entries(PAYOUT_LABELS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
        <label class="field"><span>ملاحظات</span><input name="notes" maxlength="300" placeholder="مثال: رقم إشعار التحويل"></label>
        <p class="muted"><small>الدفع من درج الكاشير يُخصم من الوردية المفتوحة الآن.</small></p>
        <button class="btn primary">حفظ</button></form>`,
      onMount(r, close) {
        $('#spf', r).addEventListener('submit', (e) => {
          e.preventDefault();
          busy(e.submitter, async () => {
            await POST(`/api/purchase-orders/${po.id}/payments`, formData(e.target));
            toast('تم تسجيل الدفعة');
            close();
            po = await GET('/api/purchase-orders/' + po.id);
            render();
          });
        });
      },
    });
  }

  function collect() {
    const sup = $('#supplier', root);
    if (sup) po.supplier_id = sup.value;
    const od = $('#order_date', root);
    if (od) po.order_date = od.value;
    const nt = $('#notes', root);
    if (nt) po.notes = nt.value;
  }

  const payload = (status) => ({
    supplier_id: po.supplier_id,
    order_date: po.order_date,
    notes: po.notes,
    status,
    items: po.items.map((i) => ({ medicine_id: i.medicine_id, quantity: i.quantity, cost_price: i.cost_price, batch_no: i.batch_no, expiry_date: i.expiry_date })),
  });

  async function save(status, btn) {
    collect();
    if (!po.supplier_id) return toast('اختر المورد', 'error');
    if (!po.items.length) return toast('أضف صنفاً واحداً على الأقل', 'error');
    await busy(btn, async () => {
      const saved = isNew ? await POST('/api/purchase-orders', payload(status)) : await PUT('/api/purchase-orders/' + po.id, payload(status));
      toast('تم حفظ أمر الشراء');
      if (isNew) location.hash = '#/purchases/' + saved.id;
      else {
        po = saved;
        render();
      }
    });
  }

  function bind() {
    $('#save-draft')?.addEventListener('click', (e) => save('draft', e.currentTarget));
    $('#save-ordered')?.addEventListener('click', (e) => save('ordered', e.currentTarget));
    $('#print')?.addEventListener('click', () => window.print());
    $('#pay-supplier')?.addEventListener('click', paySupplier);
    $('#receive')?.addEventListener('click', () => {
      collect();
      receiving = true;
      render();
    });
    $('#cancel-receive')?.addEventListener('click', () => {
      receiving = false;
      render();
    });
    $('#confirm-receive')?.addEventListener('click', async (e) => {
      collect();
      const missing = po.items.findIndex((i) => !i.expiry_date);
      if (missing >= 0) return toast(`أدخل تاريخ الانتهاء للصنف رقم ${missing + 1}`, 'error');
      const sum = admin ? ` بإجمالي ${money(po.items.reduce((a, i) => a + i.quantity * i.cost_price, 0))}` : '';
      if (!(await confirmDialog(`تأكيد استلام ${po.items.length} صنف${sum} وإضافتها للمخزون؟`))) return;
      await busy(e.target, async () => {
        po = await POST(`/api/purchase-orders/${po.id}/receive`, { ...payload('received'), supplier_invoice_no: $('#sup_inv', root)?.value });
        receiving = false;
        toast('تم الاستلام وإضافة الكميات للمخزون');
        render();
      });
    });
    $('#cancel-po')?.addEventListener('click', async () => {
      if (!(await confirmDialog('إلغاء أمر الشراء؟', { danger: true }))) return;
      await busy(null, async () => {
        po = await POST(`/api/purchase-orders/${po.id}/cancel`);
        render();
      });
    });
    // Lines from a spreadsheet: a medicine already in the order gets the quantity added; price, batch and expiry
    // from the file win when given.
    $('#import-xlsx')?.addEventListener('click', () => {
      collect();
      poImportDialog((lines) => {
        for (const l of lines) {
          const m = l.medicine;
          let it = po.items.find((i) => i.medicine_id === m.id);
          if (it) it.quantity = (Number(it.quantity) || 0) + l.quantity;
          else {
            it = newLine(m, l.quantity);
            po.items.push(it);
          }
          if (l.cost_price !== null) it.cost_price = l.cost_price;
          if (l.batch_no) it.batch_no = l.batch_no;
          if (l.expiry_date) it.expiry_date = l.expiry_date;
        }
        render();
      });
    });
    $('#add-low')?.addEventListener('click', async () => {
      collect();
      const { low_stock } = await GET('/api/alerts');
      let added = 0;
      for (const m of low_stock) {
        if (po.items.some((i) => i.medicine_id === m.id)) continue;
        po.items.push(newLine(m, Math.max(1, Math.ceil((m.min_stock * 2 - m.stock) / packOf(m)))));
        added++;
      }
      toast(added ? `تمت إضافة ${added} صنف` : 'لا توجد أصناف منخفضة إضافية');
      render();
    });
    root.oninput = (e) => {
      const el = e.target;
      if (el.dataset.k === undefined) return;
      const it = po.items[Number(el.dataset.i)];
      it[el.dataset.k] = el.type === 'number' || 'money' in el.dataset ? Number(el.value) || 0 : el.value;
      const line = $(`[data-line="${el.dataset.i}"]`, root);
      if (line) line.textContent = num(it.quantity * it.cost_price);
      const hint = $(`[data-hint="${el.dataset.i}"]`, root);
      if (hint) hint.innerHTML = packHint(it);
      const tot = $('#po-total', root);
      if (tot) tot.textContent = money(po.items.reduce((a, i) => a + i.quantity * i.cost_price, 0));
    };
    root.onclick = async (e) => {
      const del = e.target.closest('[data-del-payment]');
      if (del) {
        if (!(await confirmDialog('حذف هذه الدفعة؟', { danger: true, okText: 'حذف' }))) return;
        return busy(null, async () => {
          await DEL('/api/supplier-payments/' + del.dataset.delPayment);
          po = await GET('/api/purchase-orders/' + po.id);
          render();
        });
      }
      const x = e.target.closest('[data-x]');
      if (x) {
        collect();
        po.items.splice(Number(x.dataset.x), 1);
        render();
      }
    };
  }

  render();
}
