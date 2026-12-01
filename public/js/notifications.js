// Sidebar badge read-state and floating notifications for problems that need action now.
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
const uid = () => state.user?.id ?? 0;

// ---------- Sidebar badges ----------
// A badge the user opened today stays hidden until tomorrow, then shows the full count again.
export const isBadgeSeen = (badge) => load(`badge-seen:${uid()}:${badge}`, '') === today();
export function markBadgeSeen(badge) {
  save(`badge-seen:${uid()}:${badge}`, today());
  const el = $(`[data-badge="${badge}"]`);
  if (el) el.hidden = true;
}

// ---------- Floating critical notifications ----------
const dismissedKey = () => `critical-dismissed:${uid()}`;
const SHOW = 3; // items listed on a card before "and N more"

function groups(d) {
  const list = [
    {
      id: 'expired',
      tone: 'danger',
      title: (n) => `${num(n)} تشغيلة منتهية الصلاحية ما زالت في المخزون — يجب سحبها من الرف`,
      href: '#/alerts',
      items: d.expired.map((b) => ({
        key: `x:${b.batch_id}`,
        text: html`<b>${b.name}</b> — <span dir="ltr">${b.expiry_date}</span> · ${stockText(b.quantity, b)}`,
      })),
    },
    {
      id: 'out',
      tone: 'danger',
      title: (n) => `${num(n)} صنف نفد من المخزون`,
      href: '#/alerts',
      items: d.out_of_stock.map((m) => ({ key: `o:${m.id}`, text: html`<b>${m.name}</b>` })),
    },
    {
      id: 'soon',
      tone: 'warn',
      title: (n) => `${num(n)} تشغيلة تنتهي صلاحيتها خلال ${num(d.critical_expiry_days)} أيام`,
      href: '#/alerts',
      items: d.expiring_soon.map((b) => ({
        key: `s:${b.batch_id}`,
        text: html`<b>${b.name}</b> — ${b.days_left === 0 ? 'اليوم' : `بعد ${num(b.days_left)} يوم`} · ${stockText(b.quantity, b)}`,
      })),
    },
  ];
  if (d.overdue_payments) {
    const items = d.overdue_payments.map((s) => ({
      key: `p:${s.id}:${s.next_payment_date}`,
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
  return list;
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
        <section class="crit-card ${g.tone}" role="alert" data-group="${g.id}">
          <header>${icon('alert', 18)}<b>${g.title(g.items.length)}</b>
            <button type="button" class="crit-close" data-dismiss aria-label="إخفاء" title="إخفاء">×</button></header>
          <ul>${g.items.slice(0, SHOW).map((it) => html`<li>${it.text}</li>`)}
            ${g.items.length > SHOW ? html`<li class="muted">و ${num(g.items.length - SHOW)} أخرى…</li>` : ''}</ul>
          <div class="crit-actions">
            <a class="btn sm primary" href="${g.href}" data-dismiss>عرض</a>
            <button type="button" class="btn sm" data-dismiss>تم الاطلاع</button>
          </div>
        </section>`
    )
    .join('');
  box.hidden = !list.length;
  box.querySelectorAll('[data-dismiss]').forEach((el) =>
    el.addEventListener('click', () => {
      const card = el.closest('.crit-card');
      const g = list.find((x) => x.id === card.dataset.group);
      const dismissed = new Set(load(dismissedKey(), []));
      g.items.forEach((it) => dismissed.add(it.key));
      save(dismissedKey(), [...dismissed]);
      card.remove();
      if (!box.children.length) box.hidden = true;
    })
  );
}

/** Fetch critical problems and show a card for each group that has items the user has not dismissed. */
export async function refreshCritical() {
  if (!state.user) return;
  let d;
  try {
    d = await bgGET('/api/critical-alerts');
  } catch {
    return;
  }
  const all = groups(d);
  // Forget dismissals for items that are no longer a problem, so they alert again if they come back.
  const current = new Set(all.flatMap((g) => g.items.map((it) => it.key)));
  const dismissed = new Set(load(dismissedKey(), []).filter((k) => current.has(k)));
  save(dismissedKey(), [...dismissed]);
  const list = all
    .map((g) => ({ ...g, items: g.items.filter((it) => !dismissed.has(it.key)) }))
    .filter((g) => g.items.length);
  render(list);
}
