/* Admin → Students: who has an account (view only). */
import { el, formatDate } from '../app/core.js';
import { adminApi } from './api.js';
import { area, button, clearError, field, input, run, showError } from './util.js';

export async function init(box) {
  let page = 1;
  const search = input('', { type: 'search', placeholder: 'Type a full email address', 'aria-label': 'Search by email' });
  const out = el('div', { class: 'adm-stack' });
  const load = async () => {
    const res = await adminApi.students({ page, ...(search.value.trim() ? { email: search.value.trim() } : {}) });
    const pages = Math.max(1, Math.ceil(res.total_count / res.page_size));
    out.replaceChildren(
      el('p', { class: 'muted', text: `${res.total_count} account${res.total_count === 1 ? '' : 's'}` }),
      el('div', { class: 'adm-scroll' }, el('table', { class: 'adm-table' },
        el('thead', {}, el('tr', {}, ...['Name', 'Email', 'Joined', ''].map((h) => el('th', { text: h })))),
        el('tbody', {}, ...res.items.map((u) => el('tr', {}, el('td', { text: u.display_name || '—' }), el('td', { text: u.email }),
          el('td', { text: formatDate(u.created_at) }), el('td', {}, u.is_admin && el('span', { class: 'pill pill--info', text: 'Admin' }))))))),
      pages > 1 ? el('div', { class: 'adm-row' },
        button('← Newer', 'btn--outline', () => { page--; load().catch(showError); }, { disabled: page <= 1 }),
        el('span', { text: `Page ${page} of ${pages}` }),
        button('Older →', 'btn--outline', () => { page++; load().catch(showError); }, { disabled: page >= pages })) : '');
  };
  const form = el('form', { class: 'adm-row', attrs: { role: 'search' } }, el('div', { style: 'flex:1;min-width:220px' }, search),
    el('button', { class: 'btn btn--outline btn--sm', text: 'Search', attrs: { type: 'submit' } }));
  form.addEventListener('submit', (e) => { e.preventDefault(); page = 1; load().catch(showError); });
  const leak = area('', { rows: 2, placeholder: 'AP-1A2B-3C4D' });
  const found = el('div', { attrs: { role: 'status' } });
  const finder = el('details', { class: 'card' }, el('summary', { text: 'Find who shared a page', style: 'cursor:pointer;font-weight:700' }),
    el('div', { class: 'adm-stack', style: 'padding-top:12px' },
      field('Copy ID from the page, or text copied from it', leak, 'The copy ID is in the light text on every page. Copied text carries it too, invisibly.'),
      el('div', {}, button('Find', 'btn--outline', async (e) => {
        clearError();
        found.replaceChildren();
        const r = await run(e.currentTarget, () => adminApi.findCopy(leak.value));
        if (r) found.replaceChildren(el('div', { class: 'banner banner--info' }, el('strong', { text: `${r.name} · ${r.email}` }),
          el('div', { text: `${r.course} · ${r.copy_id} · first opened ${formatDate(r.opened)} · notice ${r.accepted ? 'accepted ' + formatDate(r.accepted) : 'not accepted yet'}` })));
      })), found));
  box.replaceChildren(el('div', { class: 'adm-stack' }, el('h1', { text: 'Students' }), form, out, finder));
  await load();
}
