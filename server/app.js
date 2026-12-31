'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Router, HttpError, readBody, readJson, sendJson, serveStatic, parseCookies } = require('./http');
const auth = require('./api/auth');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
// The only routes usable while `must_change_password` is set.
const PASSWORD_CHANGE_ROUTES = new Set(['GET /api/me', 'POST /api/me/password', 'POST /api/logout', 'GET /api/settings',
  'POST /api/heartbeat']);

/** Build the request handler. `config` = { backupDir }. */
function createApp({ db, config }) {
  const router = new Router();
  auth.register(router, { db });
  const inventory = require('./api/inventory').register(router, { db, config });
  require('./api/sales').register(router, { db });
  require('./api/partners').register(router, { db, inventory });
  require('./api/reports').register(router, { db, config });
  require('./api/finance').register(router, { db });
  require('./api/supplier-accounts').register(router, { db });
  require('./api/needs').register(router, { db });
  require('./api/salaries').register(router, { db });
  require('./api/cash-exchanges').register(router, { db });
  require('./api/owner-debts').register(router, { db });
  require('./api/customer-debts').register(router, { db });
  require('./api/scanner').register(router, {
    db, httpsPort: config.httpsPort || 0, phoneAddresses: config.phoneAddresses || (() => []),
  });

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');

    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });
      if (!serveStatic(PUBLIC_DIR, pathname, res)) sendJson(res, 404, { error: 'غير موجود' });
      return;
    }

    try {
      const m = router.match(req.method, pathname);
      if (!m) throw new HttpError(404, 'المسار غير موجود');
      if (m.methodNotAllowed) throw new HttpError(405, 'Method not allowed');

      // Writes must be JSON, and file uploads application/octet-stream: a cross-site form can send neither,
      // which blocks CSRF on top of SameSite cookies.
      const { upload } = m.route;
      const contentType = String(req.headers['content-type'] || '');
      if (upload && !contentType.startsWith('application/octet-stream')) {
        throw new HttpError(415, 'Content-Type must be application/octet-stream');
      }
      if (!upload && req.method !== 'GET' && !contentType.includes('application/json')) {
        throw new HttpError(415, 'Content-Type must be application/json');
      }

      const token = parseCookies(req.headers.cookie).sid;
      // X-Background: 1 = a timed refresh the page made by itself, not something the user did.
      const background = req.headers['x-background'] === '1' || m.route.pattern === '/api/heartbeat';
      const user = auth.userFromToken(db, token, { background });
      const { access } = m.route;
      if (access !== 'public' && !user) throw new HttpError(401, 'يرجى تسجيل الدخول');
      if (access === 'admin' && user.role !== 'admin') throw new HttpError(403, 'هذه العملية متاحة للمدير فقط');
      // A temporary password (first login / admin reset) only allows changing it — enforced here, not just in the UI.
      if (user?.must_change_password && !PASSWORD_CHANGE_ROUTES.has(`${req.method} ${m.route.pattern}`)) {
        throw new HttpError(403, 'يجب تغيير كلمة المرور أولاً');
      }

      const body = upload ? await readBody(req, upload.limit) : req.method === 'GET' ? {} : await readJson(req);
      const cookies = [];
      const result = await m.route.handler({
        req,
        res,
        user,
        token,
        params: m.params,
        query: Object.fromEntries(url.searchParams),
        body,
        setCookie: (c) => cookies.push(c),
      });

      if (result && result.__download) {
        let stat;
        try {
          stat = fs.statSync(result.__download);
        } catch {
          throw new HttpError(404, 'الملف غير موجود');
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': stat.size,
          'Content-Disposition': `attachment; filename="${result.name}"`,
        });
        fs.createReadStream(result.__download).pipe(res);
        return;
      }
      // A file built in memory: { __attachment: text, name, type }.
      if (result && typeof result.__attachment === 'string') {
        const body = Buffer.from(result.__attachment, 'utf8');
        res.writeHead(200, {
          'Content-Type': result.type || 'application/octet-stream',
          'Content-Length': body.length,
          'Content-Disposition': `attachment; filename="${result.name}"`,
          'Cache-Control': 'no-store',
        });
        res.end(body);
        return;
      }
      sendJson(res, 200, result, cookies.length ? { 'Set-Cookie': cookies } : {});
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message, details: err.details });
      } else if (/UNIQUE constraint failed/.test(err?.message)) {
        sendJson(res, 400, { error: 'القيمة مستخدمة مسبقاً (مكررة)' });
      } else {
        console.error(new Date().toISOString(), req.method, pathname, err);
        sendJson(res, 500, { error: 'حدث خطأ غير متوقع في الخادم' });
      }
    }
  };
}

module.exports = { createApp };
