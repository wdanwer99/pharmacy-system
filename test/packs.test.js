'use strict';
// Medicines sold by the box or by the strip: prices, stock in strips, purchases in boxes, turning a
// medicine counted in boxes into one with strips.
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
  let cookie = '';
  async function call(method, url, body) {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    return { status: res.status, data: await res.json() };
  }
  await call('POST', '/api/login', { username: 'admin', password: 'admin123' });
  await call('POST', '/api/me/password', { current_password: 'admin123', new_password: 'secret1' });
  await call('POST', '/api/shifts/open', { opening_cash: 0 });
  return { db, call, close: () => server.close() };
}

const ok = (res) => {
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
};

test('box of 10 strips: strip price defaults to box ÷ 10, stock in strips, sell boxes and strips together', async () => {
  const s = await startServer();
  try {
    const med = ok(await s.call('POST', '/api/medicines', {
      name: 'أموكسيل', pack_size: 10, pack_price: 5000, pack_cost_price: 3000,
      initial_quantity: 30, expiry_date: v.today(200),
    }));
    assert.deepEqual([med.pack_size, med.pack_price, med.sell_price, med.cost_price, med.unit, med.stock], [10, 5000, 500, 300, 'شريط', 30]);

    // The strip price can be set apart from the box price.
    const priced = ok(await s.call('PUT', `/api/medicines/${med.id}/price`, { sell_price: 600 }));
    assert.deepEqual([priced.pack_price, priced.sell_price], [5000, 600]);

    // 2 boxes + 3 strips in one sale = 23 strips.
    const sale = ok(await s.call('POST', '/api/sales', {
      items: [
        { medicine_id: med.id, quantity: 2, pack: true, list_price: 5000 },
        { medicine_id: med.id, quantity: 3, list_price: 600 },
      ],
      payment_method: 'cash',
    }));
    assert.equal(sale.total, 2 * 5000 + 3 * 600);
    assert.equal(sale.cost_total, 23 * 300);
    const box = sale.items.find((i) => i.pack_size === 10);
    const strip = sale.items.find((i) => i.pack_size === 1);
    assert.deepEqual([box.quantity, box.unit_price, box.line_total], [20, 5000, 10000]);
    assert.deepEqual([strip.quantity, strip.unit_price, strip.line_total], [3, 600, 1800]);
    assert.equal(ok(await s.call('GET', `/api/medicines/${med.id}`)).stock, 7);

    // 7 strips left: a whole box is not available, and the message says how many strips are.
    const noBox = await s.call('POST', '/api/sales', { items: [{ medicine_id: med.id, quantity: 1, pack: true }] });
    assert.equal(noBox.status, 409);
    assert.match(noBox.data.error, /7/);

    // A stale box price is refused like a stale strip price.
    ok(await s.call('PUT', `/api/medicines/${med.id}/price`, { pack_price: 5500 }));
    const stale = await s.call('POST', '/api/sales', { items: [{ medicine_id: med.id, quantity: 1, list_price: 5000, pack: true }] });
    assert.equal(stale.status, 409);
    assert.deepEqual(stale.data.details[0], { medicine_id: med.id, name: 'أموكسيل', pack: true, old_price: 5000, new_price: 5500 });

    // Returning the invoice puts the 23 strips back.
    ok(await s.call('POST', `/api/sales/${sale.id}/return`, { reason: 'test' }));
    assert.equal(ok(await s.call('GET', `/api/medicines/${med.id}`)).stock, 30);

    // Price history keeps box and strip prices.
    const history = ok(await s.call('GET', `/api/medicines/${med.id}`)).price_history;
    assert.deepEqual(history.map((h) => [h.old_pack_price, h.new_pack_price, h.old_price, h.new_price]), [
      [5000, 5500, 600, 600], // strip price was set by hand, so a new box price leaves it alone
      [5000, 5000, 500, 600],
    ]);
  } finally {
    s.close();
  }
});

test('a new box price moves a strip price that was box ÷ strips', async () => {
  const s = await startServer();
  try {
    const med = ok(await s.call('POST', '/api/medicines', { name: 'فلاجيل', pack_size: 4, pack_price: 2000 }));
    assert.equal(med.sell_price, 500);
    const res = ok(await s.call('PUT', `/api/medicines/${med.id}/price`, { pack_price: 2400 }));
    assert.deepEqual([res.pack_price, res.sell_price], [2400, 600]);
    // A medicine without boxes cannot be sold by the box.
    const plain = ok(await s.call('POST', '/api/medicines', { name: 'شراب', sell_price: 900, initial_quantity: 5, expiry_date: v.today(100) }));
    const bad = await s.call('POST', '/api/sales', { items: [{ medicine_id: plain.id, quantity: 1, pack: true }] });
    assert.equal(bad.status, 400);
  } finally {
    s.close();
  }
});

test('purchase order lines are boxes: received as strips at the price per strip', async () => {
  const s = await startServer();
  try {
    const med = ok(await s.call('POST', '/api/medicines', { name: 'بروفين', pack_size: 3, pack_price: 1500 }));
    const sup = ok(await s.call('POST', '/api/suppliers', { name: 'مورد' }));
    const po = ok(await s.call('POST', '/api/purchase-orders', {
      supplier_id: sup.id, items: [{ medicine_id: med.id, quantity: 4, cost_price: 900 }],
    }));
    assert.equal(po.total, 3600);
    assert.equal(po.items[0].pack_size, 3);
    ok(await s.call('POST', `/api/purchase-orders/${po.id}/receive`, {
      items: [{ medicine_id: med.id, quantity: 4, cost_price: 900, expiry_date: v.today(300) }],
    }));
    const after = ok(await s.call('GET', `/api/medicines/${med.id}`));
    assert.equal(after.stock, 12);
    assert.equal(after.cost_price, 300);
    assert.equal(after.batches[0].cost_price, 300);
  } finally {
    s.close();
  }
});

test('giving boxes to a medicine counted in boxes turns its stock and old invoices into strips', async () => {
  const s = await startServer();
  try {
    const med = ok(await s.call('POST', '/api/medicines', {
      name: 'كتافلام', unit: 'علبة', sell_price: 2000, cost_price: 1200, min_stock: 2, initial_quantity: 5, expiry_date: v.today(200),
    }));
    const sale = ok(await s.call('POST', '/api/sales', { items: [{ medicine_id: med.id, quantity: 2 }] }));
    assert.equal(ok(await s.call('GET', `/api/medicines/${med.id}`)).stock, 3);

    const updated = ok(await s.call('PUT', `/api/medicines/${med.id}`, {
      ...med, unit: 'شريط', pack_size: 10, pack_price: 2000, sell_price: '', pack_cost_price: 1200, min_stock: 20, convert_stock: true,
    }));
    assert.deepEqual(
      [updated.stock, updated.sell_price, updated.pack_price, updated.cost_price, updated.min_stock],
      [30, 200, 2000, 120, 20]
    );
    // The old invoice now reads 2 boxes (20 strips) at the box price, and returns 20 strips.
    const old = ok(await s.call('GET', `/api/sales/${sale.id}`)).items[0];
    assert.deepEqual([old.quantity, old.pack_size, old.unit_price, old.line_total], [20, 10, 2000, 4000]);
    ok(await s.call('POST', `/api/sales/${sale.id}/return`, { reason: 'test' }));
    const back = ok(await s.call('GET', `/api/medicines/${med.id}`));
    assert.equal(back.stock, 50);
    assert.equal(back.batches[0].cost_price, 120);
    // Same box price as before (2000 a box = 200 a strip): no price change is logged.
    assert.equal(back.price_history.length, 0);

    // Without convert_stock the stock was already strips and stays as it is.
    const strips = ok(await s.call('POST', '/api/medicines', { name: 'شرائط', sell_price: 100, initial_quantity: 7, expiry_date: v.today(200) }));
    const kept = ok(await s.call('PUT', `/api/medicines/${strips.id}`, { ...strips, pack_size: 5, pack_price: 450, convert_stock: false }));
    assert.deepEqual([kept.stock, kept.sell_price, kept.pack_price], [7, 100, 450]);
  } finally {
    s.close();
  }
});

test('import: rows with boxes are per box (price, cost, quantity, minimum); unit_price is the strip price', async () => {
  const s = await startServer();
  try {
    const res = ok(await s.call('POST', '/api/medicines/import', {
      rows: [
        { name: 'أ', pack_size: '10', sell_price: '3000', cost_price: '2000', quantity: '4', min_stock: '1', expiry_date: v.today(100) },
        { name: 'ب', pack_size: '2', sell_price: '1000', unit_price: '550' },
        { name: 'ج', sell_price: '700', quantity: '6', expiry_date: v.today(100) },
      ],
    }));
    assert.deepEqual([res.created, res.converted], [3, undefined]);
    const all = ok(await s.call('GET', '/api/medicines?limit=10'));
    const by = Object.fromEntries(all.map((m) => [m.name, m]));
    assert.deepEqual([by['أ'].stock, by['أ'].sell_price, by['أ'].pack_price, by['أ'].cost_price, by['أ'].min_stock], [40, 300, 3000, 200, 10]);
    assert.deepEqual([by['ب'].sell_price, by['ب'].pack_price], [550, 1000]);

    // Giving "ج" (6 in stock, no boxes) 3 strips per box treats its stock as boxes. Empty prices are kept.
    const again = ok(await s.call('POST', '/api/medicines/import', { rows: [{ name: 'ج', pack_size: '3' }] }));
    assert.equal(again.converted, 1);
    const c = ok(await s.call('GET', `/api/medicines/${by['ج'].id}`));
    assert.deepEqual([c.stock, c.pack_size, c.pack_price, c.sell_price], [18, 3, 700, 233.33]);
  } finally {
    s.close();
  }
});

test('split many boxed medicines into strips at once: stock, prices, old invoices; all or nothing', async () => {
  const s = await startServer();
  try {
    const a = ok(await s.call('POST', '/api/medicines', {
      name: 'علبة أ', unit: 'علبة', sell_price: 3000, cost_price: 2000, min_stock: 1, initial_quantity: 4, expiry_date: v.today(200),
    }));
    const b = ok(await s.call('POST', '/api/medicines', {
      name: 'كرتونة ب', unit: 'كرتونة', form: 'أكياس', sell_price: 1000, initial_quantity: 2, expiry_date: v.today(200),
    }));
    const sale = ok(await s.call('POST', '/api/sales', { items: [{ medicine_id: a.id, quantity: 1 }] }));

    // One bad row stops the whole request and nothing changes.
    const badReq = await s.call('POST', '/api/medicines/split', { items: [{ id: a.id, pack_size: 10 }, { id: b.id, pack_size: 1 }] });
    assert.equal(badReq.status, 400);
    assert.equal(badReq.data.details[0].name, 'كرتونة ب');
    assert.equal(ok(await s.call('GET', `/api/medicines/${a.id}`)).pack_size, 1);

    const res = ok(await s.call('POST', '/api/medicines/split', {
      items: [{ id: a.id, pack_size: 10 }, { id: b.id, pack_size: 4, unit: 'كيس', sell_price: 300 }],
    }));
    assert.equal(res.split, 2);
    const A = ok(await s.call('GET', `/api/medicines/${a.id}`));
    assert.deepEqual([A.stock, A.pack_size, A.pack_price, A.sell_price, A.cost_price, A.min_stock, A.unit], [30, 10, 3000, 300, 200, 10, 'شريط']);
    assert.equal(A.price_history.length, 0); // same box price, strip = box ÷ 10
    const B = ok(await s.call('GET', `/api/medicines/${b.id}`));
    assert.deepEqual([B.stock, B.pack_price, B.sell_price, B.unit], [8, 1000, 300, 'كيس']);
    assert.equal(B.price_history.length, 1); // strip price set by hand

    // The old invoice reads 1 box (10 strips); now sell 1 box + 2 strips.
    assert.deepEqual(
      (({ quantity, pack_size, unit_price }) => [quantity, pack_size, unit_price])(ok(await s.call('GET', `/api/sales/${sale.id}`)).items[0]),
      [10, 10, 3000]
    );
    ok(await s.call('POST', '/api/sales', {
      items: [{ medicine_id: a.id, quantity: 1, pack: true }, { medicine_id: a.id, quantity: 2 }],
    }));
    assert.equal(ok(await s.call('GET', `/api/medicines/${a.id}`)).stock, 18);

    // Already split: refused.
    const again = await s.call('POST', '/api/medicines/split', { items: [{ id: a.id, pack_size: 5 }] });
    assert.equal(again.status, 400);
  } finally {
    s.close();
  }
});
