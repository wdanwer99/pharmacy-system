// Reusable widgets: autocomplete search box, barcode scanner listener.
import { GET, bgGET, api, html, esc, num, money, debounce, state, qs, packOf, stockText, stripName, BOX, boxLabel } from './core.js';

/**
 * Turn an <input> into an autocomplete.
 *  fetchItems(q) -> Promise<items>, render(item) -> Raw html, onPick(item)
 *  onEnter(q) is tried first when Enter is pressed (used for exact barcode lookups).
 */
export function autocomplete(input, { fetchItems, render, onPick, onEnter, minChars = 1 }) {
  const wrap = document.createElement('div');
  wrap.className = 'ac-wrap';
  input.replaceWith(wrap);
  wrap.append(input);
  const list = document.createElement('div');
  list.className = 'ac-list';
  list.hidden = true;
  wrap.append(list);
  input.setAttribute('autocomplete', 'off');
  let items = [];
  let active = -1;
  let seq = 0;

  const close = () => {
    list.hidden = true;
    active = -1;
  };
  const paint = () => {
    list.innerHTML = items.length
      ? items.map((it, i) => html`<div class="ac-item ${i === active ? 'active' : ''}" data-i="${i}">${render(it)}</div>`).join('')
      : `<div class="ac-empty">لا توجد نتائج</div>`;
    list.hidden = false;
  };
  const pick = (it) => {
    close();
    onPick(it);
  };
  const search = debounce(async () => {
    const q = input.value.trim();
    if (q.length < minChars) return close();
    const my = ++seq;
    try {
      const res = await fetchItems(q);
      if (my !== seq) return;
      items = res;
      active = items.length ? 0 : -1;
      paint();
    } catch {}
  }, 180);

  input.addEventListener('input', search);
  input.addEventListener('focus', () => input.value.trim().length >= minChars && search());
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (list.hidden || !items.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      paint();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      seq++; // cancel pending searches
      if (onEnter && (await onEnter(q))) {
        close();
        return;
      }
      if (!list.hidden && items[active]) return pick(items[active]);
      try {
        items = await fetchItems(q);
        if (items.length === 1) pick(items[0]);
        else {
          active = items.length ? 0 : -1;
          paint();
        }
      } catch {}
    } else if (e.key === 'Escape' && !list.hidden) {
      e.stopPropagation();
      close();
    }
  });
  list.addEventListener('mousedown', (e) => {
    const el = e.target.closest('[data-i]');
    if (el) {
      e.preventDefault();
      pick(items[Number(el.dataset.i)]);
    }
  });
  return { close, wrap };
}

/** Medicine search box. Scanning a barcode into it picks the exact match immediately. */
export function medicinePicker(input, onPick, { showCost = false } = {}) {
  return autocomplete(input, {
    fetchItems: (q) => GET('/api/medicines' + qs({ q, limit: 30 })),
    onEnter: async (q) => {
      try {
        const m = await GET('/api/medicines/barcode/' + encodeURIComponent(q));
        input.value = '';
        onPick(m);
        return true;
      } catch {
        return false;
      }
    },
    render: (m) => html`
      <div class="ac-main"><b>${m.name}</b>${m.generic_name ? html` <small>${m.generic_name}</small>` : ''}
        ${m.requires_prescription ? html`<span class="badge warn">بوصفة</span>` : ''}</div>
      <div class="ac-meta">
        <span class="${m.stock <= 0 ? 'text-danger' : ''}">المخزون: ${stockText(m.stock, m)}</span>
        <span>${showCost
          ? `الشراء${packOf(m) > 1 ? ` لل${BOX}` : ''}: ${money(m.cost_price * packOf(m))}`
          : packOf(m) > 1 ? `${boxLabel(m)} ${money(m.pack_price)} · ${stripName(m)} ${money(m.sell_price)}` : money(m.sell_price)}</span>
      </div>`,
    onPick: (m) => {
      input.value = '';
      onPick(m);
    },
  });
}

export function customerPicker(input, onPick) {
  return autocomplete(input, {
    fetchItems: (q) => GET('/api/customers' + qs({ q })),
    render: (c) => html`<div class="ac-main"><b>${c.name}</b></div><div class="ac-meta"><span dir="ltr">${c.phone || ''}</span>
      ${c.balance > 0 ? html`<span class="text-danger">عليه: ${money(c.balance)}</span>` : ''}</div>`,
    onPick,
  });
}

/**
 * USB barcode scanners "type" the code very fast and press Enter.
 * When no text field has focus, we capture that burst and emit it as a scan.
 */
export function listenForScanner(onScan) {
  let buf = '';
  let last = 0;
  const handler = (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (typing || document.querySelector('.modal-backdrop')) return;
    const now = Date.now();
    if (now - last > 80) buf = '';
    last = now;
    if (e.key === 'Enter') {
      if (buf.length >= 3) {
        e.preventDefault();
        onScan(buf);
      }
      buf = '';
    } else if (e.key.length === 1) buf += e.key;
  };
  document.addEventListener('keydown', handler);
  return () => document.removeEventListener('keydown', handler);
}

/**
 * Codes scanned with a phone camera for this page (see server/api/scanner.js). The page is a "station" the phone
 * picks; it asks the server for new codes in a loop. Its id is kept for this tab, so a reload stays the same
 * station and the codes it already handled are not handled again. Returns a function that stops listening.
 */
export function listenForPhoneScanner(onScan) {
  const KEY = 'pharmacy:scanner-station';
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(KEY));
  } catch {}
  const fresh = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16)); // randomUUID needs HTTPS; this works on plain http too
    return { id: [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(''), after: 0, user: state.user?.id };
  };
  if (!saved || !/^[a-f0-9]{32}$/.test(saved.id) || saved.user !== state.user?.id) saved = fresh();
  const save = () => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(saved));
    } catch {}
  };
  save();
  let stopped = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  (async () => {
    while (!stopped && state.user) {
      let res;
      try {
        res = await bgGET('/api/scanner/wait' + qs({ station: saved.id, after: saved.after }));
      } catch {
        await sleep(3000); // server restarting or the network dropped: try again
        continue;
      }
      if (res.replaced) {
        if (stopped) return;
        saved = fresh(); // a duplicated tab now uses our id: become a separate station
        save();
        continue;
      }
      for (const { seq, code } of res.codes || []) {
        // Not while a dialog is open (e.g. payment): the code waits, as a USB scan would be ignored there.
        while (!stopped && document.querySelector('.modal-backdrop')) await sleep(300);
        if (stopped) return; // not confirmed: the next POS page gets it again
        if (seq <= saved.after) continue;
        saved.after = seq;
        save();
        try {
          await onScan(code);
        } catch {}
      }
    }
  })();

  return () => {
    stopped = true;
    // Tell the server right away, so the phone stops sending here instead of after the timeout.
    api('POST', '/api/scanner/leave', { station: saved.id }, { background: true }).catch(() => {});
  };
}

export function statCard(label, value, { tone = '', href = '', sub = '' } = {}) {
  const inner = html`<div class="stat-label">${label}</div><div class="stat-value">${value}</div>${sub ? html`<div class="stat-sub">${sub}</div>` : ''}`;
  return href
    ? html`<a class="stat ${tone}" href="${href}">${inner}</a>`
    : html`<div class="stat ${tone}">${inner}</div>`;
}

export { esc, state };
