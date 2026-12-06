'use strict';
const { bad, notFound, HttpError } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const cash = require('../cash');
const { packSize } = require('./inventory');

// 'split' = part Bankak transfer, the rest in cash.
const PAYMENT_METHODS = ['cash', 'bank', 'card', 'credit', 'split'];

function register(router, { db }) {
  // Pharmacists do not see purchase cost / profit.
  function forUser(sale, user) {
    if (sale && user.role !== 'admin') {
      delete sale.cost_total;
      sale.items.forEach((i) => delete i.cost_total);
    }
    return sale;
  }

  function loadSale(id) {
    const sale = db
      .prepare(
        `SELECT s.*, u.full_name AS user_name, c.name AS customer_name, c.phone AS customer_phone,
           r.full_name AS returned_by_name,
           COALESCE((SELECT SUM(x.amount) FROM cash_exchanges x WHERE x.sale_id = s.id), 0) AS cash_out
         FROM sales s JOIN users u ON u.id = s.user_id
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN users r ON r.id = s.returned_by
         WHERE s.id = ?`
      )
      .get(id);
    if (!sale) return null;
    sale.items = db
      .prepare(
        `SELECT si.*, m.name, m.barcode, m.unit, m.pack_size AS medicine_pack_size FROM sale_items si JOIN medicines m ON m.id = si.medicine_id
         WHERE si.sale_id = ? ORDER BY si.id`
      )
      .all(id);
    sale.payments = db
      .prepare(
        `SELECT p.id, p.amount, p.method, p.note, p.bank_ref, p.created_at, u.full_name AS user_name
         FROM sale_payments p JOIN users u ON u.id = p.user_id WHERE p.sale_id = ? ORDER BY p.id`
      )
      .all(id);
    // Cash for Bankak given with this sale; an admin can undo one while its shift is open.
    sale.cash_exchanges = db
      .prepare(
        `SELECT x.id, x.amount, x.bank_ref, sh.closed_at AS shift_closed_at
         FROM cash_exchanges x JOIN shifts sh ON sh.id = x.shift_id WHERE x.sale_id = ? ORDER BY x.id`
      )
      .all(id);
    return sale;
  }

  router.post('/api/sales', 'user', ({ body, user }) => {
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw bad('السلة فارغة');
    const payment_method = PAYMENT_METHODS.includes(body.payment_method) ? body.payment_method : 'cash';
    const bank_ref = payment_method === 'bank' || payment_method === 'split' ? v.bankRef(body.bank_ref) : null;
    // Cash for Bankak with a sale: the customer also takes this much cash and transfers it with the total.
    const cash_out = v.money(body.cash_out, 'الكاش المُعطى للعميل');
    if (cash_out > 0 && payment_method !== 'bank') throw bad('الكاش مقابل بنكك يكون مع الدفع الكامل ببنكك فقط');
    const customer_id = v.id(body.customer_id, 'العميل');
    const prescription_id = v.id(body.prescription_id, 'الوصفة');
    if (payment_method === 'credit' && !customer_id) throw bad('البيع الآجل يتطلب اختيار عميل');
    if (customer_id && !db.prepare('SELECT 1 FROM customers WHERE id = ?').get(customer_id)) throw bad('العميل غير موجود');
    if (prescription_id) {
      const rx = db.prepare('SELECT * FROM prescriptions WHERE id = ?').get(prescription_id);
      if (!rx) throw bad('الوصفة غير موجودة');
      if (rx.status !== 'pending') throw bad('هذه الوصفة تم صرفها أو إلغاؤها مسبقاً');
    }
    const today = v.today();
    const admin = user.role === 'admin';
    // An admin may sell at any price; a pharmacist the admin allowed may change a line's price, never below cost.
    const canPrice = admin || user.can_edit_sale_price === 1;
    const repriced = []; // prices a pharmacist changed, noted on the invoice for the admin
    const rxOnly = [];

    return transaction(db, () => {
      // Every sale belongs to the open cash-drawer shift, so the drawer can be reconciled when it closes.
      const shift = cash.requireShift(db);
      // Merge duplicate lines of the same medicine sold the same way. A line with `pack` sells whole boxes:
      // its quantity is boxes and its price per box. Other lines sell strips (or single units).
      const merged = new Map();
      for (const it of items) {
        const medicine_id = v.id(it.medicine_id, 'الدواء');
        if (!medicine_id) throw bad('صنف غير صحيح في السلة');
        const quantity = v.int(it.quantity, 'الكمية', { required: true, min: 1 });
        const pack = v.bool(it.pack) === 1;
        const key = `${medicine_id}:${pack ? 'box' : 'unit'}`;
        const prev = merged.get(key);
        merged.set(key, {
          medicine_id,
          pack,
          quantity: (prev?.quantity || 0) + quantity,
          unit_price: it.unit_price,
          list_price: it.list_price,
        });
      }
      const listPrice = (med, pack) => (pack ? med.pack_price : med.sell_price);

      // The sales screen sends the list price it showed. If the admin changed the price since, refuse the sale
      // so the cashier sees the new total before taking the money (the screen updates its cart from `details`).
      const changed = [];
      for (const it of merged.values()) {
        if (it.list_price === undefined || it.list_price === null || it.list_price === '') continue;
        const med = db.prepare('SELECT id, name, sell_price, pack_price FROM medicines WHERE id = ?').get(it.medicine_id);
        if (med && Number(it.list_price) !== listPrice(med, it.pack)) {
          changed.push({
            medicine_id: med.id, name: med.name, ...(it.pack && { pack: true }),
            old_price: Number(it.list_price), new_price: listPrice(med, it.pack),
          });
        }
      }
      if (changed.length) {
        const e = new HttpError(409, 'تغيّر سعر بعض الأصناف — راجع الإجمالي الجديد ثم أكمل البيع');
        e.details = changed;
        throw e;
      }

      let subtotal = 0;
      let cost_total = 0;
      const lines = [];
      const takeBatches = db.prepare(
        `SELECT * FROM batches WHERE medicine_id = ? AND quantity > 0 AND expiry_date >= ?
         ORDER BY expiry_date, id`
      );
      // Strips already taken from each batch by earlier lines (a box line and a strip line of the same medicine).
      const taken = new Map();
      for (const it of merged.values()) {
        const med = db.prepare('SELECT * FROM medicines WHERE id = ?').get(it.medicine_id);
        if (!med || !med.active) throw bad('أحد الأصناف غير موجود أو موقوف');
        const per = it.pack ? packSize(med) : 1;
        if (it.pack && per === 1) throw bad(`"${med.name}" لا يُباع بالعلبة — عدّل الصنف وحدد عدد الشرائط في العلبة`);
        const list = listPrice(med, it.pack);
        if (!(list > 0)) {
          throw bad(`لم يُحدد ${it.pack ? 'سعر العلبة' : 'سعر بيع'} لـ "${med.name}" — حدده من صفحة الأدوية أولاً`);
        }
        // Only an admin, or a pharmacist allowed to, may sell at a price other than the list price.
        const unit_price =
          !canPrice || it.unit_price === undefined || it.unit_price === null || it.unit_price === ''
            ? list
            : v.money(it.unit_price, `سعر ${med.name}`);
        if (med.requires_prescription && !rxOnly.includes(med.name)) rxOnly.push(med.name);
        // First-expiry-first-out: consume the batches that expire soonest. Stock is counted in strips.
        const strips = it.quantity * per;
        let need = strips;
        const used = [];
        let lineCost = 0;
        for (const b of takeBatches.all(med.id, today)) {
          if (need <= 0) break;
          const left = b.quantity - (taken.get(b.id) || 0);
          if (left <= 0) continue;
          const q = Math.min(need, left);
          used.push({ batch_id: b.id, quantity: q });
          taken.set(b.id, (taken.get(b.id) || 0) + q);
          lineCost += q * b.cost_price;
          need -= q;
        }
        if (need > 0) {
          const available = strips - need;
          const what = per > 1 ? ` (${it.quantity} علبة = ${strips} ${med.unit || 'شريط'})` : '';
          throw new HttpError(409, `الكمية غير متوفرة من "${med.name}"${what} — المتوفر (غير منتهي الصلاحية): ${available}`);
        }
        if (!canPrice && !(it.unit_price === undefined || it.unit_price === null || it.unit_price === '') &&
            Number(it.unit_price) !== list) {
          throw new HttpError(403, `تعديل سعر البيع غير مسموح لك — "${med.name}" يُباع بسعر ${list}`);
        }
        if (!admin && unit_price !== list) {
          // Not below what this stock cost (the batches being sold), without telling the pharmacist the cost.
          const cost = Math.ceil((lineCost / it.quantity) * 100) / 100;
          if (!(unit_price > 0) || unit_price < cost) {
            throw bad(`السعر المكتوب لـ "${med.name}" أقل من سعر الشراء — لا يمكن البيع بهذا السعر`);
          }
          repriced.push(`${med.name}${per > 1 ? ' (علبة)' : ''}: ${unit_price} بدلاً من ${list}`);
        }
        const line_total = v.round2(unit_price * it.quantity);
        subtotal += line_total;
        cost_total += lineCost;
        lines.push({ med, quantity: strips, pack_size: per, unit_price, line_total, cost_total: v.round2(lineCost), used });
      }
      subtotal = v.round2(subtotal);
      const discount = v.money(body.discount, 'الخصم');
      if (discount > 0 && !admin) throw new HttpError(403, 'الخصم متاح للمدير فقط');
      if (discount > subtotal) throw bad('الخصم أكبر من قيمة الفاتورة');
      // Prescription-only medicines need a recorded prescription, or an explicit confirmation that is kept on the invoice.
      let notes = v.text(body.notes, 'ملاحظات', { max: 300 });
      if (repriced.length) notes = [notes, `سعر معدّل بواسطة الصيدلي — ${repriced.join('، ')}`].filter(Boolean).join(' | ');
      if (rxOnly.length && !prescription_id) {
        if (body.rx_confirmed !== true) throw bad(`يتطلب وصفة طبية: ${rxOnly.join('، ')}`);
        notes = [notes, 'صُرفت أدوية بوصفة دون وصفة مسجلة — بتأكيد البائع'].filter(Boolean).join(' | ');
      }
      const total = v.round2(subtotal - discount);
      // Split payment: bank_amount by Bankak, the rest in cash. `paid` is then the cash handed over.
      let bank_part = 0;
      if (payment_method === 'split') {
        bank_part = v.money(body.bank_amount, 'مبلغ بنكك', { required: true });
        if (!(bank_part > 0) || bank_part >= total) {
          throw bad(`مبلغ بنكك يجب أن يكون أكبر من صفر وأقل من الإجمالي (${total}) — للدفع الكامل ببنكك اختر "تحويل بنكي"`);
        }
      }
      const due = v.round2(total - bank_part); // what is paid by the chosen method (the cash part of a split)
      let paid = body.paid === '' || body.paid == null ? due : v.money(body.paid, 'المبلغ المدفوع');
      if (payment_method !== 'credit' && paid < due) {
        throw bad(payment_method === 'split' ? `المبلغ النقدي أقل من الباقي بعد بنكك (${due})` : 'المبلغ المدفوع أقل من الإجمالي');
      }
      if (payment_method === 'credit') paid = Math.min(paid, total);
      // `paid` never exceeds the total; any extra cash handed over is stored as change.
      const change_due = payment_method === 'cash' || payment_method === 'split' ? v.round2(paid - due) : 0;
      if (payment_method !== 'credit') paid = total;

      const r = db
        .prepare(
          `INSERT INTO sales (customer_id, prescription_id, user_id, subtotal, discount, total, cost_total, paid,
             change_due, payment_method, notes, shift_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(customer_id, prescription_id, user.id, subtotal, discount, total, v.round2(cost_total), paid,
          change_due, payment_method, notes, shift.id);
      const saleId = Number(r.lastInsertRowid);
      db.prepare('UPDATE sales SET invoice_no = ? WHERE id = ?').run(String(saleId).padStart(6, '0'), saleId);
      // Money actually received now. A down payment on a credit sale is taken as cash. A split payment is
      // two receipts, so the drawer count, the Bankak check and returns each see their own part.
      if (payment_method === 'split') {
        cash.recordSalePayment(db, { sale_id: saleId, amount: bank_part, method: 'bank', user_id: user.id, shift_id: shift.id, bank_ref });
        cash.recordSalePayment(db, { sale_id: saleId, amount: due, method: 'cash', user_id: user.id, shift_id: shift.id });
      } else if (paid > 0) {
        cash.recordSalePayment(db, {
          sale_id: saleId, amount: paid, method: payment_method === 'credit' ? 'cash' : payment_method,
          user_id: user.id, shift_id: shift.id, bank_ref,
        });
      }
      if (cash_out > 0) {
        cash.recordCashExchange(db, { amount: cash_out, bank_ref, sale_id: saleId, shift_id: shift.id, user_id: user.id });
      }

      const insItem = db.prepare(
        `INSERT INTO sale_items (sale_id, medicine_id, quantity, pack_size, unit_price, line_total, cost_total)
         VALUES (?,?,?,?,?,?,?)`
      );
      const insUse = db.prepare('INSERT INTO sale_item_batches (sale_item_id, batch_id, quantity) VALUES (?,?,?)');
      const dec = db.prepare('UPDATE batches SET quantity = quantity - ? WHERE id = ?');
      for (const l of lines) {
        const itemId = insItem.run(saleId, l.med.id, l.quantity, l.pack_size, l.unit_price, l.line_total, l.cost_total).lastInsertRowid;
        for (const u of l.used) {
          insUse.run(itemId, u.batch_id, u.quantity);
          dec.run(u.quantity, u.batch_id);
        }
      }
      if (prescription_id) {
        db.prepare("UPDATE prescriptions SET status = 'dispensed', sale_id = ? WHERE id = ?").run(saleId, prescription_id);
      }
      return forUser(loadSale(saleId), user);
    });
  });

  router.get('/api/sales', 'user', ({ query, user }) => {
    const where = ['1=1'];
    const p = {};
    const from = v.date(query.from, 'من تاريخ') || v.today();
    const to = v.date(query.to, 'إلى تاريخ') || from;
    where.push('date(s.created_at) BETWEEN :from AND :to');
    p.from = from;
    p.to = to;
    if (query.q) {
      where.push('(s.invoice_no LIKE :q OR c.name LIKE :q OR c.phone LIKE :q)');
      p.q = `%${query.q}%`;
    }
    if (query.customer_id) {
      where.push('s.customer_id = :cid');
      p.cid = Number(query.customer_id);
    }
    // Pharmacists only see their own sales list; admins see all, or one user's with ?user_id.
    if (user.role !== 'admin') {
      where.push('s.user_id = :uid');
      p.uid = user.id;
    } else if (query.user_id) {
      where.push('s.user_id = :uid');
      p.uid = v.int(query.user_id, 'الصيدلي', { min: 1 });
    }
    const rows = db
      .prepare(
        `SELECT s.*, u.full_name AS user_name, c.name AS customer_name,
           (SELECT COUNT(*) FROM sale_items si WHERE si.sale_id = s.id) AS item_count,
           COALESCE((SELECT SUM(x.amount) FROM cash_exchanges x WHERE x.sale_id = s.id), 0) AS cash_out
         FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
         WHERE ${where.join(' AND ')} ORDER BY s.id DESC LIMIT 2000`
      )
      .all(p);
    if (user.role !== 'admin') rows.forEach((r) => delete r.cost_total);
    return { from, to, rows };
  });

  router.get('/api/sales/:id', 'user', ({ params, user }) => {
    const sale = loadSale(Number(params.id));
    if (!sale) throw notFound('الفاتورة غير موجودة');
    return forUser(sale, user);
  });

  // Full return of an invoice: puts stock back into the exact batches it came from.
  router.post('/api/sales/:id/return', 'admin', ({ params, body, user }) => {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(Number(params.id));
    if (!sale) throw notFound('الفاتورة غير موجودة');
    if (sale.status === 'returned') throw bad('تم إرجاع هذه الفاتورة مسبقاً');
    const reason = v.text(body.reason, 'سبب الإرجاع', { max: 200 }) || 'مرتجع';
    transaction(db, () => {
      // Give back what the customer paid, by the way they paid it. Cash comes out of the open drawer.
      const received = db
        .prepare('SELECT method, ROUND(SUM(amount), 2) AS net FROM sale_payments WHERE sale_id = ? GROUP BY method')
        .all(sale.id)
        .filter((r) => r.net > 0);
      const shift = cash.shiftFor(db, received.some((r) => r.method === 'cash'));
      for (const r of received) {
        cash.recordSalePayment(db, {
          sale_id: sale.id, amount: -r.net, method: r.method, user_id: user.id, shift_id: shift?.id, note: `مرتجع: ${reason}`,
        });
      }
      const uses = db
        .prepare(
          `SELECT sib.*, si.medicine_id FROM sale_item_batches sib JOIN sale_items si ON si.id = sib.sale_item_id
           WHERE si.sale_id = ?`
        )
        .all(sale.id);
      const inc = db.prepare('UPDATE batches SET quantity = quantity + ? WHERE id = ?');
      const log = db.prepare(
        'INSERT INTO stock_adjustments (batch_id, medicine_id, quantity_change, reason, user_id) VALUES (?,?,?,?,?)'
      );
      for (const u of uses) {
        inc.run(u.quantity, u.batch_id);
        log.run(u.batch_id, u.medicine_id, u.quantity, `إرجاع فاتورة ${sale.invoice_no}: ${reason}`, user.id);
      }
      db.prepare("UPDATE sales SET status = 'returned', returned_at = datetime('now','localtime'), returned_by = ?, notes = COALESCE(notes || ' | ', '') || ? WHERE id = ?")
        .run(user.id, `مرتجع: ${reason}`, sale.id);
      if (sale.prescription_id) {
        db.prepare("UPDATE prescriptions SET status = 'pending', sale_id = NULL WHERE id = ?").run(sale.prescription_id);
      }
    });
    return loadSale(sale.id);
  });

  // Customer credit: record a payment against outstanding balance.
  router.post('/api/sales/:id/pay', 'user', ({ params, body, user }) => {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(Number(params.id));
    if (!sale) throw notFound('الفاتورة غير موجودة');
    if (sale.status !== 'completed') throw bad('الفاتورة مرتجعة');
    const amount = v.money(body.amount, 'المبلغ', { required: true });
    const method = cash.RECEIPT_METHODS.includes(body.method) ? body.method : 'cash';
    const bank_ref = method === 'bank' ? v.bankRef(body.bank_ref) : null;
    const due = v.round2(sale.total - sale.paid);
    if (amount <= 0 || amount > due) throw bad(`المبلغ يجب أن يكون بين 0 و ${due}`);
    transaction(db, () => {
      const shift = cash.shiftFor(db, method === 'cash');
      db.prepare('UPDATE sales SET paid = ROUND(paid + ?, 2) WHERE id = ?').run(amount, sale.id);
      cash.recordSalePayment(db, {
        sale_id: sale.id, amount, method, user_id: user.id, shift_id: shift?.id, note: 'سداد دين', bank_ref,
      });
    });
    return forUser(loadSale(sale.id), user);
  });
}

module.exports = { register, PAYMENT_METHODS };
