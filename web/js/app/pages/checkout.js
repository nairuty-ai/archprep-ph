/* Checkout: pick GCash, Maya or QR Ph, optionally a coupon, accept the terms,
 * then go to PayMongo's payment page. The server (create-payment) decides the
 * price; this page only shows it. A coupon that makes the course free unlocks
 * it here without PayMongo.
 */

import { el, $, peso, param, accessLine, thumb, TYPE_LABEL, SUBJECT_LABEL, getProduct, getOwned, callFn, setBusy, toast, paymentsOpen, supabase } from '../core.js';
import { mountShell } from '../shell.js';
import { stateCard } from '../ui.js';
import { currentRef } from '../../referral.js';

const root = $('#checkout');
const { user, settings } = await mountShell({ active: 'catalog', requireAuth: true });

const METHODS = [
  { id: 'gcash', name: 'GCash', hint: 'Pay in your GCash app.' },
  { id: 'maya', name: 'Maya', hint: 'Pay in your Maya app.' },
  { id: 'qrph', name: 'QR Ph', hint: 'Scan a QR code with any bank or e-wallet app.' },
];

const ERRORS = {
  ALREADY_OWNED: 'You already own this course.',
  SIGNUP_INCOMPLETE: 'Finish your sign up first, then come back to pay.',
  TERMS_REQUIRED: 'Please accept the terms first.',
  METHOD_INVALID: 'Choose how you want to pay.',
  PRODUCT_NOT_FOUND: 'This course is not available right now.',
  PRODUCT_IS_FREE: 'This course is free. Open it from its page.',
  EXAM_DATE_NOT_SET: 'This course cannot be bought right now. Please contact us.',
  COUPON_INVALID: 'This coupon code is not valid. Check the spelling.',
  COUPON_NOT_APPLICABLE: 'This coupon does not work for this course.',
  COUPON_UNAVAILABLE: 'This coupon has already been used up.',
  COUPON_TOTAL_TOO_LOW: 'This coupon makes the course free. Use “Unlock for free” instead.',
  TOO_MANY_TRIES: 'Too many coupon tries. Wait an hour and try again.',
  PAYMENTS_CLOSED: 'Online payment opens soon. Please check back in a few days.',
  PAYMENTS_TEST_ONLY: 'Online payment is still being tested. Please check back soon.',
  config_missing: 'Online payment is not switched on yet. Please try again later.',
  upstream_failed: 'Payment could not be started. Please try again in a minute.',
  network_error: 'You seem to be offline. Check your connection and try again.',
  auth_required: 'Your session ended. Log in again and retry.',
};
const message = (err) => ERRORS[err?.code] ?? err?.message ?? 'Something went wrong. Please try again.';

function show(card) {
  root.removeAttribute('aria-busy');
  root.replaceChildren(el('div', { class: 'wrap--narrow', style: 'margin:0 auto' }, card));
}

const courseHref = (p) => `product.html?slug=${encodeURIComponent(p.slug)}`;
const openHref = (p) => (p.type === 'material' ? `viewer.html?product=${encodeURIComponent(p.slug)}` : courseHref(p));

if (user) await start();

async function start() {
  const slug = param('product');
  let product = null;
  try { product = slug ? await getProduct(slug) : null; } catch { /* shown below */ }
  if (!product || product.status !== 'published') {
    show(stateCard({ icon: '?', title: 'Course not found', body: 'It may have been taken down, or the link is wrong.', cta: 'Browse courses', ctaHref: 'catalog.html' }));
    return;
  }
  if (product.type === 'free') { location.replace(courseHref(product)); return; }
  const owned = await getOwned();
  if (owned[product.id]) {
    show(stateCard({ icon: '✓', tone: 'info', title: 'You already own this course', body: product.title,
      cta: 'Open course', ctaHref: openHref(product), cta2: 'My learning', cta2Href: 'my-learning.html' }));
    return;
  }
  // Until the head admin opens online payment, only admins get the form, to
  // test it (create-payment refuses everyone else anyway).
  let testing = false;
  if (!paymentsOpen(settings)) {
    const { data: admin } = await supabase.rpc('am_i_admin').then((r) => r, () => ({ data: false }));
    if (admin !== true) {
      show(stateCard({ icon: '⏳', tone: 'info', title: 'Online payment opens soon',
        body: 'We are getting GCash, Maya and QR Ph payments ready. Please check back in a few days.',
        cta: 'Back to the course', ctaHref: courseHref(product) }));
      return;
    }
    testing = true;
  }
  render(product, testing);
}

function render(product, testing = false) {
  document.title = `Checkout · ${product.title} — ArkiPrep`;
  const state = { method: null, coupon: null };

  // ---- order summary -------------------------------------------------------
  const totalBox = el('dl', { class: 'co-lines' });
  function drawTotals() {
    const lines = [['Price', peso(product.price_php)]];
    if (state.coupon) lines.push([`Coupon ${state.coupon.code}`, `− ${peso(state.coupon.discount_php)}`]);
    totalBox.replaceChildren(...lines.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]),
      el('dt', { class: 'co-total', text: 'Total' }), el('dd', { class: 'co-total', text: peso(total()) }));
  }
  const total = () => (state.coupon ? state.coupon.total_php : product.price_php);
  const summary = el('aside', { class: 'card co-summary stack gap-12', attrs: { 'aria-label': 'Order summary' } },
    thumb(product),
    el('div', { class: 'stack gap-6' },
      el('strong', { class: 'co-title', text: product.title }),
      el('span', { class: 'small muted', text: [TYPE_LABEL[product.type], SUBJECT_LABEL[product.subject], accessLine(product, settings)].filter(Boolean).join(' · ') })),
    totalBox);

  // ---- payment method ------------------------------------------------------
  const methodError = el('p', { class: 'field-error', attrs: { hidden: true, id: 'method-error' }, text: 'Choose how you want to pay.' });
  const methods = el('div', { class: 'co-methods', attrs: { role: 'radiogroup', 'aria-labelledby': 'method-title', 'aria-describedby': 'method-error' } },
    ...METHODS.map((m) => {
      const input = el('input', { attrs: { type: 'radio', name: 'method', value: m.id } });
      input.addEventListener('change', () => { state.method = m.id; methodError.hidden = true; drawPay(); });
      return el('label', { class: 'co-method' }, input,
        el('span', { class: 'co-method-body' }, el('strong', { text: m.name }), el('span', { class: 'small muted', text: m.hint })));
    }));

  // ---- coupon --------------------------------------------------------------
  const code = el('input', { class: 'input input--soft', style: 'text-transform:uppercase;min-width:0;flex:1',
    attrs: { id: 'co-coupon', type: 'text', maxlength: 32, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-describedby': 'co-coupon-msg' } });
  const apply = el('button', { class: 'btn btn--secondary', text: 'Apply', attrs: { type: 'button' } });
  const couponMsg = el('div', { attrs: { id: 'co-coupon-msg', role: 'status' } });
  const couponBox = el('details', { class: 'co-coupon' },
    el('summary', { text: 'Have a coupon code?' }),
    el('div', { class: 'stack gap-6', style: 'margin-top:10px' },
      el('div', { class: 'row gap-6' }, code, apply), couponMsg));
  code.addEventListener('input', () => { if (!state.coupon) couponMsg.replaceChildren(); });
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); apply.click(); } });
  apply.addEventListener('click', async () => {
    const value = code.value.trim();
    if (!value) { code.focus(); return; }
    setBusy(apply, true);
    try {
      const q = await callFn('coupon?action=check', { product: product.id, code: value });
      state.coupon = q;
      code.readOnly = true;
      const remove = el('button', { class: 'btn btn--ghost btn--sm', text: 'Remove', attrs: { type: 'button' } });
      remove.addEventListener('click', () => { state.coupon = null; code.readOnly = false; code.value = ''; couponMsg.replaceChildren(); drawTotals(); drawPay(); });
      couponMsg.replaceChildren(el('div', { class: 'banner banner--success row gap-8', style: 'justify-content:space-between' },
        el('span', { text: q.total_php === 0 ? `${q.code}: this course is free with your code.` : `${q.code}: ${peso(q.discount_php)} off.` }), remove));
    } catch (err) {
      state.coupon = null;
      couponMsg.replaceChildren(el('div', { class: 'banner banner--danger', text: message(err) }));
    } finally { setBusy(apply, false); }
    drawTotals(); drawPay();
  });

  // ---- terms + pay ---------------------------------------------------------
  const terms = el('input', { attrs: { type: 'checkbox', id: 'co-terms' } });
  const termsError = el('p', { class: 'field-error', attrs: { hidden: true }, text: 'Please accept the terms to continue.' });
  terms.addEventListener('change', () => { if (terms.checked) termsError.hidden = true; });
  const termsRow = el('label', { class: 'check' }, terms, el('span', { class: 'box', attrs: { 'aria-hidden': 'true' } }),
    el('span', {}, 'I agree to the ', el('a', { href: 'faq.html#terms', text: 'terms and refund policy', attrs: { target: '_blank', rel: 'noopener' } }),
      '. Access is for my account only, online, with no downloads.'));

  const payBtn = el('button', { class: 'btn btn--primary btn--block btn--lg', attrs: { type: 'submit' } });
  const payError = el('div', { attrs: { role: 'alert' } });
  function drawPay() {
    if (state.coupon?.total_php === 0) { payBtn.textContent = 'Unlock for free'; return; }
    const m = METHODS.find((x) => x.id === state.method);
    payBtn.textContent = m ? `Pay ${peso(total())} with ${m.name}` : `Pay ${peso(total())}`;
  }

  const form = el('form', { class: 'card stack gap-20', attrs: { novalidate: true } },
    el('section', { class: 'stack gap-10' }, el('h2', { class: 'co-h', attrs: { id: 'method-title' }, text: 'How do you want to pay?' }), methods, methodError),
    couponBox,
    el('div', { class: 'stack gap-6' }, termsRow, termsError),
    el('div', { class: 'stack gap-10' }, payBtn, payError,
      el('p', { class: 'small muted co-secure', text: 'You will finish paying on PayMongo’s secure page. We never see your wallet or bank details.' })));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    payError.replaceChildren();
    const free = state.coupon?.total_php === 0;
    let bad = false;
    if (!free && !state.method) { methodError.hidden = false; bad = true; }
    if (!terms.checked) { termsError.hidden = false; bad = true; }
    if (bad) { (free || state.method ? terms : methods.querySelector('input'))?.focus(); return; }

    setBusy(payBtn, true);
    try {
      if (free) {
        await callFn('coupon?action=redeem', { product: product.id, code: state.coupon.code, terms: true });
        toast('Course unlocked.');
        location.assign(openHref(product));
        return;
      }
      const r = await callFn('create-payment', {
        product: product.id, slug: product.slug, method: state.method,
        coupon: state.coupon?.code ?? null, ref: currentRef(), terms: true,
      });
      location.assign(r.checkout_url);
    } catch (err) {
      setBusy(payBtn, false);
      if (err.code === 'ALREADY_OWNED') {
        payError.replaceChildren(el('div', { class: 'banner banner--info' }, 'You already own this course. ',
          el('a', { href: openHref(product), text: 'Open it' })));
      } else if (err.code === 'SIGNUP_INCOMPLETE') {
        location.href = 'login.html?step=signup';
      } else {
        payError.replaceChildren(el('div', { class: 'banner banner--danger', text: message(err) }));
      }
    }
  });

  // Coming back from PayMongo with "Back" / cancel: say no money moved.
  const cancelled = param('cancelled') === '1' && el('div', { class: 'banner banner--warn', attrs: { role: 'status' } },
    el('strong', { text: 'Payment not completed. ' }), 'No money was taken. You can try again below.');

  drawTotals(); drawPay();
  root.removeAttribute('aria-busy');
  root.replaceChildren(
    el('p', {}, el('a', { href: courseHref(product), text: '← Back to the course' })),
    el('h1', { class: 'page-title', text: 'Checkout' }),
    cancelled || '',
    testing ? el('div', { class: 'banner banner--info' },
      el('strong', { text: 'Admin preview. ' }),
      'Online payment is still closed to students. With a PayMongo test key, choose “Authorize” on the test page; no real money moves. Never scan a QR Ph code in test mode.') : '',
    el('div', { class: 'co-grid' }, form, summary));
}
