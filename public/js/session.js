// Session watch: logs the user out after an hour without using the system, and keeps the server told
// that this page is still open (when it stops, e.g. the browser was closed, the server ends the session).
import { api, html, $, modal } from './core.js';

const IDLE_MS = 60 * 60 * 1000; // same as IDLE_MS in server/api/auth.js
const WARN_MS = 60 * 1000; // warn this long before logging out
const BEAT_MS = 60 * 1000; // check-in interval (the server allows 5 minutes of silence)
const SHARED_KEY = 'pharmacy:last-activity'; // shared by the tabs of this browser
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input', 'mousemove'];

let lastActivity = 0;
let activeSinceBeat = false;
let lastShared = 0;
let timers = [];
let warning = null;
let onLogout = null;

/** Last activity in any tab of this browser, so an idle tab does not log out a user working in another. */
function sharedActivity() {
  try {
    return Number(localStorage.getItem(SHARED_KEY)) || 0;
  } catch {
    return 0;
  }
}

function markActive() {
  const now = Date.now();
  // Coming back after the limit (e.g. the PC slept, so the timers did not run): log out, don't extend.
  if (now - lastActivity >= IDLE_MS && now - sharedActivity() >= IDLE_MS && timers.length) return void check();
  lastActivity = now;
  activeSinceBeat = true;
  if (now - lastShared > 5000) {
    lastShared = now;
    try {
      localStorage.setItem(SHARED_KEY, String(now));
    } catch {}
  }
  if (warning) closeWarning();
}

function heartbeat() {
  const active = activeSinceBeat;
  activeSinceBeat = false;
  // A 401 here fires 'auth-required' (see core.js), which shows the login screen.
  api('POST', '/api/heartbeat', { active }, { background: true }).catch(() => {});
}

function closeWarning() {
  const w = warning;
  warning = null;
  w?.close();
  heartbeat(); // tell the server right away, so it does not end the session first
}

function showWarning(msLeft) {
  let left = Math.ceil(msLeft / 1000);
  warning = modal({
    title: 'تنبيه عدم النشاط',
    body: html`<p>لم يتم استخدام النظام منذ فترة. سيتم تسجيل خروجك خلال <b data-left>${left}</b> ثانية.</p>`,
    actions: html`<button class="btn primary" data-close>البقاء متصلاً</button>`,
  });
  const tick = setInterval(() => {
    const el = warning && $('[data-left]', warning.root);
    if (!el) return clearInterval(tick);
    left = Math.max(0, left - 1);
    el.textContent = left;
  }, 1000);
}

async function check() {
  const last = Math.max(lastActivity, sharedActivity());
  const idle = Date.now() - last;
  if (idle >= IDLE_MS) {
    const done = onLogout;
    stopSessionWatch();
    try {
      await api('POST', '/api/logout', {}, { background: true });
    } catch {}
    done?.();
  } else if (idle >= IDLE_MS - WARN_MS && !warning) {
    showWarning(IDLE_MS - idle);
  } else if (idle < IDLE_MS - WARN_MS && warning) {
    // The user is working in another tab.
    const w = warning;
    warning = null;
    w.close();
  }
}

/** The user worked without touching this page (a code scanned with the phone into this PC's cart). */
export function noteActivity() {
  if (timers.length) markActive();
}

/** Start watching once the user is logged in. `logout` is called after the idle logout. */
export function startSessionWatch(logout) {
  stopSessionWatch();
  onLogout = logout;
  lastActivity = Date.now();
  markActive();
  ACTIVITY_EVENTS.forEach((e) => document.addEventListener(e, markActive, { capture: true, passive: true }));
  document.addEventListener('visibilitychange', onVisible);
  timers = [setInterval(check, 5000), setInterval(heartbeat, BEAT_MS)];
}

/** Stop watching (manual logout, session ended). */
export function stopSessionWatch() {
  ACTIVITY_EVENTS.forEach((e) => document.removeEventListener(e, markActive, { capture: true }));
  document.removeEventListener('visibilitychange', onVisible);
  timers.forEach(clearInterval);
  timers = [];
  onLogout = null;
  if (warning) {
    const w = warning;
    warning = null;
    w.close();
  }
}

// Back to the tab (or the PC woke up): check right away instead of waiting for the next timer.
function onVisible() {
  if (document.visibilityState !== 'visible') return;
  check();
  if (timers.length) heartbeat();
}
