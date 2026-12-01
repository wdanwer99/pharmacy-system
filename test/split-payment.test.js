'use strict';
// "بنكك + نقداً": part of a sale paid by Bankak transfer, the rest in cash.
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
  await call('POST', '/api/shifts/open', { opening_cash: 1000 });
  const med = (await call('POST', '/api/medicines', {
    name: 'بنادول', sell_price: 2500, initial_quantity: 20, expiry_date: v.today(200),
  })).data;
  return { call, med, close: () => server.close() };
}

test('split payment: Bankak part + cash part, change on the cash part, drawer counts only the cash', async () => {
  const s = await startServer();
  try {
    // 4 × 2500 = 10000: 6000 by Bankak, customer hands 5000 cash for the remaining 4000.
    const res = await s.call('POST', '/api/sales', {
      items: [{ medicine_id: s.med.id, quantity: 4 }], payment_method: 'split', bank_amount: 6000, bank_ref: '4821', paid: 5000,
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const sale = res.data;
    assert.deepEqual([sale.payment_method, sale.total, sale.paid, sale.change_due], ['split', 10000, 10000, 1000]);
    assert.deepEqual(
      sale.payments.map((p) => [p.method, p.amount, p.bank_ref]),
      [['bank', 6000, '4821'], ['cash', 4000, null]]
    );

    // Without a cash amount the cash part is exactly the rest.
    const exact = (await s.call('POST', '/api/sales', {
      items: [{ medicine_id: s.med.id, quantity: 1 }], payment_method: 'split', bank_amount: 1000,
    })).data;
    assert.deepEqual(exact.payments.map((p) => [p.method, p.amount]), [['bank', 1000], ['cash', 1500]]);
    assert.equal(exact.change_due, 0);

    const { summary } = (await s.call('GET', '/api/shifts/current')).data;
    assert.equal(summary.cash_received, 5500);
    assert.equal(summary.bank_received, 7000);
    assert.equal(summary.expected_cash, 1000 + 5500);

    // The Bankak part appears on the bank page like any Bankak payment.
    const bank = await s.call('GET', `/api/bank-transfers?from=${v.today()}&to=${v.today()}`);
    assert.equal(bank.status, 200, JSON.stringify(bank.data));
    assert.ok(JSON.stringify(bank.data).includes('"bank_ref":"4821"'));
    assert.equal(bank.data.summary.total, 7000);

    // Returning gives back each part the way it was paid: cash from the drawer, Bankak as a transfer.
    const back = (await s.call('POST', `/api/sales/${sale.id}/return`, { reason: 'test' })).data;
    assert.deepEqual(
      back.payments.filter((p) => p.amount < 0).map((p) => [p.method, p.amount]).sort(),
      [['bank', -6000], ['cash', -4000]]
    );
    const after = (await s.call('GET', '/api/shifts/current')).data.summary;
    assert.equal(after.expected_cash, 1000 + 1500);
  } finally {
    s.close();
  }
});

test('split payment: Bankak amount must be above 0 and below the total; cash must cover the rest', async () => {
  const s = await startServer();
  try {
    const sell = (body) => s.call('POST', '/api/sales', { items: [{ medicine_id: s.med.id, quantity: 2 }], payment_method: 'split', ...body });
    assert.equal((await sell({})).status, 400); // no Bankak amount
    assert.equal((await sell({ bank_amount: 0 })).status, 400);
    assert.equal((await sell({ bank_amount: 5000 })).status, 400); // the whole total: use "bank"
    assert.equal((await sell({ bank_amount: 2000, paid: 2999 })).status, 400); // 3000 cash due
    assert.equal((await sell({ bank_amount: 2000, bank_ref: '12' })).status, 400); // ref must be 4 digits
    assert.equal((await sell({ bank_amount: 2000, paid: 3000 })).status, 200);
  } finally {
    s.close();
  }
});
