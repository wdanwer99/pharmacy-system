// Next order list: items to buy in the next supplier order. Everyone can add; the admin edits or
// deletes any item and marks items as ordered; a pharmacist edits or deletes their own open items.
// Anyone can tick items and make an order sheet (PDF) of them to send to a supplier. Also printable and exportable.
import {
  GET, POST, PUT, DEL, html, $, $$, num, money, busy, toast, showError, confirmDialog, isAdmin,
  dateTime, empty, today, downloadXlsx, state, packOf, stockText, BOX, modal,
} from '../core.js';
import { setHeader, refreshBadges } from '../main.js';
import { medicinePicker } from '../widgets.js';
import { icon } from '../icons.js';
import { orderSheetDialog } from '../order-sheet.js';

export default async function needs(root) {
  const admin = isAdmin();
  let tab = 'open';
  let rows = [];
  let picked = null; // medicine chosen from the search, or null for a new item typed by name
  // The admin edits or deletes any item; others only items they added that are not ordered yet.
  const canChange = (r) => admin || (r.status === 'open' && r.requested_by === state.user.id);

  setHeader('الطلبية القادمة', html`
    <button class="btn" id="reorder" title="كميات مقترحة حسب سرعة البيع">${icon('chart')} اقتراح حسب المبيعات</button>
    <button class="btn" id="suggest" title="إضافة كل الأصناف النافدة أو تحت الحد الأدنى">${icon('alert')} إضافة النواقص تلقائياً</button>
    <button class="btn" id="print">${icon('print')} طباعة</button>
    <button class="btn" id="export">${icon('download')} تصدير Excel</button>`);

  root.innerHTML = html`
    <form class="card card-pad no-print" id="add-form" style="margin-bottom:16px">
      <div class="need-add">
        <label class="field" style="flex:3"><span>الصنف — ابحث في الأدوية أو اكتب اسم صنف جديد</span>
          <input id="need-name" autocomplete="off" placeholder="مثال: بنادول أو اسم منتج طلبه عميل" required></label>
        <label class="field" style="flex:1;min-width:90px"><span>الكمية</span>
          <input id="need-qty" type="number" min="1" step="1" value="1" required></label>
        <label class="field" style="flex:3"><span>ملاحظة (اختياري)</span>
          <input id="need-note" maxlength="300" placeholder="مثال: طلبه عميل — رقمه 0912…"></label>
        <button class="btn primary" id="need-add">${icon('plus')} إضافة</button>
      </div>
      <div class="muted" id="need-hint"><small>اختر من القائمة لصنف موجود في النظام، أو اكتب الاسم واضغط "إضافة" لصنف جديد.</small></div>
    </form>
    <div class="print-only need-print-head">
      <h2>${state.settings.pharmacy_name || 'الصيدلية'} — الطلبية القادمة</h2>
      <div>${today()}</div>
    </div>
    <div class="toolbar no-print">
      <div class="seg" id="tabs"><button data-tab="open">المطلوب</button><button data-tab="ordered">تم طلبه</button></div>
      <span class="spacer"></span><span class="muted" id="count"></span>
    </div>
    <div class="card"><div class="table-wrap"><table class="tbl" id="needs-table"></table></div></div>
    <div class="btn-row no-print" id="bulk" style="margin-top:12px"></div>`;

  // ----- Add form -----
  const nameInput = $('#need-name', root);
  medicinePicker(nameInput, (m) => {
    picked = m;
    nameInput.value = m.name;
    $('#need-hint', root).innerHTML = html`<small>صنف من النظام — المخزون الحالي: <b>${stockText(m.stock, m)}</b>
      ${packOf(m) > 1 ? html` — الكمية المطلوبة <b>بالعلب</b>` : m.unit || ''}</small>`;
    $('#need-qty', root).select();
  });
  nameInput.addEventListener('input', () => {
    if (picked && nameInput.value !== picked.name) {
      picked = null;
      $('#need-hint', root).innerHTML = html`<small>صنف جديد غير موجود في النظام.</small>`;
    }
  });
  $('#add-form', root).addEventListener('submit', (e) => {
    e.preventDefault();
    const name = nameInput.value.trim();
    if (!name) return nameInput.focus();
    busy($('#need-add', root), async () => {
      const res = await POST('/api/needs', {
        medicine_id: picked?.id,
        name,
        quantity: $('#need-qty', root).value,
        note: $('#need-note', root).value,
      });
      toast(res.merged ? `"${name}" موجود في القائمة — تمت زيادة الكمية` : `تمت إضافة "${name}"`);
      picked = null;
      e.target.reset();
      $('#need-hint', root).innerHTML = html`<small>اختر من القائمة لصنف موجود في النظام، أو اكتب الاسم واضغط "إضافة" لصنف جديد.</small>`;
      nameInput.focus();
      if (tab !== 'open') tab = 'open';
      await load();
      refreshBadges();
    });
  });

  // ----- List -----
  async function load() {
    try {
      rows = await GET('/api/needs?status=' + tab);
    } catch (err) {
      return showError(err);
    }
    root.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $('#count', root).textContent = `${rows.length} صنف`;
    const open = tab === 'open';
    // Quantities are in boxes for medicines that have them; stock and cost_price are per strip.
    const unitOf = (r) => (packOf(r) > 1 ? BOX : r.unit || '');
    const estimate = rows.reduce((s, r) => s + (r.cost_price || 0) * packOf(r) * r.quantity, 0);
    const cols = 1 + 5 + (admin ? 1 : 0) + 2;
    $('#needs-table', root).innerHTML = html`
      <thead><tr>
        <th class="no-print" style="width:36px">${rows.length ? html`<input type="checkbox" id="check-all" aria-label="تحديد الكل">` : ''}</th>
        <th>#</th><th>الصنف</th><th class="num">المخزون</th><th class="num">الكمية المطلوبة</th><th>ملاحظة</th>
        ${admin ? html`<th class="num no-print">التكلفة التقديرية</th>` : ''}
        <th class="no-print">${open ? 'أضافه' : 'تم الطلب'}</th>
        <th class="no-print"></th>
      </tr></thead>
      <tbody>${rows.length
        ? rows.map((r, i) => html`<tr data-id="${r.id}">
            <td class="no-print"><input type="checkbox" data-check="${r.id}" aria-label="تحديد ${r.name}"></td>
            <td>${i + 1}</td>
            <td>${r.medicine_id
                ? html`<a href="#/medicines/${r.medicine_id}"><b>${r.name}</b></a>`
                : html`<b>${r.name}</b> <span class="badge warn">صنف جديد</span>`}</td>
            <td class="num">${r.medicine_id
                ? html`<span class="badge ${r.stock <= 0 ? 'danger' : r.stock <= r.min_stock ? 'warn' : 'ok'}">${stockText(r.stock, r)}</span>`
                : '—'}</td>
            <td class="num">${open && canChange(r)
                ? html`<input class="qty-edit" type="number" min="1" step="1" value="${r.quantity}" data-qty="${r.id}" aria-label="الكمية">
                    <span class="print-only">${num(r.quantity)}</span>`
                : html`<b>${num(r.quantity)}</b>`} ${unitOf(r)}</td>
            <td>${r.note || ''}</td>
            ${admin ? html`<td class="num no-print">${r.cost_price ? num(r.cost_price * packOf(r) * r.quantity) : '—'}</td>` : ''}
            <td class="no-print"><small>${open
                ? html`${r.requested_by_name || ''}<br><span class="muted">${dateTime(r.created_at)}</span>`
                : html`${r.ordered_by_name || ''}<br><span class="muted">${dateTime(r.ordered_at)}</span>`}</small></td>
            <td class="no-print"><div class="btn-row" style="flex-wrap:nowrap">
              ${admin ? (open
                ? html`<button class="btn sm" data-ordered="${r.id}">تم الطلب</button>`
                : html`<button class="btn sm" data-reopen="${r.id}">إرجاع للقائمة</button>`) : ''}
              ${canChange(r) ? html`
                <button class="icon-btn" data-edit="${r.id}" title="تعديل" aria-label="تعديل ${r.name}">${icon('edit', 18)}</button>
                <button class="icon-btn danger" data-del="${r.id}" title="حذف" aria-label="حذف ${r.name}">${icon('trash', 18)}</button>` : ''}
            </div></td>
          </tr>`)
        : html`<tr><td colspan="${cols}">${empty(open
            ? 'القائمة فارغة — أضف صنفاً من الأعلى أو اضغط "إضافة النواقص تلقائياً"'
            : 'لا توجد أصناف تم طلبها بعد')}</td></tr>`}
      </tbody>
      ${admin && open && estimate > 0 ? html`<tfoot class="no-print"><tr>
        <td colspan="${cols - 3}"><b>إجمالي التكلفة التقديرية</b> <small class="muted">(بآخر سعر شراء، للأصناف الموجودة في النظام)</small></td>
        <td class="num"><b>${money(estimate)}</b></td><td colspan="2"></td></tr></tfoot>` : ''}`;
    $('#bulk', root).innerHTML = rows.length
      ? html`<button class="btn primary" id="sheet-selected" disabled>${icon('download')} طلبية PDF للمحدد</button>
          ${admin && open ? html`<button class="btn" id="order-selected" disabled>تم طلب المحدد</button>` : ''}
          <span class="muted"><small>حدد الأصناف ثم أنشئ منها طلبية PDF لإرسالها للمورد${admin && open ? '، أو انقلها إلى "تم طلبه" بعد طلبها' : ''}.</small></span>`
      : '';
  }

  const selected = () => $$('[data-check]', root).filter((c) => c.checked).map((c) => Number(c.dataset.check));
  const updateBulk = () => {
    const n = selected().length;
    const all = $('#check-all', root);
    if (all) {
      all.checked = n > 0 && n === rows.length;
      all.indeterminate = n > 0 && n < rows.length;
    }
    const order = $('#order-selected', root);
    if (order) {
      order.disabled = !n;
      order.textContent = n ? `تم طلب المحدد (${n})` : 'تم طلب المحدد';
    }
    const sheet = $('#sheet-selected', root);
    if (sheet) {
      sheet.disabled = !n;
      sheet.innerHTML = html`${icon('download')} ${n ? `طلبية PDF للمحدد (${n})` : 'طلبية PDF للمحدد'}`;
    }
  };

  async function markOrdered(ids) {
    const res = await POST('/api/needs/ordered', { ids });
    toast(`تم نقل ${res.ordered} صنف إلى "تم طلبه"`);
    await load();
    refreshBadges();
  }

  root.addEventListener('change', async (e) => {
    const el = e.target;
    if (el.id === 'check-all') {
      $$('[data-check]', root).forEach((c) => (c.checked = el.checked));
      updateBulk();
    } else if (el.dataset.check !== undefined) {
      updateBulk();
    } else if (el.dataset.qty !== undefined) {
      const r = rows.find((x) => x.id === Number(el.dataset.qty));
      const q = Math.floor(Number(el.value));
      if (!(q >= 1)) {
        el.value = r.quantity;
        return toast('الكمية يجب أن تكون 1 أو أكثر', 'error');
      }
      try {
        await PUT('/api/needs/' + r.id, { quantity: q });
        r.quantity = q;
        toast(`تم تعديل كمية "${r.name}" إلى ${num(q)}`);
        if (r.cost_price) load(); // refresh the estimated cost
      } catch (err) {
        el.value = r.quantity;
        showError(err);
      }
    }
  });

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset?.qty !== undefined) {
      e.preventDefault();
      e.target.blur();
    }
  });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tab) {
      tab = b.dataset.tab;
      return load();
    }
    if (b.id === 'sheet-selected') {
      const ids = new Set(selected());
      const items = rows.filter((r) => ids.has(r.id));
      if (items.length) busy(b, () => orderSheetDialog(items));
      return;
    }
    if (b.id === 'order-selected') {
      const ids = selected();
      if (ids.length) busy(b, () => markOrdered(ids));
      return;
    }
    if (b.dataset.ordered) return busy(b, () => markOrdered([Number(b.dataset.ordered)]));
    if (b.dataset.edit) return editNeed(rows.find((x) => x.id === Number(b.dataset.edit)));
    if (b.dataset.del) {
      const r = rows.find((x) => x.id === Number(b.dataset.del));
      const where = r.status === 'ordered' ? 'من قائمة "تم طلبه"' : 'من الطلبية القادمة';
      if (!(await confirmDialog(`حذف "${r.name}" ${where}؟`, { danger: true, okText: 'حذف' }))) return;
      return busy(b, async () => {
        await DEL('/api/needs/' + r.id);
        toast('تم الحذف');
        await load();
        refreshBadges();
      });
    }
    if (b.dataset.reopen) {
      return busy(b, async () => {
        await POST(`/api/needs/${b.dataset.reopen}/reopen`);
        toast('أُعيد الصنف إلى قائمة المطلوب');
        await load();
        refreshBadges();
      });
    }
  });

  // ----- Edit dialog: name (only for items not in the medicines list), quantity and note -----
  function editNeed(r) {
    const linked = !!r.medicine_id;
    modal({
      title: `تعديل "${r.name}"`,
      body: html`<form id="need-edit">
        <label class="field"><span>اسم الصنف</span>
          <input name="name" value="${r.name}" maxlength="200" required ${linked ? 'disabled' : ''}>
          ${linked ? html`<small class="muted">الاسم مأخوذ من قائمة الأدوية — عدّله من صفحة الدواء.</small>` : ''}</label>
        <label class="field"><span>الكمية المطلوبة ${packOf(r) > 1 ? `(${BOX})` : r.unit ? `(${r.unit})` : ''}</span>
          <input name="quantity" type="number" min="1" step="1" value="${r.quantity}" required></label>
        <label class="field"><span>ملاحظة</span><input name="note" value="${r.note || ''}" maxlength="300"></label>
      </form>`,
      actions: html`<button class="btn primary" type="submit" form="need-edit">حفظ</button><button class="btn" data-close>إلغاء</button>`,
      onMount(m, close) {
        $('#need-edit', m).addEventListener('submit', (e) => {
          e.preventDefault();
          const f = e.target.elements;
          const body = { quantity: f.quantity.value, note: f.note.value.trim() || null };
          if (!linked) body.name = f.name.value.trim();
          busy(e.submitter || $('[form=need-edit]', m), async () => {
            await PUT('/api/needs/' + r.id, body);
            close();
            toast(`تم تعديل "${body.name || r.name}"`);
            await load();
          });
        });
        if (linked) $('[name=quantity]', m).select(); // the name field is read-only, start on the quantity
      },
    });
  }

  // ----- Header actions -----
  $('#suggest').addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      const res = await POST('/api/needs/suggest');
      toast(res.added ? `تمت إضافة ${res.added} صنف نافد أو تحت الحد الأدنى` : 'لا توجد نواقص جديدة — كل الأصناف النافدة موجودة في القائمة');
      tab = 'open';
      await load();
      refreshBadges();
    })
  );
  $('#reorder').addEventListener('click', () =>
    reorderDialog(async () => {
      tab = 'open';
      await load();
      refreshBadges();
    })
  );
  $('#print').addEventListener('click', () => window.print());
  $('#export').addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      const list = tab === 'open' ? rows : await GET('/api/needs?status=open');
      if (!list.length) return toast('القائمة فارغة', 'warn');
      await downloadXlsx(
        `الطلبية-القادمة-${today()}.xlsx`,
        'الطلبية القادمة',
        ['#', 'الصنف', 'الكمية', 'الوحدة', 'ملاحظة'],
        list.map((r, i) => [i + 1, r.name, r.quantity, packOf(r) > 1 ? BOX : r.unit || '', r.note || '']),
        [6, 40, 10, 12, 40]
      );
    })
  );

  await load();
  nameInput.focus();
}

// ----- Reorder suggestions from sales speed -----
const lsGet = (k, d) => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};
const lsSet = (k, val) => {
  try {
    localStorage.setItem(k, val);
  } catch {}
};

function reorderDialog(onAdded) {
  const admin = isAdmin();
  let data = null;
  modal({
    title: 'اقتراح كميات الطلب حسب المبيعات',
    wide: true,
    body: html`
      <p class="muted" style="margin-top:0">الكمية المقترحة = متوسط البيع اليومي × عدد الأيام المطلوب تغطيتها − المخزون الحالي − الكمية في أوامر شراء مفتوحة.
        عدّل الكمية إن أردت، ثم حدد الأصناف واضغط "إضافة للطلبية".</p>
      <div class="btn-row" style="align-items:flex-end;margin-bottom:10px">
        <label class="field" style="margin:0"><span>حسب مبيعات آخر</span><select id="ro-days">
          ${[14, 30, 60, 90, 180].map((d) => html`<option value="${d}">${d} يوم</option>`)}</select></label>
        <label class="field" style="margin:0"><span>تكفي لمدة (يوم)</span>
          <input id="ro-cover" type="number" min="1" max="365" step="1" style="width:110px"></label>
        <span class="muted" id="ro-count"></span>
      </div>
      <div class="table-wrap" style="max-height:55vh;overflow:auto"><table class="tbl" id="ro-table"></table></div>`,
    actions: html`<button class="btn primary" id="ro-add" disabled>إضافة للطلبية</button><button class="btn" data-close>إغلاق</button>`,
    onMount(r, close) {
      const daysSel = $('#ro-days', r);
      const coverIn = $('#ro-cover', r);
      daysSel.value = lsGet('reorderDays', '60');
      if (!daysSel.value) daysSel.value = '60';
      coverIn.value = lsGet('reorderCover', '30');
      const unitOf = (x) => (packOf(x) > 1 ? BOX : x.unit || '');

      const checked = () => $$('[data-ro]', r).filter((c) => c.checked);
      const sync = () => {
        const n = checked().length;
        const btn = $('#ro-add', r);
        btn.disabled = !n;
        btn.textContent = n ? `إضافة للطلبية (${n})` : 'إضافة للطلبية';
      };

      async function load() {
        const cover = Math.min(365, Math.max(1, Math.floor(Number(coverIn.value) || 30)));
        coverIn.value = cover;
        lsSet('reorderDays', daysSel.value);
        lsSet('reorderCover', String(cover));
        $('#ro-table', r).innerHTML = html`<tbody><tr><td class="muted">جارٍ الحساب…</td></tr></tbody>`;
        try {
          data = await GET(`/api/needs/reorder?days=${daysSel.value}&cover=${cover}`);
        } catch (err) {
          return showError(err);
        }
        const rows = data.rows;
        $('#ro-count', r).textContent = `${rows.length} صنف`;
        $('#ro-table', r).innerHTML = html`
          <thead><tr><th style="width:36px"><input type="checkbox" id="ro-all" aria-label="تحديد الكل"></th>
            <th>الصنف</th><th class="num">بيع يومي</th><th class="num">المخزون</th><th class="num">يكفي</th>
            <th class="num">في أوامر شراء</th><th class="num">الكمية المقترحة</th>${admin ? html`<th class="num">التكلفة التقديرية</th>` : ''}</tr></thead>
          <tbody>${rows.length
            ? rows.map((x) => html`<tr>
                <td>${x.on_list
                  ? html`<input type="checkbox" disabled title="موجود في الطلبية">`
                  : html`<input type="checkbox" data-ro="${x.medicine_id}" aria-label="تحديد ${x.name}">`}</td>
                <td><b>${x.name}</b>${x.on_list ? html` <span class="badge">في الطلبية (${num(x.on_list)})</span>` : ''}
                  <br><small class="muted">بيع ${stockText(x.sold, x)} خلال ${x.window_days} يوم</small></td>
                <td class="num">${num(x.daily)}</td>
                <td class="num"><span class="badge ${x.stock <= 0 ? 'danger' : x.days_left < 7 ? 'warn' : ''}">${stockText(x.stock, x)}</span></td>
                <td class="num">${x.days_left === null ? '—' : `${num(x.days_left)} يوم`}</td>
                <td class="num">${x.on_order ? stockText(x.on_order, x) : '—'}</td>
                <td class="num"><input class="qty-edit" type="number" min="1" step="1" value="${x.quantity}" data-roq="${x.medicine_id}"
                  aria-label="الكمية" ${x.on_list ? 'disabled' : ''}> ${unitOf(x)}</td>
                ${admin ? html`<td class="num" data-cost="${x.medicine_id}">${x.cost_price ? num(x.cost_price * packOf(x) * x.quantity) : '—'}</td>` : ''}
              </tr>`)
            : html`<tr><td colspan="8">${empty('لا توجد اقتراحات — المخزون يكفي للفترة المحددة، أو لا توجد مبيعات في هذه الفترة')}</td></tr>`}
          </tbody>`;
        sync();
      }

      r.addEventListener('change', (e) => {
        const el = e.target;
        if (el === daysSel || el === coverIn) return load();
        if (el.id === 'ro-all') $$('[data-ro]', r).forEach((c) => (c.checked = el.checked));
        if (el.dataset.roq) {
          const x = data.rows.find((y) => y.medicine_id === Number(el.dataset.roq));
          const q = Math.max(1, Math.floor(Number(el.value) || 1));
          el.value = q;
          const cell = $(`[data-cost="${x.medicine_id}"]`, r);
          if (cell && x.cost_price) cell.textContent = num(x.cost_price * packOf(x) * q);
          const box = $(`[data-ro="${x.medicine_id}"]`, r);
          if (box) box.checked = true;
        }
        sync();
      });
      coverIn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          load();
        }
      });
      $('#ro-add', r).addEventListener('click', (e) =>
        busy(e.currentTarget, async () => {
          const items = checked().map((c) => ({
            medicine_id: Number(c.dataset.ro),
            quantity: $(`[data-roq="${c.dataset.ro}"]`, r).value,
          }));
          const res = await POST('/api/needs/reorder', { days: data.days, cover: data.cover, items });
          toast(`تمت إضافة ${res.added} صنف إلى الطلبية القادمة${res.skipped ? ` (${res.skipped} موجود مسبقاً)` : ''}`);
          close();
          await onAdded();
        })
      );
      load();
    },
  });
}
