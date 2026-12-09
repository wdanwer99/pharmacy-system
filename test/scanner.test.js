'use strict';
// Phone as a barcode scanner: the phone sends codes, the POS page of the same user receives them.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const { createCertificate } = require('../server/tls');

async function startServer() {
  const db = openDatabase(':memory:');
  const config = { httpsPort: 3443, phoneAddresses: () => ['192.168.1.10'] };
  const server = http.createServer(createApp({ db, config }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const jars = {};
  async function call(who, method, url, body) {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: jars[who] || '', 'X-Background': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) jars[who] = setCookie.split(';')[0];
    return { status: res.status, data: await res.json() };
  }
  await call('admin', 'POST', '/api/login', { username: 'admin', password: 'admin123' });
  await call('admin', 'POST', '/api/me/password', { current_password: 'admin123', new_password: 'secret1' });
  await call('admin', 'POST', '/api/users', { username: 'sara', full_name: 'سارة', role: 'pharmacist', password: 'pharm123' });
  await call('ph', 'POST', '/api/login', { username: 'sara', password: 'pharm123' });
  await call('ph', 'POST', '/api/me/password', { current_password: 'pharm123', new_password: 'pharm456' });
  await call('phone', 'POST', '/api/login', { username: 'admin', password: 'secret1' }); // the admin's phone
  await call('admin', 'POST', '/api/medicines', { name: 'Panadol', barcode: '6281234567890', sell_price: 100 });
  const raw = (url, who, signal) => fetch(base + url, { headers: { Cookie: jars[who] || '' }, signal });
  return { call, raw, close: () => server.close() };
}

const STATION = 'a'.repeat(32);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('a code scanned on the phone reaches the waiting POS page of the same user', async () => {
  const s = await startServer();
  try {
    // No POS open yet: the phone sees no station and cannot send.
    assert.deepEqual((await s.call('phone', 'GET', '/api/scanner/stations')).data.stations, []);
    assert.equal((await s.call('phone', 'POST', '/api/scanner/scan', { station: STATION, code: '6281234567890' })).status, 409);

    const waiting = s.call('admin', 'GET', `/api/scanner/wait?station=${STATION}&after=0`);
    await sleep(50);
    const list = (await s.call('phone', 'GET', '/api/scanner/stations')).data;
    assert.deepEqual(list.stations.map((x) => x.id), [STATION]);
    assert.equal(list.stations[0].label, 'الكمبيوتر الرئيسي');

    const sent = await s.call('phone', 'POST', '/api/scanner/scan', { station: STATION, code: ' 6281234567890 ' });
    assert.equal(sent.status, 200);
    assert.equal(sent.data.name, 'Panadol');
    const got = await waiting;
    assert.deepEqual(got.data.codes, [{ seq: 1, code: '6281234567890' }]);

    // An unknown code is refused on the phone and never reaches the POS.
    const unknown = await s.call('phone', 'POST', '/api/scanner/scan', { station: STATION, code: '999' });
    assert.equal(unknown.status, 404);
  } finally {
    s.close();
  }
});

test('codes are kept until the POS confirms them, and sent again if the reply was lost', async () => {
  const s = await startServer();
  try {
    // The POS asks, then (say) its reply is lost; the code is still there on the next ask with the same `after`.
    const first = s.call('admin', 'GET', `/api/scanner/wait?station=${STATION}&after=0`);
    await sleep(50);
    await s.call('phone', 'POST', '/api/scanner/scan', { station: STATION, code: '6281234567890' });
    assert.equal((await first).data.codes.length, 1);
    const again = await s.call('admin', 'GET', `/api/scanner/wait?station=${STATION}&after=0`);
    assert.deepEqual(again.data.codes.map((c) => c.seq), [1]);

    // Confirmed with after=1: the next ask waits for a new code instead of repeating it.
    const next = s.call('admin', 'GET', `/api/scanner/wait?station=${STATION}&after=1`);
    await sleep(50);
    await s.call('phone', 'POST', '/api/scanner/scan', { station: STATION, code: '6281234567890' });
    assert.deepEqual((await next).data.codes.map((c) => c.seq), [2]);
  } finally {
    s.close();
  }
});

test('a phone only sees and sends to POS pages of its own user', async () => {
  const s = await startServer();
  try {
    const waiting = s.call('ph', 'GET', `/api/scanner/wait?station=${STATION}&after=0`); // the pharmacist's POS
    await sleep(50);
    assert.deepEqual((await s.call('phone', 'GET', '/api/scanner/stations')).data.stations, []);
    assert.equal((await s.call('phone', 'POST', '/api/scanner/scan', { station: STATION, code: '6281234567890' })).status, 409);
    await s.call('ph', 'POST', '/api/scanner/leave', { station: STATION });
    assert.deepEqual((await waiting).data.codes, []);
    assert.equal((await s.call('anon', 'GET', '/api/scanner/stations')).status, 401);
  } finally {
    s.close();
  }
});

test('leaving the POS page stops the phone from sending there', async () => {
  const s = await startServer();
  try {
    const waiting = s.call('admin', 'GET', `/api/scanner/wait?station=${STATION}&after=0`);
    await sleep(50);
    await s.call('admin', 'POST', '/api/scanner/leave', { station: STATION });
    assert.deepEqual((await waiting).data.codes, []);
    assert.deepEqual((await s.call('phone', 'GET', '/api/scanner/stations')).data.stations, []);
    assert.equal((await s.call('phone', 'POST', '/api/scanner/scan', { station: STATION, code: '6281234567890' })).status, 409);
  } finally {
    s.close();
  }
});

test('a second tab with the same station id makes the first one take a new id', async () => {
  const s = await startServer();
  try {
    const first = s.call('admin', 'GET', `/api/scanner/wait?station=${STATION}&after=0`);
    await sleep(50);
    const second = s.call('admin', 'GET', `/api/scanner/wait?station=${STATION}&after=0`);
    assert.equal((await first).data.replaced, true);
    await s.call('admin', 'POST', '/api/scanner/leave', { station: STATION });
    assert.equal((await second).data.replaced, undefined);
  } finally {
    s.close();
  }
});

test('the POS page gets the HTTPS addresses to open on the phone', async () => {
  const s = await startServer();
  try {
    const info = (await s.call('admin', 'GET', '/api/scanner/info')).data;
    assert.deepEqual(info.urls, ['https://192.168.1.10:3443/#/scanner']);
    assert.equal((await s.call('admin', 'GET', '/api/scanner/wait?station=bad!&after=0')).status, 400);
  } finally {
    s.close();
  }
});

test('the self-made HTTPS certificate is valid and covers the given addresses', () => {
  const { key, cert } = createCertificate(['localhost', '127.0.0.1', '192.168.1.10']);
  const x = new crypto.X509Certificate(cert);
  assert.ok(x.verify(x.publicKey), 'self-signed signature checks out');
  assert.ok(x.checkPrivateKey(crypto.createPrivateKey(key)));
  assert.equal(x.checkHost('localhost'), 'localhost');
  assert.equal(x.checkIP('192.168.1.10'), '192.168.1.10');
  const days = (new Date(x.validTo) - Date.now()) / 86400000;
  assert.ok(days > 790 && days <= 800, 'within the 825-day limit phones accept');
});

test('a reloaded POS page (its old request dropped) keeps its station id', async () => {
  const s = await startServer();
  try {
    const login = await s.call('admin', 'GET', '/api/me'); // reuse the admin cookie for a raw request
    assert.equal(login.status, 200);
    const ctrl = new AbortController();
    const old = s.raw(`/api/scanner/wait?station=${STATION}&after=0`, 'admin', ctrl.signal).catch(() => 'aborted');
    await sleep(50);
    ctrl.abort(); // the browser drops the request on reload
    assert.equal(await old, 'aborted');
    await sleep(50);
    const fresh = s.call('admin', 'GET', `/api/scanner/wait?station=${STATION}&after=0`);
    await sleep(50);
    await s.call('admin', 'POST', '/api/scanner/leave', { station: STATION });
    assert.equal((await fresh).data.replaced, undefined);
  } finally {
    s.close();
  }
});
