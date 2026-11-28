import { GET, html, $, num, moneyH, qs, empty, dateOnly, showError, isAdmin } from '../core.js';
import { setHeader } from '../main.js';
import { icon } from '../icons.js';

export const PO_STATUS = { draft: ['مسودة', ''], ordered: ['تم الطلب', 'info'], received: ['مستلم', 'ok'], cancelled: ['ملغي', 'danger'] };

export default async function purchases(root) {
  setHeader('أوامر الشراء', isAdmin() ? html`<a class="btn primary" href="#/purchases/new">${icon('plus')} أمر شراء جديد</a>` : '');
  let status = '';
  root.innerHTML = html`
    <div class="toolbar"><div class="seg" id="st"><button data-s="">الكل</button><button data-s="draft">مسودة</button><button data-s="ordered">تم الطلب</button><button data-s="received">مستلم</button><button data-s="cancelled">ملغي</button></div></div>
    <p class="muted" style="margin-top:-6px"><small>عند استلام البضاعة افتح الأمر واضغط "استلام البضاعة" وأدخل تاريخ الانتهاء ورقم التشغيلة لكل صنف — تتم إضافتها للمخزون تلقائياً.</small></p>
    <div class="card"><div class="table-wrap"><table class="tbl">
      <thead><tr><th>#</th><th>المورد</th><th>تاريخ الطلب</th><th>تاريخ الاستلام</th><th class="num">الأصناف</th>${isAdmin() ? html`<th class="num">الإجمالي</th><th class="num">المتبقي للمورد</th>` : ''}<th>الحالة</th></tr></thead>
      <tbody id="rows"></tbody></table></div></div>`;
  async function load() {
    root.querySelectorAll('#st button').forEach((b) => b.classList.toggle('active', b.dataset.s === status));
    const rows = await GET('/api/purchase-orders' + qs({ status })).catch((e) => (showError(e), []));
    $('#rows').innerHTML = rows.length
      ? rows.map((o) => html`<tr class="clickable" data-id="${o.id}"><td>${o.id}</td><td><b>${o.supplier_name}</b></td><td>${dateOnly(o.order_date)}</td>
          <td>${dateOnly(o.received_date) || '—'}</td><td class="num">${o.item_count}</td>${isAdmin() ? html`<td class="num">${moneyH(o.total)}</td>
            <td class="num">${o.status === 'received' && o.total - o.paid > 0.005 ? html`<span class="badge warn">${num(o.total - o.paid)}</span>` : o.status === 'received' ? html`<span class="badge ok">مسدد</span>` : '—'}</td>` : ''}
          <td><span class="badge ${PO_STATUS[o.status][1]}">${PO_STATUS[o.status][0]}</span></td></tr>`).join('')
      : html`<tr><td colspan="8">${empty('لا توجد أوامر شراء')}</td></tr>`;
  }
  $('#st').addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]');
    if (b) {
      status = b.dataset.s;
      load();
    }
  });
  $('#rows').addEventListener('click', (e) => {
    const tr = e.target.closest('[data-id]');
    if (tr) location.hash = '#/purchases/' + tr.dataset.id;
  });
  await load();
}
