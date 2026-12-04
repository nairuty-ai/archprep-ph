/* Reviewer reader: cover, copyright notice, then the pages one at a time.
 *
 * Pages come from the `material` function already watermarked. Each is shown
 * in a sandboxed frame without scripts. Nothing is stored on the device except
 * the page number to continue from.
 */
import { el, $, peso, param, callFn, setBusy } from '../core.js';
import { mountShell, goToLogin } from '../shell.js';

const stage = $('#main');
const slug = param('product') ?? '';
const courseHref = `product.html?slug=${encodeURIComponent(slug)}`;
$('#rd-back').href = courseHref;

const { user } = await mountShell({ active: 'learning', chrome: false });
if (!user) { goToLogin('required'); await new Promise(() => {}); }

const ERRORS = {
  MATERIAL_NOT_FOUND: 'This reviewer is not available to your account, or your access has ended.',
  SIGNUP_INCOMPLETE: 'Finish your sign up first.',
  TOO_FAST: 'You are opening pages very fast. Wait a minute and try again.',
  auth_required: 'Your session ended. Please log in again.',
};
const card = (...kids) => el('div', { class: 'rd-card' }, ...kids);

let m;
try {
  m = await callFn('material?action=open', { slug });
} catch (err) {
  stage.replaceChildren(card(el('h1', { text: 'This reviewer could not be opened' }), el('p', { text: ERRORS[err.code] ?? err.message }),
    el('a', { class: 'btn btn--primary', href: courseHref, text: 'Go to the course' })));
  for (const b of document.querySelectorAll('.rd-bar .rd-btn, #rd-menu')) b.disabled = true;
  await new Promise(() => {});
}

document.title = `${m.title} — ArkiPrep`;
$('#rd-title').textContent = m.title;

// View 1 = cover, 2 = notice, then file page n is view n + 1.
const total = m.pages.length + 1;
const fileNo = (v) => (v === 1 ? 1 : v - 1);
const locked = (v) => v > 2 && m.access === 'preview' && fileNo(v) > m.free_pages;
const memory = `arkiprep-reader:${user.id}:${m.version}`;
const cache = new Map(); // this tab only
let view = 1;
let zoom = 1;
let shown = 0;
let notesOn = false;
let paper = null;

function get(n) {
  if (!cache.has(n)) {
    const p = callFn('material?action=page', { product: m.product_id, n });
    cache.set(n, p);
    p.catch(() => cache.delete(n));
  }
  return cache.get(n);
}

function fit() {
  if (!paper) return;
  const { box, frame, w, h } = paper;
  const s = stage.getBoundingClientRect();
  // Slides fit the whole screen; long text pages fit the width and scroll.
  const tall = h > w * 1.6;
  const base = tall ? Math.min(1, s.width / w) : Math.min(s.width / w, s.height / h);
  const k = base * zoom;
  box.style.width = `${Math.floor(w * k)}px`;
  box.style.height = `${Math.floor(h * k)}px`;
  frame.style.transform = `scale(${k})`;
}

function showPage(p) {
  const frame = el('iframe', { attrs: { sandbox: 'allow-same-origin', title: p.title || `Page ${view}`, width: p.w, height: p.h, scrolling: 'no', tabindex: '-1' } });
  frame.srcdoc = p.doc;
  const box = el('div', { class: 'rd-paper' }, frame);
  paper = { box, frame, w: p.w, h: p.h };
  stage.replaceChildren(box, p.w > p.h ? el('p', { class: 'rd-hint', text: 'Turn your phone sideways for bigger pages. Use + to zoom.' }) : '');
  fit();
  $('#rd-notes').textContent = p.notes || 'No notes for this page.';
}

function showNotice() {
  const agree = el('button', { class: 'btn btn--primary btn--block', text: m.accepted ? 'Continue' : 'I understand and agree', attrs: { type: 'button' } });
  agree.addEventListener('click', async () => {
    if (!m.accepted) {
      setBusy(agree, true);
      try { await callFn('material?action=accept', { product: m.product_id }); m.accepted = true; } catch (err) {
        agree.before(el('div', { class: 'banner banner--danger', text: ERRORS[err.code] ?? err.message }));
        return;
      } finally { setBusy(agree, false); }
    }
    go(3);
  });
  stage.replaceChildren(card(
    el('h1', { text: '© Copyright notice' }),
    el('p', {}, el('strong', { text: 'Sharing this material is an offence. Every copy is tracked.' })),
    el('div', { class: 'rd-copy' }, 'This copy is for ', el('strong', { text: m.name }), el('br'), m.email, el('br'),
      'Copy ID ', el('strong', { class: 'mono', text: m.copy_id })),
    el('ul', {},
      el('li', { text: 'Your name, email and copy ID are placed on every page. A leaked page or screenshot can be traced to your account.' }),
      el('li', { text: 'Do not copy, screenshot, record, print, upload, resell or share any part of it, or share your login.' }),
      el('li', { text: 'If your copy is shared, your access can be ended without a refund.' }),
      el('li', { text: 'Copyright infringement is punishable by fines and imprisonment under the Intellectual Property Code of the Philippines (RA 8293).' })),
    agree));
}

function showBuy() {
  stage.replaceChildren(card(
    el('h1', { text: 'You reached the end of the free pages' }),
    el('p', { text: `Get all ${m.pages.length} pages of ${m.title} for ${peso(m.price_php)}.` }),
    el('a', { class: 'btn btn--primary btn--block', href: courseHref, text: 'See the course' }),
    el('button', { class: 'btn btn--secondary btn--block', text: 'Back to the first page', attrs: { type: 'button' }, on: { click: () => go(1) } })));
}

async function go(v) {
  v = Math.min(Math.max(v, 1), total);
  if (v > 2 && !m.accepted) v = 2;
  view = v;
  const mine = ++shown;
  paper = null;
  $('#rd-toc').hidden = true;
  $('#rd-menu').setAttribute('aria-expanded', 'false');
  $('#rd-count').textContent = `${v} / ${total}`;
  $('#rd-prev').disabled = v === 1;
  $('#rd-next').disabled = v === total || (v === 2 && !m.accepted) || locked(v);
  $('#rd-notes').hidden = !notesOn || v === 2 || locked(v);
  stage.scrollTo(0, 0);
  try { localStorage.setItem(memory, v); } catch { /* private window */ }
  if (v === 2) return showNotice();
  if (locked(v)) return showBuy();
  if (!cache.has(fileNo(v))) stage.replaceChildren(el('p', { class: 'rd-msg', text: 'Loading…', attrs: { role: 'status' } }));
  try {
    const p = await get(fileNo(v));
    if (mine !== shown) return;
    showPage(p);
    // The next page, ready for when they turn it.
    if (v !== 1 && v < total && !locked(v + 1)) get(fileNo(v + 1)).catch(() => {});
    else if (v === 1 && m.accepted && !locked(3) && total > 2) get(2).catch(() => {});
  } catch (err) {
    if (mine !== shown) return;
    if (err.code === 'auth_required') { goToLogin('ended'); return; }
    stage.replaceChildren(card(el('h1', { text: 'This page could not be opened' }), el('p', { text: ERRORS[err.code] ?? err.message }),
      el('button', { class: 'btn btn--primary', text: 'Try again', attrs: { type: 'button' }, on: { click: () => go(v) } })));
  }
}

// ---------------------------------------------------------------------------
$('#rd-prev').addEventListener('click', () => go(view - 1));
$('#rd-next').addEventListener('click', () => go(view + 1));
const setZoom = (z) => { zoom = Math.min(5, Math.max(1, z)); fit(); };
$('#rd-in').addEventListener('click', () => setZoom(zoom * 1.35));
$('#rd-out').addEventListener('click', () => setZoom(zoom / 1.35));
$('#rd-note').addEventListener('click', (e) => {
  notesOn = !notesOn;
  e.currentTarget.setAttribute('aria-pressed', String(notesOn));
  $('#rd-notes').hidden = !notesOn || !paper;
  fit();
});
$('#rd-full').addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()));
$('#rd-menu').addEventListener('click', (e) => {
  const toc = $('#rd-toc');
  toc.hidden = !toc.hidden;
  e.currentTarget.setAttribute('aria-expanded', String(!toc.hidden));
  if (toc.hidden) return;
  const titles = [m.pages[0], 'Copyright notice', ...m.pages.slice(1)];
  toc.replaceChildren(...titles.map((t, i) => el('button', {
    attrs: { type: 'button', 'aria-current': i + 1 === view ? 'page' : null }, on: { click: () => go(i + 1) },
  }, el('span', { text: String(i + 1) }), el('span', { text: t || `Page ${i + 1}` }), el('span', { text: locked(i + 1) ? 'Locked' : '' }))));
  toc.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && ['p', 's', 'c', 'a', 'u'].includes(e.key.toLowerCase())) { e.preventDefault(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey || /^(BUTTON|A|INPUT)$/.test(e.target.tagName) && e.key === ' ') return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') $('#rd-next').click();
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') $('#rd-prev').click();
  else if (e.key === 'Escape') $('#rd-toc').hidden = true;
});
for (const type of ['contextmenu', 'copy', 'cut', 'dragstart']) document.addEventListener(type, (e) => e.preventDefault());

// Swipe to turn, only while not zoomed in.
let x0 = null;
stage.addEventListener('touchstart', (e) => { x0 = e.touches.length === 1 && zoom === 1 ? e.touches[0].clientX : null; }, { passive: true });
stage.addEventListener('touchend', (e) => {
  if (x0 === null) return;
  const d = e.changedTouches[0].clientX - x0;
  x0 = null;
  if (Math.abs(d) > 60) $(d < 0 ? '#rd-next' : '#rd-prev').click();
}, { passive: true });

// Hide the page while another window or tab is in front.
const shield = $('.rd-shield');
addEventListener('blur', () => { shield.hidden = false; });
addEventListener('focus', () => { shield.hidden = true; });
document.addEventListener('visibilitychange', () => { shield.hidden = !document.hidden && document.hasFocus(); });
shield.addEventListener('click', () => { shield.hidden = true; });
new ResizeObserver(fit).observe(stage);

let start = 1;
try { start = Number(localStorage.getItem(memory)) || 1; } catch { /* private window */ }
go(locked(start) ? 1 : start);
