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
  const pw = await call('admin', 'POST', '/api/me/password', { current_password: 'admin123', new_password: 'secret1' });
  assert.equal(pw.status, 200);

  const created = await call('admin', 'POST', '/api/users', {
    username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123',
  });
  assert.equal(created.status, 200);
  assert.equal((await call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' })).status, 200);
  assert.equal((await call('ph', 'GET', '/api/users')).status, 403);
  assert.equal((await call('ph', 'GET', '/api/reports/sales')).status, 403);
  assert.equal((await call('ph', 'GET', '/api/dashboard')).status, 200);
});

test('rejects non-JSON writes (CSRF guard)', async () => {
  const res = await fetch(base + '/api/login', { method: 'POST', body: 'username=admin' });
  assert.equal(res.status, 415);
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
  const sale = await call('ph', 'POST', '/api/sales', {
    items: [{ medicine_id: paracetamol.id, quantity: 7 }],
    discount: 500, paid: 11000, payment_method: 'cash',
  });
  assert.equal(sale.status, 200, JSON.stringify(sale.data));
  saleId = sale.data.id;
  assert.equal(sale.data.subtotal, 10500);
  assert.equal(sale.data.total, 10000);
  assert.equal(sale.data.change_due, 1000);
  assert.equal(sale.data.invoice_no, String(saleId).padStart(6, '0'));
  assert.equal(sale.data.cost_total, undefined, 'pharmacist must not see cost');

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
  const sup = (await call('ph', 'POST', '/api/suppliers', { name: 'شركة الدواء', phone: '0123' })).data;
  const po = await call('ph', 'POST', '/api/purchase-orders', {
    supplier_id: sup.id, status: 'ordered', items: [{ medicine_id: amoxicillin.id, quantity: 50, cost_price: 1800 }],
  });
  assert.equal(po.status, 200, JSON.stringify(po.data));
  assert.equal(po.data.total, 90000);
  const missingExpiry = await call('ph', 'POST', `/api/purchase-orders/${po.data.id}/receive`, {
    items: [{ medicine_id: amoxicillin.id, quantity: 50, cost_price: 1800 }],
  });
  assert.equal(missingExpiry.status, 400);
  const rec = await call('ph', 'POST', `/api/purchase-orders/${po.data.id}/receive`, {
    supplier_invoice_no: 'INV-9',
    items: [{ medicine_id: amoxicillin.id, quantity: 48, cost_price: 1800, batch_no: 'B7', expiry_date: v.today(500) }],
  });
  assert.equal(rec.data.status, 'received');
  assert.equal(rec.data.total, 86400);
  const med = (await call('ph', 'GET', `/api/medicines/${amoxicillin.id}`)).data;
  assert.equal(med.stock, 8 - 2 + 48);
  assert.equal(med.cost_price, 1800);
});

test('stock adjustment cannot go negative', async () => {
  const med = (await call('ph', 'GET', `/api/medicines/${amoxicillin.id}`)).data;
  const batch = med.batches[0];
  const r = await call('ph', 'POST', `/api/batches/${batch.id}/adjust`, { quantity_change: -(batch.quantity + 1), reason: 'تالف' });
  assert.equal(r.status, 400);
  const ok = await call('ph', 'POST', `/api/batches/${batch.id}/adjust`, { quantity_change: -1, reason: 'تالف' });
  assert.equal(ok.status, 200);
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
  const name = createBackup(fileDb, backupDir, 'manual');
  assert.ok(listBackups(backupDir).some((b) => b.name === name));
  fileDb.close();
});
