/* My learning: the courses a student owns, each with its next step (open the
 * reviewer, start an attempt), recent quiz scores, courses whose access has
 * ended (buy again), and the free practice sets.
 *
 * Reads only the student's own rows (RLS): enrollments, attempts.
 */

import {
  el, $, formatDate, thumb, TYPE_LABEL, SUBJECT_LABEL, supabase, getCatalog,
} from '../core.js';
import { mountShell } from '../shell.js';
import { stateCard, skeletonRows, productHref } from '../ui.js';

const root = $('#learning');
const { user } = await mountShell({ active: 'learning', requireAuth: true });

if (user) await load();

async function load() {
  root.setAttribute('aria-busy', 'true');
  root.replaceChildren(...skeletonRows(3, 120));

  let catalog, enrollments, attempts;
  try {
    [catalog, enrollments, attempts] = await Promise.all([
      getCatalog(),
      rows(supabase.from('enrollments')
        .select('id,product_id,status,access_mode,attempts_allowed,attempts_used,expires_at,created_at')
        .neq('status', 'revoked')
        .order('created_at', { ascending: false })),
      rows(supabase.from('attempts')
        .select('id,quiz_id,status,score,total,submitted_at,started_at')
        .order('started_at', { ascending: false })
        .limit(20)),
    ]);
  } catch {
    root.removeAttribute('aria-busy');
    root.replaceChildren(stateCard({
      icon: '⚠', tone: 'warn', title: 'We couldn’t load your courses',
      body: 'Check your connection and try again.', cta: 'Try again', onCta: load,
    }));
    return;
  }

  const byId = new Map(catalog.map((p) => [p.id, p]));
  const now = Date.now();
  const live = (e) => e.status === 'active' && !(e.expires_at && new Date(e.expires_at).getTime() <= now);

  // One entry per product: the active enrollment if there is one, else the latest.
  const active = new Map();
  const ended = new Map();
  for (const e of enrollments) {
    const p = byId.get(e.product_id);
    if (!p) continue;
    if (live(e)) active.set(p.id, { e, p });
  }
  for (const e of enrollments) {
    const p = byId.get(e.product_id);
    if (!p || active.has(p.id) || ended.has(p.id)) continue;
    ended.set(p.id, { e, p });
  }

  // First quiz of each owned quiz pack / mock, and titles for the score list.
  const quizOf = await firstQuizzes([...active.values()].filter(({ p }) => p.type !== 'material').map(({ p }) => p.id));
  const quizTitles = await titles([...new Set(attempts.map((a) => a.quiz_id))]);

  const owned = [...active.values()];
  const free = catalog.filter((p) => p.type === 'free');
  const scores = attempts.filter((a) => a.status === 'submitted' && a.total > 0).slice(0, 6);
  const open = attempts.find((a) => a.status === 'in_progress');

  root.removeAttribute('aria-busy');
  root.classList.add('fade-in');
  root.replaceChildren(...[
    open && el('div', { class: 'banner banner--warn ml-resume' },
      el('span', {}, el('strong', { text: 'You have an attempt in progress. ' }),
        `${quizTitles.get(open.quiz_id) ?? 'Quiz'} · the timer keeps running.`),
      el('a', { class: 'btn btn--primary btn--sm', href: `exam.html?quiz=${encodeURIComponent(open.quiz_id)}`, text: 'Continue' })),

    section('Your courses', owned.length
      ? el('div', { class: 'ml-grid' }, ...owned.map(({ e, p }) => ownedCard(e, p, quizOf.get(p.id))))
      : stateCard({
          icon: '∅', title: 'No courses yet',
          body: 'Reviewers and quiz packs you buy show up here, ready to open.',
          cta: 'Browse courses', ctaHref: 'catalog.html',
        })),

    scores.length > 0 && section('Recent scores', el('div', { class: 'ml-scores' },
      ...scores.map((a) => scoreRow(a, quizTitles.get(a.quiz_id))))),

    ended.size > 0 && section('Access ended', el('div', { class: 'ml-ended' },
      ...[...ended.values()].map(({ e, p }) => endedRow(e, p)))),

    free.length > 0 && section('Free practice', el('div', { class: 'ml-grid' },
      ...free.map((p) => freeCard(p)))),
  ].filter(Boolean));
}

// ---------------------------------------------------------------------------

async function rows(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

/** product_id → first published quiz id (pack order). */
async function firstQuizzes(productIds) {
  const map = new Map();
  if (!productIds.length) return map;
  const { data } = await supabase.from('pack_quizzes')
    .select('product_id,quiz_id,sort_order')
    .in('product_id', productIds)
    .order('sort_order', { ascending: true });
  for (const r of data ?? []) if (!map.has(r.product_id)) map.set(r.product_id, r.quiz_id);
  return map;
}

async function titles(quizIds) {
  const map = new Map();
  if (!quizIds.length) return map;
  const { data } = await supabase.from('quizzes').select('id,title').in('id', quizIds);
  for (const q of data ?? []) map.set(q.id, q.title);
  return map;
}

function section(title, body) {
  return el('section', { class: 'stack gap-12 ml-section' }, el('h2', { class: 'ml-h2', text: title }), body);
}

function meta(p) {
  return `${TYPE_LABEL[p.type]} · ${SUBJECT_LABEL[p.subject] ?? ''}`;
}

function ownedCard(e, p, quizId) {
  let status;
  let action;
  if (p.type === 'material') {
    status = e.expires_at ? `Access until ${formatDate(e.expires_at)}` : 'Unlimited access';
    action = p.slug === 'ale-cheat-sheet'
      ? ['Open cheat sheet', 'ale-guide/cheat-sheet']
      : ['Open reviewer', `viewer.html?product=${encodeURIComponent(p.slug)}`];
  } else if (e.attempts_allowed != null) {
    const left = Math.max(0, e.attempts_allowed - e.attempts_used);
    status = `${left} of ${e.attempts_allowed} attempts left`;
    action = quizId ? [`Start attempt ${e.attempts_used + 1}`, `exam.html?quiz=${encodeURIComponent(quizId)}`] : ['Open course', productHref(p)];
  } else {
    status = e.expires_at ? `Access until ${formatDate(e.expires_at)}` : 'Unlimited access';
    action = quizId ? ['Start', `exam.html?quiz=${encodeURIComponent(quizId)}`] : ['Open course', productHref(p)];
  }
  return el('article', { class: 'ml-card' },
    el('a', { href: productHref(p), attrs: { tabindex: '-1', 'aria-hidden': 'true' } }, thumb(p)),
    el('div', { class: 'stack gap-6 ml-body' },
      el('a', { class: 'ml-title', href: productHref(p), text: p.title }),
      el('div', { class: 'small muted', text: meta(p) }),
      el('div', {}, el('span', { class: 'tag tag--owned', text: '✓ ' + status }))),
    el('a', { class: 'btn btn--primary btn--block', href: action[1], text: action[0] }));
}

function freeCard(p) {
  return el('article', { class: 'ml-card' },
    el('a', { href: productHref(p), attrs: { tabindex: '-1', 'aria-hidden': 'true' } }, thumb(p)),
    el('div', { class: 'stack gap-6 ml-body' },
      el('a', { class: 'ml-title', href: productHref(p), text: p.title }),
      el('div', { class: 'small muted', text: SUBJECT_LABEL[p.subject] ?? '' }),
      el('div', {}, el('span', { class: 'tag tag--info', text: 'Free · unlimited tries' }))),
    el('a', { class: 'btn btn--secondary btn--block', href: productHref(p), text: 'Practice' }));
}

function scoreRow(a, title) {
  const pct = Math.round((a.score / a.total) * 100);
  return el('a', { class: 'ml-score', href: `exam.html?attempt=${encodeURIComponent(a.id)}` },
    el('div', { class: 'stack gap-6', style: 'min-width:0' },
      el('strong', { class: 'ml-ellipsis', text: title ?? 'Quiz' }),
      el('span', { class: 'small muted', text: a.submitted_at ? formatDate(a.submitted_at) : '' })),
    el('div', { class: 'ml-pct', text: `${pct}%` }),
    el('div', { class: 'small muted', style: 'white-space:nowrap', text: `${a.score}/${a.total} · Review →` }));
}

function endedRow(e, p) {
  const why = e.attempts_allowed != null && e.attempts_used >= e.attempts_allowed
    ? 'All attempts used'
    : e.expires_at ? `Ended ${formatDate(e.expires_at)}` : 'Access ended';
  return el('div', { class: 'ml-ended-row' },
    el('div', { class: 'stack gap-6', style: 'min-width:0' },
      el('a', { class: 'ml-title', href: productHref(p), text: p.title }),
      el('span', { class: 'small muted', text: `${meta(p)} · ${why}` })),
    el('a', { class: 'btn btn--secondary btn--sm', href: productHref(p), text: 'Buy again' }));
}
