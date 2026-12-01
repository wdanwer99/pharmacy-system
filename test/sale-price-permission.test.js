'use strict';
// The admin can let a pharmacist change the price of a line at the till: for that sale only, never below cost.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

async function startServer() {
  const db = openDatabase(':memory:');
  db.prepare("UPDATE settings SET value = '' WHERE key = 'price_round_to'").run(); // these tests check exact prices; rounding has its own tests
  const server = http.createServer(createApp({ db, config: {} }));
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
  const ph = (await call('admin', 'POST', '/api/users', { username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123' })).data;
  await call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' });
  await call('ph', 'POST', '/api/me/password', { current_password: 'pharm123', new_password: 'pharm456' });
  await call('admin', 'POST', '/api/shifts/open', { opening_cash: 0 });
  const med = (await call('admin', 'POST', '/api/medicines', {
    name: 'أوجمنتين', pack_size: 2, pack_price: 3000, pack_cost_price: 2000, initial_quantity: 20, expiry_date: v.today(200),
  })).data;
  return { call, ph, med, close: () => server.close() };
}

test('pharmacist without the permission cannot change a line price', async () => {
  const s = await startServer();
  try {
    assert.equal((await s.call('ph', 'GET', '/api/me')).data.user.can_edit_sale_price, 0);
    const res = await s.call('ph', 'POST', '/api/sales', { items: [{ medicine_id: s.med.id, quantity: 1, unit_price: 1200 }] });
    assert.equal(res.status, 403);
    // Sending the list price itself is fine (that is what the till does).
    assert.equal((await s.call('ph', 'POST', '/api/sales', { items: [{ medicine_id: s.med.id, quantity: 1, unit_price: 1500 }] })).status, 200);
  } finally {
    s.close();
  }
});

test('allowed pharmacist: any price at or above cost, noted on the invoice; discount stays admin-only', async () => {
  const s = await startServer();
  try {
    const u = await s.call('admin', 'PUT', `/api/users/${s.ph.id}`, { full_name: 'سارة', role: 'pharmacist', can_edit_sale_price: true });
    assert.equal(u.data.can_edit_sale_price, 1);
    assert.equal((await s.call('ph', 'GET', '/api/me')).data.user.can_edit_sale_price, 1);

    // Strip cost 1000, box cost 2000.
    const below = await s.call('ph', 'POST', '/api/sales', { items: [{ medicine_id: s.med.id, quantity: 1, unit_price: 999 }] });
    assert.equal(below.status, 400);
    assert.doesNotMatch(below.data.error, /1000/); // the cost is not shown to the pharmacist
    const boxBelow = await s.call('ph', 'POST', '/api/sales', { items: [{ medicine_id: s.med.id, quantity: 1, pack: true, unit_price: 1999 }] });
    assert.equal(boxBelow.status, 400);

    const sale = await s.call('ph', 'POST', '/api/sales', {
      items: [{ medicine_id: s.med.id, quantity: 2, unit_price: 1000 }, { medicine_id: s.med.id, quantity: 1, pack: true, unit_price: 3500 }],
    });
    assert.equal(sale.status, 200, JSON.stringify(sale.data));
    assert.equal(sale.data.total, 2 * 1000 + 3500);
    assert.match(sale.data.notes, /سعر معدّل بواسطة الصيدلي/);
    // The medicine's own price did not change.
    const med = (await s.call('admin', 'GET', `/api/medicines/${s.med.id}`)).data;
    assert.deepEqual([med.sell_price, med.pack_price], [1500, 3000]);

    assert.equal((await s.call('ph', 'POST', '/api/sales', { items: [{ medicine_id: s.med.id, quantity: 1 }], discount: 100 })).status, 403);

    // The permission is for pharmacists only, and the admin can take it back.
    await s.call('admin', 'PUT', `/api/users/${s.ph.id}`, { full_name: 'سارة', role: 'pharmacist', can_edit_sale_price: false });
    assert.equal((await s.call('ph', 'POST', '/api/sales', { items: [{ medicine_id: s.med.id, quantity: 1, unit_price: 1200 }] })).status, 403);
  } finally {
    s.close();
  }
});

test('admin filters the invoices list by pharmacist; a pharmacist cannot see others with ?user_id', async () => {
  const s = await startServer();
  try {
    const item = { items: [{ medicine_id: s.med.id, quantity: 1, unit_price: 1500 }] };
    assert.equal((await s.call('admin', 'POST', '/api/sales', item)).status, 200);
    assert.equal((await s.call('ph', 'POST', '/api/sales', item)).status, 200);
    assert.equal((await s.call('ph', 'POST', '/api/sales', item)).status, 200);
    const admin = (await s.call('admin', 'GET', '/api/me')).data.user;

    assert.equal((await s.call('admin', 'GET', '/api/sales')).data.rows.length, 3);
    const byPh = (await s.call('admin', 'GET', `/api/sales?user_id=${s.ph.id}`)).data.rows;
    assert.deepEqual([byPh.length, byPh.every((r) => r.user_id === s.ph.id)], [2, true]);
    assert.equal((await s.call('admin', 'GET', `/api/sales?user_id=${admin.id}`)).data.rows.length, 1);
    assert.equal((await s.call('admin', 'GET', '/api/sales?user_id=abc')).status, 400);

    // The filter never widens a pharmacist's view beyond their own invoices.
    const phView = (await s.call('ph', 'GET', `/api/sales?user_id=${admin.id}`)).data.rows;
    assert.deepEqual([phView.length, phView.every((r) => r.user_id === s.ph.id)], [2, true]);
  } finally {
    s.close();
  }
});
