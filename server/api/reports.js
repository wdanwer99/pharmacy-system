'use strict';
const path = require('node:path');
const { bad, notFound } = require('../http');
const v = require('../validate');
const backup = require('../backup');
const cash = require('../cash');

const RESTORE_WORD = 'استعادة';

function register(router, { db, config }) {
  const range = (query) => {
    const from = v.date(query.from, 'من تاريخ') || v.today(-29);
    const to = v.date(query.to, 'إلى تاريخ') || v.today();
    if (from > to) throw bad('تاريخ البداية بعد تاريخ النهاية');
    return { from, to };
  };

  router.get('/api/dashboard', 'user', ({ user }) => {
    const today = v.today();
    const t = db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(total),0) AS revenue, COALESCE(SUM(total - cost_total),0) AS profit
         FROM sales WHERE status = 'completed' AND date(created_at) = ?`
      )
      .get(today);
    const days = Number(db.prepare("SELECT value FROM settings WHERE key = 'expiry_alert_days'").get()?.value) || 90;
    const counts = {
      expired: db.prepare('SELECT COUNT(*) AS n FROM batches WHERE quantity > 0 AND expiry_date < ?').get(today).n,
      expiring: db
        .prepare('SELECT COUNT(*) AS n FROM batches WHERE quantity > 0 AND expiry_date >= ? AND expiry_date <= ?')
        .get(today, v.today(days)).n,
      low_stock: db
        .prepare(
          `SELECT COUNT(*) AS n FROM (
             SELECT m.min_stock, COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.expiry_date >= ?),0) AS stock
             FROM medicines m WHERE m.active = 1) WHERE stock <= min_stock AND (min_stock > 0 OR stock <= 0)`
        )
        .get(today).n,
      pending_prescriptions: db.prepare("SELECT COUNT(*) AS n FROM prescriptions WHERE status = 'pending'").get().n,
      open_orders: db.prepare("SELECT COUNT(*) AS n FROM purchase_orders WHERE status IN ('draft','ordered')").get().n,
      order_needs: db.prepare("SELECT COUNT(*) AS n FROM order_needs WHERE status = 'open'").get().n,
      medicines: db.prepare('SELECT COUNT(*) AS n FROM medicines WHERE active = 1').get().n,
    };
    const week = db
      .prepare(
        `SELECT date(created_at) AS day, COUNT(*) AS count, SUM(total) AS revenue FROM sales
         WHERE status = 'completed' AND date(created_at) >= ? GROUP BY 1 ORDER BY 1`
      )
      .all(v.today(-6));
    const recent = db
      .prepare(
        `SELECT s.id, s.invoice_no, s.total, s.status, s.created_at, u.full_name AS user_name, c.name AS customer_name
         FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
         WHERE (:all = 1 OR s.user_id = :uid) ORDER BY s.id DESC LIMIT 8`
      )
      .all({ all: user.role === 'admin' ? 1 : 0, uid: user.id });
    const result = { today: { count: t.count, revenue: t.revenue }, counts, week, recent, expiry_alert_days: days };
    result.shift_open = !!cash.currentShift(db);
    if (user.role === 'admin') {
      result.today.profit = v.round2(t.profit);
      result.receivables = v.round2(
        db.prepare("SELECT COALESCE(SUM(total - paid), 0) AS v FROM sales WHERE status = 'completed' AND total - paid > 0.005").get().v
      );
      result.payables = v.round2(
        db.prepare("SELECT COALESCE(SUM(total - paid), 0) AS v FROM purchase_orders WHERE status = 'received' AND total - paid > 0.005").get().v
      );
    }
    return result;
  });

  router.get('/api/reports/sales', 'admin', ({ query }) => {
    const { from, to } = range(query);
    const base = "status = 'completed' AND date(created_at) BETWEEN :from AND :to";
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(subtotal),0) AS gross, COALESCE(SUM(discount),0) AS discount,
           COALESCE(SUM(total),0) AS revenue, COALESCE(SUM(cost_total),0) AS cost,
           COALESCE(SUM(total - cost_total),0) AS profit, COALESCE(SUM(total - paid),0) AS unpaid
         FROM sales WHERE ${base}`
      )
      .get({ from, to });
    const returned = db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(total),0) AS total FROM sales
         WHERE status = 'returned' AND date(created_at) BETWEEN :from AND :to`
      )
      .get({ from, to });
    const by_day = db
      .prepare(
        `SELECT date(created_at) AS day, COUNT(*) AS count, SUM(total) AS revenue, SUM(cost_total) AS cost,
           SUM(total - cost_total) AS profit, SUM(discount) AS discount
         FROM sales WHERE ${base} GROUP BY 1 ORDER BY 1`
      )
      .all({ from, to });
    const by_payment = db
      .prepare(`SELECT payment_method, COUNT(*) AS count, SUM(total) AS revenue FROM sales WHERE ${base} GROUP BY 1`)
      .all({ from, to });
    const by_user = db
      .prepare(
        `SELECT u.full_name AS user_name, COUNT(*) AS count, SUM(s.total) AS revenue FROM sales s
         JOIN users u ON u.id = s.user_id WHERE s.status = 'completed' AND date(s.created_at) BETWEEN :from AND :to
         GROUP BY s.user_id ORDER BY revenue DESC`
      )
      .all({ from, to });
    const top_medicines = db
      .prepare(
        `SELECT m.id, m.name, SUM(si.quantity) AS quantity, SUM(si.line_total) AS revenue,
           SUM(si.line_total - si.cost_total) AS profit
         FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN medicines m ON m.id = si.medicine_id
         WHERE s.status = 'completed' AND date(s.created_at) BETWEEN :from AND :to
         GROUP BY m.id ORDER BY revenue DESC LIMIT 50`
      )
      .all({ from, to });
    const purchases = db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(total),0) AS total FROM purchase_orders
         WHERE status = 'received' AND received_date BETWEEN :from AND :to`
      )
      .get({ from, to });
    const losses = db
      .prepare(
        `SELECT COALESCE(SUM(-a.quantity_change * b.cost_price),0) AS value, COALESCE(SUM(-a.quantity_change),0) AS quantity
         FROM stock_adjustments a JOIN batches b ON b.id = a.batch_id
         WHERE a.quantity_change < 0 AND date(a.created_at) BETWEEN :from AND :to`
      )
      .get({ from, to });
    for (const k of Object.keys(totals)) if (typeof totals[k] === 'number') totals[k] = v.round2(totals[k]);
    return { from, to, totals, returned, by_day, by_payment, by_user, top_medicines, purchases, losses };
  });

  // One day for the owner: sales and profit, money in by method, money out, returns, losses, drawer counts,
  // and what needs attention now (debts, expiry, stock). Made to be read on a phone.
  router.get('/api/reports/daily', 'admin', ({ query }) => {
    const date = v.date(query.date, 'التاريخ') || v.today();
    const day = { d: date };
    const r2 = (o) => {
      for (const k of Object.keys(o)) if (typeof o[k] === 'number') o[k] = v.round2(o[k]);
      return o;
    };
    const salesOf = (d) =>
      r2(
        db
          .prepare(
            `SELECT COUNT(*) AS count, COALESCE(SUM(subtotal),0) AS gross, COALESCE(SUM(discount),0) AS discount,
               COALESCE(SUM(total),0) AS revenue, COALESCE(SUM(cost_total),0) AS cost,
               COALESCE(SUM(total - cost_total),0) AS profit, COALESCE(SUM(total - paid),0) AS credit
             FROM sales WHERE status = 'completed' AND date(created_at) = :d`
          )
          .get({ d })
      );
    const sales = salesOf(date);
    const prev = (n) => {
      const t = new Date(date + 'T12:00:00');
      t.setDate(t.getDate() - n);
      return t.toISOString().slice(0, 10);
    };
    const yesterday = salesOf(prev(1));
    const last_week = salesOf(prev(7));

    // Money received that day by method (refunds taken off), and debts collected on older invoices.
    const received = db
      .prepare(
        `SELECT method, COALESCE(SUM(CASE WHEN amount > 0 THEN amount END),0) AS received,
           COALESCE(SUM(CASE WHEN amount < 0 THEN -amount END),0) AS refunded
         FROM sale_payments WHERE date(created_at) = :d GROUP BY method`
      )
      .all(day)
      .map(r2);
    const debt_collected = r2(
      db
        .prepare(
          `SELECT COUNT(*) AS count, COALESCE(SUM(p.amount),0) AS total FROM sale_payments p JOIN sales s ON s.id = p.sale_id
           WHERE p.amount > 0 AND date(p.created_at) = :d AND date(s.created_at) < :d`
        )
        .get(day)
    );
    const returns = r2(
      db
        .prepare(
          `SELECT COUNT(*) AS count, COALESCE(SUM(total),0) AS total FROM sales
           WHERE status = 'returned' AND date(returned_at) = :d`
        )
        .get(day)
    );
    const expenses = db
      .prepare(
        `SELECT category, COUNT(*) AS count, SUM(amount) AS total FROM expenses
         WHERE expense_date = :d GROUP BY category ORDER BY total DESC`
      )
      .all(day)
      .map(r2);
    const expenses_total = v.round2(expenses.reduce((a, e) => a + e.total, 0));
    const supplier_payments = r2(
      db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(amount),0) AS total FROM supplier_payments WHERE date(created_at) = :d').get(day)
    );
    const cash_exchanges = r2(
      db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(amount),0) AS total FROM cash_exchanges WHERE date(created_at) = :d').get(day)
    );
    const losses = r2(
      db
        .prepare(
          `SELECT COALESCE(SUM(-a.quantity_change * b.cost_price),0) AS value, COUNT(*) AS count
           FROM stock_adjustments a JOIN batches b ON b.id = a.batch_id
           WHERE a.quantity_change < 0 AND date(a.created_at) = :d`
        )
        .get(day)
    );
    // Owners' debts (مديونية) that day, per admin: money taken and paid back. Not an expense.
    const owner_debts = db
      .prepare(
        `SELECT o.full_name AS owner_name,
           COALESCE(SUM(CASE WHEN d.kind = 'withdrawal' THEN d.amount END),0) AS withdrawn,
           COALESCE(SUM(CASE WHEN d.kind = 'repayment' THEN d.amount END),0) AS repaid
         FROM owner_debts d JOIN users o ON o.id = d.owner_id WHERE d.entry_date = :d
         GROUP BY d.owner_id ORDER BY withdrawn DESC`
      )
      .all(day)
      .map(r2);
    const shifts = db
      .prepare(
        `SELECT sh.id, sh.opened_at, sh.closed_at, sh.expected_cash, sh.counted_cash, sh.difference, sh.opening_difference,
           sh.taken_out, sh.taken_out_note, u.full_name AS user_name, cu.full_name AS closed_by_name
         FROM shifts sh JOIN users u ON u.id = sh.user_id LEFT JOIN users cu ON cu.id = sh.closed_by
         WHERE date(sh.opened_at) = :d OR date(sh.closed_at) = :d OR (sh.closed_at IS NULL AND date(sh.opened_at) <= :d)
         ORDER BY sh.id`
      )
      .all(day);
    const by_user = db
      .prepare(
        `SELECT u.full_name AS user_name, COUNT(*) AS count, SUM(s.total) AS revenue FROM sales s JOIN users u ON u.id = s.user_id
         WHERE s.status = 'completed' AND date(s.created_at) = :d GROUP BY s.user_id ORDER BY revenue DESC`
      )
      .all(day)
      .map(r2);
    const top = db
      .prepare(
        `SELECT m.id, m.name, m.pack_size, m.unit, SUM(si.quantity) AS quantity, SUM(si.line_total) AS revenue
         FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN medicines m ON m.id = si.medicine_id
         WHERE s.status = 'completed' AND date(s.created_at) = :d GROUP BY m.id ORDER BY revenue DESC LIMIT 5`
      )
      .all(day)
      .map(r2);

    // Right now (not tied to the chosen day).
    const today = v.today();
    const critical = Number(db.prepare("SELECT value FROM settings WHERE key = 'critical_expiry_days'").get()?.value) || 7;
    const stockSql = `SELECT m.min_stock, COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.expiry_date >= :t),0) AS stock
                      FROM medicines m WHERE m.active = 1`;
    const now = {
      receivables: v.round2(
        db.prepare("SELECT COALESCE(SUM(total - paid), 0) AS v FROM sales WHERE status = 'completed' AND total - paid > 0.005").get().v
      ),
      payables: v.round2(
        db.prepare("SELECT COALESCE(SUM(total - paid), 0) AS v FROM purchase_orders WHERE status = 'received' AND total - paid > 0.005").get().v
      ),
      drawer_cash: cash.drawerNow(db).cash,
      owner_debts: v.round2(
        db.prepare("SELECT COALESCE(SUM(CASE WHEN kind = 'withdrawal' THEN amount ELSE -amount END), 0) AS v FROM owner_debts").get().v
      ),
      shift_open: !!cash.currentShift(db),
      expired: db.prepare('SELECT COUNT(*) AS n FROM batches WHERE quantity > 0 AND expiry_date < ?').get(today).n,
      expiring_soon: db
        .prepare('SELECT COUNT(*) AS n FROM batches WHERE quantity > 0 AND expiry_date >= ? AND expiry_date <= ?')
        .get(today, v.today(critical)).n,
      critical_days: critical,
      out_of_stock: db.prepare(`SELECT COUNT(*) AS n FROM (${stockSql}) WHERE stock <= 0`).get({ t: today }).n,
      low_stock: db.prepare(`SELECT COUNT(*) AS n FROM (${stockSql}) WHERE stock > 0 AND stock <= min_stock`).get({ t: today }).n,
    };

    const net_profit = v.round2(sales.profit - expenses_total - losses.value);
    return {
      date, sales, yesterday, last_week, received, debt_collected, returns, expenses, expenses_total,
      supplier_payments, cash_exchanges, owner_debts, losses, net_profit, shifts, by_user, top, now,
    };
  });

  router.get('/api/reports/inventory', 'admin', () => {
    const today = v.today();
    const value = db
      .prepare(
        `SELECT COALESCE(SUM(b.quantity * b.cost_price),0) AS cost_value,
           COALESCE(SUM(b.quantity * m.sell_price),0) AS sell_value,
           COALESCE(SUM(b.quantity),0) AS units
         FROM batches b JOIN medicines m ON m.id = b.medicine_id WHERE b.quantity > 0 AND b.expiry_date >= ?`
      )
      .get(today);
    const expired_value = db
      .prepare('SELECT COALESCE(SUM(quantity * cost_price),0) AS v FROM batches WHERE quantity > 0 AND expiry_date < ?')
      .get(today).v;
    const by_category = db
      .prepare(
        `SELECT COALESCE(m.category, 'بدون تصنيف') AS category, COUNT(DISTINCT m.id) AS items,
           COALESCE(SUM(b.quantity),0) AS units, COALESCE(SUM(b.quantity * b.cost_price),0) AS cost_value
         FROM medicines m LEFT JOIN batches b ON b.medicine_id = m.id AND b.quantity > 0 AND b.expiry_date >= ?
         WHERE m.active = 1 GROUP BY 1 ORDER BY cost_value DESC`
      )
      .all(today);
    return { ...value, expired_value, by_category };
  });

  // ---------------- Backups ----------------
  router.get('/api/backups', 'admin', () => ({ dir: config.backupDir, backups: backup.listBackups(config.backupDir) }));

  router.post('/api/backups', 'admin', () => {
    const name = backup.createBackup(db, config.backupDir, 'manual');
    return { name };
  });

  // Replace all data with an uploaded backup file (Settings → restore). The current data is saved as a
  // "prerestore" backup first, and everyone is logged out after it.
  router.upload('/api/backups/restore', 'admin', 200 * 1024 * 1024, ({ body, query, user }) => {
    if (!config.restoreDatabase) throw bad('الاستعادة غير متاحة على هذا الخادم');
    if (String(query.confirm || '').trim() !== RESTORE_WORD) throw bad(`اكتب كلمة "${RESTORE_WORD}" للتأكيد`);
    const saved = config.restoreDatabase(body);
    console.log(`[restore] ${user.username}: data replaced by an uploaded backup (${body.length} bytes); previous data saved as ${saved}`);
    return { saved };
  });

  router.get('/api/backups/:name', 'admin', ({ params }) => {
    if (!backup.isValidName(params.name)) throw notFound('النسخة غير موجودة');
    const file = path.join(config.backupDir, params.name);
    return { __download: file, name: params.name };
  });
}

module.exports = { register };
