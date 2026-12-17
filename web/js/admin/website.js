/* Admin → Website: online payment on/off (head admin), announcement, exam date,
 * contact email, ALE guide on/off. */
import { el, getSettings } from '../app/core.js';
import { adminApi } from './api.js';
import { button, clearError, field, input, run, setDirty } from './util.js';

export async function init(box, _args, { owner = false } = {}) {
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

  // Online payment (0035). Off: buy buttons say "Opening soon" and only
  // admins can pay. A PayMongo TEST key keeps students out even when on.
  const payBox = el('section', { class: 'card adm-stack' });
  const drawPay = () => {
    const on = s.payments_open === 'true';
    payBox.replaceChildren(el('h2', { text: 'Online payment' }),
      el('p', { text: on
        ? 'Open. Students can buy with GCash, Maya and QR Ph.'
        : 'Closed. Buy buttons say “Opening soon”. Admins can still test checkout from a course page link: checkout.html?product=SLUG.' }),
      el('p', { class: 'small muted', text: 'While the PayMongo key in Supabase is a test key (sk_test_…), only admins can pay, even when this is open.' }),
      owner
        ? el('div', { class: 'adm-row' }, button(on ? 'Close online payment' : 'Open online payment', on ? 'btn--outline' : 'btn--primary', async (e) => {
            if (!confirm(on ? 'Close online payment? Students will see “Opening soon” again.'
              : 'Open online payment to every student? Make sure the live PayMongo key and webhook are set up first.')) return;
            const v = on ? 'false' : 'true';
            if (await run(e.currentTarget, () => adminApi.setting('payments_open', v), on ? 'Online payment closed.' : 'Online payment is open.')) { s.payments_open = v; drawPay(); }
          }))
        : el('p', { class: 'small', text: 'Only the head admin can change this.' }));
  };
  drawPay();

  box.replaceChildren(el('div', { class: 'adm-stack' }, el('h1', { text: 'Website' }),
    payBox,
    simple('Announcement', 'Text in the bar at the top of every page', 'Leave it empty to show the usual “Refer & earn” line.',
      input(s.announcement_banner, { maxlength: 200 }), 'announcement_banner', (v) => adminApi.setting('announcement_banner', v)),
    simple('Next board exam', 'Exam date', 'Students’ reviewer access ends on this date. Changing it also moves access for everyone who already bought one.',
      input(s.exam_date, { type: 'date' }), 'exam_date', (v) => adminApi.examDate(v),
      () => 'Change the exam date? This also moves the access date of every student who bought a reviewer.'),
    simple('Contact', 'Email students can write to', null, input(s.contact_email, { type: 'email', maxlength: 200 }), 'contact_email', (v) => adminApi.setting('contact_email', v)),
    guideBox));
}
