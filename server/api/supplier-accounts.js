'use strict';
// Supplier accounts: what the pharmacy owes each supplier (received purchase orders minus payments),
// one payment spread over the oldest unpaid orders first, the next payment date, and the account statement.
const { bad, notFound } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const cash = require('../cash');

const REMIND_DAYS = 3; // the dashboard reminds this many days before the next payment date
const METHODS = ['bank', 'cash', 'drawer'];

/** Unpaid amount over all received orders of a supplier. */
function supplierBalance(db, supplierId) {
  return v.round2(
    db.prepare("SELECT COALESCE(SUM(total - paid), 0) AS v FROM purchase_orders WHERE supplier_id = ? AND status = 'received'")
      .get(supplierId).v
  );
}

/** Once nothing is owed, a next payment date no longer means anything. */
function clearNextPaymentIfSettled(db, supplierId) {
  if (supplierBalance(db, supplierId) <= 0.005) db.prepare('UPDATE suppliers SET next_payment_date = NULL WHERE id = ?').run(supplierId);
}

function register(router, { db }) {
  const getSupplier = (id) => {
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(id));
    if (!s) throw notFound('المورد غير موجود');
    return s;
  };
  /** A future (or today's) date, or null when empty. */
  const nextDate = (value) => {
    const d = v.date(value, 'موعد الدفعة القادمة');
    if (d && d < v.today()) throw bad('موعد الدفعة القادمة يجب أن يكون اليوم أو بعده');
    return d;
  };

  // One payment to a supplier, applied to the oldest unpaid received orders first.
  router.post('/api/suppliers/:id/payments', 'admin', ({ params, body, user }) => {
    const supplier = getSupplier(params.id);
    const amount = v.money(body.amount, 'المبلغ', { required: true });
    if (!METHODS.includes(body.method)) throw bad('اختر مصدر الدفع');
    const method = body.method;
    const notes = v.text(body.notes, 'ملاحظات', { max: 300 });
    const next = nextDate(body.next_payment_date);
    return transaction(db, () => {
      const orders = db
        .prepare(
          `SELECT id, ROUND(total - paid, 2) AS due FROM purchase_orders
           WHERE supplier_id = ? AND status = 'received' AND total - paid > 0.005 ORDER BY received_date, id`
        )
        .all(supplier.id);
      const owed = v.round2(orders.reduce((a, o) => a + o.due, 0));
      if (owed <= 0) throw bad('لا يوجد مبلغ مستحق لهذا المورد');
      if (amount <= 0 || amount > owed) throw bad(`المبلغ يجب أن يكون أكبر من 0 ولا يتجاوز المستحق (${owed})`);
      const shift = cash.shiftFor(db, method === 'drawer');
      const insert = db.prepare(
        `INSERT INTO supplier_payments (purchase_order_id, supplier_id, amount, method, shift_id, user_id, notes, group_id)
         VALUES (?,?,?,?,?,?,?,?)`
      );
      let left = amount;
      let groupId = null;
      const applied = [];
      for (const o of orders) {
        if (left <= 0.005) break;
        const part = v.round2(Math.min(left, o.due));
        const id = Number(insert.run(o.id, supplier.id, part, method, method === 'drawer' ? shift.id : null, user.id, notes, groupId).lastInsertRowid);
        if (groupId === null) {
          groupId = id; // every part of this payment carries the id of its first part
          db.prepare('UPDATE supplier_payments SET group_id = ? WHERE id = ?').run(id, id);
        }
        db.prepare('UPDATE purchase_orders SET paid = ROUND(paid + ?, 2) WHERE id = ?').run(part, o.id);
        applied.push({ purchase_order_id: o.id, amount: part });
        left = v.round2(left - part);
      }
      const remaining = v.round2(owed - amount);
      // A new date replaces the old one; without one the old date stays. Paid in full clears it.
      if (remaining <= 0.005) db.prepare('UPDATE suppliers SET next_payment_date = NULL WHERE id = ?').run(supplier.id);
      else if (next) db.prepare('UPDATE suppliers SET next_payment_date = ? WHERE id = ?').run(next, supplier.id);
      return { group_id: groupId, applied, paid: amount, remaining, next_payment_date: getSupplier(supplier.id).next_payment_date };
    });
  });

  // Set or clear the next payment date without paying.
  router.put('/api/suppliers/:id/next-payment', 'admin', ({ params, body }) => {
    const supplier = getSupplier(params.id);
    const next = nextDate(body.next_payment_date);
    if (next && supplierBalance(db, supplier.id) <= 0.005) throw bad('لا يوجد مبلغ مستحق لهذا المورد');
    db.prepare('UPDATE suppliers SET next_payment_date = ? WHERE id = ?').run(next, supplier.id);
    return { next_payment_date: next };
  });

  // Account statement: received orders (what we owe) and payments (what we paid), oldest first, with a running balance.
  router.get('/api/suppliers/:id/statement', 'admin', ({ params }) => {
    const supplier = getSupplier(params.id);
    const orders = db
      .prepare(
        `SELECT id, received_date AS date, supplier_invoice_no, total FROM purchase_orders
         WHERE supplier_id = ? AND status = 'received'`
      )
      .all(supplier.id)
      .map((o) => ({ kind: 'order', date: o.date, purchase_order_id: o.id, invoice_no: o.supplier_invoice_no, debit: o.total, credit: 0 }));
    const payments = db
      .prepare(
        `SELECT MIN(sp.id) AS id, MIN(sp.created_at) AS date, ROUND(SUM(sp.amount), 2) AS amount, sp.method, sp.notes,
           u.full_name AS user_name, GROUP_CONCAT(sp.purchase_order_id) AS orders, MAX(sh.closed_at IS NOT NULL) AS locked
         FROM supplier_payments sp JOIN users u ON u.id = sp.user_id LEFT JOIN shifts sh ON sh.id = sp.shift_id
         WHERE sp.supplier_id = ? GROUP BY COALESCE(sp.group_id, sp.id)`
      )
      .all(supplier.id)
      .map((p) => ({
        kind: 'payment', id: p.id, date: p.date, method: p.method, notes: p.notes, user_name: p.user_name,
        orders: String(p.orders).split(',').map(Number), locked: !!p.locked, debit: 0, credit: p.amount,
      }));
    // By date; on the same day an order comes before a payment; then by order / payment number.
    const key = (e) => [e.date, e.kind === 'order' ? 0 : 1, e.kind === 'order' ? e.purchase_order_id : e.id];
    const entries = [...orders, ...payments].sort((a, b) => {
      const [x, y] = [key(a), key(b)];
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
      return 0;
    });
    let balance = 0;
    for (const e of entries) e.balance = balance = v.round2(balance + e.debit - e.credit);
    const totals = {
      received: v.round2(orders.reduce((a, o) => a + o.debit, 0)),
      paid: v.round2(payments.reduce((a, p) => a + p.credit, 0)),
    };
    return { supplier, balance: supplierBalance(db, supplier.id), totals, entries };
  });

  // Suppliers with money owed whose next payment date is within REMIND_DAYS days, or already passed.
  router.get('/api/supplier-reminders', 'admin', () => {
    const rows = db
      .prepare(
        `SELECT s.id, s.name, s.phone, s.next_payment_date,
           (SELECT ROUND(COALESCE(SUM(po.total - po.paid), 0), 2) FROM purchase_orders po
            WHERE po.supplier_id = s.id AND po.status = 'received') AS balance
         FROM suppliers s WHERE s.next_payment_date IS NOT NULL AND s.next_payment_date <= ? ORDER BY s.next_payment_date`
      )
      .all(v.today(REMIND_DAYS));
    return rows.filter((r) => r.balance > 0.005);
  });
}

module.exports = { register, supplierBalance, clearNextPaymentIfSettled };
