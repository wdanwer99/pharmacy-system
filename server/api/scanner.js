'use strict';
// Phone as a barcode scanner for a PC: the phone's camera reads the code and the server passes it to the
// point-of-sale screen the phone picked. Kept in memory only: nothing here needs to survive a restart.
//
// A POS page is a "station": it asks GET /api/scanner/wait in a loop (long polling) and gets the codes the
// phone sent. Scans are numbered; the station says the last one it handled (`after`), so a code is only
// dropped once the POS confirmed it, and a reply lost on the way is sent again.
const { HttpError, bad } = require('../http');
const v = require('../validate');

const WAIT_MS = 25 * 1000; // how long one wait request is held open
const ONLINE_MS = 40 * 1000; // a station that has not asked for this long is not on the POS page now
const FORGET_MS = 10 * 60 * 1000; // ...and after this long it is forgotten with any codes it did not take
const MAX_STATIONS_PER_USER = 10;
const MAX_QUEUE = 50;
const STATION_ID = /^[A-Za-z0-9-]{8,64}$/;

function register(router, { db, httpsPort = 0, phoneAddresses = () => [] }) {
  const stations = new Map(); // id -> { id, userId, label, seq, queue: [{ seq, code }], waiter, seen }

  function prune() {
    const now = Date.now();
    for (const [id, s] of stations) if (!s.waiter && now - s.seen > FORGET_MS) stations.delete(id);
  }

  function release(s, extra = {}) {
    const w = s.waiter;
    if (!w) return;
    s.waiter = null;
    clearTimeout(w.timer);
    w.resolve({ codes: s.queue.slice(), ...extra });
  }

  /** Which computer this is, from the address it connects from. */
  function labelFor(req) {
    const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    return ip === '127.0.0.1' || ip === '::1' ? 'الكمبيوتر الرئيسي' : `جهاز ${ip}`;
  }

  const online = (s) => !!s.waiter || Date.now() - s.seen < ONLINE_MS;

  // The POS page waits here for codes from the phone.
  router.get('/api/scanner/wait', 'user', ({ req, res, user, query }) => {
    const id = String(query.station || '');
    if (!STATION_ID.test(id)) throw bad('معرف نقطة البيع غير صحيح');
    const after = Math.max(0, Math.floor(Number(query.after) || 0));
    prune();
    let s = stations.get(id);
    if (s && s.userId !== user.id) {
      stations.delete(id); // another user now works in this tab: start clean, never hand over their codes
      s = null;
    }
    if (!s) {
      if ([...stations.values()].filter((x) => x.userId === user.id).length >= MAX_STATIONS_PER_USER) {
        const oldest = [...stations.values()].filter((x) => x.userId === user.id && !x.waiter)
          .sort((a, b) => a.seen - b.seen)[0];
        if (!oldest) throw new HttpError(429, 'نقاط بيع كثيرة مفتوحة بنفس الحساب');
        stations.delete(oldest.id);
      }
      // Number on from what the page already handled (the server may have restarted under an open page).
      s = { id, userId: user.id, label: labelFor(req), seq: after, queue: [], waiter: null, seen: Date.now() };
      stations.set(id, s);
    }
    s.seen = Date.now();
    s.label = labelFor(req);
    s.queue = s.queue.filter((x) => x.seq > after);
    // Another request is already waiting for this station: a second tab made from this one (a duplicated tab
    // keeps its id). The older tab takes a new id, so the two stop answering each other's requests.
    // (A reloaded page is not this case: the browser closed its old request, which cleared the waiter.)
    if (s.waiter) release(s, { codes: [], replaced: true });
    if (s.queue.length) return { codes: s.queue.slice() };
    return new Promise((resolve) => {
      const w = { resolve, timer: setTimeout(() => s.waiter === w && release(s), WAIT_MS) };
      s.waiter = w;
      res.on('close', () => { // the page went away (reload, closed tab) before an answer
        if (s.waiter === w) {
          s.waiter = null;
          clearTimeout(w.timer);
          s.seen = Date.now();
        }
      });
    });
  });

  // The POS page was closed: stop taking codes now rather than after ONLINE_MS. Codes not handled yet stay
  // queued for when it opens again.
  router.post('/api/scanner/leave', 'user', ({ user, body }) => {
    const s = stations.get(String(body.station || ''));
    if (s && s.userId === user.id) {
      release(s);
      s.seen = Date.now() - ONLINE_MS; // offline now, forgotten (with its queue) only after FORGET_MS
    }
    return { ok: true };
  });

  // The POS page: the addresses to open the scanner page at on a phone (empty: other devices cannot connect).
  router.get('/api/scanner/info', 'user', () => ({
    https_port: httpsPort,
    urls: httpsPort ? phoneAddresses().map((a) => `https://${a}:${httpsPort}/#/scanner`) : [],
  }));

  // The phone: which POS screens of this user are open now.
  router.get('/api/scanner/stations', 'user', ({ user }) => {
    prune();
    const list = [...stations.values()]
      .filter((s) => s.userId === user.id && online(s))
      .sort((a, b) => b.seen - a.seen)
      .map((s) => ({ id: s.id, label: s.label }));
    return { stations: list, https_port: httpsPort };
  });

  // The phone sends a code it read. Unknown codes stay on the phone (it shows the error), so the POS only
  // gets codes it can add to the cart.
  router.post('/api/scanner/scan', 'user', ({ user, body }) => {
    const code = v.text(body.code, 'الباركود', { required: true, max: 64 });
    const s = stations.get(String(body.station || ''));
    if (!s || s.userId !== user.id || !online(s)) {
      throw new HttpError(409, 'نقطة البيع غير مفتوحة على الكمبيوتر. افتح صفحة "نقطة البيع" عليه ثم أعد المحاولة');
    }
    const med = db.prepare('SELECT name FROM medicines WHERE barcode = ? AND active = 1').get(code);
    if (!med) throw new HttpError(404, 'لا يوجد دواء بهذا الباركود');
    if (s.queue.length >= MAX_QUEUE) throw new HttpError(429, 'الكمبيوتر لا يستقبل الأكواد الآن، تأكد أن نقطة البيع مفتوحة');
    s.queue.push({ seq: ++s.seq, code });
    release(s);
    return { ok: true, name: med.name };
  });

  return { stations };
}

module.exports = { register, WAIT_MS, ONLINE_MS };
