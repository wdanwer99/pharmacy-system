'use strict';
// Owners' debts (مديونية): money an admin takes from the drawer or by Bankak, paid back later.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

let server, call, adminId, ownerId, pharmacistId;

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
  adminId = (await call('admin', 'POST', '/api/login', { username: 'admin', password: 'admin123' })).data.user?.id ?? 1;
  await call('admin', 'POST', '/api/me/password', { current_password: 'admin123', new_password: 'secret1' });
  ownerId = (await call('admin', 'POST', '/api/users', { username: 'owner', full_name: 'المالك', role: 'admin', password: 'owner123' })).data.id;
  pharmacistId = (await call('admin', 'POST', '/api/users', { username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123' })).data.id;
  await call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' });
  await call('ph', 'POST', '/api/me/password', { current_password: 'pharm123', new_password: 'pharm456' });
});
test.after(() => server.close());

const expectedCash = async () => (await call('admin', 'GET', '/api/shifts/current')).data.summary.expected_cash;
const list = async (q = '') => (await call('admin', 'GET', '/api/owner-debts' + q)).data;
const balance = async (id) => (await list()).owners.find((o) => o.id === id).balance;
const add = (body) => call('admin', 'POST', '/api/owner-debts', body);

test('admins only, and only an admin can owe', async () => {
  assert.equal((await call('ph', 'GET', '/api/owner-debts')).status, 403);
  assert.equal((await call('ph', 'POST', '/api/owner-debts', { owner_id: ownerId, kind: 'withdrawal', method: 'bank', amount: 1 })).status, 403);
  const r = await add({ owner_id: pharmacistId, kind: 'withdrawal', method: 'bank', amount: 1000 });
  assert.equal(r.status, 400);
  const owners = (await list()).owners.map((o) => o.id);
  assert.ok(owners.includes(ownerId) && owners.includes(adminId) && !owners.includes(pharmacistId));
});

test('from the drawer: needs an open shift and leaves the expected cash', async () => {
  assert.equal((await add({ owner_id: ownerId, kind: 'withdrawal', method: 'drawer', amount: 5000 })).status, 409);
  await call('ph', 'POST', '/api/shifts/open', { opening_cash: 100000 });
  const r = await add({ owner_id: ownerId, kind: 'withdrawal', method: 'drawer', amount: 30000, note: 'للبيت' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.balance, 30000);
  assert.equal(r.data.entry_date, v.today());
  assert.ok(r.data.shift_id);
  assert.equal(await expectedCash(), 70000);
  // Paid back in cash: into the drawer.
  const back = await add({ owner_id: ownerId, kind: 'repayment', method: 'drawer', amount: 10000 });
  assert.equal(back.data.balance, 20000);
  assert.equal(await expectedCash(), 80000);
});

test('by Bankak: any past date, no shift needed, editable', async () => {
  const r = await add({ owner_id: adminId, kind: 'withdrawal', method: 'bank', amount: 50000, entry_date: v.today(-3), bank_ref: '4321' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.entry_date, r.data.bank_ref, r.data.shift_id], [v.today(-3), '4321', null]);
  assert.equal(await expectedCash(), 80000, 'a transfer does not touch the drawer');
  assert.equal((await add({ owner_id: adminId, kind: 'withdrawal', method: 'bank', amount: 1, entry_date: v.today(2) })).status, 400);

  const e = await call('admin', 'PUT', `/api/owner-debts/${r.data.id}`, { amount: 45000, note: 'تصحيح' });
  assert.equal(e.status, 200, JSON.stringify(e.data));
  assert.equal(e.data.balance, 45000);
  assert.ok(e.data.updated_at);
});

test('a repayment cannot be more than what is owed', async () => {
  const r = await add({ owner_id: adminId, kind: 'repayment', method: 'bank', amount: 45001 });
  assert.equal(r.status, 400);
  const ok = await add({ owner_id: adminId, kind: 'repayment', method: 'bank', amount: 40000 });
  assert.equal(ok.data.balance, 5000);
  // Lowering the withdrawal below what was repaid is refused too.
  const w = (await list()).rows.find((x) => x.owner_id === adminId && x.kind === 'withdrawal');
  assert.equal((await call('admin', 'PUT', `/api/owner-debts/${w.id}`, { amount: 30000 })).status, 400);
  assert.equal((await call('admin', 'DELETE', `/api/owner-debts/${w.id}`)).status, 400);
  assert.equal(await balance(adminId), 5000);
});

test('cash taken when closing the shift becomes the debt once, without changing the expected cash', async () => {
  const owners = (await call('ph', 'GET', '/api/shifts/current')).data.owners;
  assert.ok(owners.some((o) => o.id === ownerId), 'the person closing can choose the admin');
  const before = await balance(ownerId);
  const r = await call('ph', 'POST', '/api/shifts/close', { counted_cash: 80000, taken_out: 60000, taken_by: ownerId });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.shift.difference, 0);
  assert.equal(r.data.shift.left_in_drawer, 20000);
  assert.match(r.data.shift.taken_out_note, /المالك/);
  assert.equal(await balance(ownerId), before + 60000);
  const shift = (await call('admin', 'GET', `/api/shifts/${r.data.shift.id}`)).data;
  assert.equal(shift.summary.expected_cash, 80000);
  assert.equal(shift.owner_debts.length, 3);
});

test('closing to someone who is not an admin is refused', async () => {
  await call('ph', 'POST', '/api/shifts/open', { opening_cash: 20000 });
  const r = await call('ph', 'POST', '/api/shifts/close', { counted_cash: 20000, taken_out: 5000, taken_by: pharmacistId });
  assert.equal(r.status, 400);
  assert.ok((await call('ph', 'GET', '/api/shifts/current')).data.shift, 'the shift stays open');
  await call('ph', 'POST', '/api/shifts/close', { counted_cash: 20000, taken_out: 0 });
});

test('drawer entries of a closed shift: only the person and note change', async () => {
  const rows = (await list(`?owner_id=${ownerId}`)).rows;
  const drawer = rows.find((x) => x.kind === 'withdrawal' && !x.at_close);
  const atClose = rows.find((x) => x.at_close);
  assert.ok(drawer.locked && atClose.locked);
  assert.equal((await call('admin', 'PUT', `/api/owner-debts/${drawer.id}`, { amount: 1000 })).status, 400);
  assert.equal((await call('admin', 'PUT', `/api/owner-debts/${drawer.id}`, { method: 'bank' })).status, 400);
  assert.equal((await call('admin', 'DELETE', `/api/owner-debts/${drawer.id}`)).status, 400);
  const e = await call('admin', 'PUT', `/api/owner-debts/${drawer.id}`, { amount: drawer.amount, note: 'مصاريف' });
  assert.equal(e.status, 200, JSON.stringify(e.data));
  assert.equal(e.data.note, 'مصاريف');
  // The cash taken at closing can be un-recorded as a debt; the shift keeps it as taken out.
  const before = await balance(ownerId);
  assert.equal((await call('admin', 'DELETE', `/api/owner-debts/${atClose.id}`)).status, 200);
  assert.equal(await balance(ownerId), before - atClose.amount);
  const shift = (await call('admin', 'GET', `/api/shifts/${atClose.shift_id}`)).data.shift;
  assert.equal(shift.taken_out, 60000);
});

test('reports: shown on their own, profit unchanged', async () => {
  const fin = (await call('admin', 'GET', `/api/reports/finance?from=${v.today(-7)}&to=${v.today()}`)).data;
  assert.equal(fin.profit.expenses, 0);
  assert.equal(fin.profit.net_profit, 0);
  assert.equal(fin.owner_debts.withdrawn, 30000 + 45000);
  assert.equal(fin.owner_debts.repaid, 10000 + 40000);
  assert.equal(fin.owner_debts.balance, 20000 + 5000);
  assert.equal(fin.cash_flow.net_after_owners, fin.cash_flow.net - 75000 + 50000);

  const day = (await call('admin', 'GET', '/api/reports/daily')).data;
  assert.equal(day.expenses_total, 0);
  assert.equal(day.now.owner_debts, 25000);
  const o = day.owner_debts.find((x) => x.owner_name === 'المالك');
  assert.deepEqual([o.withdrawn, o.repaid], [30000, 10000]);
});
