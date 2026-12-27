'use strict';
// Returning some items of an invoice: the invoice total goes down, stock goes back to its batches, the money goes
// back the way the cashier chooses, and reports take the return off on the day it happened.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

let server, db, call, A, B;

const ok = (res) => {
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
};

test.before(async () => {
  db = openDatabase(':memory:');
  db.prepare("UPDATE settings SET value = '' WHERE key = 'price_round_to'").run();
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
  ok(await call('admin', 'POST', '/api/shifts/open', { opening_cash: 0 }));
  ok(await call('admin', 'POST', '/api/medicines/import', {
    rows: [{ name: 'بنادول', sell_price: 1000, cost_price: 600, quantity: 50, expiry_date: v.today(300) }],
  }));
  A = (await call('admin', 'GET', '/api/medicines?q=' + encodeURIComponent('بنادول'))).data[0];
  B = ok(await call('admin', 'POST', '/api/medicines', {
    name: 'أموكسيل', pack_size: 10, pack_price: 5000, pack_cost_price: 3000, initial_quantity: 50, expiry_date: v.today(200),
  }));
});
test.after(() => server.close());

const stock = async (m) => ok(await call('admin', 'GET', `/api/medicines/${m.id}`)).stock;
const report = async (day) => ok(await call('admin', 'GET', `/api/reports/sales?from=${day}&to=${day}`));

test('return some items of a discounted invoice: new total, stock back, cash back, counted on the day of the return', async () => {
  // 4 × 1000 + 2 boxes × 5000 = 14000, 10% discount → 12600.
  const sale = ok(await call('admin', 'POST', '/api/sales', {
    items: [{ medicine_id: A.id, quantity: 4 }, { medicine_id: B.id, quantity: 2, pack: true }],
    discount: 1400, payment_method: 'cash',
  }));
  assert.equal(sale.total, 12600);
  assert.equal(sale.cost_total, 4 * 600 + 20 * 300);
  // The sale was made yesterday.
  db.prepare("UPDATE sales SET created_at = datetime('now','localtime','-1 day') WHERE id = ?").run(sale.id);
  const a = sale.items.find((i) => i.medicine_id === A.id);
  const b = sale.items.find((i) => i.medicine_id === B.id);
  const [stockA, stockB] = [await stock(A), await stock(B)];

  // More than is left on the invoice, nothing chosen, or no refund method: refused.
  assert.equal((await call('admin', 'POST', `/api/sales/${sale.id}/return-items`, {
    items: [{ sale_item_id: b.id, quantity: 3 }], refund_method: 'cash',
  })).status, 400);
  assert.equal((await call('admin', 'POST', `/api/sales/${sale.id}/return-items`, { items: [], refund_method: 'cash' })).status, 400);
  assert.equal((await call('admin', 'POST', `/api/sales/${sale.id}/return-items`, {
    items: [{ sale_item_id: a.id, quantity: 1 }],
  })).status, 400);

  // 1 strip of A and 1 box of B, at 90% after the discount: 900 + 4500.
  const after = ok(await call('admin', 'POST', `/api/sales/${sale.id}/return-items`, {
    items: [{ sale_item_id: a.id, quantity: 1 }, { sale_item_id: b.id, quantity: 1 }], refund_method: 'cash', reason: 'تغيير',
  }));
  assert.equal(after.status, 'completed');
  assert.deepEqual([after.total, after.cost_total, after.returned_total, after.returned_cost, after.paid], [7200, 4800, 5400, 3600, 7200]);
  assert.deepEqual(after.items.map((i) => i.returned_quantity), [1, 10]);
  assert.equal(after.returns.length, 1);
  assert.deepEqual(
    [after.returns[0].amount, after.returns[0].refunded, after.returns[0].refund_method, after.returns[0].debt_reduced],
    [5400, 5400, 'cash', 0]
  );
  assert.deepEqual(after.payments.map((p) => [p.method, p.amount]), [['cash', 12600], ['cash', -5400]]);
  assert.equal(await stock(A), stockA + 1);
  assert.equal(await stock(B), stockB + 10);
  assert.equal(ok(await call('admin', 'GET', '/api/shifts/current')).summary.expected_cash, 12600 - 5400);

  // Yesterday keeps its full sale; today has the return taken off.
  const y = await report(v.today(-1));
  assert.deepEqual([y.totals.count, y.totals.revenue, y.totals.cost, y.totals.profit], [1, 12600, 8400, 4200]);
  const t = await report(v.today());
  assert.deepEqual([t.totals.count, t.totals.revenue, t.totals.cost, t.totals.profit], [0, -5400, -3600, -1800]);
  assert.deepEqual(t.returned, { count: 1, total: 5400 });
  assert.deepEqual(t.by_day.map((d) => [d.day, d.revenue]), [[v.today(), -5400]]);
  const daily = ok(await call('admin', 'GET', '/api/reports/daily'));
  assert.deepEqual(daily.returns, { count: 1, total: 5400 });
  assert.equal(daily.sales.revenue, -5400);

  // The rest of it by Bankak: the invoice is now fully returned, at exactly zero.
  const rest = ok(await call('admin', 'POST', `/api/sales/${sale.id}/return-items`, {
    items: [{ sale_item_id: a.id, quantity: 3 }, { sale_item_id: b.id, quantity: 1 }], refund_method: 'bank', bank_ref: '4821',
  }));
  assert.deepEqual([rest.status, rest.total, rest.cost_total, rest.returned_total, rest.paid], ['returned', 0, 0, 12600, 0]);
  assert.deepEqual(rest.payments.at(-1), { ...rest.payments.at(-1), method: 'bank', amount: -7200, bank_ref: '4821' });
  assert.equal(await stock(A), stockA + 4);
  assert.equal(await stock(B), stockB + 20);
  assert.equal((await call('admin', 'POST', `/api/sales/${sale.id}/return-items`, {
    items: [{ sale_item_id: a.id, quantity: 1 }], refund_method: 'cash',
  })).status, 400);
  assert.equal((await call('admin', 'POST', `/api/sales/${sale.id}/return`, {})).status, 400);
  // Still counted in full yesterday; today takes off both returns.
  assert.equal((await report(v.today(-1))).totals.revenue, 12600);
  assert.equal((await report(v.today())).totals.revenue, -12600);
});

test('credit sale: a return can come off the debt; anything above the debt is given back in cash', async () => {
  const cust = ok(await call('admin', 'POST', '/api/customers', { name: 'عميل', phone: '0912345678' }));
  const sale = ok(await call('admin', 'POST', '/api/sales', {
    items: [{ medicine_id: A.id, quantity: 5 }], customer_id: cust.id, payment_method: 'credit', paid: 1000,
  }));
  const item = sale.items[0];
  const one = ok(await call('admin', 'POST', `/api/sales/${sale.id}/return-items`, {
    items: [{ sale_item_id: item.id, quantity: 2 }], refund_method: 'debt',
  }));
  assert.deepEqual([one.total, one.paid, one.returns[0].debt_reduced, one.returns[0].refunded], [3000, 1000, 2000, 0]);
  assert.equal(ok(await call('admin', 'GET', `/api/customers/${cust.id}`)).balance, 2000);

  // A cash refund never gives back more than was paid: 1000 in cash, the other 1000 comes off the debt.
  const two = ok(await call('admin', 'POST', `/api/sales/${sale.id}/return-items`, {
    items: [{ sale_item_id: item.id, quantity: 2 }], refund_method: 'cash',
  }));
  assert.deepEqual([two.total, two.paid, two.returns[1].refunded, two.returns[1].debt_reduced], [1000, 0, 1000, 1000]);
  assert.equal(ok(await call('admin', 'GET', `/api/customers/${cust.id}`)).balance, 1000);

  // Nothing paid is left, but 1000 is still owed: the last strip comes off it and the invoice is closed.
  const three = ok(await call('admin', 'POST', `/api/sales/${sale.id}/return-items`, {
    items: [{ sale_item_id: item.id, quantity: 1 }], refund_method: 'debt',
  }));
  assert.deepEqual([three.status, three.total, three.paid], ['returned', 0, 0]);
  assert.equal(ok(await call('admin', 'GET', `/api/customers/${cust.id}`)).balance, 0);

  // 'debt' on an invoice with no debt is refused.
  const paidUp = ok(await call('admin', 'POST', '/api/sales', { items: [{ medicine_id: A.id, quantity: 1 }], payment_method: 'cash' }));
  assert.equal((await call('admin', 'POST', `/api/sales/${paidUp.id}/return-items`, {
    items: [{ sale_item_id: paidUp.items[0].id, quantity: 1 }], refund_method: 'debt',
  })).status, 400);

  // More than the debt with 'debt': the debt is cleared and the rest is given back in cash.
  const over = ok(await call('admin', 'POST', '/api/sales', {
    items: [{ medicine_id: A.id, quantity: 3 }], customer_id: cust.id, payment_method: 'credit', paid: 2500,
  }));
  const back = ok(await call('admin', 'POST', `/api/sales/${over.id}/return-items`, {
    items: [{ sale_item_id: over.items[0].id, quantity: 2 }], refund_method: 'debt',
  }));
  assert.deepEqual([back.total, back.paid, back.returns[0].debt_reduced, back.returns[0].refunded, back.returns[0].refund_method],
    [1000, 1000, 500, 1500, 'cash']);
});

test('the whole-invoice return gives back what is left after earlier item returns', async () => {
  const sale = ok(await call('admin', 'POST', '/api/sales', {
    items: [{ medicine_id: A.id, quantity: 3 }], payment_method: 'split', bank_amount: 1000, bank_ref: '1111',
  }));
  const before = await stock(A);
  ok(await call('admin', 'POST', `/api/sales/${sale.id}/return-items`, {
    items: [{ sale_item_id: sale.items[0].id, quantity: 1 }], refund_method: 'cash',
  }));
  const all = ok(await call('admin', 'POST', `/api/sales/${sale.id}/return`, { reason: 'إلغاء' }));
  assert.deepEqual([all.status, all.total, all.paid, all.returned_total], ['returned', 0, 0, 3000]);
  // 2000 cash − 1000 already given back = 1000 cash, and the 1000 Bankak.
  assert.deepEqual(all.returns[1].refunded, 2000);
  assert.deepEqual(
    all.payments.filter((p) => p.amount < 0).map((p) => [p.method, p.amount]),
    [['cash', -1000], ['bank', -1000], ['cash', -1000]]
  );
  assert.equal(await stock(A), before + 3);
});

test('a pharmacist returns items from their own invoices only, and never sees costs', async () => {
  const mine = ok(await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: A.id, quantity: 2 }], payment_method: 'cash' }));
  const theirs = ok(await call('admin', 'POST', '/api/sales', { items: [{ medicine_id: A.id, quantity: 2 }], payment_method: 'cash' }));
  const body = (s) => ({ items: [{ sale_item_id: s.items[0].id, quantity: 1 }], refund_method: 'cash' });
  assert.equal((await call('ph', 'POST', `/api/sales/${theirs.id}/return-items`, body(theirs))).status, 403);
  assert.equal((await call('ph', 'POST', `/api/sales/${theirs.id}/return`, {})).status, 403);
  const r = ok(await call('ph', 'POST', `/api/sales/${mine.id}/return-items`, body(mine)));
  assert.equal(r.total, 1000);
  assert.equal(r.returned_cost, undefined);
  assert.equal(r.items[0].returned_cost, undefined);
  assert.equal(r.returns[0].cost, undefined);
  assert.equal(r.returns[0].items[0].cost, undefined);
  assert.equal(r.returns[0].user_name, 'سارة');
});
