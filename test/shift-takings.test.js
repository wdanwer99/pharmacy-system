'use strict';
// Cash a pharmacist takes from the drawer for himself: leaves the shift's drawer, comes off his salary, admin-only record.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');

let server, call, db, emp;

test.before(async () => {
  db = openDatabase(':memory:');
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharm-sal-'));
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
});
test.after(() => server.close());

const take = (body, who = 'ph') => call(who, 'POST', '/api/shift-takings', body);
const list = async () => (await call('admin', 'GET', '/api/shift-takings')).data.rows;
const expected = async () => (await call('admin', 'GET', '/api/shifts/current')).data.summary.expected_cash;
const saraId = async () => (await call('admin', 'GET', '/api/users')).data.find((u) => u.username === 'sara').id;

test('needs a login linked to an employee, and an open shift', async () => {
  assert.equal((await take({ amount: 100 })).status, 400);
  const user_id = await saraId();
  emp = (await call('admin', 'POST', '/api/employees', { name: 'سارة', base_salary: 100000, user_id })).data;
  assert.equal(emp.user_id, user_id);
  assert.equal((await call('admin', 'POST', '/api/employees', { name: 'أخرى', base_salary: 1, user_id })).status, 400);
  assert.equal((await call('admin', 'POST', '/api/employees', { name: 'أخرى', base_salary: 1, user_id: 1 })).status, 400, 'not a pharmacist');
  // An edit that does not mention the login keeps it.
  assert.equal((await call('admin', 'PUT', `/api/employees/${emp.id}`, { name: 'سارة', base_salary: 100000 })).data.user_id, user_id);
  assert.equal((await take({ amount: 100 })).status, 409);
});

test('leaves the drawer and is listed for the admin only', async () => {
  await call('ph', 'POST', '/api/shifts/open', { opening_cash: 50000 });
  const current = (await call('ph', 'GET', '/api/shifts/current')).data;
  assert.equal(current.can_take_cash, true);
  assert.equal(current.summary.expected_cash, undefined);
  for (const amount of [0, -5, '']) assert.equal((await take({ amount })).status, 400);
  assert.equal((await take({ amount: 5000, notes: 'مواصلات' })).status, 200);
  assert.equal((await take({ amount: 2000 })).status, 200);
  assert.equal(await expected(), 43000);
  assert.equal((await call('ph', 'GET', '/api/shift-takings')).status, 403);
  const rows = await list();
  assert.deepEqual(rows.map((r) => [r.employee_name, r.amount, r.notes]), [['سارة', 2000, null], ['سارة', 5000, 'مواصلات']]);
  assert.ok(rows[0].shift_id);
  // An advance the admin gives is not cash the pharmacist took.
  await call('admin', 'POST', `/api/employees/${emp.id}/advances`, { amount: 1000, method: 'cash' });
  assert.equal((await list()).length, 2);
});

test('a mistake can be removed by the admin until the shift closes', async () => {
  const [wrong, right] = await list();
  assert.equal((await call('ph', 'DELETE', `/api/salary-advances/${wrong.id}`)).status, 403);
  assert.equal((await call('admin', 'DELETE', `/api/salary-advances/${wrong.id}`)).status, 200);
  assert.equal(await expected(), 45000);
  const closed = await call('ph', 'POST', '/api/shifts/close', { counted_cash: 45000 });
  assert.equal(closed.data.shift.difference, 0);
  assert.equal((await call('admin', 'DELETE', `/api/salary-advances/${right.id}`)).status, 400);
});

test('comes off the next salary', async () => {
  const r = await call('admin', 'POST', `/api/employees/${emp.id}/salaries`, { period: '2026-12', method: 'cash' });
  assert.deepEqual([r.data.advances_deducted, r.data.net_paid], [6000, 94000]);
  assert.equal((await list())[0].deducted_in, '2026-12');
});

test('a suspended employee cannot take cash', async () => {
  await call('ph', 'POST', '/api/shifts/open', { opening_cash: 45000 });
  await call('admin', 'PUT', `/api/employees/${emp.id}`, { name: 'سارة', base_salary: 100000, active: 0 });
  assert.equal((await take({ amount: 100 })).status, 400);
});
