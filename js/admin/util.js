/* js/admin/util.js — small building blocks shared by the admin screens. */
import { el, setBusy, toast } from '../app/core.js';

export const TYPES = {
  material: { label: 'Reviewer', hint: 'An HTML file students read online.', price: 49 },
  quiz: { label: 'Quiz pack', hint: 'Practice questions for one subject.', price: 19, minutes: 60 },
  mock: { label: 'Full mock board', hint: 'One timed exam across all subjects.', price: 49, minutes: 300 },
  free: { label: 'Free quiz', hint: 'Free questions so people can try the site.', price: 0, minutes: 0 },
};

let dirty = false;
export const setDirty = (v) => { dirty = v; };
export const isDirty = () => dirty;
window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

/** Run a save from a button: spinner, success message, readable error. */
export async function run(btn, fn, done) {
  setBusy(btn, true);
  try {
    const out = await fn();
    if (done) toast(done);
    return out;
  } catch (err) {
    showError(err);
    return null;
  } finally { setBusy(btn, false); }
}

export function showError(err) {
  document.querySelector('.adm-alert')?.remove();
  const box = el('div', { class: 'banner banner--danger adm-alert', attrs: { role: 'alert', tabindex: '-1' }, style: 'margin-bottom:16px' },
    el('strong', { text: err.message || 'Something went wrong. Please try again.' }),
    err.reason === 'auth_required' && el('span', {}, ' ', el('a', { href: 'admin', text: 'Log in again', on: { click: () => { dirty = false; } } })));
  document.getElementById('main').prepend(box);
  box.focus();
  box.scrollIntoView({ block: 'center' });
}
export const clearError = () => document.querySelector('.adm-alert')?.remove();

export function field(label, input, hint) {
  input.id ||= 'f' + Math.random().toString(36).slice(2);
  return el('div', { class: 'field' }, el('label', { text: label, attrs: { for: input.id } }), input,
    hint && el('span', { class: 'hint', text: hint }));
}

export function input(value = '', attrs = {}) {
  const node = el('input', { class: 'input input--soft', attrs: { type: 'text', autocomplete: 'off', ...attrs } });
  node.value = value ?? '';
  return node;
}
export function area(value = '', attrs = {}) {
  const node = el('textarea', { class: 'input input--soft', attrs });
  node.value = value ?? '';
  return node;
}
export function select(options, value) {
  const node = el('select', { class: 'input input--soft' },
    ...options.map(([v, t]) => el('option', { text: t, attrs: { value: v } })));
  node.value = value;
  return node;
}
export const button = (text, cls, onClick, attrs = {}) =>
  el('button', { class: `btn ${cls} btn--sm`, text, attrs: { type: 'button', ...attrs }, on: { click: onClick } });

/** The website is a static page on live data, so changes show on its next load. */
export const STATUS = {
  published: ['pill pill--success', 'On the website'],
  unpublished: ['pill pill--warn', 'Hidden'],
  draft: ['pill pill--muted', 'Draft, not on the website'],
};
export const statusPill = (s) => el('span', { class: STATUS[s][0], text: STATUS[s][1] });
