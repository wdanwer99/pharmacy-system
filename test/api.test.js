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
  assert.ok([...alerts.expired, ...alerts.expiring, ...alerts.low_stock].every((x) => x.cost_price === undefined));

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
  const free = await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: paracetamol.id, quantity: 1, unit_price: 0 }] });
  assert.equal(free.status, 200, JSON.stringify(free.data));
  assert.equal(free.data.total, 1500, 'the price sent by a pharmacist is ignored');
  const disc = await call('ph', 'POST', '/api/sales', { items: [{ medicine_id: paracetamol.id, quantity: 1 }], discount: 100 });
  assert.equal(disc.status, 403);
  const adminPrice = await call('admin', 'POST', '/api/sales', { items: [{ medicine_id: paracetamol.id, quantity: 1, unit_price: 1200 }] });
  assert.equal(adminPrice.data.total, 1200);

  const mine = (await call('ph', 'GET', '/api/sales?mine=0')).data.rows;
  assert.ok(mine.length > 0 && mine.every((s) => s.user_name === 'سارة'));
  const recent = (await call('ph', 'GET', '/api/dashboard')).data.recent;
  assert.ok(recent.every((s) => s.user_name === 'سارة'));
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
