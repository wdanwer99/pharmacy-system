'use strict';
// Salaries (admin only): the staff list, advances given before payday, and monthly salary payments.
// Advances not yet taken back are subtracted from the next salary paid. Every amount of money that leaves
// (an advance, or the net salary) is also written as an expense, so it shows in net profit and in the drawer.
const { bad, notFound } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const cash = require('../cash');

const EXPENSE_CATEGORY = 'رواتب وأجور';

function register(router, { db }) {
  const getEmployee = (id) => {
    const e = db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(id));
    if (!e) throw notFound('الموظف غير موجود');
    return e;
  };

  const period = (value) => {
    const s = String(value ?? '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) throw bad('اختر الشهر');
    return s;
  };

  const payoutMethod = (value) => {
    if (!cash.PAYOUT_METHODS.includes(value)) throw bad('اختر مصدر الدفع');
    return value;
  };

  /** Advances given and not yet taken off a salary. */
  const openAdvances = (employeeId) =>
    db.prepare('SELECT * FROM salary_advances WHERE employee_id = ? AND salary_payment_id IS NULL ORDER BY advance_date, id').all(employeeId);
  const openTotal = (employeeId) => v.round2(openAdvances(employeeId).reduce((a, r) => a + r.amount, 0));

  /** Write the money that left as an expense; drawer money leaves today from the open shift. Returns { id, date }. */
  function addExpense({ amount, method, date, description, user }) {
    const shift = cash.shiftFor(db, method === 'drawer');
    const expense_date = method === 'drawer' ? v.today() : date || v.today();
    if (expense_date > v.today()) throw bad('التاريخ في المستقبل');
    const r = db
      .prepare('INSERT INTO expenses (expense_date, category, description, amount, method, shift_id, user_id) VALUES (?,?,?,?,?,?,?)')
      .run(expense_date, EXPENSE_CATEGORY, description, amount, method, method === 'drawer' ? shift.id : null, user.id);
    return { id: Number(r.lastInsertRowid), date: expense_date };
  }

  /** Remove an expense made by a salary record; money counted in a closed shift can't be taken back. */
  function removeExpense(expenseId) {
    if (!expenseId) return;
    const e = db.prepare('SELECT shift_id FROM expenses WHERE id = ?').get(expenseId);
    if (!e) return;
    if (e.shift_id && db.prepare('SELECT closed_at FROM shifts WHERE id = ?').get(e.shift_id)?.closed_at) {
      throw bad('لا يمكن الحذف: المبلغ محسوب ضمن وردية مغلقة');
    }
    db.prepare('DELETE FROM expenses WHERE id = ?').run(expenseId);
  }

  function employeeFields(body) {
    return {
      name: v.text(body.name, 'الاسم', { required: true, max: 100 }),
      job_title: v.text(body.job_title, 'الوظيفة', { max: 100 }),
      phone: v.text(body.phone, 'الهاتف', { max: 30 }),
      base_salary: v.money(body.base_salary, 'الراتب الأساسي', { required: true }),
      hired_at: v.date(body.hired_at, 'تاريخ التعيين'),
      notes: v.text(body.notes, 'ملاحظات', { max: 500 }),
    };
  }

  /** The pharmacist login an employee uses (null = none). `e` is the employee being edited, if any. */
  function linkedUser(value, e = null) {
    if (value === undefined) return e?.user_id ?? null;
    if (value === null || value === '') return null;
    const id = Number(value);
    if (id === e?.user_id) return id;
    if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'pharmacist' AND active = 1").get(id)) throw bad('اختر حساب صيدلي فعّال');
    const other = db.prepare('SELECT name FROM employees WHERE user_id = ?').get(id);
    if (other) throw bad(`هذا الحساب مرتبط بالموظف ${other.name}`);
    return id;
  }

  /** Write an advance and its expense. self_taken: the pharmacist took it from the drawer himself. */
  function addAdvance(e, { amount, method, date, notes, user, self_taken = 0 }) {
    const what = self_taken ? 'سلفة أخذها في الوردية' : 'سلفة';
    const exp = addExpense({ amount, method, date, description: `${what} — ${e.name}${notes ? ` (${notes})` : ''}`, user });
    const r = db
      .prepare(
        `INSERT INTO salary_advances (employee_id, advance_date, amount, method, expense_id, user_id, notes, self_taken)
         VALUES (?,?,?,?,?,?,?,?)`
      )
      .run(e.id, exp.date, amount, method, exp.id, user.id, notes, self_taken);
    return db.prepare('SELECT * FROM salary_advances WHERE id = ?').get(r.lastInsertRowid);
  }

  // ---------------- Employees ----------------
  // ?period=YYYY-MM adds whether each one was paid for that month.
  router.get('/api/employees', 'admin', ({ query }) => {
    const p = query.period ? period(query.period) : v.today().slice(0, 7);
    const rows = db
      .prepare(
        `SELECT e.*,
           COALESCE((SELECT SUM(amount) FROM salary_advances a WHERE a.employee_id = e.id AND a.salary_payment_id IS NULL), 0) AS open_advances,
           (SELECT MAX(period) FROM salary_payments s WHERE s.employee_id = e.id) AS last_period,
           s.id AS payment_id, s.net_paid, s.pay_date
         FROM employees e
         LEFT JOIN salary_payments s ON s.employee_id = e.id AND s.period = ?
         ORDER BY e.active DESC, e.name`
      )
      .all(p)
      .map((r) => ({ ...r, open_advances: v.round2(r.open_advances) }));
    const active = rows.filter((r) => r.active);
    return {
      period: p,
      rows,
      totals: {
        payroll: v.round2(active.reduce((a, r) => a + r.base_salary, 0)),
        open_advances: v.round2(rows.reduce((a, r) => a + r.open_advances, 0)),
        paid: v.round2(rows.reduce((a, r) => a + (r.net_paid || 0), 0)),
        unpaid: active.filter((r) => !r.payment_id).length,
      },
    };
  });

  router.post('/api/employees', 'admin', ({ body }) => {
    const f = employeeFields(body);
    const r = db
      .prepare('INSERT INTO employees (name, job_title, phone, base_salary, hired_at, notes, user_id) VALUES (?,?,?,?,?,?,?)')
      .run(f.name, f.job_title, f.phone, f.base_salary, f.hired_at, f.notes, linkedUser(body.user_id));
    return getEmployee(r.lastInsertRowid);
  });

  router.put('/api/employees/:id', 'admin', ({ params, body }) => {
    const e = getEmployee(params.id);
    const f = employeeFields(body);
    const active = body.active === undefined ? e.active : v.bool(body.active);
    db.prepare('UPDATE employees SET name=?, job_title=?, phone=?, base_salary=?, hired_at=?, notes=?, active=?, user_id=? WHERE id=?')
      .run(f.name, f.job_title, f.phone, f.base_salary, f.hired_at, f.notes, active, linkedUser(body.user_id, e), e.id);
    return getEmployee(e.id);
  });

  router.del('/api/employees/:id', 'admin', ({ params }) => {
    const e = getEmployee(params.id);
    const used =
      db.prepare('SELECT 1 FROM salary_payments WHERE employee_id = ? LIMIT 1').get(e.id) ||
      db.prepare('SELECT 1 FROM salary_advances WHERE employee_id = ? LIMIT 1').get(e.id);
    if (used) throw bad('للموظف سجل رواتب أو سلف: أوقفه بدلاً من حذفه');
    db.prepare('DELETE FROM employees WHERE id = ?').run(e.id);
    return { ok: true };
  });

  // Everything about one employee: advances and the salary history, newest first.
  router.get('/api/employees/:id', 'admin', ({ params }) => {
    const e = getEmployee(params.id);
    const advances = db
      .prepare(
        `SELECT a.*, u.full_name AS user_name, s.period AS deducted_in
         FROM salary_advances a JOIN users u ON u.id = a.user_id
         LEFT JOIN salary_payments s ON s.id = a.salary_payment_id
         WHERE a.employee_id = ? ORDER BY a.advance_date DESC, a.id DESC`
      )
      .all(e.id);
    const payments = db
      .prepare(
        `SELECT s.*, u.full_name AS user_name FROM salary_payments s JOIN users u ON u.id = s.user_id
         WHERE s.employee_id = ? ORDER BY s.period DESC`
      )
      .all(e.id);
    const open_advances = v.round2(advances.filter((a) => !a.salary_payment_id).reduce((t, a) => t + a.amount, 0));
    return {
      ...e,
      open_advances,
      advances,
      payments,
      total_paid: v.round2(payments.reduce((t, p) => t + p.net_paid, 0)),
      total_advances: v.round2(advances.filter((a) => a.method !== 'carry').reduce((t, a) => t + a.amount, 0)),
    };
  });

  // ---------------- Advances ----------------
  router.post('/api/employees/:id/advances', 'admin', ({ params, body, user }) => {
    const e = getEmployee(params.id);
    if (!e.active) throw bad('الموظف موقوف');
    const amount = v.money(body.amount, 'المبلغ', { required: true });
    if (amount <= 0) throw bad('أدخل مبلغاً أكبر من صفر');
    const method = payoutMethod(body.method);
    const notes = v.text(body.notes, 'ملاحظات', { max: 300 });
    const date = v.date(body.advance_date, 'التاريخ');
    return transaction(db, () => addAdvance(e, { amount, method, date, notes, user }));
  });

  // ---------------- Cash a pharmacist takes for himself during a shift ----------------
  // He records it under his own login; it leaves the open shift's drawer and comes off his next salary.
  // Only the admin sees the record. A mistake is removed like any advance, while its shift is open.
  router.post('/api/shift-takings', 'user', ({ body, user }) => {
    const amount = v.money(body.amount, 'المبلغ', { required: true });
    if (amount <= 0) throw bad('أدخل مبلغاً أكبر من صفر');
    const notes = v.text(body.notes, 'ملاحظات', { max: 300 });
    return transaction(db, () => {
      const e = db.prepare('SELECT * FROM employees WHERE user_id = ? AND active = 1').get(user.id);
      if (!e) throw bad('حسابك غير مرتبط بموظف في صفحة الرواتب — اطلب من المدير ربطه');
      const a = addAdvance(e, { amount, method: 'drawer', notes, user, self_taken: 1 });
      return { id: a.id, amount: a.amount };
    });
  });

  router.get('/api/shift-takings', 'admin', ({ query }) => {
    const from = v.date(query.from, 'من تاريخ') || v.today().slice(0, 8) + '01';
    const to = v.date(query.to, 'إلى تاريخ') || v.today();
    if (from > to) throw bad('تاريخ البداية بعد تاريخ النهاية');
    const rows = db
      .prepare(
        `SELECT a.id, a.employee_id, e.name AS employee_name, a.advance_date, a.created_at, a.amount, a.notes,
           x.shift_id, sh.closed_at AS shift_closed_at, s.period AS deducted_in
         FROM salary_advances a JOIN employees e ON e.id = a.employee_id
         LEFT JOIN expenses x ON x.id = a.expense_id LEFT JOIN shifts sh ON sh.id = x.shift_id
         LEFT JOIN salary_payments s ON s.id = a.salary_payment_id
         WHERE a.self_taken = 1 AND a.advance_date BETWEEN ? AND ?
         ORDER BY a.advance_date DESC, a.id DESC`
      )
      .all(from, to);
    return { from, to, rows };
  });

  router.del('/api/salary-advances/:id', 'admin', ({ params }) => {
    const a = db.prepare('SELECT * FROM salary_advances WHERE id = ?').get(Number(params.id));
    if (!a) throw notFound('السلفة غير موجودة');
    if (a.salary_payment_id) throw bad('السلفة خُصمت من راتب: احذف ذلك الراتب أولاً');
    if (a.method === 'carry') throw bad('هذا رصيد مرحّل من راتب سابق: احذف ذلك الراتب لإلغائه');
    return transaction(db, () => {
      db.prepare('DELETE FROM salary_advances WHERE id = ?').run(a.id);
      removeExpense(a.expense_id);
      return { ok: true };
    });
  });

  // ---------------- Salary payments ----------------
  /** What paying `employee` now comes to. The pay dialog shows the same sum (salaries.js in the browser). */
  function compute(e, body) {
    const base_salary = body.base_salary === undefined || body.base_salary === '' ? e.base_salary : v.money(body.base_salary, 'الراتب الأساسي');
    const bonus = v.money(body.bonus, 'الحوافز');
    const deduction = v.money(body.deduction, 'الخصومات');
    const gross = v.round2(base_salary + bonus - deduction);
    if (gross < 0) throw bad('الخصومات أكبر من الراتب');
    const open = openTotal(e.id);
    const advances_deducted = Math.min(open, gross);
    return {
      base_salary, bonus, deduction, gross, open_advances: open, advances_deducted,
      carried: v.round2(open - advances_deducted),
      net_paid: v.round2(gross - advances_deducted),
    };
  }

  router.post('/api/employees/:id/salaries', 'admin', ({ params, body, user }) => {
    const e = getEmployee(params.id);
    const p = period(body.period);
    const method = payoutMethod(body.method);
    const notes = v.text(body.notes, 'ملاحظات', { max: 300 });
    const date = v.date(body.pay_date, 'تاريخ الصرف');
    return transaction(db, () => {
      if (db.prepare('SELECT 1 FROM salary_payments WHERE employee_id = ? AND period = ?').get(e.id, p)) {
        throw bad(`راتب شهر ${p} مصروف مسبقاً لهذا الموظف`);
      }
      const c = compute(e, body);
      let expense = { id: null, date: method === 'drawer' ? v.today() : date || v.today() };
      if (expense.date > v.today()) throw bad('تاريخ الصرف في المستقبل');
      if (c.net_paid > 0) {
        expense = addExpense({ amount: c.net_paid, method, date, description: `راتب شهر ${p} — ${e.name}`, user });
      }
      const r = db
        .prepare(
          `INSERT INTO salary_payments (employee_id, period, pay_date, base_salary, bonus, deduction, advances_deducted, net_paid,
             method, expense_id, user_id, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(e.id, p, expense.date, c.base_salary, c.bonus, c.deduction, c.advances_deducted, c.net_paid, method, expense.id, user.id, notes);
      const paymentId = Number(r.lastInsertRowid);
      db.prepare('UPDATE salary_advances SET salary_payment_id = ? WHERE employee_id = ? AND salary_payment_id IS NULL').run(paymentId, e.id);
      if (c.carried > 0) {
        db.prepare(
          `INSERT INTO salary_advances (employee_id, advance_date, amount, method, carried_by_payment_id, user_id, notes)
           VALUES (?,?,?,'carry',?,?,?)`
        ).run(e.id, expense.date, c.carried, paymentId, user.id, `باقي سلف لم يغطّها راتب ${p}`);
      }
      return db.prepare('SELECT * FROM salary_payments WHERE id = ?').get(paymentId);
    });
  });

  // Undo a salary payment: its advances become open again and the carried rest is removed.
  router.del('/api/salary-payments/:id', 'admin', ({ params }) => {
    const s = db.prepare('SELECT * FROM salary_payments WHERE id = ?').get(Number(params.id));
    if (!s) throw notFound('الراتب غير موجود');
    const carry = db.prepare('SELECT * FROM salary_advances WHERE carried_by_payment_id = ?').get(s.id);
    if (carry?.salary_payment_id) throw bad('باقي السلف من هذا الراتب خُصم من راتب لاحق: احذف الراتب اللاحق أولاً');
    return transaction(db, () => {
      if (carry) db.prepare('DELETE FROM salary_advances WHERE id = ?').run(carry.id);
      db.prepare('UPDATE salary_advances SET salary_payment_id = NULL WHERE salary_payment_id = ?').run(s.id);
      db.prepare('DELETE FROM salary_payments WHERE id = ?').run(s.id);
      removeExpense(s.expense_id);
      return { ok: true };
    });
  });
}

/** Whether an expense row belongs to a salary or an advance (those are removed from the salaries page). */
function isSalaryExpense(db, expenseId) {
  return Boolean(
    db.prepare('SELECT 1 FROM salary_payments WHERE expense_id = ?').get(expenseId) ||
      db.prepare('SELECT 1 FROM salary_advances WHERE expense_id = ?').get(expenseId)
  );
}

module.exports = { register, isSalaryExpense };
