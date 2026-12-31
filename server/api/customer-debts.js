'use strict';
// Manual customer debts (دين يدوي): what a customer owes without an invoice, and what was paid back of it.
// An old balance ('none') moves no money; cash lent from the till ('drawer') leaves the open shift's drawer.
// Neither is a sale: stock, revenue and profit are unchanged.
const { bad, notFound } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const cash = require('../cash');

const SOURCES = ['none', 'drawer'];

/** What the customer still owes on manual debts (invoices are not included). */
function manualBalance(db, customerId) {
  return v.round2(
    db
      .prepare("SELECT COALESCE(SUM(CASE WHEN kind = 'debt' THEN amount ELSE -amount END), 0) AS v FROM customer_debts WHERE customer_id = ?")
      .get(customerId).v
  );
}

/** The customer's manual entries, newest first. locked: its cash was counted in a shift that is now closed. */
function entriesOf(db, customerId) {
  return db
    .prepare(
      `SELECT d.id, d.kind, d.amount, d.method, d.entry_date, d.bank_ref, d.note, d.created_at, u.full_name AS user_name,
         (d.method IN ('drawer','cash') AND sh.closed_at IS NOT NULL) AS locked
       FROM customer_debts d JOIN users u ON u.id = d.user_id LEFT JOIN shifts sh ON sh.id = d.shift_id
       WHERE d.customer_id = ? ORDER BY d.entry_date DESC, d.id DESC`
    )
    .all(customerId)
    .map((r) => ({ ...r, locked: !!r.locked }));
}

function register(router, { db }) {
  const customerId = (params) => {
    const c = db.prepare('SELECT id FROM customers WHERE id = ?').get(Number(params.id));
    if (!c) throw notFound('العميل غير موجود');
    return c.id;
  };
  const readAmount = (body) => {
    const amount = v.money(body.amount, 'المبلغ', { required: true });
    if (!(amount > 0)) throw bad('أدخل مبلغاً أكبر من صفر');
    return amount;
  };
  const insert = (row) =>
    db
      .prepare(
        `INSERT INTO customer_debts (customer_id, kind, amount, method, entry_date, shift_id, bank_ref, note, user_id)
         VALUES (:customer_id, :kind, :amount, :method, :entry_date, :shift_id, :bank_ref, :note, :user_id)`
      )
      .run(row);

  // Admin only, like the other ways of taking money out of the drawer without a sale.
  router.post('/api/customers/:id/debts', 'admin', ({ params, body, user }) => {
    const amount = readAmount(body);
    const method = body.method;
    if (!SOURCES.includes(method)) throw bad('اختر نوع الدين');
    const note = v.text(body.note, 'ملاحظات', { max: 300 });
    return transaction(db, () => {
      const customer_id = customerId(params);
      const drawer = method === 'drawer';
      // Money taken from the drawer leaves it today, whatever date is typed.
      const entry_date = drawer ? v.today() : v.date(body.entry_date, 'التاريخ') || v.today();
      if (entry_date > v.today()) throw bad('التاريخ في المستقبل');
      const shift_id = drawer ? cash.requireShift(db).id : null;
      insert({ customer_id, kind: 'debt', amount, method, entry_date, shift_id, bank_ref: null, note, user_id: user.id });
      return { ok: true, manual_balance: manualBalance(db, customer_id) };
    });
  });

  router.post('/api/customers/:id/debt-payments', 'user', ({ params, body, user }) => {
    const amount = readAmount(body);
    const method = body.method;
    if (!cash.RECEIPT_METHODS.includes(method)) throw bad('اختر طريقة الدفع');
    const bank_ref = method === 'bank' ? v.bankRef(body.bank_ref) : null;
    const note = v.text(body.note, 'ملاحظات', { max: 300 });
    return transaction(db, () => {
      const customer_id = customerId(params);
      const due = manualBalance(db, customer_id);
      if (amount > due) throw bad(`المبلغ أكبر من المتبقي من الدين اليدوي (${due})`);
      const shift = cash.shiftFor(db, method === 'cash');
      insert({
        customer_id, kind: 'payment', amount, method, entry_date: v.today(), shift_id: shift?.id ?? null, bank_ref, note, user_id: user.id,
      });
      return { ok: true, manual_balance: v.round2(due - amount) };
    });
  });

  router.del('/api/customer-debts/:id', 'admin', ({ params }) =>
    transaction(db, () => {
      const row = db
        .prepare('SELECT d.*, sh.closed_at FROM customer_debts d LEFT JOIN shifts sh ON sh.id = d.shift_id WHERE d.id = ?')
        .get(Number(params.id));
      if (!row) throw notFound('القيد غير موجود');
      if (['drawer', 'cash'].includes(row.method) && row.closed_at) throw bad('لا يمكن الحذف: المبلغ محسوب ضمن وردية مغلقة');
      db.prepare('DELETE FROM customer_debts WHERE id = ?').run(row.id);
      const manual_balance = manualBalance(db, row.customer_id);
      if (manual_balance < 0) throw bad('لا يمكن حذف الدين: سُدِّد منه أكثر مما سيتبقى. احذف السداد أولاً');
      return { ok: true, manual_balance };
    })
  );
}

module.exports = { register, manualBalance, entriesOf };
