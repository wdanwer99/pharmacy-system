import { GET, html, num, money, moneyH, isAdmin, dateTime, empty, state } from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';
import { icon } from '../icons.js';
import { nextPaymentBadge } from './supplier-detail.js';

export default async function dashboard(root) {
  setHeader('الرئيسية', html`<a class="btn primary lg" href="#/pos">${icon('pos')} بيع جديد (F2)</a>`);
  const d = await GET('/api/dashboard');
  // Supplier payments due within 3 days or overdue (admin only).
  const reminders = isAdmin() ? await GET('/api/supplier-reminders').catch(() => []) : [];
  const c = d.counts;
  const max = Math.max(1, ...d.week.map((w) => w.revenue));
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const dt = new Date();
    dt.setDate(dt.getDate() - i);
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    days.push({ key, label: dt.toLocaleDateString('ar-SD-u-nu-latn', { weekday: 'short' }), row: d.week.find((w) => w.day === key) });
  }

  root.innerHTML = html`
    <p class="muted" style="margin:0 0 14px">مرحباً ${state.user.full_name} 👋</p>
    <div class="stats">
      ${statCard('مبيعات اليوم', moneyH(d.today.revenue), { tone: 'ok', sub: `${d.today.count} فاتورة`, href: '#/sales' })}
      ${isAdmin() ? statCard('ربح اليوم', moneyH(d.today.profit), { href: '#/daily', sub: 'ملخص اليوم الكامل ←' }) : ''}
      ${statCard('الوردية', d.shift_open ? 'مفتوحة' : 'مغلقة', { tone: d.shift_open ? 'ok' : 'warn', href: '#/shift', sub: d.shift_open ? 'أغلقها عند نهاية الدوام' : 'افتحها لبدء البيع' })}
      ${isAdmin() ? statCard('ديون على العملاء', moneyH(d.receivables), { tone: d.receivables > 0 ? 'warn' : '', href: '#/customers' }) : ''}
      ${isAdmin() ? statCard('مستحق للموردين', moneyH(d.payables), { tone: d.payables > 0 ? 'danger' : '', href: '#/suppliers' }) : ''}
      ${statCard('أصناف منتهية الصلاحية', num(c.expired), { tone: c.expired ? 'danger' : '', href: '#/alerts', sub: 'تشغيلات بها كمية' })}
      ${statCard(`تنتهي خلال ${d.expiry_alert_days} يوم`, num(c.expiring), { tone: c.expiring ? 'warn' : '', href: '#/alerts' })}
      ${statCard('مخزون منخفض', num(c.low_stock), { tone: c.low_stock ? 'warn' : '', href: '#/medicines?filter=low' })}
      ${statCard('وصفات بانتظار الصرف', num(c.pending_prescriptions), { href: '#/prescriptions' })}
      ${statCard('أوامر شراء مفتوحة', num(c.open_orders), { href: '#/purchases' })}
      ${statCard('عدد الأصناف', num(c.medicines), { href: '#/medicines' })}
    </div>
    ${reminders.length ? html`<div class="card" style="margin-bottom:18px">
      <header><h3>دفعات موردين مستحقة قريباً</h3></header>
      <div class="table-wrap"><table class="tbl"><thead><tr><th>المورد</th><th>الموعد</th><th class="num">المستحق له</th><th></th></tr></thead>
        <tbody>${reminders.map((r) => html`<tr><td><b>${r.name}</b>${r.phone ? html` <small class="muted" dir="ltr">${r.phone}</small>` : ''}</td>
          <td>${nextPaymentBadge(r.next_payment_date)}</td><td class="num"><b class="text-danger">${moneyH(r.balance)}</b></td>
          <td><a class="btn sm" href="#/suppliers/${r.id}">كشف الحساب</a></td></tr>`)}</tbody></table></div></div>` : ''}
    <div class="cards c2">
      <div class="card">
        <header><h3>مبيعات آخر 7 أيام</h3></header>
        <div class="card-pad"><div class="bars">
          ${days.map((x) => html`<div class="bar" title="${x.key}: ${money(x.row?.revenue || 0)}">
            <b>${x.row ? num(x.row.revenue) : ''}</b>
            <i style="height:${Math.round(((x.row?.revenue || 0) / max) * 100)}%"></i>
            <small>${x.label}</small></div>`)}
        </div></div>
      </div>
      <div class="card">
        <header><h3>آخر الفواتير</h3><a href="#/sales">عرض الكل</a></header>
        <div class="table-wrap"><table class="tbl"><tbody>
          ${d.recent.length
            ? d.recent.map((s) => html`<tr class="clickable" onclick="location.hash='#/sales/${s.id}'">
                <td>${s.invoice_no}</td><td>${s.customer_name || html`<span class="muted">عميل نقدي</span>`}</td>
                <td>${dateTime(s.created_at).slice(11)}</td>
                <td class="num">${s.status === 'returned' ? html`<span class="badge danger">مرتجع</span>` : moneyH(s.total)}</td></tr>`)
            : html`<tr><td>${empty('لا توجد مبيعات بعد')}</td></tr>`}
        </tbody></table></div>
      </div>
    </div>`;
}
