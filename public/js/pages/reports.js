// Reports (admin): sales & profit by day, top medicines, payment methods, inventory value.
import { GET, html, $, num, moneyH, qs, today, empty, PAYMENT_LABELS, RECEIPT_LABELS, PAYOUT_LABELS, downloadCsv, showError, state } from '../core.js';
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
      const [r, inv, fin] = await Promise.all([
        GET('/api/reports/sales' + qs({ from, to })), GET('/api/reports/inventory'), GET('/api/reports/finance' + qs({ from, to })),
      ]);
      data = r;
      paint(r, inv, fin);
    } catch (err) {
      showError(err);
    }
  }

  function paint(r, inv, fin) {
    const pf = fin.profit;
    const cf = fin.cash_flow;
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
      <div class="cards c3" style="margin-bottom:16px">
        <div class="card"><header><h3>صافي الربح</h3></header><div class="card-pad"><dl class="kv">
          <dt>إجمالي الربح من المبيعات</dt><dd>${moneyH(pf.gross_profit)}</dd>
          <dt>− المصروفات</dt><dd>${moneyH(pf.expenses)}</dd>
          <dt>− التالف والمُتلف</dt><dd>${moneyH(pf.stock_losses)}</dd>
          <dt><b>صافي الربح</b></dt><dd class="${pf.net_profit < 0 ? 'text-danger' : 'text-ok'}" style="font-size:1.2rem">${moneyH(pf.net_profit)}</dd></dl>
          <p class="muted" style="margin-bottom:0"><small>الربح يُحسب عند البيع حتى لو لم يُحصَّل المبلغ بعد (البيع الآجل).</small></p></div></div>
        <div class="card"><header><h3>حركة النقد (الداخل والخارج)</h3></header><div class="card-pad"><dl class="kv">
          ${cf.receipts.map((x) => html`<dt>مستلم — ${RECEIPT_LABELS[x.method] || x.method}</dt><dd>${moneyH(x.net)}</dd>`)}
          ${cf.cash_exchanged ? html`<dd style="grid-column:1/-1;margin:0"><small class="muted">يشمل كاش مقابل بنكك ${num(cf.cash_exchanged)}: خرج من النقدي ودخل في بنكك</small></dd>` : ''}
          <dt>إجمالي المستلم من العملاء</dt><dd>${moneyH(cf.money_in)}</dd>
          <dt>− مدفوع للموردين</dt><dd>${moneyH(cf.supplier_paid)}</dd>
          <dt>− المصروفات</dt><dd>${moneyH(cf.expenses)}</dd>
          <dt><b>صافي حركة النقد</b></dt><dd class="${cf.net < 0 ? 'text-danger' : 'text-ok'}" style="font-size:1.2rem">${moneyH(cf.net)}</dd>
          ${cf.owner_withdrawn || cf.owner_repaid ? html`
            <dt>− سحب الملاك (مديونية)</dt><dd>${moneyH(cf.owner_withdrawn)}</dd>
            <dt>+ سداد الملاك</dt><dd>${moneyH(cf.owner_repaid)}</dd>
            <dt><b>الصافي بعد المديونية</b></dt><dd class="${cf.net_after_owners < 0 ? 'text-danger' : 'text-ok'}"><b>${moneyH(cf.net_after_owners)}</b></dd>` : ''}</dl>
          ${cf.supplier_by_method.length ? html`<p class="muted" style="margin-bottom:0"><small>مدفوعات الموردين: ${cf.supplier_by_method.map((x) => `${PAYOUT_LABELS[x.method] || x.method} ${num(x.total)}`).join(' · ')}</small></p>` : ''}</div></div>
        <div class="card"><header><h3>الديون والصندوق</h3></header><div class="card-pad"><dl class="kv">
          <dt>ديون على العملاء (الآن)</dt><dd class="${fin.receivables > 0 ? 'text-warn' : ''}">${moneyH(fin.receivables)}</dd>
          <dt>مستحق للموردين (الآن)</dt><dd class="${fin.payables > 0 ? 'text-danger' : ''}">${moneyH(fin.payables)}</dd>
          <dt>النقد في الدرج (الآن)</dt><dd>${fin.shifts.drawer_now == null ? '—' : moneyH(fin.shifts.drawer_now)}</dd>
          <dt>أُخذ من الدرج في الفترة</dt><dd>${moneyH(fin.shifts.taken_out)}</dd>
          <dt>ورديات مغلقة في الفترة</dt><dd>${num(fin.shifts.count)}</dd>
          <dt>عجز الصندوق</dt><dd class="${fin.shifts.shortage > 0 ? 'text-danger' : ''}">${moneyH(fin.shifts.shortage)}</dd>
          <dt>زيادة الصندوق</dt><dd>${moneyH(fin.shifts.surplus)}</dd></dl>
          <p style="margin-bottom:0"><a href="#/shift">سجل الورديات</a> · <a href="#/expenses">المصروفات</a> · <a href="#/suppliers">الموردون</a></p></div></div>
      </div>
      ${fin.owner_debts.by_owner.length ? html`<div class="card" style="margin-bottom:16px"><header><h3>المديونية (سحب الملاك والمديرين)</h3><a href="#/debts">التفاصيل</a></header>
        <div class="table-wrap"><table class="tbl">
        <thead><tr><th>الشخص</th><th class="num">سحب في الفترة</th><th class="num">سداد في الفترة</th><th class="num">المتبقي عليه الآن</th></tr></thead>
        <tbody>${fin.owner_debts.by_owner.map((o) => html`<tr><td>${o.full_name}</td><td class="num">${num(o.withdrawn)}</td><td class="num">${num(o.repaid)}</td>
          <td class="num"><b class="${o.balance > 0 ? 'text-danger' : ''}">${num(o.balance)}</b></td></tr>`)}</tbody>
        <tfoot><tr><td>المجموع</td><td class="num">${num(fin.owner_debts.withdrawn)}</td><td class="num">${num(fin.owner_debts.repaid)}</td><td class="num">${num(fin.owner_debts.balance)}</td></tr></tfoot>
        </table></div>
        <p class="muted card-pad" style="margin:0"><small>المديونية ليست من المصروفات ولا تُخصم من الربح.
          ${fin.owner_debts.withdrawn ? `السحب في الفترة: من الدرج ${num(fin.owner_debts.withdrawn_drawer)} · بنكك ${num(fin.owner_debts.withdrawn_bank)}` : ''}</small></p></div>` : ''}
      ${fin.expenses_by_category.length ? html`<div class="card" style="margin-bottom:16px"><header><h3>المصروفات حسب البند</h3></header><div class="table-wrap"><table class="tbl">
        <thead><tr><th>البند</th><th class="num">عدد المرات</th><th class="num">المبلغ</th></tr></thead>
        <tbody>${fin.expenses_by_category.map((c) => html`<tr><td>${c.category}</td><td class="num">${c.count}</td><td class="num">${num(c.total)}</td></tr>`)}</tbody>
        <tfoot><tr><td colspan="2">المجموع</td><td class="num">${num(pf.expenses)}</td></tr></tfoot></table></div></div>` : ''}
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
