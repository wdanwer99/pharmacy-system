// Phone scanner: the phone camera reads barcodes and sends them to a point-of-sale screen on a PC, where the item
// is added to the cart (see server/api/scanner.js). Works offline: the decoder is built into the browser
// (Android Chrome) or loaded from /vendor/zxing (iPhone and others).
import { bgGET, api, html, $, ltr, state, toast } from '../core.js';
import { setHeader } from '../main.js';
import { noteActivity } from '../session.js';
import { icon } from '../icons.js';

const SAME_CODE_MS = 2500; // the same code seen again within this time is the same scan
const FRAME_MS = 120; // how often a frame is checked for a code

// Codes on medicine packs: EAN/UPC mostly, some Code 128 / Code 39 / ITF, and QR / Data Matrix (GS1).
const NATIVE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix'];
const ZXING_FORMATS = ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'Code39', 'Code93', 'ITF', 'Codabar', 'QRCode', 'DataMatrix'];

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('تعذر تحميل قارئ الباركود'));
    document.head.append(s);
  });
}

let zxingReady = null;
/** A function (video) -> Promise<string[]> of the codes in the current frame. */
async function makeDecoder() {
  if ('BarcodeDetector' in window) {
    try {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      const formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
      if (formats.length) {
        const detector = new window.BarcodeDetector({ formats });
        return { name: 'native', decode: async (video) => (await detector.detect(video)).map((b) => b.rawValue) };
      }
    } catch {}
  }
  zxingReady ??= (async () => {
    if (!window.ZXingWASM) await loadScript('/vendor/zxing/zxing-reader.js');
    // Load the decoder from this server, never from the internet.
    await window.ZXingWASM.prepareZXingModule({
      overrides: { locateFile: (p, prefix) => (p.endsWith('.wasm') ? '/vendor/zxing/' + p : prefix + p) },
      fireImmediately: true,
    });
  })();
  try {
    await zxingReady;
  } catch (err) {
    zxingReady = null;
    throw err;
  }
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return {
    name: 'zxing',
    decode: async (video) => {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) return [];
      // The middle of the picture, where the guide box is, at most 960 px wide: faster and still sharp enough.
      const cw = Math.round(w * 0.8);
      const ch = Math.round(h * 0.6);
      const scale = Math.min(1, 960 / cw);
      canvas.width = Math.round(cw * scale);
      canvas.height = Math.round(ch * scale);
      ctx.drawImage(video, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, canvas.width, canvas.height);
      const results = await window.ZXingWASM.readBarcodes(ctx.getImageData(0, 0, canvas.width, canvas.height), {
        formats: ZXING_FORMATS,
        tryHarder: true,
        maxNumberOfSymbols: 1,
      });
      return results.filter((r) => r.text && r.isValid !== false).map((r) => r.text);
    },
  };
}

let audio = null;
function beep(ok) {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = ok ? 1500 : 300;
    g.gain.value = 0.15;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + (ok ? 0.09 : 0.3));
  } catch {}
  try {
    navigator.vibrate?.(ok ? 60 : [80, 60, 80]);
  } catch {}
}

export default async function scanner(root) {
  setHeader('ماسح الهاتف');

  // Phones only give the camera to HTTPS pages: send the user to the HTTPS address of this server.
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    let port = 0;
    try {
      port = (await bgGET('/api/scanner/stations')).https_port;
    } catch {}
    const url = port && !window.isSecureContext ? `https://${location.hostname}:${port}/#/scanner` : '';
    root.innerHTML = html`<div class="card card-pad scanner-help">
      <h3>${icon('barcode')} الكاميرا غير متاحة في هذه الصفحة</h3>
      ${url
        ? html`<p>المتصفح لا يسمح باستخدام الكاميرا إلا عبر اتصال آمن (HTTPS). افتح العنوان الآمن:</p>
          <p><a class="btn primary block" href="${url}">فتح الماسح الآمن</a></p>
          <div class="scanner-url">${ltr(url)}</div>
          <p class="muted">ستظهر رسالة "الاتصال ليس خاصاً" في المرة الأولى: اضغط <b>متقدم</b> ثم <b>المتابعة</b>. ثم سجّل الدخول بنفس الحساب.</p>`
        : html`<p>هذا المتصفح لا يدعم الكاميرا هنا. استخدم Chrome أو Safari على الهاتف${window.isSecureContext ? '' : '، وتأكد أن النظام يعمل بمنفذ HTTPS'}.</p>`}
    </div>`;
    return;
  }

  root.innerHTML = html`
    <div class="scanner">
      <div class="scanner-target" id="sc-target"><span class="muted">جارِ البحث عن نقطة البيع…</span></div>
      <div class="scanner-view">
        <video id="sc-video" playsinline muted autoplay></video>
        <div class="scanner-frame"></div>
        <div class="scanner-msg" id="sc-msg">جارِ تشغيل الكاميرا…</div>
      </div>
      <div class="scanner-tools">
        <button class="btn" id="sc-torch" hidden>الإضاءة</button>
        <button class="btn" id="sc-pause">إيقاف مؤقت</button>
      </div>
      <form class="scanner-manual" id="sc-manual">
        <input name="code" placeholder="أو اكتب رقم الباركود" inputmode="numeric" autocomplete="off" dir="ltr">
        <button class="btn primary">إرسال</button>
      </form>
      <ul class="scanner-log" id="sc-log"></ul>
    </div>`;

  const video = $('#sc-video', root);
  const msg = $('#sc-msg', root);
  const log = $('#sc-log', root);
  let alive = true;
  let stream = null;
  let decoder = null;
  let paused = false;
  let busyFrame = false;
  let frameTimer = null;
  let wakeLock = null;
  let stations = [];
  let target = null; // id of the POS screen scans go to
  const lastSeen = new Map(); // code -> time it was last read

  // ---------- where the codes go ----------
  function renderTarget() {
    const el = $('#sc-target', root);
    if (!el) return;
    if (!stations.length) {
      el.className = 'scanner-target warn';
      el.innerHTML = html`لا توجد نقطة بيع مفتوحة بحساب <b>${state.user.full_name}</b>. افتح صفحة "نقطة البيع" على الكمبيوتر بنفس الحساب.`;
      return;
    }
    el.className = 'scanner-target ok';
    el.innerHTML = stations.length === 1
      ? html`${icon('pos', 18)} يرسل إلى: <b>${stations[0].label}</b>`
      : html`${icon('pos', 18)} يرسل إلى: <select id="sc-station">${stations.map(
          (s) => html`<option value="${s.id}" ${s.id === target ? 'selected' : ''}>${s.label}</option>`
        )}</select>`;
    $('#sc-station', root)?.addEventListener('change', (e) => (target = e.target.value));
  }

  async function refreshStations() {
    try {
      const res = await bgGET('/api/scanner/stations');
      stations = res.stations;
    } catch {
      return;
    }
    if (!alive) return;
    if (!stations.some((s) => s.id === target)) target = stations[0]?.id || null;
    // Don't redraw while the list is open, it would close it.
    if (document.activeElement?.id !== 'sc-station') renderTarget();
  }
  const stationTimer = setInterval(refreshStations, 4000);
  refreshStations();

  // ---------- sending ----------
  function addLog(ok, text, code) {
    const li = document.createElement('li');
    li.className = ok ? 'ok' : 'bad';
    li.innerHTML = html`<span>${ok ? '✓' : '✗'} ${text}</span> <small dir="ltr">${code}</small>`;
    log.prepend(li);
    while (log.children.length > 12) log.lastChild.remove();
  }

  async function send(code) {
    noteActivity(); // scanning is using the system, even without touching the screen
    if (!target) await refreshStations();
    if (!target) {
      beep(false);
      return addLog(false, 'لا توجد نقطة بيع مفتوحة', code);
    }
    try {
      const r = await api('POST', '/api/scanner/scan', { station: target, code });
      beep(true);
      addLog(true, r.name, code);
    } catch (err) {
      beep(false);
      addLog(false, err.message, code);
      if (err.status === 409) refreshStations();
    }
  }

  $('#sc-manual', root).addEventListener('submit', (e) => {
    e.preventDefault();
    const code = e.target.code.value.trim();
    if (!code) return;
    e.target.code.value = '';
    send(code);
  });

  // ---------- camera ----------
  let starting = false;
  async function startCamera() {
    if (stream || starting || paused || !alive) return;
    starting = true;
    try {
      await openCamera();
    } finally {
      starting = false;
    }
  }

  async function openCamera() {
    msg.hidden = false;
    msg.textContent = 'جارِ تشغيل الكاميرا…';
    try {
      decoder ??= await makeDecoder();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch (err) {
      stream = null;
      msg.textContent = err?.name === 'NotAllowedError'
        ? 'لم يُسمح باستخدام الكاميرا. اسمح بها من إعدادات المتصفح لهذا الموقع ثم أعد فتح الصفحة.'
        : `تعذر تشغيل الكاميرا: ${err?.message || err}`;
      return;
    }
    if (!alive || paused) return stopCamera();
    video.srcObject = stream;
    try {
      await video.play();
    } catch {}
    msg.hidden = true;
    const track = stream.getVideoTracks()[0];
    const torch = $('#sc-torch', root);
    torch.hidden = !track?.getCapabilities?.().torch;
    try {
      wakeLock = await navigator.wakeLock?.request('screen'); // keep the screen on while scanning
    } catch {}
    frameTimer = setInterval(checkFrame, FRAME_MS);
  }

  function stopCamera() {
    clearInterval(frameTimer);
    frameTimer = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    wakeLock?.release?.().catch(() => {});
    wakeLock = null;
  }

  async function checkFrame() {
    if (busyFrame || !stream || video.readyState < 2) return;
    busyFrame = true;
    try {
      const codes = await decoder.decode(video);
      const now = Date.now();
      for (const code of codes) {
        const seen = lastSeen.get(code);
        lastSeen.set(code, now);
        if (seen && now - seen < SAME_CODE_MS) continue; // still pointing at the same pack
        send(code);
      }
    } catch {
    } finally {
      busyFrame = false;
    }
  }

  let torchOn = false;
  $('#sc-torch', root).addEventListener('click', async () => {
    const track = stream?.getVideoTracks()[0];
    if (!track) return;
    try {
      torchOn = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
    } catch {
      toast('تعذر تشغيل الإضاءة', 'error');
    }
  });

  $('#sc-pause', root).addEventListener('click', (e) => {
    paused = !paused;
    e.currentTarget.textContent = paused ? 'تشغيل الكاميرا' : 'إيقاف مؤقت';
    if (paused) {
      stopCamera();
      msg.hidden = false;
      msg.textContent = 'الكاميرا متوقفة';
    } else startCamera();
  });

  // The camera is released while the phone screen is off or another app is open.
  const onVisibility = () => {
    if (document.visibilityState === 'visible') {
      startCamera();
      refreshStations();
    } else stopCamera();
  };
  document.addEventListener('visibilitychange', onVisibility);

  startCamera();

  return () => {
    alive = false;
    clearInterval(stationTimer);
    document.removeEventListener('visibilitychange', onVisibility);
    stopCamera();
  };
}
