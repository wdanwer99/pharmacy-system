'use strict';
// Next order list: items to buy in the next supplier order. Anyone can add (e.g. a customer asked for
// something that is out of stock). The admin edits or deletes any item and marks items as ordered;
// a pharmacist edits or deletes only items they added that are still open.
const { HttpError, bad, notFound } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const { hideCosts } = require('../security');
const { STOCK_SELECT, packSize } = require('./inventory');

function register(router, { db }) {
  const LIST_SQL = `
    SELECT n.id, n.medicine_id, COALESCE(m.name, n.name) AS name, n.quantity, n.note, n.status, n.created_at, n.ordered_at, n.requested_by,
      m.unit, m.cost_price, m.pack_size, m.stock, m.min_stock,
      ru.full_name AS requested_by_name, ou.full_name AS ordered_by_name
    FROM order_needs n
    LEFT JOIN (SELECT ${STOCK_SELECT} FROM medicines m) m ON m.id = n.medicine_id
    LEFT JOIN users ru ON ru.id = n.requested_by
    LEFT JOIN users ou ON ou.id = n.ordered_by`;

  const getNeed = (id) => db.prepare('SELECT * FROM order_needs WHERE id = ?').get(id);

  /** The item, if this user may edit or delete it: the admin any item, others their own open items. */
  function changeableNeed(id, user) {
    const need = getNeed(Number(id));
    if (!need) throw notFound('الصنف غير موجود في القائمة');
    if (user.role === 'admin') return need;
    if (need.requested_by !== user.id) throw new HttpError(403, 'يمكنك تعديل أو حذف الأصناف التي أضفتها أنت فقط');
    if (need.status !== 'open') throw new HttpError(403, 'لا يمكن تعديل صنف تم طلبه — راجع المدير');
    return need;
  }

  /** Add an item, or add to the quantity of the same item already on the open list. */
  function addNeed({ medicine_id, name, quantity, note, user_id }) {
    const same = medicine_id
      ? db.prepare("SELECT * FROM order_needs WHERE status = 'open' AND medicine_id = ?").get(medicine_id)
      : db.prepare("SELECT * FROM order_needs WHERE status = 'open' AND medicine_id IS NULL AND lower(name) = lower(?)").get(name);
    if (same) {
      const notes = [same.note, note].filter(Boolean);
      db.prepare('UPDATE order_needs SET quantity = quantity + ?, note = ? WHERE id = ?').run(
        quantity, notes.length ? [...new Set(notes)].join(' — ').slice(0, 300) : null, same.id
      );
      return { id: same.id, merged: true };
    }
    const id = db
      .prepare('INSERT INTO order_needs (medicine_id, name, quantity, note, requested_by) VALUES (?,?,?,?,?)')
      .run(medicine_id || null, name, quantity, note || null, user_id).lastInsertRowid;
    return { id: Number(id), merged: false };
  }

  router.get('/api/needs', 'user', ({ query, user }) => {
    const status = query.status === 'ordered' ? 'ordered' : 'open';
    const rows = db
      .prepare(
        `${LIST_SQL} WHERE n.status = :status
         ORDER BY ${status === 'open' ? 'name COLLATE NOCASE' : 'n.ordered_at DESC, n.id DESC'} LIMIT 1000`
      )
      .all({ status, today: v.today() });
    return hideCosts(user, rows);
  });

  router.post('/api/needs', 'user', ({ body, user }) => {
    const medicine_id = v.id(body.medicine_id, 'الصنف');
    let name;
    if (medicine_id) {
      const med = db.prepare('SELECT id, name FROM medicines WHERE id = ?').get(medicine_id);
      if (!med) throw notFound('الدواء غير موجود');
      name = med.name;
    } else {
      name = v.text(body.name, 'اسم الصنف', { required: true, max: 200 });
    }
    const quantity = v.int(body.quantity, 'الكمية', { required: true, min: 1 });
    const note = v.text(body.note, 'ملاحظة', { max: 300 });
    return addNeed({ medicine_id, name, quantity, note, user_id: user.id });
  });

  // Add every medicine that is out of stock or at/below its minimum, unless it is already on the list.
  // Suggested quantity: up to twice the minimum, or the quantity last received when no minimum is set.
  // Stock is in strips; the list is in boxes for medicines that have them (like purchase orders).
  router.post('/api/needs/suggest', 'user', ({ user }) => {
    const low = db
      .prepare(
        `SELECT * FROM (SELECT ${STOCK_SELECT} FROM medicines m WHERE m.active = 1)
         WHERE stock <= min_stock AND (min_stock > 0 OR stock <= 0)
           AND id NOT IN (SELECT medicine_id FROM order_needs WHERE status = 'open' AND medicine_id IS NOT NULL)
         ORDER BY name COLLATE NOCASE`
      )
      .all({ today: v.today() });
    const lastReceived = db.prepare(
      'SELECT initial_quantity FROM batches WHERE medicine_id = ? AND initial_quantity > 0 ORDER BY id DESC LIMIT 1'
    );
    transaction(db, () => {
      for (const m of low) {
        const strips =
          m.min_stock > 0 ? Math.max(m.min_stock * 2 - Math.max(m.stock, 0), 1) : lastReceived.get(m.id)?.initial_quantity || 1;
        const quantity = Math.max(Math.ceil(strips / packSize(m)), 1);
        const note = m.stock <= 0 ? 'نفد من المخزون' : `مخزون منخفض (${m.stock} من ${m.min_stock})`;
        addNeed({ medicine_id: m.id, name: m.name, quantity, note, user_id: user.id });
      }
    });
    return { added: low.length };
  });

  router.put('/api/needs/:id', 'user', ({ params, body, user }) => {
    const need = changeableNeed(params.id, user);
    const quantity = v.int(body.quantity ?? need.quantity, 'الكمية', { required: true, min: 1 });
    const note = body.note === undefined ? need.note : v.text(body.note, 'ملاحظة', { max: 300 });
    const name = need.medicine_id || body.name === undefined ? need.name : v.text(body.name, 'اسم الصنف', { required: true, max: 200 });
    db.prepare('UPDATE order_needs SET quantity = ?, note = ?, name = ? WHERE id = ?').run(quantity, note, name, need.id);
    return getNeed(need.id);
  });

  router.post('/api/needs/ordered', 'admin', ({ body, user }) => {
    const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map((x) => v.id(x, 'الصنف')).filter(Boolean))];
    if (!ids.length) throw bad('اختر صنفاً واحداً على الأقل');
    let n = 0;
    transaction(db, () => {
      const upd = db.prepare(
        "UPDATE order_needs SET status = 'ordered', ordered_by = ?, ordered_at = datetime('now','localtime') WHERE id = ? AND status = 'open'"
      );
      for (const id of ids) n += Number(upd.run(user.id, id).changes);
    });
    return { ordered: n };
  });

  // Put an item ordered by mistake back on the list (merged into the open item of the same medicine, if any).
  router.post('/api/needs/:id/reopen', 'admin', ({ params, user }) => {
    const need = getNeed(Number(params.id));
    if (!need || need.status !== 'ordered') throw notFound('الصنف غير موجود في المطلوب سابقاً');
    return transaction(db, () => {
      db.prepare('DELETE FROM order_needs WHERE id = ?').run(need.id);
      return addNeed({ medicine_id: need.medicine_id, name: need.name, quantity: need.quantity, note: need.note, user_id: need.requested_by || user.id });
    });
  });

  router.del('/api/needs/:id', 'user', ({ params, user }) => {
    const need = changeableNeed(params.id, user);
    db.prepare('DELETE FROM order_needs WHERE id = ?').run(need.id);
    return { ok: true };
  });
}

module.exports = { register };
