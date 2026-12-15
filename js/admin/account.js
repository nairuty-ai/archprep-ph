/* Admin → Change password. */
import { el } from '../app/core.js';
import { changeForm } from './login.js';

export async function init(box) {
  const draw = () => box.replaceChildren(el('div', { class: 'adm-stack' }, el('h1', { text: 'Change password' }),
    el('div', { class: 'card', style: 'max-width:480px' }, changeForm(draw, false)),
    el('p', { class: 'muted small', text: 'Changing it logs you out on your other devices. Keep it in a password manager: nobody, including the head admin, can look it up.' })));
  draw();
}
