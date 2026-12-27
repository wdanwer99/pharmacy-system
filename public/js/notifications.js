// Sidebar badge read-state and the floating notifications shown once after signing in.
import { state, bgGET, html, $, num, money, stockText, today } from './core.js';
import { icon } from './icons.js';

// ---------- Storage (per user, per browser) ----------
const memory = new Map(); // fallback when localStorage is blocked
function load(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    if (v !== null) return JSON.parse(v);
  } catch {}
  return memory.has(key) ? memory.get(key) : fallback;
}
function save(key, value) {
  memory.set(key, value);
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}
function forget(key) {
  memory.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {}
}
const uid = () => state.user?.id ?? 0;

// ---------- Sidebar badges that count only new items ----------
// Each badge has a list of item ids (from /api/alert-keys). Opening its page marks every current id as seen;
// the badge then counts only ids that appear later, and is hidden (not "0") while there are none.
const seenKey = (badge) => `badge-seen-ids:${uid()}:${badge}`;
const latest = {}; // badge -> ids from the last refresh

/**
 * Show the number of ids not seen since the page was last opened. `open`: the user is on that page now,
 * so everything is seen. Ids that are no longer listed are forgotten, so an item that comes back counts again.
 */
export function updateBadge(badge, ids, open) {
  latest[badge] = ids;
  const now = new Set(ids);
  const seen = open ? ids : load(seenKey(badge), null)?.filter((k) => now.has(k)) ?? [];
  save(seenKey(badge), seen);
  const fresh = ids.length - seen.length;
  const el = $(`[data-badge="${badge}"]`);
  if (el) {
    el.textContent = fresh;
    el.hidden = fresh <= 0;
  }
}

/** The user opened the badge's page: everything listed now is seen. */
export function markBadgeSeen(badge) {
  if (latest[badge]) save(seenKey(badge), latest[badge]);
  const el = $(`[data-badge="${badge}"]`);
  if (el) el.hidden = true;
}

// ---------- Floating notifications, once per login ----------
const shownKey = () => `critical-shown:${uid()}`;
const SHOW = 3; // items listed on a card before "and N more"

function groups(d) {
  const list = [
    {
      id: 'out',
      tone: 'danger',
      title: (n) => `${num(n)} صنف نفد من المخزون`,
      href: '#/alerts',
      items: d.out_of_stock.map((m) => ({ text: html`<b>${m.name}</b>` })),
    },
    {
      id: 'expired',
      tone: 'danger',
      title: (n) => `${num(n)} تشغيلة منتهية الصلاحية ما زالت في المخزون — يجب سحبها من الرف`,
      href: '#/alerts',
      items: d.expired.map((b) => ({
        text: html`<b>${b.name}</b> — <span dir="ltr">${b.expiry_date}</span> · ${stockText(b.quantity, b)}`,
      })),
    },
    {
      id: 'soon',
      tone: 'warn',
      title: (n) => `${num(n)} تشغيلة تنتهي صلاحيتها خلال ${num(d.critical_expiry_days)} أيام`,
      href: '#/alerts',
      items: d.expiring_soon.map((b) => ({
        text: html`<b>${b.name}</b> — ${b.days_left === 0 ? 'اليوم' : `بعد ${num(b.days_left)} يوم`} · ${stockText(b.quantity, b)}`,
      })),
    },
  ];
  if (d.overdue_payments) {
    const items = d.overdue_payments.map((s) => ({
      supplier: s.id,
      text: html`<b>${s.name}</b> — ${money(s.balance)} · ${s.next_payment_date === today() ? 'اليوم' : html`منذ <span dir="ltr">${s.next_payment_date}</span>`}`,
    }));
    list.push({
      id: 'pay',
      tone: 'danger',
      title: (n) => `${num(n)} مورد حلّ موعد دفعته أو تأخر`,
      href: items.length === 1 ? `#/suppliers/${items[0].supplier}` : '#/suppliers',
      items,
    });
  }
  return list.filter((g) => g.items.length);
}

function container() {
  let box = $('#critical');
  if (!box) {
    box = document.createElement('div');
    box.id = 'critical';
    box.setAttribute('aria-live', 'assertive');
    document.body.append(box);
  }
  return box;
}

export function clearCritical() {
  $('#critical')?.remove();
}

function render(list) {
  const box = container();
  box.innerHTML = list
    .map(
      (g) => html`
        <section class="crit-card ${g.tone}" role="alert">
          <header>${icon('alert', 18)}<b>${g.title(g.items.length)}</b>
            <button type="button" class="crit-close" data-close-card aria-label="إغلاق" title="إغلاق">×</button></header>
          <ul>${g.items.slice(0, SHOW).map((it) => html`<li>${it.text}</li>`)}
            ${g.items.length > SHOW ? html`<li class="muted">و ${num(g.items.length - SHOW)} أخرى…</li>` : ''}</ul>
          <div class="crit-actions">
            <a class="btn sm primary" href="${g.href}" data-close-card>عرض</a>
            <button type="button" class="btn sm" data-close-card>تم الاطلاع</button>
          </div>
        </section>`
    )
    .join('');
  box.hidden = !list.length;
  box.querySelectorAll('[data-close-card]').forEach((el) =>
    el.addEventListener('click', () => {
      el.closest('.crit-card').remove();
      if (!box.children.length) box.hidden = true;
    })
  );
}

/** A new login: the floating notifications show again (once). Called on sign-in and sign-out. */
export function resetCritical() {
  forget(shownKey());
}

/**
 * Show what needs action now, once per login: right after signing in, not again on reloads, new tabs or
 * the regular refresh. Closing a card hides it until the next login; the sidebar badges show new items.
 */
export async function showCriticalOnce() {
  if (!state.user || load(shownKey(), false)) return;
  let d;
  try {
    d = await bgGET('/api/critical-alerts');
  } catch {
    return; // try again on the next refresh
  }
  if (!state.user || load(shownKey(), false)) return;
  save(shownKey(), true);
  render(groups(d));
}
