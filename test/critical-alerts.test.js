'use strict';
// Critical alerts shown as floating notifications: expired stock on the shelf, medicines that ran out,
// batches expiring within critical_expiry_days, and (admin only) overdue supplier payments.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

let server, call, db;
const med = {};

test.before(async () => {
  db = openDatabase(':memory:');
  db.prepare("UPDATE settings SET value = '' WHERE key = 'price_round_to'").run(); // these tests check exact prices; rounding has its own tests
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharm-crit-'));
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

  const names = ['منتهي', 'نفد', 'قريب', 'بعيد', 'جديد'];
  await call('admin', 'POST', '/api/medicines/import', { rows: names.map((name) => ({ name, sell_price: 10 })) });
  for (const m of (await call('admin', 'GET', '/api/medicines?limit=10')).data) med[m.name] = m.id;

  const batch = db.prepare('INSERT INTO batches (medicine_id, batch_no, expiry_date, quantity, initial_quantity) VALUES (?, ?, ?, ?, ?)');
  batch.run(med['منتهي'], 'E1', v.today(-3), 5, 5); // expired, still on the shelf
  batch.run(med['منتهي'], 'E2', v.today(-10), 0, 5); // expired but empty: not an alert
  batch.run(med['نفد'], 'N1', v.today(200), 0, 20); // stocked before, now sold out
  batch.run(med['قريب'], 'S1', v.today(5), 8, 8); // expires within 7 days
  batch.run(med['بعيد'], 'F1', v.today(60), 8, 8); // within 90 but not within 7 days
  // 'جديد' never had a batch: not "out of stock".

  const sup = db.prepare("INSERT INTO suppliers (name, next_payment_date) VALUES (?, ?)");
  const late = sup.run('متأخر', v.today(-2)).lastInsertRowid;
  const later = sup.run('لاحقاً', v.today(10)).lastInsertRowid;
  const paidUp = sup.run('مسدد', v.today(-2)).lastInsertRowid;
  const po = db.prepare("INSERT INTO purchase_orders (supplier_id, status, total, paid) VALUES (?, 'received', ?, ?)");
  po.run(late, 1000, 400);
  po.run(later, 1000, 0);
  po.run(paidUp, 1000, 1000);
});
test.after(() => server.close());

test('critical alerts list only problems that need action now', async () => {
  const { status, data } = await call('admin', 'GET', '/api/critical-alerts');
  assert.equal(status, 200);
  assert.equal(data.critical_expiry_days, 7);
  assert.deepEqual(data.expired.map((b) => b.batch_no), ['E1']);
  assert.deepEqual(data.out_of_stock.map((m) => m.name), ['منتهي', 'نفد']);
  assert.deepEqual(data.expiring_soon.map((b) => [b.batch_no, b.days_left]), [['S1', 5]]);
  assert.deepEqual(data.overdue_payments.map((s) => [s.name, s.balance]), [['متأخر', 600]]);
});

test('pharmacists get stock alerts but not supplier payments', async () => {
  const { status, data } = await call('ph', 'GET', '/api/critical-alerts');
  assert.equal(status, 200);
  assert.equal(data.expired.length, 1);
  assert.equal(data.overdue_payments, undefined);
});

test('the critical expiry window is a setting', async () => {
  assert.equal((await call('admin', 'PUT', '/api/settings', { critical_expiry_days: '0' })).status, 400);
  assert.equal((await call('admin', 'PUT', '/api/settings', { critical_expiry_days: '90' })).status, 200);
  const { data } = await call('admin', 'GET', '/api/critical-alerts');
  assert.deepEqual(data.expiring_soon.map((b) => b.batch_no), ['S1', 'F1']);
});
