// Bankak transfers (admin): every transfer received from customers with the transaction number the cashier
// typed. Export to Excel, compare with the pharmacy's bank account, and tick off the ones found there.
import {
  GET, POST, PUT, html, $, num, moneyH, modal, busy, toast, today, empty, qs, showError, dateTime, downloadXlsx,
} from '../core.js';
import { setHeader } from '../main.js';
import { statCard } from '../widgets.js';
import { icon } from '../icons.js';

const KIND = { sale: 'بيع', debt: 'سداد دين', exchange: 'كاش مقابل بنكك' };
/** What a transfer paid for: a sale with cash for Bankak is one transfer for both. */
const kindText = (r) => (r.kind === 'sale' && r.cash_out > 0 ? 'بيع + كاش' : KIND[r.kind]);

export default async function bank(root) {
  setHeader('تحويلات بنكك', html`<button class="btn primary" id="xlsx">${icon('download')} تصدير Excel</button>`);
  const first = today().slice(0, 8) + '01';
  let status = '';
  let data = { rows: [], summary: {} };

  root.innerHTML = html`
    <div class="toolbar">
      <label>من <input type="date" id="from" value="${first}"></label>
      <label>إلى <input type="date" id="to" value="${today()}"></label>
      <div class="seg" id="st"><button data-s="">الكل</button><button data-s="unmatched">غير مطابق</button><button data-s="matched">مطابق</button><button data-s="noref">بدون رقم</button><button data-s="duplicate">رقم مكرر</button></div>
    </div>
    <p class="muted" style="margin-top:-6px"><small>صدّر الكشف إلى Excel وقارنه بكشف حساب بنكك، ثم ضع علامة "مطابق" على كل تحويل وجدته في الحساب. التحويلات غير المطابقة تبقى ظاهرة حتى تراجعها.</small></p>
    <div id="out"></div>`;

  async function load() {
    root.querySelectorAll('#st button').forEach((b) => b.classList.toggle('active', b.dataset.s === status));
    try {
      data = await GET('/api/bank-transfers' + qs({ from: $('#from').value, to: $('#to').value, status }));
    } catch (err) {
      return showError(err);
    }
    const s = data.summary;
    $('#out').innerHTML = html`
      <div class="stats">
        ${statCard('إجمالي التحويلات', moneyH(s.total), { sub: `${s.count} تحويل` })}
        ${statCard('مطابق', moneyH(s.matched_total), { tone: 'ok', sub: `${s.matched_count} تحويل` })}
        ${statCard('غير مطابق بعد', moneyH(s.unmatched_total), { tone: s.unmatched_count ? 'warn' : '', sub: `${s.unmatched_count} تحويل` })}
        ${statCard('بدون رقم عملية', num(s.missing_ref), { tone: s.missing_ref ? 'warn' : '' })}
        ${s.duplicates ? statCard('أرقام مكررة في نفس اليوم', num(s.duplicates), { tone: 'danger' }) : ''}
      </div>
      <div class="card"><div class="table-wrap"><table class="tbl">
        <thead><tr><th>التاريخ والوقت</th><th>الفاتورة</th><th>العميل</th><th>النوع</th><th>استلمها</th><th class="num">المبلغ</th><th>رقم العملية</th><th>المطابقة</th><th></th></tr></thead>
        <tbody>${data.rows.length
          ? data.rows.map((r) => html`<tr class="${r.matched_at ? 'muted-row' : ''}">
              <td>${dateTime(r.created_at)}</td>
              <td>${r.sale_id
                ? html`<a href="#/sales/${r.sale_id}">${r.invoice_no}</a>${r.sale_status === 'returned' ? html` <span class="badge danger">مرتجعة</span>` : ''}`
                : html`<span class="muted">—</span>`}</td>
              <td>${r.customer_name || html`<span class="muted">—</span>`}</td>
              <td>${kindText(r)}${r.cash_out > 0 ? html`<br><small class="muted">كاش ${num(r.cash_out)}${r.sale_amount > 0 ? ` + فاتورة ${num(r.sale_amount)}` : ''}</small>` : ''}</td><td>${r.user_name}</td>
              <td class="num"><b>${num(r.amount)}</b></td>
              <td>${r.bank_ref
                ? html`<b dir="ltr" style="letter-spacing:.15em">${r.bank_ref}</b>${r.duplicate ? html` <span class="badge danger" title="نفس الرقم مسجل أكثر من مرة في هذا اليوم">مكرر</span>` : ''}`
                : html`<span class="badge warn">بدون رقم</span>`}</td>
              <td>${r.matched_at
                ? html`<span class="badge ok" title="${dateTime(r.matched_at)} — ${r.matched_by_name || ''}">✓ مطابق</span>`
                : html`<span class="badge">غير مطابق</span>`}</td>
              <td class="btn-row"><button class="btn sm ${r.matched_at ? '' : 'primary'}" data-match="${r.key}">${r.matched_at ? 'إلغاء المطابقة' : 'مطابق'}</button>
                <button class="btn sm" data-ref="${r.key}">${r.bank_ref ? 'تصحيح الرقم' : 'إضافة الرقم'}</button></td></tr>`)
          : html`<tr><td colspan="9">${empty('لا توجد تحويلات في هذه الفترة')}</td></tr>`}</tbody>
      </table></div></div>`;
  }

  function editRef(row) {
    modal({
      title: `رقم عملية بنكك — ${row.invoice_no ? `فاتورة ${row.invoice_no}` : row.kind === 'debt' ? `سداد دين ${row.customer_name}` : 'كاش مقابل بنكك'}`,
      body: html`<form id="rf"><p>المبلغ: <b>${num(row.amount)}</b> — ${dateTime(row.created_at)}</p>
        <label class="field"><span>رقم العملية — أكثر من رقم؟ افصل بفاصلة</span>
          <input name="bank_ref" maxlength="250" autocapitalize="characters" spellcheck="false" dir="ltr" autocomplete="off" value="${row.bank_ref || ''}" placeholder="مثال: 4821, 7390" style="letter-spacing:.1em;font-size:1.2rem"></label>
        <p class="muted"><small>${row.cash_out > 0 ? 'صُرف كاش مقابل هذا التحويل: الرقم مطلوب ولا يمكن حذفه.' : 'اتركه فارغاً لحذف الرقم.'}</small></p>
        <button class="btn primary">حفظ</button></form>`,
      onMount(r, close) {
        $('#rf', r).addEventListener('submit', (e) => {
          e.preventDefault();
          busy(e.submitter, async () => {
            await PUT('/api/bank-transfers/' + row.key, { bank_ref: e.target.bank_ref.value });
            toast('تم الحفظ');
            close();
            load();
          });
        });
      },
    });
  }

  root.addEventListener('change', (e) => ['from', 'to'].includes(e.target.id) && load());
  $('#st').addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]');
    if (!b) return;
    status = b.dataset.s;
    load();
  });
  root.addEventListener('click', (e) => {
    const m = e.target.closest('[data-match]');
    if (m) {
      const row = data.rows.find((r) => r.key === m.dataset.match);
      return busy(m, async () => {
        await POST(`/api/bank-transfers/${row.key}/match`, { matched: !row.matched_at });
        await load();
      });
    }
    const ref = e.target.closest('[data-ref]');
    if (ref) editRef(data.rows.find((r) => r.key === ref.dataset.ref));
  });

  // The sheet lists what is on screen (date range + filter), oldest first, like a bank statement.
  $('#xlsx').addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      if (!data.rows.length) return toast('لا توجد تحويلات للتصدير', 'warn');
      const rows = [...data.rows].reverse().map((r) => [
        r.created_at.slice(0, 10), r.created_at.slice(11, 16), r.bank_ref || '', r.amount, r.invoice_no || '', r.customer_name || '',
        kindText(r), r.user_name, r.sale_status === 'returned' ? 'مرتجعة' : '',
        r.matched_at ? 'مطابق' : 'غير مطابق', r.matched_at ? dateTime(r.matched_at) : '',
      ]);
      rows.push(['', '', 'الإجمالي', Math.round(data.rows.reduce((a, r) => a + r.amount, 0) * 100) / 100, `${data.rows.length} تحويل`]);
      await downloadXlsx(`تحويلات-بنكك-${data.from}-${data.to}.xlsx`, 'تحويلات بنكك',
        ['التاريخ', 'الوقت', 'رقم العملية', 'المبلغ', 'رقم الفاتورة', 'العميل', 'النوع', 'استلمها', 'حالة الفاتورة', 'المطابقة', 'تاريخ المطابقة'],
        rows, [12, 8, 13, 14, 13, 24, 10, 18, 13, 12, 18]);
    })
  );

  await load();
}
