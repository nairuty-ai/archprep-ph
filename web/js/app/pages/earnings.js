/* Refer & earn: the student's referral link, their balance with a GCash
 * cash-out (request-payout → SQL request_payout, 0022), payouts and the
 * referral history. Amounts come from settings, the balance from the ledger.
 */

import { el, $, peso, formatDate, supabase, callFn, setBusy, toast } from '../core.js';
import { mountShell } from '../shell.js';
import { stateCard, skeletonRows } from '../ui.js';
import { buildRefLink } from '../../referral.js';

const root = $('#earnings');
const { user, profile, settings, balance } = await mountShell({ active: 'refer', requireAuth: true });

const REF_STATUS = { available: ['Earned', 'ok'], redeemed: ['Cashed out', 'muted'], void: ['Cancelled', 'muted'] };
const PAYOUT_STATUS = { requested: ['Requested', 'warn'], sent: ['Sent', 'ok'], reversed: ['Returned to balance', 'muted'] };
const PAYOUT_ERRORS = {
  MOBILE_REQUIRED: 'Add your GCash number in Account first.',
  PAYOUT_PENDING: 'You already have a cash-out on the way.',
  BELOW_THRESHOLD: 'Your balance is below the minimum for a cash-out.',
  below_threshold: 'Your balance is below the minimum for a cash-out.',
  auth_required: 'Your session ended. Log in again and retry.',
  network_error: 'You seem to be offline. Check your connection and try again.',
};

if (user) await load();

async function load() {
  root.setAttribute('aria-busy', 'true');
  root.replaceChildren(...skeletonRows(3, 120));
  const [refs, payouts] = await Promise.all([
    supabase.from('referrals').select('id,product_title,buyer_masked,amount_php,status,created_at')
      .order('created_at', { ascending: false }).limit(100),
    supabase.from('payouts').select('id,amount_php,mobile,status,gcash_ref,requested_at,sent_at')
      .order('requested_at', { ascending: false }).limit(20),
  ]);
  root.removeAttribute('aria-busy');
  if (refs.error || payouts.error) {
    root.replaceChildren(stateCard({ icon: '⚠', tone: 'warn', title: 'We couldn’t load your earnings',
      body: 'Check your connection and try again.', cta: 'Try again', onCta: load }));
    return;
  }
  root.classList.add('fade-in');
  root.replaceChildren(...[
    linkCard(),
    balanceCard(refs.data ?? [], payouts.data ?? []),
    (payouts.data ?? []).length > 0 && section('Cash-outs', list(payouts.data.map(payoutRow))),
    section('Referrals', (refs.data ?? []).length
      ? list(refs.data.map(referralRow))
      : stateCard({ icon: '∅', title: 'No referrals yet', body: 'When a friend buys a course with your link, it shows up here.' })),
  ].filter(Boolean));
}

function section(title, body) {
  return el('section', { class: 'stack gap-12' }, el('h2', { class: 'ml-h2', text: title }), body);
}
function list(rows) {
  return el('div', { class: 'ml-ended' }, ...rows);
}
function tag([label, tone]) {
  return el('span', { class: `tag acc-status acc-status--${tone}`, text: label });
}

function linkCard() {
  const link = profile?.ref_code ? buildRefLink(profile.ref_code) : null;
  const amount = settings.referral_amount ?? '9';
  const quiz = settings.referral_amount_quiz ?? '5';
  const input = el('input', { class: 'input', attrs: { type: 'text', readonly: true, value: link ?? '', 'aria-label': 'Your referral link' } });
  const copy = el('button', { class: 'btn btn--primary', text: 'Copy link', attrs: { type: 'button' } });
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(link); } catch { input.select(); document.execCommand?.('copy'); }
    toast('Link copied.');
  });
  const share = navigator.share && el('button', { class: 'btn btn--secondary', text: 'Share', attrs: { type: 'button' } });
  share?.addEventListener('click', () => navigator.share({ title: 'ArkiPrep — ALE review', text: 'Reviewers and quizzes for the ALE:', url: link }).catch(() => {}));

  return el('section', { class: 'card stack gap-12' },
    el('span', { class: 'eyebrow', text: 'Your link' }),
    el('h2', { class: 'ml-h2', text: `Earn ₱${amount} for every friend who buys` }),
    el('p', { class: 'small muted', style: 'line-height:1.55' },
      `₱${amount} for each reviewer or full mock board and ₱${quiz} for each quiz pack bought through your link, once the payment is confirmed. `,
      el('a', { href: 'faq.html#referral-terms', text: 'Referral terms' })),
    link
      ? el('div', { class: 'row gap-8 wrap-flex' }, el('div', { style: 'flex:1;min-width:220px' }, input), copy, share)
      : el('p', { class: 'small', text: 'Your link appears here once your sign up is complete.' }));
}

function balanceCard(refs, payouts) {
  const min = Number(settings.payout_threshold ?? 100);
  const pending = payouts.find((p) => p.status === 'requested');
  const earned = refs.filter((r) => r.status !== 'void').reduce((s, r) => s + (r.amount_php || 0), 0);
  const body = el('div', { class: 'stack gap-10' });

  if (pending) {
    body.append(el('div', { class: 'banner banner--info' },
      el('strong', { text: `${peso(pending.amount_php)} cash-out requested ` }),
      `on ${formatDate(pending.requested_at)}. We send it to GCash ${pending.mobile}.`));
  } else if (balance >= min) {
    const btn = el('button', { class: 'btn btn--primary', text: `Cash out ${peso(balance)} to GCash`, attrs: { type: 'button' } });
    const msg = el('div', { attrs: { role: 'status' } });
    btn.addEventListener('click', async () => {
      if (!profile?.mobile) { msg.replaceChildren(el('div', { class: 'banner banner--warn' }, 'Add your GCash number first. ', el('a', { href: 'account.html', text: 'Go to Account' }))); return; }
      if (!confirm(`Send ${peso(balance)} to GCash ${profile.mobile}?`)) return;
      setBusy(btn, true);
      try {
        await callFn('request-payout');
        toast('Cash-out requested.');
        location.reload();
      } catch (err) {
        setBusy(btn, false);
        msg.replaceChildren(el('div', { class: 'banner banner--danger', text: PAYOUT_ERRORS[err.code] ?? err.message ?? 'Please try again.' }));
      }
    });
    body.append(el('div', {}, btn),
      el('p', { class: 'small muted', text: profile?.mobile ? `Sent to GCash ${profile.mobile}. Change it in Account.` : 'Add your GCash number in Account first.' }),
      msg);
  } else {
    const pct = Math.max(0, Math.min(100, Math.round((balance / min) * 100)));
    body.append(
      el('div', { class: 'earn-bar', attrs: { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': min, 'aria-valuenow': Math.max(0, balance), 'aria-label': 'Progress to cash-out' } },
        el('span', { style: `width:${pct}%` })),
      el('p', { class: 'small muted', text: `${peso(min - balance)} more until you can cash out (minimum ${peso(min)}).` }));
  }

  return el('section', { class: 'card stack gap-16' },
    el('div', { class: 'earn-stats' },
      el('div', {}, el('span', { class: 'small muted', text: 'Balance' }), el('strong', { text: peso(balance) })),
      el('div', {}, el('span', { class: 'small muted', text: 'Earned in total' }), el('strong', { text: peso(earned) })),
      el('div', {}, el('span', { class: 'small muted', text: 'Friends who bought' }), el('strong', { text: String(refs.filter((r) => r.status !== 'void').length) }))),
    body);
}

function referralRow(r) {
  return el('div', { class: 'ml-ended-row' },
    el('div', { class: 'stack gap-6', style: 'min-width:0' },
      el('strong', { class: 'ml-ellipsis', text: r.product_title }),
      el('span', { class: 'small muted', text: `${r.buyer_masked} · ${formatDate(r.created_at)}` })),
    el('div', { class: 'stack gap-6', style: 'align-items:flex-end' },
      el('strong', { text: '+' + peso(r.amount_php) }), tag(REF_STATUS[r.status] ?? [r.status, 'muted'])));
}

function payoutRow(p) {
  const when = p.status === 'sent' && p.sent_at ? `Sent ${formatDate(p.sent_at)}` : `Requested ${formatDate(p.requested_at)}`;
  return el('div', { class: 'ml-ended-row' },
    el('div', { class: 'stack gap-6', style: 'min-width:0' },
      el('strong', { text: `GCash ${p.mobile}` }),
      el('span', { class: 'small muted', text: [when, p.gcash_ref && `Ref ${p.gcash_ref}`].filter(Boolean).join(' · ') })),
    el('div', { class: 'stack gap-6', style: 'align-items:flex-end' },
      el('strong', { text: peso(p.amount_php) }), tag(PAYOUT_STATUS[p.status] ?? [p.status, 'muted'])));
}
