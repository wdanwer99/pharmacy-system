// Cash for Bankak (admin): every time a customer took cash from the drawer for a Bankak transfer.
import { GET, DEL, html, $, num, moneyH, busy, toast, today, empty, qs, showError, dateTime, confirmDialog, downloadCsv } from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';
import { icon } from '../icons.js';

export default async function exchanges(root) {
  setHeader('الكاش مقابل بنكك', html`<button class="btn" id="csv">${icon('download')} تصدير</button>
    <a class="btn" href="#/bank">تحويلات بنكك</a>`);
  let data = { rows: [], summary: {} };
  root.innerHTML = html`
    <div class="toolbar">
      <label>من <input type="date" id="from" value="${today().slice(0, 8) + '01'}"></label>
      <label>إلى <input type="date" id="to" value="${today()}"></label>
    </div>
    <p class="muted" style="margin-top:-6px"><small>يأخذ العميل كاشاً من الدرج ويحوّل نفس المبلغ ببنكك. يُطابَق التحويل من صفحة "تحويلات بنكك".</small></p>
    <div id="out"></div>`;

  async function load() {
    try {
      data = await GET('/api/cash-exchanges' + qs({ from: $('#from').value, to: $('#to').value }));
    } catch (err) {
      return showError(err);
    }
    const s = data.summary;
    $('#out').innerHTML = html`
      <div class="stats">
        ${statCard('كاش خرج من الدرج', moneyH(s.total), { sub: `${s.count} عملية${s.with_sale ? ` (${s.with_sale} مع فاتورة)` : ''}` })}
        ${statCard('لم يُطابق تحويلها بعد', moneyH(s.unmatched_total), { tone: s.unmatched_count ? 'warn' : 'ok', sub: `${s.unmatched_count} عملية`, href: '#/bank' })}
      </div>
      <div class="card"><div class="table-wrap"><table class="tbl">
        <thead><tr><th>التاريخ والوقت</th><th>الصيدلي</th><th class="num">الكاش</th><th>رقم العملية</th><th>مع فاتورة</th><th class="num">إجمالي التحويل</th><th>المطابقة</th><th></th></tr></thead>
        <tbody>${data.rows.length
          ? data.rows.map((x) => html`<tr>
              <td>${dateTime(x.created_at)}</td><td>${x.user_name}</td><td class="num"><b>${num(x.amount)}</b></td>
              <td><b dir="ltr" style="letter-spacing:.15em">${x.bank_ref}</b></td>
              <td>${x.sale_id ? html`<a href="#/sales/${x.sale_id}">${x.invoice_no}</a> <small class="muted">(${num(x.sale_total)})</small>` : html`<span class="muted">—</span>`}</td>
              <td class="num">${num(x.amount + (x.sale_total || 0))}</td>
              <td>${x.matched ? html`<span class="badge ok">✓ مطابق</span>` : html`<span class="badge warn">غير مطابق</span>`}</td>
              <td>${x.shift_closed_at ? '' : html`<button class="icon-btn" data-del="${x.id}" title="حذف (خطأ في الإدخال)">${icon('trash', 18)}</button>`}</td></tr>`)
          : html`<tr><td colspan="8">${empty('لا توجد عمليات في هذه الفترة')}</td></tr>`}</tbody>
        ${data.rows.length ? html`<tfoot><tr><td colspan="2">المجموع</td><td class="num">${num(s.total)}</td><td colspan="5"></td></tr></tfoot>` : ''}
      </table></div></div>`;
  }

  root.addEventListener('change', (e) => ['from', 'to'].includes(e.target.id) && load());
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    const x = data.rows.find((r) => r.id === Number(b.dataset.del));
    const msg = `حذف عملية الكاش ${num(x.amount)} (رقم ${x.bank_ref})؟\nاستخدمه فقط إذا لم يخرج الكاش فعلاً — يعود المبلغ إلى المتوقع في الدرج.`;
    if (!(await confirmDialog(msg, { danger: true, okText: 'حذف' }))) return;
    busy(null, async () => {
      await DEL('/api/cash-exchanges/' + x.id);
      toast('تم الحذف');
      load();
    });
  });
  $('#csv').addEventListener('click', () =>
    downloadCsv(`كاش-مقابل-بنكك-${data.from}-${data.to}.csv`, ['التاريخ', 'الصيدلي', 'الكاش', 'رقم العملية', 'رقم الفاتورة', 'إجمالي التحويل', 'المطابقة'],
      data.rows.map((x) => [dateTime(x.created_at), x.user_name, x.amount, x.bank_ref, x.invoice_no || '', x.amount + (x.sale_total || 0), x.matched ? 'مطابق' : 'غير مطابق']))
  );
  await load();
}
