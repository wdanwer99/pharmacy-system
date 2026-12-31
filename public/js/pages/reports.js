// Reports (admin): sales & profit by day, top medicines, payment methods, inventory value.
// Laid out in four sections: summary → sales → finance → items & stock. Printing builds a formal A4 report.
import { GET, html, $, num, moneyH, qs, today, empty, PAYMENT_LABELS, RECEIPT_LABELS, PAYOUT_LABELS, downloadCsv, showError } from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';
import { icon } from '../icons.js';
import { printReportDialog } from '../report-print.js';

const pct = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

function section(id, title, sub, body) {
  return html`<section class="rpt-section" aria-labelledby="rpt-${id}">
    <div class="rpt-head"><h3 id="rpt-${id}">${title}</h3>${sub ? html`<span class="muted">${sub}</span>` : ''}</div>
    ${body}
  </section>`;
}

/** One kv row; `total` draws the line above a result row. */
const kv = (label, value, { total = false, tone = '' } = {}) =>
  html`<dt class="${total ? 'total' : ''}">${label}</dt><dd class="${total ? 'total' : ''} ${tone}">${value}</dd>`;
const toneOf = (n) => (n < 0 ? 'text-danger' : 'text-ok');

/** Daily sales as bars: full bar = sales, darker part = profit. The table next to it has the exact figures. */
function dailyChart(days) {
  if (days.length < 2) return '';
  const max = Math.max(...days.map((d) => d.revenue), 1);
  const every = Math.ceil(days.length / 10); // at most ~10 date labels
  const best = days.reduce((a, b) => (b.revenue > a.revenue ? b : a));
  return html`<div class="rpt-chart" role="img" aria-label="${`المبيعات اليومية: أعلى يوم ${best.day} بمبيعات ${num(best.revenue)}`}">
    <div class="rpt-legend"><span><i class="sw rev"></i>المبيعات</span><span><i class="sw pro"></i>الربح</span>
      <span class="muted">أعلى يوم: <b class="ltr">${best.day}</b> (${num(best.revenue)})</span></div>
    <div class="rpt-bars" style="--n:${days.length}">
      ${days.map((d, i) => html`<div class="rpt-bar" title="${`${d.day}\nالمبيعات: ${num(d.revenue)}\nالربح: ${num(d.profit)}\nالفواتير: ${d.count}`}">
        <div class="rev" style="height:${(d.revenue / max) * 100}%"><div class="pro" style="height:${d.revenue > 0 ? Math.max(0, Math.min(100, (d.profit / d.revenue) * 100)) : 0}%"></div></div>
        <small class="${i % every === 0 ? '' : 'blank'}">${d.day.slice(5)}</small>
      </div>`)}
    </div>
  </div>`;
}

/** A small table with a share column and a thin share bar. */
function shareTable(head, rows, total) {
  if (!rows.length) return html`<div class="card-pad">${empty()}</div>`;
  return html`<table class="tbl">
    <thead><tr><th>${head}</th><th class="num">الفواتير</th><th class="num">المبيعات</th><th class="num">النسبة</th></tr></thead>
    <tbody>${rows.map((x) => html`<tr><td>${x.label}</td><td class="num">${num(x.count)}</td><td class="num">${num(x.revenue)}</td>
      <td class="num"><span class="share"><i style="width:${pct(x.revenue, total)}%"></i></span>${pct(x.revenue, total)}%</td></tr>`)}</tbody>
  </table>`;
}

export default async function reports(root) {
  setHeader('التقارير', html`<button class="btn" id="print">${icon('print')} طباعة</button><button class="btn" id="csv">${icon('download')} تصدير اليومي</button>`);
  const first = today().slice(0, 8) + '01';
  root.innerHTML = html`
    <div class="toolbar rpt-toolbar">
      <div class="seg" id="presets" role="group" aria-label="الفترة"><button data-p="today">اليوم</button><button data-p="yesterday">أمس</button><button data-p="7">آخر 7 أيام</button><button data-p="month">هذا الشهر</button><button data-p="30">آخر 30 يوم</button></div>
      <label>من <input type="date" id="from" value="${first}"></label>
      <label>إلى <input type="date" id="to" value="${today()}"></label>
    </div>
    <div id="out" class="rpt"><div class="loading">جارِ التحميل…</div></div>`;

  let last = null;
  let seq = 0;
  async function load() {
    const from = $('#from').value;
    const to = $('#to').value;
    const mine = ++seq;
    $('#out').setAttribute('aria-busy', 'true');
    try {
      const [r, inv, fin] = await Promise.all([
        GET('/api/reports/sales' + qs({ from, to })), GET('/api/reports/inventory'), GET('/api/reports/finance' + qs({ from, to })),
      ]);
      if (mine !== seq) return; // a newer period was picked meanwhile
      last = { r, inv, fin };
      paint(r, inv, fin);
    } catch (err) {
      showError(err);
    } finally {
      if (mine === seq) $('#out')?.removeAttribute('aria-busy');
    }
  }

  function paint(r, inv, fin) {
    const pf = fin.profit;
    const cf = fin.cash_flow;
    const t = r.totals;
    const margin = pct(t.profit, t.revenue);
    const period = r.from === r.to ? html`يوم <span class="ltr">${r.from}</span>` : html`من <span class="ltr">${r.from}</span> إلى <span class="ltr">${r.to}</span>`;
    const payTotal = r.by_payment.reduce((s, p) => s + p.revenue, 0);
    const userTotal = r.by_user.reduce((s, u) => s + u.revenue, 0);

    $('#out').innerHTML = html`
      ${section('summary', 'ملخص الفترة', period, html`
        <div class="stats rpt-kpis">
          ${statCard('صافي المبيعات', moneyH(t.revenue), { sub: `${num(t.count)} فاتورة` })}
          ${statCard('إجمالي الربح', moneyH(t.profit), { tone: 'ok', sub: `هامش ${margin}%` })}
          ${statCard('صافي الربح', moneyH(pf.net_profit), { tone: pf.net_profit < 0 ? 'danger' : 'ok', sub: 'بعد المصروفات والتالف' })}
          ${statCard('صافي حركة النقد', moneyH(cf.net), { tone: cf.net < 0 ? 'danger' : '', sub: 'المستلم − المدفوع' })}
        </div>
        <div class="stats rpt-minor">
          ${statCard('تكلفة البضاعة المباعة', moneyH(t.cost))}
          ${statCard('الخصومات', moneyH(t.discount))}
          ${statCard('ديون غير محصلة', moneyH(t.unpaid), { tone: t.unpaid > 0 ? 'warn' : '' })}
          ${statCard('المرتجعات', moneyH(r.returned.total), { sub: `${num(r.returned.count)} عملية إرجاع · مخصومة من المبيعات يوم الإرجاع` })}
          ${statCard('المشتريات المستلمة', moneyH(r.purchases.total), { sub: `${num(r.purchases.count)} أمر شراء` })}
          ${statCard('التالف والمُتلف', moneyH(r.losses.value), { tone: r.losses.value > 0 ? 'danger' : '', sub: `${num(r.losses.quantity)} وحدة · بالتكلفة` })}
        </div>`)}

      ${section('sales', 'المبيعات', '', html`
        <div class="card" style="margin-bottom:16px"><header><h3>المبيعات اليومية</h3></header>
          ${dailyChart(r.by_day)}
          <div class="table-wrap rpt-scroll"><table class="tbl">
            <thead><tr><th>اليوم</th><th class="num">الفواتير</th><th class="num">المبيعات</th><th class="num">التكلفة</th><th class="num">الربح</th><th class="num">الهامش</th></tr></thead>
            <tbody>${r.by_day.length ? r.by_day.map((d) => html`<tr><td><span class="ltr" style="white-space:nowrap">${d.day}</span></td><td class="num">${num(d.count)}</td><td class="num">${num(d.revenue)}</td><td class="num">${num(d.cost)}</td><td class="num"><b>${num(d.profit)}</b></td><td class="num muted">${pct(d.profit, d.revenue)}%</td></tr>`) : html`<tr><td colspan="6">${empty()}</td></tr>`}</tbody>
            ${r.by_day.length ? html`<tfoot><tr><td>المجموع</td><td class="num">${num(t.count)}</td><td class="num">${num(t.revenue)}</td><td class="num">${num(t.cost)}</td><td class="num">${num(t.profit)}</td><td class="num">${margin}%</td></tr></tfoot>` : ''}
          </table></div>
        </div>
        <div class="cards c2">
          <div class="card"><header><h3>حسب طريقة الدفع</h3></header>
            ${shareTable('الطريقة', r.by_payment.map((p) => ({ label: PAYMENT_LABELS[p.payment_method] || p.payment_method, count: p.count, revenue: p.revenue })), payTotal)}</div>
          <div class="card"><header><h3>حسب المستخدم</h3></header>
            ${shareTable('المستخدم', r.by_user.map((u) => ({ label: u.user_name, count: u.count, revenue: u.revenue })), userTotal)}</div>
        </div>`)}

      ${section('finance', 'المالية', '', html`
        <div class="cards c3">
          <div class="card"><header><h3>صافي الربح</h3></header><div class="card-pad"><dl class="kv rpt-kv">
            ${kv('إجمالي الربح من المبيعات', moneyH(pf.gross_profit))}
            ${kv('− المصروفات', moneyH(pf.expenses))}
            ${kv('− التالف والمُتلف', moneyH(pf.stock_losses))}
            ${kv('صافي الربح', moneyH(pf.net_profit), { total: true, tone: toneOf(pf.net_profit) })}</dl>
            <p class="rpt-note">الربح يُحسب عند البيع حتى لو لم يُحصَّل المبلغ بعد (البيع الآجل).</p></div></div>
          <div class="card"><header><h3>حركة النقد</h3></header><div class="card-pad"><dl class="kv rpt-kv">
            ${cf.receipts.map((x) => kv(`مستلم — ${RECEIPT_LABELS[x.method] || x.method}`, moneyH(x.net)))}
            ${kv('إجمالي المستلم من العملاء', moneyH(cf.money_in), { total: true })}
            ${kv('− مدفوع للموردين', moneyH(cf.supplier_paid))}
            ${kv('− المصروفات', moneyH(cf.expenses))}
            ${cf.customer_loans ? kv('− نقد أُعطي لعملاء (دين)', moneyH(cf.customer_loans)) : ''}
            ${kv('صافي حركة النقد', moneyH(cf.net), { total: true, tone: toneOf(cf.net) })}
            ${cf.owner_withdrawn || cf.owner_repaid ? html`
              ${kv('− سحب الملاك (مديونية)', moneyH(cf.owner_withdrawn))}
              ${kv('+ سداد الملاك', moneyH(cf.owner_repaid))}
              ${kv('الصافي بعد المديونية', moneyH(cf.net_after_owners), { total: true, tone: toneOf(cf.net_after_owners) })}` : ''}</dl>
            ${cf.cash_exchanged ? html`<p class="rpt-note">يشمل كاش مقابل بنكك ${num(cf.cash_exchanged)}: خرج من النقدي ودخل في بنكك.</p>` : ''}
            ${cf.supplier_by_method.length ? html`<p class="rpt-note">مدفوعات الموردين: ${cf.supplier_by_method.map((x) => `${PAYOUT_LABELS[x.method] || x.method} ${num(x.total)}`).join(' · ')}</p>` : ''}</div></div>
          <div class="card"><header><h3>الديون والصندوق</h3></header><div class="card-pad"><dl class="kv rpt-kv">
            ${kv('ديون على العملاء (الآن)', moneyH(fin.receivables), { tone: fin.receivables > 0 ? 'text-warn' : '' })}
            ${kv('مستحق للموردين (الآن)', moneyH(fin.payables), { tone: fin.payables > 0 ? 'text-danger' : '' })}
            ${kv('النقد في الدرج (الآن)', fin.shifts.drawer_now == null ? '—' : moneyH(fin.shifts.drawer_now))}
            ${kv('أُخذ من الدرج في الفترة', moneyH(fin.shifts.taken_out))}
            ${kv('ورديات مغلقة في الفترة', num(fin.shifts.count))}
            ${kv('عجز الصندوق', moneyH(fin.shifts.shortage), { tone: fin.shifts.shortage > 0 ? 'text-danger' : '' })}
            ${kv('زيادة الصندوق', moneyH(fin.shifts.surplus))}</dl>
            <p class="rpt-links"><a href="#/shift">سجل الورديات</a><a href="#/expenses">المصروفات</a><a href="#/suppliers">الموردون</a></p></div></div>
        </div>
        ${fin.owner_debts.by_owner.length || fin.expenses_by_category.length ? html`<div class="cards c2" style="margin-top:16px">
          ${fin.owner_debts.by_owner.length ? html`<div class="card"><header><h3>المديونية (سحب الملاك والمديرين)</h3><a href="#/debts">التفاصيل</a></header>
            <div class="table-wrap"><table class="tbl">
            <thead><tr><th>الشخص</th><th class="num">سحب في الفترة</th><th class="num">سداد في الفترة</th><th class="num">المتبقي عليه الآن</th></tr></thead>
            <tbody>${fin.owner_debts.by_owner.map((o) => html`<tr><td>${o.full_name}</td><td class="num">${num(o.withdrawn)}</td><td class="num">${num(o.repaid)}</td>
              <td class="num"><b class="${o.balance > 0 ? 'text-danger' : ''}">${num(o.balance)}</b></td></tr>`)}</tbody>
            <tfoot><tr><td>المجموع</td><td class="num">${num(fin.owner_debts.withdrawn)}</td><td class="num">${num(fin.owner_debts.repaid)}</td><td class="num">${num(fin.owner_debts.balance)}</td></tr></tfoot>
            </table></div>
            <p class="rpt-note card-pad">المديونية ليست من المصروفات ولا تُخصم من الربح.
              ${fin.owner_debts.withdrawn ? `السحب في الفترة: من الدرج ${num(fin.owner_debts.withdrawn_drawer)} · بنكك ${num(fin.owner_debts.withdrawn_bank)}` : ''}</p></div>` : ''}
          ${fin.expenses_by_category.length ? html`<div class="card"><header><h3>المصروفات حسب البند</h3></header><div class="table-wrap"><table class="tbl">
            <thead><tr><th>البند</th><th class="num">عدد المرات</th><th class="num">المبلغ</th><th class="num">النسبة</th></tr></thead>
            <tbody>${fin.expenses_by_category.map((c) => html`<tr><td>${c.category}</td><td class="num">${num(c.count)}</td><td class="num">${num(c.total)}</td>
              <td class="num"><span class="share"><i style="width:${pct(c.total, pf.expenses)}%"></i></span>${pct(c.total, pf.expenses)}%</td></tr>`)}</tbody>
            <tfoot><tr><td colspan="2">المجموع</td><td class="num">${num(pf.expenses)}</td><td class="num">100%</td></tr></tfoot></table></div></div>` : ''}
        </div>` : ''}`)}

      ${section('items', 'الأصناف والمخزون', '', html`
        <div class="cards rpt-items">
          <div class="card"><header><h3>الأصناف الأكثر مبيعاً</h3>${r.top_medicines.length ? html`<span class="muted">${num(r.top_medicines.length)} صنف</span>` : ''}</header>
            <div class="table-wrap rpt-scroll"><table class="tbl">
            <thead><tr><th class="num">#</th><th>الدواء</th><th class="num">الكمية</th><th class="num">المبيعات</th><th class="num">الربح</th></tr></thead>
            <tbody>${r.top_medicines.length ? r.top_medicines.map((m, i) => html`<tr><td class="num muted">${i + 1}</td><td><a href="#/medicines/${m.id}">${m.name}</a></td><td class="num">${num(m.quantity)}</td><td class="num">${num(m.revenue)}</td><td class="num">${num(m.profit)}</td></tr>`) : html`<tr><td colspan="5">${empty()}</td></tr>`}</tbody>
            </table></div></div>
          <div class="stack">
            <div class="card"><header><h3>قيمة المخزون الحالي</h3></header><div class="card-pad"><dl class="kv rpt-kv">
              ${kv('عدد الوحدات', num(inv.units))}
              ${kv('بسعر الشراء', moneyH(inv.cost_value))}
              ${kv('بسعر البيع', moneyH(inv.sell_value))}
              ${kv('الربح المتوقع', moneyH(inv.sell_value - inv.cost_value), { total: true, tone: 'text-ok' })}
              ${kv('منتهي الصلاحية', moneyH(inv.expired_value), { tone: inv.expired_value > 0 ? 'text-danger' : '' })}</dl></div></div>
            <div class="card"><header><h3>المخزون حسب التصنيف</h3></header><div class="table-wrap"><table class="tbl">
              <thead><tr><th>التصنيف</th><th class="num">الأصناف</th><th class="num">الوحدات</th><th class="num">بسعر الشراء</th></tr></thead>
              <tbody>${inv.by_category.length ? inv.by_category.map((c) => html`<tr><td>${c.category}</td><td class="num">${num(c.items)}</td><td class="num">${num(c.units)}</td><td class="num">${num(c.cost_value)}</td></tr>`) : html`<tr><td colspan="4">${empty()}</td></tr>`}</tbody>
            </table></div></div>
          </div>
        </div>`)}`;
  }

  $('#presets').addEventListener('click', (e) => {
    const p = e.target.closest('[data-p]')?.dataset.p;
    if (!p) return;
    const map = { today: [today(), today()], yesterday: [today(-1), today(-1)], 7: [today(-6), today()], month: [first, today()], 30: [today(-29), today()] };
    [$('#from').value, $('#to').value] = map[p];
    root.querySelectorAll('#presets button').forEach((b) => b.classList.toggle('active', b.dataset.p === p));
    load();
  });
  root.addEventListener('change', (e) => {
    if (!['from', 'to'].includes(e.target.id)) return;
    root.querySelectorAll('#presets button').forEach((b) => b.classList.remove('active'));
    load();
  });
  $('#print').addEventListener('click', () => last && printReportDialog(last));
  $('#csv').addEventListener('click', () =>
    last && downloadCsv(`تقرير-المبيعات-${last.r.from}-${last.r.to}.csv`, ['اليوم', 'الفواتير', 'المبيعات', 'التكلفة', 'الربح', 'الخصم'],
      last.r.by_day.map((d) => [d.day, d.count, d.revenue, d.cost, d.profit, d.discount]))
  );
  root.querySelector('[data-p="month"]').classList.add('active');
  await load();
}
