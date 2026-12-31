'use strict';
// Next order list ("الطلبية القادمة"): anyone adds, the admin edits / deletes / marks as ordered.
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

test.before(async () => {
  const db = openDatabase(':memory:');
  db.prepare("UPDATE settings SET value = '' WHERE key = 'price_round_to'").run(); // these tests check exact prices; rounding has its own tests
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharm-needs-'));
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
  // Medicines: one in stock, one out of stock (last received 12), one below its minimum.
  await call('admin', 'POST', '/api/medicines/import', {
    rows: [
      { name: 'متوفر', sell_price: 1000, cost_price: 700, quantity: 50, expiry_date: v.today(300) },
      { name: 'نافد', sell_price: 2000, cost_price: 1500, quantity: 12, expiry_date: v.today(300) },
      { name: 'قليل', sell_price: 500, cost_price: 300, min_stock: 10, quantity: 4, expiry_date: v.today(300) },
    ],
  });
  const out = (await call('admin', 'GET', '/api/medicines?q=' + encodeURIComponent('نافد'))).data[0];
  const batch = (await call('admin', 'GET', `/api/medicines/${out.id}`)).data.batches[0];
  await call('admin', 'POST', `/api/batches/${batch.id}/adjust`, { quantity_change: -12, reason: 'تالف' });
});
test.after(() => server.close());

const medId = async (name) => (await call('admin', 'GET', '/api/medicines?q=' + encodeURIComponent(name))).data[0].id;

test('pharmacist adds existing and new items; the same item is merged; costs hidden from the pharmacist', async () => {
  const id = await medId('متوفر');
  const a = await call('ph', 'POST', '/api/needs', { medicine_id: id, quantity: 3, note: 'عميل' });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.merged, false);
  const b = await call('ph', 'POST', '/api/needs', { medicine_id: id, quantity: 2, note: 'عميل آخر' });
  assert.equal(b.data.merged, true);
  assert.equal(b.data.id, a.data.id);
  const c = await call('ph', 'POST', '/api/needs', { name: 'Insulin pen', quantity: 1 });
  assert.equal(c.data.merged, false);
  assert.equal((await call('ph', 'POST', '/api/needs', { name: 'insulin PEN', quantity: 1 })).data.merged, true);

  assert.equal((await call('ph', 'POST', '/api/needs', { quantity: 1 })).status, 400);
  assert.equal((await call('ph', 'POST', '/api/needs', { name: 'x', quantity: 0 })).status, 400);
  assert.equal((await call('ph', 'POST', '/api/needs', { medicine_id: 999999, quantity: 1 })).status, 404);

  const list = (await call('ph', 'GET', '/api/needs')).data;
  const mine = list.find((r) => r.medicine_id === id);
  assert.equal(mine.quantity, 5);
  assert.equal(mine.note, 'عميل — عميل آخر');
  assert.equal(mine.requested_by_name, 'سارة');
  assert.equal(mine.stock, 50);
  assert.equal(mine.cost_price, undefined);
  const pen = list.find((r) => r.medicine_id === null);
  assert.deepEqual([pen.name, pen.quantity], ['Insulin pen', 2]);
  assert.equal((await call('admin', 'GET', '/api/needs')).data.find((r) => r.medicine_id === id).cost_price, 700);
  assert.equal((await call('ph', 'GET', '/api/dashboard')).data.counts.order_needs, 2);
});

test('suggest adds out-of-stock and below-minimum medicines once, with a quantity', async () => {
  const r = await call('ph', 'POST', '/api/needs/suggest');
  assert.equal(r.status, 200);
  assert.equal(r.data.added, 2);
  const list = (await call('admin', 'GET', '/api/needs')).data;
  const out = list.find((x) => x.name === 'نافد');
  assert.deepEqual([out.quantity, out.note], [12, 'نفد من المخزون']); // last quantity received
  const low = list.find((x) => x.name === 'قليل');
  assert.equal(low.quantity, 16); // 2 × min 10 − 4 in stock
  assert.match(low.note, /4 من 10/);
  assert.equal((await call('ph', 'POST', '/api/needs/suggest')).data.added, 0, 'already on the list');
});

test('a pharmacist edits and deletes only their own open items', async () => {
  const mine = (await call('ph', 'POST', '/api/needs', { name: 'Gauze', quantity: 2 })).data;
  const admins = (await call('admin', 'POST', '/api/needs', { name: 'Syringe', quantity: 5 })).data;

  const edited = await call('ph', 'PUT', `/api/needs/${mine.id}`, { name: 'Gauze roll', quantity: 3, note: 'كبير' });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.deepEqual([edited.data.name, edited.data.quantity, edited.data.note], ['Gauze roll', 3, 'كبير']);
  assert.equal((await call('ph', 'PUT', `/api/needs/${mine.id}`, { name: '' })).status, 400);

  // Someone else's item: no.
  assert.equal((await call('ph', 'PUT', `/api/needs/${admins.id}`, { quantity: 9 })).status, 403);
  assert.equal((await call('ph', 'DELETE', `/api/needs/${admins.id}`, {})).status, 403);
  // Their own item once ordered: no.
  await call('admin', 'POST', '/api/needs/ordered', { ids: [mine.id] });
  assert.equal((await call('ph', 'PUT', `/api/needs/${mine.id}`, { quantity: 9 })).status, 403);
  assert.equal((await call('ph', 'DELETE', `/api/needs/${mine.id}`, {})).status, 403);
  // The admin deletes any item, ordered or not.
  assert.equal((await call('admin', 'DELETE', `/api/needs/${mine.id}`, {})).status, 200);
  assert.equal((await call('admin', 'DELETE', `/api/needs/${admins.id}`, {})).status, 200);

  // Deleting their own open item.
  const again = (await call('ph', 'POST', '/api/needs', { name: 'Cotton', quantity: 1 })).data;
  assert.equal((await call('ph', 'DELETE', `/api/needs/${again.id}`, {})).status, 200);
  assert.equal((await call('ph', 'DELETE', `/api/needs/${again.id}`, {})).status, 404);
});

test('the admin edits any item and marks items as ordered; an ordered item can be put back', async () => {
  const list = (await call('admin', 'GET', '/api/needs')).data;
  const pen = list.find((r) => r.medicine_id === null);
  const out = list.find((r) => r.name === 'نافد');
  const low = list.find((r) => r.name === 'قليل');

  assert.equal((await call('ph', 'POST', '/api/needs/ordered', { ids: [pen.id] })).status, 403);

  const edited = await call('admin', 'PUT', `/api/needs/${pen.id}`, { quantity: 4, note: 'قلم أنسولين' });
  assert.deepEqual([edited.data.quantity, edited.data.note], [4, 'قلم أنسولين']);
  assert.equal((await call('admin', 'PUT', `/api/needs/${pen.id}`, { quantity: 0 })).status, 400);
  // The name of an item linked to a medicine comes from the medicine and is not changed here.
  const renamed = await call('admin', 'PUT', `/api/needs/${out.id}`, { name: 'غيره' });
  assert.equal(renamed.data.name, 'نافد');

  const ordered = await call('admin', 'POST', '/api/needs/ordered', { ids: [out.id, low.id, out.id] });
  assert.equal(ordered.data.ordered, 2);
  assert.equal((await call('admin', 'POST', '/api/needs/ordered', { ids: [] })).status, 400);
  const open = (await call('ph', 'GET', '/api/needs')).data;
  assert.ok(!open.some((r) => r.id === out.id || r.id === low.id));
  const done = (await call('ph', 'GET', '/api/needs?status=ordered')).data;
  assert.equal(done.length, 2);
  assert.ok(done.every((r) => r.ordered_by_name && r.ordered_at));

  // Ordered by mistake: back on the open list. Suggest skips it again while it is open.
  const back = await call('admin', 'POST', `/api/needs/${low.id}/reopen`);
  assert.equal(back.status, 200);
  assert.ok((await call('ph', 'GET', '/api/needs')).data.some((r) => r.name === 'قليل' && r.quantity === 16));
  assert.equal((await call('admin', 'POST', `/api/needs/${out.id + 1000}/reopen`)).status, 404);

  assert.equal((await call('admin', 'DELETE', `/api/needs/${pen.id}`, {})).status, 200);
  assert.equal((await call('admin', 'DELETE', `/api/needs/${pen.id}`, {})).status, 404);
  assert.ok(!(await call('admin', 'GET', '/api/needs')).data.some((r) => r.id === pen.id));
});

test('several ticked alert items are added together; ones already on the list are skipped; all or nothing', async () => {
  await call('admin', 'POST', '/api/medicines/import', {
    rows: [
      { name: 'جماعي أ', sell_price: 500, cost_price: 300, min_stock: 10, quantity: 4, expiry_date: v.today(300) },
      { name: 'جماعي ب', sell_price: 500, cost_price: 300, min_stock: 10, quantity: 5, expiry_date: v.today(300) },
    ],
  });
  const [a, b] = [await medId('جماعي أ'), await medId('جماعي ب')];
  const listed = async () => (await call('ph', 'GET', '/api/needs')).data.filter((r) => r.medicine_id === a || r.medicine_id === b);

  assert.equal((await call('ph', 'POST', '/api/needs/bulk', { items: [] })).status, 400);
  assert.equal((await call('ph', 'POST', '/api/needs/bulk', { items: [{ medicine_id: a, quantity: 2 }, { medicine_id: b, quantity: 0 }] })).status, 400);
  assert.equal((await call('ph', 'POST', '/api/needs/bulk', { items: [{ medicine_id: a, quantity: 2 }, { medicine_id: 99999, quantity: 1 }] })).status, 404);
  assert.equal((await listed()).length, 0); // a failed request adds nothing

  await call('ph', 'POST', '/api/needs', { medicine_id: a, quantity: 3 });
  const res = await call('ph', 'POST', '/api/needs/bulk', { items: [{ medicine_id: a, quantity: 7 }, { medicine_id: b, quantity: 6 }] });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.deepEqual(res.data, { added: 1, skipped: 1, items: [{ medicine_id: a, quantity: 3 }, { medicine_id: b, quantity: 6 }] });
  const rows = await listed();
  assert.equal(rows.find((r) => r.medicine_id === a).quantity, 3);
  assert.deepEqual([rows.find((r) => r.medicine_id === b).quantity, rows.find((r) => r.medicine_id === b).note], [6, 'من التنبيهات: مخزون منخفض (5 من 10)']);
});
