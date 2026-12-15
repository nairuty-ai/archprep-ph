/* js/app/content/lock.mjs — the public half of the cheat sheet. Locked cards
 * keep only title, tag and fact count. Mirrors cheat_sheet_public() (0028). */
export const CHEAT_PRODUCT = 'ale-cheat-sheet';
export const CHEAT_PRICE = 13;
export const FREE_TAGS = Object.freeze(['X', 'A']);

const factCount = (c) => c.facts ?? (c.type === 'compare' ? c.left.items.length + c.right.items.length : c.rows.length);

export function lockSheet(sheet) {
  return {
    ...sheet,
    recap: [],
    cards: sheet.cards.map((c) => (FREE_TAGS.includes(c.tag) ? c
      : { tag: c.tag, title: c.title, locked: true, facts: factCount(c) })),
  };
}
