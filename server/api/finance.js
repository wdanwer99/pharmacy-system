'use strict';
// Money management: cash drawer shifts, expenses, supplier payments and the finance report.
const { HttpError, bad, notFound } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const { isAdmin } = require('../security');
const cash = require('../cash');
const { clearNextPaymentIfSettled } = require('./supplier-accounts');
const { isSalaryExpense } = require('./salaries');

function register(router, { db }) {
  const range = (query) => {
    const from = v.date(query.from, 'من تاريخ') || v.today(-29);
    const to = v.date(query.to, 'إلى تاريخ') || v.today();
    if (from > to) throw bad('تاريخ البداية بعد تاريخ النهاية');
    return { from, to };
  };

  const payoutMethod = (value) => {
    if (!cash.PAYOUT_METHODS.includes(value)) throw bad('اختر مصدر الدفع');
    return value;
  };

  // A closed shift's numbers are final: nothing that was counted in it may be removed afterwards.
  function assertShiftStillOpen(shiftId) {
    if (!shiftId) return;
    const shift = db.prepare('SELECT closed_at FROM shifts WHERE id = ?').get(shiftId);
    if (shift?.closed_at) throw bad('لا يمكن الحذف: المبلغ محسوب ضمن وردية مغلقة');
  }

  // ---------------- Shifts (cash drawer) ----------------
  function loadShift(id) {
    return db
      .prepare(
        `SELECT s.*, u.full_name AS user_name, c.full_name AS closed_by_name
         FROM shifts s JOIN users u ON u.id = s.user_id LEFT JOIN users c ON c.id = s.closed_by WHERE s.id = ?`
      )
      .get(id);
  }

  // While a shift is open, only an admin sees how much cash should be in the drawer: the person
  // closing it counts first ("blind count") and learns the difference afterwards.
  router.get('/api/shifts/current', 'user', ({ user }) => {
    const open = cash.currentShift(db);
    if (!open) return { shift: null };
    const shift = loadShift(open.id);
    const summary = cash.shiftSummary(db, shift);
    return {
      shift,
      summary: isAdmin(user) ? summary : { sales_count: summary.sales_count, opening_cash: summary.opening_cash },
    };
  });

  router.post('/api/shifts/open', 'user', ({ body, user }) => {
    const opening_cash = v.money(body.opening_cash, 'رصيد بداية الوردية');
    return transaction(db, () => {
      if (cash.currentShift(db)) throw new HttpError(409, 'توجد وردية مفتوحة بالفعل');
      const r = db.prepare('INSERT INTO shifts (user_id, opening_cash) VALUES (?, ?)').run(user.id, opening_cash);
      return { shift: loadShift(Number(r.lastInsertRowid)) };
    });
  });

  router.post('/api/shifts/close', 'user', ({ body, user }) => {
    const counted = v.money(body.counted_cash, 'المبلغ المعدود في الدرج', { required: true });
    const notes = v.text(body.notes, 'ملاحظات', { max: 500 });
    return transaction(db, () => {
      const open = cash.requireShift(db);
      const summary = cash.shiftSummary(db, open);
      const difference = v.round2(counted - summary.expected_cash);
      db.prepare(
        `UPDATE shifts SET closed_at = datetime('now','localtime'), closed_by = ?, expected_cash = ?, counted_cash = ?,
           difference = ?, notes = ? WHERE id = ?`
      ).run(user.id, summary.expected_cash, counted, difference, notes, open.id);
      return { shift: loadShift(open.id), summary };
    });
  });

  router.get('/api/shifts', 'admin', ({ query }) => {
    const { from, to } = range(query);
    const rows = db
      .prepare(
        `SELECT s.*, u.full_name AS user_name, c.full_name AS closed_by_name,
           (SELECT COUNT(*) FROM sales x WHERE x.shift_id = s.id) AS sales_count
         FROM shifts s JOIN users u ON u.id = s.user_id LEFT JOIN users c ON c.id = s.closed_by
         WHERE date(s.opened_at) BETWEEN ? AND ? ORDER BY s.id DESC LIMIT 1000`
      )
      .all(from, to);
    return { from, to, rows };
  });

  router.get('/api/shifts/:id', 'admin', ({ params }) => {
    const shift = loadShift(Number(params.id));
    if (!shift) throw notFound('الوردية غير موجودة');
    return {
      shift,
      summary: cash.shiftSummary(db, shift),
      payments: db
        .prepare(
          `SELECT p.*, s.invoice_no, u.full_name AS user_name FROM sale_payments p
           JOIN sales s ON s.id = p.sale_id JOIN users u ON u.id = p.user_id
           WHERE p.shift_id = ? ORDER BY p.id`
        )
        .all(shift.id),
      expenses: db.prepare("SELECT * FROM expenses WHERE shift_id = ? AND method = 'drawer' ORDER BY id").all(shift.id),
      supplier_payments: db
        .prepare(
          `SELECT sp.*, s.name AS supplier_name FROM supplier_payments sp JOIN suppliers s ON s.id = sp.supplier_id
           WHERE sp.shift_id = ? AND sp.method = 'drawer' ORDER BY sp.id`
        )
        .all(shift.id),
    };
  });

  // ---------------- Expenses ----------------
  router.get('/api/expenses', 'admin', ({ query }) => {
    const { from, to } = range(query);
    const rows = db
      .prepare(
        `SELECT e.*, u.full_name AS user_name FROM expenses e JOIN users u ON u.id = e.user_id
         WHERE e.expense_date BETWEEN ? AND ? ORDER BY e.expense_date DESC, e.id DESC LIMIT 5000`
      )
      .all(from, to);
    const by_category = db
      .prepare(
        `SELECT category, COUNT(*) AS count, SUM(amount) AS total FROM expenses
         WHERE expense_date BETWEEN ? AND ? GROUP BY category ORDER BY total DESC`
      )
      .all(from, to);
    const categories = db.prepare('SELECT DISTINCT category AS c FROM expenses ORDER BY 1').all().map((r) => r.c);
    return { from, to, rows, by_category, categories, total: v.round2(rows.reduce((a, r) => a + r.amount, 0)) };
  });

  router.post('/api/expenses', 'admin', ({ body, user }) => {
    const amount = v.money(body.amount, 'المبلغ', { required: true });
    if (amount <= 0) throw bad('أدخل مبلغاً أكبر من صفر');
    const method = payoutMethod(body.method);
    const category = v.text(body.category, 'البند', { required: true, max: 100 });
    const description = v.text(body.description, 'البيان', { max: 300 });
    return transaction(db, () => {
      const shift = cash.shiftFor(db, method === 'drawer');
      // Money taken from the drawer leaves it today, whatever date is typed.
      const expense_date = method === 'drawer' ? v.today() : v.date(body.expense_date, 'التاريخ') || v.today();
      if (expense_date > v.today()) throw bad('تاريخ المصروف في المستقبل');
      const r = db
        .prepare(
          'INSERT INTO expenses (expense_date, category, description, amount, method, shift_id, user_id) VALUES (?,?,?,?,?,?,?)'
        )
        .run(expense_date, category, description, amount, method, method === 'drawer' ? shift.id : null, user.id);
      return db.prepare('SELECT * FROM expenses WHERE id = ?').get(r.lastInsertRowid);
    });
  });

  router.del('/api/expenses/:id', 'admin', ({ params }) => {
    const e = db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(params.id));
    if (!e) throw notFound('المصروف غير موجود');
    if (isSalaryExpense(db, e.id)) throw bad('هذا المصروف راتب أو سلفة: احذفه من صفحة الرواتب');
    assertShiftStillOpen(e.shift_id);
    db.prepare('DELETE FROM expenses WHERE id = ?').run(e.id);
    return { ok: true };
  });

  // ---------------- Supplier payments ----------------
  router.post('/api/purchase-orders/:id/payments', 'admin', ({ params, body, user }) => {
    const amount = v.money(body.amount, 'المبلغ', { required: true });
    const method = payoutMethod(body.method);
    const notes = v.text(body.notes, 'ملاحظات', { max: 300 });
    return transaction(db, () => {
      const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(Number(params.id));
      if (!po) throw notFound('أمر الشراء غير موجود');
      if (po.status !== 'received') throw bad('يمكن الدفع بعد استلام البضاعة فقط');
      const due = v.round2(po.total - po.paid);
      if (amount <= 0 || amount > due) throw bad(`المبلغ يجب أن يكون أكبر من 0 ولا يتجاوز المتبقي (${due})`);
      const shift = cash.shiftFor(db, method === 'drawer');
      db.prepare(
        'INSERT INTO supplier_payments (purchase_order_id, supplier_id, amount, method, shift_id, user_id, notes) VALUES (?,?,?,?,?,?,?)'
      ).run(po.id, po.supplier_id, amount, method, method === 'drawer' ? shift.id : null, user.id, notes);
      db.prepare('UPDATE purchase_orders SET paid = ROUND(paid + ?, 2) WHERE id = ?').run(amount, po.id);
      clearNextPaymentIfSettled(db, po.supplier_id);
      return { ok: true, paid: v.round2(po.paid + amount), due: v.round2(due - amount) };
    });
  });

  router.del('/api/supplier-payments/:id', 'admin', ({ params }) => {
    const p = db.prepare('SELECT * FROM supplier_payments WHERE id = ?').get(Number(params.id));
    if (!p) throw notFound('الدفعة غير موجودة');
    // A payment made from the supplier page may be split over several orders: delete all of its parts.
    const parts = p.group_id ? db.prepare('SELECT * FROM supplier_payments WHERE group_id = ?').all(p.group_id) : [p];
    for (const part of parts) assertShiftStillOpen(part.shift_id);
    transaction(db, () => {
      for (const part of parts) {
        db.prepare('DELETE FROM supplier_payments WHERE id = ?').run(part.id);
        db.prepare('UPDATE purchase_orders SET paid = ROUND(MAX(paid - ?, 0), 2) WHERE id = ?').run(part.amount, part.purchase_order_id);
      }
    });
    return { ok: true, deleted: parts.length };
  });

  /** What the pharmacy owes each supplier (received orders not fully paid). */
  router.get('/api/payables', 'admin', () => {
    const orders = db
      .prepare(
        `SELECT po.id, po.supplier_id, s.name AS supplier_name, po.received_date, po.supplier_invoice_no, po.total, po.paid,
           ROUND(po.total - po.paid, 2) AS due
         FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
         WHERE po.status = 'received' AND po.total - po.paid > 0.005 ORDER BY po.received_date, po.id`
      )
      .all();
    return { orders, total: v.round2(orders.reduce((a, o) => a + o.due, 0)) };
  });

  // ---------------- Bank (Bankak) transfers ----------------
  // Every transfer received from customers, with the last 4 digits the cashier typed, so the admin can
  // compare them with the pharmacy's bank statement and tick off the ones found there.
  router.get('/api/bank-transfers', 'admin', ({ query }) => {
    const { from, to } = range(query);
    const all = db
      .prepare(
        `SELECT p.id, p.created_at, p.amount, p.bank_ref, p.matched_at, p.sale_id,
           CASE WHEN p.note = 'سداد دين' THEN 'debt' ELSE 'sale' END AS kind,
           s.invoice_no, s.status AS sale_status, c.name AS customer_name,
           u.full_name AS user_name, m.full_name AS matched_by_name
         FROM sale_payments p JOIN sales s ON s.id = p.sale_id
         LEFT JOIN customers c ON c.id = s.customer_id
         JOIN users u ON u.id = p.user_id LEFT JOIN users m ON m.id = p.matched_by
         WHERE p.method = 'bank' AND p.amount > 0 AND date(p.created_at) BETWEEN ? AND ?
         ORDER BY p.id DESC LIMIT 10000`
      )
      .all(from, to);
    // The same 4 digits twice on one day is worth a second look (one transfer shown for two sales?).
    const seen = new Map();
    for (const r of all) {
      if (!r.bank_ref) continue;
      const key = r.created_at.slice(0, 10) + '|' + r.bank_ref;
      seen.set(key, (seen.get(key) || 0) + 1);
    }
    for (const r of all) r.duplicate = !!r.bank_ref && seen.get(r.created_at.slice(0, 10) + '|' + r.bank_ref) > 1;

    const sum = (rows) => v.round2(rows.reduce((a, r) => a + r.amount, 0));
    const matched = all.filter((r) => r.matched_at);
    const unmatched = all.filter((r) => !r.matched_at);
    const summary = {
      count: all.length, total: sum(all),
      matched_count: matched.length, matched_total: sum(matched),
      unmatched_count: unmatched.length, unmatched_total: sum(unmatched),
      missing_ref: all.filter((r) => !r.bank_ref).length,
      duplicates: all.filter((r) => r.duplicate).length,
    };
    const filters = {
      matched: (r) => r.matched_at, unmatched: (r) => !r.matched_at, noref: (r) => !r.bank_ref, duplicate: (r) => r.duplicate,
    };
    const rows = filters[query.status] ? all.filter(filters[query.status]) : all;
    return { from, to, rows, summary };
  });

  const bankTransfer = (id) => {
    const p = db.prepare("SELECT * FROM sale_payments WHERE id = ? AND method = 'bank' AND amount > 0").get(Number(id));
    if (!p) throw notFound('التحويل غير موجود');
    return p;
  };

  // Tick / untick a transfer as found in the bank account.
  router.post('/api/bank-transfers/:id/match', 'admin', ({ params, body, user }) => {
    const p = bankTransfer(params.id);
    if (v.bool(body.matched)) {
      db.prepare("UPDATE sale_payments SET matched_at = datetime('now','localtime'), matched_by = ? WHERE id = ?").run(user.id, p.id);
    } else {
      db.prepare('UPDATE sale_payments SET matched_at = NULL, matched_by = NULL WHERE id = ?').run(p.id);
    }
    return { ok: true };
  });

  // Add or correct the 4 digits (the cashier skipped them or mistyped).
  router.put('/api/bank-transfers/:id', 'admin', ({ params, body }) => {
    const p = bankTransfer(params.id);
    db.prepare('UPDATE sale_payments SET bank_ref = ? WHERE id = ?').run(v.bankRef(body.bank_ref), p.id);
    return { ok: true };
  });

  // ---------------- Finance report ----------------
  router.get('/api/reports/finance', 'admin', ({ query }) => {
    const { from, to } = range(query);
    const p = { from, to };
    const receipts = db
      .prepare(
        `SELECT method,
           COALESCE(SUM(CASE WHEN amount > 0 THEN amount END), 0) AS received,
           COALESCE(SUM(CASE WHEN amount < 0 THEN -amount END), 0) AS refunded
         FROM sale_payments WHERE date(created_at) BETWEEN :from AND :to GROUP BY method`
      )
      .all(p)
      .map((r) => ({ ...r, net: v.round2(r.received - r.refunded) }));
    const money_in = v.round2(receipts.reduce((a, r) => a + r.net, 0));

    const supplier_by_method = db
      .prepare(
        `SELECT method, COUNT(*) AS count, SUM(amount) AS total FROM supplier_payments
         WHERE date(created_at) BETWEEN :from AND :to GROUP BY method`
      )
      .all(p);
    const supplier_paid = v.round2(supplier_by_method.reduce((a, r) => a + r.total, 0));

    const expenses_by_category = db
      .prepare(
        `SELECT category, COUNT(*) AS count, SUM(amount) AS total FROM expenses
         WHERE expense_date BETWEEN :from AND :to GROUP BY category ORDER BY total DESC`
      )
      .all(p);
    const expenses = v.round2(expenses_by_category.reduce((a, r) => a + r.total, 0));

    // Profit: what was earned on the goods sold, whether or not the cash has been collected yet.
    const sales = db
      .prepare(
        `SELECT COALESCE(SUM(total), 0) AS revenue, COALESCE(SUM(total - cost_total), 0) AS gross_profit
         FROM sales WHERE status = 'completed' AND date(created_at) BETWEEN :from AND :to`
      )
      .get(p);
    const losses = db
      .prepare(
        `SELECT COALESCE(SUM(-a.quantity_change * b.cost_price), 0) AS v
         FROM stock_adjustments a JOIN batches b ON b.id = a.batch_id
         WHERE a.quantity_change < 0 AND date(a.created_at) BETWEEN :from AND :to`
      )
      .get(p).v;

    const receivables = db
      .prepare("SELECT COALESCE(SUM(total - paid), 0) AS v FROM sales WHERE status = 'completed' AND total - paid > 0.005")
      .get().v;
    const payables = db
      .prepare("SELECT COALESCE(SUM(total - paid), 0) AS v FROM purchase_orders WHERE status = 'received' AND total - paid > 0.005")
      .get().v;
    const shifts = db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(CASE WHEN difference < 0 THEN -difference END), 0) AS shortage,
           COALESCE(SUM(CASE WHEN difference > 0 THEN difference END), 0) AS surplus
         FROM shifts WHERE closed_at IS NOT NULL AND date(closed_at) BETWEEN :from AND :to`
      )
      .get(p);

    return {
      from, to,
      cash_flow: {
        receipts, money_in, supplier_by_method, supplier_paid, expenses,
        net: v.round2(money_in - supplier_paid - expenses),
      },
      profit: {
        revenue: v.round2(sales.revenue),
        gross_profit: v.round2(sales.gross_profit),
        expenses,
        stock_losses: v.round2(losses),
        net_profit: v.round2(sales.gross_profit - expenses - losses),
      },
      expenses_by_category,
      receivables: v.round2(receivables),
      payables: v.round2(payables),
      shifts: { count: shifts.count, shortage: v.round2(shifts.shortage), surplus: v.round2(shifts.surplus) },
    };
  });
}

module.exports = { register };
