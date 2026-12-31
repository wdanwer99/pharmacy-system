// Daily summary for the owner: one day at a glance, made to be read on a phone (over Tailscale).
import { GET, html, $, num, moneyH, money, dateTime, empty, today, qs, soldQtyText } from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';

const WEEKDAY = new Intl.DateTimeFormat('ar-SD-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/** "+12%" / "-5%" against an earlier day, or '' when there is nothing to compare. */
function change(now, before) {
  if (!before) return '';
  const p = Math.round(((now - before) / before) * 100);
  return `${p > 0 ? '+' : ''}${p}%`;
}

export default async function daily(root) {
  let date = new URLSearchParams(location.hash.split('?')[1] || '').get('date') || today();

  setHeader('ملخص اليوم', html`
    <div class="btn-row daily-nav">
      <button class="btn" id="prev" title="اليوم السابق">→</button>
      <input type="date" id="day" max="${today()}" style="width:auto">
      <button class="btn" id="next" title="اليوم التالي">←</button>
      <button class="btn" id="today">اليوم</button>
    </div>`);

  const shift = (n) => {
    const d = new Date(date + 'T12:00:00');
    d.setDate(d.getDate() + n);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  const go = (d) => {
    if (d > today()) return;
    date = d;
    history.replaceState(null, '', '#/daily' + qs({ date: d === today() ? '' : d }));
    load();
  };
  $('#prev').addEventListener('click', () => go(shift(-1)));
  $('#next').addEventListener('click', () => go(shift(1)));
  $('#today').addEventListener('click', () => go(today()));
  $('#day').addEventListener('change', (e) => e.target.value && go(e.target.value));

  async function load() {
    $('#day').value = date;
    $('#next').disabled = date >= today();
    root.innerHTML = html`<div class="muted">جارٍ التحميل…</div>`;
    const d = await GET('/api/reports/daily' + qs({ date }));
    const s = d.sales;
    const isToday = d.date === today();
    const net = (m) => {
      const r = d.received.find((x) => x.method === m);
      return r ? r.received - r.refunded : 0;
    };
    const vsYesterday = change(s.revenue, d.yesterday.revenue);
    const vsWeek = change(s.revenue, d.last_week.revenue);
    const shortage = d.shifts.reduce((a, x) => a + (x.difference || 0), 0);
    const n = d.now;

    root.innerHTML = html`<div class="daily">
      <p class="muted" style="margin:0 0 12px"><b>${WEEKDAY.format(new Date(d.date + 'T12:00:00'))}</b>${isToday ? ' — حتى الآن' : ''}</p>

      <div class="stats">
        ${statCard('المبيعات', moneyH(s.revenue), {
          tone: 'ok', href: `#/sales`,
          sub: [`${num(s.count)} فاتورة`, vsYesterday && `أمس ${vsYesterday}`, vsWeek && `الأسبوع الماضي ${vsWeek}`].filter(Boolean).join(' · '),
        })}
        ${statCard('ربح المبيعات', moneyH(s.profit), { sub: s.revenue ? `هامش ${Math.round((s.profit / s.revenue) * 100)}%` : '' })}
        ${statCard('المصروفات', moneyH(d.expenses_total), { tone: d.expenses_total ? 'warn' : '', href: '#/expenses' })}
        ${statCard('صافي الربح', moneyH(d.net_profit), {
          tone: d.net_profit < 0 ? 'danger' : 'ok',
          sub: d.losses.value ? `بعد خصم المصروفات والتالف (${num(d.losses.value)})` : 'بعد خصم المصروفات',
        })}
      </div>

      <div class="cards c2">
        <div class="card"><header><h3>المال الداخل</h3></header><div class="card-pad"><dl class="kv">
          <dt>نقداً</dt><dd>${moneyH(net('cash'))}</dd>
          <dt>بنكك</dt><dd>${moneyH(net('bank'))}</dd>
          ${net('card') ? html`<dt>بطاقة</dt><dd>${moneyH(net('card'))}</dd>` : ''}
          <dt>مبيعات آجلة (دين جديد)</dt><dd class="${s.credit > 0 ? 'text-danger' : ''}">${moneyH(s.credit)}</dd>
          <dt>تحصيل ديون قديمة</dt><dd class="${d.debt_collected.total > 0 ? 'text-ok' : ''}">${moneyH(d.debt_collected.total)}
            ${d.debt_collected.count ? html` <small class="muted">(${num(d.debt_collected.count)} دفعة)</small>` : ''}</dd>
          ${s.discount > 0 ? html`<dt>الخصومات</dt><dd>${moneyH(s.discount)}</dd>` : ''}
          <dt>المرتجعات</dt><dd class="${d.returns.count ? 'text-danger' : ''}">${d.returns.count
            ? html`${moneyH(d.returns.total)} <small class="muted">(${num(d.returns.count)} عملية — مخصومة من مبيعات اليوم)</small>` : '—'}</dd>
        </dl></div></div>

        <div class="card"><header><h3>المال الخارج</h3></header><div class="card-pad"><dl class="kv">
          ${d.expenses.length
            ? d.expenses.map((e) => html`<dt>${e.category}</dt><dd>${moneyH(e.total)}</dd>`)
            : html`<dt>المصروفات</dt><dd>—</dd>`}
          <dt>دفعات للموردين</dt><dd>${d.supplier_payments.count ? moneyH(d.supplier_payments.total) : '—'}</dd>
          <dt>كاش مقابل بنكك</dt><dd>${d.cash_exchanges.count
            ? html`${moneyH(d.cash_exchanges.total)} <small class="muted">(${num(d.cash_exchanges.count)})</small>` : '—'}</dd>
          ${d.owner_debts.map((o) => html`${o.withdrawn ? html`<dt>مديونية — سحب ${o.owner_name}</dt><dd class="text-danger">${moneyH(o.withdrawn)}</dd>` : ''}
            ${o.repaid ? html`<dt>مديونية — سداد ${o.owner_name}</dt><dd class="text-ok">${moneyH(o.repaid)}</dd>` : ''}`)}
          ${d.customer_loans ? html`<dt>نقد أُعطي لعملاء (دين)</dt><dd class="text-danger">${moneyH(d.customer_loans)}</dd>` : ''}
          <dt>تالف وإتلاف (بالتكلفة)</dt><dd class="${d.losses.value ? 'text-danger' : ''}">${d.losses.value ? moneyH(d.losses.value) : '—'}</dd>
        </dl></div></div>

        <div class="card"><header><h3>الصندوق والورديات</h3><a href="#/shift">التفاصيل</a></header>
          ${d.shifts.length
            ? html`<div class="table-wrap"><table class="tbl"><thead><tr><th>الوردية</th><th class="num">المتوقع</th><th class="num">المعدود</th><th class="num">الفرق</th></tr></thead>
              <tbody>${d.shifts.map((x) => html`<tr>
                <td><b>${x.user_name}</b><br><small class="muted">${dateTime(x.opened_at).slice(11)}${x.closed_at ? ` ← ${dateTime(x.closed_at).slice(11)}` : ''}</small>
                  ${x.closed_at ? '' : html` <span class="badge ok">مفتوحة</span>`}
                  ${x.taken_out > 0 ? html`<br><small class="muted">أُخذ ${num(x.taken_out)}${x.taken_out_note ? ` (${x.taken_out_note})` : ''}</small>` : ''}</td>
                <td class="num">${x.closed_at ? num(x.expected_cash) : '—'}</td>
                <td class="num">${x.closed_at ? num(x.counted_cash) : '—'}</td>
                <td class="num">${x.closed_at
                  ? html`<b class="${x.difference < 0 ? 'text-danger' : x.difference > 0 ? 'text-ok' : ''}">${num(x.difference)}</b>`
                  : '—'}</td></tr>`)}</tbody></table></div>
              ${shortage < 0 ? html`<div class="alert-box danger" style="margin:10px">عجز في الصندوق: <b>${money(-shortage)}</b></div>` : ''}`
            : html`<div class="card-pad">${empty('لا توجد ورديات في هذا اليوم')}</div>`}
        </div>

        <div class="card"><header><h3>الأكثر مبيعاً</h3></header>
          ${d.top.length
            ? html`<div class="table-wrap"><table class="tbl"><tbody>${d.top.map((t) => html`<tr>
                <td><a href="#/medicines/${t.id}">${t.name}</a><br><small class="muted">${soldQtyText({ quantity: t.quantity, medicine_pack_size: t.pack_size, unit: t.unit })}</small></td>
                <td class="num">${moneyH(t.revenue)}</td></tr>`)}</tbody></table></div>`
            : html`<div class="card-pad">${empty('لا توجد مبيعات')}</div>`}
          ${d.by_user.length > 1 ? html`<div class="card-pad" style="border-top:1px solid var(--border)"><dl class="kv">
            ${d.by_user.map((u) => html`<dt>${u.user_name}</dt><dd>${moneyH(u.revenue)} <small class="muted">(${num(u.count)})</small></dd>`)}</dl></div>` : ''}
        </div>
      </div>

      <h3 style="margin:22px 0 10px">الوضع الآن</h3>
      <div class="stats">
        ${statCard('النقد في الدرج', n.drawer_cash === null ? '—' : moneyH(n.drawer_cash), { href: '#/shift', sub: n.shift_open ? 'الوردية مفتوحة' : 'الوردية مغلقة' })}
        ${statCard('ديون على العملاء', moneyH(n.receivables), { tone: n.receivables > 0 ? 'warn' : '', href: '#/customers' })}
        ${statCard('مستحق للموردين', moneyH(n.payables), { tone: n.payables > 0 ? 'danger' : '', href: '#/suppliers' })}
        ${statCard('المديونية على الملاك', moneyH(n.owner_debts), { tone: n.owner_debts > 0 ? 'warn' : '', href: '#/debts' })}
        ${statCard('منتهية الصلاحية', num(n.expired), { tone: n.expired ? 'danger' : '', href: '#/alerts', sub: 'تشغيلات بها كمية' })}
        ${statCard(`تنتهي خلال ${n.critical_days} يوم`, num(n.expiring_soon), { tone: n.expiring_soon ? 'warn' : '', href: '#/alerts' })}
        ${statCard('نافد من المخزون', num(n.out_of_stock), { tone: n.out_of_stock ? 'danger' : '', href: '#/needs' })}
        ${statCard('تحت الحد الأدنى', num(n.low_stock), { tone: n.low_stock ? 'warn' : '', href: '#/medicines?filter=low' })}
      </div>
    </div>`;
  }

  await load();
}
