/* Admin → Website: announcement, exam date, contact email, ALE guide on/off. */
import { el, getSettings } from '../app/core.js';
import { adminApi } from './api.js';
import { button, clearError, field, input, run, setDirty } from './util.js';

export async function init(box) {
  const s = { ...(await getSettings()) };
  const simple = (title, label, hint, node, key, call, ask) => {
    let saved = node.value;
    node.addEventListener('input', () => setDirty(node.value !== saved));
    return el('section', { class: 'card adm-stack' }, el('h2', { text: title }), field(label, node, hint),
      el('div', {}, button('Save', 'btn--primary', async (e) => {
        clearError();
        if (node.value === saved || (ask && !confirm(ask()))) return;
        if (await run(e.currentTarget, () => call(node.value), 'Saved. The website now shows this.')) { saved = node.value; setDirty(false); }
      })));
  };
  const guideBox = el('section', { class: 'card adm-stack' });
  const drawGuide = () => {
    const on = String(s.content_pages_enabled || '').trim().toLowerCase() === 'on';
    guideBox.replaceChildren(el('h2', { text: 'ALE guide and cheat sheet' }),
      el('p', { text: on ? 'These pages are on the website.' : 'These pages are hidden.' }),
      el('div', { class: 'adm-row' }, button(on ? 'Hide both pages' : 'Show both pages', on ? 'btn--outline' : 'btn--primary', async (e) => {
        if (!confirm(on ? 'Hide the ALE guide and the cheat sheet from everyone?' : 'Show the ALE guide and the cheat sheet to everyone?')) return;
        const v = on ? 'off' : 'on';
        if (await run(e.currentTarget, () => adminApi.contentSettings({ content_pages_enabled: v }), 'Saved. It can take a minute to show.')) { s.content_pages_enabled = v; drawGuide(); }
      }), on && el('a', { class: 'btn btn--outline btn--sm', href: 'ale-guide', text: 'Open the guide ↗', attrs: { target: '_blank' } })));
  };
  drawGuide();
  box.replaceChildren(el('div', { class: 'adm-stack' }, el('h1', { text: 'Website' }),
    simple('Announcement', 'Text in the bar at the top of every page', 'Leave it empty to show the usual “Refer & earn” line.',
      input(s.announcement_banner, { maxlength: 200 }), 'announcement_banner', (v) => adminApi.setting('announcement_banner', v)),
    simple('Next board exam', 'Exam date', 'Students’ reviewer access ends on this date. Changing it also moves access for everyone who already bought one.',
      input(s.exam_date, { type: 'date' }), 'exam_date', (v) => adminApi.examDate(v),
      () => 'Change the exam date? This also moves the access date of every student who bought a reviewer.'),
    simple('Contact', 'Email students can write to', null, input(s.contact_email, { type: 'email', maxlength: 200 }), 'contact_email', (v) => adminApi.setting('contact_email', v)),
    guideBox));
}
