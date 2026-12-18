/* Account & orders: name and mobile (the GCash number for referral cash-outs),
 * the student's orders, and sign out.
 *
 * Profile edits are a direct update: students may change display_name and
 * mobile only (column grant, 0018); the database checks the mobile format.
 */

import { el, $, peso, formatDate, supabase, setBusy, toast } from '../core.js';
import { mountShell, logout } from '../shell.js';
import { stateCard, skeletonRows, productHref } from '../ui.js';

const root = $('#account');
const { user, profile } = await mountShell({ active: 'account', requireAuth: true });

const METHOD = { gcash: 'GCash', maya: 'Maya', qrph: 'QR Ph', bank: 'Bank deposit', coupon: 'Coupon' };
const STATUS = {
  created: ['Not paid', 'muted'],
  awaiting_payment: ['Waiting for payment', 'warn'],
  awaiting_proof: ['Waiting for proof', 'warn'],
  pending_approval: ['Being checked', 'warn'],
  on_hold: ['Being checked', 'warn'],
  paid: ['Paid', 'ok'],
  failed: ['Not completed', 'muted'],
  expired: ['Expired', 'muted'],
  refunded: ['Refunded', 'muted'],
};

/** "0917 123 4567", "+63 917…", "63917…" → "09171234567"; else null. */
function normalizeMobile(value) {
  let d = String(value ?? '').replace(/\D/g, '');
  if (/^639\d{9}$/.test(d)) d = '0' + d.slice(2);
  if (/^9\d{9}$/.test(d)) d = '0' + d;
  return /^09\d{9}$/.test(d) ? d : null;
}

if (user) await load();

async function load() {
  root.setAttribute('aria-busy', 'true');
  root.replaceChildren(...skeletonRows(2, 160));
  const { data: orders, error } = await supabase.from('orders')
    .select('order_no,status,total_php,method,created_at,paid_at,products(slug,title)')
    .order('created_at', { ascending: false })
    .limit(50);

  root.removeAttribute('aria-busy');
  root.classList.add('fade-in');
  root.replaceChildren(
    profileCard(),
    el('section', { class: 'stack gap-12' },
      el('h2', { class: 'ml-h2', text: 'Orders' }),
      error
        ? stateCard({ icon: '⚠', tone: 'warn', title: 'We couldn’t load your orders', body: 'Check your connection and try again.', cta: 'Try again', onCta: load })
        : ordersList((orders ?? []).filter((o) => o.status !== 'created'))),
    el('section', { class: 'card stack gap-12' },
      el('h2', { class: 'ml-h2', text: 'Sign out' }),
      el('p', { class: 'small muted', text: 'You are signed in as ' + (profile?.email ?? user.email) + '. Signing in again needs a new code from your email.' }),
      el('div', {}, el('button', { class: 'btn btn--secondary', text: 'Sign out', attrs: { type: 'button' }, on: { click: logout } }))),
  );
}

function profileCard() {
  const name = el('input', { class: 'input input--soft', attrs: { id: 'acc-name', type: 'text', maxlength: 40, autocomplete: 'name', value: profile?.display_name ?? '' } });
  const mobile = el('input', { class: 'input input--soft', attrs: { id: 'acc-mobile', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '09XXXXXXXXX', value: profile?.mobile ?? '' } });
  const email = el('input', { class: 'input input--soft', attrs: { id: 'acc-email', type: 'email', readonly: true, value: profile?.email ?? user.email } });
  const save = el('button', { class: 'btn btn--primary', text: 'Save changes', attrs: { type: 'submit' } });
  const msg = el('div', { attrs: { role: 'status' } });

  const form = el('form', { class: 'card stack gap-16', attrs: { novalidate: true } },
    el('h2', { class: 'ml-h2', text: 'Your details' }),
    el('div', { class: 'acc-fields' },
      el('div', { class: 'field' }, el('label', { text: 'Name', attrs: { for: 'acc-name' } }), name,
        el('span', { class: 'hint', text: 'Shown on leaderboards and on the reviewer pages you open.' })),
      el('div', { class: 'field' }, el('label', { text: 'Mobile (GCash)', attrs: { for: 'acc-mobile' } }), mobile,
        el('span', { class: 'hint', text: 'Referral cash-outs are sent to this GCash number.' })),
      el('div', { class: 'field' }, el('label', { text: 'Email', attrs: { for: 'acc-email' } }), email,
        el('span', { class: 'hint', text: 'Your login. It cannot be changed here.' }))),
    msg,
    el('div', {}, save));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.replaceChildren();
    const n = name.value.trim();
    const m = normalizeMobile(mobile.value);
    if (n.length < 2 || n.length > 40) return fail('Enter a name of 2 to 40 characters.', name);
    if (!m) return fail('Enter a mobile number like 09171234567.', mobile);
    setBusy(save, true);
    const { error } = await supabase.from('profiles').update({ display_name: n, mobile: m }).eq('id', user.id);
    setBusy(save, false);
    if (error) return fail('Your details could not be saved. Please try again.');
    mobile.value = m;
    if (profile) Object.assign(profile, { display_name: n, mobile: m });
    toast('Saved.');
  });

  function fail(text, field) {
    msg.replaceChildren(el('div', { class: 'banner banner--danger', text }));
    field?.focus();
  }
  return form;
}

function ordersList(orders) {
  if (!orders.length) {
    return stateCard({ icon: '∅', title: 'No orders yet', body: 'Courses you buy show up here with their receipt number.', cta: 'Browse courses', ctaHref: 'catalog.html' });
  }
  return el('div', { class: 'ml-ended' }, ...orders.map((o) => {
    const [label, tone] = STATUS[o.status] ?? [o.status, 'muted'];
    const title = o.products?.title ?? 'Course';
    return el('div', { class: 'ml-ended-row acc-order' },
      el('div', { class: 'stack gap-6', style: 'min-width:0' },
        o.products?.slug ? el('a', { class: 'ml-title', href: productHref(o.products), text: title }) : el('strong', { text: title }),
        el('span', { class: 'small muted', text: [o.order_no, formatDate(o.created_at), METHOD[o.method]].filter(Boolean).join(' · ') })),
      el('div', { class: 'stack gap-6', style: 'align-items:flex-end' },
        el('strong', { text: peso(o.total_php ?? 0) }),
        el('span', { class: `tag acc-status acc-status--${tone}`, text: label })));
  }));
}
