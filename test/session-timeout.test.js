'use strict';
// Sessions end when the browser is closed and after an hour without using the system.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const { IDLE_MS, ALIVE_MS } = require('../server/api/auth');

let server, base, db, cookie;

async function call(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: cookie || '', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return { status: res.status, setCookie, data: await res.json() };
}
const login = () => call('POST', '/api/login', { username: 'admin', password: 'admin123' });
const session = () => db.prepare('SELECT * FROM sessions').get();
const ago = (col, ms) => db.prepare(`UPDATE sessions SET ${col} = ?`).run(Date.now() - ms);

test.before(async () => {
  db = openDatabase(':memory:');
  server = http.createServer(createApp({ db, config: { backupDir: null } }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => db.prepare('DELETE FROM sessions').run());

test('the login cookie is dropped when the browser closes (no Max-Age / Expires)', async () => {
  const r = await login();
  assert.equal(r.status, 200);
  assert.match(r.setCookie, /^sid=/);
  assert.doesNotMatch(r.setCookie, /max-age|expires/i);
  assert.match(r.setCookie, /HttpOnly/);
});

test('an hour without use ends the session', async () => {
  await login();
  ago('last_active', IDLE_MS - 60 * 1000);
  assert.equal((await call('GET', '/api/me')).status, 200, 'still valid a minute before the limit');
  ago('last_active', IDLE_MS + 1000);
  assert.equal((await call('GET', '/api/me')).status, 401);
});

test('a real request counts as activity, background refreshes do not', async () => {
  await login();
  ago('last_active', 30 * 60 * 1000);
  const before = session().last_active;
  await call('GET', '/api/dashboard', undefined, { 'X-Background': '1' });
  assert.equal(session().last_active, before, 'a timed refresh must not keep the session alive');
  assert.ok(Date.now() - session().last_seen < 5000, 'but it shows the page is still open');
  await call('GET', '/api/dashboard');
  assert.ok(Date.now() - session().last_active < 5000);
});

test('the heartbeat reports activity only when the user did something', async () => {
  await login();
  ago('last_active', 30 * 60 * 1000);
  const before = session().last_active;
  assert.equal((await call('POST', '/api/heartbeat', { active: false })).status, 200);
  assert.equal(session().last_active, before);
  await call('POST', '/api/heartbeat', { active: true });
  assert.ok(Date.now() - session().last_active < 5000);
  // A heartbeat cannot bring back a session that already ended.
  ago('last_active', IDLE_MS + 1000);
  assert.equal((await call('POST', '/api/heartbeat', { active: true })).status, 401);
});

test('a page that stopped checking in (browser closed, PC off) ends the session', async () => {
  await login();
  ago('last_seen', ALIVE_MS - 60 * 1000);
  assert.equal((await call('GET', '/api/me')).status, 200);
  ago('last_seen', ALIVE_MS + 1000);
  assert.equal((await call('GET', '/api/me')).status, 401);
});

test('sessions from before this change end (users log in again)', async () => {
  await login();
  db.prepare('UPDATE sessions SET last_active = 0, last_seen = 0').run();
  assert.equal((await call('GET', '/api/me')).status, 401);
});
