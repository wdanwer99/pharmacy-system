'use strict';
// Medicines list pagination and the "delete stock / start over" reset, each on a fresh database.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

async function startServer() {
  const db = openDatabase(':memory:');
  db.prepare("UPDATE settings SET value = '' WHERE key = 'price_round_to'").run(); // these tests check exact prices; rounding has its own tests
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharm-inv-'));
  const server = http.createServer(createApp({ db, config: { backupDir } }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const jars = {};
  async function call(who, method, url, body) {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: jars[who] || '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) jars[who] = setCookie.split(';')[0];
    return { status: res.status, data: await res.json() };
  }
  await call('admin', 'POST', '/api/login', { username: 'admin', password: 'admin123' });
  await call('admin', 'POST', '/api/me/password', { current_password: 'admin123', new_password: 'secret1' });
  return { db, backupDir, call, close: () => server.close() };
}

/** Import n medicines named "دواء 001".."دواء n", each with 5 units of stock. */
const importMedicines = (call, n) =>
  call('admin', 'POST', '/api/medicines/import', {
    rows: Array.from({ length: n }, (_, i) => ({
      name: `دواء ${String(i + 1).padStart(3, '0')}`, sell_price: 1000, quantity: 5, expiry_date: v.today(300),
    })),
  });

test('medicines list: pages of 50 with a total, plain array without ?page', async () => {
  const s = await startServer();
  try {
    assert.equal((await importMedicines(s.call, 120)).status, 200);
    const p1 = (await s.call('admin', 'GET', '/api/medicines?page=1&page_size=50')).data;
    assert.deepEqual([p1.rows.length, p1.total, p1.page, p1.pages, p1.page_size], [50, 120, 1, 3, 50]);
    assert.equal(p1.rows[0].name, 'دواء 001');
    const p3 = (await s.call('admin', 'GET', '/api/medicines?page=3&page_size=50')).data;
    assert.deepEqual([p3.rows.length, p3.rows[0].name], [20, 'دواء 101']);
    // A page past the end shows the last page.
    assert.equal((await s.call('admin', 'GET', '/api/medicines?page=99&page_size=50')).data.page, 3);
    // Search and filters apply before paging.
    const found = (await s.call('admin', 'GET', '/api/medicines?q=' + encodeURIComponent('دواء 11') + '&page=1')).data;
    assert.equal(found.total, 10); // 110–119
    // Callers that don't ask for a page still get the full array (search box, purchase-order import, export).
    const all = (await s.call('admin', 'GET', '/api/medicines?limit=5000')).data;
    assert.ok(Array.isArray(all));
    assert.equal(all.length, 120);
  } finally {
    s.close();
  }
});

test('reset: stock only keeps medicines; full reset removes medicines and purchase orders; backup first', async () => {
  const s = await startServer();
  try {
    await importMedicines(s.call, 3);
    const supplier = (await s.call('admin', 'POST', '/api/suppliers', { name: 'سكاي هاي' })).data;
    const med = (await s.call('admin', 'GET', '/api/medicines?limit=5')).data[0];
    const po = await s.call('admin', 'POST', '/api/purchase-orders', {
      supplier_id: supplier.id, status: 'draft', items: [{ medicine_id: med.id, quantity: 2, cost_price: 500 }],
    });
    assert.equal(po.status, 200, JSON.stringify(po.data));

    // Only an admin, and only with the confirmation word.
    await s.call('admin', 'POST', '/api/users', { username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123' });
    await s.call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' });
    await s.call('ph', 'POST', '/api/me/password', { current_password: 'pharm123', new_password: 'pharm456' });
    assert.equal((await s.call('ph', 'POST', '/api/inventory/reset', { mode: 'stock', confirm: 'حذف' })).status, 403);
    assert.equal((await s.call('admin', 'POST', '/api/inventory/reset', { mode: 'stock', confirm: 'نعم' })).status, 400);
    assert.equal((await s.call('admin', 'POST', '/api/inventory/reset', { mode: 'everything', confirm: 'حذف' })).status, 400);

    const stock = await s.call('admin', 'POST', '/api/inventory/reset', { mode: 'stock', confirm: 'حذف' });
    assert.equal(stock.status, 200, JSON.stringify(stock.data));
    assert.equal(stock.data.batches, 3);
    assert.match(stock.data.backup, /-reset\.db$/);
    assert.ok(fs.existsSync(path.join(s.backupDir, stock.data.backup)));
    assert.ok((await s.call('admin', 'GET', '/api/backups')).data.backups.some((b) => b.name === stock.data.backup));
    const count = (t) => s.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    assert.deepEqual([count('batches'), count('stock_adjustments'), count('medicines'), count('purchase_orders')], [0, 0, 3, 1]);
    const kept = (await s.call('admin', 'GET', '/api/medicines?limit=5')).data[0];
    assert.deepEqual([kept.stock, kept.sell_price], [0, 1000]);

    // A fresh import with quantities brings stock back without duplicating medicines.
    const again = await importMedicines(s.call, 3);
    assert.deepEqual([again.data.created, again.data.updated, again.data.stocked], [0, 3, 3]);

    const all = await s.call('admin', 'POST', '/api/inventory/reset', { mode: 'all', confirm: 'حذف' });
    assert.equal(all.status, 200, JSON.stringify(all.data));
    assert.deepEqual([all.data.medicines, all.data.batches, all.data.purchase_orders], [3, 3, 1]);
    assert.deepEqual([count('medicines'), count('batches'), count('purchase_orders'), count('purchase_order_items')], [0, 0, 0, 0]);
  } finally {
    s.close();
  }
});

test('reset is refused once a sale exists', async () => {
  const s = await startServer();
  try {
    await importMedicines(s.call, 1);
    const med = (await s.call('admin', 'GET', '/api/medicines?limit=5')).data[0];
    await s.call('admin', 'POST', '/api/shifts/open', { opening_cash: 0 });
    const sale = await s.call('admin', 'POST', '/api/sales', { items: [{ medicine_id: med.id, quantity: 1 }], payment_method: 'cash' });
    assert.equal(sale.status, 200, JSON.stringify(sale.data));
    for (const mode of ['stock', 'all']) {
      const r = await s.call('admin', 'POST', '/api/inventory/reset', { mode, confirm: 'حذف' });
      assert.equal(r.status, 400);
      assert.match(r.data.error, /مبيعات/);
    }
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM batches').get().n, 1);
    assert.deepEqual(fs.readdirSync(s.backupDir), []); // refused before any backup is taken
  } finally {
    s.close();
  }
});

test('stock count: admin sets the real quantity; batches change soonest-expiry first', async () => {
  const s = await startServer();
  try {
    const med = (await s.call('admin', 'POST', '/api/medicines', {
      name: 'بنادول', sell_price: 500, cost_price: 300, initial_quantity: 10, expiry_date: v.today(30),
    })).data;
    await s.call('admin', 'POST', `/api/medicines/${med.id}/batches`, { quantity: 10, expiry_date: v.today(300) });
    // An expired batch is not part of the count and is never touched.
    s.db.prepare("INSERT INTO batches (medicine_id, expiry_date, quantity, initial_quantity) VALUES (?, ?, 4, 4)").run(med.id, v.today(-5));
    const batches = () => s.db.prepare('SELECT expiry_date, quantity FROM batches WHERE medicine_id = ? ORDER BY expiry_date').all(med.id).map((b) => b.quantity);
    assert.deepEqual(batches(), [4, 10, 10]);

    // 20 -> 13: the 7 missing come off the batch expiring soonest.
    let r = await s.call('admin', 'POST', `/api/medicines/${med.id}/stock`, { quantity: 13 });
    assert.equal(r.status, 200);
    assert.equal(r.data.stock, 13);
    assert.deepEqual(batches(), [4, 3, 10]);

    // 13 -> 5: empties the first batch, then takes from the next one.
    r = await s.call('admin', 'POST', `/api/medicines/${med.id}/stock`, { quantity: 5, reason: 'تالف' });
    assert.deepEqual(batches(), [4, 0, 5]);

    // 5 -> 9: extra stock goes to the batch that expires last.
    r = await s.call('admin', 'POST', `/api/medicines/${med.id}/stock`, { quantity: 9 });
    assert.equal(r.data.stock, 9);
    assert.equal(r.data.expired_stock, 4);
    assert.deepEqual(batches(), [4, 0, 9]);

    // Every change is in the movement history, with the default reason when none is given.
    const moves = (await s.call('admin', 'GET', `/api/medicines/${med.id}`)).data.movements;
    assert.deepEqual(moves.slice(0, 4).map((x) => [x.quantity_change, x.reason]),
      [[4, 'تعديل جرد'], [-5, 'تالف'], [-3, 'تالف'], [-7, 'تعديل جرد']]);

    // Pharmacists cannot do it; negative or fractional counts are refused.
    await s.call('admin', 'POST', '/api/users', { username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123' });
    await s.call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' });
    await s.call('ph', 'POST', '/api/me/password', { current_password: 'pharm123', new_password: 'pharm456' });
    assert.equal((await s.call('ph', 'POST', `/api/medicines/${med.id}/stock`, { quantity: 1 })).status, 403);
    assert.equal((await s.call('admin', 'POST', `/api/medicines/${med.id}/stock`, { quantity: -1 })).status, 400);
    assert.equal((await s.call('admin', 'POST', `/api/medicines/${med.id}/stock`, { quantity: 1.5 })).status, 400);
  } finally {
    s.close();
  }
});

test('stock count with no unexpired batch: adding stock needs an expiry date and makes a new batch', async () => {
  const s = await startServer();
  try {
    const med = (await s.call('admin', 'POST', '/api/medicines', { name: 'فيتامين سي', sell_price: 200, cost_price: 100 })).data;
    assert.equal((await s.call('admin', 'POST', `/api/medicines/${med.id}/stock`, { quantity: 6 })).status, 400);
    assert.equal((await s.call('admin', 'POST', `/api/medicines/${med.id}/stock`, { quantity: 6, expiry_date: v.today(-1) })).status, 400);
    const r = await s.call('admin', 'POST', `/api/medicines/${med.id}/stock`, { quantity: 6, expiry_date: v.today(200) });
    assert.equal(r.status, 200);
    assert.equal(r.data.stock, 6);
    const b = s.db.prepare('SELECT * FROM batches WHERE medicine_id = ?').all(med.id);
    assert.deepEqual(b.map((x) => [x.quantity, x.expiry_date, x.cost_price]), [[6, v.today(200), 100]]);
  } finally {
    s.close();
  }
});

test('import dry run: reviews every row, saves nothing', async () => {
  const s = await startServer();
  try {
    await s.call('admin', 'POST', '/api/medicines/import', {
      rows: [{ name: 'Panadol', barcode: '111', sell_price: 1000, cost_price: 600, quantity: 5, expiry_date: v.today(300) }],
    });
    const count = () => s.db.prepare('SELECT (SELECT COUNT(*) FROM medicines) AS m, (SELECT COUNT(*) FROM batches) AS b').get();
    const before = count();
    const res = await s.call('admin', 'POST', '/api/medicines/import', {
      dry_run: true,
      rows: [
        { name: 'Panadol', barcode: '111', sell_price: 1200, quantity: 3, expiry_date: v.today(200) },
        { name: 'Amoxil', sell_price: '', quantity: 2 },
        { name: '', barcode: '222' },
      ],
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.dry_run, true);
    assert.deepEqual([res.data.created, res.data.updated, res.data.errors], [1, 1, 1]);
    const [upd, add, bad] = res.data.review;
    assert.equal(upd.action, 'update');
    assert.deepEqual([upd.before.price, upd.after.price, upd.before.stock, upd.quantity], [1000, 1200, 5, 3]);
    assert.equal(upd.after.cost, 600); // empty cost keeps the current one
    assert.equal(add.action, 'new');
    assert.equal(add.before, null);
    assert.ok(add.no_price && add.placeholder_expiry);
    assert.equal(bad.index, 2);
    assert.ok(bad.error);
    // Nothing was saved, and the price is unchanged.
    assert.deepEqual(count(), before);
    assert.equal(s.db.prepare("SELECT sell_price FROM medicines WHERE barcode = '111'").get().sell_price, 1000);
    // The real import still refuses a file with errors.
    const real = await s.call('admin', 'POST', '/api/medicines/import', { rows: [{ name: '' }] });
    assert.equal(real.status, 400);
  } finally {
    s.close();
  }
});
