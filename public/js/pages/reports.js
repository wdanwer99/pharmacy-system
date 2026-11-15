// Reports (admin): sales & profit by day, top medicines, payment methods, inventory value.
import { GET, html, $, num, moneyH, qs, today, empty, PAYMENT_LABELS, downloadCsv, showError, state } from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';
import { icon } from '../icons.js';

export default async function reports(root) {
  setHeader('التقارير', html`<button class="btn" id="print">${icon('print')} طباعة</button><button class="btn" id="csv">${icon('download')} تصدير اليومي</button>`);
  const first = today().slice(0, 8) + '01';
  root.innerHTML = html`
    <div class="toolbar">
      <div class="seg" id="presets"><button data-p="today">اليوم</button><button data-p="yesterday">أمس</button><button data-p="7">آخر 7 أيام</button><button data-p="month">هذا الشهر</button><button data-p="30">آخر 30 يوم</button></div>
      <label>من <input type="date" id="from" value="${first}"></label>
      <label>إلى <input type="date" id="to" value="${today()}"></label>
    </div>
    <div id="out"></div>`;

  let data;
  async function load() {
    const from = $('#from').value;
    const to = $('#to').value;
    try {
      const [r, inv] = await Promise.all([GET('/api/reports/sales' + qs({ from, to })), GET('/api/reports/inventory')]);
      data = r;
      paint(r, inv);
    } catch (err) {
      showError(err);
    }
  }

  function paint(r, inv) {
    const t = r.totals;
    const margin = t.revenue ? Math.round((t.profit / t.revenue) * 1000) / 10 : 0;
    $('#out').innerHTML = html`
      <div class="print-only"><h2>${state.settings.pharmacy_name} — تقرير المبيعات من ${r.from} إلى ${r.to}</h2></div>
      <div class="stats">
        ${statCard('صافي المبيعات', moneyH(t.revenue), { tone: 'ok', sub: `${t.count} فاتورة` })}
        ${statCard('تكلفة البضاعة المباعة', moneyH(t.cost))}
        ${statCard('إجمالي الربح', moneyH(t.profit), { tone: 'ok', sub: `هامش ${margin}%` })}
        ${statCard('الخصومات', moneyH(t.discount))}
        ${statCard('ديون غير محصلة', moneyH(t.unpaid), { tone: t.unpaid > 0 ? 'warn' : '' })}
        ${statCard('المرتجعات', moneyH(r.returned.total), { sub: `${r.returned.count} فاتورة` })}
        ${statCard('المشتريات المستلمة', moneyH(r.purchases.total), { sub: `${r.purchases.count} أمر شراء` })}
        ${statCard('التالف والمُتلف (بالتكلفة)', moneyH(r.losses.value), { tone: r.losses.value > 0 ? 'danger' : '', sub: `${num(r.losses.quantity)} وحدة` })}
      </div>
      <div class="cards c2">
        <div class="card"><header><h3>المبيعات اليومية</h3></header><div class="table-wrap"><table class="tbl">
          <thead><tr><th>اليوم</th><th class="num">الفواتير</th><th class="num">المبيعات</th><th class="num">التكلفة</th><th class="num">الربح</th></tr></thead>
          <tbody>${r.by_day.length ? r.by_day.map((d) => html`<tr><td>${d.day}</td><td class="num">${d.count}</td><td class="num">${num(d.revenue)}</td><td class="num">${num(d.cost)}</td><td class="num"><b>${num(d.profit)}</b></td></tr>`) : html`<tr><td colspan="5">${empty()}</td></tr>`}</tbody>
          ${r.by_day.length ? html`<tfoot><tr><td>المجموع</td><td class="num">${t.count}</td><td class="num">${num(t.revenue)}</td><td class="num">${num(t.cost)}</td><td class="num">${num(t.profit)}</td></tr></tfoot>` : ''}
        </table></div></div>
        <div class="stack">
          <div class="card"><header><h3>حسب طريقة الدفع</h3></header><table class="tbl"><tbody>
            ${r.by_payment.length ? r.by_payment.map((p) => html`<tr><td>${PAYMENT_LABELS[p.payment_method] || p.payment_method}</td><td class="num">${p.count}</td><td class="num">${moneyH(p.revenue)}</td></tr>`) : html`<tr><td>${empty()}</td></tr>`}
          </tbody></table></div>
          <div class="card"><header><h3>حسب المستخدم</h3></header><table class="tbl"><tbody>
            ${r.by_user.length ? r.by_user.map((u) => html`<tr><td>${u.user_name}</td><td class="num">${u.count}</td><td class="num">${moneyH(u.revenue)}</td></tr>`) : html`<tr><td>${empty()}</td></tr>`}
          </tbody></table></div>
          <div class="card"><header><h3>قيمة المخزون الحالي</h3></header><div class="card-pad"><dl class="kv">
            <dt>عدد الوحدات</dt><dd>${num(inv.units)}</dd>
            <dt>بسعر الشراء</dt><dd>${moneyH(inv.cost_value)}</dd>
            <dt>بسعر البيع</dt><dd>${moneyH(inv.sell_value)}</dd>
            <dt>الربح المتوقع</dt><dd class="text-ok">${moneyH(inv.sell_value - inv.cost_value)}</dd>
            <dt>منتهي الصلاحية</dt><dd class="text-danger">${moneyH(inv.expired_value)}</dd></dl></div></div>
        </div>
      </div>
      <div class="card" style="margin-top:16px"><header><h3>الأصناف الأكثر مبيعاً</h3></header><div class="table-wrap"><table class="tbl">
        <thead><tr><th>#</th><th>الدواء</th><th class="num">الكمية</th><th class="num">المبيعات</th><th class="num">الربح</th></tr></thead>
        <tbody>${r.top_medicines.length ? r.top_medicines.map((m, i) => html`<tr><td>${i + 1}</td><td><a href="#/medicines/${m.id}">${m.name}</a></td><td class="num">${num(m.quantity)}</td><td class="num">${num(m.revenue)}</td><td class="num">${num(m.profit)}</td></tr>`) : html`<tr><td colspan="5">${empty()}</td></tr>`}</tbody>
      </table></div></div>
      <div class="card" style="margin-top:16px"><header><h3>المخزون حسب التصنيف</h3></header><div class="table-wrap"><table class="tbl">
        <thead><tr><th>التصنيف</th><th class="num">الأصناف</th><th class="num">الوحدات</th><th class="num">القيمة بسعر الشراء</th></tr></thead>
        <tbody>${inv.by_category.map((c) => html`<tr><td>${c.category}</td><td class="num">${c.items}</td><td class="num">${num(c.units)}</td><td class="num">${num(c.cost_value)}</td></tr>`)}</tbody>
      </table></div></div>`;
  }

  $('#presets').addEventListener('click', (e) => {
    const p = e.target.closest('[data-p]')?.dataset.p;
    if (!p) return;
    const map = { today: [today(), today()], yesterday: [today(-1), today(-1)], 7: [today(-6), today()], month: [first, today()], 30: [today(-29), today()] };
    [$('#from').value, $('#to').value] = map[p];
    root.querySelectorAll('#presets button').forEach((b) => b.classList.toggle('active', b.dataset.p === p));
    load();
  });
  root.addEventListener('change', (e) => ['from', 'to'].includes(e.target.id) && load());
  $('#print').addEventListener('click', () => window.print());
  $('#csv').addEventListener('click', () =>
    data && downloadCsv(`تقرير-المبيعات-${data.from}-${data.to}.csv`, ['اليوم', 'الفواتير', 'المبيعات', 'التكلفة', 'الربح', 'الخصم'],
      data.by_day.map((d) => [d.day, d.count, d.revenue, d.cost, d.profit, d.discount]))
  );
  root.querySelector('[data-p="month"]').classList.add('active');
  await load();
}
