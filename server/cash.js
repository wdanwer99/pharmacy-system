'use strict';
// Cash drawer bookkeeping shared by sales, expenses and supplier payments.
//
// One drawer, one open shift at a time. Every movement of money is a row somewhere:
//   sale_payments      money received from customers (negative rows are refunds)
//   expenses           money spent on running the pharmacy
//   supplier_payments  money paid to suppliers for received purchase orders
//   cash_exchanges     cash handed out for a Bankak transfer of the same amount
//   owner_debts        money an admin took from the pharmacy (and paid back): مديونية
//   customer_debts     cash lent to a customer without a sale, and payments of such manual debts
// A row that touches the physical drawer carries the shift it happened in, so the cash
// that should be in the drawer when a shift closes can be worked out exactly.
const { HttpError } = require('./http');
const v = require('./validate');

/** How customers pay. */
const RECEIPT_METHODS = ['cash', 'bank', 'card'];
/** Where money going out comes from: the till drawer, other cash (safe/owner), or the bank. */
const PAYOUT_METHODS = ['drawer', 'cash', 'bank'];

/** All money received from customers, as a FROM source: invoice payments and refunds, and payments of manual debts. */
const RECEIPTS = `(SELECT amount, method, shift_id, created_at FROM sale_payments
  UNION ALL SELECT amount, method, shift_id, created_at FROM customer_debts WHERE kind = 'payment')`;

/** What customers owe now: unpaid invoices and manual debts. */
function receivables(db) {
  return v.round2(
    db
      .prepare(
        `SELECT (SELECT COALESCE(SUM(total - paid), 0) FROM sales WHERE status = 'completed' AND total - paid > 0.005)
           + (SELECT COALESCE(SUM(CASE WHEN kind = 'debt' THEN amount ELSE -amount END), 0) FROM customer_debts) AS v`
      )
      .get().v
  );
}

function currentShift(db) {
  return db.prepare('SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1').get() || null;
}

/**
 * The cash the last closed shift left in the drawer: what the next shift should find when it opens.
 * null when unknown (no shift yet, or the last one was closed before cash was carried between shifts).
 */
function carriedCash(db) {
  const last = db.prepare('SELECT left_in_drawer FROM shifts WHERE closed_at IS NOT NULL ORDER BY id DESC LIMIT 1').get();
  return last?.left_in_drawer ?? null;
}

/** The cash that should be in the drawer right now, across shifts (admin view), and the last time cash was taken out. */
function drawerNow(db) {
  const open = currentShift(db);
  const lastTaken = db
    .prepare(
      `SELECT id, closed_at, taken_out, taken_out_note FROM shifts
       WHERE closed_at IS NOT NULL AND taken_out > 0 ORDER BY id DESC LIMIT 1`
    )
    .get() || null;
  return { cash: open ? shiftSummary(db, open).expected_cash : carriedCash(db), last_taken_out: lastTaken };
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

/**
 * Cash taken from the drawer in return for a Bankak transfer of the same amount (bank_ref required: it is
 * how the admin finds the transfer). sale_id: the sale paid by the same transfer, or null. Returns the row.
 */
function recordCashExchange(db, { amount, bank_ref, sale_id = null, shift_id, user_id, note = null }) {
  if (!(amount > 0)) throw new HttpError(400, 'أدخل مبلغ الكاش');
  if (!bank_ref) throw new HttpError(400, 'رقم عملية بنكك مطلوب عند صرف كاش مقابل بنكك');
  const id = db
    .prepare('INSERT INTO cash_exchanges (amount, bank_ref, sale_id, shift_id, user_id, note) VALUES (?,?,?,?,?,?)')
    .run(amount, bank_ref, sale_id, shift_id, user_id, note).lastInsertRowid;
  return db.prepare('SELECT * FROM cash_exchanges WHERE id = ?').get(id);
}

/** Everything that happened in a shift, and the cash that should be in the drawer. */
function shiftSummary(db, shift) {
  const receipts = db
    .prepare(
      `SELECT method,
         COALESCE(SUM(CASE WHEN amount > 0 THEN amount END), 0) AS received,
         COALESCE(SUM(CASE WHEN amount < 0 THEN -amount END), 0) AS refunded
       FROM ${RECEIPTS} WHERE shift_id = ? GROUP BY method`
    )
    .all(shift.id);
  const of = (m, k) => receipts.find((r) => r.method === m)?.[k] || 0;
  const sales = db
    // What was sold in the shift, before any later returns (total is what is left after them).
    .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(total + returned_total), 0) AS total FROM sales WHERE shift_id = ?')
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
    // Cash handed out for Bankak transfers (the same amount came into the bank).
    cash_exchanged: v.round2(
      db.prepare('SELECT COALESCE(SUM(amount), 0) AS v FROM cash_exchanges WHERE shift_id = ?').get(shift.id).v
    ),
  };
  // Owners' debts: cash an admin took from the drawer during the shift, or paid back into it.
  // The cash taken at closing (at_close) was counted first, so it is not part of the expected amount.
  const debts = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind = 'withdrawal' THEN amount END), 0) AS taken,
         COALESCE(SUM(CASE WHEN kind = 'repayment' THEN amount END), 0) AS repaid
       FROM owner_debts WHERE shift_id = ? AND method = 'drawer' AND at_close = 0`
    )
    .get(shift.id);
  s.owner_withdrawals = v.round2(debts.taken);
  s.owner_repayments = v.round2(debts.repaid);
  // Cash lent to customers from the drawer (manual debts).
  s.customer_loans = v.round2(
    db.prepare("SELECT COALESCE(SUM(amount), 0) AS v FROM customer_debts WHERE shift_id = ? AND method = 'drawer'").get(shift.id).v
  );
  s.expected_cash = v.round2(
    s.opening_cash + s.cash_received - s.cash_refunded - s.drawer_expenses - s.drawer_supplier_payments - s.cash_exchanged
      - s.owner_withdrawals + s.owner_repayments - s.customer_loans
  );
  return s;
}

module.exports = {
  RECEIPT_METHODS, PAYOUT_METHODS, RECEIPTS, receivables, currentShift, carriedCash, drawerNow, requireShift, shiftFor, recordSalePayment, recordCashExchange, shiftSummary,
};
