/* Admin → Manage admins. Head admin only; the server checks that on every call. */
import { el, formatDate } from '../app/core.js';
import { adminApi } from './api.js';
import { button, clearError, field, input, run, setDirty } from './util.js';
import { passwordBox, showToggle } from './login.js';

const STATUS = {
  ready: ['pill pill--success', 'Active'],
  temporary: ['pill pill--warn', 'Has not changed the temporary password yet'],
  no_password: ['pill pill--muted', 'No password yet, cannot log in'],
};

function passwordForm(title, withEmail, save) {
  const email = input('', { type: 'email', maxlength: 254 });
  const pass = passwordBox('new-password');
  const btn = el('button', { class: 'btn btn--primary btn--sm', text: 'Save', attrs: { type: 'submit' } });
  const form = el('form', { class: 'card adm-form', attrs: { novalidate: true } }, el('h2', { text: title }),
    withEmail && field('Email', email),
    field('Temporary password', pass, 'At least 10 characters. Send it to them yourself; they must choose their own when they first log in.'),
    showToggle(pass),
    el('div', { class: 'adm-row' }, btn));
  form.addEventListener('input', () => setDirty(true));
  form.addEventListener('submit', (e) => { e.preventDefault(); clearError(); save(btn, email.value.trim(), pass.value); });
  return form;
}

export async function init(box) {
  const { admins } = await adminApi.team();
  const formBox = el('div');
  const reload = () => { setDirty(false); dispatchEvent(new Event('adm:reload')); };
  const close = () => { setDirty(false); clearError(); formBox.replaceChildren(); };
  const open = (form) => {
    form.lastChild.append(button('Cancel', 'btn--outline', close));
    formBox.replaceChildren(form);
    form.scrollIntoView({ block: 'center' });
    form.querySelector('input').focus();
  };
  const reset = (a) => open(passwordForm(`Temporary password for ${a.email}`, false, async (btn, _e, pass) => {
    if (await run(btn, () => adminApi.resetAdmin(a.email, pass), 'Temporary password set.')) reload();
  }));

  box.replaceChildren(el('div', { class: 'adm-stack' },
    el('div', { class: 'adm-head' }, el('h1', { text: 'Manage admins' }),
      button('+ Add an admin', 'btn--primary', () => open(passwordForm('New admin', true, async (btn, email, pass) => {
        if (await run(btn, () => adminApi.addAdmin(email, pass), 'Admin added.')) reload();
      })))),
    el('p', { class: 'muted', text: 'Only the people below can open this portal. They can do everything except this page and Coupons.' }),
    formBox,
    ...admins.map((a) => el('article', { class: 'card adm-head' },
      el('div', { class: 'adm-stack', style: 'gap:6px;min-width:0' },
        el('strong', { text: a.email, style: 'overflow-wrap:anywhere' }),
        el('div', { class: 'adm-row' }, a.role === 'owner' && el('span', { class: 'pill pill--info', text: 'Head admin' }),
          el('span', { class: STATUS[a.status][0], text: STATUS[a.status][1] })),
        el('span', { class: 'small muted', text: `Added ${formatDate(a.created_at)}` })),
      a.role !== 'owner' && el('div', { class: 'adm-row' },
        button(a.status === 'no_password' ? 'Set a password' : 'New temporary password', 'btn--outline', () => reset(a)),
        button('Remove', 'btn--danger', async (e) => {
          if (!confirm(`Remove ${a.email}? They are logged out and can no longer open the portal.`)) return;
          if (await run(e.currentTarget, () => adminApi.removeAdmin(a.email), 'Admin removed.')) reload();
        }, { 'aria-label': `Remove ${a.email}` })))),
    el('p', { class: 'muted small', text: 'Passwords are stored scrambled, so nobody can read them, not even you. If someone forgets theirs, give them a new temporary password here.' })));
}
