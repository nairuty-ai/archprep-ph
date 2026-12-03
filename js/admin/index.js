/* js/admin/index.js — admin portal: login check, navigation, screens. */
import { el, $, supabase } from '../app/core.js';
import { adminApi } from './api.js';
import { button, clearError, isDirty, setDirty, showError } from './util.js';

const SCREENS = [
  ['home', 'Home', () => import('./home.js')],
  ['courses', 'Courses', () => import('./courses.js')],
  ['website', 'Website', () => import('./website.js')],
  ['students', 'Students', () => import('./students.js')],
  ['guide', 'ALE guide', () => import('./guide.js')],
  ['code', null, () => import('./content.js')], // advanced editor, linked from ALE guide
];
const main = $('#main');
const nav = $('#adm-nav');

/** #courses, #courses/new/quiz, #courses/ID, #courses/ID/questions */
async function route() {
  clearError();
  const [screen, ...args] = location.hash.replace(/^#/, '').split('/').filter(Boolean);
  const found = SCREENS.find(([id]) => id === screen) ?? SCREENS[0];
  for (const a of nav.children) a.toggleAttribute('aria-current', false);
  nav.querySelector(`[data-id="${found[0]}"]`)?.setAttribute('aria-current', 'page');
  const box = el('div', {}, el('p', { class: 'muted', text: 'Loading…' }));
  main.replaceChildren(box);
  window.scrollTo(0, 0);
  try {
    const mod = await found[2]();
    await mod.init(box, args);
  } catch (err) {
    if (!main.contains(box)) return;
    box.replaceChildren(button('Try again', 'btn--secondary', route));
    showError(err);
  }
}

let last = location.hash;
window.addEventListener('hashchange', () => {
  if (location.hash === last) return;
  if (isDirty() && !confirm('You have changes that are not saved. Leave without saving?')) {
    history.replaceState(null, '', last || '#home');
    return;
  }
  setDirty(false);
  last = location.hash;
  route();
});

window.addEventListener('adm:reload', route);

async function start() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) {
    sessionStorage.setItem('login_redirect', 'admin.html');
    location.replace('login.html?next=admin.html');
    return;
  }
  $('#logout').hidden = false;
  $('#logout').addEventListener('click', async () => {
    if (isDirty() && !confirm('You have changes that are not saved. Log out anyway?')) return;
    setDirty(false);
    sessionStorage.clear();
    await supabase.auth.signOut();
    location.href = 'index.html';
  });
  try {
    await adminApi.me();
  } catch (err) {
    if (err.reason === 'not_admin') {
      main.replaceChildren(el('div', { class: 'card adm-stack' },
        el('h1', { text: 'This page is for ArkiPrep admins' }),
        el('p', { text: `You are logged in as ${session.user.email}, which is not an admin account.` }),
        el('a', { href: 'index.html', text: 'Go to the website' })));
    } else {
      main.replaceChildren(button('Try again', 'btn--secondary', () => location.reload()));
      showError(err);
    }
    return;
  }
  nav.replaceChildren(...SCREENS.filter(([, label]) => label).map(([id, label]) => el('a', { href: `#${id}`, text: label, attrs: { 'data-id': id } })));
  nav.hidden = false;
  route();
}
start();
