// Point of sale: barcode scanning, cart, payment, receipt printing.
import {
  GET, bgGET, POST, html, $, $$, num, money, moneyH, modal, confirmDialog, showError, toast, busy, state,
  PAYMENT_LABELS, dateOnly, isAdmin, ltr, packOf, stockText, stripName, BOX, boxLabel, splitParts, canEditSalePrice,
} from '../core.js';
import { setHeader, refreshBadges } from '../main.js';
import { medicinePicker, customerPicker, listenForScanner, listenForPhoneScanner } from '../widgets.js';
import { noteActivity } from '../session.js';
import { printReceipt } from '../receipt.js';
import { sendSaleWhatsApp } from '../whatsapp.js';
import { icon } from '../icons.js';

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
const lsDel = (k) => {
  try {
    localStorage.removeItem(k);
  } catch {}
};

// The payment buttons of the till. "Cash for Bankak" is not a payment method of a sale: the customer takes cash
// from the drawer and transfers the same amount (plus the cart total, if any) by Bankak; the sale itself is
// then paid by Bankak.
const POS_METHODS = { ...PAYMENT_LABELS, exchange: 'كاش مقابل بنكك' };

// The open cart is saved in this browser, one per user, so it survives switching pages, a refresh, a new tab
// and closing the browser. Every POS tab of the same user shows the same cart: a change in one tab reaches
// the others through the `storage` event. It is kept until the sale is completed or "بيع جديد" empties it.
const emptyCart = () => ({
  items: [], customer: null, prescription: null, discount: 0, payment_method: 'cash', paid: '', bank_ref: '', bank_amount: '', cash_out: '',
});
const cart = emptyCart();
const cartKey = () => `posCart:${state.user?.id ?? ''}`;
const isBlankCart = () => !cart.items.length && !cart.customer && !cart.prescription;

function saveCart() {
  if (!state.user) return;
  if (isBlankCart()) return lsDel(cartKey());
  const data = {
    ...cart,
    items: cart.items.map((i) => ({ medicine: i.medicine, quantity: i.quantity, unit_price: i.unit_price, pack: !!i.pack })),
    customer: cart.customer && { id: cart.customer.id, name: cart.customer.name },
    prescription: cart.prescription && {
      id: cart.prescription.id, doctor_name: cart.prescription.doctor_name,
      customer_id: cart.prescription.customer_id, customer_name: cart.prescription.customer_name,
    },
  };
  const text = JSON.stringify(data);
  if (lsGet(cartKey(), null) !== text) lsSet(cartKey(), text);
}

/** Replace the cart with the one saved for the logged-in user (an empty cart if none or unreadable). */
function loadCart() {
  const fresh = emptyCart();
  let d = null;
  try {
    d = JSON.parse(lsGet(cartKey(), 'null'));
  } catch {}
  if (d && typeof d === 'object') {
    fresh.items = (Array.isArray(d.items) ? d.items : [])
      .filter((i) => i && i.medicine && Number.isInteger(i.medicine.id) && Number(i.quantity) >= 1)
      .map((i) => ({ medicine: i.medicine, quantity: Math.floor(Number(i.quantity)), unit_price: Number(i.unit_price) || 0, pack: !!i.pack }));
    // Without permission to change prices (e.g. the admin removed it), lines go back to the list price.
    if (!canEditSalePrice()) fresh.items.forEach((i) => (i.unit_price = listPrice(i.medicine, i.pack)));
    if (d.customer && Number.isInteger(d.customer.id)) fresh.customer = d.customer;
    if (d.prescription && Number.isInteger(d.prescription.id)) fresh.prescription = d.prescription;
    if (POS_METHODS[d.payment_method]) fresh.payment_method = d.payment_method;
    for (const k of ['discount', 'paid', 'bank_ref', 'bank_amount', 'cash_out']) {
      if (typeof d[k] === 'string' || typeof d[k] === 'number') fresh[k] = d[k];
    }
  }
  Object.assign(cart, fresh);
}

function clearCart() {
  Object.assign(cart, emptyCart());
  saveCart();
}

const subtotal = () => Math.round(cart.items.reduce((a, i) => a + i.quantity * i.unit_price, 0) * 100) / 100;
const discountValue = () => (isAdmin() ? Number(cart.discount) || 0 : 0);
const total = () => Math.max(0, Math.round((subtotal() - discountValue()) * 100) / 100);
// Split payment ("بنكك + نقداً"): the Bankak amount typed by the cashier, and the rest that is paid in cash.
const isSplit = () => cart.payment_method === 'split';
const bankAmount = () => (isSplit() ? Number(cart.bank_amount) || 0 : 0);
const cashDue = () => Math.max(0, Math.round((total() - bankAmount()) * 100) / 100);
// Cash for Bankak: the cash handed to the customer, and the one Bankak transfer that pays for it and the cart.
const isExchange = () => cart.payment_method === 'exchange';
const cashOut = () => (isExchange() ? Math.max(0, Number(cart.cash_out) || 0) : 0);
const transferTotal = () => Math.round((total() + cashOut()) * 100) / 100;

// A cart line sells whole boxes (`pack`, quantity in boxes, price per box) or strips / single units.
// Stock is counted in strips and shared by the box line and the strip line of the same medicine.
const perLine = (it) => (it.pack ? packOf(it.medicine) : 1);
const listPrice = (m, pack) => (pack ? m.pack_price : m.sell_price);
const lineUnit = (it) => (packOf(it.medicine) > 1 ? (it.pack ? BOX : stripName(it.medicine)) : '');
/** Most of this line's unit that can still be sold, after the other lines of the same medicine. */
function maxQty(it) {
  const others = cart.items.filter((x) => x !== it && x.medicine.id === it.medicine.id).reduce((a, x) => a + x.quantity * perLine(x), 0);
  return Math.max(0, Math.floor((it.medicine.stock - others) / perLine(it)));
}
const availableText = (it) => `${num(maxQty(it))} ${lineUnit(it)}`.trim();
/** New medicines with boxes are added as a box when a whole box is in stock, otherwise as a strip. */
const defaultPack = (m) => packOf(m) > 1 && m.pack_price > 0 && (m.stock >= packOf(m) || !(m.sell_price > 0));

function addMedicine(m, qty = 1, pack = defaultPack(m)) {
  if (!(listPrice(m, pack) > 0)) {
    toast(`لم يُحدد ${pack ? 'سعر العلبة' : 'سعر بيع'} لـ "${m.name}" — حدده من صفحة الأدوية أولاً`, 'error');
    return;
  }
  if (m.stock <= 0) {
    toast(`"${m.name}" غير متوفر في المخزون`, 'error');
    return;
  }
  // Follow a new list price, unless the admin typed a different price for the line.
  for (const it of cart.items.filter((i) => i.medicine.id === m.id)) {
    if (!canEditSalePrice() || it.unit_price === listPrice(it.medicine, it.pack)) it.unit_price = listPrice(m, it.pack);
    it.medicine = m;
  }
  let line = cart.items.find((i) => i.medicine.id === m.id && i.pack === pack);
  if (!line) {
    line = { medicine: m, quantity: 0, unit_price: listPrice(m, pack), pack };
    cart.items.push(line);
  }
  const max = maxQty(line);
  if (line.quantity + qty > max) toast(`المتوفر من "${m.name}": ${availableText(line)} فقط`, 'error');
  line.quantity = Math.min(line.quantity + qty, max);
  if (!line.quantity) cart.items.splice(cart.items.indexOf(line), 1);
}

/** Sell a cart line by the box instead of the strip, or the other way round. */
function switchUnit(i, pack) {
  const it = cart.items[i];
  if (!it || it.pack === pack) return;
  const m = it.medicine;
  if (!(listPrice(m, pack) > 0)) return toast(`لم يُحدد ${pack ? 'سعر العلبة' : 'سعر بيع'} لـ "${m.name}"`, 'error');
  cart.items.splice(i, 1);
  addMedicine(m, it.quantity, pack);
  if (!cart.items.some((x) => x.medicine.id === m.id && x.pack === pack)) {
    cart.items.splice(i, 0, it); // not even one box in stock: keep the line as it was
  }
}

export default async function pos(root) {
  // Another tab (or an earlier visit) may have changed the saved cart: it is the one to continue.
  loadCart();
  // Every sale belongs to a cash-drawer shift: ask for the opening count before selling.
  const { shift } = await GET('/api/shifts/current');
  if (!shift) {
    setHeader('نقطة البيع');
    root.innerHTML = html`<form class="card" id="open-shift" style="max-width:460px;margin:30px auto">
      <header><h3>افتح الوردية للبدء</h3></header>
      <div class="card-pad">
        <div class="alert-box">عدّ النقد الموجود في الدرج الآن (الفكّة) وأدخله، ثم ابدأ البيع. عند نهاية الوردية أغلقها من صفحة "الوردية والصندوق".</div>
        <label class="field"><span>النقد الموجود في الدرج الآن</span><input name="opening_cash" type="text" inputmode="decimal" autocomplete="off" data-money min="0" value="0" required autofocus style="font-size:1.2rem"></label>
        <button class="btn primary block">فتح الوردية وبدء البيع</button>
      </div></form>`;
    $('#open-shift', root).addEventListener('submit', (e) => {
      e.preventDefault();
      busy(e.submitter, async () => {
        await POST('/api/shifts/open', { opening_cash: e.target.opening_cash.value });
        toast('تم فتح الوردية');
        window.dispatchEvent(new HashChangeEvent('hashchange')); // reload this page as the POS
      });
    });
    return;
  }
  setHeader('نقطة البيع', html`<button class="btn" id="new-sale">${icon('plus')} بيع جديد</button>
    <button class="btn" id="load-rx">${icon('rx')} صرف وصفة</button>
    <button class="btn" id="phone-scan" title="استخدم كاميرا الهاتف لمسح الباركود إلى هذه السلة">${icon('barcode')} ماسح الهاتف</button>`);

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

  // Keep the cart on the current list prices and stock: the admin may change a price while an item is in
  // the cart. Returns the notices shown (empty when nothing changed).
  async function syncPrices() {
    if (!cart.items.length) return [];
    let rows;
    try {
      rows = await bgGET('/api/medicines/prices?ids=' + cart.items.map((i) => i.medicine.id).join(','));
    } catch {
      return []; // the server checks the prices again at checkout
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    const notes = [];
    cart.items = cart.items.filter((it) => {
      const r = byId.get(it.medicine.id);
      const now = r && listPrice(r, it.pack);
      if (!r || !r.active || !(now > 0) || (it.pack && packOf(r) === 1)) {
        notes.push(`أُزيل "${it.medicine.name}"${it.pack ? ` (${BOX})` : ''} من السلة: لم يعد متاحاً للبيع`);
        return false;
      }
      const old = listPrice(it.medicine, it.pack);
      if (now !== old) {
        if (!canEditSalePrice() || it.unit_price === old) it.unit_price = now;
        notes.push(`تغيّر سعر "${r.name}"${lineUnit(it) ? ` (${lineUnit(it)})` : ''} من ${num(old)} إلى ${num(now)}`);
      }
      it.medicine = { ...it.medicine, sell_price: r.sell_price, pack_price: r.pack_price, pack_size: r.pack_size, stock: r.stock };
      return true;
    });
    // Stock after the price pass, so the box and strip lines of a medicine share the new stock.
    for (const it of [...cart.items]) {
      const max = maxQty(it);
      if (max <= 0) {
        notes.push(`أُزيل "${it.medicine.name}"${lineUnit(it) ? ` (${lineUnit(it)})` : ''} من السلة: الكمية غير متوفرة`);
        cart.items.splice(cart.items.indexOf(it), 1);
      } else if (it.quantity > max) {
        it.quantity = max;
        notes.push(`الكمية المتوفرة من "${it.medicine.name}" أصبحت ${availableText(it)}`);
      }
    }
    if (notes.length && alive) {
      renderCart();
      toast(notes.join('\n'), 'warn');
    }
    return notes;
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
                <div class="muted"><small>${it.medicine.generic_name || ''} ${it.medicine.nearest_expiry ? html`· ينتهي ${ltr(it.medicine.nearest_expiry)}` : ''}</small></div>
                ${packOf(it.medicine) > 1
                  ? html`<div class="seg unit-switch" role="group" aria-label="البيع بالعلبة أو بال${stripName(it.medicine)}">
                      <button type="button" class="${it.pack ? 'active' : ''}" data-unit="${i}" data-pack="1">${boxLabel(it.medicine)}</button>
                      <button type="button" class="${it.pack ? '' : 'active'}" data-unit="${i}" data-pack="0">${stripName(it.medicine)}</button></div>`
                  : ''}</td>
              <td>${stockText(it.medicine.stock, it.medicine)}</td>
              <td><div class="qty">
                <button type="button" data-dec="${i}" aria-label="إنقاص">−</button>
                <input type="number" min="1" max="${maxQty(it)}" value="${it.quantity}" data-qty="${i}">
                <button type="button" data-inc="${i}" aria-label="زيادة">+</button></div>
                ${lineUnit(it) ? html`<small class="muted">${lineUnit(it)}</small>` : ''}</td>
              <td>${canEditSalePrice()
                ? html`<input class="price-input" type="text" inputmode="decimal" autocomplete="off" data-money min="0" value="${it.unit_price}" data-price="${i}">`
                : num(it.unit_price)}${lineUnit(it) ? html`<small class="muted"> / ${lineUnit(it)}</small>` : ''}</td>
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
        <input type="text" inputmode="decimal" autocomplete="off" data-money min="0" id="discount" value="${cart.discount || ''}" placeholder="0"></label>` : ''}
      <div class="muted" style="text-align:center">الإجمالي</div>
      <div class="pos-total" id="pos-total"></div>
      <div class="pay-methods">
        ${Object.entries(POS_METHODS).map(
          ([k, label]) => html`<label><input type="radio" name="pm" value="${k}" ${cart.payment_method === k ? 'checked' : ''}>${label}</label>`
        )}
      </div>
      ${isSplit() ? html`<label class="field"><span>المبلغ المحوّل ببنكك *</span>
        <input type="text" inputmode="decimal" autocomplete="off" data-money min="0" id="bank-amount" value="${cart.bank_amount}" placeholder="مثال: 5000" style="font-size:1.2rem"></label>` : ''}
      ${isExchange() ? html`<label class="field"><span>الكاش المُعطى للعميل من الدرج *</span>
        <input type="text" inputmode="decimal" autocomplete="off" data-money min="0" id="cash-out" value="${cart.cash_out}" placeholder="مثال: 10000" style="font-size:1.2rem"></label>` : ''}
      ${cart.payment_method === 'bank' || isSplit() || isExchange() ? html`<label class="field"><span>رقم عملية بنكك — أكثر من رقم؟ افصل بفاصلة ${isExchange() ? '*' : '(اختياري)'}</span>
        <input id="bank-ref" maxlength="250" autocapitalize="characters" spellcheck="false" dir="ltr" autocomplete="off" value="${cart.bank_ref || ''}" placeholder="مثال: 4821, 7390" style="letter-spacing:.1em;font-size:1.1rem"></label>` : ''}
      ${isSplit() ? html`<div class="pos-lines" id="split-cash"></div>` : ''}
      ${isExchange()
        ? html`<div id="exchange-sum"></div>`
        : html`<label class="field"><span>${cart.payment_method === 'credit' ? 'المدفوع الآن (اختياري)' : isSplit() ? 'النقد المستلم من العميل' : 'المبلغ المدفوع'}</span>
            <input type="text" inputmode="decimal" autocomplete="off" data-money min="0" id="paid" value="${cart.paid}" style="font-size:1.2rem"></label>`}
      <div id="pos-change"></div>
      <button class="btn primary lg block" id="checkout" ${cart.items.length || isExchange() ? '' : 'disabled'}>${
        isExchange() && !cart.items.length ? 'صرف الكاش (F9)' : 'إتمام البيع (F9)'}</button>
      <label class="check" style="margin-top:10px"><input type="checkbox" id="auto-print" ${lsGet('autoPrint', '1') === '1' ? 'checked' : ''}> طباعة الفاتورة تلقائياً</label>`;

    const custInput = $('#cust-search', side);
    if (custInput) customerPicker(custInput, (c) => {
      cart.customer = c;
      renderSide();
    });
    renderTotals();
  }

  // The figures that depend on the discount / paid boxes. Updated in place while typing: rebuilding
  // the panel would replace the box being typed in and throw the cursor back to the start.
  function renderTotals() {
    saveCart(); // every change to the cart or the payment boxes ends up here
    const t = total();
    const due = cashDue();
    const paid = cart.paid === '' ? null : Number(cart.paid);
    const change = paid == null ? null : Math.round((paid - due) * 100) / 100;
    $('#pos-total', root).textContent = money(t);
    if ($('#paid', root)) $('#paid', root).placeholder = due;
    const ex = $('#exchange-sum', root);
    if (ex) {
      ex.innerHTML = html`
        ${cart.items.length ? html`<div class="pos-lines"><span>الأدوية</span><b>${moneyH(t)}</b></div>` : ''}
        <div class="pos-lines"><span>كاش للعميل من الدرج</span><b>${moneyH(cashOut())}</b></div>
        <div class="pos-change">يحوّل العميل ببنكك: ${money(transferTotal())}</div>
        <p class="muted" style="margin:4px 0 8px"><small>تأكد من وصول التحويل قبل تسليم الكاش.</small></p>`;
    }
    const split = $('#split-cash', root);
    if (split) {
      const b = bankAmount();
      split.innerHTML = b > 0 && b < t
        ? html`<span>الباقي نقداً</span><b>${moneyH(due)}</b>`
        : html`<span class="text-danger">${b >= t && b > 0 ? 'مبلغ بنكك يغطي الإجمالي — اختر "تحويل بنكي"' : 'أدخل المبلغ المحوّل ببنكك'}</span>`;
    }
    $('#pos-change', root).innerHTML =
      (cart.payment_method === 'cash' || isSplit()) && change != null
        ? html`<div class="pos-change ${change < 0 ? 'neg' : ''}">${change < 0 ? `المبلغ ناقص: ${money(-change)}` : `الباقي للعميل: ${money(change)}`}</div>`
        : '';
  }

  // ----- Events -----
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    if (d.del !== undefined) cart.items.splice(Number(d.del), 1);
    else if (d.unit !== undefined) switchUnit(Number(d.unit), d.pack === '1');
    else if (d.inc !== undefined) {
      const it = cart.items[Number(d.inc)];
      if (it.quantity < maxQty(it)) it.quantity++;
      else toast(`الكمية المتوفرة ${availableText(it)} فقط`, 'error');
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
      if (q > maxQty(it)) {
        toast(`الكمية المتوفرة ${availableText(it)} فقط`, 'error');
        q = maxQty(it);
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
    if (el.id === 'discount' || el.id === 'paid' || el.id === 'bank-amount' || el.id === 'cash-out') {
      if (el.id === 'discount') cart.discount = el.value;
      else if (el.id === 'bank-amount') cart.bank_amount = el.value;
      else if (el.id === 'cash-out') cart.cash_out = el.value;
      else cart.paid = el.value;
      renderTotals();
    } else if (el.id === 'bank-ref') {
      cart.bank_ref = el.value.trim();
      saveCart();
    }
  });

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && ['paid', 'discount', 'bank-ref', 'bank-amount', 'cash-out'].includes(e.target.id)) {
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

  // How to use a phone camera as the scanner for this screen.
  async function phoneScannerHelp() {
    let info;
    try {
      info = await GET('/api/scanner/info');
    } catch (err) {
      return showError(err);
    }
    const body = info.urls.length
      ? html`<ol class="steps">
          <li>اربط الهاتف بنفس شبكة الواي فاي (أو Tailscale) التي يتصل بها هذا الكمبيوتر. لا يلزم إنترنت.</li>
          <li>افتح هذا العنوان في متصفح الهاتف (Chrome أو Safari):
            ${info.urls.map((u) => html`<div class="scanner-url">${ltr(u)}</div>`)}</li>
          <li>في المرة الأولى تظهر رسالة <b>"الاتصال ليس خاصاً"</b>: اضغط <b>متقدم</b> ثم <b>المتابعة</b>. هذا طبيعي لأن الشهادة صادرة من هذا الكمبيوتر نفسه.</li>
          <li>سجّل الدخول <b>بنفس الحساب</b> المستخدم هنا (${state.user.full_name}) واسمح باستخدام الكاميرا.</li>
          <li>وجّه الكاميرا إلى الباركود: يُضاف الصنف إلى هذه السلة مباشرة ما دامت صفحة "نقطة البيع" مفتوحة.</li>
        </ol>
        <p class="muted">نصيحة: أضف الصفحة إلى الشاشة الرئيسية للهاتف لفتحها بسرعة.</p>`
      : html`<div class="alert-box warn">${info.https_port
          ? 'النظام الآن لا يقبل الاتصال إلا من هذا الكمبيوتر، فلا يستطيع الهاتف الوصول إليه.'
          : 'منفذ HTTPS اللازم لكاميرا الهاتف غير مفعّل على هذا الخادم.'}</div>
        <p>لتفعيل الهاتف عبر الواي فاي: تأكد أن ملف <b>start.bat</b> يحتوي السطر <span class="ltr">set "HTTPS_HOST=0.0.0.0"</span>،
        ثم أغلق النافذة السوداء وشغّل النظام من جديد، وافتح هذه النافذة مرة أخرى لترى العنوان.
        (أو شغّله بملف <b>start-phone.bat</b> عبر Tailscale.)</p>`;
    modal({ title: 'استخدام الهاتف كماسح باركود', body, actions: html`<button class="btn" data-close>إغلاق</button>` });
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
            // Prescription quantities are strips; a whole number of boxes goes in the cart as boxes.
            for (const it of rx.items) {
              const m = await GET('/api/medicines/' + it.medicine_id);
              const n = packOf(m);
              const pack = n > 1 && it.quantity % n === 0 && m.pack_price > 0 && (m.stock >= it.quantity || !(m.sell_price > 0));
              const qty = pack ? it.quantity / n : it.quantity;
              if (!(listPrice(m, pack) > 0)) missing.push(`${m.name} (بدون سعر بيع)`);
              else if (m.stock < (pack ? n : 1)) missing.push(m.name);
              else {
                const line = { medicine: m, quantity: qty, unit_price: listPrice(m, pack), pack };
                cart.items.push(line);
                if (maxQty(line) < qty) {
                  missing.push(`${m.name} (المتوفر ${stockText(m.stock, m)} من ${stockText(it.quantity, m)})`);
                  line.quantity = maxQty(line);
                }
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
    if ((!cart.items.length && !isExchange()) || btn?.disabled) return;
    if (isExchange()) {
      if (!(cashOut() > 0)) {
        $('#cash-out', root)?.focus();
        return toast('أدخل مبلغ الكاش المُعطى للعميل', 'error');
      }
      if (!cart.bank_ref) {
        $('#bank-ref', root)?.focus();
        return toast('رقم عملية بنكك مطلوب عند صرف كاش', 'error');
      }
      if (!cart.items.length) return exchangeOnly(btn);
    }
    const t = total();
    if (discountValue() > subtotal()) return toast('الخصم أكبر من المجموع', 'error');
    if (cart.payment_method === 'cash' && cart.paid !== '' && Number(cart.paid) < t) return toast('المبلغ المدفوع أقل من الإجمالي', 'error');
    if (isSplit()) {
      const b = bankAmount();
      if (!(b > 0) || b >= t) {
        $('#bank-amount', root)?.focus();
        return toast(b >= t ? 'مبلغ بنكك يغطي الإجمالي — اختر "تحويل بنكي"' : 'أدخل المبلغ المحوّل ببنكك', 'error');
      }
      if (cart.paid !== '' && Number(cart.paid) < cashDue()) return toast(`النقد المستلم أقل من الباقي (${money(cashDue())})`, 'error');
    }
    if (cart.payment_method === 'credit' && !cart.customer) return toast('البيع الآجل يتطلب اختيار عميل', 'error');
    const bankRef = cart.payment_method === 'bank' || isSplit() || isExchange() ? cart.bank_ref : '';
    // One or more numbers (several transfers), separated by commas, spaces, "+" or "/"; each 4-20 letters/digits.
    const refs = bankRef ? bankRef.replace(/-/g, '').split(/[\s,\u060c;+/]+/).filter(Boolean) : [];
    if (refs.some((r) => !/^[A-Za-z0-9\u0660-\u0669\u06f0-\u06f9]{4,20}$/.test(r))) {
      $('#bank-ref', root)?.focus();
      return toast('كل رقم عملية بنكك من 4 إلى 20 خانة (أرقام أو حروف إنجليزية)، وافصل بين الأرقام بفاصلة أو مسافة', 'error');
    }
    const needRx = [...new Set(cart.items.filter((i) => i.medicine.requires_prescription).map((i) => i.medicine.name))];
    let rxConfirmed = false;
    if (needRx.length && !cart.prescription) {
      const ok = await confirmDialog(
        `الأصناف التالية تتطلب وصفة طبية:\n${needRx.map((name) => '• ' + name).join('\n')}\n\nهل تأكدت من وجود وصفة؟`,
        { okText: 'نعم، متابعة البيع' }
      );
      if (!ok) return;
      rxConfirmed = true; // recorded on the invoice by the server
    }
    await busy(btn, async () => {
      // A price changed since the item was added: show the new total and let the cashier confirm it first.
      if ((await syncPrices()).length) return;
      let sale;
      try {
        sale = await postSale(rxConfirmed, bankRef, t);
      } catch (err) {
        // The price changed in the moment between the check above and the sale.
        if (err.status === 409 && err.details?.some((d) => d.medicine_id) && (await syncPrices()).length) return;
        throw err;
      }
      clearCart();
      renderCart();
      refreshBadges();
      if (lsGet('autoPrint', '1') === '1') printReceipt(sale);
      done(sale);
    });
  }

  // `list_price` is the price this screen showed; the server refuses the sale if it is no longer current.
  function postSale(rxConfirmed, bankRef, t) {
    return POST('/api/sales', {
      items: cart.items.map((i) => ({
        medicine_id: i.medicine.id, quantity: i.quantity, pack: !!i.pack, unit_price: i.unit_price,
        list_price: listPrice(i.medicine, i.pack),
      })),
      customer_id: cart.customer?.id,
      prescription_id: cart.prescription?.id,
      rx_confirmed: rxConfirmed,
      bank_ref: bankRef,
      discount: isAdmin() ? Number(cart.discount) || 0 : 0,
      // Cash for Bankak with a cart: the sale is paid in full by Bankak, and the cash goes with it.
      payment_method: isExchange() ? 'bank' : cart.payment_method,
      cash_out: isExchange() ? cashOut() : undefined,
      bank_amount: isSplit() ? bankAmount() : undefined,
      paid: isExchange() ? t : cart.paid === '' ? (cart.payment_method === 'credit' ? 0 : cashDue()) : Number(cart.paid),
    });
  }

  // Cash for Bankak with an empty cart: only the cash leaves the drawer, against the customer's transfer.
  async function exchangeOnly(btn) {
    const amount = cashOut();
    const ref = cart.bank_ref;
    const ok = await confirmDialog(`صرف ${money(amount)} كاش من الدرج مقابل تحويل بنكك بنفس المبلغ؟\nرقم العملية: ${ref}`,
      { okText: 'صرف الكاش' });
    if (!ok) return;
    await busy(btn, async () => {
      await POST('/api/cash-exchanges', { amount, bank_ref: ref });
      clearCart();
      renderCart();
      modal({
        title: 'تم صرف الكاش مقابل بنكك',
        body: html`<div style="text-align:center"><div class="muted">سلّم العميل</div><div class="pos-total">${money(amount)}</div>
          <div class="muted">مقابل تحويل بنكك رقم <b>${ltr(ref)}</b></div></div>`,
        actions: html`<button class="btn primary" data-close autofocus>تم</button>`,
      });
    });
  }

  function done(sale) {
    modal({
      title: `تم البيع — فاتورة رقم ${sale.invoice_no}`,
      body: html`<div style="text-align:center">
        <div class="muted">الإجمالي</div><div class="pos-total">${money(sale.total)}</div>
        ${sale.payment_method === 'split' ? html`<div class="muted">ببنكك ${money(splitParts(sale).bank)} · نقداً ${money(splitParts(sale).cash)}</div>` : ''}
        ${sale.change_due > 0 ? html`<div class="pos-change">الباقي للعميل: ${money(sale.change_due)}</div>` : ''}
        ${sale.cash_out > 0 ? html`<div class="pos-change">سلّم العميل كاش: ${money(sale.cash_out)}</div>
          <div class="muted">إجمالي تحويل بنكك: ${money(sale.total + sale.cash_out)}</div>` : ''}
        ${sale.total - sale.paid > 0 ? html`<div class="pos-change neg">متبقي على العميل: ${money(sale.total - sale.paid)}</div>` : ''}
      </div>`,
      actions: html`<button class="btn primary" data-new autofocus>بيع جديد (Enter)</button>
        <button class="btn" data-print>${icon('print')} طباعة الفاتورة</button>
        <button class="btn" data-wa>إرسال واتساب</button>
        <a class="btn" href="#/sales/${sale.id}" data-close>عرض الفاتورة</a>`,
      onMount(r, close) {
        $('[data-print]', r).addEventListener('click', () => printReceipt(sale));
        $('[data-wa]', r).addEventListener('click', () => sendSaleWhatsApp(sale));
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
    clearCart();
    renderCart();
    search.focus();
  });
  $('#load-rx').addEventListener('click', loadPrescription);
  $('#phone-scan').addEventListener('click', phoneScannerHelp);

  const stopScanner = listenForScanner(scan);
  // Codes scanned with the phone camera land in this cart (the phone picks this screen).
  const stopPhoneScanner = listenForPhoneScanner(async (code) => {
    noteActivity(); // the user is working, just not on this PC's keyboard
    await scan(code);
  });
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

  // Pick up price changes: when coming back to this page (the cart survives page switches),
  // when the window regains focus, and every 20 seconds while the cart has items.
  let alive = true;
  const onFocus = () => syncPrices();
  window.addEventListener('focus', onFocus);
  // The same user changed the cart in another tab: show that cart here too.
  const onStorage = (e) => {
    if (e.key !== cartKey()) return;
    loadCart();
    renderCart();
  };
  window.addEventListener('storage', onStorage);
  const timer = setInterval(() => {
    if (cart.items.length && document.visibilityState === 'visible') syncPrices();
  }, 20000);

  renderCart();
  search.focus();
  syncPrices();
  return () => {
    alive = false;
    clearInterval(timer);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('storage', onStorage);
    stopScanner();
    stopPhoneScanner();
    document.removeEventListener('keydown', onKey);
  };
}
