'use strict';
// Next order list: items to buy in the next supplier order. Anyone can add (e.g. a customer asked for
// something that is out of stock). The admin edits or deletes any item and marks items as ordered;
// a pharmacist edits or deletes only items they added that are still open.
const { HttpError, bad, notFound } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const { hideCosts } = require('../security');
const { STOCK_SELECT, packSize, suggestedBoxes } = require('./inventory');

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

  /**
   * Add several chosen medicines at once, all or nothing. One already on the open list is skipped, not increased.
   * `items` in the result is what the open list now holds for each chosen medicine.
   */
  function addChosen(chosen, user, noteFor) {
    if (!Array.isArray(chosen) || !chosen.length) throw bad('اختر صنفاً واحداً على الأقل');
    const listed = db.prepare("SELECT quantity FROM order_needs WHERE status = 'open' AND medicine_id = ?");
    const items = new Map();
    let added = 0;
    let skipped = 0;
    transaction(db, () => {
      for (const it of chosen) {
        const id = v.id(it?.medicine_id, 'الصنف');
        const quantity = v.int(it?.quantity, 'الكمية', { required: true, min: 1 });
        const med = id && db.prepare('SELECT id, name FROM medicines WHERE id = ?').get(id);
        if (!med) throw notFound('الدواء غير موجود');
        const same = listed.get(id);
        if (same) skipped++;
        else {
          addNeed({ medicine_id: id, name: med.name, quantity, note: noteFor(id), user_id: user.id });
          added++;
        }
        items.set(id, same ? same.quantity : quantity);
      }
    });
    return { added, skipped, items: [...items].map(([medicine_id, quantity]) => ({ medicine_id, quantity })) };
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
    transaction(db, () => {
      for (const m of low) {
        const quantity = suggestedBoxes(db, m);
        const note = m.stock <= 0 ? 'نفد من المخزون' : `مخزون منخفض (${m.stock} من ${m.min_stock})`;
        addNeed({ medicine_id: m.id, name: m.name, quantity, note, user_id: user.id });
      }
    });
    return { added: low.length };
  });

  // Reorder suggestions from how fast each medicine sells: average daily sales over the last `days` days
  // (or since the medicine was added, if newer, at least 7 days) × `cover` days, minus the stock and what is
  // already on an open purchase order. Stock and sales are in strips; quantities are in boxes like the list.
  function reorderSuggestions({ days, cover }) {
    const today = v.today();
    const from = v.today(-(days - 1));
    const rows = db
      .prepare(
        `SELECT m.id, m.name, m.unit, m.pack_size, m.cost_price, m.min_stock, m.created_at,
           COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.expiry_date >= :today), 0) AS stock,
           s.sold,
           COALESCE((SELECT SUM(i.quantity) FROM purchase_order_items i JOIN purchase_orders o ON o.id = i.purchase_order_id
                     WHERE i.medicine_id = m.id AND o.status IN ('draft','ordered')), 0) AS on_order_boxes,
           (SELECT n.quantity FROM order_needs n WHERE n.status = 'open' AND n.medicine_id = m.id) AS on_list
         FROM medicines m
         JOIN (SELECT si.medicine_id, SUM(si.quantity - si.returned_quantity) AS sold FROM sale_items si JOIN sales s ON s.id = si.sale_id
               WHERE s.status = 'completed' AND date(s.created_at) >= :from GROUP BY si.medicine_id) s ON s.medicine_id = m.id
         WHERE m.active = 1`
      )
      .all({ today, from });
    const out = [];
    for (const m of rows) {
      const pack = packSize(m);
      const age = Math.floor((Date.parse(today) - Date.parse(String(m.created_at).slice(0, 10))) / 86400000) + 1;
      const window = Math.max(7, Math.min(days, Number.isFinite(age) ? age : days));
      const daily = m.sold / window;
      const on_order = m.on_order_boxes * pack;
      const want = Math.ceil(daily * cover) - Math.max(m.stock, 0) - on_order;
      if (want <= 0) continue;
      const quantity = Math.max(Math.ceil(want / pack), 1);
      out.push({
        medicine_id: m.id, name: m.name, unit: m.unit, pack_size: m.pack_size, cost_price: m.cost_price, min_stock: m.min_stock,
        stock: m.stock, sold: m.sold, window_days: window, daily: Math.round(daily * 100) / 100,
        days_left: daily > 0 ? Math.floor(Math.max(m.stock, 0) / daily) : null,
        on_order, on_list: m.on_list ?? null, quantity,
      });
    }
    out.sort((a, b) => a.days_left - b.days_left || b.daily - a.daily);
    return out;
  }
  const reorderParams = (q) => ({
    days: Math.min(v.int(q.days ?? 60, 'فترة المبيعات', { min: 7 }), 365),
    cover: Math.min(v.int(q.cover ?? 30, 'يكفي لمدة', { min: 1 }), 365),
  });

  router.get('/api/needs/reorder', 'user', ({ query, user }) => {
    const p = reorderParams(query);
    return { ...p, rows: hideCosts(user, reorderSuggestions(p)) };
  });

  // Add the chosen suggestions to the list (quantities as edited, in boxes). Items already on the list are skipped.
  router.post('/api/needs/reorder', 'user', ({ body, user }) => {
    const p = reorderParams(body);
    const byId = new Map(reorderSuggestions(p).map((s) => [s.medicine_id, s]));
    const { added, skipped } = addChosen(body.items, user, (id) => {
      const s = byId.get(id);
      return s
        ? `حسب المبيعات: ~${s.daily} يومياً${s.days_left !== null ? `، المخزون يكفي ${s.days_left} يوم` : ''}`
        : 'حسب المبيعات';
    });
    return { added, skipped };
  });

  // Add the items ticked on the alerts page (quantities as edited, in boxes). Items already on the list are skipped.
  router.post('/api/needs/bulk', 'user', ({ body, user }) => {
    const stockOf = db.prepare(`SELECT ${STOCK_SELECT} FROM medicines m WHERE m.id = :id`);
    return addChosen(body.items, user, (id) => {
      const m = stockOf.get({ id, today: v.today() });
      if (m.stock <= 0) return 'من التنبيهات: نفد من المخزون';
      return m.stock <= m.min_stock ? `من التنبيهات: مخزون منخفض (${m.stock} من ${m.min_stock})` : 'من التنبيهات';
    });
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
