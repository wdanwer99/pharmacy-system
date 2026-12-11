'use strict';
// Owners' debts (مديونية): every amount an admin takes from the pharmacy, from the till drawer during a shift
// or by a Bankak transfer, and every repayment. Each admin's balance = taken - repaid. It is not an expense:
// profit is unchanged, but drawer cash taken or paid back counts in the shift's expected cash (see cash.js).
// Admins only.
const { bad, notFound } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const cash = require('../cash');

const KINDS = ['withdrawal', 'repayment'];
const METHODS = ['drawer', 'bank'];

/** An admin who can owe the pharmacy money. An entry kept on a deactivated admin stays valid (keepId). */
function ownerOf(db, value, keepId = null) {
  const id = v.id(value, 'الشخص');
  if (!id) throw bad('اختر الشخص');
  const u = db.prepare('SELECT id, full_name, role, active FROM users WHERE id = ?').get(id);
  if (!u || u.role !== 'admin') throw bad('المديونية للمديرين فقط');
  if (!u.active && u.id !== keepId) throw bad('هذا المستخدم موقوف');
  return u;
}

/** What an admin still owes: everything taken minus everything paid back. */
function balanceOf(db, ownerId) {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind = 'withdrawal' THEN amount ELSE -amount END), 0) AS v
       FROM owner_debts WHERE owner_id = ?`
    )
    .get(ownerId);
  return v.round2(r.v);
}

/** Repayments may not add up to more than was taken. */
function assertNotOverpaid(db, ownerId) {
  const balance = balanceOf(db, ownerId);
  if (balance < -0.005) throw bad(`السداد أكبر من المديونية بمبلغ ${(-balance).toLocaleString('en')}`);
}

/**
 * The cash taken out of the drawer when a shift is closed, given to an admin: recorded as that admin's debt.
 * It was counted before it left, so it does not change the shift's expected cash (at_close).
 */
function recordAtClose(db, { shift_id, owner_id, amount, user_id, note }) {
  db.prepare(
    `INSERT INTO owner_debts (owner_id, kind, amount, method, entry_date, shift_id, at_close, note, user_id)
     VALUES (?, 'withdrawal', ?, 'drawer', ?, ?, 1, ?, ?)`
  ).run(owner_id, amount, v.today(), shift_id, note, user_id);
}

/** Admins who can be chosen as the person taking cash (also offered when a shift is closed). */
const activeOwners = (db) =>
  db.prepare("SELECT id, full_name FROM users WHERE role = 'admin' AND active = 1 ORDER BY full_name").all();

function register(router, { db }) {
  const load = (id) => {
    const row = db
      .prepare(
        `SELECT d.*, sh.closed_at AS shift_closed_at FROM owner_debts d LEFT JOIN shifts sh ON sh.id = d.shift_id
         WHERE d.id = ?`
      )
      .get(id);
    if (!row) throw notFound('القيد غير موجود');
    return row;
  };
  // Drawer cash in a closed shift was counted with that shift: its amount can no longer change.
  const locked = (row) => row.method === 'drawer' && !!row.shift_closed_at;

  router.get('/api/owner-debts', 'admin', ({ query }) => {
    const from = v.date(query.from, 'من تاريخ') || v.today(-29);
    const to = v.date(query.to, 'إلى تاريخ') || v.today();
    if (from > to) throw bad('تاريخ البداية بعد تاريخ النهاية');
    const ownerId = v.id(query.owner_id, 'الشخص');

    // Every admin, and anyone who has entries (an admin deactivated later), with all-time totals.
    const owners = db
      .prepare(
        `SELECT u.id, u.full_name, u.active,
           COALESCE(SUM(CASE WHEN d.kind = 'withdrawal' THEN d.amount END), 0) AS withdrawn,
           COALESCE(SUM(CASE WHEN d.kind = 'repayment' THEN d.amount END), 0) AS repaid,
           MAX(d.entry_date) AS last_date
         FROM users u LEFT JOIN owner_debts d ON d.owner_id = u.id
         WHERE u.role = 'admin' OR d.id IS NOT NULL
         GROUP BY u.id ORDER BY u.active DESC, u.full_name`
      )
      .all()
      .map((o) => ({ ...o, withdrawn: v.round2(o.withdrawn), repaid: v.round2(o.repaid), balance: v.round2(o.withdrawn - o.repaid) }));

    const rows = db
      .prepare(
        `SELECT d.*, o.full_name AS owner_name, u.full_name AS user_name, e.full_name AS updated_by_name,
           sh.closed_at AS shift_closed_at
         FROM owner_debts d JOIN users o ON o.id = d.owner_id JOIN users u ON u.id = d.user_id
         LEFT JOIN users e ON e.id = d.updated_by LEFT JOIN shifts sh ON sh.id = d.shift_id
         WHERE d.entry_date BETWEEN ? AND ? AND (? IS NULL OR d.owner_id = ?)
         ORDER BY d.entry_date DESC, d.id DESC LIMIT 10000`
      )
      .all(from, to, ownerId, ownerId)
      .map((r) => ({ ...r, locked: locked(r) }));
    const sum = (kind) => v.round2(rows.filter((r) => r.kind === kind).reduce((a, r) => a + r.amount, 0));
    return {
      from, to, owner_id: ownerId, owners, rows,
      summary: {
        withdrawn: sum('withdrawal'), repaid: sum('repayment'),
        balance: v.round2(owners.reduce((a, o) => a + o.balance, 0)),
      },
      shift_open: !!cash.currentShift(db),
    };
  });

  /** Where the money moved: the drawer of the open shift (today), or a Bankak transfer (any past date). */
  function placeOf(body, method, current = null) {
    if (method === 'drawer') {
      // Kept in its own shift when it already was a drawer entry of the still-open shift.
      if (current?.method === 'drawer' && current.shift_id && !current.shift_closed_at) {
        return { shift_id: current.shift_id, entry_date: current.entry_date };
      }
      return { shift_id: cash.requireShift(db).id, entry_date: v.today() };
    }
    const entry_date = v.date(body.entry_date, 'التاريخ') || current?.entry_date || v.today();
    if (entry_date > v.today()) throw bad('التاريخ في المستقبل');
    return { shift_id: null, entry_date };
  }

  router.post('/api/owner-debts', 'admin', ({ body, user }) => {
    const kind = body.kind;
    if (!KINDS.includes(kind)) throw bad('اختر نوع القيد: سحب أو سداد');
    const method = body.method;
    if (!METHODS.includes(method)) throw bad('اختر المصدر: من درج الكاشير أو تحويل بنكك');
    const amount = v.money(body.amount, 'المبلغ', { required: true });
    if (!(amount > 0)) throw bad('أدخل مبلغاً أكبر من صفر');
    const bank_ref = method === 'bank' ? v.bankRef(body.bank_ref) : null;
    const note = v.text(body.note, 'ملاحظات', { max: 300 });
    return transaction(db, () => {
      const owner = ownerOf(db, body.owner_id);
      const { shift_id, entry_date } = placeOf(body, method);
      const id = db
        .prepare(
          `INSERT INTO owner_debts (owner_id, kind, amount, method, entry_date, shift_id, bank_ref, note, user_id)
           VALUES (?,?,?,?,?,?,?,?,?)`
        )
        .run(owner.id, kind, amount, method, entry_date, shift_id, bank_ref, note, user.id).lastInsertRowid;
      assertNotOverpaid(db, owner.id);
      return { ...load(Number(id)), balance: balanceOf(db, owner.id) };
    });
  });

  router.put('/api/owner-debts/:id', 'admin', ({ params, body, user }) => {
    return transaction(db, () => {
      const row = load(Number(params.id));
      const owner = ownerOf(db, body.owner_id ?? row.owner_id, row.owner_id);
      const note = body.note === undefined ? row.note : v.text(body.note, 'ملاحظات', { max: 300 });
      let { amount, method, entry_date, shift_id, bank_ref } = row;
      if (locked(row)) {
        // Only who it was and the note can change: the drawer count of that shift is final.
        const triesAmount = body.amount !== undefined && v.money(body.amount, 'المبلغ') !== row.amount;
        const triesMethod = body.method !== undefined && body.method !== row.method;
        if (triesAmount || triesMethod) {
          throw bad('لا يمكن تغيير المبلغ أو المصدر: المبلغ محسوب ضمن وردية مغلقة. يمكن تغيير الشخص والملاحظات فقط');
        }
      } else {
        if (body.method !== undefined) {
          if (!METHODS.includes(body.method)) throw bad('اختر المصدر: من درج الكاشير أو تحويل بنكك');
          method = body.method;
        }
        if (body.amount !== undefined) {
          amount = v.money(body.amount, 'المبلغ', { required: true });
          if (!(amount > 0)) throw bad('أدخل مبلغاً أكبر من صفر');
        }
        ({ shift_id, entry_date } = placeOf(body, method, row));
        bank_ref = method === 'bank' ? (body.bank_ref === undefined ? row.bank_ref : v.bankRef(body.bank_ref)) : null;
      }
      db.prepare(
        `UPDATE owner_debts SET owner_id = ?, amount = ?, method = ?, entry_date = ?, shift_id = ?, bank_ref = ?, note = ?,
           at_close = ?, updated_at = datetime('now','localtime'), updated_by = ? WHERE id = ?`
      ).run(owner.id, amount, method, entry_date, shift_id, bank_ref, note, shift_id === row.shift_id ? row.at_close : 0, user.id, row.id);
      assertNotOverpaid(db, owner.id);
      if (owner.id !== row.owner_id) assertNotOverpaid(db, row.owner_id);
      return { ...load(row.id), balance: balanceOf(db, owner.id) };
    });
  });

  router.del('/api/owner-debts/:id', 'admin', ({ params }) => {
    return transaction(db, () => {
      const row = load(Number(params.id));
      // Cash taken at closing stays recorded on the shift (taken out of the drawer); only the debt goes.
      if (locked(row) && !row.at_close) {
        throw bad('لا يمكن الحذف: المبلغ محسوب ضمن وردية مغلقة. يمكن تغيير الشخص أو الملاحظات فقط');
      }
      db.prepare('DELETE FROM owner_debts WHERE id = ?').run(row.id);
      assertNotOverpaid(db, row.owner_id);
      return { ok: true, balance: balanceOf(db, row.owner_id) };
    });
  });
}

module.exports = { register, recordAtClose, activeOwners, ownerOf, balanceOf };
