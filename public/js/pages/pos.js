// Point of sale: barcode scanning, cart, payment, receipt printing.
import {
  GET, POST, html, $, $$, num, money, moneyH, modal, confirmDialog, showError, toast, busy, state,
  PAYMENT_LABELS, dateOnly, isAdmin, ltr,
} from '../core.js';
import { setHeader, refreshBadges } from '../main.js';
import { medicinePicker, customerPicker, listenForScanner } from '../widgets.js';
import { printReceipt } from '../receipt.js';
import { icon } from '../icons.js';

// Kept at module level so the cart survives switching pages.
const cart = { items: [], customer: null, prescription: null, discount: 0, payment_method: 'cash', paid: '' };

const lsGet = (k, d) => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};
const lsSet = (k, v) => {
  try {
    localStorage.setItem(k, v);
  } catch {}
};

const subtotal = () => Math.round(cart.items.reduce((a, i) => a + i.quantity * i.unit_price, 0) * 100) / 100;
const discountValue = () => (isAdmin() ? Number(cart.discount) || 0 : 0);
const total = () => Math.max(0, Math.round((subtotal() - discountValue()) * 100) / 100);

function addMedicine(m, qty = 1) {
  if (!(m.sell_price > 0)) {
    toast(`لم يُحدد سعر بيع لـ "${m.name}" — حدده من صفحة الأدوية أولاً`, 'error');
    return;
  }
  if (m.stock <= 0) {
    toast(`"${m.name}" غير متوفر في المخزون`, 'error');
    return;
  }
  const line = cart.items.find((i) => i.medicine.id === m.id);
  if (line) {
    if (line.quantity + qty > m.stock) toast(`الكمية المتوفرة من "${m.name}" هي ${m.stock} فقط`, 'error');
    line.quantity = Math.min(line.quantity + qty, m.stock);
    line.medicine = m;
  } else {
    cart.items.push({ medicine: m, quantity: Math.min(qty, m.stock), unit_price: m.sell_price });
  }
}

export default async function pos(root) {
  setHeader('نقطة البيع', html`<button class="btn" id="new-sale">${icon('plus')} بيع جديد</button>
    <button class="btn" id="load-rx">${icon('rx')} صرف وصفة</button>`);

  root.innerHTML = html`
    <div class="pos">
      <section>
        <div class="pos-search">
          <div style="flex:1;position:relative">
            <span class="search-ico">${icon('barcode')}</span>
            <input id="pos-search" placeholder="امسح الباركود أو اكتب اسم الدواء…" autofocus>
          </div>
        </div>
        <div class="card cart">
          <div class="table-wrap"><table class="tbl">
            <thead><tr><th>#</th><th>الصنف</th><th>المخزون</th><th>الكمية</th><th>السعر</th><th class="num">المجموع</th><th></th></tr></thead>
            <tbody id="cart-body"></tbody>
          </table></div>
        </div>
        <p class="scan-hint">${icon('barcode', 16)} يمكنك مسح الباركود في أي وقت — اختصارات: <b>F2</b> نقطة البيع، <b>F9</b> إتمام البيع، <b>F4</b> المبلغ المدفوع</p>
      </section>
      <aside class="pos-side card card-pad" id="pos-side"></aside>
    </div>`;

  const search = $('#pos-search', root);
  medicinePicker(search, (m) => {
    addMedicine(m);
    renderCart();
    search.focus();
  });

  async function scan(code) {
    try {
      const m = await GET('/api/medicines/barcode/' + encodeURIComponent(code));
      addMedicine(m);
      renderCart();
    } catch (err) {
      toast(`${err.message}: ${code}`, 'error');
    }
  }

  function renderCart() {
    const body = $('#cart-body', root);
    body.innerHTML = cart.items.length
      ? cart.items
          .map(
            (it, i) => html`<tr>
              <td>${i + 1}</td>
              <td><b>${it.medicine.name}</b>
                ${it.medicine.requires_prescription ? html` <span class="badge warn">بوصفة</span>` : ''}
                <div class="muted"><small>${it.medicine.generic_name || ''} ${it.medicine.nearest_expiry ? html`· ينتهي ${ltr(it.medicine.nearest_expiry)}` : ''}</small></div></td>
              <td>${num(it.medicine.stock)}</td>
              <td><div class="qty">
                <button type="button" data-dec="${i}" aria-label="إنقاص">−</button>
                <input type="number" min="1" max="${it.medicine.stock}" value="${it.quantity}" data-qty="${i}">
                <button type="button" data-inc="${i}" aria-label="زيادة">+</button></div></td>
              <td>${isAdmin()
                ? html`<input class="price-input" type="number" min="0" step="any" value="${it.unit_price}" data-price="${i}">`
                : num(it.unit_price)}</td>
              <td class="num"><b>${num(it.quantity * it.unit_price)}</b></td>
              <td><button class="icon-btn" data-del="${i}" title="حذف">${icon('trash', 18)}</button></td>
            </tr>`
          )
          .join('')
      : html`<tr><td colspan="7"><div class="empty">السلة فارغة — امسح باركود أو ابحث عن دواء للبدء</div></td></tr>`;
    renderSide();
  }

  function renderSide() {
    const side = $('#pos-side', root);
    const t = total();
    const paid = cart.paid === '' ? null : Number(cart.paid);
    const change = paid == null ? null : Math.round((paid - t) * 100) / 100;
    side.innerHTML = html`
      <div class="field"><span>العميل</span>
        ${cart.customer
          ? html`<div><span class="chip">${cart.customer.name}<button data-clear-customer title="إزالة">✕</button></span></div>`
          : html`<div class="btn-row" style="flex-wrap:nowrap"><input id="cust-search" placeholder="ابحث بالاسم أو الهاتف (اختياري)">
              <button class="btn sm" id="new-customer" title="عميل جديد">${icon('plus', 16)}</button></div>`}
      </div>
      ${cart.prescription
        ? html`<div class="field"><span>الوصفة</span><div><span class="chip">وصفة رقم ${cart.prescription.id} — ${cart.prescription.doctor_name || ''}<button data-clear-rx title="إزالة">✕</button></span></div></div>`
        : ''}
      <hr style="border:0;border-top:1px solid var(--border);margin:6px 0 10px">
      <div class="pos-lines"><span>عدد الأصناف</span><b>${cart.items.length}</b></div>
      <div class="pos-lines"><span>المجموع</span><b>${moneyH(subtotal())}</b></div>
      ${isAdmin() ? html`<label class="field" style="margin:6px 0"><span>الخصم</span>
        <input type="number" min="0" step="any" id="discount" value="${cart.discount || ''}" placeholder="0"></label>` : ''}
      <div class="muted" style="text-align:center">الإجمالي</div>
      <div class="pos-total">${money(t)}</div>
      <div class="pay-methods">
        ${Object.entries(PAYMENT_LABELS).map(
          ([k, label]) => html`<label><input type="radio" name="pm" value="${k}" ${cart.payment_method === k ? 'checked' : ''}>${label}</label>`
        )}
      </div>
      <label class="field"><span>${cart.payment_method === 'credit' ? 'المدفوع الآن (اختياري)' : 'المبلغ المدفوع'}</span>
        <input type="number" min="0" step="any" id="paid" value="${cart.paid}" placeholder="${t}" style="font-size:1.2rem"></label>
      ${cart.payment_method === 'cash' && change != null
        ? html`<div class="pos-change ${change < 0 ? 'neg' : ''}">${change < 0 ? `المبلغ ناقص: ${money(-change)}` : `الباقي للعميل: ${money(change)}`}</div>`
        : ''}
      <button class="btn primary lg block" id="checkout" ${cart.items.length ? '' : 'disabled'}>إتمام البيع (F9)</button>
      <label class="check" style="margin-top:10px"><input type="checkbox" id="auto-print" ${lsGet('autoPrint', '1') === '1' ? 'checked' : ''}> طباعة الفاتورة تلقائياً</label>`;

    const custInput = $('#cust-search', side);
    if (custInput) customerPicker(custInput, (c) => {
      cart.customer = c;
      renderSide();
    });
  }

  // ----- Events -----
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    if (d.del !== undefined) cart.items.splice(Number(d.del), 1);
    else if (d.inc !== undefined) {
      const it = cart.items[Number(d.inc)];
      if (it.quantity < it.medicine.stock) it.quantity++;
      else toast(`الكمية المتوفرة ${it.medicine.stock} فقط`, 'error');
    } else if (d.dec !== undefined) {
      const it = cart.items[Number(d.dec)];
      if (it.quantity > 1) it.quantity--;
    } else if (d.clearCustomer !== undefined) cart.customer = null;
    else if (d.clearRx !== undefined) cart.prescription = null;
    else if (t.id === 'checkout') return checkout(t);
    else if (t.id === 'new-customer') return newCustomer();
    else return;
    renderCart();
  });

  root.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.qty !== undefined) {
      const it = cart.items[Number(el.dataset.qty)];
      let q = Math.floor(Number(el.value)) || 1;
      if (q > it.medicine.stock) {
        toast(`الكمية المتوفرة ${it.medicine.stock} فقط`, 'error');
        q = it.medicine.stock;
      }
      it.quantity = Math.max(1, q);
      renderCart();
    } else if (el.dataset.price !== undefined) {
      cart.items[Number(el.dataset.price)].unit_price = Math.max(0, Number(el.value) || 0);
      renderCart();
    } else if (el.name === 'pm') {
      cart.payment_method = el.value;
      renderSide();
    } else if (el.id === 'auto-print') lsSet('autoPrint', el.checked ? '1' : '0');
  });

  root.addEventListener('input', (e) => {
    const el = e.target;
    if (el.id === 'discount' || el.id === 'paid') {
      if (el.id === 'discount') cart.discount = el.value;
      else cart.paid = el.value;
      const pos = el.selectionStart;
      renderSide();
      const again = $('#' + el.id, root);
      again.focus();
      try {
        again.setSelectionRange(pos, pos);
      } catch {}
    }
  });

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.target.id === 'paid' || e.target.id === 'discount')) {
      e.preventDefault();
      checkout($('#checkout', root));
    }
  });

  async function newCustomer() {
    modal({
      title: 'عميل جديد',
      body: html`<form id="cf">
        <label class="field"><span>الاسم *</span><input name="name" required></label>
        <label class="field"><span>الهاتف</span><input name="phone" dir="ltr"></label>
        <button class="btn primary">حفظ واختيار</button></form>`,
      onMount(r, close) {
        $('#cf', r).addEventListener('submit', (e) => {
          e.preventDefault();
          busy(e.submitter, async () => {
            cart.customer = await POST('/api/customers', { name: e.target.name.value, phone: e.target.phone.value });
            close();
            renderSide();
          });
        });
      },
    });
  }

  async function loadPrescription() {
    let list;
    try {
      list = await GET('/api/prescriptions?status=pending');
    } catch (err) {
      return showError(err);
    }
    modal({
      title: 'صرف وصفة طبية',
      wide: true,
      body: list.length
        ? html`<div class="table-wrap"><table class="tbl"><thead><tr><th>#</th><th>المريض</th><th>الطبيب</th><th>التاريخ</th><th>الأصناف</th><th></th></tr></thead><tbody>
            ${list.map((p) => html`<tr><td>${p.id}</td><td>${p.customer_name || p.patient_name}</td><td>${p.doctor_name || ''}</td>
              <td>${dateOnly(p.rx_date)}</td><td>${p.item_count}</td><td><button class="btn sm primary" data-rx="${p.id}">صرف</button></td></tr>`)}
          </tbody></table></div>`
        : html`<div class="empty">لا توجد وصفات بانتظار الصرف. <a href="#/prescriptions">إضافة وصفة</a></div>`,
      onMount(r, close) {
        r.addEventListener('click', async (e) => {
          const b = e.target.closest('[data-rx]');
          if (!b) return;
          try {
            const rx = await GET('/api/prescriptions/' + b.dataset.rx);
            cart.items = [];
            const missing = [];
            for (const it of rx.items) {
              const m = await GET('/api/medicines/' + it.medicine_id);
              if (!(m.sell_price > 0)) missing.push(`${m.name} (بدون سعر بيع)`);
              else if (m.stock <= 0) missing.push(m.name);
              else {
                if (m.stock < it.quantity) missing.push(`${m.name} (المتوفر ${m.stock} من ${it.quantity})`);
                cart.items.push({ medicine: m, quantity: Math.min(it.quantity, m.stock), unit_price: m.sell_price });
              }
            }
            cart.prescription = rx;
            if (rx.customer_id) cart.customer = { id: rx.customer_id, name: rx.customer_name };
            close();
            renderCart();
            if (missing.length) toast('أصناف غير متوفرة بالكامل:\n' + missing.join('\n'), 'error');
          } catch (err) {
            showError(err);
          }
        });
      },
    });
  }

  async function checkout(btn) {
    if (!cart.items.length || btn?.disabled) return;
    const t = total();
    if (discountValue() > subtotal()) return toast('الخصم أكبر من المجموع', 'error');
    if (cart.payment_method === 'cash' && cart.paid !== '' && Number(cart.paid) < t) return toast('المبلغ المدفوع أقل من الإجمالي', 'error');
    if (cart.payment_method === 'credit' && !cart.customer) return toast('البيع الآجل يتطلب اختيار عميل', 'error');
    const needRx = cart.items.filter((i) => i.medicine.requires_prescription);
    let rxConfirmed = false;
    if (needRx.length && !cart.prescription) {
      const ok = await confirmDialog(
        `الأصناف التالية تتطلب وصفة طبية:\n${needRx.map((i) => '• ' + i.medicine.name).join('\n')}\n\nهل تأكدت من وجود وصفة؟`,
        { okText: 'نعم، متابعة البيع' }
      );
      if (!ok) return;
      rxConfirmed = true; // recorded on the invoice by the server
    }
    await busy(btn, async () => {
      const sale = await POST('/api/sales', {
        items: cart.items.map((i) => ({ medicine_id: i.medicine.id, quantity: i.quantity, unit_price: i.unit_price })),
        customer_id: cart.customer?.id,
        prescription_id: cart.prescription?.id,
        rx_confirmed: rxConfirmed,
        discount: isAdmin() ? Number(cart.discount) || 0 : 0,
        payment_method: cart.payment_method,
        paid: cart.paid === '' ? (cart.payment_method === 'credit' ? 0 : t) : Number(cart.paid),
      });
      Object.assign(cart, { items: [], customer: null, prescription: null, discount: 0, payment_method: 'cash', paid: '' });
      renderCart();
      refreshBadges();
      if (lsGet('autoPrint', '1') === '1') printReceipt(sale);
      done(sale);
    });
  }

  function done(sale) {
    modal({
      title: `تم البيع — فاتورة رقم ${sale.invoice_no}`,
      body: html`<div style="text-align:center">
        <div class="muted">الإجمالي</div><div class="pos-total">${money(sale.total)}</div>
        ${sale.change_due > 0 ? html`<div class="pos-change">الباقي للعميل: ${money(sale.change_due)}</div>` : ''}
        ${sale.total - sale.paid > 0 ? html`<div class="pos-change neg">متبقي على العميل: ${money(sale.total - sale.paid)}</div>` : ''}
      </div>`,
      actions: html`<button class="btn primary" data-new autofocus>بيع جديد (Enter)</button>
        <button class="btn" data-print>${icon('print')} طباعة الفاتورة</button>
        <a class="btn" href="#/sales/${sale.id}" data-close>عرض الفاتورة</a>`,
      onMount(r, close) {
        $('[data-print]', r).addEventListener('click', () => printReceipt(sale));
        $('[data-new]', r).addEventListener('click', () => {
          close();
          $('#pos-search')?.focus();
        });
        $('[data-new]', r).focus();
      },
    });
  }

  $('#new-sale').addEventListener('click', async () => {
    if (cart.items.length && !(await confirmDialog('سيتم إفراغ السلة الحالية. متابعة؟'))) return;
    Object.assign(cart, { items: [], customer: null, prescription: null, discount: 0, payment_method: 'cash', paid: '' });
    renderCart();
    search.focus();
  });
  $('#load-rx').addEventListener('click', loadPrescription);

  const stopScanner = listenForScanner(scan);
  const onKey = (e) => {
    if (document.querySelector('.modal-backdrop')) return;
    if (e.key === 'F9') {
      e.preventDefault();
      checkout($('#checkout', root));
    } else if (e.key === 'F4') {
      e.preventDefault();
      $('#paid', root)?.focus();
    }
  };
  document.addEventListener('keydown', onKey);

  renderCart();
  search.focus();
  return () => {
    stopScanner();
    document.removeEventListener('keydown', onKey);
  };
}
