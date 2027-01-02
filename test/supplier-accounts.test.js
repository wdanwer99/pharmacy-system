'use strict';
// Supplier payments from the supplier page: oldest orders first, remaining balance, next payment date,
// reminders, account statement, and deleting a split payment.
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
let supplier, po1, po2;

test.before(async () => {
  db = openDatabase(':memory:');
  db.prepare("UPDATE settings SET value = '' WHERE key = 'price_round_to'").run(); // these tests check exact prices; rounding has its own tests
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharm-sup-'));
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

  await call('admin', 'POST', '/api/medicines/import', { rows: [{ name: 'أ', sell_price: 100 }, { name: 'ب', sell_price: 100 }] });
  const meds = (await call('admin', 'GET', '/api/medicines?limit=10')).data;
  supplier = (await call('admin', 'POST', '/api/suppliers', { name: 'سكاي هاي' })).data;
  // Two received orders: 1,000 then 3,000.
  const receive = async (medicine, quantity, cost_price) => {
    const items = [{ medicine_id: medicine.id, quantity, cost_price, expiry_date: v.today(400) }];
    const po = (await call('admin', 'POST', '/api/purchase-orders', { supplier_id: supplier.id, status: 'ordered', items })).data;
    const r = await call('admin', 'POST', `/api/purchase-orders/${po.id}/receive`, { supplier_id: supplier.id, status: 'received', items });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  po1 = await receive(meds[0], 10, 100);
  po2 = await receive(meds[1], 30, 100);
});
test.after(() => server.close());

const listed = async () => (await call('admin', 'GET', '/api/suppliers')).data.find((s) => s.id === supplier.id);
const orderPaid = (id) => db.prepare('SELECT paid FROM purchase_orders WHERE id = ?').get(id).paid;

test('a payment pays the oldest order first and leaves the rest with a next payment date', async () => {
  assert.equal((await listed()).balance, 4000);
  assert.deepEqual((await call('admin', 'GET', '/api/supplier-reminders')).data, []);

  // Validation: admin only, not more than owed, a date in the past, the drawer needs an open shift.
  const pay = (body, who = 'admin') => call(who, 'POST', `/api/suppliers/${supplier.id}/payments`, body);
  assert.equal((await pay({ amount: 100, method: 'bank' }, 'ph')).status, 403);
  assert.equal((await pay({ amount: 4000.5, method: 'bank' })).status, 400);
  assert.equal((await pay({ amount: 100, method: 'bank', next_payment_date: v.today(-1) })).status, 400);
  assert.equal((await pay({ amount: 100, method: 'drawer' })).status, 409);

  const r = await pay({ amount: 1500, method: 'bank', notes: 'تحويل 123', next_payment_date: v.today(2) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.applied, [{ purchase_order_id: po1.id, amount: 1000 }, { purchase_order_id: po2.id, amount: 500 }]);
  assert.deepEqual([r.data.remaining, r.data.next_payment_date], [2500, v.today(2)]);
  assert.deepEqual([orderPaid(po1.id), orderPaid(po2.id)], [1000, 500]);

  const s = await listed();
  assert.deepEqual([s.balance, s.next_payment_date], [2500, v.today(2)]);
  // Pharmacists don't see money owed or payment dates.
  const forPh = (await call('ph', 'GET', '/api/suppliers')).data.find((x) => x.id === supplier.id);
  assert.equal(forPh.next_payment_date, undefined);
  assert.equal(forPh.balance, undefined);

  // Due within 3 days: on the dashboard reminder list.
  const due = (await call('admin', 'GET', '/api/supplier-reminders')).data;
  assert.deepEqual(due.map((x) => [x.id, x.balance]), [[supplier.id, 2500]]);
  assert.equal((await call('ph', 'GET', '/api/supplier-reminders')).status, 403);
});

test('statement lists orders and payments with a running balance', async () => {
  const st = (await call('admin', 'GET', `/api/suppliers/${supplier.id}/statement`)).data;
  assert.deepEqual(st.entries.map((e) => [e.kind, e.debit, e.credit, e.balance]), [
    ['order', 1000, 0, 1000],
    ['order', 3000, 0, 4000],
    ['payment', 0, 1500, 2500],
  ]);
  assert.deepEqual(st.entries[2].orders, [po1.id, po2.id]); // one payment, shown once
  assert.deepEqual([st.balance, st.totals.received, st.totals.paid], [2500, 4000, 1500]);
});

test('next payment date can be changed or cleared, and paying in full clears it', async () => {
  const set = (d) => call('admin', 'PUT', `/api/suppliers/${supplier.id}/next-payment`, { next_payment_date: d });
  assert.equal((await set(v.today(10))).status, 200);
  assert.equal((await listed()).next_payment_date, v.today(10));
  assert.deepEqual((await call('admin', 'GET', '/api/supplier-reminders')).data, []); // not within 3 days
  assert.equal((await set('')).status, 200);
  assert.equal((await listed()).next_payment_date, null);
  await set(v.today(1));

  // Paying the rest on the order page also settles the account and clears the date.
  const r = await call('admin', 'POST', `/api/purchase-orders/${po2.id}/payments`, { amount: 2500, method: 'cash' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const s = await listed();
  assert.deepEqual([s.balance, s.next_payment_date], [0, null]);
  assert.equal((await set(v.today(5))).status, 400); // nothing owed, so no date
  assert.equal((await call('admin', 'POST', `/api/suppliers/${supplier.id}/payments`, { amount: 1, method: 'bank' })).status, 400);
});

test('deleting a split payment removes all of its parts', async () => {
  const st = (await call('admin', 'GET', `/api/suppliers/${supplier.id}/statement`)).data;
  const split = st.entries.find((e) => e.kind === 'payment' && e.credit === 1500);
  const r = await call('admin', 'DELETE', `/api/supplier-payments/${split.id}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.deleted, 2);
  assert.deepEqual([orderPaid(po1.id), orderPaid(po2.id)], [0, 2500]);
  assert.equal((await listed()).balance, 1500);
});

test('a supplier has a Bankak account that only the admin sees', async () => {
  const made = await call('admin', 'POST', '/api/suppliers', { name: 'مورد بنكك', bank_account: '١٢٣ 45-67', bank_account_name: 'أحمد علي' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.deepEqual([made.data.bank_account, made.data.bank_account_name], ['1234567', 'أحمد علي']);
  const url = `/api/suppliers/${made.data.id}`;
  assert.equal((await call('admin', 'GET', url + '/statement')).data.supplier.bank_account, '1234567');
  assert.equal((await call('admin', 'GET', '/api/suppliers')).data.find((s) => s.id === made.data.id).bank_account, '1234567');

  const seen = [(await call('ph', 'GET', url)).data, (await call('ph', 'GET', '/api/suppliers')).data.find((s) => s.id === made.data.id)];
  for (const s of seen) assert.ok(s.name && !('bank_account' in s) && !('bank_account_name' in s));
  assert.equal((await call('ph', 'GET', url + '/statement')).status, 403);

  assert.equal((await call('admin', 'PUT', url, { name: 'مورد بنكك', bank_account: '12' })).status, 400);
  // Not sent: kept. Sent empty: cleared.
  assert.equal((await call('admin', 'PUT', url, { name: 'اسم جديد' })).data.bank_account, '1234567');
  const cleared = (await call('admin', 'PUT', url, { name: 'اسم جديد', bank_account: '', bank_account_name: '' })).data;
  assert.deepEqual([cleared.bank_account, cleared.bank_account_name], [null, null]);
  assert.equal((await call('admin', 'PUT', '/api/suppliers/99999', { name: 'x' })).status, 404);
});
