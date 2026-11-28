'use strict';
// Cash drawer bookkeeping shared by sales, expenses and supplier payments.
//
// One drawer, one open shift at a time. Every movement of money is a row somewhere:
//   sale_payments      money received from customers (negative rows are refunds)
//   expenses           money spent on running the pharmacy
//   supplier_payments  money paid to suppliers for received purchase orders
// A row that touches the physical drawer carries the shift it happened in, so the cash
// that should be in the drawer when a shift closes can be worked out exactly.
const { HttpError } = require('./http');
const v = require('./validate');

/** How customers pay. */
const RECEIPT_METHODS = ['cash', 'bank', 'card'];
/** Where money going out comes from: the till drawer, other cash (safe/owner), or the bank. */
const PAYOUT_METHODS = ['drawer', 'cash', 'bank'];

function currentShift(db) {
  return db.prepare('SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1').get() || null;
}

function requireShift(db) {
  const shift = currentShift(db);
  if (!shift) throw new HttpError(409, 'لا توجد وردية مفتوحة — افتح الوردية أولاً من صفحة "الوردية والصندوق"');
  return shift;
}

/** Shift to attach a money movement to. Cash in/out of the drawer is only allowed while a shift is open. */
function shiftFor(db, touchesDrawer) {
  return touchesDrawer ? requireShift(db) : currentShift(db);
}

/** Record money received from (amount > 0) or refunded to (amount < 0) a customer for a sale. */
function recordSalePayment(db, { sale_id, amount, method, user_id, shift_id, note = null, bank_ref = null }) {
  db.prepare(
    'INSERT INTO sale_payments (sale_id, amount, method, user_id, shift_id, note, bank_ref) VALUES (?,?,?,?,?,?,?)'
  ).run(sale_id, amount, method, user_id, shift_id ?? null, note, method === 'bank' ? bank_ref : null);
}

/** Everything that happened in a shift, and the cash that should be in the drawer. */
function shiftSummary(db, shift) {
  const receipts = db
    .prepare(
      `SELECT method,
         COALESCE(SUM(CASE WHEN amount > 0 THEN amount END), 0) AS received,
         COALESCE(SUM(CASE WHEN amount < 0 THEN -amount END), 0) AS refunded
       FROM sale_payments WHERE shift_id = ? GROUP BY method`
    )
    .all(shift.id);
  const of = (m, k) => receipts.find((r) => r.method === m)?.[k] || 0;
  const sales = db
    .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total FROM sales WHERE shift_id = ?')
    .get(shift.id);
  const credit = db
    .prepare("SELECT COALESCE(SUM(total - paid), 0) AS v FROM sales WHERE shift_id = ? AND status = 'completed'")
    .get(shift.id).v;
  const expenses = db
    .prepare("SELECT COALESCE(SUM(amount), 0) AS v FROM expenses WHERE shift_id = ? AND method = 'drawer'")
    .get(shift.id).v;
  const suppliers = db
    .prepare("SELECT COALESCE(SUM(amount), 0) AS v FROM supplier_payments WHERE shift_id = ? AND method = 'drawer'")
    .get(shift.id).v;
  const s = {
    sales_count: sales.count,
    sales_total: v.round2(sales.total),
    unpaid_credit: v.round2(credit),
    opening_cash: shift.opening_cash,
    cash_received: v.round2(of('cash', 'received')),
    cash_refunded: v.round2(of('cash', 'refunded')),
    bank_received: v.round2(of('bank', 'received') - of('bank', 'refunded')),
    card_received: v.round2(of('card', 'received') - of('card', 'refunded')),
    drawer_expenses: v.round2(expenses),
    drawer_supplier_payments: v.round2(suppliers),
  };
  s.expected_cash = v.round2(
    s.opening_cash + s.cash_received - s.cash_refunded - s.drawer_expenses - s.drawer_supplier_payments
  );
  return s;
}

module.exports = {
  RECEIPT_METHODS, PAYOUT_METHODS, currentShift, requireShift, shiftFor, recordSalePayment, shiftSummary,
};
