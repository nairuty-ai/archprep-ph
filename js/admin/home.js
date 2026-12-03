/* Admin → Home: what needs doing, and the common jobs one click away. */
import { el } from '../app/core.js';
import { adminApi } from './api.js';
import { TYPES } from './util.js';

const tile = (href, title, text) => el('a', { class: 'adm-tile', href }, el('strong', { text: title }), el('span', { text }));

export async function init(box) {
  const { courses, students } = await adminApi.courses();
  const live = courses.filter((c) => c.status === 'published').length;
  const todo = courses.filter((c) => c.slug !== 'ale-cheat-sheet').flatMap((c) => {
    if (c.type === 'material' && !c.has_file) return [[c, 'needs its PDF', '']];
    if (c.type !== 'material' && !c.live_questions && !c.draft_questions) return [[c, 'has no questions yet', '/questions']];
    if (c.draft_questions) return [[c, `has ${c.draft_questions} imported question${c.draft_questions > 1 ? 's' : ''} waiting for your check`, '/questions']];
    if (c.status === 'draft') return [[c, 'is ready to publish', '']];
    return [];
  });
  box.replaceChildren(el('div', { class: 'adm-stack', style: 'gap:28px' },
    el('div', {}, el('h1', { text: 'What would you like to do?' }),
      el('p', { class: 'muted', text: `${live} course${live === 1 ? '' : 's'} on the website · ${students} student account${students === 1 ? '' : 's'}` })),
    el('div', { class: 'adm-tiles' },
      ...Object.entries(TYPES).map(([t, v]) => tile(`#courses/new/${t}`, `Add a ${v.label.toLowerCase().replace('pdf', 'PDF')}`, v.hint)),
      tile('#courses', 'Edit my courses', 'Change prices, texts, covers and questions.'),
      tile('#guide', 'Edit the ALE guide', 'Guide and cheat sheet texts.'),
      tile('#website', 'Change the website', 'Announcement, exam date, contact email.')),
    todo.length > 0 && el('section', { class: 'card adm-stack' }, el('h2', { text: 'To finish' }),
      ...todo.map(([c, what, sub]) => el('div', {}, el('a', { href: `#courses/${c.id}${sub}`, text: c.title, style: 'font-weight:700' }), ` ${what}.`))),
    el('section', { class: 'card adm-stack' }, el('h2', { text: 'How it works' }),
      el('ol', { style: 'padding-left:20px;line-height:1.8' },
        el('li', { text: 'Add a course and save it. It stays a private draft.' }),
        el('li', { text: 'Upload the PDF, or add the questions.' }),
        el('li', { text: 'Press “Put on the website”. Students see it when they next open the page.' }),
        el('li', { text: 'To take it down, press “Hide from website”. Nothing is lost.' })))));
}
