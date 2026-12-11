'use strict';
// Cash for Bankak: a customer takes cash from the drawer and transfers the same amount by Bankak, on its own
// or together with a sale paid by Bankak (one transfer for both).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

let server, call, med;

test.before(async () => {
  const db = openDatabase(':memory:');
  server = http.createServer(createApp({ db, config: {} }));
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
  med = (await call('admin', 'POST', '/api/medicines', {
    name: 'بنادول', sell_price: 7000, cost_price: 5000, initial_quantity: 10, expiry_date: v.today(400),
  })).data;
});
test.after(() => server.close());

const expectedCash = async () => (await call('admin', 'GET', '/api/shifts/current')).data.summary.expected_cash;
const transfers = async () => (await call('admin', 'GET', '/api/bank-transfers')).data.rows;
const exchanges = async () => (await call('admin', 'GET', '/api/cash-exchanges')).data;
const sell = (body) => call('ph', 'POST', '/api/sales', {
  items: [{ medicine_id: med.id, quantity: 1, unit_price: 7000, list_price: 7000 }], ...body,
});

test('cash for Bankak needs an open shift and the last 4 digits', async () => {
  assert.equal((await call('ph', 'POST', '/api/cash-exchanges', { amount: 5000, bank_ref: '1111' })).status, 409);
  await call('ph', 'POST', '/api/shifts/open', { opening_cash: 50000 });
  assert.equal((await call('ph', 'POST', '/api/cash-exchanges', { amount: 5000 })).status, 400);
  assert.equal((await call('ph', 'POST', '/api/cash-exchanges', { amount: 0, bank_ref: '1111' })).status, 400);
});

test('on its own: the cash leaves the drawer and the transfer is listed for matching', async () => {
  const r = await call('ph', 'POST', '/api/cash-exchanges', { amount: 5000, bank_ref: '1111' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(await expectedCash(), 45000);
  const row = (await transfers()).find((t) => t.kind === 'exchange');
  assert.deepEqual([row.key, row.amount, row.bank_ref, row.sale_id], [`x${r.data.id}`, 5000, '1111', null]);
});

test('with a sale: one Bankak transfer pays the medicines and the cash', async () => {
  const r = await sell({ payment_method: 'bank', bank_ref: '2222', cash_out: 10000 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.cash_out, 10000);
  assert.equal(r.data.payment_method, 'bank');
  assert.equal(await expectedCash(), 35000); // a Bankak sale brings no cash; the 10,000 went out
  const row = (await transfers()).find((t) => t.sale_id === r.data.id);
  assert.deepEqual([row.amount, row.sale_amount, row.cash_out, row.kind], [17000, 7000, 10000, 'sale']);
  const list = await exchanges();
  assert.deepEqual([list.summary.count, list.summary.total, list.summary.with_sale], [2, 15000, 1]);
});

test('finance report: cash for Bankak moves money from the cash line to the Bankak line', async () => {
  const cf = (await call('admin', 'GET', '/api/reports/finance')).data.cash_flow;
  const net = (m) => cf.receipts.find((r) => r.method === m)?.net;
  // So far: 5,000 alone and 10,000 with a 7,000 Bankak sale. No cash sales.
  assert.deepEqual([cf.cash_exchanged, net('cash'), net('bank'), cf.money_in], [15000, -15000, 22000, 7000]);
});

test('with a sale it must be paid fully by Bankak, with the digits', async () => {
  assert.equal((await sell({ payment_method: 'cash', cash_out: 1000 })).status, 400);
  assert.equal((await sell({ payment_method: 'split', bank_amount: 3000, cash_out: 1000 })).status, 400);
  assert.equal((await sell({ payment_method: 'bank', cash_out: 1000 })).status, 400);
  assert.equal(await expectedCash(), 35000, 'nothing was recorded');
});

test('matching and correcting the digits on the Bankak page', async () => {
  const rows = await transfers();
  const alone = rows.find((t) => t.kind === 'exchange');
  const withSale = rows.find((t) => t.cash_out > 0 && t.kind === 'sale');
  assert.equal((await call('admin', 'POST', `/api/bank-transfers/${alone.key}/match`, { matched: true })).status, 200);
  assert.equal((await call('admin', 'POST', `/api/bank-transfers/${withSale.key}/match`, { matched: true })).status, 200);
  assert.equal((await exchanges()).summary.unmatched_count, 0);

  // The digits are how the transfer is found: they can be corrected, not removed.
  assert.equal((await call('admin', 'PUT', `/api/bank-transfers/${alone.key}`, { bank_ref: '' })).status, 400);
  assert.equal((await call('admin', 'PUT', `/api/bank-transfers/${withSale.key}`, { bank_ref: '' })).status, 400);
  assert.equal((await call('admin', 'PUT', `/api/bank-transfers/${withSale.key}`, { bank_ref: '3333' })).status, 200);
  assert.equal((await exchanges()).rows.find((x) => x.sale_id).bank_ref, '3333');
});

test('cash with a sale can be undone from the invoice; the sale stays as it is', async () => {
  const r = await sell({ payment_method: 'bank', bank_ref: '4444', cash_out: 2000 });
  assert.equal(await expectedCash(), 33000);
  const sale = (await call('admin', 'GET', `/api/sales/${r.data.id}`)).data;
  assert.equal(sale.cash_exchanges.length, 1);
  assert.equal(sale.cash_exchanges[0].shift_closed_at, null);
  assert.equal((await call('admin', 'DELETE', `/api/cash-exchanges/${sale.cash_exchanges[0].id}`)).status, 200);
  const after = (await call('admin', 'GET', `/api/sales/${r.data.id}`)).data;
  assert.deepEqual([after.cash_out, after.cash_exchanges.length, after.status, after.paid], [0, 0, 'completed', 7000]);
  assert.equal(await expectedCash(), 35000);
});

test('only the admin sees the list and deletes, and only while the shift is open', async () => {
  assert.equal((await call('ph', 'GET', '/api/cash-exchanges')).status, 403);
  const [latest, first] = (await exchanges()).rows;
  assert.equal((await call('ph', 'DELETE', `/api/cash-exchanges/${first.id}`)).status, 403);
  assert.equal((await call('admin', 'DELETE', `/api/cash-exchanges/${first.id}`)).status, 200);
  assert.equal(await expectedCash(), 40000); // the 5,000 is back in the expected drawer

  const close = await call('admin', 'POST', '/api/shifts/close', { counted_cash: 40000 });
  assert.equal(close.status, 200, JSON.stringify(close.data));
  assert.equal((await call('admin', 'DELETE', `/api/cash-exchanges/${latest.id}`)).status, 400);
});
