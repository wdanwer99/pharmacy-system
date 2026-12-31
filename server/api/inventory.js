'use strict';
const { bad, notFound } = require('../http');
const { transaction } = require('../db');
const v = require('../validate');
const { hideCosts } = require('../security');
const { createBackup } = require('../backup');
const pricing = require('../pricing');
const { buildPriceCatalog } = require('../price-catalog');

// Stock columns: sellable stock excludes expired batches.
const STOCK_SELECT = `
  m.*,
  COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.expiry_date >= :today), 0) AS stock,
  COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.expiry_date < :today), 0) AS expired_stock,
  (SELECT MIN(b.expiry_date) FROM batches b WHERE b.medicine_id = m.id AND b.quantity > 0 AND b.expiry_date >= :today) AS nearest_expiry
`;

const MAX_PACK_SIZE = 1000;
const blank = (x) => x == null || String(x).trim() === '';

/** Strips in one box of a medicine (1 = the medicine has no boxes and is sold by single units only). */
const packSize = (m) => (m && m.pack_size > 1 ? m.pack_size : 1);

/**
 * Boxes to order for a medicine that is low or out (m has stock, min_stock, pack_size): up to twice the
 * minimum, or what was last received when no minimum is set. Used by the next order list and the alerts page.
 */
function suggestedBoxes(db, m) {
  const strips = m.min_stock > 0
    ? Math.max(m.min_stock * 2 - Math.max(m.stock, 0), 1)
    : db.prepare('SELECT initial_quantity FROM batches WHERE medicine_id = ? AND initial_quantity > 0 ORDER BY id DESC LIMIT 1')
      .get(m.id)?.initial_quantity || 1;
  return Math.max(Math.ceil(strips / packSize(m)), 1);
}

/**
 * Medicine fields from a request. Stock, sell_price, cost_price and min_stock are per strip (the smallest
 * unit sold). A medicine with boxes (pack_size > 1) also has pack_price, the price of a whole box; its strip
 * price defaults to box price ÷ strips. pack_cost_price, when given, is the purchase price of a whole box.
 */
function readMedicine(body, existing = {}, { priceRequired = true, step = pricing.ROUND_TO } = {}) {
  const pack_size = blank(body.pack_size)
    ? packSize(existing)
    : v.int(body.pack_size, 'عدد الشرائط في العلبة', { required: true, min: 1 });
  if (pack_size > MAX_PACK_SIZE) throw bad(`عدد الشرائط في العلبة يجب ألا يزيد عن ${MAX_PACK_SIZE}`);
  const isPack = pack_size > 1;
  // Sale prices, typed or calculated, are rounded up to the admin's step (pricing.roundPrice).
  const pack_price = isPack ? pricing.roundPrice(v.money(body.pack_price, 'سعر العلبة', { required: priceRequired }), step) : 0;
  const typed = isPack && blank(body.sell_price)
    ? pack_price / pack_size
    : v.money(body.sell_price, isPack ? 'سعر الشريط' : 'سعر البيع', { required: priceRequired });
  const sell_price = pricing.roundPrice(typed, step);
  let cost_price = v.money(body.cost_price ?? existing.cost_price, 'سعر الشراء');
  if (isPack && !blank(body.pack_cost_price)) cost_price = v.money(body.pack_cost_price, 'سعر شراء العلبة') / pack_size;
  return {
    name: v.text(body.name, 'اسم الدواء', { required: true, max: 200 }),
    generic_name: v.text(body.generic_name, 'الاسم العلمي', { max: 200 }),
    barcode: v.text(body.barcode, 'الباركود', { max: 64 }),
    category: v.text(body.category, 'التصنيف', { max: 100 }),
    form: v.text(body.form, 'الشكل الدوائي', { max: 100 }),
    unit: v.text(body.unit, 'الوحدة', { max: 50 }) || (isPack ? 'شريط' : null),
    manufacturer: v.text(body.manufacturer, 'الشركة المصنعة', { max: 200 }),
    sell_price,
    cost_price,
    pack_size,
    pack_price,
    min_stock: v.int(body.min_stock, 'الحد الأدنى للمخزون'),
    requires_prescription: v.bool(body.requires_prescription),
    shelf: v.text(body.shelf, 'موقع الرف', { max: 50 }),
  };
}

/** A profit percentage from a request: null when empty. */
function readPercent(value) {
  if (blank(value)) return null;
  const p = v.money(value, 'نسبة الربح');
  if (p > pricing.MAX_MARKUP) throw bad(`نسبة الربح يجب ألا تزيد عن ${pricing.MAX_MARKUP}%`);
  return p;
}

/** A difference from the default percentage (may be negative): null when empty. */
function readOffset(value) {
  if (blank(value)) return null;
  const n = Number(String(value).replace(/,/g, ''));
  if (!Number.isFinite(n) || Math.abs(n) > pricing.MAX_MARKUP) throw bad('قيمة الفرق عن النسبة العامة غير صحيحة');
  return Math.round(n * 100) / 100;
}

/**
 * A percentage worked out from a typed price is stored unrounded, and the form shows it rounded: sending back
 * the rounded value keeps the exact one, so the prices it gave do not move.
 */
const sameAsShown = (sent, stored) => (stored != null && Math.abs(sent - stored) < 0.0051 ? stored : sent);

/**
 * How a medicine is priced, from price_mode: 'default' (the default percentage), 'offset' (the default with a
 * difference, markup_offset), 'custom' (its own fixed markup_percent), 'manual' (prices typed by hand, never
 * recalculated) or 'price' (the prices typed set the difference, see readPricedMedicine).
 * No price_mode keeps what the medicine had.
 */
const FROM_PRICE = 'price';
function readPricing(body, existing = {}) {
  switch (body.price_mode ?? '') {
    case '':
      return {
        markup_percent: existing.markup_percent ?? null,
        markup_offset: existing.markup_offset ?? null,
        price_manual: existing.price_manual ? 1 : 0,
      };
    case 'default':
      return { markup_percent: null, markup_offset: null, price_manual: 0 };
    case 'manual':
      return { markup_percent: null, markup_offset: null, price_manual: 1 };
    case 'custom': {
      const markup_percent = readPercent(body.markup_percent);
      if (markup_percent == null) throw bad('أدخل نسبة الربح لهذا الصنف');
      return { markup_percent: sameAsShown(markup_percent, existing.markup_percent), markup_offset: null, price_manual: 0 };
    }
    case 'offset': {
      const markup_offset = readOffset(body.markup_offset);
      if (markup_offset == null) throw bad('أدخل الفرق عن النسبة العامة لهذا الصنف');
      return { markup_percent: null, markup_offset: sameAsShown(markup_offset, existing.markup_offset), price_manual: 0 };
    }
    case FROM_PRICE:
      return FROM_PRICE;
    default:
      throw bad('طريقة التسعير غير صحيحة');
  }
}

function register(router, { db, config = {} }) {
  // Sale prices are rounded up to the step set by the admin (setting price_round_to, see pricing.js).
  const step = () => pricing.priceStep(db);
  const roundPrice = (price) => pricing.roundPrice(price, step());
  const getMedicine = (id) =>
    db.prepare(`SELECT ${STOCK_SELECT} FROM medicines m WHERE m.id = :id`).get({ id, today: v.today() });

  /**
   * Medicine fields and pricing mode from the add/edit form. A medicine priced by a percentage that has a
   * purchase price gets its sale prices from it (the prices sent are ignored); otherwise they are required.
   * price_mode 'price': the prices typed are kept, and the percentage they give (from the box price for a
   * medicine with boxes) is remembered as a difference from the default one, to price it again later.
   */
  function readPricedMedicine(body, existing = {}) {
    let mode = readPricing(body, existing);
    if (mode === FROM_PRICE) {
      const m = readMedicine(body, existing, { step: step() });
      mode = pricing.pricingFromPrice(m, pricing.defaultMarkup(db)) || { markup_percent: null, markup_offset: null, price_manual: 0 };
      return { m, mode };
    }
    const m = readMedicine(body, existing, { priceRequired: false, step: step() });
    const auto = pricing.autoPrices(m, pricing.effectiveMarkup(mode, pricing.defaultMarkup(db)), step());
    if (auto) Object.assign(m, auto);
    else readMedicine(body, existing); // throws if a required price is missing
    return { m, mode };
  }

  /**
   * Recalculate a medicine's sale prices from its purchase price and percentage, logged in its price
   * history. Does nothing for a medicine priced by hand or without a purchase price. Returns true if changed.
   */
  function reprice(medicineId, userId, fallback = pricing.defaultMarkup(db), batchId = null) {
    const med = db.prepare('SELECT * FROM medicines WHERE id = ?').get(medicineId);
    const auto = med && pricing.autoPrices(med, pricing.effectiveMarkup(med, fallback), step());
    if (!auto) return false;
    if (auto.sell_price === med.sell_price && (packSize(med) === 1 || auto.pack_price === med.pack_price)) return false;
    db.prepare('UPDATE medicines SET sell_price = ?, pack_price = ? WHERE id = ?').run(auto.sell_price, auto.pack_price, med.id);
    logPriceChange(med.id, med, { ...auto, pack_size: med.pack_size }, userId, batchId);
    return true;
  }

  // How a medicine is priced (see readPricing): kept with a price change that also changed it, so undo puts it back.
  const pricingOf = (m) => ({
    markup_percent: m.markup_percent ?? null, markup_offset: m.markup_offset ?? null, price_manual: m.price_manual ? 1 : 0,
  });
  const samePricing = (a, b) => JSON.stringify(pricingOf(a)) === JSON.stringify(pricingOf(b));

  /**
   * Record a change of the strip price or box price in the medicine's price history (no-op when neither changed).
   * before/after: { sell_price, pack_price, pack_size }. newPricing: how the medicine is priced after the
   * change, when the change may set it (the medicine's pricing before it is then kept, for undo).
   */
  function logPriceChange(medicineId, before, after, userId, batchId = null, newPricing = null) {
    const oldPack = packSize(before) > 1 ? before.pack_price : null;
    const newPack = packSize(after) > 1 ? after.pack_price : null;
    if (Number(before.sell_price) === Number(after.sell_price) && oldPack === newPack) return;
    const oldPricing = newPricing && !samePricing(before, newPricing) ? JSON.stringify(pricingOf(before)) : null;
    db.prepare(
      `INSERT INTO price_changes (medicine_id, old_price, new_price, old_pack_price, new_pack_price, user_id, batch_id, old_pricing)
       VALUES (?,?,?,?,?,?,?,?)`
    ).run(medicineId, before.sell_price, after.sell_price, oldPack, newPack, userId, batchId, oldPricing);
  }

  /**
   * Put back the prices a price_changes row replaced, and how the medicine was priced if that change set it,
   * logged as a new change. Returns false (and changes nothing) when the medicine's prices are no longer the
   * ones that change set, or its boxes changed since.
   */
  function revertPriceChange(pc, userId) {
    const med = db.prepare('SELECT * FROM medicines WHERE id = ?').get(pc.medicine_id);
    if (!med || !(pc.old_price > 0)) return false;
    const hasBoxes = packSize(med) > 1;
    if (hasBoxes !== (pc.new_pack_price != null) || hasBoxes !== (pc.old_pack_price != null)) return false;
    if (med.sell_price !== pc.new_price || (hasBoxes && med.pack_price !== pc.new_pack_price)) return false;
    const after = { sell_price: pc.old_price, pack_price: hasBoxes ? pc.old_pack_price : med.pack_price, pack_size: med.pack_size };
    db.prepare('UPDATE medicines SET sell_price = ?, pack_price = ? WHERE id = ?').run(after.sell_price, after.pack_price, med.id);
    const pricingBack = pc.old_pricing ? pricingOf(JSON.parse(pc.old_pricing)) : null;
    if (pricingBack) {
      db.prepare('UPDATE medicines SET markup_percent = :markup_percent, markup_offset = :markup_offset, price_manual = :price_manual WHERE id = :id')
        .run({ ...pricingBack, id: med.id });
    }
    logPriceChange(med.id, med, after, userId, null, pricingBack);
    return true;
  }

  /**
   * A medicine whose stock was counted in boxes now has n strips per box: every stored quantity becomes strips.
   * Batch costs become per strip, old invoices read as boxes sold at the box price, received purchase lines
   * as boxes of n, and prescriptions ask for n times as many strips. The caller sets the medicine's own prices.
   */
  function countInStrips(medicineId, n) {
    const p = { id: medicineId, n };
    db.prepare(
      `UPDATE batches SET quantity = quantity * :n, initial_quantity = initial_quantity * :n, cost_price = cost_price / :n
       WHERE medicine_id = :id`
    ).run(p);
    db.prepare('UPDATE stock_adjustments SET quantity_change = quantity_change * :n WHERE medicine_id = :id').run(p);
    db.prepare(
      `UPDATE sale_item_batches SET quantity = quantity * :n, returned_quantity = returned_quantity * :n
       WHERE sale_item_id IN (SELECT id FROM sale_items WHERE medicine_id = :id AND pack_size = 1)`
    ).run(p);
    db.prepare(
      `UPDATE sale_return_items SET quantity = quantity * :n
       WHERE sale_item_id IN (SELECT id FROM sale_items WHERE medicine_id = :id AND pack_size = 1)`
    ).run(p);
    db.prepare(
      `UPDATE sale_items SET quantity = quantity * :n, returned_quantity = returned_quantity * :n, pack_size = :n
       WHERE medicine_id = :id AND pack_size = 1`
    ).run(p);
    db.prepare('UPDATE purchase_order_items SET pack_size = :n WHERE medicine_id = :id AND pack_size = 1').run(p);
    db.prepare('UPDATE prescription_items SET quantity = quantity * :n WHERE medicine_id = :id').run(p);
  }

  /** The prices of a medicine that was sold by the box only, as strip and box prices (for the price history). */
  const asBoxPrices = (existing, n) => ({ ...existing, sell_price: v.round2(existing.sell_price / n), pack_price: existing.sell_price, pack_size: n });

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
    if (query.filter === 'no_barcode') sql += " WHERE barcode IS NULL OR barcode = ''";
    // With ?page=N the result is one page plus the total count; without it, a plain array as before.
    if (query.page !== undefined) {
      const size = Math.min(Math.max(Math.floor(Number(query.page_size)) || 50, 1), 500);
      const total = db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).get(p).n;
      const pages = Math.max(1, Math.ceil(total / size));
      const page = Math.min(Math.max(Math.floor(Number(query.page)) || 1, 1), pages);
      const rows = db.prepare(`${sql} ORDER BY name COLLATE NOCASE, id LIMIT ${size} OFFSET ${(page - 1) * size}`).all(p);
      return { rows: hideCosts(user, rows), total, page, pages, page_size: size };
    }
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

  // Current price and stock of the medicines in a sales cart (?ids=1,2,3), so an open cart follows price changes.
  router.get('/api/medicines/prices', 'user', ({ query }) => {
    const ids = [...new Set(String(query.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
    if (!ids.length) return [];
    const p = { today: v.today() };
    ids.forEach((id, i) => (p['id' + i] = id));
    return db
      .prepare(
        `SELECT id, name, sell_price, pack_size, pack_price, active, stock FROM (SELECT ${STOCK_SELECT} FROM medicines m
         WHERE m.id IN (${ids.map((_, i) => ':id' + i).join(',')}))`
      )
      .all(p);
  });

  // Offline price list (one HTML file) for the pharmacist to search on a phone when the PC is unavailable.
  router.get('/api/medicines/price-catalog', 'admin', () => ({
    __attachment: buildPriceCatalog(db).html,
    name: `price-catalog-${v.today()}.html`,
    type: 'text/html; charset=utf-8',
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
          `SELECT COALESCE(SUM(si.quantity - si.returned_quantity),0) AS n FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE si.medicine_id = ? AND s.status = 'completed' AND s.created_at >= ?`
        )
        .get(med.id, v.today(-30)).n;
    med.price_history = db
      .prepare(
        `SELECT pc.id, pc.old_price, pc.new_price, pc.old_pack_price, pc.new_pack_price, pc.created_at, u.full_name AS user_name FROM price_changes pc
         LEFT JOIN users u ON u.id = pc.user_id WHERE pc.medicine_id = ? ORDER BY pc.id DESC LIMIT 50`
      )
      .all(med.id);
    hideCosts(user, med.batches);
    return hideCosts(user, med);
  });

  router.post('/api/medicines', 'admin', ({ body, user }) => {
    const { m, mode } = readPricedMedicine(body);
    checkBarcode(m.barcode);
    return transaction(db, () => {
      const r = db
        .prepare(
          `INSERT INTO medicines (name, generic_name, barcode, category, form, unit, manufacturer, sell_price, cost_price,
            pack_size, pack_price, min_stock, requires_prescription, shelf, markup_percent, markup_offset, price_manual)
           VALUES (:name,:generic_name,:barcode,:category,:form,:unit,:manufacturer,:sell_price,:cost_price,
            :pack_size,:pack_price,:min_stock,:requires_prescription,:shelf,:markup_percent,:markup_offset,:price_manual)`
        )
        .run({ ...m, ...mode });
      const id = Number(r.lastInsertRowid);
      // The opening quantity is in strips.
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

  router.put('/api/medicines/:id', 'admin', ({ params, body, user }) => {
    const existing = db.prepare('SELECT * FROM medicines WHERE id = ?').get(Number(params.id));
    if (!existing) throw notFound('الدواء غير موجود');
    const { m, mode } = readPricedMedicine(body, existing);
    checkBarcode(m.barcode, existing.id);
    m.id = existing.id;
    m.active = body.active === undefined ? existing.active : v.bool(body.active);
    // Giving boxes to a medicine sold by single units: convert_stock says its stock so far was counted in boxes
    // (it becomes strips); otherwise the stock was already strips and stays as it is.
    const convert = packSize(existing) === 1 && m.pack_size > 1 && v.bool(body.convert_stock) === 1;
    transaction(db, () => {
      if (convert) countInStrips(existing.id, m.pack_size);
      db.prepare(
        `UPDATE medicines SET name=:name, generic_name=:generic_name, barcode=:barcode, category=:category, form=:form,
          unit=:unit, manufacturer=:manufacturer, sell_price=:sell_price, cost_price=:cost_price, pack_size=:pack_size,
          pack_price=:pack_price, min_stock=:min_stock, requires_prescription=:requires_prescription, shelf=:shelf,
          active=:active, markup_percent=:markup_percent, markup_offset=:markup_offset, price_manual=:price_manual WHERE id=:id`
      ).run({ ...m, ...mode });
      logPriceChange(existing.id, convert ? asBoxPrices(existing, m.pack_size) : existing, m, user.id, null, mode);
    });
    return getMedicine(existing.id);
  });

  // Split many medicines counted in boxes (or cartons) into strips at once, so they can be sold by the box or
  // by one strip or more. items: [{ id, pack_size, unit?, sell_price? }]. Each medicine's stock and history so
  // far were counted in boxes and become strips; its old price becomes the box price, and the strip price is
  // box ÷ strips unless sell_price is given. All or nothing; a backup is taken first.
  router.post('/api/medicines/split', 'admin', ({ body, user }) => {
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw bad('أدخل عدد الشرائط في العلبة لصنف واحد على الأقل');
    if (items.length > 5000) throw bad('الحد الأقصى 5000 صنف في المرة الواحدة');
    const errors = [];
    const plan = [];
    const seen = new Set();
    for (const item of items) {
      const existing = db.prepare('SELECT * FROM medicines WHERE id = ?').get(Number(item?.id));
      const label = existing?.name || `#${item?.id}`;
      try {
        if (!existing) throw bad('الدواء غير موجود');
        if (seen.has(existing.id)) throw bad('مكرر في القائمة');
        seen.add(existing.id);
        if (packSize(existing) > 1) throw bad(`مقسم مسبقاً (${existing.pack_size} في العلبة)`);
        const n = v.int(item.pack_size, 'عدد الشرائط في العلبة', { required: true, min: 2 });
        if (n > MAX_PACK_SIZE) throw bad(`عدد الشرائط في العلبة يجب ألا يزيد عن ${MAX_PACK_SIZE}`);
        const unit = v.text(item.unit, 'اسم الوحدة الصغيرة', { max: 50 }) || 'شريط';
        let sell_price = roundPrice(existing.sell_price / n);
        if (!blank(item.sell_price)) {
          sell_price = roundPrice(v.money(item.sell_price, 'سعر الشريط'));
          if (!(sell_price > 0)) throw bad('سعر الشريط يجب أن يكون أكبر من صفر');
        }
        plan.push({ existing, n, after: {
          id: existing.id, unit, pack_size: n, pack_price: roundPrice(existing.sell_price), sell_price,
          cost_price: existing.cost_price / n, min_stock: existing.min_stock * n,
        } });
      } catch (err) {
        errors.push({ name: label, message: err.message });
      }
    }
    if (errors.length) {
      const e = bad('توجد أخطاء، لم يتم تقسيم أي صنف');
      e.details = errors.slice(0, 50);
      throw e;
    }
    const backup = config.backupDir ? createBackup(db, config.backupDir, 'split') : null;
    transaction(db, () => {
      for (const { existing, n, after } of plan) {
        countInStrips(existing.id, n);
        db.prepare(
          `UPDATE medicines SET unit=:unit, pack_size=:pack_size, pack_price=:pack_price, sell_price=:sell_price,
            cost_price=:cost_price, min_stock=:min_stock WHERE id=:id`
        ).run(after);
        logPriceChange(existing.id, asBoxPrices(existing, n), after, user.id);
      }
    });
    console.log(`[split] ${user.username}: ${plan.length} medicines split into strips${backup ? ` (backup ${backup})` : ''}`);
    return { split: plan.length, backup };
  });

  // ---- Default profit percentage ----
  // Medicines that follow it (no fixed percentage of their own, not priced by hand) and would get new prices
  // with it: those on the default percentage, and those on the default with a difference (offset: the
  // difference, percent: the percentage they get).
  function markupPlan(percent) {
    const rows = db.prepare('SELECT * FROM medicines WHERE markup_percent IS NULL AND price_manual = 0 ORDER BY name').all();
    const changes = [];
    let no_cost = 0;
    for (const med of rows) {
      const own = pricing.effectiveMarkup(med, percent);
      const auto = pricing.autoPrices(med, own, step());
      if (!auto) {
        no_cost++;
        continue;
      }
      if (auto.sell_price === med.sell_price && (packSize(med) === 1 || auto.pack_price === med.pack_price)) continue;
      changes.push({ id: med.id, name: med.name, pack_size: packSize(med), old_sell_price: med.sell_price,
        old_pack_price: med.pack_price, ...auto, offset: med.markup_offset, percent: own });
    }
    const own = db.prepare('SELECT COUNT(*) AS n FROM medicines WHERE markup_percent IS NOT NULL AND price_manual = 0').get().n;
    const manual = db.prepare('SELECT COUNT(*) AS n FROM medicines WHERE price_manual = 1').get().n;
    const with_offset = rows.filter((r) => r.markup_offset != null).length;
    return { changes, following: rows.length - with_offset, with_offset, no_cost, own_percent: own, manual };
  }

  // What setting the default percentage would change, before it is saved (?percent=25). The first 20 changes
  // of each kind: medicines on the default percentage (changes) and on it with a difference (offset_changes).
  router.get('/api/pricing/markup/preview', 'admin', ({ query }) => {
    const percent = readPercent(query.percent);
    if (percent == null) throw bad('أدخل نسبة الربح');
    const plan = markupPlan(percent);
    const plain = plan.changes.filter((c) => c.offset == null);
    const offset = plan.changes.filter((c) => c.offset != null);
    return {
      percent, ...plan, changed: plan.changes.length, changed_plain: plain.length, changed_offset: offset.length,
      changes: plain.slice(0, 20), offset_changes: offset.slice(0, 20),
    };
  });

  // Set the default percentage (empty = off, prices stay as they are) and reprice every medicine that
  // follows it. A backup is taken first when prices change.
  router.put('/api/pricing/markup', 'admin', ({ body, user }) => {
    const percent = readPercent(body.percent);
    const plan = percent == null ? { changes: [] } : markupPlan(percent);
    const backup = plan.changes.length && config.backupDir ? createBackup(db, config.backupDir, 'markup') : null;
    const old = pricing.defaultMarkup(db);
    let batch_id = null;
    transaction(db, () => {
      setDefaultPercent(percent);
      // Every percentage change is recorded, so it can be undone even if no price changed with it.
      if (old !== percent) {
        batch_id = Number(db.prepare('INSERT INTO price_batches (old_percent, new_percent, user_id) VALUES (?,?,?)')
          .run(old, percent, user.id).lastInsertRowid);
      }
      for (const c of plan.changes) reprice(c.id, user.id, percent, batch_id);
    });
    if (plan.changes.length) {
      console.log(`[markup] ${user.username}: ${percent}% — ${plan.changes.length} medicines repriced${backup ? ` (backup ${backup})` : ''}`);
    }
    return { percent, changed: plan.changes.length, backup, batch_id };
  });

  const setDefaultPercent = (percent) =>
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(pricing.SETTING, percent == null ? '' : String(percent));

  // Recent changes of the default percentage, newest first, with how many prices each changed.
  router.get('/api/pricing/batches', 'admin', () =>
    db.prepare(
      `SELECT b.*, u.full_name AS user_name, uu.full_name AS undone_by_name,
         (SELECT COUNT(*) FROM price_changes pc WHERE pc.batch_id = b.id) AS changed
       FROM price_batches b LEFT JOIN users u ON u.id = b.user_id LEFT JOIN users uu ON uu.id = b.undone_by
       ORDER BY b.id DESC LIMIT 20`
    ).all()
  );

  // Undo one change of the default percentage: every price it changed goes back to what it was, and the
  // default percentage goes back too unless it was changed again since. A price changed again since
  // (by hand, a purchase, ...) is left as it is and counted in skipped. A backup is taken first.
  router.post('/api/pricing/batches/:id/undo', 'admin', ({ params, user }) => {
    const batch = db.prepare('SELECT * FROM price_batches WHERE id = ?').get(Number(params.id));
    if (!batch) throw notFound('التغيير غير موجود');
    if (batch.undone_at) throw bad('تم التراجع عن هذا التغيير مسبقاً');
    const rows = db.prepare('SELECT * FROM price_changes WHERE batch_id = ? ORDER BY id').all(batch.id);
    const backup = rows.length && config.backupDir ? createBackup(db, config.backupDir, 'undo-markup') : null;
    let restored = 0;
    let percent_restored = false;
    transaction(db, () => {
      for (const pc of rows) if (revertPriceChange(pc, user.id)) restored++;
      if (pricing.defaultMarkup(db) === batch.new_percent) {
        setDefaultPercent(batch.old_percent);
        percent_restored = true;
      }
      db.prepare("UPDATE price_batches SET undone_at = datetime('now','localtime'), undone_by = ? WHERE id = ?").run(user.id, batch.id);
    });
    console.log(`[markup] ${user.username}: undid change #${batch.id} — ${restored}/${rows.length} prices restored`);
    return { restored, skipped: rows.length - restored, percent_restored, percent: pricing.defaultMarkup(db), backup };
  });

  // Undo the latest price change of one medicine: its previous prices come back (logged as a new change).
  router.post('/api/medicines/:id/price/undo', 'admin', ({ params, user }) => {
    const med = db.prepare('SELECT * FROM medicines WHERE id = ?').get(Number(params.id));
    if (!med) throw notFound('الدواء غير موجود');
    const last = db.prepare('SELECT * FROM price_changes WHERE medicine_id = ? ORDER BY id DESC LIMIT 1').get(med.id);
    if (!last) throw bad('لا يوجد تغيير سابق في السعر');
    if (!(last.old_price > 0)) throw bad('لا يوجد سعر سابق للرجوع إليه');
    if (!transaction(db, () => revertPriceChange(last, user.id))) {
      throw bad('لا يمكن التراجع: تغيرت أسعار الصنف أو تعبئته بعد آخر تغيير مسجل');
    }
    return getMedicine(med.id);
  });

  // Quick price change from the medicines list or the medicine page, takes effect on the next sale.
  // sell_price is the strip price (the only price of a medicine without boxes), pack_price the box price.
  // A medicine priced by a percentage (the default one, a difference from it, or its own) with a purchase
  // price keeps the price typed, and remembers the
  // percentage it gives (from the box price for a medicine with boxes) as a difference from the default
  // percentage, so the next purchase price or default percentage prices it the same way. A new box price
  // alone then moves the strip price with that percentage. Otherwise a new box price alone moves a strip
  // price that was box ÷ strips. A medicine priced by hand stays priced by hand.
  router.put('/api/medicines/:id/price', 'admin', ({ params, body, user }) => {
    const existing = db.prepare('SELECT * FROM medicines WHERE id = ?').get(Number(params.id));
    if (!existing) throw notFound('الدواء غير موجود');
    const n = packSize(existing);
    const newPack = n > 1 && !blank(body.pack_price);
    if (blank(body.sell_price) && !newPack) throw bad('أدخل سعر البيع الجديد');
    const pack_price = newPack ? roundPrice(v.money(body.pack_price, 'سعر العلبة')) : existing.pack_price;
    if (newPack && !(pack_price > 0)) throw bad('سعر العلبة يجب أن يكون أكبر من صفر');
    let sell_price = existing.sell_price;
    if (!blank(body.sell_price)) {
      sell_price = roundPrice(v.money(body.sell_price, n > 1 ? 'سعر الشريط' : 'سعر البيع'));
      if (!(sell_price > 0)) throw bad(`${n > 1 ? 'سعر الشريط' : 'سعر البيع'} يجب أن يكون أكبر من صفر`);
    }
    const general = pricing.defaultMarkup(db);
    // Only a medicine priced by a percentage now: without a default percentage, one with no percentage of its
    // own simply keeps the price typed, as before.
    const byPercent = !existing.price_manual && (general != null || existing.markup_percent != null);
    const mode = byPercent ? pricing.pricingFromPrice({ ...existing, sell_price, pack_price }, general) : null;
    if (blank(body.sell_price)) {
      if (mode) sell_price = pricing.markupPrice(existing.cost_price, pricing.percentFromPrice({ ...existing, pack_price }), step());
      else if (!(existing.sell_price > 0) || existing.sell_price === roundPrice(existing.pack_price / n)) sell_price = roundPrice(pack_price / n);
    }
    const after = { sell_price, pack_price, pack_size: n };
    transaction(db, () => {
      db.prepare('UPDATE medicines SET sell_price = ?, pack_price = ? WHERE id = ?').run(sell_price, pack_price, existing.id);
      if (mode) {
        db.prepare('UPDATE medicines SET markup_percent = :markup_percent, markup_offset = :markup_offset, price_manual = :price_manual WHERE id = :id')
          .run({ ...mode, id: existing.id });
      }
      logPriceChange(existing.id, existing, after, user.id, null, mode);
    });
    return getMedicine(existing.id);
  });

  // Set only the barcode (the "assign barcodes" screen: scan each box one after another).
  router.put('/api/medicines/:id/barcode', 'admin', ({ params, body }) => {
    const existing = db.prepare('SELECT * FROM medicines WHERE id = ?').get(Number(params.id));
    if (!existing) throw notFound('الدواء غير موجود');
    const barcode = v.text(body.barcode, 'الباركود', { required: true, max: 64 });
    checkBarcode(barcode, existing.id);
    db.prepare('UPDATE medicines SET barcode = ? WHERE id = ?').run(barcode, existing.id);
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
  // With in_packs, quantity is a number of boxes and cost_price the price of a box; otherwise both are per strip.
  router.post('/api/medicines/:id/batches', 'admin', ({ params, body, user }) => {
    const med = db.prepare('SELECT * FROM medicines WHERE id = ?').get(Number(params.id));
    if (!med) throw notFound('الدواء غير موجود');
    const per = v.bool(body.in_packs) ? packSize(med) : 1;
    const quantity = v.int(body.quantity, 'الكمية', { required: true, min: 1 }) * per;
    const cost = blank(body.cost_price) ? med.cost_price : v.money(body.cost_price, 'سعر الشراء') / per;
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
      if (cost > 0) {
        db.prepare('UPDATE medicines SET cost_price = ? WHERE id = ?').run(cost, med.id);
        reprice(med.id, user.id);
      }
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

  // Stock count: set a medicine's sellable (unexpired) stock to what is really on the shelf, in strips.
  // A shortfall comes off the batches expiring soonest (the order the till sells in); extra stock goes to the
  // unexpired batch that expires last, or to a new batch (expiry_date required) when there is none.
  // Expired stock is not part of the count: it is disposed of per batch on the medicine's page.
  router.post('/api/medicines/:id/stock', 'admin', ({ params, body, user }) => {
    const med = getMedicine(Number(params.id));
    if (!med) throw notFound('الدواء غير موجود');
    const target = v.int(body.quantity, 'الكمية الفعلية', { required: true, min: 0 });
    const reason = v.text(body.reason, 'السبب', { max: 200 }) || 'تعديل جرد';
    const today = v.today();
    let diff = target - med.stock;
    if (diff === 0) return getMedicine(med.id);
    const log = db.prepare(
      'INSERT INTO stock_adjustments (batch_id, medicine_id, quantity_change, reason, user_id) VALUES (?,?,?,?,?)'
    );
    return transaction(db, () => {
      if (diff < 0) {
        const batches = db
          .prepare('SELECT * FROM batches WHERE medicine_id = ? AND quantity > 0 AND expiry_date >= ? ORDER BY expiry_date, id')
          .all(med.id, today);
        for (const b of batches) {
          if (diff === 0) break;
          const take = Math.min(b.quantity, -diff);
          db.prepare('UPDATE batches SET quantity = quantity - ? WHERE id = ?').run(take, b.id);
          log.run(b.id, med.id, -take, reason, user.id);
          diff += take;
        }
      } else {
        const latest = db
          .prepare('SELECT * FROM batches WHERE medicine_id = ? AND expiry_date >= ? ORDER BY expiry_date DESC, id DESC LIMIT 1')
          .get(med.id, today);
        if (latest) {
          db.prepare('UPDATE batches SET quantity = quantity + ? WHERE id = ?').run(diff, latest.id);
          log.run(latest.id, med.id, diff, reason, user.id);
        } else {
          const expiry_date = v.date(body.expiry_date, 'تاريخ الانتهاء', { required: true });
          if (expiry_date < today) throw bad('تاريخ الانتهاء يجب ألا يكون في الماضي');
          addBatch({ medicine_id: med.id, batch_no: null, expiry_date, quantity: diff, cost_price: med.cost_price, user_id: user.id, reason });
        }
      }
      return getMedicine(med.id);
    });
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
  //
  // With dry_run the whole import runs inside the transaction and is then rolled back: nothing is saved, and
  // the answer has a review line per row (new or update, prices before and after, stock added, or the error)
  // so the admin can check every medicine before importing for real.
  const PLACEHOLDER_EXPIRY_DAYS = 365;
  const DRY_RUN = Symbol('dry run');
  router.post('/api/medicines/import', 'admin', ({ body, user }) => {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    const dryRun = body.dry_run === true;
    if (!rows.length) throw bad('لا توجد بيانات للاستيراد');
    if (rows.length > 10000) throw bad('الحد الأقصى 10000 صنف في المرة الواحدة');
    let created = 0, updated = 0, stocked = 0, placeholder_expiry = 0, no_price = 0, converted = 0;
    const defaultPercent = pricing.defaultMarkup(db);
    const errors = [];
    const review = [];
    const today = v.today();
    const stockOf = (id) =>
      db.prepare('SELECT COALESCE(SUM(quantity), 0) AS q FROM batches WHERE medicine_id = ? AND expiry_date >= ?').get(id, today).q;
    // Prices as the file gives them: per box for a medicine with boxes, else per unit.
    const shownPrices = (med) => {
      const k = packSize(med);
      return { price: k > 1 ? med.pack_price : med.sell_price, cost: v.round2(med.cost_price * k) };
    };
    // A medicine with boxes (pack_size > 1) is described per box in the file: sell_price is the box price,
    // cost_price the box purchase price, quantity and min_stock are boxes; unit_price is the strip price
    // (empty = box ÷ strips). An empty pack_size keeps the medicine's current one. Giving boxes to a medicine
    // that has stock counted without boxes treats that stock as boxes and turns it into strips.
    try {
      transaction(db, () => {
        rows.forEach((row, i) => {
          try {
            const barcode = v.text(row.barcode, 'الباركود', { max: 64 });
            const name = v.text(row.name, 'اسم الدواء', { required: true, max: 200 });
            let existing = barcode ? db.prepare('SELECT * FROM medicines WHERE barcode = ?').get(barcode) : null;
            if (!existing) existing = db.prepare('SELECT * FROM medicines WHERE name = ? AND barcode IS NULL').get(name);
            const n = blank(row.pack_size) ? packSize(existing) : v.int(row.pack_size, 'عدد الشرائط في العلبة', { min: 1 }) || 1;
            const input = n > 1
              ? { ...row, pack_size: n, pack_price: row.sell_price, sell_price: row.unit_price, pack_cost_price: row.cost_price, cost_price: '' }
              : { ...row, pack_size: n };
            const m = readMedicine(input, {}, { priceRequired: false, step: step() });
            m.min_stock *= n;
            const convert = existing && packSize(existing) === 1 && n > 1;
            const before = convert ? asBoxPrices(existing, n) : existing;
            if (existing && blank(row.sell_price)) {
              m.pack_price = n > 1 ? before.pack_price : 0;
              if (blank(row.unit_price)) m.sell_price = before.sell_price;
            }
            if (existing && blank(row.cost_price)) m.cost_price = convert ? existing.cost_price / n : existing.cost_price;
            const was = existing && {
              ...shownPrices(existing), stock: stockOf(existing.id), pack_size: packSize(existing), unit: existing.unit,
            };
            // No sale price in the file: a medicine priced by a percentage gets it from the purchase price.
            if (blank(row.sell_price) && blank(row.unit_price)) {
              const auto = pricing.autoPrices(m, pricing.effectiveMarkup(existing || {}, defaultPercent), step());
              if (auto) Object.assign(m, auto);
            }
            if (m.sell_price <= 0) no_price++;
            let id;
            if (existing) {
              id = existing.id;
              m.id = id;
              if (convert) {
                countInStrips(id, n);
                converted++;
              }
              db.prepare(
                `UPDATE medicines SET name=:name, generic_name=:generic_name, barcode=:barcode, category=:category, form=:form,
                  unit=:unit, sell_price=:sell_price, cost_price=:cost_price, pack_size=:pack_size, pack_price=:pack_price,
                  min_stock=:min_stock, requires_prescription=:requires_prescription, active=1 WHERE id=:id`
              ).run((({ manufacturer, shelf, ...rest }) => rest)(m));
              logPriceChange(id, before, m, user.id);
              updated++;
            } else {
              id = Number(
                db
                  .prepare(
                    `INSERT INTO medicines (name, generic_name, barcode, category, form, unit, manufacturer, sell_price,
                      cost_price, pack_size, pack_price, min_stock, requires_prescription, shelf)
                     VALUES (:name,:generic_name,:barcode,:category,:form,:unit,:manufacturer,:sell_price,:cost_price,
                      :pack_size,:pack_price,:min_stock,:requires_prescription,:shelf)`
                  )
                  .run(m).lastInsertRowid
              );
              created++;
            }
            const qty = v.int(row.quantity, 'الكمية') * n;
            let expiry = null;
            if (qty > 0) {
              expiry = v.date(row.expiry_date, 'تاريخ الانتهاء');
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
            review.push({
              index: i, action: existing ? 'update' : 'new', name: m.name, pack_size: n, unit: m.unit,
              before: was || null, after: shownPrices(m), quantity: qty,
              no_price: m.sell_price <= 0, placeholder_expiry: qty > 0 && !expiry, converted: convert,
            });
          } catch (err) {
            errors.push({ row: i + 2, message: err.message });
            review.push({ index: i, error: err.message });
          }
        });
        if (dryRun) throw DRY_RUN;
        if (errors.length) {
          const e = bad('توجد أخطاء في الملف، لم يتم استيراد أي صنف');
          e.details = errors.slice(0, 50);
          throw e;
        }
      });
    } catch (err) {
      if (err !== DRY_RUN) throw err;
      return { dry_run: true, review, errors: errors.length, created, updated, stocked, placeholder_expiry, no_price, converted };
    }
    return { created, updated, stocked, placeholder_expiry, no_price, ...(converted && { converted }) };
  });

  // Wipe stock (mode "stock") or medicines + stock (mode "all") to start a fresh import. Only allowed before the
  // first sale, because sales, returns and profit reports point at stock batches. A backup is taken first.
  const RESET_WORD = 'حذف';
  router.post('/api/inventory/reset', 'admin', ({ body, user }) => {
    const mode = body.mode;
    if (mode !== 'stock' && mode !== 'all') throw bad('نوع الحذف غير صحيح');
    if (String(body.confirm || '').trim() !== RESET_WORD) throw bad(`اكتب كلمة "${RESET_WORD}" للتأكيد`);
    const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    if (count('sales')) throw bad('لا يمكن الحذف بعد تسجيل مبيعات — المبيعات والتقارير مرتبطة بالمخزون');
    if (mode === 'all') {
      if (count('prescriptions')) throw bad('لا يمكن حذف الأدوية لوجود وصفات طبية مسجلة');
      if (count('supplier_payments')) throw bad('لا يمكن حذف الأدوية لوجود مدفوعات مسجلة للموردين على أوامر الشراء');
    }
    if (!config.backupDir) throw bad('مجلد النسخ الاحتياطي غير مُعد — لم يتم الحذف');
    const backup = createBackup(db, config.backupDir, 'reset'); // listed with the other backups in Settings
    const result = { mode, backup, batches: count('batches'), medicines: 0, purchase_orders: 0 };
    transaction(db, () => {
      db.prepare('DELETE FROM stock_adjustments').run();
      db.prepare('DELETE FROM batches').run();
      if (mode === 'all') {
        result.purchase_orders = count('purchase_orders');
        db.prepare('DELETE FROM purchase_order_items').run();
        db.prepare('DELETE FROM purchase_orders').run();
        result.medicines = count('medicines');
        db.prepare('DELETE FROM medicines').run();
      }
    });
    console.log(`[reset] ${user.username}: ${mode} — ${result.batches} batches, ${result.medicines} medicines (backup ${backup})`);
    return result;
  });

  // Alerts used by the dashboard and the alerts page.
  /**
   * What the alerts page lists, in its order: out of stock, low stock, expired batches still on the shelf, and
   * batches expiring within expiry_alert_days. The sidebar badge counts the same items (see /api/alert-keys).
   */
  function alertLists() {
    const days = Number(db.prepare("SELECT value FROM settings WHERE key = 'expiry_alert_days'").get()?.value) || 90;
    const today = v.today();
    const expired = db
      .prepare(
        `SELECT b.*, m.name, m.barcode, m.unit, m.pack_size, CAST(julianday(?) - julianday(b.expiry_date) AS INTEGER) AS days_ago
         FROM batches b JOIN medicines m ON m.id = b.medicine_id
         WHERE b.quantity > 0 AND b.expiry_date < ? ORDER BY b.expiry_date`
      )
      .all(today, today);
    const expiring = db
      .prepare(
        `SELECT b.*, m.name, m.barcode, m.unit, m.pack_size, CAST(julianday(b.expiry_date) - julianday(?) AS INTEGER) AS days_left
         FROM batches b JOIN medicines m ON m.id = b.medicine_id
         WHERE b.quantity > 0 AND b.expiry_date >= ? AND b.expiry_date <= ? ORDER BY b.expiry_date`
      )
      .all(today, today, v.today(days));
    // Medicines that ran out after being stocked come before ones never received.
    const short = db
      .prepare(
        `SELECT *, EXISTS (SELECT 1 FROM batches b WHERE b.medicine_id = x.id) AS was_stocked
         FROM (SELECT ${STOCK_SELECT} FROM medicines m WHERE m.active = 1) x
         WHERE stock <= min_stock AND (min_stock > 0 OR stock <= 0)
         ORDER BY (stock > 0), was_stocked DESC, stock, name COLLATE NOCASE`
      )
      .all({ today });
    return {
      days, expired, expiring,
      out_of_stock: short.filter((m) => m.stock <= 0),
      low_stock: short.filter((m) => m.stock > 0),
    };
  }

  router.get('/api/alerts', 'user', ({ user }) => {
    const lists = alertLists();
    const admin = user.role === 'admin';
    // How fast each medicine sells (strips, last 30 days, returns taken off), who supplied it last,
    // and whether it is already on the next order list or an open purchase order.
    const sold = new Map(
      db.prepare(
        `SELECT si.medicine_id, SUM(si.quantity - si.returned_quantity) AS n FROM sale_items si JOIN sales s ON s.id = si.sale_id
         WHERE s.status = 'completed' AND s.created_at >= ? GROUP BY si.medicine_id`
      ).all(v.today(-30)).map((r) => [r.medicine_id, r.n])
    );
    const lastSupply = db.prepare(
      `SELECT su.id AS supplier_id, su.name AS supplier_name, po.received_date,
         (SELECT i.cost_price FROM purchase_order_items i WHERE i.purchase_order_id = po.id AND i.medicine_id = b.medicine_id LIMIT 1) AS box_cost
       FROM batches b JOIN purchase_orders po ON po.id = b.purchase_order_id JOIN suppliers su ON su.id = po.supplier_id
       WHERE b.medicine_id = ? ORDER BY b.id DESC LIMIT 1`
    );
    const batchSupplier = db.prepare(
      `SELECT su.id AS supplier_id, su.name AS supplier_name FROM purchase_orders po JOIN suppliers su ON su.id = po.supplier_id
       WHERE po.id = ?`
    );
    const onList = new Map(
      db.prepare("SELECT medicine_id, quantity FROM order_needs WHERE status = 'open' AND medicine_id IS NOT NULL")
        .all().map((r) => [r.medicine_id, r.quantity])
    );
    const onOrder = new Map(
      db.prepare(
        `SELECT i.medicine_id, SUM(i.quantity) AS boxes FROM purchase_order_items i JOIN purchase_orders o ON o.id = i.purchase_order_id
         WHERE o.status IN ('draft','ordered') GROUP BY i.medicine_id`
      ).all().map((r) => [r.medicine_id, r.boxes])
    );
    const supply = (medicineId) => {
      const s = lastSupply.get(medicineId);
      if (!s) return null;
      if (!admin) delete s.box_cost;
      return s;
    };
    const medRow = (m) => {
      const sold_30 = sold.get(m.id) || 0;
      return {
        id: m.id, name: m.name, barcode: m.barcode, unit: m.unit, pack_size: m.pack_size,
        stock: m.stock, min_stock: m.min_stock, was_stocked: m.was_stocked, nearest_expiry: m.nearest_expiry,
        sold_30,
        // Days the stock lasts at the last 30 days' pace (null: nothing sold).
        days_cover: sold_30 > 0 ? Math.floor(Math.max(m.stock, 0) / (sold_30 / 30)) : null,
        last_supply: supply(m.id),
        on_list: onList.get(m.id) ?? null,
        on_order: onOrder.get(m.id) ?? null,
        suggested: suggestedBoxes(db, m),
      };
    };
    const batchRow = (b) => {
      const sold_30 = sold.get(b.medicine_id) || 0;
      const row = {
        batch_id: b.id, medicine_id: b.medicine_id, name: b.name, barcode: b.barcode, unit: b.unit, pack_size: b.pack_size,
        batch_no: b.batch_no, expiry_date: b.expiry_date, quantity: b.quantity, days_left: b.days_left, days_ago: b.days_ago,
        received_at: b.received_at, sold_30,
        supplier: b.purchase_order_id ? batchSupplier.get(b.purchase_order_id) || null : null,
      };
      if (b.days_left != null) {
        // Strips likely sold before it expires at the last 30 days' pace, if every sale took this batch.
        row.sells_before_expiry = Math.floor((sold_30 / 30) * b.days_left);
      }
      return row;
    };
    return {
      days: lists.days,
      out_of_stock: lists.out_of_stock.map(medRow),
      low_stock: lists.low_stock.map(medRow),
      expired: lists.expired.map(batchRow),
      expiring: lists.expiring.map(batchRow),
    };
  });

  // Ids of what the alerts page and the next order list show, for the sidebar badges: each browser counts
  // only the ids it has not seen since that page was last opened.
  router.get('/api/alert-keys', 'user', () => {
    const l = alertLists();
    return {
      alerts: [
        ...l.out_of_stock.map((m) => `o:${m.id}`),
        ...l.low_stock.map((m) => `l:${m.id}`),
        ...l.expired.map((b) => `x:${b.id}`),
        ...l.expiring.map((b) => `s:${b.id}`),
      ],
      needs: db.prepare("SELECT id FROM order_needs WHERE status = 'open' ORDER BY id").all().map((r) => `n:${r.id}`),
    };
  });

  // Problems that need someone to act now; the app shows them as floating notifications.
  router.get('/api/critical-alerts', 'user', ({ user }) => {
    const days = Number(db.prepare("SELECT value FROM settings WHERE key = 'critical_expiry_days'").get()?.value) || 7;
    const today = v.today();
    const expired = db
      .prepare(
        `SELECT b.id AS batch_id, b.medicine_id, b.batch_no, b.expiry_date, b.quantity, m.name, m.unit, m.pack_size
         FROM batches b JOIN medicines m ON m.id = b.medicine_id
         WHERE b.quantity > 0 AND b.expiry_date < ? ORDER BY b.expiry_date`
      )
      .all(today);
    const expiring_soon = db
      .prepare(
        `SELECT b.id AS batch_id, b.medicine_id, b.batch_no, b.expiry_date, b.quantity, m.name, m.unit, m.pack_size,
           CAST(julianday(b.expiry_date) - julianday(?) AS INTEGER) AS days_left
         FROM batches b JOIN medicines m ON m.id = b.medicine_id
         WHERE b.quantity > 0 AND b.expiry_date >= ? AND b.expiry_date <= ? ORDER BY b.expiry_date`
      )
      .all(today, today, v.today(days));
    // Only medicines that were stocked before and ran out, not catalogue entries that never had stock.
    const out_of_stock = db
      .prepare(
        `SELECT m.id, m.name FROM medicines m
         WHERE m.active = 1 AND EXISTS (SELECT 1 FROM batches b WHERE b.medicine_id = m.id)
           AND COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.expiry_date >= ?), 0) <= 0
         ORDER BY m.name`
      )
      .all(today);
    const result = { critical_expiry_days: days, expired, expiring_soon, out_of_stock };
    if (user.role === 'admin') {
      result.overdue_payments = db
        .prepare(
          `SELECT * FROM (SELECT s.id, s.name, s.next_payment_date,
             (SELECT ROUND(COALESCE(SUM(po.total - po.paid), 0), 2) FROM purchase_orders po
              WHERE po.supplier_id = s.id AND po.status = 'received') AS balance
           FROM suppliers s WHERE s.next_payment_date IS NOT NULL AND s.next_payment_date <= ?)
           WHERE balance > 0.005 ORDER BY next_payment_date`
        )
        .all(today);
    }
    return result;
  });

  return { addBatch, reprice };
}

module.exports = { register, STOCK_SELECT, packSize, suggestedBoxes };
