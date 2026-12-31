// App shell: login, navigation and hash-based routing.
import { state, GET, bgGET, POST, html, $, $$, formData, busy, showError, toast, ROLE_LABELS, setTitle, installMoneyInputs } from './core.js';
import { icon } from './icons.js';
import { updateBadge, markBadgeSeen, showCriticalOnce, resetCritical, clearCritical } from './notifications.js';
import { startSessionWatch, stopSessionWatch } from './session.js';
import { installPasswordToggles } from './password-toggle.js';

// Badges that count only new items: opening the page marks what is listed as seen (see notifications.js).
const READ_ON_OPEN = ['alerts', 'needs'];

// Sidebar groups, by what the user is doing, in the order they appear.
const NAV_GROUPS = {
  sell: 'البيع',
  stock: 'المخزون والشراء',
  money: 'الصندوق والمال',
  reports: 'التقارير',
  admin: 'الإدارة',
};

// `id` of a non-admin entry is what the admin can hide from pharmacists (PHARMACIST_PAGES in server/api/auth.js).
// Entries of a group stay together; the group title shows only when the user can see one of its pages.
export const NAV = [
  { id: 'dashboard', href: '#/', label: 'الرئيسية', icon: 'home', group: 'sell' },
  { id: 'pos', href: '#/pos', label: 'نقطة البيع', icon: 'pos', key: 'F2', group: 'sell' },
  { id: 'scanner', href: '#/scanner', label: 'ماسح الهاتف', icon: 'barcode', group: 'sell' },
  { id: 'sales', href: '#/sales', label: 'الفواتير', icon: 'receipt', group: 'sell' },
  { id: 'prescriptions', href: '#/prescriptions', label: 'الوصفات الطبية', icon: 'rx', badge: 'rx', group: 'sell' },
  { id: 'customers', href: '#/customers', label: 'العملاء', icon: 'users', group: 'sell' },

  { id: 'medicines', href: '#/medicines', label: 'الأدوية والمخزون', icon: 'pill', group: 'stock' },
  { id: 'alerts', href: '#/alerts', label: 'التنبيهات', icon: 'alert', badge: 'alerts', group: 'stock' },
  { id: 'needs', href: '#/needs', label: 'الطلبية القادمة', icon: 'list', badge: 'needs', group: 'stock' },
  { id: 'purchases', href: '#/purchases', label: 'أوامر الشراء', icon: 'cart', group: 'stock' },
  { id: 'suppliers', href: '#/suppliers', label: 'الموردون', icon: 'truck', group: 'stock' },

  { id: 'shift', href: '#/shift', label: 'الوردية والصندوق', icon: 'cash', group: 'money' },
  { href: '#/bank', label: 'تحويلات بنكك', icon: 'bank', admin: true, group: 'money' },
  { href: '#/exchanges', label: 'الكاش مقابل بنكك', icon: 'exchange', admin: true, group: 'money' },
  { href: '#/expenses', label: 'المصروفات', icon: 'wallet', admin: true, group: 'money' },
  { href: '#/debts', label: 'المديونية', icon: 'debt', admin: true, group: 'money' },
  { href: '#/salaries', label: 'الرواتب والسلف', icon: 'payroll', admin: true, group: 'money' },
  { href: '#/takings', label: 'ما أخذه الصيادلة', icon: 'cash', admin: true, group: 'money' },

  { href: '#/daily', label: 'ملخص اليوم', icon: 'calendar', admin: true, group: 'reports' },
  { href: '#/reports', label: 'التقارير', icon: 'chart', admin: true, group: 'reports' },

  { href: '#/users', label: 'المستخدمون', icon: 'user', admin: true, group: 'admin' },
  { href: '#/settings', label: 'الإعدادات والنسخ الاحتياطي', icon: 'settings', admin: true, group: 'admin' },
];

const ROUTES = [
  [/^\/$/, () => import('./pages/dashboard.js')],
  [/^\/pos$/, () => import('./pages/pos.js')],
  [/^\/scanner$/, () => import('./pages/scanner.js')],
  [/^\/medicines$/, () => import('./pages/medicines.js')],
  [/^\/medicines\/split$/, () => import('./pages/medicine-split.js'), true],
  [/^\/medicines\/(\d+)$/, () => import('./pages/medicine-detail.js')],
  [/^\/alerts$/, () => import('./pages/alerts.js')],
  [/^\/needs$/, () => import('./pages/needs.js')],
  [/^\/sales$/, () => import('./pages/sales.js')],
  [/^\/sales\/(\d+)$/, () => import('./pages/sale-detail.js')],
  [/^\/prescriptions$/, () => import('./pages/prescriptions.js')],
  [/^\/customers$/, () => import('./pages/customers.js')],
  [/^\/customers\/(\d+)$/, () => import('./pages/customer-detail.js')],
  [/^\/suppliers$/, () => import('./pages/suppliers.js')],
  [/^\/suppliers\/(\d+)$/, () => import('./pages/supplier-detail.js'), true],
  [/^\/purchases$/, () => import('./pages/purchases.js')],
  [/^\/purchases\/(new|\d+)$/, () => import('./pages/purchase-detail.js')],
  [/^\/shift$/, () => import('./pages/shift.js')],
  [/^\/daily$/, () => import('./pages/daily.js'), true],
  [/^\/bank$/, () => import('./pages/bank.js'), true],
  [/^\/exchanges$/, () => import('./pages/exchanges.js'), true],
  [/^\/expenses$/, () => import('./pages/expenses.js'), true],
  [/^\/debts$/, () => import('./pages/debts.js'), true],
  [/^\/salaries$/, () => import('./pages/salaries.js'), true],
  [/^\/salaries\/(\d+)$/, () => import('./pages/salary-employee.js'), true],
  [/^\/takings$/, () => import('./pages/takings.js'), true],
  [/^\/reports$/, () => import('./pages/reports.js'), true],
  [/^\/users$/, () => import('./pages/users.js'), true],
  [/^\/settings$/, () => import('./pages/settings.js'), true],
  [/^\/account$/, () => import('./pages/account.js')],
];

/** Ids of the sidebar pages the admin hid from pharmacists. */
export function hiddenPages() {
  return new Set(String(state.settings.pharmacist_hidden_pages || '').split(',').filter(Boolean));
}

/** Sidebar entries the current user may see. */
function visibleNav() {
  if (state.user.role === 'admin') return NAV;
  const hidden = hiddenPages();
  return NAV.filter((n) => !n.admin && !hidden.has(n.id));
}

/** Where a pharmacist on `path` must go because the admin hid that page, or null if it is allowed.
 *  Only list pages are blocked; detail pages (e.g. an invoice opened from the till) stay reachable. */
function hiddenRedirect(path) {
  if (state.user.role === 'admin') return null;
  const hidden = hiddenPages();
  if (!NAV.some((n) => hidden.has(n.id) && n.href.slice(1) === path)) return null;
  return visibleNav()[0]?.href || '#/account';
}

const currentPath = () => location.hash.replace(/^#/, '').split('?')[0] || '/';

function renderNav() {
  const nav = $('#sidebar nav');
  if (!nav) return;
  const items = visibleNav();
  nav.innerHTML = html`${Object.entries(NAV_GROUPS).map(([g, title]) => {
    const pages = items.filter((n) => n.group === g);
    if (!pages.length) return '';
    return html`<div class="nav-group" role="group" aria-label="${title}"><h4 class="nav-group-title">${title}</h4>
      ${pages.map(
        (n) => html`<a href="${n.href}" data-nav>${icon(n.icon)}<span>${n.label}</span>
          ${n.badge ? html`<em class="nav-badge" data-badge="${n.badge}" hidden></em>` : ''}
          ${n.key ? html`<kbd>${n.key}</kbd>` : ''}</a>`
      )}</div>`;
  })}`;
}

function markActive(path) {
  $$('[data-nav]').forEach((a) => {
    const href = a.getAttribute('href').slice(1);
    const active = href === '/' ? path === '/' : path === href || path.startsWith(href + '/');
    a.classList.toggle('active', active);
    const badge = a.querySelector('[data-badge]')?.dataset.badge;
    if (active && READ_ON_OPEN.includes(badge)) markBadgeSeen(badge);
  });
}

/** Pick up the admin's changes to the pharmacist's pages without a reload. */
let syncing = false;
async function syncHiddenPages() {
  if (!state.user || state.user.role === 'admin' || !$('#sidebar') || syncing) return;
  syncing = true;
  try {
    const s = await bgGET('/api/settings');
    if ((s.pharmacist_hidden_pages || '') === (state.settings.pharmacist_hidden_pages || '')) return;
    state.settings = s;
    renderNav();
    markActive(currentPath());
    refreshBadges();
    const to = hiddenRedirect(currentPath());
    if (to) location.replace(to);
  } catch {
  } finally {
    syncing = false;
  }
}
setInterval(syncHiddenPages, 10 * 1000);
window.addEventListener('focus', syncHiddenPages);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && syncHiddenPages());

const app = document.getElementById('app');
let cleanup = null;

function renderLogin(message = '') {
  app.innerHTML = html`
    <div class="login-screen">
      <form class="login-card" id="login-form">
        <div class="login-logo">${icon('pill', 40)}</div>
        <h1>${state.settings.pharmacy_name || 'نظام إدارة الصيدلية'}</h1>
        <p class="muted">تسجيل الدخول</p>
        ${message ? html`<div class="alert-box warn">${message}</div>` : ''}
        <label class="field"><span>اسم المستخدم</span><input name="username" required autofocus dir="ltr"></label>
        <label class="field"><span>كلمة المرور</span><input name="password" type="password" required dir="ltr"></label>
        <button class="btn primary block" type="submit">دخول</button>
      </form>
    </div>`;
  $('#login-form').addEventListener('submit', (e) => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const { user } = await POST('/api/login', formData(e.target));
      state.user = user;
      resetCritical(); // a new login: show the floating notifications once
      await boot();
    });
  });
  $('[name=username]').focus();
}

function renderForcedPasswordChange() {
  app.innerHTML = html`
    <div class="login-screen">
      <form class="login-card" id="pw-form">
        <h1>تغيير كلمة المرور</h1>
        <p class="muted">مرحباً ${state.user.full_name}، يجب تغيير كلمة المرور قبل البدء.</p>
        <label class="field"><span>كلمة المرور الحالية</span><input name="current_password" type="password" required autofocus dir="ltr"></label>
        <label class="field"><span>كلمة المرور الجديدة (6 أحرف على الأقل)</span><input name="new_password" type="password" minlength="6" required dir="ltr"></label>
        <label class="field"><span>تأكيد كلمة المرور الجديدة</span><input name="confirm" type="password" minlength="6" required dir="ltr"></label>
        <button class="btn primary block" type="submit">حفظ والمتابعة</button>
      </form>
    </div>`;
  $('#pw-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (d.new_password !== d.confirm) return showError(new Error('كلمتا المرور غير متطابقتين'));
    busy(e.submitter, async () => {
      await POST('/api/me/password', d);
      state.user.must_change_password = 0;
      toast('تم تغيير كلمة المرور');
      renderShell();
    });
  });
}

function renderShell() {
  const u = state.user;
  app.innerHTML = html`
    <div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="brand">${icon('pill', 28)}<div><b>${state.settings.pharmacy_name || 'الصيدلية'}</b><small>نظام الإدارة</small></div></div>
        <nav></nav>
        <div class="sidebar-foot">
          <a href="#/account" class="me">${icon('user')}<span>${u.full_name}<small>${ROLE_LABELS[u.role]}</small></span></a>
          <button class="icon-btn" id="logout" title="تسجيل الخروج">${icon('logout')}</button>
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <button class="icon-btn only-mobile" id="menu-btn" aria-label="القائمة">${icon('menu')}</button>
          <h2 id="page-title"></h2>
          <div class="topbar-actions" id="page-actions"></div>
          <span class="clock" id="clock"></span>
        </header>
        <main id="page" class="page"></main>
      </div>
    </div>`;
  $('#logout').addEventListener('click', async () => {
    try {
      await POST('/api/logout');
    } catch {}
    stopSessionWatch();
    state.user = null;
    clearCritical();
    location.hash = '#/';
    renderLogin();
  });
  $('#menu-btn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
  renderNav();
  tickClock();
  refreshBadges();
  route();
}

function tickClock() {
  const el = $('#clock');
  if (!el) return;
  const d = new Date();
  el.textContent = d.toLocaleDateString('ar-SD-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' }) +
    '  ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
setInterval(tickClock, 30000);

export async function refreshBadges() {
  showCriticalOnce();
  try {
    const [d, keys] = await Promise.all([bgGET('/api/dashboard'), bgGET('/api/alert-keys')]);
    const rx = $('[data-badge="rx"]');
    if (rx) {
      rx.textContent = d.counts.pending_prescriptions;
      rx.hidden = !d.counts.pending_prescriptions;
    }
    // Alerts and the next order list count only items that are new since the page was last opened.
    const path = currentPath();
    updateBadge('alerts', keys.alerts, path === '/alerts');
    updateBadge('needs', keys.needs, path === '/needs');
  } catch {}
}
setInterval(() => state.user && refreshBadges(), 5 * 60 * 1000);

async function route() {
  if (!state.user) return;
  const old = $('#page');
  if (!old) return;
  // Fresh element per navigation so listeners from the previous page never leak.
  const page = old.cloneNode(false);
  old.replaceWith(page);
  const path = currentPath();
  // A page the admin hid from pharmacists: go to the first one they can see.
  const to = hiddenRedirect(path);
  if (to) return location.replace(to);
  // Check for changes the admin made since the last check; redirects if this page was just hidden.
  syncHiddenPages();
  if (cleanup) {
    try {
      cleanup();
    } catch {}
    cleanup = null;
  }
  markActive(path);
  $('#sidebar')?.classList.remove('open');
  $('#page-actions').innerHTML = '';
  for (const [re, load, adminOnly] of ROUTES) {
    const m = re.exec(path);
    if (!m) continue;
    if (adminOnly && state.user.role !== 'admin') break;
    page.innerHTML = '<div class="loading">جارِ التحميل…</div>';
    try {
      const mod = await load();
      page.innerHTML = '';
      page.className = 'page';
      const r = await mod.default(page, m.slice(1));
      if (typeof r === 'function') cleanup = r;
    } catch (err) {
      page.innerHTML = '';
      showError(err);
    }
    return;
  }
  page.innerHTML = html`<div class="empty">الصفحة غير موجودة</div>`;
}

/** Called by pages to set the header title and optional action buttons. */
export function setHeader(title, actions = '') {
  $('#page-title').textContent = title;
  $('#page-actions').innerHTML = actions;
  setTitle(title);
}

window.addEventListener('hashchange', route);
window.addEventListener('auth-required', () => {
  stopSessionWatch();
  clearCritical();
  renderLogin('انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى');
});

/** After an hour without using the system (see session.js). */
function idleLogout() {
  state.user = null;
  clearCritical();
  location.hash = '#/';
  renderLogin('تم تسجيل خروجك تلقائياً بسبب عدم النشاط لمدة ساعة');
}
document.addEventListener('keydown', (e) => {
  if (!state.user) return;
  if (e.key === 'F2') {
    e.preventDefault();
    location.hash = '#/pos';
  }
});

async function boot() {
  try {
    state.settings = await GET('/api/settings');
  } catch {}
  startSessionWatch(idleLogout);
  if (state.user.must_change_password) return renderForcedPasswordChange();
  renderShell();
}

(async function start() {
  installMoneyInputs();
  installPasswordToggles();
  try {
    const { user } = await GET('/api/me');
    state.user = user;
    await boot();
  } catch {
    renderLogin();
  }
})();
