'use strict';
// A stand-alone price list for when the pharmacy PC is not available: one HTML file with the prices
// inside it, opened from a phone (or any browser) without the server or the internet.
// Only what a customer may hear is in it: names, barcode and sale prices — never purchase prices or stock.

function catalogData(db) {
  const settings = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
  const rows = db
    .prepare(
      `SELECT name, generic_name, barcode, unit, sell_price, pack_size, pack_price
       FROM medicines WHERE active = 1 ORDER BY name COLLATE NOCASE`
    )
    .all();
  return {
    pharmacy: settings.pharmacy_name || '',
    currency: settings.currency || 'ج.س',
    generated: new Date().toLocaleString('sv-SE').slice(0, 16), // local "YYYY-MM-DD HH:MM"
    // Compact rows: [name, generic, barcode, strip price, strips per box, box price, strip unit name]
    items: rows.map((m) => {
      const n = m.pack_size > 1 ? m.pack_size : 1;
      return [m.name, m.generic_name || '', m.barcode || '', m.sell_price || 0, n, n > 1 ? m.pack_price || 0 : 0,
        n > 1 && m.unit && m.unit !== 'علبة' ? m.unit : ''];
    }),
  };
}

// JSON placed inside <script>: escape "<" so a medicine name can never close the tag.
const safeJson = (x) => JSON.stringify(x).replace(/</g, '\\u003c');
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function buildPriceCatalog(db) {
  const data = catalogData(db);
  const title = `قائمة الأسعار${data.pharmacy ? ' — ' + data.pharmacy : ''}`;
  // Function replacers, so a "$&" in a medicine name is not read as a replacement pattern.
  return { data, html: TEMPLATE.replace('__TITLE__', () => escHtml(title)).replace('__DATA__', () => safeJson(data)) };
}

const TEMPLATE = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>__TITLE__</title>
<style>
:root{--bg:#f4f6f8;--card:#fff;--text:#16202a;--muted:#637282;--line:#e1e6eb;--accent:#0f766e;--accent-soft:#e6f4f2;--warn:#b45309;--price:#0b5d56}
@media (prefers-color-scheme:dark){:root{--bg:#0f1418;--card:#182027;--text:#e8edf1;--muted:#93a1ad;--line:#2a343d;--accent:#2dd4bf;--accent-soft:#16312e;--warn:#f59e0b;--price:#5eead4}}
*{box-sizing:border-box}
html,body{margin:0}
body{background:var(--bg);color:var(--text);font:16px/1.45 system-ui,-apple-system,"Segoe UI",Tahoma,"Noto Sans Arabic",Arial,sans-serif;-webkit-text-size-adjust:100%}
header{position:sticky;top:0;z-index:2;background:var(--bg);padding:12px 16px 10px;border-bottom:1px solid var(--line)}
.top{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:8px}
h1{font-size:18px;margin:0;font-weight:700}
.date{font-size:12px;color:var(--muted);white-space:nowrap}
.search{position:relative}
#q{width:100%;font:inherit;font-size:18px;padding:12px 44px 12px 44px;border:2px solid var(--line);border-radius:12px;background:var(--card);color:var(--text);outline:none}
#q:focus{border-color:var(--accent)}
.ico{position:absolute;top:50%;right:14px;transform:translateY(-50%);color:var(--muted);pointer-events:none}
#clear{position:absolute;top:50%;left:6px;transform:translateY(-50%);border:0;background:none;color:var(--muted);font-size:22px;width:36px;height:36px;border-radius:8px;cursor:pointer;display:none}
#clear.on{display:block}
#count{font-size:13px;color:var(--muted);margin-top:6px;min-height:1.2em}
main{padding:10px 16px 40px;max-width:720px;margin:0 auto}
.item{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:8px}
.name{font-weight:700;font-size:17px;word-break:break-word}
.gen{color:var(--muted);font-size:14px;direction:ltr;text-align:right;word-break:break-word}
.prices{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.p{background:var(--accent-soft);border-radius:10px;padding:6px 12px;display:flex;align-items:baseline;gap:6px}
.p small{color:var(--muted);font-size:13px}
.p b{color:var(--price);font-size:20px;direction:ltr;unicode-bidi:isolate}
.p.none b{color:var(--warn);font-size:15px}
.bc{font-size:12px;color:var(--muted);direction:ltr;text-align:right;margin-top:4px}
.empty{text-align:center;color:var(--muted);padding:40px 10px}
mark{background:#fde68a;color:inherit;border-radius:3px;padding:0 1px}
@media (prefers-color-scheme:dark){mark{background:#854d0e}}
footer{text-align:center;font-size:12px;color:var(--muted);padding:0 16px 24px}
</style>
</head>
<body>
<header>
  <div class="top"><h1 id="title"></h1><span class="date" id="date"></span></div>
  <div class="search">
    <svg class="ico" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input id="q" type="search" placeholder="ابحث باسم الدواء أو الاسم العلمي أو الباركود" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="بحث">
    <button id="clear" type="button" aria-label="مسح">&times;</button>
  </div>
  <div id="count"></div>
</header>
<main id="list"></main>
<footer id="foot"></footer>
<script type="application/json" id="data">__DATA__</script>
<script>
(function () {
  'use strict';
  var D = JSON.parse(document.getElementById('data').textContent);
  var MAX = 60;
  var $ = function (id) { return document.getElementById(id); };

  // Arabic-aware matching: ignore hamza/alef forms, ta marbuta, alef maqsura, harakat and tatweel;
  // Arabic-Indic digits count as 0-9 so a barcode typed on an Arabic keyboard still matches.
  function norm(s) {
    return String(s || '').toLowerCase()
      .replace(/[\\u064B-\\u065F\\u0670\\u0640]/g, '')
      .replace(/[\\u0622\\u0623\\u0625\\u0671]/g, '\\u0627')
      .replace(/\\u0629/g, '\\u0647')
      .replace(/\\u0649/g, '\\u064A')
      .replace(/\\u0624/g, '\\u0648').replace(/\\u0626/g, '\\u064A')
      .replace(/[\\u0660-\\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x660); })
      .replace(/[\\u06F0-\\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x6F0); })
      .replace(/\\s+/g, ' ').trim();
  }
  var fmt = function (n) { return Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 }); };

  var items = D.items.map(function (r) {
    return { name: r[0], gen: r[1], bc: r[2], strip: r[3], n: r[4], box: r[5], unit: r[6] || 'شريط',
      key: norm(r[0] + ' ' + r[1]), nbc: norm(r[2]) };
  });

  $('title').textContent = D.pharmacy ? 'أسعار ' + D.pharmacy : 'قائمة الأسعار';
  $('date').textContent = 'محدّثة: ' + D.generated;
  $('foot').textContent = 'هذه القائمة نسخة من أسعار النظام بتاريخ ' + D.generated + ' — قد تكون الأسعار تغيّرت بعدها. عدد الأصناف: ' + items.length + '.';

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  // Highlight the searched words without ever inserting HTML from the data.
  function withMarks(text, words) {
    var frag = document.createDocumentFragment();
    if (!words.length) { frag.appendChild(document.createTextNode(text)); return frag; }
    // Map each character of the normalised text back to the original (norm can drop harakat).
    var chars = [], map = [];
    for (var i = 0; i < text.length; i++) {
      var c = norm(text[i]);
      if (text[i] === ' ') c = ' ';
      for (var k = 0; k < c.length; k++) { chars.push(c[k]); map.push(i); }
    }
    var flat = chars.join(''), on = new Array(text.length);
    words.forEach(function (w) {
      var at = flat.indexOf(w);
      while (at !== -1) {
        for (var j = at; j < at + w.length; j++) on[map[j]] = true;
        at = flat.indexOf(w, at + w.length);
      }
    });
    var buf = '', cur = false;
    function flush() {
      if (!buf) return;
      frag.appendChild(cur ? el('mark', null, buf) : document.createTextNode(buf));
      buf = '';
    }
    for (var x = 0; x < text.length; x++) {
      var state = !!on[x];
      if (state !== cur) { flush(); cur = state; }
      buf += text[x];
    }
    flush();
    return frag;
  }
  function price(label, value) {
    var p = el('div', 'p' + (value > 0 ? '' : ' none'));
    p.appendChild(el('small', null, label));
    p.appendChild(el('b', null, value > 0 ? fmt(value) : 'لا يوجد سعر'));
    if (value > 0) p.appendChild(el('small', null, D.currency));
    return p;
  }
  function card(m, words) {
    var c = el('div', 'item');
    var nm = el('div', 'name'); nm.appendChild(withMarks(m.name, words)); c.appendChild(nm);
    if (m.gen) { var g = el('div', 'gen'); g.appendChild(withMarks(m.gen, words)); c.appendChild(g); }
    var ps = el('div', 'prices');
    if (m.n > 1) {
      ps.appendChild(price('العلبة (' + m.n + ' ' + m.unit + ')', m.box));
      ps.appendChild(price(m.unit, m.strip));
    } else {
      ps.appendChild(price('السعر', m.strip));
    }
    c.appendChild(ps);
    if (m.bc) c.appendChild(el('div', 'bc', m.bc));
    return c;
  }

  function search(raw) {
    var q = norm(raw);
    if (!q) return { list: items, words: [] };
    var words = q.split(' ');
    var exact = [], starts = [], rest = [];
    for (var i = 0; i < items.length; i++) {
      var m = items[i];
      if (m.nbc && m.nbc === q) { exact.push(m); continue; }
      var ok = words.every(function (w) { return m.key.indexOf(w) !== -1; }) || (q.length >= 4 && m.nbc && m.nbc.indexOf(q) !== -1);
      if (!ok) continue;
      (m.key.indexOf(words[0]) === 0 ? starts : rest).push(m);
    }
    return { list: exact.concat(starts, rest), words: words };
  }

  function render() {
    var raw = $('q').value;
    $('clear').classList.toggle('on', raw.length > 0);
    var r = search(raw), list = $('list');
    list.textContent = '';
    if (!r.list.length) {
      list.appendChild(el('div', 'empty', raw.trim() ? 'لا توجد نتائج لـ "' + raw.trim() + '"' : 'لا توجد أصناف في القائمة'));
      $('count').textContent = '';
      return;
    }
    var frag = document.createDocumentFragment();
    r.list.slice(0, MAX).forEach(function (m) { frag.appendChild(card(m, r.words)); });
    list.appendChild(frag);
    $('count').textContent = raw.trim()
      ? (r.list.length > MAX ? 'أول ' + MAX + ' من ' + r.list.length + ' نتيجة — اكتب أكثر لتضييق البحث' : r.list.length + ' نتيجة')
      : (items.length > MAX ? 'عدد الأصناف ' + items.length + ' — اكتب للبحث' : 'عدد الأصناف ' + items.length);
  }

  var t;
  $('q').addEventListener('input', function () { clearTimeout(t); t = setTimeout(render, 80); });
  // A barcode scanner types the code then Enter: show the result and select the text for the next scan.
  $('q').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); clearTimeout(t); render(); this.select(); }
  });
  $('clear').addEventListener('click', function () { $('q').value = ''; render(); $('q').focus(); });
  render();
  $('q').focus();
})();
</script>
</body>
</html>
`;

module.exports = { buildPriceCatalog, catalogData };
