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
      delete sale.returned_cost;
      sale.items.forEach((i) => {
        delete i.cost_total;
        delete i.returned_cost;
      });
      sale.returns.forEach((r) => {
        delete r.cost;
        r.items.forEach((i) => delete i.cost);
      });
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
    // Items given back, each return with what it gave back.
    sale.returns = db
      .prepare(
        `SELECT r.id, r.amount, r.cost, r.refunded, r.refund_method, r.debt_reduced, r.reason, r.created_at, u.full_name AS user_name
         FROM sale_returns r JOIN users u ON u.id = r.user_id WHERE r.sale_id = ? ORDER BY r.id`
      )
      .all(id);
    const returnItems = db.prepare(
      `SELECT ri.sale_item_id, ri.quantity, ri.amount, ri.cost, si.pack_size, m.name, m.unit, m.pack_size AS medicine_pack_size
       FROM sale_return_items ri JOIN sale_items si ON si.id = ri.sale_item_id JOIN medicines m ON m.id = ri.medicine_id
       WHERE ri.return_id = ? ORDER BY ri.id`
    );
    for (const r of sale.returns) r.items = returnItems.all(r.id);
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
    if (user.role !== 'admin') {
      rows.forEach((r) => {
        delete r.cost_total;
        delete r.returned_cost;
      });
    }
    return { from, to, rows };
  });

  router.get('/api/sales/:id', 'user', ({ params, user }) => {
    const sale = loadSale(Number(params.id));
    if (!sale) throw notFound('الفاتورة غير موجودة');
    return forUser(sale, user);
  });

  // ---------------- Returns ----------------
  // An admin returns items from any invoice, a pharmacist from their own. Each return puts the stock back
  // into the batches it came from, lowers the invoice's total and cost, and is kept in sale_returns.
  function saleToReturn(id, user) {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
    if (!sale) throw notFound('الفاتورة غير موجودة');
    if (user.role !== 'admin' && sale.user_id !== user.id) throw new HttpError(403, 'يمكنك الإرجاع من فواتيرك فقط');
    if (sale.status === 'returned') throw bad('تم إرجاع هذه الفاتورة مسبقاً');
    return sale;
  }

  /**
   * Give back `picks` ([{ item, quantity }], quantity in strips) from `sale`.
   * refund.asPaid: everything received is given back the way it was paid and the rest of the debt is dropped
   *   (returning the whole invoice).
   * refund.method cash / bank / card: the money goes back that way, never more than was paid; the rest comes
   *   off what the customer still owes. 'debt': it comes off what the customer owes; anything above that is
   *   given back in cash.
   */
  function applyReturn(sale, picks, refund, reason, user) {
    // The invoice discount is shared over its lines by their value.
    const factor = sale.subtotal > 0 ? (sale.total + sale.returned_total) / sale.subtotal : 0;
    const lines = picks.map(({ item, quantity }) => {
      const left = item.quantity - item.returned_quantity;
      const all = quantity === left; // the last of a line takes what is left of its value, so nothing is lost to rounding
      return {
        item, quantity,
        amount: v.round2(all ? item.line_total * factor - item.returned_total : (item.line_total * factor * quantity) / item.quantity),
        cost: v.round2(all ? item.cost_total - item.returned_cost : (item.cost_total * quantity) / item.quantity),
      };
    });
    let amount = v.round2(lines.reduce((a, l) => a + l.amount, 0));
    let cost = v.round2(lines.reduce((a, l) => a + l.cost, 0));
    const remaining = db
      .prepare('SELECT COALESCE(SUM(quantity - returned_quantity), 0) AS n FROM sale_items WHERE sale_id = ?')
      .get(sale.id).n;
    const whole = remaining === lines.reduce((a, l) => a + l.quantity, 0);
    if (whole) {
      // Nothing is left on the invoice: it goes to exactly zero.
      const last = lines[lines.length - 1];
      last.amount = v.round2(last.amount + sale.total - amount);
      last.cost = v.round2(last.cost + sale.cost_total - cost);
      amount = sale.total;
      cost = sale.cost_total;
    }

    // Money back, and what comes off the debt.
    const payments = [];
    let debt_reduced;
    if (refund.asPaid) {
      for (const r of db
        .prepare('SELECT method, ROUND(SUM(amount), 2) AS net FROM sale_payments WHERE sale_id = ? GROUP BY method')
        .all(sale.id)) {
        if (r.net > 0) payments.push({ method: r.method, amount: r.net });
      }
      debt_reduced = Math.max(0, v.round2(amount - payments.reduce((a, p) => a + p.amount, 0)));
    } else if (refund.method === 'debt') {
      const due = v.round2(sale.total - sale.paid);
      if (!(due > 0)) throw bad('لا يوجد دين على هذه الفاتورة — اختر نقداً أو بنكك');
      debt_reduced = Math.min(amount, due);
      const rest = v.round2(amount - debt_reduced);
      if (rest > 0) payments.push({ method: 'cash', amount: rest });
    } else {
      const back = Math.min(amount, sale.paid);
      debt_reduced = v.round2(amount - back);
      if (back > 0) payments.push({ method: refund.method, amount: back, bank_ref: refund.bank_ref });
    }
    const refunded = v.round2(payments.reduce((a, p) => a + p.amount, 0));
    const methods = [...new Set(payments.map((p) => p.method))];

    // Cash comes out of the open drawer.
    const shift = cash.shiftFor(db, methods.includes('cash'));
    const note = `مرتجع: ${reason}`;
    for (const p of payments) {
      cash.recordSalePayment(db, {
        sale_id: sale.id, amount: -p.amount, method: p.method, user_id: user.id, shift_id: shift?.id, note, bank_ref: p.bank_ref,
      });
    }
    const returnId = Number(
      db.prepare(
        `INSERT INTO sale_returns (sale_id, user_id, shift_id, amount, cost, refunded, refund_method, debt_reduced, reason)
         VALUES (?,?,?,?,?,?,?,?,?)`
      ).run(sale.id, user.id, shift?.id ?? null, amount, cost, refunded,
        methods.length > 1 ? 'split' : methods[0] || null, debt_reduced, reason).lastInsertRowid
    );

    const insItem = db.prepare(
      'INSERT INTO sale_return_items (return_id, sale_item_id, medicine_id, quantity, amount, cost) VALUES (?,?,?,?,?,?)'
    );
    const markItem = db.prepare(
      `UPDATE sale_items SET returned_quantity = returned_quantity + ?, returned_total = ROUND(returned_total + ?, 2),
         returned_cost = ROUND(returned_cost + ?, 2) WHERE id = ?`
    );
    const uses = db.prepare(
      'SELECT rowid AS rid, batch_id, quantity, returned_quantity FROM sale_item_batches WHERE sale_item_id = ? ORDER BY rowid DESC'
    );
    const markUse = db.prepare('UPDATE sale_item_batches SET returned_quantity = returned_quantity + ? WHERE rowid = ?');
    const inc = db.prepare('UPDATE batches SET quantity = quantity + ? WHERE id = ?');
    const log = db.prepare(
      'INSERT INTO stock_adjustments (batch_id, medicine_id, quantity_change, reason, user_id) VALUES (?,?,?,?,?)'
    );
    for (const l of lines) {
      insItem.run(returnId, l.item.id, l.item.medicine_id, l.quantity, l.amount, l.cost);
      markItem.run(l.quantity, l.amount, l.cost, l.item.id);
      // Back into the batches the line took, the last one taken first.
      let need = l.quantity;
      for (const u of uses.all(l.item.id)) {
        if (need <= 0) break;
        const n = Math.min(need, u.quantity - u.returned_quantity);
        if (n <= 0) continue;
        markUse.run(n, u.rid);
        inc.run(n, u.batch_id);
        log.run(u.batch_id, l.item.medicine_id, n, `إرجاع من فاتورة ${sale.invoice_no}: ${reason}`, user.id);
        need -= n;
      }
    }

    db.prepare(
      `UPDATE sales SET total = ROUND(total - :amount, 2), cost_total = ROUND(cost_total - :cost, 2),
         returned_total = ROUND(returned_total + :amount, 2), returned_cost = ROUND(returned_cost + :cost, 2),
         paid = MAX(0, ROUND(paid - :refunded, 2)) WHERE id = :id`
    ).run({ amount, cost, refunded, id: sale.id });
    if (whole) {
      db.prepare(
        `UPDATE sales SET status = 'returned', returned_at = datetime('now','localtime'), returned_by = ?, paid = 0,
           notes = COALESCE(notes || ' | ', '') || ? WHERE id = ?`
      ).run(user.id, note, sale.id);
      if (sale.prescription_id) {
        db.prepare("UPDATE prescriptions SET status = 'pending', sale_id = NULL WHERE id = ?").run(sale.prescription_id);
      }
    }
  }

  // Return the whole invoice: every item still on it, and everything received given back the way it was paid.
  router.post('/api/sales/:id/return', 'user', ({ params, body, user }) => {
    const sale = saleToReturn(Number(params.id), user);
    const reason = v.text(body.reason, 'سبب الإرجاع', { max: 200 }) || 'مرتجع';
    transaction(db, () => {
      const picks = db
        .prepare('SELECT * FROM sale_items WHERE sale_id = ? AND quantity > returned_quantity ORDER BY id')
        .all(sale.id)
        .map((item) => ({ item, quantity: item.quantity - item.returned_quantity }));
      applyReturn(sale, picks, { asPaid: true }, reason, user);
    });
    return forUser(loadSale(sale.id), user);
  });

  // Return some items. items: [{ sale_item_id, quantity }], quantity in boxes for a line sold by the box,
  // else in strips (units). refund_method: cash | bank | card | debt (see applyReturn).
  router.post('/api/sales/:id/return-items', 'user', ({ params, body, user }) => {
    const sale = saleToReturn(Number(params.id), user);
    const reason = v.text(body.reason, 'سبب الإرجاع', { max: 200 }) || 'مرتجع';
    const method = body.refund_method;
    if (![...cash.RECEIPT_METHODS, 'debt'].includes(method)) throw bad('اختر طريقة إرجاع المبلغ');
    const bank_ref = method === 'bank' ? v.bankRef(body.bank_ref) : null;
    const asked = new Map();
    for (const it of Array.isArray(body.items) ? body.items : []) {
      const id = v.id(it.sale_item_id, 'الصنف');
      const quantity = v.int(it.quantity, 'الكمية', { min: 0 }) || 0;
      if (id && quantity > 0) asked.set(id, (asked.get(id) || 0) + quantity);
    }
    if (!asked.size) throw bad('اختر صنفاً واحداً على الأقل وحدد الكمية المرتجعة');
    transaction(db, () => {
      const picks = [...asked].map(([id, quantity]) => {
        const item = db.prepare('SELECT * FROM sale_items WHERE id = ? AND sale_id = ?').get(id, sale.id);
        if (!item) throw bad('صنف غير موجود في هذه الفاتورة');
        const per = item.pack_size > 1 ? item.pack_size : 1;
        const left = Math.floor((item.quantity - item.returned_quantity) / per);
        if (quantity > left) {
          const name = db.prepare('SELECT name FROM medicines WHERE id = ?').get(item.medicine_id)?.name || '';
          throw bad(`الكمية المرتجعة من "${name}" أكبر من المتبقي في الفاتورة (${left}${per > 1 ? ' علبة' : ''})`);
        }
        return { item, quantity: quantity * per };
      });
      applyReturn(sale, picks, { method, bank_ref }, reason, user);
    });
    return forUser(loadSale(sale.id), user);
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
