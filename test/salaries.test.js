'use strict';
// Salaries: advances are expenses when given and come off the next salary; the net salary is an expense;
// advances bigger than a salary carry over; undoing a salary gives the advances back.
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

const salaryExpenses = () => db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM expenses WHERE category = 'رواتب وأجور'").get().t;
const detail = async () => (await call('admin', 'GET', `/api/employees/${emp.id}`)).data;

test('pharmacists cannot see salaries', async () => {
  assert.equal((await call('ph', 'GET', '/api/employees')).status, 403);
  assert.equal((await call('ph', 'POST', '/api/employees', { name: 'x', base_salary: 1 })).status, 403);
});

test('add an employee', async () => {
  const r = await call('admin', 'POST', '/api/employees', { name: 'أحمد', job_title: 'صيدلي', base_salary: '100,000' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  emp = r.data;
  assert.equal(emp.base_salary, 100000);
});

test('advances are expenses now and come off the next salary', async () => {
  for (const amount of [20000, 5000]) {
    const r = await call('admin', 'POST', `/api/employees/${emp.id}/advances`, { amount, method: 'cash' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  assert.equal(salaryExpenses(), 25000);
  assert.equal((await detail()).open_advances, 25000);

  const r = await call('admin', 'POST', `/api/employees/${emp.id}/salaries`, { period: '2026-11', method: 'bank', bonus: 3000, deduction: 1000 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.advances_deducted, 25000);
  assert.equal(r.data.net_paid, 77000); // 100,000 + 3,000 - 1,000 - 25,000
  // Total cost = advances + net = the salary after bonus and deductions; nothing counted twice.
  assert.equal(salaryExpenses(), 102000);
  assert.equal((await detail()).open_advances, 0);

  const month = (await call('admin', 'GET', '/api/employees?period=2026-11')).data;
  assert.equal(month.rows[0].net_paid, 77000);
  assert.equal(month.totals.unpaid, 0);
});

test('the same month cannot be paid twice', async () => {
  const r = await call('admin', 'POST', `/api/employees/${emp.id}/salaries`, { period: '2026-11', method: 'cash' });
  assert.equal(r.status, 400);
});

test('a deducted advance cannot be deleted, nor its expense from the expenses page', async () => {
  const a = (await detail()).advances[0];
  assert.equal((await call('admin', 'DELETE', `/api/salary-advances/${a.id}`)).status, 400);
  assert.equal((await call('admin', 'DELETE', `/api/expenses/${a.expense_id}`)).status, 400);
});

test('advances larger than the salary carry the rest to the next month', async () => {
  await call('admin', 'POST', `/api/employees/${emp.id}/advances`, { amount: 130000, method: 'cash' });
  const r = await call('admin', 'POST', `/api/employees/${emp.id}/salaries`, { period: '2026-12', method: 'cash' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.net_paid, 0);
  assert.equal(r.data.advances_deducted, 100000);
  assert.equal(r.data.expense_id, null);
  const d = await detail();
  assert.equal(d.open_advances, 30000);
  assert.equal(d.advances.find((a) => !a.salary_payment_id).method, 'carry');
  assert.equal(salaryExpenses(), 102000 + 130000); // the carried rest is not a second expense
});

test('undoing a salary gives its advances back and removes its expense', async () => {
  const d = await detail();
  const dec = d.payments.find((p) => p.period === '2026-12');
  assert.equal((await call('admin', 'DELETE', `/api/salary-payments/${dec.id}`)).status, 200);
  const after = await detail();
  assert.equal(after.open_advances, 130000);
  assert.ok(!after.advances.some((a) => a.method === 'carry'));

  const nov = after.payments.find((p) => p.period === '2026-11');
  const expenseId = nov.expense_id;
  assert.equal((await call('admin', 'DELETE', `/api/salary-payments/${nov.id}`)).status, 200);
  assert.equal(db.prepare('SELECT 1 FROM expenses WHERE id = ?').get(expenseId), undefined);
  assert.equal((await detail()).open_advances, 155000);
  assert.equal(salaryExpenses(), 155000);
});

test('an open advance can be deleted with its expense; drawer advances need an open shift', async () => {
  assert.equal((await call('admin', 'POST', `/api/employees/${emp.id}/advances`, { amount: 100, method: 'drawer' })).status, 409);
  await call('admin', 'POST', '/api/shifts/open', { opening_cash: 1000 });
  const r = await call('admin', 'POST', `/api/employees/${emp.id}/advances`, { amount: 100, method: 'drawer' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(db.prepare('SELECT shift_id FROM expenses WHERE id = ?').get(r.data.expense_id).shift_id);
  assert.equal((await call('admin', 'DELETE', `/api/salary-advances/${r.data.id}`)).status, 200);
  assert.equal(db.prepare('SELECT 1 FROM expenses WHERE id = ?').get(r.data.expense_id), undefined);
});

test('an employee with history cannot be deleted', async () => {
  assert.equal((await call('admin', 'DELETE', `/api/employees/${emp.id}`)).status, 400);
  const other = (await call('admin', 'POST', '/api/employees', { name: 'مؤقت', base_salary: 1 })).data;
  assert.equal((await call('admin', 'DELETE', `/api/employees/${other.id}`)).status, 200);
});
