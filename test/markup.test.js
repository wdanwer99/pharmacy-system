'use strict';
// Profit percentage: sale price = purchase price + X%, recalculated whenever the
// purchase price changes. One default percentage for all medicines; a medicine can have its own or be priced by hand.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const { markupPrice } = require('../server/pricing');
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
  await call('admin', 'POST', '/api/users', { username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123' });
  await call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' });
  await call('ph', 'POST', '/api/me/password', { current_password: 'pharm123', new_password: 'pharm456' });
  const admin = async (method, url, body) => {
    const res = await call('admin', method, url, body);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data;
  };
  return { db, call, admin, close: () => server.close() };
}

test('markupPrice: cost + %, rounded up to the step, never below cost', () => {
  assert.equal(markupPrice(1000, 20), 2000); // 1200 -> 2000 (default step 1,000)
  assert.equal(markupPrice(1000, 0), 1000); // already on the step
  assert.equal(markupPrice(10, 0), 1000);
  assert.equal(markupPrice(944, 25, 50), 1200); // 1180 -> 1200 with a step of 50
  assert.equal(markupPrice(1000, 21, 0), 1210); // step 0 = no rounding
});

test('setting the default % reprices medicines that follow it, not custom, manual or without cost', async () => {
  const s = await startServer();
  try {
    // Without a default %, prices are typed by hand as before.
    const follows = await s.admin('POST', '/api/medicines', { name: 'بنادول', sell_price: 1100, cost_price: 1000 });
    const custom = await s.admin('POST', '/api/medicines', { name: 'فلاجيل', cost_price: 1000, price_mode: 'custom', markup_percent: 40 });
    const manual = await s.admin('POST', '/api/medicines', { name: 'أنسولين', sell_price: 5000, cost_price: 1000, price_mode: 'manual' });
    const noCost = await s.admin('POST', '/api/medicines', { name: 'شاش', sell_price: 300 });
    assert.equal(follows.sell_price, 1100);
    assert.equal(custom.sell_price, 1400);

    const preview = await s.admin('GET', '/api/pricing/markup/preview?percent=25');
    assert.deepEqual([preview.changed, preview.following, preview.no_cost, preview.own_percent, preview.manual], [1, 2, 1, 1, 1]);
    assert.deepEqual([preview.changes[0].name, preview.changes[0].old_sell_price, preview.changes[0].sell_price], ['بنادول', 1100, 1250]);

    assert.equal((await s.admin('PUT', '/api/pricing/markup', { percent: 25 })).changed, 1);
    const price = async (m) => (await s.admin('GET', `/api/medicines/${m.id}`)).sell_price;
    assert.deepEqual([await price(follows), await price(custom), await price(manual), await price(noCost)], [1250, 1400, 5000, 300]);
    const history = (await s.admin('GET', `/api/medicines/${follows.id}`)).price_history;
    assert.deepEqual([history[0].old_price, history[0].new_price], [1100, 1250]);

    // Turning it off leaves the prices as they are.
    assert.equal((await s.admin('PUT', '/api/pricing/markup', { percent: '' })).changed, 0);
    assert.equal(await price(follows), 1250);
    assert.equal((await s.admin('GET', '/api/settings')).default_markup_percent, '');
  } finally {
    s.close();
  }
});

test('with a default %, a new medicine is priced from its cost and the price sent is ignored', async () => {
  const s = await startServer();
  try {
    await s.admin('PUT', '/api/pricing/markup', { percent: 30 });
    const med = await s.admin('POST', '/api/medicines', { name: 'بروفين', cost_price: 2000, sell_price: 9999 });
    assert.equal(med.sell_price, 2600);
    // Box of 10: box price and strip price both come from the cost.
    const box = await s.admin('POST', '/api/medicines', { name: 'أموكسيل', pack_size: 10, pack_cost_price: 3000 });
    assert.deepEqual([box.pack_price, box.sell_price, box.cost_price], [3900, 390, 300]); // rounding is off in this file: the exact 390
    // No cost yet: the sale price must be typed.
    assert.equal((await s.call('admin', 'POST', '/api/medicines', { name: 'كريم' })).status, 400);
    // Priced by hand: the typed price is kept.
    const manual = await s.admin('POST', '/api/medicines', { name: 'مرهم', cost_price: 2000, sell_price: 2100, price_mode: 'manual' });
    assert.equal(manual.sell_price, 2100);
    // Switching it back to the default % reprices it on save.
    const back = await s.admin('PUT', `/api/medicines/${manual.id}`, { name: 'مرهم', cost_price: 2000, sell_price: 2100, price_mode: 'default' });
    assert.deepEqual([back.sell_price, back.price_manual, back.markup_percent], [2600, 0, null]);
    assert.equal((await s.call('admin', 'PUT', `/api/medicines/${med.id}`, { name: 'x', price_mode: 'custom' })).status, 400);
  } finally {
    s.close();
  }
});

test('receiving a purchase order at a new cost recalculates the sale price', async () => {
  const s = await startServer();
  try {
    await s.admin('PUT', '/api/pricing/markup', { percent: 25 });
    const med = await s.admin('POST', '/api/medicines', { name: 'أوجمنتين', pack_size: 2, pack_cost_price: 2000 });
    assert.deepEqual([med.pack_price, med.sell_price], [2500, 1250]);
    const sup = await s.admin('POST', '/api/suppliers', { name: 'مورد' });
    const po = await s.admin('POST', '/api/purchase-orders', { supplier_id: sup.id, items: [{ medicine_id: med.id, quantity: 5, cost_price: 2400 }] });
    await s.admin('POST', `/api/purchase-orders/${po.id}/receive`, {
      items: [{ medicine_id: med.id, quantity: 5, cost_price: 2400, expiry_date: v.today(300) }],
    });
    const after = await s.admin('GET', `/api/medicines/${med.id}`);
    assert.deepEqual([after.cost_price, after.pack_price, after.sell_price], [1200, 3000, 1500]);

    // Stock added by hand at a new cost too.
    const own = await s.admin('POST', '/api/medicines', { name: 'زنك', cost_price: 1000, price_mode: 'custom', markup_percent: 50 });
    const added = await s.admin('POST', `/api/medicines/${own.id}/batches`, { quantity: 10, cost_price: 1200, expiry_date: v.today(300) });
    assert.equal(added.sell_price, 1800);
  } finally {
    s.close();
  }
});

test('a spreadsheet row without a sale price is priced from its cost', async () => {
  const s = await startServer();
  try {
    await s.admin('PUT', '/api/pricing/markup', { percent: 20 });
    await s.admin('POST', '/api/medicines/import', { rows: [
      { name: 'سيتامول', cost_price: 500 },
      { name: 'فيتامين', cost_price: 500, sell_price: 800 },
    ] });
    const list = await s.admin('GET', '/api/medicines');
    const byName = Object.fromEntries(list.map((m) => [m.name, m.sell_price]));
    assert.deepEqual(byName, { سيتامول: 600, فيتامين: 800 });
  } finally {
    s.close();
  }
});

test('pharmacists cannot see or change the percentages', async () => {
  const s = await startServer();
  try {
    await s.admin('PUT', '/api/pricing/markup', { percent: 25 });
    const med = await s.admin('POST', '/api/medicines', { name: 'بنادول', cost_price: 1000, price_mode: 'custom', markup_percent: 40 });
    assert.equal((await s.call('ph', 'PUT', '/api/pricing/markup', { percent: 99 })).status, 403);
    assert.equal((await s.call('ph', 'GET', '/api/pricing/markup/preview?percent=10')).status, 403);
    assert.equal('default_markup_percent' in (await s.call('ph', 'GET', '/api/settings')).data, false);
    const seen = (await s.call('ph', 'GET', `/api/medicines/${med.id}`)).data;
    assert.equal('markup_percent' in seen, false);
    assert.equal('cost_price' in seen, false);
    // The settings form cannot set the percentage without repricing.
    await s.admin('PUT', '/api/settings', { default_markup_percent: '90' });
    assert.equal((await s.admin('GET', '/api/settings')).default_markup_percent, '25');
    assert.equal((await s.call('admin', 'PUT', '/api/pricing/markup', { percent: 5000 })).status, 400);
  } finally {
    s.close();
  }
});

test('undoing a percentage change puts the prices and the percentage back, skipping prices changed since', async () => {
  const s = await startServer();
  try {
    await s.admin('PUT', '/api/pricing/markup', { percent: 20 });
    const a = await s.admin('POST', '/api/medicines', { name: 'أ', cost_price: 1000 });
    const b = await s.admin('POST', '/api/medicines', { name: 'ب', pack_size: 2, pack_cost_price: 2000 });
    const c = await s.admin('POST', '/api/medicines', { name: 'ج', cost_price: 1000 });
    assert.deepEqual([a.sell_price, b.pack_price, b.sell_price], [1200, 2400, 1200]);

    const r = await s.admin('PUT', '/api/pricing/markup', { percent: 50 });
    assert.equal(r.changed, 3);
    // Changed by hand after the percentage change: undo leaves it alone.
    await s.admin('PUT', `/api/medicines/${c.id}/price`, { sell_price: 1700 });

    const batches = await s.admin('GET', '/api/pricing/batches');
    assert.deepEqual([batches[0].id, batches[0].old_percent, batches[0].new_percent, batches[0].changed], [r.batch_id, 20, 50, 3]);

    const undo = await s.admin('POST', `/api/pricing/batches/${r.batch_id}/undo`);
    assert.deepEqual([undo.restored, undo.skipped, undo.percent_restored, undo.percent], [2, 1, true, 20]);
    const get = (m) => s.admin('GET', `/api/medicines/${m.id}`);
    const [a2, b2, c2] = [await get(a), await get(b), await get(c)];
    assert.deepEqual([a2.sell_price, b2.pack_price, b2.sell_price, c2.sell_price], [1200, 2400, 1200, 1700]);
    assert.deepEqual([a2.price_history[0].old_price, a2.price_history[0].new_price], [1500, 1200]);

    // Only once.
    assert.equal((await s.call('admin', 'POST', `/api/pricing/batches/${r.batch_id}/undo`)).status, 400);
    assert.ok((await s.admin('GET', '/api/pricing/batches'))[0].undone_at);
    assert.equal((await s.call('ph', 'POST', `/api/pricing/batches/${r.batch_id}/undo`)).status, 403);
  } finally {
    s.close();
  }
});

test('undo the last price change of one medicine', async () => {
  const s = await startServer();
  try {
    const m = await s.admin('POST', '/api/medicines', { name: 'بنادول', sell_price: 1000 });
    assert.equal((await s.call('admin', 'POST', `/api/medicines/${m.id}/price/undo`)).status, 400); // no change yet
    await s.admin('PUT', `/api/medicines/${m.id}/price`, { sell_price: 1300 });
    const back = await s.admin('POST', `/api/medicines/${m.id}/price/undo`);
    assert.equal(back.sell_price, 1000);
    const box = await s.admin('POST', '/api/medicines', { name: 'أموكسيل', pack_size: 10, pack_price: 5000 });
    await s.admin('PUT', `/api/medicines/${box.id}/price`, { pack_price: 6000 });
    const boxBack = await s.admin('POST', `/api/medicines/${box.id}/price/undo`);
    assert.deepEqual([boxBack.pack_price, boxBack.sell_price], [5000, 500]);
    assert.equal((await s.call('ph', 'POST', `/api/medicines/${m.id}/price/undo`)).status, 403);
  } finally {
    s.close();
  }
});
