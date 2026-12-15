/* _shared/watermark.mjs — turn one stored reviewer page into the document one
 * student receives. Pure, so Node tests can load it.
 *
 * Visible: name / email / copy ID, small and light, at positions that look
 * random but follow from copy ID + page, so a leaked page can be matched.
 * Hidden: the copy ID as zero-width characters inside the text.
 * The document has no scripts and a CSP that forbids them.
 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Small seeded generator (mulberry32 over an FNV-1a hash). */
function seeded(text) {
  let a = 2166136261;
  for (const ch of text) a = Math.imul(a ^ ch.charCodeAt(0), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ZERO = '‌', ONE = '‍', MARK = '⁠';

export function hiddenMark(copyId) {
  const bits = parseInt(copyId.replace(/^AP-|-/g, ''), 16).toString(2).padStart(32, '0');
  return MARK + [...bits].map((b) => (b === '1' ? ONE : ZERO)).join('') + MARK;
}

/** Copy ID hidden in pasted text, or null. */
export function findHiddenMark(text) {
  const m = /⁠([‌‍]{32})⁠/.exec(String(text ?? ''));
  if (!m) return null;
  const hex = parseInt([...m[1]].map((c) => (c === ONE ? '1' : '0')).join(''), 2).toString(16).toUpperCase().padStart(8, '0');
  return `AP-${hex.slice(0, 4)}-${hex.slice(4)}`;
}

export function marks({ w, h, n, name, email, copy_id: id }) {
  const rand = seeded(`${id}:${n}`);
  const k = w / 1920;
  const rows = Math.max(1, Math.min(60, Math.round(h / (w * 0.28))));
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < 2; c++) {
      const x = (c + 0.06 + rand() * 0.38) * (w / 2);
      const y = (r + 0.12 + rand() * 0.55) * (h / rows);
      const turn = Math.round(rand() * 36 - 18);
      out.push(`<div style="left:${Math.round(x)}px;top:${Math.round(y)}px;transform:rotate(${turn}deg)">`
        + `<b style="font-size:${Math.round(28 * k)}px">${esc(name)}</b>`
        + `<span style="font-size:${Math.round(23 * k)}px">${esc(email)}</span>`
        + `<span style="font-size:${Math.round(18 * k)}px">© ArkiPrep · ${esc(id)}</span></div>`);
    }
  }
  return out.join('');
}

export function pageDocument(p) {
  const mark = hiddenMark(p.copy_id);
  const html = String(p.html).replace(/<\/(p|h1|h2|h3|td|li)>/gi, (end) => mark + end);
  const css = String(p.css).replace(/<\/?style/gi, '');
  const tag = `ap${hiddenMark(p.copy_id).length}${p.n}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com; form-action 'none'; base-uri 'none'">`
    + `<style>${css}</style><style>`
    + `html,body{margin:0!important;padding:0!important;width:${p.w}px!important;height:${p.h}px!important;overflow:hidden!important;background:#fff!important;position:static!important}`
    + `*{-webkit-user-select:none!important;user-select:none!important}`
    + `.ap-page{position:relative;width:${p.w}px;min-height:${p.h}px}`
    + `.${tag}{position:absolute!important;inset:0!important;overflow:hidden!important;pointer-events:none!important;z-index:2147483647!important;opacity:1!important;display:block!important}`
    + `.${tag}>div{position:absolute;white-space:nowrap;line-height:1.25;color:rgba(128,128,128,.3);font-family:Arial,sans-serif}`
    + `.${tag}>div>*{display:block;color:inherit}`
    + `@media print{html,body{display:none!important}}`
    + `</style></head><body><div class="ap-page">${html}</div><div class="${tag}" aria-hidden="true">${marks(p)}</div></body></html>`;
}
