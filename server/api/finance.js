'use strict';
// Money management: cash drawer shifts, expenses, supplier payments and the finance report.
const { HttpError, bad, notFound } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const { isAdmin } = require('../security');
const cash = require('../cash');
const { periodSales } = require('../sales-ledger');
const { clearNextPaymentIfSettled } = require('./supplier-accounts');
const { isSalaryExpense } = require('./salaries');
const ownerDebts = require('./owner-debts');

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

  // Only an admin sees how much cash should be in the drawer: the person opening or closing a shift
  // counts first ("blind count") and learns the difference afterwards.
  router.get('/api/shifts/current', 'user', ({ user }) => {
    const admin = isAdmin(user);
    const drawer = admin ? cash.drawerNow(db) : undefined;
    const open = cash.currentShift(db);
    if (!open) return { shift: null, drawer };
    const shift = loadShift(open.id);
    const summary = cash.shiftSummary(db, shift);
    return {
      shift,
      drawer,
      summary: admin ? summary : { sales_count: summary.sales_count, opening_cash: summary.opening_cash },
      // Whoever closes the shift can say which admin took the cash out: it becomes that admin's debt.
      owners: ownerDebts.activeOwners(db),
      // Whether this pharmacist's login belongs to an employee, so cash he takes can go on his salary.
      can_take_cash: !admin && Boolean(db.prepare('SELECT 1 FROM employees WHERE user_id = ? AND active = 1').get(user.id)),
    };
  });

  // The drawer is counted when a shift opens and compared with what the last shift left in it,
  // so cash that stays in the drawer for days is checked at every hand-over.
  router.post('/api/shifts/open', 'user', ({ body, user }) => {
    const opening_cash = v.money(body.opening_cash, 'النقد الموجود في الدرج', { required: true });
    return transaction(db, () => {
      if (cash.currentShift(db)) throw new HttpError(409, 'توجد وردية مفتوحة بالفعل');
      const carried = cash.carriedCash(db);
      const r = db
        .prepare('INSERT INTO shifts (user_id, opening_cash, carried_cash, opening_difference) VALUES (?, ?, ?, ?)')
        .run(user.id, opening_cash, carried, carried == null ? null : v.round2(opening_cash - carried));
      return { shift: loadShift(Number(r.lastInsertRowid)) };
    });
  });

  // Closing: count the drawer, then say how much cash is taken out of it (to the owner, the safe or the bank).
  // The rest stays in the drawer for the next shift.
  router.post('/api/shifts/close', 'user', ({ body, user }) => {
    const counted = v.money(body.counted_cash, 'المبلغ المعدود في الدرج', { required: true });
    const takenOut = v.money(body.taken_out, 'المبلغ المأخوذ من الدرج');
    if (takenOut > counted) throw bad('المبلغ المأخوذ أكبر من النقد المعدود في الدرج');
    let takenOutNote = takenOut ? v.text(body.taken_out_note, 'إلى من سُلّم المبلغ', { max: 200 }) : null;
    const notes = v.text(body.notes, 'ملاحظات', { max: 500 });
    return transaction(db, () => {
      // Cash handed to an admin is recorded once, as that admin's debt (مديونية), linked to this shift.
      const owner = takenOut && body.taken_by ? ownerDebts.ownerOf(db, body.taken_by) : null;
      if (owner) takenOutNote = takenOutNote ? `${owner.full_name} (مديونية) — ${takenOutNote}` : `${owner.full_name} (مديونية)`;
      const open = cash.requireShift(db);
      const summary = cash.shiftSummary(db, open);
      const difference = v.round2(counted - summary.expected_cash);
      db.prepare(
        `UPDATE shifts SET closed_at = datetime('now','localtime'), closed_by = ?, expected_cash = ?, counted_cash = ?,
           difference = ?, taken_out = ?, taken_out_note = ?, left_in_drawer = ?, notes = ? WHERE id = ?`
      ).run(user.id, summary.expected_cash, counted, difference, takenOut, takenOutNote, v.round2(counted - takenOut), notes, open.id);
      if (owner) {
        ownerDebts.recordAtClose(db, {
          shift_id: open.id, owner_id: owner.id, amount: takenOut, user_id: user.id, note: `أُخذ عند إغلاق الوردية رقم ${open.id}`,
        });
      }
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
      owner_debts: db
        .prepare(
          `SELECT d.*, o.full_name AS owner_name FROM owner_debts d JOIN users o ON o.id = d.owner_id
           WHERE d.shift_id = ? AND d.method = 'drawer' ORDER BY d.id`
        )
        .all(shift.id),
      // Manual customer debts: cash lent from the drawer, and payments received (by any method).
      customer_debts: db
        .prepare(
          `SELECT d.id, d.customer_id, d.kind, d.method, d.amount, c.name AS customer_name
           FROM customer_debts d JOIN customers c ON c.id = d.customer_id WHERE d.shift_id = ? ORDER BY d.id`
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
  // Every transfer received from customers, with the transaction number the cashier typed, so the admin can
  // compare them with the pharmacy's bank statement and tick off the ones found there.
  router.get('/api/bank-transfers', 'admin', ({ query }) => {
    const { from, to } = range(query);
    // A sale paid by Bankak with cash for Bankak is one transfer: the sale's bank payment + the cash taken.
    const payments = db
      .prepare(
        `SELECT 'p' || p.id AS key, p.id, p.created_at, p.amount + COALESCE(x.amount, 0) AS amount,
           p.amount AS sale_amount, COALESCE(x.amount, 0) AS cash_out, p.bank_ref, p.matched_at, p.sale_id,
           CASE WHEN p.note = 'سداد دين' THEN 'debt' ELSE 'sale' END AS kind,
           s.invoice_no, s.status AS sale_status, c.name AS customer_name,
           u.full_name AS user_name, m.full_name AS matched_by_name
         FROM sale_payments p JOIN sales s ON s.id = p.sale_id
         LEFT JOIN customers c ON c.id = s.customer_id
         JOIN users u ON u.id = p.user_id LEFT JOIN users m ON m.id = p.matched_by
         LEFT JOIN (SELECT sale_id, SUM(amount) AS amount FROM cash_exchanges WHERE sale_id IS NOT NULL GROUP BY sale_id) x
           ON x.sale_id = p.sale_id AND p.note IS NULL
         WHERE p.method = 'bank' AND p.amount > 0 AND date(p.created_at) BETWEEN ? AND ?
         ORDER BY p.id DESC LIMIT 10000`
      )
      .all(from, to);
    // Cash for Bankak without a sale.
    const exchanges = db
      .prepare(
        `SELECT 'x' || x.id AS key, x.id, x.created_at, x.amount, 0 AS sale_amount, x.amount AS cash_out,
           x.bank_ref, x.matched_at, NULL AS sale_id, 'exchange' AS kind,
           NULL AS invoice_no, NULL AS sale_status, NULL AS customer_name,
           u.full_name AS user_name, m.full_name AS matched_by_name
         FROM cash_exchanges x JOIN users u ON u.id = x.user_id LEFT JOIN users m ON m.id = x.matched_by
         WHERE x.sale_id IS NULL AND date(x.created_at) BETWEEN ? AND ? LIMIT 10000`
      )
      .all(from, to);
    // Payments of manual customer debts (no invoice).
    const debtPayments = db
      .prepare(
        `SELECT 'c' || d.id AS key, d.id, d.created_at, d.amount, 0 AS sale_amount, 0 AS cash_out,
           d.bank_ref, d.matched_at, NULL AS sale_id, 'debt' AS kind,
           NULL AS invoice_no, NULL AS sale_status, c.name AS customer_name,
           u.full_name AS user_name, m.full_name AS matched_by_name
         FROM customer_debts d JOIN customers c ON c.id = d.customer_id
         JOIN users u ON u.id = d.user_id LEFT JOIN users m ON m.id = d.matched_by
         WHERE d.kind = 'payment' AND d.method = 'bank' AND date(d.created_at) BETWEEN ? AND ? LIMIT 10000`
      )
      .all(from, to);
    const all = [...payments, ...exchanges, ...debtPayments].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.key.localeCompare(a.key));
    // The same number twice on one day is worth a second look (one transfer shown for two sales?).
    // A row may hold several numbers ("1234, 5678"): each one is checked on its own.
    const seen = new Map();
    const keys = (r) => v.bankRefList(r.bank_ref).map((ref) => r.created_at.slice(0, 10) + '|' + ref);
    for (const r of all) for (const k of keys(r)) seen.set(k, (seen.get(k) || 0) + 1);
    for (const r of all) r.duplicate = keys(r).some((k) => seen.get(k) > 1);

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

  /** A row of the transfers list by its key: 'p12' = sale payment 12 (a plain 12 too), 'x5' = cash for Bankak 5,
   *  'c3' = payment 3 of a manual customer debt. */
  const bankTransfer = (key) => {
    const [, kind = 'p', id] = /^([pxc]?)(\d+)$/.exec(String(key)) || [];
    const table = { x: 'cash_exchanges', c: 'customer_debts' }[kind] || 'sale_payments';
    const row = kind === 'c'
      ? db.prepare("SELECT * FROM customer_debts WHERE id = ? AND kind = 'payment' AND method = 'bank'").get(Number(id))
      : kind === 'x'
      ? db.prepare('SELECT * FROM cash_exchanges WHERE id = ? AND sale_id IS NULL').get(Number(id))
      : db.prepare("SELECT * FROM sale_payments WHERE id = ? AND method = 'bank' AND amount > 0").get(Number(id));
    if (!row) throw notFound('التحويل غير موجود');
    return { row, table };
  };

  // Tick / untick a transfer as found in the bank account.
  router.post('/api/bank-transfers/:id/match', 'admin', ({ params, body, user }) => {
    const { row, table } = bankTransfer(params.id);
    if (v.bool(body.matched)) {
      db.prepare(`UPDATE ${table} SET matched_at = datetime('now','localtime'), matched_by = ? WHERE id = ?`).run(user.id, row.id);
    } else {
      db.prepare(`UPDATE ${table} SET matched_at = NULL, matched_by = NULL WHERE id = ?`).run(row.id);
    }
    return { ok: true };
  });

  // Add or correct the number (the cashier skipped them or mistyped).
  router.put('/api/bank-transfers/:id', 'admin', ({ params, body }) => {
    const { row, table } = bankTransfer(params.id);
    const bank_ref = v.bankRef(body.bank_ref);
    // Cash went out for this transfer: its digits are how it is found, so they can be corrected but not removed.
    const exchange = table === 'cash_exchanges'
      || (table === 'sale_payments' && db.prepare('SELECT 1 FROM cash_exchanges WHERE sale_id = ?').get(row.sale_id));
    if (!bank_ref && exchange) throw bad('لا يمكن حذف الرقم: صُرف كاش مقابل هذا التحويل');
    transaction(db, () => {
      db.prepare(`UPDATE ${table} SET bank_ref = ? WHERE id = ?`).run(bank_ref, row.id);
      if (table === 'sale_payments' && exchange) db.prepare('UPDATE cash_exchanges SET bank_ref = ? WHERE sale_id = ?').run(bank_ref, row.sale_id);
    });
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
         FROM ${cash.RECEIPTS} WHERE date(created_at) BETWEEN :from AND :to GROUP BY method`
      )
      .all(p)
      .map((r) => ({ ...r, net: v.round2(r.received - r.refunded) }));
    // Cash for Bankak: that cash left the drawer and the same amount came in by Bankak. The total received is
    // unchanged; the cash line goes down and the Bankak line up by it, so each matches the drawer and the bank.
    const cash_exchanged = v.round2(
      db.prepare('SELECT COALESCE(SUM(amount), 0) AS v FROM cash_exchanges WHERE date(created_at) BETWEEN :from AND :to').get(p).v
    );
    if (cash_exchanged) {
      const row = (method) => receipts.find((r) => r.method === method)
        || receipts[receipts.push({ method, received: 0, refunded: 0, net: 0 }) - 1];
      row('cash').net = v.round2(row('cash').net - cash_exchanged);
      row('bank').net = v.round2(row('bank').net + cash_exchanged);
    }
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
    // Items given back are taken off on the day of the return (see sales-ledger.js).
    const period = periodSales(db, from, to);
    const sales = { revenue: period.revenue, gross_profit: period.profit };
    const losses = db
      .prepare(
        `SELECT COALESCE(SUM(-a.quantity_change * b.cost_price), 0) AS v
         FROM stock_adjustments a JOIN batches b ON b.id = a.batch_id
         WHERE a.quantity_change < 0 AND date(a.created_at) BETWEEN :from AND :to`
      )
      .get(p).v;

    const receivables = cash.receivables(db);
    const payables = db
      .prepare("SELECT COALESCE(SUM(total - paid), 0) AS v FROM purchase_orders WHERE status = 'received' AND total - paid > 0.005")
      .get().v;
    // Shortage / surplus: found when a shift closes, and found when the next one opens (cash that went
    // missing while it sat in the drawer between shifts).
    const shifts = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM shifts WHERE closed_at IS NOT NULL AND date(closed_at) BETWEEN :from AND :to) AS count,
           COALESCE(SUM(CASE WHEN d < 0 THEN -d END), 0) AS shortage,
           COALESCE(SUM(CASE WHEN d > 0 THEN d END), 0) AS surplus,
           (SELECT COALESCE(SUM(taken_out), 0) FROM shifts WHERE closed_at IS NOT NULL AND date(closed_at) BETWEEN :from AND :to) AS taken_out
         FROM (
           SELECT difference AS d FROM shifts WHERE closed_at IS NOT NULL AND date(closed_at) BETWEEN :from AND :to
           UNION ALL
           SELECT opening_difference FROM shifts WHERE opening_difference IS NOT NULL AND date(opened_at) BETWEEN :from AND :to
         )`
      )
      .get(p);

    // Owners' debts (مديونية): money the admins took and paid back. Cash that left, but not a cost: profit is unchanged.
    const debts = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN kind = 'withdrawal' THEN amount END), 0) AS withdrawn,
           COALESCE(SUM(CASE WHEN kind = 'repayment' THEN amount END), 0) AS repaid,
           COALESCE(SUM(CASE WHEN kind = 'withdrawal' AND method = 'drawer' THEN amount END), 0) AS withdrawn_drawer,
           COALESCE(SUM(CASE WHEN kind = 'withdrawal' AND method = 'bank' THEN amount END), 0) AS withdrawn_bank
         FROM owner_debts WHERE entry_date BETWEEN :from AND :to`
      )
      .get(p);
    const by_owner = db
      .prepare(
        `SELECT o.id, o.full_name,
           COALESCE(SUM(CASE WHEN d.kind = 'withdrawal' AND d.entry_date BETWEEN :from AND :to THEN d.amount END), 0) AS withdrawn,
           COALESCE(SUM(CASE WHEN d.kind = 'repayment' AND d.entry_date BETWEEN :from AND :to THEN d.amount END), 0) AS repaid,
           COALESCE(SUM(CASE WHEN d.kind = 'withdrawal' THEN d.amount ELSE -d.amount END), 0) AS balance
         FROM owner_debts d JOIN users o ON o.id = d.owner_id GROUP BY o.id ORDER BY balance DESC`
      )
      .all(p)
      .map((o) => ({ ...o, withdrawn: v.round2(o.withdrawn), repaid: v.round2(o.repaid), balance: v.round2(o.balance) }));
    const owner_debts = {
      withdrawn: v.round2(debts.withdrawn), repaid: v.round2(debts.repaid),
      withdrawn_drawer: v.round2(debts.withdrawn_drawer), withdrawn_bank: v.round2(debts.withdrawn_bank),
      balance: v.round2(by_owner.reduce((a, o) => a + o.balance, 0)),
      by_owner: by_owner.filter((o) => o.withdrawn || o.repaid || Math.abs(o.balance) > 0.005),
    };
    // Cash lent to customers from the drawer (manual debts): it left, but it is owed back, so profit is unchanged.
    const customer_loans = v.round2(
      db.prepare("SELECT COALESCE(SUM(amount), 0) AS v FROM customer_debts WHERE method = 'drawer' AND entry_date BETWEEN :from AND :to").get(p).v
    );
    const net = v.round2(money_in - supplier_paid - expenses - customer_loans);

    return {
      from, to,
      cash_flow: {
        receipts, money_in, cash_exchanged, supplier_by_method, supplier_paid, expenses, customer_loans, net,
        owner_withdrawn: owner_debts.withdrawn, owner_repaid: owner_debts.repaid,
        net_after_owners: v.round2(net - owner_debts.withdrawn + owner_debts.repaid),
      },
      owner_debts,
      profit: {
        revenue: v.round2(sales.revenue),
        gross_profit: v.round2(sales.gross_profit),
        expenses,
        stock_losses: v.round2(losses),
        net_profit: v.round2(sales.gross_profit - expenses - losses),
      },
      expenses_by_category,
      receivables,
      payables: v.round2(payables),
      shifts: {
        count: shifts.count, shortage: v.round2(shifts.shortage), surplus: v.round2(shifts.surplus),
        taken_out: v.round2(shifts.taken_out), drawer_now: cash.drawerNow(db).cash,
      },
    };
  });
}

module.exports = { register };
