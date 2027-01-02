'use strict';
// Customers, prescriptions, suppliers and purchase orders.
const { bad, notFound, HttpError } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const { isAdmin, hideCosts } = require('../security');
const { packSize } = require('./inventory');
const customerDebts = require('./customer-debts');

function register(router, { db, inventory }) {
  // ---------------- Customers ----------------
  const readCustomer = (b) => ({
    name: v.text(b.name, 'اسم العميل', { required: true, max: 150 }),
    phone: v.text(b.phone, 'الهاتف', { max: 30 }),
    address: v.text(b.address, 'العنوان', { max: 300 }),
    notes: v.text(b.notes, 'ملاحظات', { max: 1000 }),
  });

  router.get('/api/customers', 'user', ({ query }) => {
    const p = {};
    let where = '1=1';
    if (query.q) {
      where = '(c.name LIKE :q OR c.phone LIKE :q)';
      p.q = `%${query.q}%`;
    }
    return db
      .prepare(
        `SELECT c.*,
           (SELECT COUNT(*) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed') AS sales_count,
           (SELECT COALESCE(SUM(s.total),0) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed') AS sales_total,
           ROUND((SELECT COALESCE(SUM(s.total - s.paid),0) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed')
             + (SELECT COALESCE(SUM(CASE WHEN d.kind = 'debt' THEN d.amount ELSE -d.amount END),0) FROM customer_debts d WHERE d.customer_id = c.id), 2) AS balance
         FROM customers c WHERE ${where} ORDER BY c.name LIMIT 1000`
      )
      .all(p);
  });

  router.get('/api/customers/:id', 'user', ({ params }) => {
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(params.id));
    if (!c) throw notFound('العميل غير موجود');
    c.sales = db
      .prepare(
        `SELECT s.id, s.invoice_no, s.total, s.paid, s.status, s.payment_method, s.created_at
         FROM sales s WHERE s.customer_id = ? ORDER BY s.id DESC LIMIT 200`
      )
      .all(c.id);
    c.prescriptions = db
      .prepare('SELECT * FROM prescriptions WHERE customer_id = ? ORDER BY id DESC LIMIT 200')
      .all(c.id);
    c.debts = customerDebts.entriesOf(db, c.id);
    c.manual_balance = customerDebts.manualBalance(db, c.id);
    // Every unpaid invoice counts, not only the ones listed above.
    c.balance = v.round2(
      c.manual_balance +
        db.prepare("SELECT COALESCE(SUM(total - paid), 0) AS v FROM sales WHERE customer_id = ? AND status = 'completed'").get(c.id).v
    );
    return c;
  });

  router.post('/api/customers', 'user', ({ body }) => {
    const c = readCustomer(body);
    const r = db.prepare('INSERT INTO customers (name, phone, address, notes) VALUES (:name,:phone,:address,:notes)').run(c);
    return db.prepare('SELECT * FROM customers WHERE id = ?').get(r.lastInsertRowid);
  });

  router.put('/api/customers/:id', 'user', ({ params, body }) => {
    const c = readCustomer(body);
    c.id = Number(params.id);
    const r = db.prepare('UPDATE customers SET name=:name, phone=:phone, address=:address, notes=:notes WHERE id=:id').run(c);
    if (!r.changes) throw notFound('العميل غير موجود');
    return db.prepare('SELECT * FROM customers WHERE id = ?').get(c.id);
  });

  router.del('/api/customers/:id', 'admin', ({ params }) => {
    const id = Number(params.id);
    if (db.prepare('SELECT 1 FROM sales WHERE customer_id = ? LIMIT 1').get(id) ||
        db.prepare('SELECT 1 FROM prescriptions WHERE customer_id = ? LIMIT 1').get(id)) {
      throw bad('لا يمكن حذف عميل لديه فواتير أو وصفات');
    }
    if (db.prepare('SELECT 1 FROM customer_debts WHERE customer_id = ? LIMIT 1').get(id)) throw bad('لا يمكن حذف عميل لديه ديون مسجلة');
    db.prepare('DELETE FROM customers WHERE id = ?').run(id);
    return { ok: true };
  });

  // ---------------- Prescriptions ----------------
  function loadPrescription(id) {
    const rx = db
      .prepare(
        `SELECT p.*, c.name AS customer_name, c.phone AS customer_phone, u.full_name AS created_by_name,
           s.invoice_no
         FROM prescriptions p LEFT JOIN customers c ON c.id = p.customer_id
         LEFT JOIN users u ON u.id = p.created_by LEFT JOIN sales s ON s.id = p.sale_id
         WHERE p.id = ?`
      )
      .get(id);
    if (!rx) return null;
    rx.items = db
      .prepare(
        `SELECT pi.*, m.name, m.sell_price, m.barcode, m.unit, m.pack_size, m.pack_price,
           COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.expiry_date >= ?), 0) AS stock
         FROM prescription_items pi JOIN medicines m ON m.id = pi.medicine_id WHERE pi.prescription_id = ? ORDER BY pi.id`
      )
      .all(v.today(), id);
    return rx;
  }

  function readPrescription(b) {
    const items = (Array.isArray(b.items) ? b.items : []).map((it) => ({
      medicine_id: v.id(it.medicine_id, 'الدواء'),
      quantity: v.int(it.quantity, 'الكمية', { required: true, min: 1 }),
      dosage: v.text(it.dosage, 'الجرعة', { max: 200 }),
    }));
    if (!items.length || items.some((i) => !i.medicine_id)) throw bad('أضف دواءً واحداً على الأقل للوصفة');
    const customer_id = v.id(b.customer_id, 'العميل');
    const patient_name = v.text(b.patient_name, 'اسم المريض', { max: 150 });
    if (!customer_id && !patient_name) throw bad('اختر عميلاً أو اكتب اسم المريض');
    return {
      rx: {
        customer_id,
        patient_name,
        doctor_name: v.text(b.doctor_name, 'اسم الطبيب', { max: 150 }),
        clinic: v.text(b.clinic, 'المستشفى/العيادة', { max: 150 }),
        rx_date: v.date(b.rx_date, 'تاريخ الوصفة') || v.today(),
        notes: v.text(b.notes, 'ملاحظات', { max: 1000 }),
      },
      items,
    };
  }

  router.get('/api/prescriptions', 'user', ({ query }) => {
    const where = ['1=1'];
    const p = {};
    if (query.status) {
      where.push('p.status = :status');
      p.status = query.status;
    }
    if (query.q) {
      where.push('(c.name LIKE :q OR p.patient_name LIKE :q OR p.doctor_name LIKE :q OR c.phone LIKE :q)');
      p.q = `%${query.q}%`;
    }
    return db
      .prepare(
        `SELECT p.*, c.name AS customer_name, s.invoice_no,
           (SELECT COUNT(*) FROM prescription_items pi WHERE pi.prescription_id = p.id) AS item_count
         FROM prescriptions p LEFT JOIN customers c ON c.id = p.customer_id LEFT JOIN sales s ON s.id = p.sale_id
         WHERE ${where.join(' AND ')} ORDER BY p.id DESC LIMIT 1000`
      )
      .all(p);
  });

  router.get('/api/prescriptions/:id', 'user', ({ params }) => {
    const rx = loadPrescription(Number(params.id));
    if (!rx) throw notFound('الوصفة غير موجودة');
    return rx;
  });

  const insertRxItems = (id, items) => {
    const ins = db.prepare('INSERT INTO prescription_items (prescription_id, medicine_id, quantity, dosage) VALUES (?,?,?,?)');
    for (const it of items) ins.run(id, it.medicine_id, it.quantity, it.dosage);
  };

  router.post('/api/prescriptions', 'user', ({ body, user }) => {
    const { rx, items } = readPrescription(body);
    return transaction(db, () => {
      const r = db
        .prepare(
          `INSERT INTO prescriptions (customer_id, patient_name, doctor_name, clinic, rx_date, notes, created_by)
           VALUES (:customer_id,:patient_name,:doctor_name,:clinic,:rx_date,:notes,:created_by)`
        )
        .run({ ...rx, created_by: user.id });
      insertRxItems(r.lastInsertRowid, items);
      return loadPrescription(Number(r.lastInsertRowid));
    });
  });

  router.put('/api/prescriptions/:id', 'user', ({ params, body }) => {
    const existing = db.prepare('SELECT * FROM prescriptions WHERE id = ?').get(Number(params.id));
    if (!existing) throw notFound('الوصفة غير موجودة');
    if (existing.status !== 'pending') throw bad('لا يمكن تعديل وصفة تم صرفها أو إلغاؤها');
    const { rx, items } = readPrescription(body);
    return transaction(db, () => {
      db.prepare(
        `UPDATE prescriptions SET customer_id=:customer_id, patient_name=:patient_name, doctor_name=:doctor_name,
           clinic=:clinic, rx_date=:rx_date, notes=:notes WHERE id=:id`
      ).run({ ...rx, id: existing.id });
      db.prepare('DELETE FROM prescription_items WHERE prescription_id = ?').run(existing.id);
      insertRxItems(existing.id, items);
      return loadPrescription(existing.id);
    });
  });

  router.post('/api/prescriptions/:id/cancel', 'user', ({ params }) => {
    const r = db.prepare("UPDATE prescriptions SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(Number(params.id));
    if (!r.changes) throw bad('لا يمكن إلغاء هذه الوصفة');
    return loadPrescription(Number(params.id));
  });

  // ---------------- Suppliers ----------------
  const readSupplier = (b) => ({
    name: v.text(b.name, 'اسم المورد', { required: true, max: 150 }),
    contact_person: v.text(b.contact_person, 'الشخص المسؤول', { max: 150 }),
    phone: v.text(b.phone, 'الهاتف', { max: 30 }),
    email: v.text(b.email, 'البريد', { max: 150 }),
    address: v.text(b.address, 'العنوان', { max: 300 }),
    notes: v.text(b.notes, 'ملاحظات', { max: 1000 }),
    bank_account: v.bankAccount(b.bank_account),
    bank_account_name: v.text(b.bank_account_name, 'اسم صاحب حساب بنكك', { max: 150 }),
  });
  /** Only the admin sees when a supplier is paid next and the Bankak account to pay him on. */
  const hidePayInfo = (s) => (delete s.next_payment_date, delete s.bank_account, delete s.bank_account_name);

  router.get('/api/suppliers', 'user', ({ query, user }) => {
    const all = query.all === '1';
    const rows = db
      .prepare(
        `SELECT s.*,
           (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id = s.id AND po.status != 'cancelled') AS orders_count,
           (SELECT COALESCE(SUM(po.total),0) FROM purchase_orders po WHERE po.supplier_id = s.id AND po.status = 'received') AS received_total,
           (SELECT COALESCE(ROUND(SUM(po.total - po.paid), 2),0) FROM purchase_orders po WHERE po.supplier_id = s.id AND po.status = 'received') AS balance
         FROM suppliers s ${all ? '' : 'WHERE s.active = 1'} ORDER BY s.name`
      )
      .all();
    if (!isAdmin(user)) rows.forEach((r) => (delete r.received_total, delete r.balance, hidePayInfo(r)));
    return rows;
  });

  router.get('/api/suppliers/:id', 'user', ({ params, user }) => {
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(params.id));
    if (!s) throw notFound('المورد غير موجود');
    s.orders = db.prepare('SELECT * FROM purchase_orders WHERE supplier_id = ? ORDER BY id DESC LIMIT 200').all(s.id);
    if (!isAdmin(user)) {
      s.orders.forEach((o) => (delete o.total, delete o.paid));
      hidePayInfo(s);
    }
    return s;
  });

  router.post('/api/suppliers', 'admin', ({ body }) => {
    const s = readSupplier(body);
    const r = db
      .prepare(`INSERT INTO suppliers (name, contact_person, phone, email, address, notes, bank_account, bank_account_name)
         VALUES (:name,:contact_person,:phone,:email,:address,:notes,:bank_account,:bank_account_name)`)
      .run(s);
    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(r.lastInsertRowid);
  });

  router.put('/api/suppliers/:id', 'admin', ({ params, body }) => {
    const old = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(params.id));
    if (!old) throw notFound('المورد غير موجود');
    // A page opened before the Bankak fields existed does not send them: keep what is saved.
    const { bank_account, bank_account_name } = old;
    const s = readSupplier({ bank_account, bank_account_name, ...body });
    s.id = old.id;
    s.active = body.active === undefined ? 1 : v.bool(body.active);
    db.prepare(
      `UPDATE suppliers SET name=:name, contact_person=:contact_person, phone=:phone, email=:email, address=:address, notes=:notes,
         bank_account=:bank_account, bank_account_name=:bank_account_name, active=:active WHERE id=:id`
    ).run(s);
    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(s.id);
  });

  // ---------------- Purchase orders ----------------
  function loadPO(id) {
    const po = db
      .prepare(
        `SELECT po.*, s.name AS supplier_name, s.phone AS supplier_phone, u.full_name AS created_by_name,
           r.full_name AS received_by_name
         FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
         LEFT JOIN users u ON u.id = po.created_by LEFT JOIN users r ON r.id = po.received_by
         WHERE po.id = ?`
      )
      .get(id);
    if (!po) return null;
    po.items = db
      .prepare(
        `SELECT i.*, m.name, m.barcode, m.unit, m.pack_size AS medicine_pack_size FROM purchase_order_items i JOIN medicines m ON m.id = i.medicine_id
         WHERE i.purchase_order_id = ? ORDER BY i.id`
      )
      .all(id);
    po.payments = db
      .prepare(
        `SELECT sp.*, u.full_name AS user_name, sh.closed_at AS shift_closed_at FROM supplier_payments sp
         JOIN users u ON u.id = sp.user_id LEFT JOIN shifts sh ON sh.id = sp.shift_id
         WHERE sp.purchase_order_id = ? ORDER BY sp.id`
      )
      .all(id);
    return po;
  }

  // Purchase prices and order totals are for admins only.
  function poFor(user, po) {
    if (po && !isAdmin(user)) {
      delete po.total;
      delete po.paid;
      delete po.payments;
      hideCosts(user, po.items);
    }
    return po;
  }

  function readPOItems(b) {
    const items = (Array.isArray(b.items) ? b.items : []).map((it) => ({
      medicine_id: v.id(it.medicine_id, 'الدواء'),
      quantity: v.int(it.quantity, 'الكمية', { required: true, min: 1 }),
      cost_price: v.money(it.cost_price, 'سعر الشراء'),
      batch_no: v.text(it.batch_no, 'رقم التشغيلة', { max: 64 }),
      expiry_date: v.date(it.expiry_date, 'تاريخ الانتهاء'),
    }));
    if (!items.length || items.some((i) => !i.medicine_id)) throw bad('أضف صنفاً واحداً على الأقل');
    return items;
  }

  // Order lines are in boxes for medicines that have them: quantity = boxes, cost_price = per box, and
  // pack_size = the strips in a box at the time the line was saved (sets it.pack_size for receiving).
  function savePOItems(poId, items) {
    db.prepare('DELETE FROM purchase_order_items WHERE purchase_order_id = ?').run(poId);
    const ins = db.prepare(
      `INSERT INTO purchase_order_items (purchase_order_id, medicine_id, quantity, cost_price, batch_no, expiry_date, pack_size)
       VALUES (?,?,?,?,?,?,?)`
    );
    const getMed = db.prepare('SELECT id, pack_size FROM medicines WHERE id = ?');
    let total = 0;
    for (const it of items) {
      const med = getMed.get(it.medicine_id);
      if (!med) throw bad('أحد الأصناف غير موجود');
      it.pack_size = packSize(med);
      ins.run(poId, it.medicine_id, it.quantity, it.cost_price, it.batch_no, it.expiry_date, it.pack_size);
      total += it.quantity * it.cost_price;
    }
    db.prepare('UPDATE purchase_orders SET total = ? WHERE id = ?').run(v.round2(total), poId);
  }

  router.get('/api/purchase-orders', 'user', ({ query, user }) => {
    const where = ['1=1'];
    const p = {};
    if (query.status) {
      where.push('po.status = :status');
      p.status = query.status;
    }
    if (query.supplier_id) {
      where.push('po.supplier_id = :sid');
      p.sid = Number(query.supplier_id);
    }
    const rows = db
      .prepare(
        `SELECT po.*, s.name AS supplier_name,
           (SELECT COUNT(*) FROM purchase_order_items i WHERE i.purchase_order_id = po.id) AS item_count
         FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
         WHERE ${where.join(' AND ')} ORDER BY po.id DESC LIMIT 1000`
      )
      .all(p);
    if (!isAdmin(user)) rows.forEach((r) => (delete r.total, delete r.paid));
    return rows;
  });

  router.get('/api/purchase-orders/:id', 'user', ({ params, user }) => {
    const po = loadPO(Number(params.id));
    if (!po) throw notFound('أمر الشراء غير موجود');
    return poFor(user, po);
  });

  router.post('/api/purchase-orders', 'admin', ({ body, user }) => {
    const supplier_id = v.id(body.supplier_id, 'المورد');
    if (!supplier_id || !db.prepare('SELECT 1 FROM suppliers WHERE id = ?').get(supplier_id)) throw bad('اختر المورد');
    const items = readPOItems(body);
    const status = body.status === 'ordered' ? 'ordered' : 'draft';
    return transaction(db, () => {
      const r = db
        .prepare('INSERT INTO purchase_orders (supplier_id, status, order_date, notes, created_by) VALUES (?,?,?,?,?)')
        .run(supplier_id, status, v.date(body.order_date, 'تاريخ الطلب') || v.today(),
          v.text(body.notes, 'ملاحظات', { max: 1000 }), user.id);
      savePOItems(Number(r.lastInsertRowid), items);
      return loadPO(Number(r.lastInsertRowid));
    });
  });

  router.put('/api/purchase-orders/:id', 'admin', ({ params, body }) => {
    const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(Number(params.id));
    if (!po) throw notFound('أمر الشراء غير موجود');
    if (!['draft', 'ordered'].includes(po.status)) throw bad('لا يمكن تعديل أمر مستلم أو ملغي');
    const supplier_id = v.id(body.supplier_id, 'المورد') || po.supplier_id;
    const items = readPOItems(body);
    const status = body.status === 'ordered' ? 'ordered' : body.status === 'draft' ? 'draft' : po.status;
    return transaction(db, () => {
      db.prepare('UPDATE purchase_orders SET supplier_id = ?, status = ?, order_date = ?, notes = ? WHERE id = ?').run(
        supplier_id, status, v.date(body.order_date, 'تاريخ الطلب') || po.order_date,
        v.text(body.notes, 'ملاحظات', { max: 1000 }), po.id);
      savePOItems(po.id, items);
      return loadPO(po.id);
    });
  });

  router.post('/api/purchase-orders/:id/cancel', 'admin', ({ params }) => {
    const r = db
      .prepare("UPDATE purchase_orders SET status = 'cancelled' WHERE id = ? AND status IN ('draft','ordered')")
      .run(Number(params.id));
    if (!r.changes) throw bad('لا يمكن إلغاء هذا الأمر');
    return loadPO(Number(params.id));
  });

  // Receive goods: final quantities, prices, batch numbers and expiry dates become stock batches.
  // Any user may receive, but only an admin may change what was ordered: for other users the purchase
  // prices come from the order, and they cannot add medicines or receive more than the ordered quantity.
  router.post('/api/purchase-orders/:id/receive', 'user', ({ params, body, user }) => {
    const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(Number(params.id));
    if (!po) throw notFound('أمر الشراء غير موجود');
    if (!['draft', 'ordered'].includes(po.status)) throw bad('هذا الأمر مستلم أو ملغي مسبقاً');
    const items = readPOItems(body);
    items.forEach((it, i) => {
      if (!it.expiry_date) throw bad(`أدخل تاريخ الانتهاء للصنف رقم ${i + 1}`);
    });
    if (!isAdmin(user)) {
      const ordered = new Map();
      for (const o of db.prepare('SELECT * FROM purchase_order_items WHERE purchase_order_id = ?').all(po.id)) {
        const prev = ordered.get(o.medicine_id);
        ordered.set(o.medicine_id, { quantity: (prev?.quantity || 0) + o.quantity, cost_price: o.cost_price });
      }
      const received = new Map();
      for (const it of items) {
        const o = ordered.get(it.medicine_id);
        if (!o) throw new HttpError(403, 'لا يمكن استلام صنف غير موجود في أمر الشراء — راجع المدير');
        it.cost_price = o.cost_price;
        received.set(it.medicine_id, (received.get(it.medicine_id) || 0) + it.quantity);
        if (received.get(it.medicine_id) > o.quantity) {
          throw new HttpError(403, `الكمية المستلمة أكبر من المطلوبة (${o.quantity}) — راجع المدير`);
        }
      }
    }
    const updateSellPrice = body.update_cost_price !== false;
    return transaction(db, () => {
      savePOItems(po.id, items);
      for (const it of items) {
        // Boxes become strips in stock, and the box price becomes a price per strip.
        const per = it.pack_size;
        inventory.addBatch({
          medicine_id: it.medicine_id,
          batch_no: it.batch_no,
          expiry_date: it.expiry_date,
          quantity: it.quantity * per,
          cost_price: it.cost_price / per,
          purchase_order_id: po.id,
          user_id: user.id,
          reason: `استلام أمر شراء رقم ${po.id}${per > 1 ? ` (${it.quantity} علبة × ${per})` : ''}`,
        });
        if (updateSellPrice && it.cost_price > 0) {
          db.prepare('UPDATE medicines SET cost_price = ? WHERE id = ?').run(it.cost_price / per, it.medicine_id);
          inventory.reprice(it.medicine_id, user.id); // sale price = new purchase price + profit percentage
        }
      }
      db.prepare(
        `UPDATE purchase_orders SET status = 'received', received_date = ?, received_by = ?, supplier_invoice_no = ?
         WHERE id = ?`
      ).run(v.today(), user.id, v.text(body.supplier_invoice_no, 'رقم فاتورة المورد', { max: 64 }), po.id);
      return poFor(user, loadPO(po.id));
    });
  });
}

module.exports = { register };
