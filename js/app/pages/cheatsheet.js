/* ALE cheat sheet (/ale-guide/cheat-sheet). Rendered by the Worker with the
 * ?f= filter already applied; this makes the chips live, keeps the filter in
 * the URL so it can be shared, and opens the locked half for owners. */

import { $, $$ } from '../core.js';
import { supabase } from '../core.js';
import { mountShell } from '../shell.js';
import { cardHtml, recapHtml } from '../content/render.mjs';

const shell = mountShell({});

const FILTERS = ['all', 'A', 'B', 'C', 'X'];
const chips = $$('[data-f]');
let cards = $$('.cs-card');
const tail = $('[data-tail]');
const count = $('[data-cs-count]');

function apply(f, updateUrl) {
  if (!FILTERS.includes(f)) f = 'all';
  let shown = 0;
  let facts = 0;
  for (const card of cards) {
    const on = f === 'all' || card.dataset.tag === f;
    card.hidden = !on;
    if (on) { shown += 1; facts += Number(card.dataset.facts) || 0; }
  }
  for (const chip of chips) chip.setAttribute('aria-pressed', String(chip.dataset.f === f));
  if (tail) tail.hidden = !(f === 'all' || f === 'X');
  if (count) count.textContent = `${shown} card${shown === 1 ? '' : 's'} · ${facts} fact${facts === 1 ? '' : 's'}`;
  if (updateUrl) {
    const url = new URL(location.href);
    if (f === 'all') url.searchParams.delete('f');
    else url.searchParams.set('f', f);
    history.replaceState(null, '', url);
  }
}

for (const chip of chips) chip.addEventListener('click', () => apply(chip.dataset.f, true));

// The server already applied ?f=; this only matters for a cached copy.
apply(new URLSearchParams(location.search).get('f') || 'all', false);

// View only: no copying out of the sheet (printing is blanked in content.css).
for (const type of ['copy', 'cut', 'contextmenu', 'dragstart']) {
  $('.cs-body').addEventListener(type, (e) => e.preventDefault());
}

// Owners get the full sheet from the database, which checks their access.
const { user } = await shell;
if (user && $('[data-unlock]')) {
  const { data } = await supabase.rpc('cheat_sheet_full');
  if (data?.cards) {
    $('.cs-cards').innerHTML = data.cards.map((c) => cardHtml(c, data.tags, false)).join('');
    cards = $$('.cs-card');
    const lockNote = $('[data-recap-lock]');
    if (lockNote) lockNote.outerHTML = recapHtml(data.recap);
    $('[data-unlock]').remove();
    apply(new URLSearchParams(location.search).get('f') || 'all', false);
  }
}
