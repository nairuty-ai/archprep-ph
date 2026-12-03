/* Admin → Coupons. Head admin only; the server checks that on every call. */
import { el, formatDate } from '../app/core.js';
import { adminApi } from './api.js';
import { area, button, clearError, field, input, run, setDirty } from './util.js';

const STATUS = {
  on: ['pill pill--success', 'Working'],
  off: ['pill pill--muted', 'Switched off'],
  ended: ['pill pill--warn', 'Ended'],
  used_up: ['pill pill--warn', 'All uses taken'],
};
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomCode = () => 'AP-' + [...crypto.getRandomValues(new Uint8Array(8))].map((n) => LETTERS[n % LETTERS.length]).join('');
const day = (d) => formatDate(`${d}T12:00:00+08:00`);

function couponForm(c, save, cancel) {
  const code = input(c?.code ?? '', { maxlength: 32, autocapitalize: 'characters', spellcheck: 'false', placeholder: 'For example ALE2027' });
  code.disabled = !!c;
  code.style.textTransform = 'uppercase';
  const percent = input(c?.percent ?? '', { type: 'number', min: 1, max: 100, step: 1, inputmode: 'numeric' });
  const limit = input(c?.usage_limit ?? '', { type: 'number', min: 1, step: 1, inputmode: 'numeric' });
  const until = input(c?.expires_on ?? '', { type: 'date' });
  const emails = area((c?.emails ?? []).join('\n'), { rows: 3, placeholder: 'name@gmail.com' });
  const warn = el('div', { class: 'banner banner--warn', text: 'This code makes courses free. Anyone who gets it can use it, so add a limit or your own emails above.' });
  const listed = () => emails.value.split(/[\s,;]+/).filter(Boolean);
  const check = () => { warn.hidden = !(Number(percent.value) === 100 && !limit.value && !listed().length); };
  check();
  const btn = el('button', { class: 'btn btn--primary btn--sm', text: c ? 'Save changes' : 'Create coupon', attrs: { type: 'submit' } });
  const form = el('form', { class: 'card adm-form', attrs: { novalidate: true } },
    el('h2', { text: c ? `Change ${c.code}` : 'New coupon' }),
    field('Coupon code', code, c ? 'The code itself cannot be changed. Make a new one instead.' : 'Letters, numbers, - and _, at least 3. Capital or small letters both work for students.'),
    !c && el('div', {}, button('Make a hard-to-guess code', 'btn--outline', () => { code.value = randomCode(); setDirty(true); })),
    field('Discount in %', percent, '1 to 100. With 100 the course is free.'),
    field('How many times it can be used (optional)', limit, 'Each course someone buys with it counts as one use. Leave empty for no limit.'),
    field('Last day it works (optional)', until, 'Philippine time. Leave empty if it should not end.'),
    field('Only for these emails (optional)', emails, 'One per line. Leave empty so anyone with the code can use it.'),
    warn,
    el('div', { class: 'adm-row' }, btn, button('Cancel', 'btn--outline', cancel)));
  form.addEventListener('input', () => { setDirty(true); check(); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    clearError();
    save(btn, { code: code.value.trim(), percent: percent.value.trim(), usage_limit: limit.value.trim(), expires_on: until.value, emails: listed() });
  });
  return form;
}

export async function init(box) {
  const { coupons } = await adminApi.coupons();
  const formBox = el('div');
  const reload = () => { setDirty(false); dispatchEvent(new Event('adm:reload')); };
  const open = (c) => {
    clearError();
    formBox.replaceChildren(couponForm(c, async (btn, data) => {
      if (await run(btn, () => adminApi.saveCoupon(c?.id ?? null, data), c ? 'Coupon saved.' : 'Coupon created.')) reload();
    }, () => { setDirty(false); clearError(); formBox.replaceChildren(); }));
    formBox.scrollIntoView({ block: 'start' });
    formBox.querySelector('input:not(:disabled)').focus();
  };

  const row = (c) => {
    const facts = [
      c.usage_limit ? `Used ${c.used} of ${c.usage_limit} times` : `Used ${c.used} time${c.used === 1 ? '' : 's'}, no limit`,
      c.expires_on ? `Last day ${day(c.expires_on)}` : 'No end date',
      c.emails.length ? `Only for ${c.emails.join(', ')}` : 'Anyone with the code',
    ];
    return el('article', { class: 'card adm-head' },
      el('div', { class: 'adm-stack', style: 'gap:6px;min-width:0' },
        el('strong', { class: 'mono', text: c.code, style: 'font-size:18px;overflow-wrap:anywhere' }),
        el('div', { class: 'adm-row' },
          el('span', { class: 'pill pill--info', text: c.percent ? `${c.percent}% off` : `₱${c.fixed} off` }),
          el('span', { class: STATUS[c.status][0], text: STATUS[c.status][1] })),
        el('span', { class: 'small muted', text: facts.join(' · '), style: 'overflow-wrap:anywhere' })),
      el('div', { class: 'adm-row' },
        button('Change', 'btn--outline', () => open(c), { 'aria-label': `Change ${c.code}` }),
        button(c.active ? 'Switch off' : 'Switch on', 'btn--outline', async (e) => {
          if (await run(e.currentTarget, () => adminApi.couponActive(c.id, !c.active), c.active ? 'Coupon switched off.' : 'Coupon switched on.')) reload();
        }, { 'aria-label': `${c.active ? 'Switch off' : 'Switch on'} ${c.code}` }),
        c.deletable && button('Delete', 'btn--danger', async (e) => {
          if (!confirm(`Delete ${c.code}? This cannot be undone.`)) return;
          if (await run(e.currentTarget, () => adminApi.deleteCoupon(c.id), 'Coupon deleted.')) reload();
        }, { 'aria-label': `Delete ${c.code}` })));
  };

  box.replaceChildren(el('div', { class: 'adm-stack' },
    el('div', { class: 'adm-head' }, el('h1', { text: 'Coupons' }), button('+ New coupon', 'btn--primary', () => open(null))),
    el('p', { class: 'muted', text: 'Students type the code on a course page. A 100% code unlocks the course at once. Only you, the head admin, can see this page.' }),
    formBox,
    ...(coupons.length ? coupons.map(row) : [el('div', { class: 'card', text: 'No coupons yet.' })])));
}
