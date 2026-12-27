'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const v = require('../server/validate');

let server, base, db, backupDir;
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
  const data = ct.includes('json') ? await res.json() : await res.arrayBuffer();
  return { status: res.status, data };
}

test.before(async () => {
  db = openDatabase(':memory:');
  db.prepare("UPDATE settings SET value = '' WHERE key = 'price_round_to'").run(); // these tests check exact prices; rounding has its own tests
  backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharm-bk-'));
  server = http.createServer(createApp({ db, config: { backupDir } }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('auth and roles', async () => {
  assert.equal((await call('anon', 'GET', '/api/me')).status, 401);
  assert.equal((await call('admin', 'POST', '/api/login', { username: 'admin', password: 'wrong' })).status, 401);
  const login = await call('admin', 'POST', '/api/login', { username: 'admin', password: 'admin123' });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.must_change_password, 1);

  // The default password only allows changing it (enforced by the server, not just the UI).
  assert.equal((await call('admin', 'GET', '/api/users')).status, 403);
  assert.equal((await call('admin', 'POST', '/api/users', { username: 'x', full_name: 'x', password: 'xxxxxx' })).status, 403);
  assert.equal((await call('admin', 'GET', '/api/medicines')).status, 403);
  assert.equal((await call('admin', 'GET', '/api/settings')).status, 200);
  const same = await call('admin', 'POST', '/api/me/password', { current_password: 'admin123', new_password: 'admin123' });
  assert.equal(same.status, 400, 'the new password must differ from the temporary one');

  // A second browser logged in with the old password is logged out by the change.
  assert.equal((await call('admin-other', 'POST', '/api/login', { username: 'admin', password: 'admin123' })).status, 200);
  const pw = await call('admin', 'POST', '/api/me/password', { current_password: 'admin123', new_password: 'secret1' });
  assert.equal(pw.status, 200);
  assert.equal((await call('admin', 'GET', '/api/users')).status, 200);
  assert.equal((await call('admin-other', 'GET', '/api/me')).status, 401);

  const created = await call('admin', 'POST', '/api/users', {
    username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123',
  });
  assert.equal(created.status, 200);
  assert.equal((await call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' })).status, 200);
  assert.equal((await call('ph', 'GET', '/api/dashboard')).status, 403, 'new user must change the password first');
  assert.equal((await call('ph', 'POST', '/api/me/password', { current_password: 'pharm123', new_password: 'pharm456' })).status, 200);
  assert.equal((await call('ph', 'GET', '/api/users')).status, 403);
  assert.equal((await call('ph', 'GET', '/api/reports/sales')).status, 403);
  assert.equal((await call('ph', 'GET', '/api/dashboard')).status, 200);
});

test('rejects non-JSON writes (CSRF guard)', async () => {
  const res = await fetch(base + '/api/login', { method: 'POST', body: 'username=admin' });
  assert.equal(res.status, 415);
});

test('sessions: tokens are stored hashed and an admin reset logs the user out', async () => {
  const cookieToken = jars.admin.split('=')[1];
  const stored = db.prepare('SELECT token FROM sessions').all().map((r) => r.token);
  assert.ok(stored.length > 0);
  assert.ok(!stored.includes(cookieToken), 'the database must not contain a usable session token');

  const u = await call('admin', 'POST', '/api/users', { username: 'temp', full_name: 'مؤقت', role: 'pharmacist', password: 'first123' });
  await call('tmp', 'POST', '/api/login', { username: 'temp', password: 'first123' });
  await call('tmp', 'POST', '/api/me/password', { current_password: 'first123', new_password: 'second123' });
  assert.equal((await call('tmp', 'GET', '/api/dashboard')).status, 200);
  const reset = await call('admin', 'PUT', `/api/users/${u.data.id}`, { full_name: 'مؤقت', password: 'third123' });
  assert.equal(reset.status, 200);
  assert.equal((await call('tmp', 'GET', '/api/me')).status, 401, 'old session must die when the password is reset');
  await call('admin', 'PUT', `/api/users/${u.data.id}`, { full_name: 'مؤقت', active: false });
});

test('malformed requests get 400, not 500', async () => {
  assert.equal((await call('anon', 'POST', '/api/login', null)).status, 400);
  assert.equal((await call('anon', 'POST', '/api/login', [1])).status, 400);
  assert.equal((await call('admin', 'GET', '/api/medicines?limit=1.5')).status, 200);
  assert.equal((await call('admin', 'GET', '/api/medicines?limit=-1')).status, 200);
  assert.equal((await fetch(base + '/api/sales/%E0%A4%A', { headers: { Cookie: jars.admin } })).status, 400);
});

test('a cash-drawer shift must be open before selling', async () => {
  assert.equal((await call('ph', 'GET', '/api/shifts/current')).data.shift, null);
  assert.equal((await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: 1, quantity: 1 }] })).status, 409);
  const opened = await call('ph', 'POST', '/api/shifts/open', { opening_cash: 10000 });
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  assert.equal(opened.data.shift.opening_cash, 10000);
  assert.equal((await call('admin', 'POST', '/api/shifts/open', { opening_cash: 0 })).status, 409, 'only one open shift');
});

let paracetamol, amoxicillin;

test('medicines, stock and alerts', async () => {
  const p = await call('admin', 'POST', '/api/medicines', {
    name: 'بنادول 500', generic_name: 'Paracetamol', barcode: '6281000000011', sell_price: 1500, cost_price: 1000,
    min_stock: 20, initial_quantity: 10, expiry_date: v.today(400), batch_no: 'A1',
  });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  paracetamol = p.data;
  assert.equal(paracetamol.stock, 10);

  // A second batch that expires sooner; FEFO must sell it first.
  const b = await call('admin', 'POST', `/api/medicines/${paracetamol.id}/batches`, {
    quantity: 5, expiry_date: v.today(30), batch_no: 'A0', cost_price: 900,
  });
  assert.equal(b.data.stock, 15);

  // An expired batch is not sellable.
  await call('admin', 'POST', `/api/medicines/${paracetamol.id}/batches`, { quantity: 3, expiry_date: v.today(-1) });

  const dup = await call('admin', 'POST', '/api/medicines', { name: 'x', barcode: '6281000000011', sell_price: 1 });
  assert.equal(dup.status, 400);

  amoxicillin = (await call('admin', 'POST', '/api/medicines', {
    name: 'أموكسيسيلين 500', sell_price: 3000, cost_price: 2000, requires_prescription: true,
    initial_quantity: 8, expiry_date: v.today(200),
  })).data;

  const byCode = await call('ph', 'GET', '/api/medicines/barcode/6281000000011');
  assert.equal(byCode.data.id, paracetamol.id);

  const alerts = await call('ph', 'GET', '/api/alerts');
  assert.equal(alerts.data.expired.length, 1);
  assert.equal(alerts.data.expiring.length, 1);
  assert.ok(alerts.data.low_stock.some((m) => m.id === paracetamol.id));
});

let saleId;

test('sale uses first-expiry-first-out and computes profit', async () => {
  const sale = await call('admin', 'POST', '/api/sales', {
    items: [{ medicine_id: paracetamol.id, quantity: 7 }],
    discount: 500, paid: 11000, payment_method: 'cash',
  });
  assert.equal(sale.status, 200, JSON.stringify(sale.data));
  saleId = sale.data.id;
  assert.equal(sale.data.subtotal, 10500);
  assert.equal(sale.data.total, 10000);
  assert.equal(sale.data.change_due, 1000);
  assert.equal(sale.data.invoice_no, String(saleId).padStart(6, '0'));
  const seen = await call('ph', 'GET', `/api/sales/${saleId}`);
  assert.equal(seen.data.cost_total, undefined, 'pharmacist must not see cost');
  assert.equal(seen.data.items[0].cost_total, undefined);

  const med = (await call('admin', 'GET', `/api/medicines/${paracetamol.id}`)).data;
  const a0 = med.batches.find((x) => x.batch_no === 'A0');
  const a1 = med.batches.find((x) => x.batch_no === 'A1');
  assert.equal(a0.quantity, 0);
  assert.equal(a1.quantity, 8);
  assert.equal(med.stock, 8);

  const tooMuch = await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: paracetamol.id, quantity: 9 }] });
  assert.equal(tooMuch.status, 409);

  const report = await call('admin', 'GET', `/api/reports/sales?from=${v.today()}&to=${v.today()}`);
  assert.equal(report.data.totals.revenue, 10000);
  assert.equal(report.data.totals.cost, 5 * 900 + 2 * 1000);
  assert.equal(report.data.totals.profit, 10000 - 6500);
});

test('return restores stock to the original batches', async () => {
  assert.equal((await call('ph', 'POST', `/api/sales/${saleId}/return`, {})).status, 403);
  const r = await call('admin', 'POST', `/api/sales/${saleId}/return`, { reason: 'خطأ' });
  assert.equal(r.data.status, 'returned');
  const med = (await call('admin', 'GET', `/api/medicines/${paracetamol.id}`)).data;
  assert.equal(med.stock, 15);
  assert.equal((await call('admin', 'POST', `/api/sales/${saleId}/return`, {})).status, 400);
});

test('prescription is dispensed through a sale', async () => {
  const cust = (await call('ph', 'POST', '/api/customers', { name: 'أحمد علي', phone: '0912345678' })).data;
  const rx = await call('ph', 'POST', '/api/prescriptions', {
    customer_id: cust.id, doctor_name: 'د. محمد', items: [{ medicine_id: amoxicillin.id, quantity: 2, dosage: '3 مرات يومياً' }],
  });
  assert.equal(rx.status, 200, JSON.stringify(rx.data));
  const sale = await call('ph', 'POST', '/api/sales', {
    items: [{ medicine_id: amoxicillin.id, quantity: 2 }], customer_id: cust.id, prescription_id: rx.data.id,
    payment_method: 'credit', paid: 1000,
  });
  assert.equal(sale.status, 200, JSON.stringify(sale.data));
  const after = (await call('ph', 'GET', `/api/prescriptions/${rx.data.id}`)).data;
  assert.equal(after.status, 'dispensed');
  const c = (await call('ph', 'GET', `/api/customers/${cust.id}`)).data;
  assert.equal(c.balance, 5000);
  const paid = await call('ph', 'POST', `/api/sales/${sale.data.id}/pay`, { amount: 5000 });
  assert.equal(paid.data.paid, 6000);
});

test('purchase order receive creates batches', async () => {
  assert.equal((await call('ph', 'POST', '/api/suppliers', { name: 'x' })).status, 403);
  const sup = (await call('admin', 'POST', '/api/suppliers', { name: 'شركة الدواء', phone: '0123' })).data;
  const order = { supplier_id: sup.id, status: 'ordered', items: [{ medicine_id: amoxicillin.id, quantity: 50, cost_price: 1800 }] };
  assert.equal((await call('ph', 'POST', '/api/purchase-orders', order)).status, 403);
  const po = await call('admin', 'POST', '/api/purchase-orders', order);
  assert.equal(po.status, 200, JSON.stringify(po.data));
  assert.equal(po.data.total, 90000);
  assert.equal((await call('ph', 'PUT', `/api/purchase-orders/${po.data.id}`, order)).status, 403);
  assert.equal((await call('ph', 'POST', `/api/purchase-orders/${po.data.id}/cancel`, {})).status, 403);

  // A pharmacist sees the order without purchase prices...
  const phView = (await call('ph', 'GET', `/api/purchase-orders/${po.data.id}`)).data;
  assert.equal(phView.total, undefined);
  assert.equal(phView.items[0].cost_price, undefined);
  assert.equal((await call('ph', 'GET', '/api/purchase-orders')).data[0].total, undefined);
  assert.equal((await call('ph', 'GET', '/api/suppliers')).data[0].received_total, undefined);
  // ...and can only receive what was ordered.
  const batch = { batch_no: 'B7', expiry_date: v.today(500) };
  const tooMany = await call('ph', 'POST', `/api/purchase-orders/${po.data.id}/receive`, {
    items: [{ medicine_id: amoxicillin.id, quantity: 51, ...batch }],
  });
  assert.equal(tooMany.status, 403);
  const notOrdered = await call('ph', 'POST', `/api/purchase-orders/${po.data.id}/receive`, {
    items: [{ medicine_id: paracetamol.id, quantity: 1, ...batch }],
  });
  assert.equal(notOrdered.status, 403);
  const missingExpiry = await call('ph', 'POST', `/api/purchase-orders/${po.data.id}/receive`, {
    items: [{ medicine_id: amoxicillin.id, quantity: 50, cost_price: 1800 }],
  });
  assert.equal(missingExpiry.status, 400);
  // The price a pharmacist sends is ignored: the order's price is used.
  const rec = await call('ph', 'POST', `/api/purchase-orders/${po.data.id}/receive`, {
    supplier_invoice_no: 'INV-9',
    items: [{ medicine_id: amoxicillin.id, quantity: 48, cost_price: 1, ...batch }],
  });
  assert.equal(rec.status, 200, JSON.stringify(rec.data));
  assert.equal(rec.data.status, 'received');
  assert.equal(rec.data.total, undefined);
  assert.equal((await call('admin', 'GET', `/api/purchase-orders/${po.data.id}`)).data.total, 86400);
  const med = (await call('admin', 'GET', `/api/medicines/${amoxicillin.id}`)).data;
  assert.equal(med.stock, 8 - 2 + 48);
  assert.equal(med.cost_price, 1800);
  assert.equal(med.batches.find((b) => b.batch_no === 'B7').cost_price, 1800);
});

test('stock adjustment cannot go negative', async () => {
  const med = (await call('admin', 'GET', `/api/medicines/${amoxicillin.id}`)).data;
  const batch = med.batches[0];
  const r = await call('admin', 'POST', `/api/batches/${batch.id}/adjust`, { quantity_change: -(batch.quantity + 1), reason: 'تالف' });
  assert.equal(r.status, 400);
  const ok = await call('admin', 'POST', `/api/batches/${batch.id}/adjust`, { quantity_change: -1, reason: 'تالف' });
  assert.equal(ok.status, 200);
});

test('pharmacist cannot change prices, stock or expiry dates, or see costs', async () => {
  const id = paracetamol.id;
  const med = (await call('ph', 'GET', `/api/medicines/${id}`)).data;
  assert.equal(med.cost_price, undefined);
  assert.ok(med.batches.length && med.batches.every((b) => b.cost_price === undefined));
  assert.ok((await call('ph', 'GET', '/api/medicines')).data.every((m) => m.cost_price === undefined));
  assert.equal((await call('ph', 'GET', '/api/medicines/barcode/6281000000011')).data.cost_price, undefined);
  const alerts = (await call('ph', 'GET', '/api/alerts')).data;
  assert.ok([...alerts.expired, ...alerts.expiring, ...alerts.out_of_stock, ...alerts.low_stock].every((x) => x.cost_price === undefined));

  const batchId = med.batches[0].id;
  assert.equal((await call('ph', 'POST', '/api/medicines', { name: 'جديد', sell_price: 5 })).status, 403);
  assert.equal((await call('ph', 'PUT', `/api/medicines/${id}`, { name: 'بنادول 500', sell_price: 1 })).status, 403);
  assert.equal((await call('ph', 'POST', `/api/medicines/${id}/batches`, { quantity: 100, expiry_date: v.today(100) })).status, 403);
  assert.equal((await call('ph', 'POST', `/api/batches/${batchId}/adjust`, { quantity_change: 100, reason: 'x' })).status, 403);
  assert.equal((await call('ph', 'PUT', `/api/batches/${batchId}`, { expiry_date: v.today(900) })).status, 403);
});

test('expiry date changes are admin-only and logged', async () => {
  const med = (await call('admin', 'GET', `/api/medicines/${paracetamol.id}`)).data;
  const expired = med.batches.find((b) => b.expiry_date < v.today());
  const r = await call('admin', 'PUT', `/api/batches/${expired.id}`, { batch_no: expired.batch_no, expiry_date: v.today(-2) });
  assert.equal(r.status, 200);
  const after = (await call('admin', 'GET', `/api/medicines/${paracetamol.id}`)).data;
  const entry = after.movements.find((m) => m.batch_id === expired.id && m.quantity_change === 0);
  assert.ok(entry, 'the change must appear in the stock movement log');
  assert.match(entry.reason, new RegExp(v.today(-2)));
  assert.ok(entry.user_name);
});

test('pharmacist sells at list price only, without discount; others\' sales are hidden', async () => {
  // A pharmacist without the admin's permission cannot change the price: a different price is refused
  // (so the money taken always matches the screen), the list price is accepted.
  const free = await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: paracetamol.id, quantity: 1, unit_price: 0 }] });
  assert.equal(free.status, 403, JSON.stringify(free.data));
  const listed = await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: paracetamol.id, quantity: 1, unit_price: 1500 }] });
  assert.equal(listed.status, 200, JSON.stringify(listed.data));
  assert.equal(listed.data.total, 1500);
  const disc = await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: paracetamol.id, quantity: 1 }], discount: 100 });
  assert.equal(disc.status, 403);
  const adminPrice = await call('admin', 'POST', '/api/sales', { items: [{ medicine_id: paracetamol.id, quantity: 1, unit_price: 1200 }] });
  assert.equal(adminPrice.data.total, 1200);

  const mine = (await call('ph', 'GET', '/api/sales?mine=0')).data.rows;
  assert.ok(mine.length > 0 && mine.every((s) => s.user_name === 'سارة'));
  const recent = (await call('ph', 'GET', '/api/dashboard')).data.recent;
  assert.ok(recent.every((s) => s.user_name === 'سارة'));
});

test('admin quick price change: logged, used by the pharmacist, stale cart price is refused', async () => {
  const id = paracetamol.id;
  assert.equal((await call('ph', 'PUT', `/api/medicines/${id}/price`, { sell_price: 1 })).status, 403);
  assert.equal((await call('admin', 'PUT', `/api/medicines/${id}/price`, { sell_price: 0 })).status, 400);
  assert.equal((await call('admin', 'PUT', `/api/medicines/${id}/price`, {})).status, 400);

  const changed = await call('admin', 'PUT', `/api/medicines/${id}/price`, { sell_price: 1750 });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.sell_price, 1750);

  // The pharmacist sees the new price, with who changed it and from what.
  const med = (await call('ph', 'GET', `/api/medicines/${id}`)).data;
  assert.equal(med.sell_price, 1750);
  assert.equal(med.price_history[0].old_price, 1500);
  assert.equal(med.price_history[0].new_price, 1750);
  assert.ok(med.price_history[0].user_name);
  const prices = (await call('ph', 'GET', `/api/medicines/prices?ids=${id},999999,abc`)).data;
  assert.equal(prices.length, 1);
  assert.equal(prices[0].sell_price, 1750);
  assert.ok(prices[0].stock > 0);
  assert.equal(prices[0].cost_price, undefined);

  // A cart still showing the old price is refused with the new one, so the screen can update.
  const stale = await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: id, quantity: 1, list_price: 1500 }] });
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.data.details, [{ medicine_id: id, name: med.name, old_price: 1500, new_price: 1750 }]);
  const fresh = await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: id, quantity: 1, list_price: 1750 }] });
  assert.equal(fresh.status, 200, JSON.stringify(fresh.data));
  assert.equal(fresh.data.total, 1750);

  // The full edit form also records price changes; saving it without a price change records nothing.
  const full = (await call('admin', 'GET', `/api/medicines/${id}`)).data;
  assert.equal((await call('admin', 'PUT', `/api/medicines/${id}`, { ...full, sell_price: 1500 })).status, 200);
  assert.equal((await call('admin', 'PUT', `/api/medicines/${id}`, { ...full, sell_price: 1500 })).status, 200);
  const history = (await call('admin', 'GET', `/api/medicines/${id}`)).data.price_history;
  assert.deepEqual(history.map((h) => [h.old_price, h.new_price]), [[1750, 1500], [1500, 1750]]);
});

test('prescription-only medicine needs a prescription or a recorded confirmation', async () => {
  const items = [{ medicine_id: amoxicillin.id, quantity: 1 }];
  const blocked = await call('ph', 'POST', '/api/sales', { items });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.error, /وصفة/);
  const confirmed = await call('ph', 'POST', '/api/sales', { items, rx_confirmed: true });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
  assert.match(confirmed.data.notes, /دون وصفة مسجلة/);
});

test('import medicines from rows', async () => {
  const bad = await call('admin', 'POST', '/api/medicines/import', { rows: [{ name: '', sell_price: 1 }] });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.details.length);
  const r = await call('admin', 'POST', '/api/medicines/import', {
    rows: [
      { name: 'فيتامين سي', barcode: '111', sell_price: 2000, quantity: 12, expiry_date: v.today(300) },
      { name: 'بنادول 500', barcode: '6281000000011', sell_price: 1600 },
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data, { created: 1, updated: 1, stocked: 1, placeholder_expiry: 0, no_price: 0 });
});

test('import without price or expiry: price 0 blocks sale, stock gets placeholder expiry, existing price kept', async () => {
  const r = await call('admin', 'POST', '/api/medicines/import', {
    rows: [
      { name: 'Fusirid Cream', sell_price: '', cost_price: '', quantity: '5', expiry_date: '' },
      { name: 'بنادول 500', barcode: '6281000000011', sell_price: '', quantity: '' },
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data, { created: 1, updated: 1, stocked: 1, placeholder_expiry: 1, no_price: 1 });

  const kept = await call('admin', 'GET', '/api/medicines/barcode/6281000000011');
  assert.equal(kept.data.sell_price, 1600);

  const noPrice = await call('admin', 'GET', '/api/medicines?filter=no_price');
  const fusirid = noPrice.data.find((m) => m.name === 'Fusirid Cream');
  assert.ok(fusirid);
  assert.equal(fusirid.sell_price, 0);
  assert.equal(fusirid.stock, 5);
  assert.equal(fusirid.nearest_expiry, v.today(365));
  assert.ok(!noPrice.data.some((m) => m.barcode === '6281000000011'));

  const sale = await call('ph', 'POST', '/api/sales', {
    items: [{ medicine_id: fusirid.id, quantity: 1, unit_price: 100 }], payment_method: 'cash',
  });
  assert.equal(sale.status, 400);
  assert.match(sale.data.error, /سعر بيع/);
});

test('admin chooses which sidebar pages pharmacists see', async () => {
  assert.equal((await call('ph', 'GET', '/api/settings')).data.pharmacist_hidden_pages, '');
  const s = await call('admin', 'PUT', '/api/settings', { pharmacist_hidden_pages: ['suppliers', 'purchases', 'suppliers'] });
  assert.equal(s.status, 200);
  assert.equal(s.data.pharmacist_hidden_pages, 'suppliers,purchases');
  // Pharmacists read the list (their sidebar is built from it) but cannot change it.
  assert.equal((await call('ph', 'GET', '/api/settings')).data.pharmacist_hidden_pages, 'suppliers,purchases');
  assert.equal((await call('ph', 'PUT', '/api/settings', { pharmacist_hidden_pages: [] })).status, 403);
  // Only known pharmacist pages can be hidden.
  assert.equal((await call('admin', 'PUT', '/api/settings', { pharmacist_hidden_pages: ['users'] })).status, 400);
  assert.equal((await call('admin', 'PUT', '/api/settings', { pharmacist_hidden_pages: [] })).data.pharmacist_hidden_pages, '');
});

test('settings and backups', async () => {
  const s = await call('admin', 'PUT', '/api/settings', { pharmacy_name: 'صيدلية الاختبار', expiry_alert_days: '60' });
  assert.equal(s.data.pharmacy_name, 'صيدلية الاختبار');
  assert.equal((await call('ph', 'PUT', '/api/settings', { pharmacy_name: 'x' })).status, 403);
  // VACUUM INTO does not work on :memory: databases in all builds; use a file DB for this check.
  const fileDb = openDatabase(path.join(backupDir, 'src.sqlite'));
  const { createBackup, listBackups } = require('../server/backup');
  fileDb.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES ('t', 1, 9999999999999)").run();
  const name = createBackup(fileDb, backupDir, 'manual');
  assert.ok(listBackups(backupDir).some((b) => b.name === name));
  fileDb.close();

  // Backups keep the data but never carry login sessions.
  const { DatabaseSync } = require('node:sqlite');
  const copy = new DatabaseSync(path.join(backupDir, name), { readOnly: true });
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  assert.equal(Object.values(copy.prepare('PRAGMA integrity_check').get())[0], 'ok');
  copy.close();
});

// ---------------------------------------------------------------------------------------------
// Money: shifts, customer payments, supplier payments, expenses, finance report
// ---------------------------------------------------------------------------------------------
test('shift closing reconciles the cash drawer', async () => {
  // Close the shift the earlier tests ran in, with the drawer exactly right.
  // The owner takes the cash out and leaves 1,000 in the drawer for the next shift.
  const before = (await call('admin', 'GET', '/api/shifts/current')).data;
  const counted = before.summary.expected_cash;
  assert.equal(before.drawer.cash, counted, 'admin sees the cash in the drawer now');
  assert.equal(
    (await call('admin', 'POST', '/api/shifts/close', { counted_cash: 100, taken_out: 101 })).status, 400,
    'cannot take out more than was counted'
  );
  const closedFirst = await call('admin', 'POST', '/api/shifts/close', {
    counted_cash: counted, taken_out: counted - 1000, taken_out_note: 'المالك',
  });
  assert.equal(closedFirst.data.shift.difference, 0);
  assert.equal(closedFirst.data.shift.taken_out, counted - 1000);
  assert.equal(closedFirst.data.shift.taken_out_note, 'المالك');
  assert.equal(closedFirst.data.shift.left_in_drawer, 1000);
  const idle = (await call('admin', 'GET', '/api/shifts/current')).data;
  assert.equal(idle.drawer.cash, 1000, 'with no shift open, the drawer holds what the last shift left');
  assert.equal(idle.drawer.last_taken_out.taken_out, counted - 1000);
  assert.equal((await call('ph', 'GET', '/api/shifts/current')).data.drawer, undefined, 'blind count when opening');
  assert.equal((await call('ph', 'POST', '/api/shifts/open', {})).status, 400, 'the opening count is required');
  assert.equal((await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: 1, quantity: 1 }] })).status, 409);
  const finBefore = (await call('admin', 'GET', '/api/reports/finance')).data;
  const receivablesBefore = finBefore.receivables;

  const med = (await call('admin', 'POST', '/api/medicines', {
    name: 'دواء الصندوق', sell_price: 100, cost_price: 60, initial_quantity: 100, expiry_date: v.today(300),
  })).data;
  const item = (quantity) => [{ medicine_id: med.id, quantity }];
  const reopened = (await call('ph', 'POST', '/api/shifts/open', { opening_cash: 1000 })).data.shift;
  assert.equal(reopened.carried_cash, 1000);
  assert.equal(reopened.opening_difference, 0);

  // Cash 200, bank 100, credit 300 with 50 down.
  const cashSale = (await call('ph', 'POST', '/api/sales', { items: item(2), paid: 500 })).data;
  assert.equal(cashSale.change_due, 300);
  assert.deepEqual(cashSale.payments.map((p) => [p.amount, p.method]), [[200, 'cash']]);
  const bankSale = (await call('ph', 'POST', '/api/sales', { items: item(1), payment_method: 'bank' })).data;
  assert.deepEqual(bankSale.payments.map((p) => [p.amount, p.method]), [[100, 'bank']]);
  const cust = (await call('ph', 'POST', '/api/customers', { name: 'عميل الدين' })).data;
  const credit = (await call('ph', 'POST', '/api/sales', {
    items: item(3), payment_method: 'credit', customer_id: cust.id, paid: 50,
  })).data;
  assert.equal(credit.paid, 50);

  // Debt collection is logged per payment, with who took it and how.
  await call('ph', 'POST', `/api/sales/${credit.id}/pay`, { amount: 100, method: 'bank' });
  const afterPay = (await call('ph', 'POST', `/api/sales/${credit.id}/pay`, { amount: 50 })).data;
  assert.equal(afterPay.paid, 200);
  assert.deepEqual(afterPay.payments.map((p) => [p.amount, p.method]), [[50, 'cash'], [100, 'bank'], [50, 'cash']]);
  assert.ok(afterPay.payments.every((p) => p.user_name === 'سارة'));
  assert.equal((await call('ph', 'POST', `/api/sales/${credit.id}/pay`, { amount: 101 })).status, 400);

  // Returning the cash sale takes the cash back out of the drawer.
  const returned = (await call('admin', 'POST', `/api/sales/${cashSale.id}/return`, { reason: 'تجربة' })).data;
  assert.deepEqual(returned.payments.map((p) => [p.amount, p.method]), [[200, 'cash'], [-200, 'cash']]);

  // Expenses: only the one paid from the drawer affects the count.
  assert.equal((await call('ph', 'POST', '/api/expenses', { category: 'x', amount: 5, method: 'drawer' })).status, 403);
  assert.equal((await call('ph', 'GET', '/api/expenses')).status, 403);
  assert.equal((await call('admin', 'POST', '/api/expenses', { category: 'x', amount: 0, method: 'bank' })).status, 400);
  assert.equal((await call('admin', 'POST', '/api/expenses', { category: 'x', amount: 5, method: 'wallet' })).status, 400);
  const drawerExp = await call('admin', 'POST', '/api/expenses', { category: 'نقل وترحيل', description: 'توصيل', amount: 30, method: 'drawer' });
  assert.equal(drawerExp.status, 200, JSON.stringify(drawerExp.data));
  const rent = (await call('admin', 'POST', '/api/expenses', { category: 'إيجار', amount: 500, method: 'bank', expense_date: v.today() })).data;
  const mistake = (await call('admin', 'POST', '/api/expenses', { category: 'أخرى', amount: 7, method: 'cash' })).data;
  assert.equal((await call('admin', 'DELETE', `/api/expenses/${mistake.id}`, {})).status, 200);

  // Supplier debt: receive 10 x 60 = 600, pay 100 from the drawer and 200 by bank -> 300 still owed.
  const sup = (await call('admin', 'POST', '/api/suppliers', { name: 'مورد الدين' })).data;
  const po = (await call('admin', 'POST', '/api/purchase-orders', {
    supplier_id: sup.id, status: 'ordered', items: [{ medicine_id: med.id, quantity: 10, cost_price: 60 }],
  })).data;
  assert.equal((await call('admin', 'POST', `/api/purchase-orders/${po.id}/payments`, { amount: 10, method: 'bank' })).status, 400, 'not received yet');
  await call('admin', 'POST', `/api/purchase-orders/${po.id}/receive`, {
    items: [{ medicine_id: med.id, quantity: 10, cost_price: 60, expiry_date: v.today(400) }],
  });
  assert.equal((await call('ph', 'POST', `/api/purchase-orders/${po.id}/payments`, { amount: 10, method: 'drawer' })).status, 403);
  assert.equal((await call('admin', 'POST', `/api/purchase-orders/${po.id}/payments`, { amount: 100, method: 'drawer' })).status, 200);
  assert.equal((await call('admin', 'POST', `/api/purchase-orders/${po.id}/payments`, { amount: 200, method: 'bank' })).status, 200);
  assert.equal((await call('admin', 'POST', `/api/purchase-orders/${po.id}/payments`, { amount: 301, method: 'bank' })).status, 400);
  const extra = await call('admin', 'POST', `/api/purchase-orders/${po.id}/payments`, { amount: 40, method: 'cash' });
  assert.equal(extra.data.due, 260);
  const poNow = (await call('admin', 'GET', `/api/purchase-orders/${po.id}`)).data;
  assert.equal(poNow.paid, 340);
  assert.equal(poNow.payments.length, 3);
  // Undo the last payment (entered by mistake).
  assert.equal((await call('admin', 'DELETE', `/api/supplier-payments/${poNow.payments[2].id}`, {})).status, 200);
  assert.equal((await call('admin', 'GET', `/api/purchase-orders/${po.id}`)).data.paid, 300);
  const supRow = (await call('admin', 'GET', '/api/suppliers')).data.find((s) => s.id === sup.id);
  assert.equal(supRow.balance, 300);
  const payables = (await call('admin', 'GET', '/api/payables')).data;
  assert.ok(payables.orders.some((o) => o.id === po.id && o.due === 300));
  // A pharmacist sees none of it.
  const phPo = (await call('ph', 'GET', `/api/purchase-orders/${po.id}`)).data;
  assert.equal(phPo.paid, undefined);
  assert.equal(phPo.payments, undefined);
  assert.equal((await call('ph', 'GET', '/api/suppliers')).data.find((s) => s.id === sup.id).balance, undefined);
  assert.equal((await call('ph', 'GET', '/api/payables')).status, 403);
  assert.equal((await call('ph', 'GET', '/api/reports/finance')).status, 403);
  assert.equal((await call('ph', 'GET', '/api/shifts')).status, 403);

  // Drawer: 1000 + 200 + 50 + 50 - 200 (refund) - 30 (expense) - 100 (supplier) = 970.
  const phView = (await call('ph', 'GET', '/api/shifts/current')).data;
  assert.equal(phView.summary.expected_cash, undefined, 'blind count: the cashier does not see the expected amount');
  assert.equal(phView.summary.cash_received, undefined);
  const adminView = (await call('admin', 'GET', '/api/shifts/current')).data;
  assert.equal(adminView.summary.expected_cash, 970);
  assert.equal(adminView.summary.bank_received, 200);
  assert.equal(adminView.summary.unpaid_credit, 100);

  assert.equal((await call('ph', 'POST', '/api/shifts/close', {})).status, 400, 'the count is required');
  const closed = await call('ph', 'POST', '/api/shifts/close', { counted_cash: 950, notes: 'ناقص 20' });
  assert.equal(closed.status, 200, JSON.stringify(closed.data));
  assert.equal(closed.data.shift.expected_cash, 970);
  assert.equal(closed.data.shift.difference, -20);
  assert.equal(closed.data.shift.closed_by_name, 'سارة');
  assert.equal((await call('ph', 'POST', '/api/shifts/close', { counted_cash: 1 })).status, 409);
  assert.equal(closed.data.shift.taken_out, 0, 'nothing taken out: all the cash stays in the drawer');
  assert.equal(closed.data.shift.left_in_drawer, 950);

  // With the drawer closed: no cash may move, and what was counted cannot be deleted.
  assert.equal((await call('ph', 'POST', '/api/sales', { items: item(1) })).status, 409);
  assert.equal((await call('ph', 'POST', `/api/sales/${credit.id}/pay`, { amount: 10 })).status, 409);
  assert.equal((await call('ph', 'POST', `/api/sales/${credit.id}/pay`, { amount: 10, method: 'bank' })).status, 200);
  assert.equal((await call('admin', 'POST', '/api/expenses', { category: 'x', amount: 5, method: 'drawer' })).status, 409);
  assert.equal((await call('admin', 'DELETE', `/api/expenses/${drawerExp.data.id}`, {})).status, 400);
  assert.equal((await call('admin', 'DELETE', `/api/supplier-payments/${poNow.payments[0].id}`, {})).status, 400);

  const list = (await call('admin', 'GET', '/api/shifts')).data.rows;
  assert.equal(list[0].difference, -20);
  const detail = (await call('admin', 'GET', `/api/shifts/${list[0].id}`)).data;
  assert.equal(detail.summary.expected_cash, 970);
  assert.equal(detail.expenses.length, 1);
  assert.equal(detail.supplier_payments.length, 1);
  assert.equal(detail.payments.length, 6);

  // Finance report: net profit counts expenses; debts both ways are visible.
  const fin = (await call('admin', 'GET', `/api/reports/finance?from=${v.today()}&to=${v.today()}`)).data;
  assert.equal(fin.profit.expenses, 530);
  assert.equal(fin.profit.net_profit, v.round2(fin.profit.gross_profit - 530 - fin.profit.stock_losses));
  assert.ok(fin.expenses_by_category.some((c) => c.category === 'إيجار' && c.total === 500));
  assert.equal(fin.cash_flow.supplier_paid, 300);
  assert.equal(fin.cash_flow.net, v.round2(fin.cash_flow.money_in - 300 - 530));
  assert.equal(fin.receivables, v.round2(receivablesBefore + 90));
  assert.equal(fin.payables, v.round2(finBefore.payables + 300));
  assert.equal(fin.shifts.shortage, 20);
  assert.equal(fin.shifts.taken_out, counted - 1000);
  assert.equal(fin.shifts.drawer_now, 950);
  assert.equal(rent.method, 'bank');

  // Cash left in the drawer between shifts is checked when the next shift opens: 50 went missing.
  const next = (await call('ph', 'POST', '/api/shifts/open', { opening_cash: 900 })).data.shift;
  assert.equal(next.carried_cash, 950);
  assert.equal(next.opening_difference, -50);
  const nextView = (await call('admin', 'GET', '/api/shifts/current')).data;
  assert.equal(nextView.summary.expected_cash, 900, 'the drawer is counted from what was found at opening');
  const fin2 = (await call('admin', 'GET', `/api/reports/finance?from=${v.today()}&to=${v.today()}`)).data;
  assert.equal(fin2.shifts.shortage, 70, 'shortage at closing (20) + shortage found at opening (50)');
  assert.equal((await call('ph', 'POST', '/api/shifts/close', { counted_cash: 900, taken_out: 900 })).data.shift.left_in_drawer, 0);
});

test('upgrade: invoices made before money tracking get payment and refund rows', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const file = path.join(backupDir, 'old.sqlite');
  openDatabase(file).close();
  const old = new DatabaseSync(file);
  old.exec(`
    INSERT INTO sales (id, user_id, subtotal, total, paid, payment_method, status) VALUES (1, 1, 100, 100, 100, 'cash', 'completed');
    INSERT INTO sales (id, user_id, subtotal, total, paid, payment_method, status) VALUES (2, 1, 300, 300, 120, 'credit', 'completed');
    INSERT INTO sales (id, user_id, subtotal, total, paid, payment_method, status, returned_by, returned_at)
      VALUES (3, 1, 50, 50, 50, 'bank', 'returned', 1, '2026-01-02 10:00:00');
    PRAGMA user_version = 1;
  `);
  old.close();
  const upgraded = openDatabase(file);
  const rows = upgraded.prepare('SELECT sale_id, amount, method FROM sale_payments ORDER BY sale_id, id').all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { sale_id: 1, amount: 100, method: 'cash' },
    { sale_id: 2, amount: 120, method: 'cash' },
    { sale_id: 3, amount: 50, method: 'bank' },
    { sale_id: 3, amount: -50, method: 'bank' },
  ]);
  upgraded.close();
  // Opening it again must not duplicate anything.
  const again = openDatabase(file);
  assert.equal(again.prepare('SELECT COUNT(*) AS n FROM sale_payments').get().n, 4);
  again.close();
});

test('bankak transfers: last 4 digits, admin list and matching', async () => {
  await call('admin', 'POST', '/api/shifts/open', { opening_cash: 0 });
  const med = (await call('admin', 'GET', '/api/medicines?q=' + encodeURIComponent('دواء الصندوق'))).data[0];
  const items = [{ medicine_id: med.id, quantity: 1 }];
  const before = (await call('admin', 'GET', `/api/bank-transfers?from=${v.today()}&to=${v.today()}`)).data.summary;

  // The number is optional, but if given it must be 4-20 letters/digits. Leading zeros are kept.
  assert.equal((await call('ph', 'POST', '/api/sales', { items, payment_method: 'bank', bank_ref: '123' })).status, 400);
  assert.equal((await call('ph', 'POST', '/api/sales', { items, payment_method: 'bank', bank_ref: '123456789012345678901' })).status, 400);
  assert.equal((await call('ph', 'POST', '/api/sales', { items, payment_method: 'bank', bank_ref: '12#4' })).status, 400);
  // Several transfers: numbers separated by commas, spaces, "+" or "/"; each one must be valid.
  assert.equal((await call('ph', 'POST', '/api/sales', { items, payment_method: 'bank', bank_ref: '1234, 12' })).status, 400);
  const long = (await call('ph', 'POST', '/api/sales', { items, payment_method: 'bank', bank_ref: 'trx-١٢٣4، 5555 / 66666666+5555' })).data;
  assert.equal(long.payments[0].bank_ref, 'TRX1234, 5555, 66666666', 'upper-cased, dashes removed, repeats dropped');
  const withRef = (await call('ph', 'POST', '/api/sales', { items, payment_method: 'bank', bank_ref: '0042' })).data;
  assert.equal(withRef.payments[0].bank_ref, '0042');
  const arabic = (await call('ph', 'POST', '/api/sales', { items, payment_method: 'bank', bank_ref: '٠٠٤٢' })).data;
  assert.equal(arabic.payments[0].bank_ref, '0042', 'Arabic digits are stored as 0-9');
  const noRef = (await call('ph', 'POST', '/api/sales', { items, payment_method: 'bank' })).data;
  assert.equal(noRef.payments[0].bank_ref, null);
  // Ignored for cash.
  const cashSale = (await call('ph', 'POST', '/api/sales', { items, payment_method: 'cash', bank_ref: '9999' })).data;
  assert.equal(cashSale.payments[0].bank_ref, null);

  // A debt paid by Bankak carries its own number.
  const cust = (await call('ph', 'POST', '/api/customers', { name: 'عميل بنكك' })).data;
  const credit = (await call('ph', 'POST', '/api/sales', { items, payment_method: 'credit', customer_id: cust.id, paid: 0 })).data;
  assert.equal((await call('ph', 'POST', `/api/sales/${credit.id}/pay`, { amount: 40, method: 'bank', bank_ref: '77' })).status, 400);
  const paid = (await call('ph', 'POST', `/api/sales/${credit.id}/pay`, { amount: 40, method: 'bank', bank_ref: '7781' })).data;
  assert.equal(paid.payments.at(-1).bank_ref, '7781');

  assert.equal((await call('ph', 'GET', '/api/bank-transfers')).status, 403);
  const list = (await call('admin', 'GET', `/api/bank-transfers?from=${v.today()}&to=${v.today()}`)).data;
  assert.equal(list.summary.count, before.count + 5);
  assert.equal(list.summary.total, v.round2(before.total + 100 + 100 + 100 + 100 + 40));
  assert.equal(list.summary.missing_ref, before.missing_ref + 1);
  const mine = list.rows.filter((r) => [withRef.id, arabic.id, noRef.id, credit.id].includes(r.sale_id));
  assert.equal(mine.length, 4);
  assert.ok(mine.every((r) => r.user_name === 'سارة' && !r.matched_at));
  assert.equal(mine.find((r) => r.sale_id === credit.id).kind, 'debt');
  assert.equal(mine.find((r) => r.sale_id === credit.id).customer_name, 'عميل بنكك');
  assert.equal(mine.find((r) => r.sale_id === withRef.id).kind, 'sale');
  // The same digits twice on one day are flagged.
  assert.equal(mine.find((r) => r.sale_id === withRef.id).duplicate, true);
  assert.equal(mine.find((r) => r.sale_id === arabic.id).duplicate, true);
  assert.equal(mine.find((r) => r.sale_id === credit.id).duplicate, false);
  assert.equal(list.rows.find((r) => r.sale_id === long.id).duplicate, false, 'one row repeating its own number is not a duplicate');

  // Matching against the bank statement.
  const row = mine.find((r) => r.sale_id === withRef.id);
  assert.equal((await call('ph', 'POST', `/api/bank-transfers/${row.id}/match`, { matched: true })).status, 403);
  assert.equal((await call('admin', 'POST', `/api/bank-transfers/${row.id}/match`, { matched: true })).status, 200);
  const q = `from=${v.today()}&to=${v.today()}`;
  const matched = (await call('admin', 'GET', `/api/bank-transfers?${q}&status=matched`)).data;
  assert.ok(matched.rows.some((r) => r.id === row.id && r.matched_by_name));
  assert.equal(matched.summary.matched_count, before.matched_count + 1);
  const unmatched = (await call('admin', 'GET', `/api/bank-transfers?${q}&status=unmatched`)).data.rows;
  assert.ok(!unmatched.some((r) => r.id === row.id));
  await call('admin', 'POST', `/api/bank-transfers/${row.id}/match`, { matched: false });
  assert.ok((await call('admin', 'GET', `/api/bank-transfers?${q}&status=unmatched`)).data.rows.some((r) => r.id === row.id));

  // The admin can fill in or correct the digits.
  const blank = mine.find((r) => r.sale_id === noRef.id);
  assert.ok((await call('admin', 'GET', `/api/bank-transfers?${q}&status=noref`)).data.rows.some((r) => r.id === blank.id));
  assert.equal((await call('admin', 'PUT', `/api/bank-transfers/${blank.id}`, { bank_ref: 'ab' })).status, 400);
  assert.equal((await call('admin', 'PUT', `/api/bank-transfers/${blank.id}`, { bank_ref: '5150' })).status, 200);
  assert.equal((await call('admin', 'GET', `/api/sales/${noRef.id}`)).data.payments[0].bank_ref, '5150');
  // Cash payments are not bank transfers.
  const cashPaymentId = db.prepare("SELECT id FROM sale_payments WHERE sale_id = ?").get(cashSale.id).id;
  assert.equal((await call('admin', 'POST', `/api/bank-transfers/${cashPaymentId}/match`, { matched: true })).status, 404);
});
