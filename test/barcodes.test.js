'use strict';
// The "assign barcodes" screen: list the medicines without a barcode and save one barcode at a time.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');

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
  await call('admin', 'POST', '/api/users', { username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123' });
  await call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' });
  await call('ph', 'POST', '/api/me/password', { current_password: 'pharm123', new_password: 'pharm456' });
  const add = async (body) => (await call('admin', 'POST', '/api/medicines', { sell_price: 100, ...body })).data;
  const a = await add({ name: 'Panadol', requires_prescription: 1, min_stock: 7 });
  const b = await add({ name: 'Amoxil', barcode: '111' });
  return { call, a, b, close: () => server.close() };
}

test('no_barcode filter lists only medicines without a barcode', async () => {
  const s = await startServer();
  try {
    const list = (await s.call('admin', 'GET', '/api/medicines?filter=no_barcode')).data;
    assert.deepEqual(list.map((m) => m.name), ['Panadol']);
  } finally {
    s.close();
  }
});

test('setting a barcode changes only the barcode, and the medicine is then found by it', async () => {
  const s = await startServer();
  try {
    const res = await s.call('admin', 'PUT', `/api/medicines/${s.a.id}/barcode`, { barcode: ' 6281234567890 ' });
    assert.equal(res.status, 200);
    assert.equal(res.data.barcode, '6281234567890');
    assert.equal(res.data.requires_prescription, 1);
    assert.equal(res.data.min_stock, 7);
    assert.equal(res.data.sell_price, 100);
    const found = await s.call('ph', 'GET', '/api/medicines/barcode/6281234567890');
    assert.equal(found.data.id, s.a.id);
    assert.equal((await s.call('admin', 'GET', '/api/medicines?filter=no_barcode')).data.length, 0);
  } finally {
    s.close();
  }
});

test('a barcode already used by another medicine, an empty barcode, or a pharmacist is refused', async () => {
  const s = await startServer();
  try {
    const dup = await s.call('admin', 'PUT', `/api/medicines/${s.a.id}/barcode`, { barcode: '111' });
    assert.equal(dup.status, 400);
    assert.match(dup.data.error, /Amoxil/);
    assert.equal((await s.call('admin', 'PUT', `/api/medicines/${s.a.id}/barcode`, { barcode: '  ' })).status, 400);
    assert.equal((await s.call('ph', 'PUT', `/api/medicines/${s.a.id}/barcode`, { barcode: '222' })).status, 403);
    // Scanning the same barcode again for the same medicine is fine.
    assert.equal((await s.call('admin', 'PUT', `/api/medicines/${s.b.id}/barcode`, { barcode: '111' })).status, 200);
  } finally {
    s.close();
  }
});
