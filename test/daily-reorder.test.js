'use strict';
// Daily summary for the owner, and reorder suggestions from sales speed.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

let server, call;
const ids = {};

test.before(async () => {
  const db = openDatabase(':memory:');
  db.prepare("UPDATE settings SET value = '' WHERE key = 'price_round_to'").run();
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharm-daily-'));
  server = http.createServer(createApp({ db, config: { backupDir } }));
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
  await call('admin', 'POST', '/api/medicines/import', {
    rows: [
      { name: 'سريع', sell_price: 1000, cost_price: 600, quantity: 100, expiry_date: v.today(300) },
      { name: 'بطيء', sell_price: 2000, cost_price: 1500, quantity: 5, expiry_date: v.today(300) },
      { name: 'راكد', sell_price: 500, cost_price: 300, quantity: 10, expiry_date: v.today(300) },
    ],
  });
  for (const n of ['سريع', 'بطيء', 'راكد']) {
    ids[n] = (await call('admin', 'GET', '/api/medicines?q=' + encodeURIComponent(n))).data[0].id;
  }
  const opened = await call('admin', 'POST', '/api/shifts/open', { opening_cash: 0 });
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
});
test.after(() => server.close());

test('daily summary: sales, money in and out, returns, drawer, and what needs attention', async () => {
  const cust = (await call('ph', 'POST', '/api/customers', { name: 'عميل', phone: '0912345678' })).data;
  const s1 = await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: ids['سريع'], quantity: 14 }], paid: 14000, payment_method: 'cash' });
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  const s2 = await call('ph', 'POST', '/api/sales', {
    items: [{ medicine_id: ids['بطيء'], quantity: 3 }], customer_id: cust.id, payment_method: 'credit', paid: 0,
  });
  assert.equal(s2.status, 200, JSON.stringify(s2.data));
  const s3 = await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: ids['سريع'], quantity: 1 }], paid: 1000, payment_method: 'cash' });
  assert.equal((await call('admin', 'POST', `/api/sales/${s3.data.id}/return`, { reason: 'خطأ' })).status, 200);
  const exp = await call('admin', 'POST', '/api/expenses', { amount: 2000, method: 'drawer', category: 'كهرباء' });
  assert.equal(exp.status, 200, JSON.stringify(exp.data));
  // Drawer should hold 14000 - 2000 = 12000; counted 11500 → shortage of 500.
  const closed = await call('admin', 'POST', '/api/shifts/close', { counted_cash: 11500 });
  assert.equal(closed.status, 200, JSON.stringify(closed.data));

  assert.equal((await call('ph', 'GET', '/api/reports/daily')).status, 403, 'owner only');
  const { status, data: d } = await call('admin', 'GET', '/api/reports/daily');
  assert.equal(status, 200, JSON.stringify(d));
  assert.equal(d.date, v.today());
  assert.equal(d.sales.count, 2, 'the returned sale is not counted');
  assert.equal(d.sales.revenue, 14000 + 6000);
  assert.equal(d.sales.profit, 14 * 400 + 3 * 500);
  assert.equal(d.sales.credit, 6000);
  assert.deepEqual(d.returns, { count: 1, total: 1000 });
  const cash = d.received.find((r) => r.method === 'cash');
  assert.equal(cash.received - cash.refunded, 14000);
  assert.equal(d.expenses_total, 2000);
  assert.equal(d.expenses[0].category, 'كهرباء');
  assert.equal(d.net_profit, 14 * 400 + 3 * 500 - 2000);
  assert.equal(d.shifts.length, 1);
  assert.equal(d.shifts[0].difference, -500);
  assert.equal(d.top[0].name, 'سريع');
  assert.equal(d.now.receivables, 6000);
  assert.equal(d.now.drawer_cash, 11500);
  assert.equal(d.now.shift_open, false);

  const y = (await call('admin', 'GET', '/api/reports/daily?date=' + v.today(-1))).data;
  assert.equal(y.sales.count, 0);
  assert.equal(y.shifts.length, 0);
  assert.equal(d.yesterday.revenue, 0);
  assert.equal((await call('admin', 'GET', '/api/reports/daily?date=bad')).status, 400);
});

test('reorder suggestions follow sales speed, skip slow-enough stock, and hide costs from the pharmacist', async () => {
  // Medicines added today: sales are averaged over at least 7 days.
  // سريع: 14 sold → 2/day; 60 days → 120 − 86 in stock = 34.  بطيء: 3 sold → 0.43/day; 60 days → 26 − 2 = 24.
  const r = (await call('admin', 'GET', '/api/needs/reorder?days=60&cover=60')).data;
  assert.equal(r.cover, 60);
  const fast = r.rows.find((x) => x.name === 'سريع');
  const slow = r.rows.find((x) => x.name === 'بطيء');
  assert.equal(fast.daily, 2);
  assert.equal(fast.stock, 86);
  assert.equal(fast.days_left, 43);
  assert.equal(fast.quantity, 34);
  assert.equal(slow.quantity, 24);
  assert.equal(slow.days_left, 4);
  assert.equal(r.rows[0].name, 'بطيء', 'shortest time left first');
  assert.ok(!r.rows.some((x) => x.name === 'راكد'), 'nothing sold → no suggestion');
  assert.ok(fast.cost_price > 0);

  // 30 days: سريع has enough (60 − 86 < 0).
  const short = (await call('admin', 'GET', '/api/needs/reorder?cover=30')).data;
  assert.ok(!short.rows.some((x) => x.name === 'سريع'));

  const ph = (await call('ph', 'GET', '/api/needs/reorder?cover=60')).data;
  assert.equal(ph.rows.find((x) => x.name === 'سريع').cost_price, undefined);
  assert.equal((await call('ph', 'GET', '/api/needs/reorder?cover=0')).status, 400);
});

test('chosen suggestions are added to the next order list once, with the edited quantity', async () => {
  const add = await call('ph', 'POST', '/api/needs/reorder', {
    cover: 60, items: [{ medicine_id: ids['سريع'], quantity: 40 }, { medicine_id: ids['بطيء'], quantity: 24 }],
  });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  assert.deepEqual(add.data, { added: 2, skipped: 0 });
  const list = (await call('admin', 'GET', '/api/needs')).data;
  const fast = list.find((x) => x.medicine_id === ids['سريع']);
  assert.equal(fast.quantity, 40);
  assert.match(fast.note, /حسب المبيعات/);

  const again = await call('ph', 'POST', '/api/needs/reorder', { cover: 60, items: [{ medicine_id: ids['سريع'], quantity: 5 }] });
  assert.deepEqual(again.data, { added: 0, skipped: 1 });
  assert.equal((await call('admin', 'GET', '/api/needs')).data.find((x) => x.medicine_id === ids['سريع']).quantity, 40);

  const r = (await call('admin', 'GET', '/api/needs/reorder?cover=60')).data;
  assert.equal(r.rows.find((x) => x.name === 'سريع').on_list, 40);
  assert.equal((await call('ph', 'POST', '/api/needs/reorder', { items: [] })).status, 400);
});
