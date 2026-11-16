'use strict';
const { bad, notFound, HttpError } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');

const PAYMENT_METHODS = ['cash', 'bank', 'card', 'credit'];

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
           r.full_name AS returned_by_name
         FROM sales s JOIN users u ON u.id = s.user_id
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN users r ON r.id = s.returned_by
         WHERE s.id = ?`
      )
      .get(id);
    if (!sale) return null;
    sale.items = db
      .prepare(
        `SELECT si.*, m.name, m.barcode, m.unit FROM sale_items si JOIN medicines m ON m.id = si.medicine_id
         WHERE si.sale_id = ? ORDER BY si.id`
      )
      .all(id);
    return sale;
  }

  router.post('/api/sales', 'user', ({ body, user }) => {
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw bad('السلة فارغة');
    const payment_method = PAYMENT_METHODS.includes(body.payment_method) ? body.payment_method : 'cash';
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
    const rxOnly = [];

    return transaction(db, () => {
      // Merge duplicate lines of the same medicine.
      const merged = new Map();
      for (const it of items) {
        const medicine_id = v.id(it.medicine_id, 'الدواء');
        if (!medicine_id) throw bad('صنف غير صحيح في السلة');
        const quantity = v.int(it.quantity, 'الكمية', { required: true, min: 1 });
        const prev = merged.get(medicine_id);
        merged.set(medicine_id, {
          medicine_id,
          quantity: (prev?.quantity || 0) + quantity,
          unit_price: it.unit_price,
        });
      }

      let subtotal = 0;
      let cost_total = 0;
      const lines = [];
      const takeBatches = db.prepare(
        `SELECT * FROM batches WHERE medicine_id = ? AND quantity > 0 AND expiry_date >= ?
         ORDER BY expiry_date, id`
      );
      for (const it of merged.values()) {
        const med = db.prepare('SELECT * FROM medicines WHERE id = ?').get(it.medicine_id);
        if (!med || !med.active) throw bad('أحد الأصناف غير موجود أو موقوف');
        if (!(med.sell_price > 0)) throw bad(`لم يُحدد سعر بيع لـ "${med.name}" — حدده من صفحة الأدوية أولاً`);
        // Only an admin may sell at a price other than the list price.
        const unit_price =
          !admin || it.unit_price === undefined || it.unit_price === null || it.unit_price === ''
            ? med.sell_price
            : v.money(it.unit_price, `سعر ${med.name}`);
        if (med.requires_prescription) rxOnly.push(med.name);
        // First-expiry-first-out: consume the batches that expire soonest.
        let need = it.quantity;
        const used = [];
        let lineCost = 0;
        for (const b of takeBatches.all(med.id, today)) {
          if (need <= 0) break;
          const q = Math.min(need, b.quantity);
          used.push({ batch_id: b.id, quantity: q });
          lineCost += q * b.cost_price;
          need -= q;
        }
        if (need > 0) {
          const available = it.quantity - need;
          throw new HttpError(409, `الكمية غير متوفرة من "${med.name}" — المتوفر (غير منتهي الصلاحية): ${available}`);
        }
        const line_total = v.round2(unit_price * it.quantity);
        subtotal += line_total;
        cost_total += lineCost;
        lines.push({ med, quantity: it.quantity, unit_price, line_total, cost_total: v.round2(lineCost), used });
      }
      subtotal = v.round2(subtotal);
      const discount = v.money(body.discount, 'الخصم');
      if (discount > 0 && !admin) throw new HttpError(403, 'الخصم متاح للمدير فقط');
      if (discount > subtotal) throw bad('الخصم أكبر من قيمة الفاتورة');
      // Prescription-only medicines need a recorded prescription, or an explicit confirmation that is kept on the invoice.
      let notes = v.text(body.notes, 'ملاحظات', { max: 300 });
      if (rxOnly.length && !prescription_id) {
        if (body.rx_confirmed !== true) throw bad(`يتطلب وصفة طبية: ${rxOnly.join('، ')}`);
        notes = [notes, 'صُرفت أدوية بوصفة دون وصفة مسجلة — بتأكيد البائع'].filter(Boolean).join(' | ');
      }
      const total = v.round2(subtotal - discount);
      let paid = body.paid === '' || body.paid == null ? total : v.money(body.paid, 'المبلغ المدفوع');
      if (payment_method !== 'credit' && paid < total) throw bad('المبلغ المدفوع أقل من الإجمالي');
      if (payment_method === 'credit') paid = Math.min(paid, total);
      // `paid` never exceeds the total; any extra cash handed over is stored as change.
      const change_due = payment_method === 'cash' ? v.round2(paid - total) : 0;
      if (payment_method !== 'credit') paid = total;

      const r = db
        .prepare(
          `INSERT INTO sales (customer_id, prescription_id, user_id, subtotal, discount, total, cost_total, paid,
             change_due, payment_method, notes)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(customer_id, prescription_id, user.id, subtotal, discount, total, v.round2(cost_total), paid,
          change_due, payment_method, notes);
      const saleId = Number(r.lastInsertRowid);
      db.prepare('UPDATE sales SET invoice_no = ? WHERE id = ?').run(String(saleId).padStart(6, '0'), saleId);

      const insItem = db.prepare(
        'INSERT INTO sale_items (sale_id, medicine_id, quantity, unit_price, line_total, cost_total) VALUES (?,?,?,?,?,?)'
      );
      const insUse = db.prepare('INSERT INTO sale_item_batches (sale_item_id, batch_id, quantity) VALUES (?,?,?)');
      const dec = db.prepare('UPDATE batches SET quantity = quantity - ? WHERE id = ?');
      for (const l of lines) {
        const itemId = insItem.run(saleId, l.med.id, l.quantity, l.unit_price, l.line_total, l.cost_total).lastInsertRowid;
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
    // Pharmacists only see their own sales list; admins see all.
    if (user.role !== 'admin') {
      where.push('s.user_id = :uid');
      p.uid = user.id;
    }
    const rows = db
      .prepare(
        `SELECT s.*, u.full_name AS user_name, c.name AS customer_name,
           (SELECT COUNT(*) FROM sale_items si WHERE si.sale_id = s.id) AS item_count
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
    const due = v.round2(sale.total - sale.paid);
    if (amount <= 0 || amount > due) throw bad(`المبلغ يجب أن يكون بين 0 و ${due}`);
    db.prepare('UPDATE sales SET paid = paid + ? WHERE id = ?').run(amount, sale.id);
    return forUser(loadSale(sale.id), user);
  });
}

module.exports = { register, PAYMENT_METHODS };
