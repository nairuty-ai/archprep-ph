/* js/admin/index.js — admin portal: login check, navigation, screens. */
import { el, $, supabase } from '../app/core.js';
import { adminApi } from './api.js';
import { firstPassword, recover, signIn } from './login.js';
import { button, clearError, isDirty, setDirty, showError } from './util.js';

const SCREENS = [
  ['home', 'Home', () => import('./home.js')],
  ['courses', 'Courses', () => import('./courses.js')],
  ['website', 'Website', () => import('./website.js')],
  ['students', 'Students', () => import('./students.js')],
  ['guide', 'ALE guide', () => import('./guide.js')],
  ['coupons', 'Coupons', () => import('./coupons.js'), true], // head admin only
  ['team', 'Manage admins', () => import('./team.js'), true], // head admin only
  ['account', 'Change password', () => import('./account.js')],
  ['code', null, () => import('./content.js')], // advanced editor, linked from ALE guide
];
const main = $('#main');
let owner = false;
const nav = $('#adm-nav');

/** #courses, #courses/new/quiz, #courses/ID, #courses/ID/questions */
async function route() {
  clearError();
  const [screen, ...args] = location.hash.replace(/^#/, '').split('/').filter(Boolean);
  const found = SCREENS.find(([id, , , ownerOnly]) => id === screen && (owner || !ownerOnly)) ?? SCREENS[0];
  for (const a of nav.children) a.toggleAttribute('aria-current', false);
  nav.querySelector(`[data-id="${found[0]}"]`)?.setAttribute('aria-current', 'page');
  const box = el('div', {}, el('p', { class: 'muted', text: 'Loading…' }));
  main.replaceChildren(box);
  window.scrollTo(0, 0);
  try {
    const mod = await found[2]();
    await mod.init(box, args, { owner });
  } catch (err) {
    if (!main.contains(box)) return;
    box.replaceChildren(button('Try again', 'btn--secondary', route));
    showError(err);
  }
}

let last = location.hash;
window.addEventListener('hashchange', () => {
  if (location.hash === last || nav.hidden) return;
  if (isDirty() && !confirm('You have changes that are not saved. Leave without saving?')) {
    history.replaceState(null, '', last || '#home');
    return;
  }
  setDirty(false);
  last = location.hash;
  route();
});

window.addEventListener('adm:reload', route);

$('#logout').addEventListener('click', async () => {
  if (isDirty() && !confirm('You have changes that are not saved. Log out anyway?')) return;
  setDirty(false);
  await supabase.auth.signOut({ scope: 'local' });
  location.replace('admin');
});

async function start() {
  let note = null;
  if (window.ADMIN_RECOVERY) {
    const { data: { session } } = await supabase.auth.getSession();
    history.replaceState(null, '', location.pathname);
    if (session) {
      await recover(main);
      note = 'Password changed. Log in with the new one.';
    } else note = 'That link has expired. Ask for a new one below.';
  }
  for (;;) {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) await signIn(main, note);
    note = null;
    let me;
    try {
      me = await adminApi.me();
      if (me.must_change) {
        await firstPassword(main);
        me = await adminApi.me();
      }
    } catch (err) {
      if (err.reason === 'not_admin' || err.reason === 'auth_required') {
        await supabase.auth.signOut({ scope: 'local' });
        note = err.reason === 'not_admin' ? 'This email is not an admin account, or has no admin password yet. Ask the head admin to add you.' : 'Your session ended. Log in again.';
        continue;
      }
      main.replaceChildren(button('Try again', 'btn--secondary', () => location.reload()));
      showError(err);
      return;
    }
    owner = me.role === 'owner';
    break;
  }
  clearError();
  $('#logout').hidden = false;
  nav.replaceChildren(...SCREENS.filter(([, label, , ownerOnly]) => label && (owner || !ownerOnly))
    .map(([id, label]) => el('a', { href: `#${id}`, text: label, attrs: { 'data-id': id } })));
  nav.hidden = false;
  route();
}
start();
