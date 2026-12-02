// Show/hide button (eye) inside every password box, including ones added later (dialogs, pages).
import { icon } from './icons.js';

const SHOW = 'إظهار كلمة المرور';
const HIDE = 'إخفاء كلمة المرور';

function enhance(input) {
  if (input.dataset.pwToggle) return;
  input.dataset.pwToggle = '1';
  const wrap = document.createElement('span');
  wrap.className = 'pw-wrap';
  input.replaceWith(wrap);
  wrap.append(input);

  const btn = document.createElement('button');
  btn.type = 'button'; // never submits the form
  btn.className = 'pw-toggle';
  const sync = () => {
    const shown = input.type === 'text';
    btn.innerHTML = String(icon(shown ? 'eyeOff' : 'eye', 18));
    btn.title = shown ? HIDE : SHOW;
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', String(shown));
  };
  // Keep the focus (and the cursor position) in the box so typing can go on.
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => {
    input.type = input.type === 'password' ? 'text' : 'password';
    sync();
  });
  // Hide again once the form is sent, so the password is not left on screen.
  input.form?.addEventListener('submit', () => {
    input.type = 'password';
    sync();
  });
  sync();
  wrap.append(btn);
}

export function installPasswordToggles() {
  const scan = (node) => {
    if (node.matches?.('input[type=password]')) enhance(node);
    node.querySelectorAll?.('input[type=password]').forEach(enhance);
  };
  scan(document.body);
  new MutationObserver((list) => {
    for (const m of list) m.addedNodes.forEach((n) => n.nodeType === 1 && scan(n));
  }).observe(document.body, { childList: true, subtree: true });
}
