/* js/admin/material.mjs — read a reviewer HTML file in the browser: strip
 * everything that could run, split it into pages, measure each one. The file
 * is never executed: it is parsed as an inert document, and measured inside a
 * sandboxed frame without scripts. */

const DROP = 'script,iframe,object,embed,form,base,meta,link,noscript,frame,frameset,applet,template,audio,video';

function clean(root) {
  for (const n of root.querySelectorAll(DROP)) n.remove();
  for (const n of [root, ...root.querySelectorAll('*')]) {
    for (const a of [...n.attributes ?? []]) {
      const name = a.name.toLowerCase();
      const value = a.value.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();
      const link = ['href', 'src', 'xlink:href', 'srcset', 'action', 'formaction', 'poster', 'background'].includes(name);
      if (name.startsWith('on') || name === 'srcdoc'
          || (link && !value.startsWith('#') && !/^data:image\/(png|jpe?g|gif|webp|svg\+xml)/.test(value))) n.removeAttribute(a.name);
    }
  }
}

/** Find the pages: slides, marked pages, sections, or split at headings. */
function split(doc) {
  const pick = (sel) => [...doc.querySelectorAll(sel)].filter((n) => !n.parentElement.closest(sel));
  for (const sel of ['.page', '.sl', '.slide', 'section']) {
    const found = pick(sel);
    if (found.length > 1) return found;
  }
  const kids = [...doc.body.childNodes];
  const heading = ['H1', 'H2'].find((t) => kids.filter((k) => k.nodeName === t).length > 1);
  if (!heading) return [doc.body];
  const out = [];
  for (const k of kids) {
    if (k.nodeName === heading || !out.length) out.push(doc.createElement('div'));
    out.at(-1).append(k);
  }
  return out.filter((d) => d.textContent.trim() || d.querySelector('img,svg'));
}

/** Slide titles and notes some exports keep in a script: var M=[{title,notes}]. */
function slideInfo(doc) {
  for (const s of doc.querySelectorAll('script')) {
    const text = s.textContent;
    const start = /\bM\s*=\s*\[/.exec(text);
    if (!start) continue;
    const from = start.index + start[0].length - 1;
    // Try each "}]" until the list parses.
    for (let end = text.indexOf('}]', from); end !== -1; end = text.indexOf('}]', end + 1)) {
      try {
        const list = JSON.parse(text.slice(from, end + 2));
        if (Array.isArray(list)) return list;
      } catch { /* not the end yet */ }
    }
  }
  return [];
}

export const RESET = 'html,body{margin:0!important;padding:0!important;overflow:visible!important;height:auto!important;width:auto!important;position:static!important;background:#fff!important}.ap-page{position:relative}';

async function measure(css, pages) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:900px;height:800px;visibility:hidden';
  document.body.append(frame);
  try {
    await new Promise((ok) => {
      frame.onload = ok;
      frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com"><style>${css}</style><style>${RESET}</style><body></body>`;
    });
    const d = frame.contentDocument;
    await Promise.race([d.fonts.ready, new Promise((ok) => setTimeout(ok, 4000))]);
    for (const p of pages) {
      const box = d.createElement('div');
      box.className = 'ap-page';
      box.style.width = '900px';
      box.innerHTML = p.html;
      d.body.replaceChildren(box);
      await Promise.all([...d.images].map((i) => i.decode().catch(() => {})));
      let w = 900;
      let h = box.scrollHeight;
      for (const n of [box.firstElementChild, box.firstElementChild?.firstElementChild]) {
        if (!n) continue;
        w = Math.max(w, n.offsetWidth || 0);
        h = Math.max(h, n.offsetHeight || 0);
      }
      p.w = Math.min(6000, Math.ceil(w));
      p.h = Math.min(60000, Math.max(100, Math.ceil(h)));
    }
  } finally { frame.remove(); }
}

/** @returns {Promise<{css: string, pages: {n,title,html,notes,w,h}[]}>} */
export async function readMaterial(file) {
  if (!/\.html?$/i.test(file.name)) throw new Error('Choose an HTML file. Its name ends in .html');
  if (file.size > 15 * 1024 * 1024) throw new Error('That file is larger than 15 MB. Use smaller pictures.');
  const doc = new DOMParser().parseFromString(await file.text(), 'text/html');
  const info = slideInfo(doc);
  const fonts = [...doc.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute('href') ?? '')
    .filter((h) => /^https:\/\/fonts\.googleapis\.com\/[^"'()\\\s]+$/.test(h));
  const css = fonts.map((h) => `@import url("${h}");`).join('')
    + [...doc.querySelectorAll('style')].map((s) => s.textContent).join('\n').replace(/<\/?style/gi, '');
  clean(doc.body);
  for (const s of doc.querySelectorAll('body style')) s.remove();
  const pages = split(doc).map((node, i) => {
    node.removeAttribute('hidden');
    const title = info[i]?.title ?? node.querySelector('h1,h2,h3')?.textContent ?? '';
    return { n: i + 1, title: title.replace(/\s+/g, ' ').trim().slice(0, 200), notes: String(info[i]?.notes ?? ''),
             html: (node === doc.body ? node.innerHTML : node.outerHTML).trim() };
  });
  if (!pages.length || !pages[0].html) throw new Error('No pages were found in that file.');
  await measure(css, pages);
  return { css, pages };
}

/** A page with a sample mark, for the preview before upload. */
export function previewDoc(css, p) {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com"><style>${css}</style><style>${RESET}.ap-page{width:${p.w}px;min-height:${p.h}px}.ap-mark{position:absolute;z-index:99;color:rgba(128,128,128,.3);font:${Math.round(p.w / 70)}px/1.25 Arial}</style><body><div class="ap-page">${p.html}${[[12, 22], [58, 35], [20, 68], [66, 76]].map(([x, y]) => `<div class="ap-mark" style="left:${x}%;top:${y}%"><b>Student Name</b><br>student@email.com<br>© ArkiPrep · AP-0000-0000</div>`).join('')}</div></body>`;
}
