// App shell: login, navigation and hash-based routing.
import { state, GET, POST, html, $, $$, formData, busy, showError, toast, ROLE_LABELS, setTitle } from './core.js';
import { icon } from './icons.js';

const NAV = [
  { href: '#/', label: 'الرئيسية', icon: 'home' },
  { href: '#/pos', label: 'نقطة البيع', icon: 'pos', key: 'F2' },
  { href: '#/medicines', label: 'الأدوية والمخزون', icon: 'pill' },
  { href: '#/alerts', label: 'التنبيهات', icon: 'alert', badge: 'alerts' },
  { href: '#/sales', label: 'الفواتير', icon: 'receipt' },
  { href: '#/prescriptions', label: 'الوصفات الطبية', icon: 'rx', badge: 'rx' },
  { href: '#/customers', label: 'العملاء', icon: 'users' },
  { href: '#/suppliers', label: 'الموردون', icon: 'truck' },
  { href: '#/purchases', label: 'أوامر الشراء', icon: 'cart' },
  { href: '#/reports', label: 'التقارير', icon: 'chart', admin: true },
  { href: '#/users', label: 'المستخدمون', icon: 'user', admin: true },
  { href: '#/settings', label: 'الإعدادات والنسخ الاحتياطي', icon: 'settings', admin: true },
];

const ROUTES = [
  [/^\/$/, () => import('./pages/dashboard.js')],
  [/^\/pos$/, () => import('./pages/pos.js')],
  [/^\/medicines$/, () => import('./pages/medicines.js')],
  [/^\/medicines\/(\d+)$/, () => import('./pages/medicine-detail.js')],
  [/^\/alerts$/, () => import('./pages/alerts.js')],
  [/^\/sales$/, () => import('./pages/sales.js')],
  [/^\/sales\/(\d+)$/, () => import('./pages/sale-detail.js')],
  [/^\/prescriptions$/, () => import('./pages/prescriptions.js')],
  [/^\/customers$/, () => import('./pages/customers.js')],
  [/^\/customers\/(\d+)$/, () => import('./pages/customer-detail.js')],
  [/^\/suppliers$/, () => import('./pages/suppliers.js')],
  [/^\/purchases$/, () => import('./pages/purchases.js')],
  [/^\/purchases\/(new|\d+)$/, () => import('./pages/purchase-detail.js')],
  [/^\/reports$/, () => import('./pages/reports.js'), true],
  [/^\/users$/, () => import('./pages/users.js'), true],
  [/^\/settings$/, () => import('./pages/settings.js'), true],
  [/^\/account$/, () => import('./pages/account.js')],
];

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
        <nav>
          ${NAV.filter((n) => !n.admin || u.role === 'admin').map(
            (n) => html`<a href="${n.href}" data-nav>${icon(n.icon)}<span>${n.label}</span>
              ${n.badge ? html`<em class="nav-badge" data-badge="${n.badge}" hidden></em>` : ''}
              ${n.key ? html`<kbd>${n.key}</kbd>` : ''}</a>`
          )}
        </nav>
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
    state.user = null;
    location.hash = '#/';
    renderLogin();
  });
  $('#menu-btn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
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
  try {
    const d = await GET('/api/dashboard');
    const set = (k, n) => {
      const el = $(`[data-badge="${k}"]`);
      if (el) {
        el.textContent = n;
        el.hidden = !n;
      }
    };
    set('alerts', d.counts.expired + d.counts.expiring + d.counts.low_stock);
    set('rx', d.counts.pending_prescriptions);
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
  const path = location.hash.replace(/^#/, '').split('?')[0] || '/';
  if (cleanup) {
    try {
      cleanup();
    } catch {}
    cleanup = null;
  }
  $$('[data-nav]').forEach((a) => {
    const href = a.getAttribute('href').slice(1);
    a.classList.toggle('active', href === '/' ? path === '/' : path === href || path.startsWith(href + '/'));
  });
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
window.addEventListener('auth-required', () => renderLogin('انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى'));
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
  if (state.user.must_change_password) return renderForcedPasswordChange();
  renderShell();
}

(async function start() {
  try {
    const { user } = await GET('/api/me');
    state.user = user;
    await boot();
  } catch {
    renderLogin();
  }
})();
