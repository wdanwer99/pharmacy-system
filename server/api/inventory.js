'use strict';
const { bad, notFound } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const { hideCosts } = require('../security');

// Stock columns: sellable stock excludes expired batches.
const STOCK_SELECT = `
  m.*,
  COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.expiry_date >= :today), 0) AS stock,
  COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.expiry_date < :today), 0) AS expired_stock,
  (SELECT MIN(b.expiry_date) FROM batches b WHERE b.medicine_id = m.id AND b.quantity > 0 AND b.expiry_date >= :today) AS nearest_expiry
`;

function readMedicine(body, existing = {}, { priceRequired = true } = {}) {
  return {
    name: v.text(body.name, 'اسم الدواء', { required: true, max: 200 }),
    generic_name: v.text(body.generic_name, 'الاسم العلمي', { max: 200 }),
    barcode: v.text(body.barcode, 'الباركود', { max: 64 }),
    category: v.text(body.category, 'التصنيف', { max: 100 }),
    form: v.text(body.form, 'الشكل الدوائي', { max: 100 }),
    unit: v.text(body.unit, 'الوحدة', { max: 50 }),
    manufacturer: v.text(body.manufacturer, 'الشركة المصنعة', { max: 200 }),
    sell_price: v.money(body.sell_price, 'سعر البيع', { required: priceRequired }),
    cost_price: v.money(body.cost_price ?? existing.cost_price, 'سعر الشراء'),
    min_stock: v.int(body.min_stock, 'الحد الأدنى للمخزون'),
    requires_prescription: v.bool(body.requires_prescription),
    shelf: v.text(body.shelf, 'موقع الرف', { max: 50 }),
  };
}

function register(router, { db }) {
  const getMedicine = (id) =>
    db.prepare(`SELECT ${STOCK_SELECT} FROM medicines m WHERE m.id = :id`).get({ id, today: v.today() });

  function checkBarcode(barcode, exceptId = 0) {
    if (!barcode) return;
    const dup = db.prepare('SELECT id, name FROM medicines WHERE barcode = ? AND id != ?').get(barcode, exceptId);
    if (dup) throw bad(`الباركود مستخدم مسبقاً للدواء: ${dup.name}`);
  }

  function addBatch({ medicine_id, batch_no, expiry_date, quantity, cost_price, purchase_order_id = null, user_id, reason }) {
    const r = db
      .prepare(
        `INSERT INTO batches (medicine_id, batch_no, expiry_date, quantity, initial_quantity, cost_price, purchase_order_id)
         VALUES (?,?,?,?,?,?,?)`
      )
      .run(medicine_id, batch_no, expiry_date, quantity, quantity, cost_price, purchase_order_id);
    db.prepare(
      'INSERT INTO stock_adjustments (batch_id, medicine_id, quantity_change, reason, user_id) VALUES (?,?,?,?,?)'
    ).run(r.lastInsertRowid, medicine_id, quantity, reason, user_id);
    return r.lastInsertRowid;
  }

  router.get('/api/medicines', 'user', ({ query, user }) => {
    const where = ['1=1'];
    const p = { today: v.today() };
    if (query.q) {
      where.push('(m.name LIKE :q OR m.generic_name LIKE :q OR m.barcode = :exact OR m.category LIKE :q)');
      p.q = `%${query.q}%`;
      p.exact = query.q;
    }
    if (query.category) {
      where.push('m.category = :category');
      p.category = query.category;
    }
    if (query.inactive !== '1') where.push('m.active = 1');
    let sql = `SELECT * FROM (SELECT ${STOCK_SELECT} FROM medicines m WHERE ${where.join(' AND ')})`;
    if (query.filter === 'low') sql += ' WHERE stock <= min_stock';
    if (query.filter === 'out') sql += ' WHERE stock <= 0';
    if (query.filter === 'no_price') sql += ' WHERE sell_price <= 0';
    sql += ' ORDER BY name COLLATE NOCASE';
    const limit = Math.min(Math.max(Math.floor(Number(query.limit)) || 1000, 1), 5000);
    sql += ` LIMIT ${limit}`;
    return hideCosts(user, db.prepare(sql).all(p));
  });

  router.get('/api/medicines/meta', 'user', () => ({
    categories: db.prepare("SELECT DISTINCT category AS v FROM medicines WHERE category IS NOT NULL ORDER BY 1").all().map((r) => r.v),
    forms: db.prepare("SELECT DISTINCT form AS v FROM medicines WHERE form IS NOT NULL ORDER BY 1").all().map((r) => r.v),
    units: db.prepare("SELECT DISTINCT unit AS v FROM medicines WHERE unit IS NOT NULL ORDER BY 1").all().map((r) => r.v),
    manufacturers: db.prepare("SELECT DISTINCT manufacturer AS v FROM medicines WHERE manufacturer IS NOT NULL ORDER BY 1").all().map((r) => r.v),
  }));

  router.get('/api/medicines/barcode/:code', 'user', ({ params, user }) => {
    const row = db
      .prepare(`SELECT ${STOCK_SELECT} FROM medicines m WHERE m.barcode = :code AND m.active = 1`)
      .get({ code: params.code, today: v.today() });
    if (!row) throw notFound('لا يوجد دواء بهذا الباركود');
    return hideCosts(user, row);
  });

  router.get('/api/medicines/:id', 'user', ({ params, user }) => {
    const med = getMedicine(Number(params.id));
    if (!med) throw notFound('الدواء غير موجود');
    med.batches = db
      .prepare('SELECT * FROM batches WHERE medicine_id = ? ORDER BY (quantity = 0), expiry_date')
      .all(med.id);
    med.movements = db
      .prepare(
        `SELECT a.*, u.full_name AS user_name, b.batch_no, b.expiry_date FROM stock_adjustments a
         LEFT JOIN users u ON u.id = a.user_id LEFT JOIN batches b ON b.id = a.batch_id
         WHERE a.medicine_id = ? ORDER BY a.id DESC LIMIT 100`
      )
      .all(med.id);
    med.sold_last_30_days =
      db
        .prepare(
          `SELECT COALESCE(SUM(si.quantity),0) AS n FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE si.medicine_id = ? AND s.status = 'completed' AND s.created_at >= ?`
        )
        .get(med.id, v.today(-30)).n;
    hideCosts(user, med.batches);
    return hideCosts(user, med);
  });

  router.post('/api/medicines', 'admin', ({ body, user }) => {
    const m = readMedicine(body);
    checkBarcode(m.barcode);
    return transaction(db, () => {
      const r = db
        .prepare(
          `INSERT INTO medicines (name, generic_name, barcode, category, form, unit, manufacturer, sell_price, cost_price,
            min_stock, requires_prescription, shelf)
           VALUES (:name,:generic_name,:barcode,:category,:form,:unit,:manufacturer,:sell_price,:cost_price,
            :min_stock,:requires_prescription,:shelf)`
        )
        .run(m);
      const id = Number(r.lastInsertRowid);
      const qty = v.int(body.initial_quantity, 'الكمية الافتتاحية');
      if (qty > 0) {
        addBatch({
          medicine_id: id,
          batch_no: v.text(body.batch_no, 'رقم التشغيلة', { max: 64 }),
          expiry_date: v.date(body.expiry_date, 'تاريخ الانتهاء', { required: true }),
          quantity: qty,
          cost_price: m.cost_price,
          user_id: user.id,
          reason: 'رصيد افتتاحي',
        });
      }
      return getMedicine(id);
    });
  });

  router.put('/api/medicines/:id', 'admin', ({ params, body }) => {
    const existing = db.prepare('SELECT * FROM medicines WHERE id = ?').get(Number(params.id));
    if (!existing) throw notFound('الدواء غير موجود');
    const m = readMedicine(body, existing);
    checkBarcode(m.barcode, existing.id);
    m.id = existing.id;
    m.active = body.active === undefined ? existing.active : v.bool(body.active);
    db.prepare(
      `UPDATE medicines SET name=:name, generic_name=:generic_name, barcode=:barcode, category=:category, form=:form,
        unit=:unit, manufacturer=:manufacturer, sell_price=:sell_price, cost_price=:cost_price, min_stock=:min_stock,
        requires_prescription=:requires_prescription, shelf=:shelf, active=:active WHERE id=:id`
    ).run(m);
    return getMedicine(existing.id);
  });

  router.del('/api/medicines/:id', 'admin', ({ params }) => {
    const id = Number(params.id);
    const used =
      db.prepare('SELECT 1 FROM sale_items WHERE medicine_id = ? LIMIT 1').get(id) ||
      db.prepare('SELECT 1 FROM batches WHERE medicine_id = ? LIMIT 1').get(id) ||
      db.prepare('SELECT 1 FROM purchase_order_items WHERE medicine_id = ? LIMIT 1').get(id) ||
      db.prepare('SELECT 1 FROM prescription_items WHERE medicine_id = ? LIMIT 1').get(id);
    if (used) {
      db.prepare('UPDATE medicines SET active = 0 WHERE id = ?').run(id);
      return { ok: true, deactivated: true };
    }
    db.prepare('DELETE FROM medicines WHERE id = ?').run(id);
    return { ok: true, deleted: true };
  });

  // Receive stock manually (outside a purchase order). Admin only: other users add stock by receiving a purchase order.
  router.post('/api/medicines/:id/batches', 'admin', ({ params, body, user }) => {
    const med = db.prepare('SELECT * FROM medicines WHERE id = ?').get(Number(params.id));
    if (!med) throw notFound('الدواء غير موجود');
    const quantity = v.int(body.quantity, 'الكمية', { required: true, min: 1 });
    const cost = body.cost_price === '' || body.cost_price == null ? med.cost_price : v.money(body.cost_price, 'سعر الشراء');
    return transaction(db, () => {
      addBatch({
        medicine_id: med.id,
        batch_no: v.text(body.batch_no, 'رقم التشغيلة', { max: 64 }),
        expiry_date: v.date(body.expiry_date, 'تاريخ الانتهاء', { required: true }),
        quantity,
        cost_price: cost,
        user_id: user.id,
        reason: v.text(body.reason, 'السبب', { max: 200 }) || 'إضافة مخزون',
      });
      if (cost > 0) db.prepare('UPDATE medicines SET cost_price = ? WHERE id = ?').run(cost, med.id);
      return getMedicine(med.id);
    });
  });

  // Adjust a batch: damage, expiry disposal, stock count corrections.
  router.post('/api/batches/:id/adjust', 'admin', ({ params, body, user }) => {
    const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(Number(params.id));
    if (!batch) throw notFound('التشغيلة غير موجودة');
    const change = Number(body.quantity_change);
    if (!Number.isInteger(change) || change === 0) throw bad('أدخل كمية التعديل (موجبة للإضافة، سالبة للخصم)');
    const reason = v.text(body.reason, 'السبب', { required: true, max: 200 });
    if (batch.quantity + change < 0) throw bad(`لا يمكن خصم أكثر من الكمية المتوفرة (${batch.quantity})`);
    transaction(db, () => {
      db.prepare('UPDATE batches SET quantity = quantity + ? WHERE id = ?').run(change, batch.id);
      db.prepare(
        'INSERT INTO stock_adjustments (batch_id, medicine_id, quantity_change, reason, user_id) VALUES (?,?,?,?,?)'
      ).run(batch.id, batch.medicine_id, change, reason, user.id);
    });
    return getMedicine(batch.medicine_id);
  });

  // Changing an expiry date decides whether stock can be sold, so it is admin-only and always logged.
  router.put('/api/batches/:id', 'admin', ({ params, body, user }) => {
    const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(Number(params.id));
    if (!batch) throw notFound('التشغيلة غير موجودة');
    const batch_no = v.text(body.batch_no, 'رقم التشغيلة', { max: 64 });
    const expiry_date = v.date(body.expiry_date, 'تاريخ الانتهاء', { required: true });
    transaction(db, () => {
      db.prepare('UPDATE batches SET batch_no = ?, expiry_date = ? WHERE id = ?').run(batch_no, expiry_date, batch.id);
      if (expiry_date !== batch.expiry_date) {
        db.prepare(
          'INSERT INTO stock_adjustments (batch_id, medicine_id, quantity_change, reason, user_id) VALUES (?,?,0,?,?)'
        ).run(batch.id, batch.medicine_id, `تعديل تاريخ الانتهاء من ${batch.expiry_date} إلى ${expiry_date}`, user.id);
      }
    });
    return getMedicine(batch.medicine_id);
  });

  // Bulk import from a spreadsheet (CSV/XLSX parsed in the browser). The file has no manufacturer, shelf or
  // batch-number columns: updates keep the existing manufacturer/shelf, and imported stock has no batch number.
  // Prices may be left empty: new medicines get price 0 (they can't be sold until the admin sets one) and
  // existing medicines keep their current prices. Stock without an expiry date gets a placeholder date.
  const PLACEHOLDER_EXPIRY_DAYS = 365;
  router.post('/api/medicines/import', 'admin', ({ body, user }) => {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) throw bad('لا توجد بيانات للاستيراد');
    if (rows.length > 10000) throw bad('الحد الأقصى 10000 صنف في المرة الواحدة');
    let created = 0, updated = 0, stocked = 0, placeholder_expiry = 0, no_price = 0;
    const errors = [];
    const blank = (x) => x == null || String(x).trim() === '';
    transaction(db, () => {
      rows.forEach((row, i) => {
        try {
          const m = readMedicine(row, {}, { priceRequired: false });
          let existing = m.barcode ? db.prepare('SELECT * FROM medicines WHERE barcode = ?').get(m.barcode) : null;
          if (!existing) existing = db.prepare('SELECT * FROM medicines WHERE name = ? AND barcode IS NULL').get(m.name);
          if (existing && blank(row.sell_price)) m.sell_price = existing.sell_price;
          if (existing && blank(row.cost_price)) m.cost_price = existing.cost_price;
          if (m.sell_price <= 0) no_price++;
          let id;
          if (existing) {
            id = existing.id;
            m.id = id;
            db.prepare(
              `UPDATE medicines SET name=:name, generic_name=:generic_name, barcode=:barcode, category=:category, form=:form,
                unit=:unit, sell_price=:sell_price, cost_price=:cost_price,
                min_stock=:min_stock, requires_prescription=:requires_prescription, active=1 WHERE id=:id`
            ).run((({ manufacturer, shelf, ...rest }) => rest)(m));
            updated++;
          } else {
            id = Number(
              db
                .prepare(
                  `INSERT INTO medicines (name, generic_name, barcode, category, form, unit, manufacturer, sell_price,
                    cost_price, min_stock, requires_prescription, shelf)
                   VALUES (:name,:generic_name,:barcode,:category,:form,:unit,:manufacturer,:sell_price,:cost_price,
                    :min_stock,:requires_prescription,:shelf)`
                )
                .run(m).lastInsertRowid
            );
            created++;
          }
          const qty = v.int(row.quantity, 'الكمية');
          if (qty > 0) {
            const expiry = v.date(row.expiry_date, 'تاريخ الانتهاء');
            if (!expiry) placeholder_expiry++;
            addBatch({
              medicine_id: id,
              batch_no: null,
              expiry_date: expiry || v.today(PLACEHOLDER_EXPIRY_DAYS),
              quantity: qty,
              cost_price: m.cost_price,
              user_id: user.id,
              reason: expiry ? 'استيراد من ملف' : 'استيراد من ملف — تاريخ انتهاء مؤقت، يجب تصحيحه',
            });
            stocked++;
          }
        } catch (err) {
          errors.push({ row: i + 2, message: err.message });
        }
      });
      if (errors.length) {
        const e = bad('توجد أخطاء في الملف، لم يتم استيراد أي صنف');
        e.details = errors.slice(0, 50);
        throw e;
      }
    });
    return { created, updated, stocked, placeholder_expiry, no_price };
  });

  // Alerts used by the dashboard and the alerts page.
  router.get('/api/alerts', 'user', ({ user }) => {
    const days = Number(db.prepare("SELECT value FROM settings WHERE key = 'expiry_alert_days'").get()?.value) || 90;
    const today = v.today();
    const limit = v.today(days);
    const expired = db
      .prepare(
        `SELECT b.*, m.name, m.barcode, m.unit FROM batches b JOIN medicines m ON m.id = b.medicine_id
         WHERE b.quantity > 0 AND b.expiry_date < ? ORDER BY b.expiry_date`
      )
      .all(today);
    const expiring = db
      .prepare(
        `SELECT b.*, m.name, m.barcode, m.unit, CAST(julianday(b.expiry_date) - julianday(?) AS INTEGER) AS days_left
         FROM batches b JOIN medicines m ON m.id = b.medicine_id
         WHERE b.quantity > 0 AND b.expiry_date >= ? AND b.expiry_date <= ? ORDER BY b.expiry_date`
      )
      .all(today, today, limit);
    const low_stock = db
      .prepare(
        `SELECT * FROM (SELECT ${STOCK_SELECT} FROM medicines m WHERE m.active = 1)
         WHERE stock <= min_stock AND (min_stock > 0 OR stock <= 0) ORDER BY stock, name`
      )
      .all({ today });
    return { days, expired: hideCosts(user, expired), expiring: hideCosts(user, expiring), low_stock: hideCosts(user, low_stock) };
  });

  return { addBatch };
}

module.exports = { register, STOCK_SELECT };
