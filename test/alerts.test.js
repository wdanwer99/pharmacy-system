'use strict';
// The alerts page: out of stock first, then low stock, expired and expiring batches, each with how fast it
// sells, who supplied it last and whether it is on the next order list. /api/alert-keys feeds the badges.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

let server, call, db;
const med = {};

const ok = (res) => {
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
};

test.before(async () => {
  db = openDatabase(':memory:');
  db.prepare("UPDATE settings SET value = '' WHERE key = 'price_round_to'").run();
  server = http.createServer(createApp({ db, config: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const jars = {};
  call = async (who, method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: jars[who] || '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) jars[who] = setCookie.split(';')[0];
    return { status: res.status, data: await res.json() };
  };
  await call('admin', 'POST', '/api/login', { username: 'admin', password: 'admin123' });
  await call('admin', 'POST', '/api/me/password', { current_password: 'admin123', new_password: 'secret1' });
  await call('admin', 'POST', '/api/users', { username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123' });
  await call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' });
  await call('ph', 'POST', '/api/me/password', { current_password: 'pharm123', new_password: 'pharm456' });
  ok(await call('admin', 'POST', '/api/shifts/open', { opening_cash: 0 }));

  ok(await call('admin', 'POST', '/api/medicines/import', {
    rows: [
      { name: 'منخفض', sell_price: 100, min_stock: 10 },
      { name: 'نافد', sell_price: 100, min_stock: 5 },
      { name: 'جديد', sell_price: 100 },
      { name: 'منتهي', sell_price: 100 },
      { name: 'قريب', sell_price: 100 },
    ],
  }));
  for (const m of ok(await call('admin', 'GET', '/api/medicines?limit=20'))) med[m.name] = m.id;

  // 'منخفض' and 'نافد' come from a supplier, through a received purchase order.
  const supplier = ok(await call('admin', 'POST', '/api/suppliers', { name: 'مورد النيل' }));
  const items = [
    { medicine_id: med['منخفض'], quantity: 12, cost_price: 60, expiry_date: v.today(300) },
    { medicine_id: med['نافد'], quantity: 3, cost_price: 70, expiry_date: v.today(300) },
  ];
  const po = ok(await call('admin', 'POST', '/api/purchase-orders', { supplier_id: supplier.id, status: 'ordered', items }));
  ok(await call('admin', 'POST', `/api/purchase-orders/${po.id}/receive`, { items }));
  // 6 of 'منخفض' sold in the last 30 days → 6 left, 0.2 a day → 30 days of cover. All 3 of 'نافد' sold.
  ok(await call('admin', 'POST', '/api/sales', { items: [{ medicine_id: med['منخفض'], quantity: 6 }, { medicine_id: med['نافد'], quantity: 3 }] }));

  const batch = db.prepare('INSERT INTO batches (medicine_id, batch_no, expiry_date, quantity, initial_quantity) VALUES (?, ?, ?, ?, ?)');
  batch.run(med['منتهي'], 'E1', v.today(-4), 5, 5);
  batch.run(med['قريب'], 'S1', v.today(20), 10, 10);
  // 3 of 'قريب' sold in 30 days (7 left) → about 2 more sell in the 20 days left.
  ok(await call('admin', 'POST', '/api/sales', { items: [{ medicine_id: med['قريب'], quantity: 3 }] }));
});
test.after(() => server.close());

test('alerts: out of stock first, then low, expired and expiring, with sales pace, supplier and order state', async () => {
  const d = ok(await call('admin', 'GET', '/api/alerts'));
  // Out of stock: ones that ran out (only expired stock counts as none) before the one never received.
  assert.deepEqual(d.out_of_stock.map((m) => [m.name, m.was_stocked]), [['منتهي', 1], ['نافد', 1], ['جديد', 0]]);
  const out = d.out_of_stock.find((m) => m.name === 'نافد');
  assert.deepEqual([out.stock, out.sold_30, out.last_supply.supplier_name, out.last_supply.box_cost, out.on_list, out.suggested],
    [0, 3, 'مورد النيل', 70, null, 10]);

  assert.deepEqual(d.low_stock.map((m) => m.name), ['منخفض']);
  const low = d.low_stock[0];
  assert.deepEqual([low.stock, low.sold_30, low.days_cover, low.suggested], [6, 6, 30, 14]);

  assert.deepEqual(d.expired.map((b) => [b.batch_no, b.days_ago]), [['E1', 4]]);
  const s1 = d.expiring.find((b) => b.batch_no === 'S1');
  assert.deepEqual([s1.days_left, s1.quantity, s1.sold_30, s1.sells_before_expiry], [20, 7, 3, 2]);

  // A pharmacist sees the same lists without purchase prices.
  const p = ok(await call('ph', 'GET', '/api/alerts'));
  const pOut = p.out_of_stock.find((m) => m.name === 'نافد');
  assert.equal(pOut.last_supply.supplier_name, 'مورد النيل');
  assert.equal(pOut.last_supply.box_cost, undefined);
  assert.ok(JSON.stringify(p).indexOf('cost_price') < 0);
});

test('adding to the next order list shows on the alert, and the badge keys follow both lists', async () => {
  const before = ok(await call('ph', 'GET', '/api/alert-keys'));
  assert.ok(before.alerts.includes(`o:${med['نافد']}`));
  assert.ok(before.alerts.includes(`l:${med['منخفض']}`));
  assert.ok(before.alerts.some((k) => k.startsWith('x:')) && before.alerts.some((k) => k.startsWith('s:')));
  assert.deepEqual(before.needs, []);

  const added = ok(await call('ph', 'POST', '/api/needs', { medicine_id: med['نافد'], quantity: 10, note: 'من التنبيهات' }));
  const d = ok(await call('ph', 'GET', '/api/alerts'));
  assert.equal(d.out_of_stock.find((m) => m.id === med['نافد']).on_list, 10);
  assert.deepEqual(ok(await call('ph', 'GET', '/api/alert-keys')).needs, [`n:${added.id}`]);

  // Once it is back in stock above its minimum, it leaves the alert keys.
  db.prepare('INSERT INTO batches (medicine_id, batch_no, expiry_date, quantity, initial_quantity) VALUES (?, ?, ?, ?, ?)')
    .run(med['نافد'], 'R1', v.today(300), 20, 20);
  assert.ok(!ok(await call('ph', 'GET', '/api/alert-keys')).alerts.some((k) => k.endsWith(`:${med['نافد']}`) && /^[ol]:/.test(k)));
});
