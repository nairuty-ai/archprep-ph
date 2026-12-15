/* Admin → ALE guide: edit the guide and cheat sheet in plain text boxes.
 * The boxes are built from the page's own data, so structure (ids, colours,
 * types) cannot be broken here. The server validates and keeps 10 versions. */
import { el } from '../app/core.js';
import { validatePage } from '../app/content/schema.mjs';
import { adminApi } from './api.js';
import { area, button, clearError, input, run, setDirty, showError } from './util.js';

const PAGES = { 'ale-guide': ['ALE guide', 'ale-guide'], 'ale-cheatsheet': ['Cheat sheet', 'ale-guide/cheat-sheet'] };
// Not text: layout, colours and links between parts.
const HIDE = new Set(['id', 'color', 'bg', 'fg', 'tag', 'type', 'kind', 'courseId', 'toc', 'tags', 'calculatorPresets', 'code']);
const NAMES = {
  updated: 'Last updated (year-month)', sources: 'Sources', glance: 'At a glance', sessions: 'Exam schedule', syllabus: 'Syllabus',
  eligibility: 'Who can take it', retakeNote: 'Retake note', studyPlan: '12-week study plan', examDayKit: 'Exam day checklist',
  myths: 'Myths and facts', finalWeek: 'Final week', keyNumbers: 'Key numbers', cards: 'Cards', traps: 'Common traps', recap: 'Night-before recap',
  cta: 'Button text', items: 'List', groups: 'Groups', rows: 'Lines', split: 'Hours per subject', totalHours: 'Total hours', phases: 'Phases', week: 'Weekly plan',
  useLabel: 'What to use', url: 'Link',
};
const name = (k) => NAMES[k] ?? (/^[A-C]$/.test(k) ? `Subject ${k}` : k[0].toUpperCase() + k.slice(1).replace(/([A-Z])/g, ' $1').toLowerCase());
const titleOf = (v) => (typeof v === 'object' && v ? v.title ?? v.name ?? v.label ?? v.term ?? v.myth ?? v.need ?? v.day ?? null : null);

/** One value → its editor. set() writes back into the page data. */
function editor(value, set, label, changed) {
  if (typeof value === 'string' || typeof value === 'number') {
    const num = typeof value === 'number';
    const node = num || value.length < 70 ? input(value, num ? { type: 'number', step: 'any' } : {}) : area(value, { rows: 3 });
    node.setAttribute('aria-label', label);
    node.addEventListener('input', () => { set(num ? Number(node.value) : node.value); changed(); });
    return node;
  }
  if (Array.isArray(value)) {
    const box = el('div', { class: 'adm-stack', style: 'gap:10px' });
    const draw = () => box.replaceChildren(
      ...value.map((v, i) => {
        const inner = editor(v, (x) => { value[i] = x; }, `${label} ${i + 1}`, changed);
        const remove = button('Remove', 'btn--danger', () => { if (confirm('Remove this item?')) { value.splice(i, 1); changed(); draw(); } }, { disabled: value.length < 2, 'aria-label': `Remove ${label} ${i + 1}` });
        return typeof v === 'object'
          ? el('details', { class: 'card', style: 'padding:14px' }, el('summary', { style: 'cursor:pointer;font-weight:700', text: titleOf(v) ?? `${label} ${i + 1}` }),
            el('div', { class: 'adm-stack', style: 'margin-top:14px' }, inner, el('div', {}, remove)))
          : el('div', { class: 'adm-row', style: 'flex-wrap:nowrap' }, el('div', { style: 'flex:1;min-width:0' }, inner), remove);
      }),
      el('div', {}, button('+ Add one more', 'btn--outline', () => {
        // A copy of the last item keeps the right shape; its text is then replaced.
        value.push(structuredClone(value.at(-1)));
        changed();
        draw();
        const rows = box.children;
        const added = rows[rows.length - 2];
        if (added.tagName === 'DETAILS') added.open = true;
        added.querySelector('input,textarea')?.select();
      })));
    draw();
    return box;
  }
  if (value && typeof value === 'object') {
    return el('div', { class: 'adm-stack', style: 'gap:14px' }, ...Object.keys(value)
      .filter((k) => !HIDE.has(k) && value[k] !== null)
      .map((k) => {
        const inner = editor(value[k], (x) => { value[k] = x; }, name(k), changed);
        return el('div', { class: 'field' }, el('span', { class: 'label', text: name(k) }), inner);
      }));
  }
  return null;
}

export async function init(box, [slugArg]) {
  const slug = PAGES[slugArg] ? slugArg : 'ale-guide';
  const data = await adminApi.content();
  const page = data.pages.find((p) => p.slug === slug);
  const draft = structuredClone(page.json);
  let edited = false;
  const changed = () => { edited = true; setDirty(true); };

  const save = button('Save changes', 'btn--primary', async (e) => {
    clearError();
    if (!edited) return;
    const problems = validatePage(slug, draft);
    if (problems.length) { showError({ message: `Please check: ${problems.slice(0, 3).map((p) => `${p.path} ${p.message}`).join('; ')}.` }); return; }
    const out = await run(e.currentTarget, () => adminApi.saveContent({ slug, json: draft, expected_updated_at: page.updated_at }), 'Saved. The website shows it within a minute.');
    if (out) { setDirty(false); dispatchEvent(new Event('adm:reload')); }
  });
  const versions = data.versions.filter((v) => v.slug === slug);

  box.replaceChildren(el('div', { class: 'adm-stack' },
    el('div', { class: 'adm-head' }, el('h1', { text: PAGES[slug][0] }),
      el('a', { class: 'btn btn--outline btn--sm', href: PAGES[slug][1], text: 'Open on the website ↗', attrs: { target: '_blank' } })),
    el('div', { class: 'adm-row' }, ...Object.entries(PAGES).map(([s, [label]]) => el('a', { class: `btn btn--sm ${s === slug ? 'btn--dark' : 'btn--outline'}`, href: `#guide/${s}`, text: label }))),
    el('p', { class: 'muted', text: 'Open a part, change the text, then press Save. Every save keeps the old version.' }),
    ...Object.keys(draft).filter((k) => !HIDE.has(k)).map((k) => el('details', { class: 'card' },
      el('summary', { style: 'cursor:pointer;font-weight:800;font-size:17px', text: name(k) }),
      el('div', { style: 'margin-top:16px' }, editor(draft[k], (x) => { draft[k] = x; }, name(k), changed)))),
    el('div', {}, save),
    el('details', { class: 'card' }, el('summary', { style: 'cursor:pointer;font-weight:800;font-size:17px', text: 'Earlier versions' }),
      el('div', { class: 'adm-stack', style: 'margin-top:16px' }, ...(versions.length ? versions.map((v) => el('div', { class: 'adm-row' },
        el('span', { text: `Saved ${new Date(v.saved_at).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' })}${v.saved_by_email ? ` by ${v.saved_by_email}` : ''}` }),
        button('Bring this back', 'btn--outline', async (e) => {
          if (!confirm('Put this earlier version on the website? The current one is kept here.')) return;
          if (await run(e.currentTarget, () => adminApi.restoreContent(v.id), 'Earlier version is back.')) { setDirty(false); dispatchEvent(new Event('adm:reload')); }
        }))) : [el('p', { class: 'muted', text: 'None yet.' })]))),
    el('p', { class: 'small' }, el('a', { href: '#code', text: 'Advanced: edit as code, with preview' }))));
}
