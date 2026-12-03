/* js/admin/login.js — admin sign-in, forgotten password, choosing a password.
 * Separate from the student site: email + password, its own session. */
import { el, supabase, setBusy } from '../app/core.js';
import { adminApi } from './api.js';
import { field, input, run, clearError, setDirty } from './util.js';

const MIN = 10;

const page = (main, ...kids) => main.replaceChildren(el('div', { class: 'card card--lg adm-form adm-login' }, ...kids));
const submit = (text) => el('button', { class: 'btn btn--primary btn--block', text, attrs: { type: 'submit' } });
export const passwordBox = (autocomplete) => input('', { type: 'password', autocomplete, maxlength: 72 });

/** A "Show passwords" box for the given inputs. */
export function showToggle(...nodes) {
  const box = el('input', { attrs: { type: 'checkbox' }, style: 'width:20px;height:20px' });
  box.addEventListener('change', () => { for (const n of nodes) n.type = box.checked ? 'text' : 'password'; });
  return el('label', { class: 'adm-row', style: 'font-size:15px;cursor:pointer;min-height:32px' }, box, nodes.length > 1 ? 'Show passwords' : 'Show password');
}

/** Resolves once someone has signed in. */
export function signIn(main, note) {
  return new Promise((done) => {
    const email = input('', { type: 'email', autocomplete: 'username', inputmode: 'email' });
    const pass = passwordBox('current-password');
    const error = el('div', { class: 'field-error', attrs: { role: 'alert' } });
    const info = el('div', { class: 'small', attrs: { role: 'status' } });
    const btn = submit('Log in');
    const form = el('form', { class: 'adm-form', attrs: { novalidate: true } },
      field('Email', email), field('Password', pass), showToggle(pass), error, btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.textContent = info.textContent = '';
      if (!email.value.trim() || !pass.value) { error.textContent = 'Enter your email and password.'; return; }
      setBusy(btn, true);
      const { error: err } = await supabase.auth.signInWithPassword({ email: email.value.trim().toLowerCase(), password: pass.value });
      setBusy(btn, false);
      if (!err) { done(); return; }
      error.textContent = err.status === 429 ? 'Too many tries. Wait a few minutes and try again.'
        : err.status === 400 ? 'Wrong email or password.' : 'You seem to be offline. Check your connection and try again.';
    });
    const forgot = el('button', { class: 'btn btn--ghost', text: 'Forgot your password?', attrs: { type: 'button' }, style: 'align-self:flex-start' });
    forgot.addEventListener('click', async () => {
      error.textContent = '';
      const to = email.value.trim().toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(to)) { error.textContent = 'Type your email above first, then press this again.'; email.focus(); return; }
      setBusy(forgot, true);
      const { error: err } = await supabase.auth.resetPasswordForEmail(to, { redirectTo: `${location.origin}/admin` });
      setBusy(forgot, false);
      if (err) { error.textContent = err.status === 429 ? 'Too many emails requested. Try again in an hour, or ask the head admin for a new password.' : 'The email could not be sent. Ask the head admin for a new password.'; return; }
      info.textContent = 'If this email has an account, a link to choose a new password is on its way. You can also ask the head admin for a new temporary password.';
    });
    page(main, el('h1', { text: 'Admin login' }),
      note && el('div', { class: 'banner banner--info', text: note }),
      form, forgot, info,
      el('p', { class: 'small muted' }, 'For ArkiPrep staff. Students log in ', el('a', { href: 'login.html', text: 'here' }), '.'));
    email.focus();
  });
}

/** New password twice. Returns a check that yields the password or null. */
function newPassword() {
  const a = passwordBox('new-password');
  const b = passwordBox('new-password');
  const error = el('div', { class: 'field-error', attrs: { role: 'alert' } });
  const value = () => {
    error.textContent = a.value.length < MIN ? `Use at least ${MIN} characters.` : a.value !== b.value ? 'The two new passwords are not the same.' : '';
    return error.textContent ? null : a.value;
  };
  return { a, b, error, value, nodes: [field('New password', a, `At least ${MIN} characters. A short sentence is easy to remember.`), field('New password again', b)] };
}

/** Came from the "forgot password" email. */
export function recover(main) {
  return new Promise((done) => {
    const n = newPassword();
    const btn = submit('Save new password');
    const form = el('form', { class: 'adm-form', attrs: { novalidate: true } }, ...n.nodes, showToggle(n.a, n.b), n.error, btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const password = n.value();
      if (!password) return;
      setBusy(btn, true);
      const { error } = await supabase.auth.updateUser({ password });
      setBusy(btn, false);
      if (error) { n.error.textContent = /different/i.test(error.message) ? 'Use a password you have not used before.' : 'That did not work. Ask for a new link and try again.'; return; }
      await supabase.auth.signOut({ scope: 'local' });
      done();
    });
    page(main, el('h1', { text: 'Choose a new password' }), form);
  });
}

/** First login (temporary password) or the "Change password" screen. */
export function changeForm(done, first) {
  const cur = passwordBox('current-password');
  const n = newPassword();
  const btn = submit('Save new password');
  const form = el('form', { class: 'adm-form', attrs: { novalidate: true } },
    field(first ? 'Temporary password' : 'Current password', cur), ...n.nodes, showToggle(cur, n.a, n.b), n.error, btn);
  form.addEventListener('input', () => setDirty(!first));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError();
    const next = n.value();
    if (!next) return;
    const ok = await run(btn, async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const out = await adminApi.changePassword(cur.value, next);
      // Supabase ends every session when a password changes, this one included.
      await supabase.auth.signInWithPassword({ email: session.user.email, password: next });
      return out;
    }, 'Password changed.');
    if (ok) { setDirty(false); done(); }
  });
  return form;
}

export function firstPassword(main) {
  return new Promise((done) => {
    page(main, el('h1', { text: 'Choose your own password' }),
      el('p', { text: 'You logged in with a temporary password. Choose one only you know to open the portal.' }), changeForm(done, true));
  });
}
