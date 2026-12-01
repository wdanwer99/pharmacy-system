'use strict';
// Cash for Bankak: a customer takes cash from the drawer and sends the same amount to the pharmacy by Bankak.
// Recorded here on its own; with a sale it is recorded by POST /api/sales (cash_out). The cash leaves the
// drawer (shift count), the transfer shows on the Bankak transfers page, and the admin sees them all here.
const { bad, notFound } = require('../http');
const v = require('../validate');
const cash = require('../cash');
const { transaction } = require('../db');

function register(router, { db }) {
  // Everyone at the till, while a shift is open (the cash comes out of the drawer).
  router.post('/api/cash-exchanges', 'user', ({ body, user }) => {
    const amount = v.money(body.amount, 'مبلغ الكاش', { required: true });
    if (!(amount > 0)) throw bad('أدخل مبلغ الكاش');
    const bank_ref = v.bankRef(body.bank_ref);
    const note = v.text(body.note, 'ملاحظات', { max: 300 });
    return transaction(db, () => {
      const shift = cash.requireShift(db);
      return cash.recordCashExchange(db, { amount, bank_ref, shift_id: shift.id, user_id: user.id, note });
    });
  });

  router.get('/api/cash-exchanges', 'admin', ({ query }) => {
    const from = v.date(query.from, 'من تاريخ') || v.today(-29);
    const to = v.date(query.to, 'إلى تاريخ') || v.today();
    if (from > to) throw bad('تاريخ البداية بعد تاريخ النهاية');
    const rows = db
      .prepare(
        `SELECT x.*, u.full_name AS user_name, s.invoice_no, s.total AS sale_total,
           sh.closed_at AS shift_closed_at,
           -- A transfer with a sale is ticked on the Bankak page through its sale payment.
           COALESCE(x.matched_at, (SELECT p.matched_at FROM sale_payments p
             WHERE p.sale_id = x.sale_id AND p.method = 'bank' AND p.amount > 0 ORDER BY p.id LIMIT 1)) AS matched
         FROM cash_exchanges x JOIN users u ON u.id = x.user_id
         LEFT JOIN sales s ON s.id = x.sale_id
         JOIN shifts sh ON sh.id = x.shift_id
         WHERE date(x.created_at) BETWEEN ? AND ? ORDER BY x.id DESC LIMIT 10000`
      )
      .all(from, to);
    const sum = (list) => v.round2(list.reduce((a, r) => a + r.amount, 0));
    return {
      from, to, rows,
      summary: {
        count: rows.length,
        total: sum(rows),
        with_sale: rows.filter((r) => r.sale_id).length,
        unmatched_count: rows.filter((r) => !r.matched).length,
        unmatched_total: sum(rows.filter((r) => !r.matched)),
      },
    };
  });

  // A mistake at the till: only while its shift is open (a closed shift's drawer count is final).
  router.del('/api/cash-exchanges/:id', 'admin', ({ params }) => {
    const x = db.prepare('SELECT * FROM cash_exchanges WHERE id = ?').get(Number(params.id));
    if (!x) throw notFound('العملية غير موجودة');
    if (db.prepare('SELECT closed_at FROM shifts WHERE id = ?').get(x.shift_id)?.closed_at) {
      throw bad('لا يمكن الحذف: المبلغ محسوب ضمن وردية مغلقة');
    }
    db.prepare('DELETE FROM cash_exchanges WHERE id = ?').run(x.id);
    return { ok: true };
  });
}

module.exports = { register };
