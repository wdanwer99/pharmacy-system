'use strict';
// Every sale price is rounded UP to the step in the setting price_round_to (default 1,000): 1,200 -> 2,000.
// It applies to calculated (percentage) and typed prices, boxes and strips; prices saved before are rounded
// once at startup as one price batch that can be undone.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const { roundPrice } = require('../server/pricing');

async function startServer(db = openDatabase(':memory:')) {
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
  const admin = async (method, url, body) => {
    const res = await call('admin', method, url, body);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data;
  };
  return { db, call, admin, close: () => new Promise((r) => server.close(r)) };
}

test('roundPrice: always up to the next step; 0 stays 0; step 0 = off', () => {
  assert.equal(roundPrice(1200), 2000);
  assert.equal(roundPrice(1001), 2000);
  assert.equal(roundPrice(2000), 2000);
  assert.equal(roundPrice(2000.0000001), 2000); // float noise is not a new thousand
  assert.equal(roundPrice(1), 1000);
  assert.equal(roundPrice(0), 0);
  assert.equal(roundPrice(1200, 500), 1500);
  assert.equal(roundPrice(1234.5, 0), 1234.5);
});

test('percentage prices are rounded up, for boxes and strips', async () => {
  const s = await startServer();
  try {
    await s.admin('PUT', '/api/pricing/markup', { percent: 20 });
    const med = await s.admin('POST', '/api/medicines', { name: 'بنادول', cost_price: 1000 });
    assert.equal(med.sell_price, 2000); // 1,200 -> 2,000
    const box = await s.admin('POST', '/api/medicines', { name: 'أموكسيل', pack_size: 10, pack_cost_price: 10000 });
    assert.deepEqual([box.pack_price, box.sell_price], [12000, 2000]); // strip 1,200 -> 2,000
  } finally {
    await s.close();
  }
});

test('typed, quick-changed, imported and split prices are rounded up too', async () => {
  const s = await startServer();
  try {
    const m = await s.admin('POST', '/api/medicines', { name: 'فيتامين', sell_price: 1200 });
    assert.equal(m.sell_price, 2000);
    assert.equal((await s.admin('PUT', `/api/medicines/${m.id}/price`, { sell_price: 3100 })).sell_price, 4000);

    // A box price change moves a strip price that followed it.
    const box = await s.admin('POST', '/api/medicines', { name: 'شراب', pack_size: 10, pack_price: 10500 });
    assert.deepEqual([box.pack_price, box.sell_price], [11000, 2000]);
    const changed = await s.admin('PUT', `/api/medicines/${box.id}/price`, { pack_price: 25500 });
    assert.deepEqual([changed.pack_price, changed.sell_price], [26000, 3000]); // 2,600 -> 3,000

    await s.admin('POST', '/api/medicines/import', { rows: [{ name: 'مستورد', sell_price: 1300 }] });
    const imported = (await s.admin('GET', '/api/medicines?q=مستورد')).find((x) => x.name === 'مستورد');
    assert.equal(imported.sell_price, 2000);

    const single = await s.admin('POST', '/api/medicines', { name: 'كرتونة', sell_price: 9000 });
    await s.admin('POST', '/api/medicines/split', { items: [{ id: single.id, pack_size: 4 }] });
    const split = await s.admin('GET', `/api/medicines/${single.id}`);
    assert.deepEqual([split.pack_price, split.sell_price], [9000, 3000]); // 2,250 -> 3,000
  } finally {
    await s.close();
  }
});

test('the step is a setting: another step, or empty for no rounding', async () => {
  const s = await startServer();
  try {
    assert.equal((await s.admin('GET', '/api/settings')).price_round_to, '1000');
    await s.admin('PUT', '/api/settings', { price_round_to: '500' });
    assert.equal((await s.admin('POST', '/api/medicines', { name: 'أ', sell_price: 1200 })).sell_price, 1500);
    assert.equal((await s.admin('PUT', '/api/settings', { price_round_to: '' })).price_round_to, '');
    assert.equal((await s.admin('POST', '/api/medicines', { name: 'ب', sell_price: 1234 })).sell_price, 1234);
    assert.equal((await s.call('admin', 'PUT', '/api/settings', { price_round_to: 'abc' })).status, 400);
  } finally {
    await s.close();
  }
});

test('prices saved before are rounded once at startup, as one batch that can be undone', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pharm-round-')), 'old.db');
  // A database from before rounding: unrounded prices, schema version 2.
  const old = openDatabase(file);
  old.exec('PRAGMA user_version = 2');
  old.prepare("INSERT INTO medicines (name, sell_price, cost_price) VALUES ('قديم', 1200, 800)").run();
  old.prepare("INSERT INTO medicines (name, sell_price, cost_price, pack_size, pack_price) VALUES ('علبة', 350, 200, 10, 3500)").run();
  old.prepare("INSERT INTO medicines (name, sell_price, cost_price) VALUES ('مقرّب', 3000, 2000)").run();
  old.close();

  const backupDir = path.join(path.dirname(file), 'backups');
  const s = await startServer(openDatabase(file, { backupDir }));
  try {
    assert.equal(fs.readdirSync(backupDir).filter((f) => f.endsWith('-rounding.db')).length, 1, 'backup taken first');
    const byName = async () =>
      Object.fromEntries((await s.admin('GET', '/api/medicines?limit=50')).map((m) => [m.name, [m.sell_price, m.pack_price]]));
    assert.deepEqual(await byName(), { 'قديم': [2000, 0], 'علبة': [1000, 4000], 'مقرّب': [3000, 0] });

    const [batch] = await s.admin('GET', '/api/pricing/batches');
    assert.equal(batch.changed, 2); // the one already on a thousand is not counted
    assert.match(batch.note, /1000/);

    const undo = await s.admin('POST', `/api/pricing/batches/${batch.id}/undo`);
    assert.equal(undo.restored, 2);
    assert.deepEqual(await byName(), { 'قديم': [1200, 0], 'علبة': [350, 3500], 'مقرّب': [3000, 0] });
  } finally {
    await s.close();
    s.db.close();
  }

  // Only once: reopening does not round again.
  const again = openDatabase(file);
  assert.equal(again.prepare("SELECT sell_price FROM medicines WHERE name = 'قديم'").get().sell_price, 1200);
  again.close();
});
