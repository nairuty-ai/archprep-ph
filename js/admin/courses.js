/* Admin → Courses: list, and one form per course. */
import { el, thumb, peso, formatDate, toast, SUBJECT_LABEL } from '../app/core.js';
import { adminApi } from './api.js';
import { previewDoc, readMaterial } from './material.mjs';
import { TYPES, area, button, clearError, field, input, run, select, setDirty, showError, statusPill } from './util.js';

const go = (hash) => {
  setDirty(false);
  if (location.hash === hash) dispatchEvent(new Event('adm:reload'));
  else location.hash = hash;
};
const subjectName = (s) => (s === 'ALL' ? 'All subjects' : SUBJECT_LABEL[s] ?? `Subject ${s}`);
const isCheat = (c) => c.slug === 'ale-cheat-sheet';

export async function init(box, [id, sub]) {
  if (id === 'new') return form(box, null, TYPES[sub] ? sub : 'material', await adminApi.courses());
  const data = await adminApi.courses();
  if (!id) return list(box, data.courses);
  const course = data.courses.find((c) => c.id === id);
  if (!course) throw new Error('That course no longer exists.');
  if (sub === 'questions' && course.type !== 'material') {
    const mod = await import('./questions.js');
    return mod.init(box, course, data.subjects);
  }
  return form(box, course, course.type, data);
}

// ---------------------------------------------------------------------------
function list(box, courses) {
  const move = async (i, d, btn) => {
    const next = [...courses];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    if (await run(btn, () => adminApi.reorder(next.map((c) => c.id)))) list(box, next);
  };
  box.replaceChildren(
    el('div', { class: 'adm-head' }, el('h1', { text: 'Courses' }), el('a', { class: 'btn btn--primary btn--sm', href: '#home', text: '+ Add a course' })),
    el('p', { class: 'muted', style: 'margin-bottom:16px', text: 'Students see published courses in this order. The first four also show on the home page.' }),
    el('div', { class: 'adm-stack' }, ...courses.map((c, i) => el('article', { class: 'adm-course' },
      thumb(c),
      el('div', { class: 'adm-stack', style: 'gap:6px' },
        el('h3', { text: c.title }),
        el('div', { class: 'small muted', text: [isCheat(c) ? 'Cheat sheet' : TYPES[c.type].label, subjectName(c.subject), peso(c.price_php),
          c.type !== 'material' ? `${c.live_questions} question${c.live_questions === 1 ? '' : 's'}${c.draft_questions ? ` + ${c.draft_questions} to check` : ''}`
            : isCheat(c) ? null : (c.has_file ? `File uploaded${c.material_pages ? `, ${c.material_pages} pages` : ''}` : 'no file yet')].filter(Boolean).join(' · ') }),
        el('div', {}, statusPill(c.status))),
      el('div', { class: 'adm-row' },
        el('a', { class: 'btn btn--primary btn--sm', href: `#courses/${c.id}`, text: 'Edit', attrs: { 'aria-label': `Edit ${c.title}` } }),
        c.type !== 'material' && el('a', { class: 'btn btn--outline btn--sm', href: `#courses/${c.id}/questions`, text: 'Questions' }),
        button('↑', 'btn--outline', (e) => move(i, -1, e.currentTarget), { disabled: i === 0, 'aria-label': `Move ${c.title} up` }),
        button('↓', 'btn--outline', (e) => move(i, 1, e.currentTarget), { disabled: i === courses.length - 1, 'aria-label': `Move ${c.title} down` }))))),
    courses.length ? '' : el('p', { text: 'No courses yet.' }));
}

// ---------------------------------------------------------------------------
/** Crop any photo to a 16:9 cover so nobody has to resize images. */
async function makeCover(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('That picture could not be opened. Use a JPG or PNG.'); }
  const W = 1280, H = 720, k = Math.max(W / bmp.width, H / bmp.height);
  const canvas = el('canvas', { attrs: { width: W, height: H } });
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.drawImage(bmp, (W - bmp.width * k) / 2, (H - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
  return new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.86));
}

function form(box, c, type, { subjects }) {
  const t = TYPES[type];
  const exam = type !== 'material';
  const f = {
    title: input(c?.title, { maxlength: 120 }),
    subtitle: input(c?.subtitle, { maxlength: 200 }),
    description: area(c?.description, { maxlength: 5000 }),
    includes: area((c?.includes ?? []).filter((x) => typeof x === 'string').join('\n')),
    price: input(c?.price_php ?? t.price, { type: 'number', min: 1, step: 1, inputmode: 'numeric' }),
    minutes: input(c ? Math.round((c.time_limit_sec ?? 0) / 60) : t.minutes, { type: 'number', min: 0, step: 1, inputmode: 'numeric' }),
    subject: select([...(type === 'free' || c?.subject === 'ALL' ? [['ALL', 'All subjects']] : []), ...subjects.map((s) => [s, subjectName(s)])], c?.subject ?? subjects[0]),
  };
  const body = el('form', { class: 'card adm-form', attrs: { novalidate: true } },
    field('Title', f.title, 'For example: Subject A Reviewer'),
    field('Short line under the title', f.subtitle, 'One sentence. You can leave it empty.'),
    el('div', { class: 'adm-two' },
      type !== 'mock' && field('Subject', f.subject),
      type !== 'free' && field('Price in pesos', f.price, c ? 'A new price applies to new orders only.' : null),
      exam && field('Time limit in minutes', f.minutes, type === 'free' ? 'Type 0 for no time limit.' : null)),
    field('About this course', f.description, 'Leave an empty line between paragraphs.'),
    field('What students will be able to do', f.includes, 'One point per line, up to 12. Shown with check marks.'));
  body.addEventListener('input', () => setDirty(true));

  const data = () => ({
    type, subject: type === 'mock' ? 'ALL' : f.subject.value, title: f.title.value, subtitle: f.subtitle.value,
    description: f.description.value, price_php: f.price.value.trim(), time_limit_min: exam ? (f.minutes.value.trim() || '0') : '0',
    includes: f.includes.value.split('\n').map((x) => x.trim()).filter(Boolean),
  });
  const save = async (btn) => {
    clearError();
    const out = await run(btn, () => adminApi.saveCourse(c?.id ?? null, data()),
      !c ? 'Saved as a draft.' : c.status === 'published' ? 'Saved. The website now shows this.' : 'Saved.');
    if (out) setDirty(false);
    return out;
  };
  const reload = () => go(`#courses/${c.id}`);
  const saveBtn = el('button', { class: 'btn btn--primary', text: c ? 'Save changes' : 'Save and continue', attrs: { type: 'submit' } });
  body.addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = await save(saveBtn);
    if (out && !c) go(`#courses/${out.id}`);
  });

  const parts = [
    el('p', {}, el('a', { href: '#courses', text: '← All courses' })),
    el('div', { class: 'adm-head' }, el('h1', { text: c ? c.title : `New ${t.label.toLowerCase()}` }), c && statusPill(c.status)),
  ];
  let pub = c && publishCard(c, reload, save);
  if (c) parts.push(pub);
  body.append(el('div', { class: 'adm-bar' }, saveBtn, !c && el('span', { class: 'small muted', text: 'Next you add the ' + (exam ? 'questions' : 'reviewer file') + ' and a cover picture.' })));
  if (c && exam) {
    parts.push(el('section', { class: 'card adm-head' },
      el('div', {}, el('h2', { text: 'Questions' }), el('p', { class: 'muted', text: `${c.live_questions} in use${c.draft_questions ? `, ${c.draft_questions} waiting for your check` : ''}` })),
      el('a', { class: 'btn btn--primary btn--sm', href: `#courses/${c.id}/questions`, text: 'Add or edit questions' })));
  }
  if (c) {
    parts.push(mediaCard(c, () => {
      // The first call comes before the page is on screen; nothing to swap yet.
      if (!pub.isConnected) return;
      const fresh = publishCard(c, reload, save);
      pub.replaceWith(fresh);
      pub = fresh;
    }));
  }
  parts.push(body);
  if (c && c.status !== 'published' && !isCheat(c)) {
    parts.push(el('div', {}, button('Delete this course', 'btn--danger', async (e) => {
      if (!confirm(`Delete “${c.title}” for good? This cannot be undone.`)) return;
      if (await run(e.currentTarget, () => adminApi.deleteCourse(c.id), 'Course deleted.')) go('#courses');
    })));
  }
  box.replaceChildren(el('div', { class: 'adm-stack' }, ...parts));
}

function publishCard(c, reload, save) {
  const exam = c.type !== 'material';
  const ready = exam ? c.live_questions > 0 : c.has_file;
  const step = (ok, text) => el('li', {}, el('span', { class: ok ? 'ok' : 'todo', text: ok ? '✓' : '○' }), el('span', { text }));
  if (isCheat(c)) {
    return el('div', { class: 'banner banner--info', text: 'The cheat sheet goes on sale once online payment is ready. Until then the website says “Opening soon”. You can already change its texts and price here.' });
  }
  const live = c.status === 'published';
  const act = button(live ? 'Hide from website' : 'Put on the website', live ? 'btn--outline' : 'btn--primary', async (e) => {
    const btn = e.currentTarget;
    if (live && !confirm(`Hide “${c.title}”? New students will no longer see it. People who already have it keep it.`)) return;
    if (!live && !confirm(`Put “${c.title}” on the website for everyone?`)) return;
    // Unsaved edits go along, so what is published is what is on screen.
    if (!live && !(await save(btn))) return;
    if (await run(btn, () => adminApi.setStatus(c.id, live ? 'unpublished' : 'published'), live ? 'Hidden from the website.' : 'It is on the website now.')) reload();
  }, { disabled: !live && !ready });
  return el('section', { class: 'card adm-stack' },
    el('h2', { text: live ? 'This course is on the website' : 'Before it goes on the website' }),
    !live && el('ul', { class: 'adm-steps' }, step(true, 'Title and price'),
      exam ? step(c.live_questions > 0, 'At least one question') : step(c.has_file, 'Reviewer file uploaded'),
      step(!!c.thumbnail_path, 'Cover picture (nice to have)')),
    el('div', { class: 'adm-row' }, act,
      live && el('a', { class: 'btn btn--outline btn--sm', href: `product.html?slug=${encodeURIComponent(c.slug)}`, text: 'See it on the website ↗', attrs: { target: '_blank', rel: 'noopener' } })));
}

function mediaCard(c, onChange) {
  const picker = (label, accept, work) => {
    const pick = el('input', { attrs: { type: 'file', accept, hidden: true } });
    const btn = button(label, 'btn--outline', () => pick.click());
    pick.addEventListener('change', async () => {
      const file = pick.files[0];
      pick.value = '';
      // Redraw only the cards: a full reload would drop text typed in the form.
      if (file && await run(btn, () => work(file), 'Uploaded.')) refresh();
    });
    return el('span', {}, btn, pick);
  };
  const cover = el('div', { class: 'adm-stack', style: 'gap:10px' });
  const pdf = el('div', { class: 'adm-stack', style: 'gap:10px' });
  const refresh = async () => {
    try {
      const { courses } = await adminApi.courses();
      Object.assign(c, courses.find((x) => x.id === c.id));
      draw();
    } catch (err) { showError(err); }
  };
  function draw() {
    cover.replaceChildren(el('h2', { text: 'Cover picture' }), el('div', { class: 'adm-cover' }, thumb(c)),
      picker(c.thumbnail_path ? 'Replace picture' : 'Choose a picture', 'image/*', async (file) => adminApi.upload(c.id, 'cover', await makeCover(file))),
      el('span', { class: 'small muted', text: 'Any photo works. It is cropped to fit.' }));
    if (c.type === 'material' && !isCheat(c)) {
      drawMaterial(pdf, c, refresh);
    }
    onChange?.();
  }
  draw();
  return el('section', { class: 'card adm-two' }, cover, pdf);
}

/** Reviewer file: choose, look through it, then upload. */
async function drawMaterial(box, c, refresh) {
  const head = el('h2', { text: 'Reviewer file' });
  box.replaceChildren(head, el('p', { class: 'muted', text: 'Loading…' }));
  let info;
  try { info = await adminApi.materialInfo(c.id); } catch (err) { box.replaceChildren(head); showError(err); return; }

  const pick = el('input', { attrs: { type: 'file', accept: '.html,.htm,text/html', hidden: true } });
  const choose = button(info.current ? 'Replace file' : 'Choose an HTML file', 'btn--outline', () => pick.click());
  pick.addEventListener('change', async () => {
    const file = pick.files[0];
    pick.value = '';
    if (!file) return;
    clearError();
    const data = await run(choose, () => readMaterial(file));
    if (data) preview(file, data);
  });

  const free = input(info.free_pages, { type: 'number', min: 0, max: 50, step: 1, inputmode: 'numeric', style: 'max-width:110px' });
  const saveFree = button('Save', 'btn--outline', (e) => run(e.currentTarget, () => adminApi.setMaterial({ course: c.id, free: free.value === '' ? -1 : Number(free.value) }), 'Saved.'));
  const old = info.versions.filter((v) => v.id !== info.current);

  box.replaceChildren(head,
    el('p', { text: info.current ? `✓ Uploaded · ${c.material_pages} pages` : 'Not uploaded yet.' }),
    el('div', {}, choose, pick),
    el('span', { class: 'small muted', text: 'One .html file up to 15 MB. Students must log in, read it online and cannot download it. Their name and email are added to every page, and a copyright notice comes after the first page.' }),
    field('Free pages', el('div', { class: 'adm-row' }, free, saveFree), 'How many pages people can read before buying, after they log in. The notice does not count.'),
    old.length > 0 && el('details', {}, el('summary', { text: 'Older files', style: 'cursor:pointer' }), ...old.map((v) => el('div', { class: 'adm-row', style: 'padding-top:8px' },
      el('span', { class: 'small', text: `${v.file || 'File'} · ${v.pages} pages · ${formatDate(v.created_at)}` }),
      button('Use this one again', 'btn--outline', async (e) => {
        if (confirm('Students will see this older file. Continue?') && await run(e.currentTarget, () => adminApi.setMaterial({ course: c.id, version: v.id }), 'Changed.')) refresh();
      })))));

  function preview(file, data) {
    let i = 0;
    const label = el('span', { class: 'small' });
    const view = el('div', { style: 'position:relative;overflow:auto;max-height:420px;border:1px solid var(--border-strong);background:#fff' });
    const show = () => {
      const p = data.pages[i];
      label.textContent = `Page ${i + 1} of ${data.pages.length}${p.title ? ' · ' + p.title : ''}`;
      const k = (view.clientWidth || 400) / p.w;
      const frame = el('iframe', { attrs: { sandbox: '', title: 'Preview', width: p.w, height: p.h, scrolling: 'no', tabindex: '-1' }, style: `border:0;transform-origin:0 0;transform:scale(${k});position:absolute;left:0;top:0;pointer-events:none` });
      frame.srcdoc = previewDoc(data.css, p);
      view.replaceChildren(el('div', { style: `height:${Math.ceil(p.h * k)}px` }), frame);
    };
    const step = (d) => { i = Math.min(Math.max(i + d, 0), data.pages.length - 1); show(); };
    const up = button(`Upload these ${data.pages.length} pages`, 'btn--primary', async (e) => {
      clearError();
      const ok = await run(e.currentTarget, () => adminApi.uploadMaterial(c.id, file.name, data, (n, of) => { label.textContent = `Uploading ${n} of ${of}…`; }));
      setDirty(false);
      if (ok) { toast(c.status === 'published' ? 'Uploaded. Students see it now.' : 'Uploaded.'); refresh(); }
    });
    setDirty(true);
    box.replaceChildren(head, el('p', { text: 'Look through the pages. The grey text is a sample of the student’s mark.' }), view,
      el('div', { class: 'adm-row' }, button('← Back', 'btn--outline', () => step(-1)), button('Next →', 'btn--outline', () => step(1)), label),
      el('div', { class: 'adm-row' }, up, button('Cancel', 'btn--outline', () => { setDirty(false); drawMaterial(box, c, refresh); })));
    show();
  }
}
