'use strict';
// The offline price list: an admin downloads one HTML file with sale prices only, to search without the PC.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const vm = require('node:vm');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

test('price catalog: admin only, sale prices only, safe to open', async () => {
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
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: ct.includes('json') ? await res.json() : await res.text() };
  }
  try {
    await call('admin', 'POST', '/api/login', { username: 'admin', password: 'admin123' });
    await call('admin', 'POST', '/api/me/password', { current_password: 'admin123', new_password: 'secret1' });
    await call('admin', 'POST', '/api/users', { username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123' });
    await call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' });
    await call('ph', 'POST', '/api/me/password', { current_password: 'pharm123', new_password: 'pharm456' });

    await call('admin', 'POST', '/api/medicines', {
      name: 'أوجمنتين', generic_name: 'Amoxicillin', barcode: '6221234567890', pack_size: 2, pack_price: 3000,
      pack_cost_price: 1777, initial_quantity: 20, expiry_date: v.today(200),
    });
    await call('admin', 'POST', '/api/medicines', { name: 'Evil </script><img src=x onerror=alert(1)> $&', sell_price: 500, cost_price: 1333 });
    const gone = (await call('admin', 'POST', '/api/medicines', { name: 'صنف موقوف', sell_price: 900 })).data;
    await call('admin', 'DELETE', `/api/medicines/${gone.id}`);

    assert.equal((await call('ph', 'GET', '/api/medicines/price-catalog')).status, 403);
    assert.equal((await call('anon', 'GET', '/api/medicines/price-catalog')).status, 401);

    const r = await call('admin', 'GET', '/api/medicines/price-catalog');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.match(r.headers.get('content-disposition'), /attachment; filename="price-catalog-\d{4}-\d{2}-\d{2}\.html"/);
    const page = r.data;
    // Fully offline: no external scripts, styles or requests.
    assert.doesNotMatch(page, /<(script|link)[^>]+(src|href)=/i);
    // The name cannot break out of the data block.
    assert.equal(page.split('</script>').length - 1, 2);

    const json = page.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)[1];
    const data = JSON.parse(json);
    const names = data.items.map((x) => x[0]);
    assert.ok(names.includes('أوجمنتين'));
    assert.ok(names.some((n) => n.startsWith('Evil </script>') && n.endsWith('$&')));
    assert.ok(!names.includes('صنف موقوف'), 'inactive medicines are left out');
    const aug = data.items.find((x) => x[0] === 'أوجمنتين');
    assert.deepEqual(aug.slice(1, 6), ['Amoxicillin', '6221234567890', 1500, 2, 3000]);
    // No purchase price anywhere in the file.
    assert.doesNotMatch(page, /1777|888\.5|1333|cost/);

    // The page script itself runs without errors.
    const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
    assert.doesNotThrow(() => new vm.Script(script));
  } finally {
    server.close();
  }
});
