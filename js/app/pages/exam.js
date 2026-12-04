/* Exam page: intro → timed exam with autosave → result and review.
 *   exam.html?quiz=ID      start or resume
 *   exam.html?attempt=ID   a submitted attempt's result
 * The server grades; correct answers arrive only after submitting.
 */
import { el, $, param, callFn, setBusy, toast, formatDate, supabase } from '../core.js';
import { mountShell, goToLogin } from '../shell.js';

const main = $('#main');
const LETTERS = 'ABCDEF';
const ERRORS = {
  QUIZ_NOT_FOUND: 'This quiz is not available.',
  NO_ACCESS: 'You need to buy this course to take the quiz.',
  ATTEMPTS_USED: 'You have used all your attempts. Buy again for more.',
  ATTEMPT_IN_PROGRESS: 'You have another quiz open. Finish or submit it first.',
  ATTEMPT_NOT_FOUND: 'That attempt was not found.',
  ATTEMPT_CLOSED: 'Time is up. Your answers were submitted.',
  QUIZ_EMPTY: 'This quiz has no questions yet.',
  SIGNUP_INCOMPLETE: 'Finish your sign up first.',
};
const msg = (err) => ERRORS[err.code] ?? err.message ?? 'Something went wrong. Please try again.';
const minutes = (sec) => `${Math.round(sec / 60)} min`;

const { user } = await mountShell({ active: 'learning', chrome: false });
if (!user) { goToLogin('start'); await new Promise(() => {}); }

function fail(err, back) {
  main.replaceChildren(el('div', { class: 'ex-card' }, el('h1', { text: 'This could not be opened' }), el('p', { text: msg(err) }),
    el('div', {}, el('a', { class: 'btn btn--primary', href: back ?? 'catalog.html', text: 'Back' }))));
}

const quizId = param('quiz');
const attemptParam = param('attempt');
if (attemptParam) await showResult(attemptParam);
else if (quizId) await intro();
else fail({ code: 'QUIZ_NOT_FOUND' });

// ---------------------------------------------------------------------------
async function intro() {
  let info;
  try { info = await callFn('exam?action=info', { quiz: quizId }); } catch (err) { return fail(err); }
  const course = info.product_slug ? `product.html?slug=${encodeURIComponent(info.product_slug)}` : 'catalog.html';
  $('#ex-back').href = course;
  $('#ex-title').textContent = info.title;
  document.title = `${info.title} — ArkiPrep`;
  if (info.open_attempt) return run(info.open_attempt, course);

  const start = el('button', { class: 'btn btn--primary', text: info.free ? 'Start' : 'Start attempt', attrs: { type: 'button', disabled: !info.can_start || info.other_open } });
  start.addEventListener('click', async () => {
    if (!info.free && !confirm(`Starting uses 1 attempt${info.attempts_left != null ? ` (you have ${info.attempts_left})` : ''}, even if you leave early. Start now?`)) return;
    setBusy(start, true);
    try {
      const s = await callFn('exam?action=start', { quiz: quizId });
      await run(s.attempt_id, course);
    } catch (err) { setBusy(start, false); toast(msg(err)); }
  });
  main.replaceChildren(el('div', { class: 'ex-card' },
    el('p', { class: 'eyebrow', text: info.product_title ?? 'Quiz' }),
    el('h1', { text: info.title }),
    el('div', { class: 'ex-facts' },
      el('div', {}, el('strong', { text: String(info.questions) }), 'questions'),
      el('div', {}, el('strong', { text: info.time_limit_sec ? minutes(info.time_limit_sec) : 'No limit' }), 'time'),
      el('div', {}, el('strong', { text: info.free ? 'Free' : info.attempts_left == null ? (info.can_start ? 'Unlimited' : '0') : String(info.attempts_left) }), 'attempts left'),
      el('div', {}, el('strong', { text: '70%' }), 'to pass')),
    el('ul', { style: 'margin:0;padding-left:20px;line-height:1.7' },
      el('li', { text: 'Answers save as you go. If your connection drops, keep answering: they are sent when you are back online.' }),
      info.time_limit_sec > 0 && el('li', { text: 'The timer keeps running if you leave. When it ends, your answers are submitted for you.' }),
      el('li', { text: 'Flag questions to come back to them. After you submit you see your score and the explanations.' })),
    info.other_open && el('div', { class: 'banner banner--warn', text: ERRORS.ATTEMPT_IN_PROGRESS }),
    !info.can_start && el('div', { class: 'banner banner--info' }, info.attempts_left === 0 ? ERRORS.ATTEMPTS_USED : ERRORS.NO_ACCESS, ' ',
      el('a', { href: course, text: 'See the course' })),
    el('div', { class: 'adm-row', style: 'display:flex;gap:10px;flex-wrap:wrap' }, start),
    info.past.length > 0 && el('div', { class: 'stack gap-8' }, el('strong', { text: 'Your results' }),
      ...info.past.map((p) => el('a', { href: `exam.html?attempt=${p.attempt_id}`, text: `Attempt ${p.attempt_no} · ${p.pct}% · ${formatDate(p.submitted_at)}` })))));
}

// ---------------------------------------------------------------------------
async function run(attemptId, course) {
  let a;
  try { a = await callFn('exam?action=load', { attempt: attemptId }); } catch (err) { return fail(err, course); }
  if (a.status === 'submitted') return showResult(attemptId);
  $('#ex-title').textContent = a.title;
  const qs = a.questions;
  const state = new Map(qs.map((q) => [q.id, { choice: null, flagged: false }]));
  for (const s of a.answers) state.set(s.question_id, { choice: s.choice, flagged: s.flagged });

  // Unsent changes survive a reload.
  const KEY = `arkiprep-exam:${attemptId}`;
  const pending = new Map();
  try { for (const [k, v] of JSON.parse(localStorage.getItem(KEY) || '[]')) { pending.set(k, v); state.set(k, v); } } catch { /* none */ }
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify([...pending])); } catch { /* private window */ } };

  let i = Math.max(0, qs.findIndex((q) => state.get(q.id).choice == null));
  let saving = false, timer = 0, done = false;
  const saveLabel = $('#ex-save');
  async function flush() {
    clearTimeout(timer);
    if (saving || !pending.size || done) return;
    saving = true;
    const batch = [...pending].map(([question_id, v]) => ({ question_id, ...v }));
    saveLabel.textContent = 'Saving…';
    try {
      await callFn('exam?action=save', { attempt: attemptId, answers: batch });
      for (const b of batch) if (pending.get(b.question_id) === state.get(b.question_id)) pending.delete(b.question_id);
      keep();
      saveLabel.textContent = 'All answers saved';
    } catch (err) {
      if (err.code === 'ATTEMPT_CLOSED') { done = true; return showResult(attemptId); }
      saveLabel.textContent = navigator.onLine ? 'Not saved yet, retrying…' : 'Offline, will save later';
      timer = setTimeout(flush, 4000);
    } finally { saving = false; }
    if (pending.size) timer = setTimeout(flush, 600);
  }
  const change = (q, v) => { const s = { ...state.get(q.id), ...v }; state.set(q.id, s); pending.set(q.id, s); keep(); clearTimeout(timer); timer = setTimeout(flush, 500); paint(); };
  addEventListener('online', flush);
  addEventListener('beforeunload', (e) => { if (pending.size && !done) e.preventDefault(); });

  async function submit(auto) {
    if (done) return;
    if (!auto) {
      const left = qs.filter((q) => state.get(q.id).choice == null).length;
      if (!confirm(left ? `${left} question${left > 1 ? 's are' : ' is'} not answered. Submit anyway?` : 'Submit your answers?')) return;
    }
    const btn = $('#ex-submit');
    setBusy(btn, true);
    await flush();
    try {
      await callFn('exam?action=submit', { attempt: attemptId });
      done = true;
      localStorage.removeItem(KEY);
      clearInterval(tick);
      showResult(attemptId);
    } catch (err) { setBusy(btn, false); toast(msg(err)); }
  }

  // Timer against the server's clock.
  const offset = new Date(a.server_now) - Date.now();
  const timerEl = $('#ex-timer');
  let tick = 0;
  if (a.ends_at) {
    timerEl.hidden = false;
    const end = new Date(a.ends_at).getTime();
    const show = () => {
      const s = Math.max(0, Math.round((end - (Date.now() + offset)) / 1000));
      timerEl.textContent = `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ':' : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      timerEl.classList.toggle('is-low', s <= 300);
      timerEl.setAttribute('aria-label', `${Math.ceil(s / 60)} minutes left`);
      if (s === 0) { clearInterval(tick); toast('Time is up. Submitting…'); submit(true); }
    };
    show();
    tick = setInterval(show, 1000);
  }
  $('#ex-submit').hidden = false;
  $('#ex-submit').onclick = () => submit(false);

  // Layout
  const qBox = el('div', { class: 'ex-card' });
  const grid = el('div', { class: 'ex-grid', attrs: { role: 'group', 'aria-label': 'Questions' } },
    ...qs.map((q, k) => el('button', { text: String(k + 1), attrs: { type: 'button', 'aria-label': `Question ${k + 1}` }, on: { click: () => { i = k; paint(true); side.classList.remove('is-open'); } } })));
  const count = el('strong');
  const side = el('aside', { class: 'ex-card ex-side', attrs: { 'aria-label': 'Question list' } },
    el('button', { class: 'btn btn--secondary btn--sm ex-toggle', attrs: { type: 'button' }, on: { click: () => side.classList.toggle('is-open') } }, count),
    el('div', { class: 'ex-side-body stack gap-12' }, el('div', { class: 'ex-legend' }, el('span', { text: '■ answered' }), el('span', { text: '● flagged' })), grid,
      el('button', { class: 'btn btn--primary btn--block', text: 'Submit', attrs: { type: 'button' }, on: { click: () => submit(false) } })));
  main.replaceChildren(el('div', { class: 'ex-run' }, qBox, side));

  function paint(focus) {
    const q = qs[i];
    const s = state.get(q.id);
    const answered = qs.filter((x) => state.get(x.id).choice != null).length;
    count.textContent = `${answered} of ${qs.length} answered · list`;
    [...grid.children].forEach((b, k) => {
      const st = state.get(qs[k].id);
      b.classList.toggle('is-done', st.choice != null);
      b.classList.toggle('is-flag', st.flagged);
      b.setAttribute('aria-current', String(k === i));
    });
    const flag = el('button', { class: 'btn btn--secondary btn--sm ex-flag', text: s.flagged ? '● Flagged' : 'Flag for review', attrs: { type: 'button', 'aria-pressed': String(s.flagged) }, on: { click: () => change(q, { flagged: !s.flagged }) } });
    const name = `q-${q.id}`;
    qBox.replaceChildren(
      el('div', { class: 'ex-q-head' }, el('span', { class: 'muted', text: `Question ${i + 1} of ${qs.length}${q.topic ? ' · ' + q.topic : ''}` }), flag),
      el('p', { class: 'ex-q-text', attrs: { id: 'qtext' }, text: q.text }),
      el('fieldset', { class: 'ex-opts', attrs: { 'aria-labelledby': 'qtext' } }, ...q.options.map((o, k) => {
        const input = el('input', { attrs: { type: 'radio', name, value: String(k) } });
        input.checked = s.choice === k;
        input.addEventListener('change', () => change(q, { choice: k }));
        return el('label', { class: 'ex-opt' }, input, el('span', { class: 'ex-letter', text: LETTERS[k] }), el('span', { text: o }));
      })),
      el('div', { class: 'ex-nav-row' },
        el('button', { class: 'btn btn--secondary', text: '← Previous', attrs: { type: 'button', disabled: i === 0 }, on: { click: () => { i--; paint(true); } } }),
        s.choice != null ? el('button', { class: 'btn btn--secondary btn--sm', text: 'Clear answer', attrs: { type: 'button' }, on: { click: () => change(q, { choice: null }) } }) : '',
        i < qs.length - 1
          ? el('button', { class: 'btn btn--primary', text: 'Next →', attrs: { type: 'button' }, on: { click: () => { i++; paint(true); } } })
          : el('button', { class: 'btn btn--primary', text: 'Submit', attrs: { type: 'button' }, on: { click: () => submit(false) } })));
    if (focus) { qBox.querySelector('.ex-q-text').focus?.(); window.scrollTo({ top: 0 }); }
  }
  document.addEventListener('keydown', (e) => {
    if (done || e.target.closest?.('input[type=text],textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = 'abcdef'.indexOf(e.key.toLowerCase());
    if (k >= 0 && k < qs[i].options.length) change(qs[i], { choice: k });
    else if (e.key === 'ArrowRight' && i < qs.length - 1) { i++; paint(); }
    else if (e.key === 'ArrowLeft' && i > 0) { i--; paint(); }
  });
  paint();
  if (pending.size) flush();
}

// ---------------------------------------------------------------------------
async function showResult(attemptId) {
  $('#ex-timer').hidden = true;
  $('#ex-submit').hidden = true;
  $('#ex-save').textContent = '';
  main.replaceChildren(el('p', { class: 'ex-msg', text: 'Loading your result…' }));
  let r;
  try { r = await callFn('exam?action=review', { attempt: attemptId }); } catch (err) { return fail(err); }
  history.replaceState(null, '', `exam.html?attempt=${attemptId}`);
  $('#ex-title').textContent = r.title;
  $('#ex-back').href = `exam.html?quiz=${r.quiz_id}`;
  document.title = `Result: ${r.title} — ArkiPrep`;

  // Score by topic, from the items.
  const topics = new Map();
  for (const it of r.items) {
    const t = it.topic || 'Other';
    const v = topics.get(t) ?? { right: 0, all: 0 };
    v.all++; if (it.correct) v.right++;
    topics.set(t, v);
  }
  const unanswered = r.items.filter((it) => it.choice == null).length;
  const list = el('div', { class: 'stack gap-16' });
  const filters = [['All', () => true], ['Wrong', (it) => it.choice != null && !it.correct], ['Not answered', (it) => it.choice == null], ['Flagged', (it) => it.flagged], ['Right', (it) => it.correct]];
  const fbtns = filters.map(([label, f]) => el('button', { class: 'chip', text: `${label} (${r.items.filter(f).length})`, attrs: { type: 'button', 'aria-pressed': 'false' }, on: { click: (e) => draw(f, e.currentTarget) } }));
  function draw(f, btn) {
    fbtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    list.replaceChildren(...r.items.map((it, k) => [it, k]).filter(([it]) => f(it)).map(([it, k]) => el('article', { class: 'ex-item' },
      el('div', { class: 'ex-q-head' }, el('strong', { text: `${k + 1}. ${it.correct ? '✓ Right' : it.choice == null ? '— Not answered' : '✗ Wrong'}` }), el('span', { class: 'muted small', text: it.topic ?? '' })),
      el('p', { style: 'margin:0;font-weight:600;line-height:1.5;white-space:pre-wrap', text: it.text }),
      el('ol', {}, ...it.options.map((o, j) => el('li', {
        class: j === it.correct_index ? 'is-right' : j === it.choice ? 'is-wrong' : '',
        text: `${LETTERS[j]}. ${o}${j === it.choice ? '  ← your answer' : ''}${j === it.correct_index ? '  ✓ correct' : ''}`,
      }))),
      it.explanation ? description(it.explanation)
        : it.correct_index == null ? el('p', { class: 'small muted', text: 'Answer it in your next attempt to see the explanation.' }) : '')));
    if (!list.children.length) list.append(el('p', { class: 'muted', text: 'Nothing here.' }));
  }

  // The explanation stays folded under a "Description" button until asked for.
  function description(text) {
    const box = el('div', { class: 'ex-expl', text });
    box.hidden = true;
    const btn = el('button', { class: 'btn btn--secondary btn--sm', text: 'Description', attrs: { type: 'button', 'aria-expanded': 'false' } });
    btn.onclick = () => {
      box.hidden = !box.hidden;
      btn.setAttribute('aria-expanded', String(!box.hidden));
      btn.textContent = box.hidden ? 'Description' : 'Hide description';
    };
    return el('div', { class: 'ex-desc' }, btn, box);
  }

  const board = el('div');
  main.replaceChildren(el('div', { class: 'stack gap-20' },
    el('section', { class: 'ex-card' },
      el('div', { class: 'ex-score' },
        el('div', { class: 'ex-ring', style: `--p:${r.pct};--ring:${r.passed ? 'var(--success)' : 'var(--bar-red)'}` }, el('span', { text: `${r.pct}%` })),
        el('div', { class: 'stack gap-6' },
          el('h1', { text: r.passed ? 'Passed' : 'Not yet' }),
          el('p', { style: 'margin:0', text: `${r.score} of ${r.total} right${unanswered ? ` · ${unanswered} not answered` : ''}${r.auto_submitted ? ' · submitted when time ran out' : ''}` }),
          el('p', { class: 'small muted', style: 'margin:0', text: 'The ALE needs 70% overall and at least 50% in every subject.' }))),
      el('div', { class: 'ex-bars' }, ...[...topics].map(([t, v]) => el('div', { class: 'ex-bar' },
        el('span', { text: t }), el('strong', { text: `${v.right}/${v.all}` }), el('i', {}, el('b', { class: 'grow-x', style: `width:${Math.round((v.right / v.all) * 100)}%` }))))),
      el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap' },
        el('a', { class: 'btn btn--primary', href: `exam.html?quiz=${r.quiz_id}`, text: 'Back to the quiz' }))),
    board,
    el('section', { class: 'ex-card' }, el('h2', { style: 'margin:0', text: 'Review your answers' }),
      r.reveal === 'none' ? el('p', { class: 'muted', text: 'Answers are not shown for this quiz.' }) : el('div', { class: 'ex-filters' }, ...fbtns), list)));
  draw(filters[0][1], fbtns[0]);

  try {
    const { data } = await supabase.rpc('leaderboard', { p_quiz_id: r.quiz_id, p_limit: 10 });
    if (data?.length) {
      board.replaceWith(el('section', { class: 'ex-card' }, el('h2', { style: 'margin:0', text: 'Leaderboard' }),
        el('p', { class: 'small muted', style: 'margin:0', text: `Best score of each student · ${data[0].entrants} taking part` }),
        el('table', { class: 'ex-board' }, el('tbody', {}, ...data.map((row) => el('tr', { class: row.is_me ? 'is-me' : '' },
          el('td', { text: `#${row.rank}` }), el('td', { text: row.display_name + (row.is_me ? ' (you)' : '') }), el('td', { style: 'text-align:right', text: `${row.pct}%` })))))));
    }
  } catch { /* the leaderboard is optional */ }
}
