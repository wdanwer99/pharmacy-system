'use strict';
const { HttpError, bad, notFound } = require('../http');
const { hashPassword, verifyPassword, newToken, hashToken } = require('../security');
const v = require('../validate');

// A session lasts at most one working day; staff log in again the next morning.
const SESSION_HOURS = 12;
// ...and ends sooner after an hour without real use (clicks, typing, scans). Background refreshes don't count.
const IDLE_MS = 60 * 60 * 1000;
// An open page checks in every minute (POST /api/heartbeat). When it stops for this long, the browser was
// closed or the PC turned off, so the session ends — even if the browser restores its cookies on restart.
const ALIVE_MS = 5 * 60 * 1000;
const ROLES = ['admin', 'pharmacist'];
// Sidebar pages the admin may hide from pharmacists (ids of the non-admin entries of NAV in public/js/main.js).
const PHARMACIST_PAGES = ['dashboard', 'pos', 'scanner', 'shift', 'medicines', 'alerts', 'needs', 'sales', 'prescriptions',
  'customers', 'suppliers', 'purchases'];

// Simple in-memory login throttling: 10 failed attempts per username per 15 minutes.
const failures = new Map();
function tooManyFailures(key) {
  const now = Date.now();
  const list = (failures.get(key) || []).filter((t) => now - t < 15 * 60 * 1000);
  failures.set(key, list);
  return list.length >= 10;
}

const publicUser = (u) =>
  u && {
    id: u.id,
    username: u.username,
    full_name: u.full_name,
    role: u.role,
    active: u.active,
    can_edit_sale_price: u.can_edit_sale_price ? 1 : 0,
    must_change_password: u.must_change_password,
    created_at: u.created_at,
  };

function register(router, { db }) {
  router.post('/api/login', 'public', ({ body, setCookie }) => {
    const username = v.text(body.username, 'اسم المستخدم', { required: true, max: 50 });
    const password = String(body.password || '');
    const key = username.toLowerCase();
    if (tooManyFailures(key)) throw new HttpError(429, 'محاولات كثيرة خاطئة، حاول بعد 15 دقيقة');
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
      failures.get(key).push(Date.now());
      throw new HttpError(401, 'اسم المستخدم أو كلمة المرور غير صحيحة');
    }
    failures.delete(key);
    const token = newToken();
    const now = Date.now();
    const expires = now + SESSION_HOURS * 3600 * 1000;
    db.prepare('DELETE FROM sessions WHERE expires_at < ? OR last_active < ? OR last_seen < ?')
      .run(now, now - IDLE_MS, now - ALIVE_MS);
    db.prepare('INSERT INTO sessions (token, user_id, expires_at, last_active, last_seen) VALUES (?, ?, ?, ?, ?)')
      .run(hashToken(token), user.id, expires, now, now);
    // No Max-Age/Expires: a browser cookie that is dropped when the browser closes, never saved to disk.
    setCookie(`sid=${token}; HttpOnly; SameSite=Strict; Path=/`);
    return { user: publicUser(user) };
  });

  // The open page checks in every minute; `active` = the user did something since the last check.
  router.post('/api/heartbeat', 'user', ({ body, token }) => {
    if (body.active === true) {
      db.prepare('UPDATE sessions SET last_active = ? WHERE token = ?').run(Date.now(), hashToken(token));
    }
    return { ok: true };
  });

  router.post('/api/logout', 'user', ({ token, setCookie }) => {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(hashToken(token));
    setCookie('sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return { ok: true };
  });

  router.get('/api/me', 'user', ({ user }) => ({ user: publicUser(user) }));

  router.post('/api/me/password', 'user', ({ user, body, token }) => {
    const current = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    if (!verifyPassword(String(body.current_password || ''), current.password_hash)) {
      throw bad('كلمة المرور الحالية غير صحيحة');
    }
    const pw = String(body.new_password || '');
    if (pw.length < 6) throw bad('كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل');
    if (verifyPassword(pw, current.password_hash)) throw bad('كلمة المرور الجديدة يجب أن تختلف عن الحالية');
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(pw), user.id);
    // Log out every other device/browser that was using the old password.
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(user.id, hashToken(token));
    return { ok: true };
  });

  // ---- User management (admin only) ----
  router.get('/api/users', 'admin', () =>
    db.prepare('SELECT * FROM users ORDER BY id').all().map(publicUser)
  );

  router.post('/api/users', 'admin', ({ body }) => {
    const username = v.text(body.username, 'اسم المستخدم', { required: true, max: 50 });
    if (!/^[\w.\-]+$/.test(username)) throw bad('اسم المستخدم يجب أن يكون بالأحرف الإنجليزية أو الأرقام');
    const full_name = v.text(body.full_name, 'الاسم الكامل', { required: true, max: 100 });
    const role = ROLES.includes(body.role) ? body.role : 'pharmacist';
    const pw = String(body.password || '');
    if (pw.length < 6) throw bad('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw bad('اسم المستخدم مستخدم مسبقاً');
    const canEditPrice = role === 'pharmacist' ? v.bool(body.can_edit_sale_price) : 0;
    const r = db
      .prepare(
        'INSERT INTO users (username, full_name, password_hash, role, must_change_password, can_edit_sale_price) VALUES (?,?,?,?,1,?)'
      )
      .run(username, full_name, hashPassword(pw), role, canEditPrice);
    return publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid));
  });

  router.put('/api/users/:id', 'admin', ({ params, body, user, token }) => {
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(params.id));
    if (!target) throw notFound('المستخدم غير موجود');
    const full_name = v.text(body.full_name, 'الاسم الكامل', { required: true, max: 100 });
    const role = ROLES.includes(body.role) ? body.role : target.role;
    const active = body.active === undefined ? target.active : v.bool(body.active);
    if (target.id === user.id && (role !== 'admin' || !active)) {
      throw bad('لا يمكنك إلغاء صلاحية المدير أو تعطيل حسابك الحالي');
    }
    // Only meaningful for pharmacists (an admin can always change prices); kept as is when not sent.
    const canEditPrice = role !== 'pharmacist' ? 0
      : body.can_edit_sale_price === undefined ? target.can_edit_sale_price : v.bool(body.can_edit_sale_price);
    db.prepare('UPDATE users SET full_name = ?, role = ?, active = ?, can_edit_sale_price = ? WHERE id = ?')
      .run(full_name, role, active, canEditPrice, target.id);
    if (body.password) {
      const pw = String(body.password);
      if (pw.length < 6) throw bad('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
      // Resetting your own password here is a normal change; resetting someone else's forces them to pick a new one.
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?')
        .run(hashPassword(pw), target.id === user.id ? 0 : 1, target.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(target.id, hashToken(token));
    }
    if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    return publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(target.id));
  });

  // ---- Settings ----
  // The profit percentage is for admins only: with a sale price it gives the purchase price away.
  router.get('/api/settings', 'user', ({ user }) => {
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const all = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    if (user.role !== 'admin') delete all.default_markup_percent;
    return all;
  });

  router.put('/api/settings', 'admin', ({ body }) => {
    const allowed = ['pharmacy_name', 'pharmacy_address', 'pharmacy_phone', 'currency', 'receipt_footer',
      'expiry_alert_days', 'critical_expiry_days', 'receipt_width_mm', 'tax_number', 'pharmacist_hidden_pages', 'price_round_to'];
    const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    for (const k of allowed) {
      if (body[k] === undefined) continue;
      if (k === 'pharmacist_hidden_pages') {
        const list = Array.isArray(body[k]) ? body[k] : String(body[k]).split(',');
        const keys = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
        const unknown = keys.find((x) => !PHARMACIST_PAGES.includes(x));
        if (unknown) throw bad(`صفحة غير معروفة: ${unknown}`);
        up.run(k, keys.join(','));
        continue;
      }
      let val = v.text(body[k], k, { max: 300 }) ?? '';
      if (k === 'expiry_alert_days') val = String(v.int(val || 90, 'أيام تنبيه الصلاحية', { min: 1 }));
      if (k === 'critical_expiry_days') val = String(v.int(val || 7, 'أيام التنبيه العاجل للصلاحية', { min: 1 }));
      if (k === 'receipt_width_mm') val = ['58', '80'].includes(val) ? val : '80';
      // Empty or 0 = sale prices are not rounded.
      if (k === 'price_round_to') val = String(v.int(val.replace(/,/g, '') || 0, 'تقريب أسعار البيع') || '');
      up.run(k, val);
    }
    const rows = db.prepare('SELECT key, value FROM settings').all();
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  });
}

/**
 * Resolve the logged-in user from the session cookie, and record that the session is still in use.
 * `background` = a request the page made by itself (a timed refresh): it keeps the page's check-in alive
 * but is not user activity, so it never stops the session from ending after an hour without use.
 */
function userFromToken(db, token, { background = false } = {}) {
  if (!token) return null;
  const now = Date.now();
  const hash = hashToken(token);
  const row = db
    .prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ? AND s.last_active > ? AND s.last_seen > ? AND u.active = 1`
    )
    .get(hash, now, now - IDLE_MS, now - ALIVE_MS);
  if (!row) return null;
  if (background) db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?').run(now, hash);
  else db.prepare('UPDATE sessions SET last_seen = ?, last_active = ? WHERE token = ?').run(now, now, hash);
  return row;
}

module.exports = { register, userFromToken, IDLE_MS, ALIVE_MS };
