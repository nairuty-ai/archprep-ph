/* After PayMongo: "Confirming your payment…" until the webhook marks the
 * order paid, then "You're in". The page never unlocks anything itself; it
 * only reads the buyer's own order (RLS orders_select_own).
 */

import { el, $, peso, param, supabase } from '../core.js';
import { mountShell } from '../shell.js';
import { stateCard } from '../ui.js';

const root = $('#enrolled');
const { user } = await mountShell({ active: 'learning', requireAuth: true });

const POLL_MS = 2500;
const PATIENCE_MS = 90_000;
const orderNo = param('order');

const openHref = (p) => (p?.type === 'material' ? `viewer.html?product=${encodeURIComponent(p.slug)}`
  : p ? `product.html?slug=${encodeURIComponent(p.slug)}` : 'my-learning.html');

function show(card, busy = false) {
  root.toggleAttribute('aria-busy', busy);
  root.replaceChildren(el('div', { class: 'wrap--narrow', style: 'margin:0 auto' }, card));
}

async function readOrder() {
  const { data, error } = await supabase.from('orders')
    .select('order_no,status,total_php,method,products(slug,title,type)')
    .eq('order_no', orderNo).maybeSingle();
  if (error) throw error;
  return data;
}

function waiting(order, slow) {
  const card = stateCard({
    icon: '…', tone: 'info', where: order ? `Order ${order.order_no}` : null,
    title: slow ? 'Still confirming your payment' : 'Confirming your payment…',
    body: slow
      ? 'If you finished paying, your course unlocks on its own within a few minutes and we email you a receipt. You can leave this page.'
      : 'This usually takes a few seconds. Please keep this page open.',
    cta: slow ? 'Check again' : null, onCta: () => location.reload(),
    cta2: 'My learning', cta2Href: 'my-learning.html',
  });
  if (!slow) card.querySelector('.icon')?.replaceWith(el('div', { class: 'co-spinner', attrs: { 'aria-hidden': 'true' } }));
  return card;
}

function done(order) {
  const p = order.products;
  return stateCard({
    icon: '✓', tone: 'info', where: `Order ${order.order_no} · ${peso(order.total_php)}`,
    title: 'Payment received. You’re in!',
    body: `${p?.title ?? 'Your course'} is now in My learning. We also emailed you a receipt.`,
    cta: p?.type === 'material' ? 'Open reviewer' : 'Open course', ctaHref: openHref(p),
    cta2: 'My learning', cta2Href: 'my-learning.html',
  });
}

const OTHER = {
  on_hold: ['!', 'warn', 'We received a payment we need to check',
    'The amount did not match your order, so we are checking it by hand. We will email you within 24 hours. Nothing more to do on your side.'],
  pending_approval: ['…', 'info', 'Your payment proof is being checked', 'We will email you once it is approved.'],
  failed: ['×', 'danger', 'Payment not completed', 'No money was taken. You can try again.'],
  expired: ['×', 'danger', 'This checkout expired', 'No money was taken. Start again from the course page.'],
  refunded: ['↩', 'muted', 'This order was refunded', 'If you think this is a mistake, contact us.'],
};

async function watch() {
  if (!orderNo || !/^AP-\d{1,12}$/.test(orderNo)) {
    show(stateCard({ icon: '?', title: 'No order to show', body: 'Your purchases are in My learning.', cta: 'My learning', ctaHref: 'my-learning.html' }));
    return;
  }
  const started = Date.now();
  let order = null;
  for (;;) {
    try { order = await readOrder(); } catch { /* network blip: keep trying */ }
    if (!order && Date.now() - started > 15_000) {
      show(stateCard({ icon: '?', title: 'Order not found', body: `We could not find order ${orderNo} on this account. Are you logged in with the email you paid with?`,
        cta: 'My learning', ctaHref: 'my-learning.html' }));
      return;
    }
    if (order?.status === 'paid') { show(done(order)); return; }
    const other = order && OTHER[order.status];
    if (other) {
      const [icon, tone, title, body] = other;
      const retry = ['failed', 'expired'].includes(order.status) && order.products;
      show(stateCard({ icon, tone, where: `Order ${order.order_no}`, title, body,
        cta: retry ? 'Try again' : 'Contact us', ctaHref: retry ? `checkout.html?product=${encodeURIComponent(order.products.slug)}` : 'faq.html#contact',
        cta2: 'My learning', cta2Href: 'my-learning.html' }));
      return;
    }
    const slow = Date.now() - started > PATIENCE_MS;
    show(waiting(order, slow), !slow);
    if (slow) return;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

if (user) watch();
