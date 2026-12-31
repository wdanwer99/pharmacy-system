'use strict';
// Manual customer debts (دين يدوي): owed without an invoice, counted in balances, the drawer and the reports.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

let server, call;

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
});

test.after(() => server.close());

const get = async (url) => (await call('admin', 'GET', url)).data;
const expectedCash = async () => (await get('/api/shifts/current')).summary.expected_cash;
const newCustomer = async (name) => (await call('admin', 'POST', '/api/customers', { name })).data.id;
const lend = (id, body, who = 'admin') => call(who, 'POST', `/api/customers/${id}/debts`, body);
const pay = (id, body, who = 'ph') => call(who, 'POST', `/api/customers/${id}/debt-payments`, body);
const period = () => `?from=${v.today()}&to=${v.today()}`;
let ali;

test('an old balance: admin only, any past date, no shift and no sale', async () => {
  ali = await newCustomer('علي');
  assert.equal((await lend(ali, { method: 'none', amount: 5000 }, 'ph')).status, 403);
  for (const amount of [0, -5, '']) assert.equal((await lend(ali, { method: 'none', amount })).status, 400);
  assert.equal((await lend(ali, { method: 'bank', amount: 5 })).status, 400);
  assert.equal((await lend(ali, { method: 'none', amount: 5, entry_date: v.today(1) })).status, 400);
  assert.equal((await lend(9999, { method: 'none', amount: 5 })).status, 404);
  const r = await lend(ali, { method: 'none', amount: 5000, entry_date: v.today(-40), note: 'دفتر' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = await get('/api/customers/' + ali);
  assert.deepEqual([c.balance, c.manual_balance, c.debts[0].entry_date, c.sales.length], [5000, 5000, v.today(-40), 0]);
  assert.equal((await get('/api/customers')).find((x) => x.id === ali).balance, 5000);
  const dash = await get('/api/dashboard');
  assert.deepEqual([dash.receivables, dash.today.revenue, dash.today.profit], [5000, 0, 0]);
});

test('cash lent leaves the drawer; a cash payment comes back into it', async () => {
  assert.equal((await lend(ali, { method: 'drawer', amount: 3000 })).status, 409);
  assert.equal((await pay(ali, { method: 'cash', amount: 1000 })).status, 409);
  await call('ph', 'POST', '/api/shifts/open', { opening_cash: 10000 });
  assert.equal((await lend(ali, { method: 'drawer', amount: 3000 })).status, 200);
  assert.equal(await expectedCash(), 7000);
  assert.equal((await pay(ali, { method: 'cash', amount: 8001 })).status, 400, 'more than is owed');
  assert.equal((await pay(ali, { method: 'cash', amount: 1000 })).data.manual_balance, 7000);
  assert.equal(await expectedCash(), 8000);
});

test('a Bankak payment is listed with the transfers and can be corrected and matched', async () => {
  assert.equal((await pay(ali, { method: 'bank', amount: 2000, bank_ref: '4821' })).data.manual_balance, 5000);
  assert.equal(await expectedCash(), 8000);
  const row = (await get('/api/bank-transfers' + period())).rows[0];
  assert.deepEqual([row.kind, row.amount, row.customer_name, row.bank_ref], ['debt', 2000, 'علي', '4821']);
  assert.equal((await call('admin', 'PUT', '/api/bank-transfers/' + row.key, { bank_ref: '7390' })).status, 200);
  assert.equal((await call('admin', 'POST', `/api/bank-transfers/${row.key}/match`, { matched: true })).status, 200);
  const after = (await get('/api/bank-transfers' + period())).rows[0];
  assert.ok(after.bank_ref === '7390' && after.matched_at);
});

test('reports: money in, cash lent and receivables, with profit unchanged', async () => {
  const fin = await get('/api/reports/finance' + period());
  assert.deepEqual([fin.cash_flow.money_in, fin.cash_flow.customer_loans, fin.cash_flow.net], [3000, 3000, 0]);
  assert.deepEqual([fin.receivables, fin.profit.net_profit], [5000, 0]);
  const day = await get('/api/reports/daily');
  assert.deepEqual([day.now.receivables, day.customer_loans, day.debt_collected.count, day.debt_collected.total], [5000, 3000, 2, 3000]);
});

test('deleting: not below what was paid, not from a closed shift, and the customer is kept', async () => {
  const mona = await newCustomer('منى');
  await lend(mona, { method: 'none', amount: 500 });
  await pay(mona, { method: 'cash', amount: 500 });
  const idOf = async (kind) => (await get('/api/customers/' + mona)).debts.find((d) => d.kind === kind).id;
  const del = (id, who = 'admin') => call(who, 'DELETE', '/api/customer-debts/' + id, {});
  assert.equal((await del(await idOf('debt'), 'ph')).status, 403);
  assert.equal((await del(await idOf('debt'))).status, 400);
  assert.equal((await get('/api/customers/' + mona)).balance, 0, 'the refused delete changed nothing');
  assert.equal((await del(await idOf('payment'))).status, 200);
  assert.equal((await del(await idOf('debt'))).status, 200);
  assert.equal((await call('admin', 'DELETE', '/api/customers/' + ali, {})).status, 400);

  const shiftId = (await get('/api/shifts/current')).shift.id;
  await call('ph', 'POST', '/api/shifts/close', { counted_cash: 8000 });
  const shift = await get('/api/shifts/' + shiftId);
  assert.deepEqual([shift.shift.difference, shift.customer_debts.length], [0, 3]);
  const lent = (await get('/api/customers/' + ali)).debts.find((d) => d.method === 'drawer');
  assert.equal(lent.locked, true);
  assert.equal((await del(lent.id)).status, 400);
});
