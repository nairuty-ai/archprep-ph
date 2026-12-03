/* Admin → Courses → Questions: add, edit, remove, import from a spreadsheet. */
import { el, toast } from '../app/core.js';
import { adminApi, importReason } from './api.js';
import { HEADERS, readQuestions } from './import.mjs';
import { area, button, clearError, field, input, run, select, setDirty } from './util.js';

const LETTERS = 'ABCDEF';

export async function init(box, course, subjects) {
  const isAll = course.subject === 'ALL';
  let items = [];
  const top = el('div');
  const listBox = el('div', { class: 'adm-stack' });
  const load = async () => { ({ questions: items } = await adminApi.questions(course.id)); draw(); };

  function draw() {
    const drafts = items.filter((q) => q.status === 'draft');
    listBox.replaceChildren(
      drafts.length > 0 && el('div', { class: 'banner banner--warn adm-head' },
        el('span', { text: `${drafts.length} imported question${drafts.length > 1 ? 's are' : ' is'} waiting. Check them below, then approve.` }),
        button(`Approve all ${drafts.length}`, 'btn--primary', async (e) => {
          if (!confirm(`Use all ${drafts.length} imported questions in this course?`)) return;
          if (await run(e.currentTarget, () => adminApi.publishQuestions(course.id), 'Approved.')) load();
        })) || '',
      ...items.map((q) => el('article', { class: 'adm-q' },
        el('div', { class: 'adm-head', style: 'margin:0 0 8px' },
          el('span', { class: 'small muted', text: [`Question ${q.number}`, isAll && q.subject && `Subject ${q.subject}`, q.topic].filter(Boolean).join(' · ') }),
          q.status === 'draft' && el('span', { class: 'pill pill--warn', text: 'Waiting for your check' })),
        el('p', { text: q.text, style: 'font-weight:700' }),
        el('ol', {}, ...q.options.map((o, i) => el('li', { class: i === q.correct_index ? 'right' : '', text: i === q.correct_index ? `${o}  ✓` : o }))),
        q.explanation && el('p', { class: 'small muted', style: 'margin-top:8px', text: `Why: ${q.explanation}` }),
        el('div', { class: 'adm-row', style: 'margin-top:12px' },
          button('Edit', 'btn--outline', () => editor(q), { 'aria-label': `Edit question ${q.number}` }),
          q.status === 'draft' && button('Approve', 'btn--primary', async (e) => { if (await run(e.currentTarget, () => adminApi.saveQuestion(course.id, q.id, q, 'published'), 'Approved.')) load(); }),
          button('Remove', 'btn--danger', async (e) => {
            if (!confirm(`Remove question ${q.number}? Past results keep it, but new students will not get it.`)) return;
            if (await run(e.currentTarget, () => adminApi.removeQuestion(course.id, q.id), 'Removed.')) load();
          }, { 'aria-label': `Remove question ${q.number}` })))));
    if (!items.length) listBox.append(el('p', { class: 'muted', text: 'No questions yet. Add the first one above, or paste many from a spreadsheet.' }));
  }

  function menu() {
    setDirty(false);
    clearError();
    top.replaceChildren(el('div', { class: 'adm-row' },
      button('+ Add a question', 'btn--primary', () => editor(null)),
      button('Paste from a spreadsheet', 'btn--outline', importer)));
  }

  function editor(q) {
    const f = {
      text: area(q?.text, { maxlength: 2000 }), explanation: area(q?.explanation, { maxlength: 4000 }), topic: input(q?.topic, { maxlength: 120 }),
      subject: select([['', 'Choose…'], ...subjects.map((s) => [s, `Subject ${s}`])], q?.subject ?? ''),
    };
    const choices = LETTERS.slice(0, Math.max(4, q?.options.length ?? 0)).split('').map((L, i) => ({
      radio: el('input', { attrs: { type: 'radio', name: 'right', 'aria-label': `${L} is the correct answer` } }),
      text: input(q?.options[i], { placeholder: `Choice ${L}`, maxlength: 500, 'aria-label': `Choice ${L}` }),
    }));
    if (q?.correct_index != null) choices[q.correct_index].radio.checked = true;
    const value = () => {
      const kept = choices.filter((c) => c.text.value.trim());
      return {
        text: f.text.value, options: kept.map((c) => c.text.value.trim()), correct_index: String(kept.findIndex((c) => c.radio.checked)),
        explanation: f.explanation.value, topic: f.topic.value, ...(isAll ? { subject: f.subject.value } : {}),
      };
    };
    const save = async (btn, again) => {
      clearError();
      const out = await run(btn, () => adminApi.saveQuestion(course.id, q?.id ?? null, value(), null), 'Question saved.');
      if (!out) return;
      setDirty(false);
      if (again) editor(null); else menu();
      await load();
    };
    const form = el('form', { class: 'card adm-form', attrs: { novalidate: true } },
      el('h2', { text: q ? `Edit question ${q.number}` : 'New question' }),
      isAll && field('Subject', f.subject),
      field('Question', f.text),
      el('fieldset', { class: 'adm-stack', style: 'gap:8px;border:0;padding:0;margin:0' },
        el('legend', { style: 'font-size:14px;font-weight:700;margin-bottom:8px', text: 'Choices. Click the circle beside the correct answer.' }),
        ...choices.map((c) => el('div', { class: 'adm-choice' }, c.radio, c.text))),
      field('Explanation', f.explanation, 'Students see this after they submit.'),
      field('Topic', f.topic, 'For example: Greek & Roman. You can leave it empty.'),
      el('div', { class: 'adm-bar' },
        el('button', { class: 'btn btn--primary btn--sm', text: 'Save question', attrs: { type: 'submit' } }),
        !q && button('Save and add another', 'btn--outline', (e) => save(e.currentTarget, true)),
        button('Cancel', 'btn--outline', menu)));
    form.addEventListener('input', () => setDirty(true));
    form.addEventListener('submit', (e) => { e.preventDefault(); save(e.submitter ?? form.querySelector('[type=submit]'), false); });
    top.replaceChildren(form);
    form.scrollIntoView({ block: 'start' });
    (isAll && !q ? f.subject : f.text).focus();
  }

  function importer() {
    const text = area('', { rows: 8, placeholder: 'Paste here', 'aria-label': 'Pasted questions' });
    const file = el('input', { attrs: { type: 'file', accept: '.csv,.tsv,.txt,text/csv', 'aria-label': 'CSV file' } });
    const out = el('div', { class: 'adm-stack' });
    const template = `﻿${HEADERS.join(',')}\r\n"Which Greek order has a plain, undecorated capital?",Doric,Ionic,Corinthian,Composite,A,"The Doric capital is a plain round cushion.",Greek & Roman,A\r\n`;
    const link = el('a', { text: 'Download the spreadsheet template', attrs: { href: URL.createObjectURL(new Blob([template], { type: 'text/csv' })), download: 'arkiprep-questions.csv' } });
    const preview = () => {
      const { rows, error } = readQuestions(text.value, course.subject, subjects);
      if (error) { out.replaceChildren(text.value.trim() ? el('div', { class: 'banner banner--warn', text: error }) : ''); return; }
      const good = rows.filter((r) => !r.problem);
      const bad = rows.length - good.length;
      out.replaceChildren(
        el('strong', { text: `${good.length} ready${bad ? `, ${bad} with a problem (these are skipped)` : ''}` }),
        el('div', { class: 'adm-scroll', style: 'max-height:360px;overflow:auto' }, el('table', { class: 'adm-table' },
          el('thead', {}, el('tr', {}, ...['Row', 'Question', 'Correct answer', 'Check'].map((h) => el('th', { text: h })))),
          el('tbody', {}, ...rows.map((r) => el('tr', {}, el('td', { text: r.line }), el('td', { text: r.q.text }),
            el('td', { text: r.q.options[r.q.correct_index] ?? '' }),
            el('td', { text: r.problem ?? '✓', style: r.problem ? 'color:var(--danger-text);font-weight:700' : 'color:var(--success-text)' })))))),
        good.length > 0 ? button(`Add ${good.length} question${good.length > 1 ? 's' : ''}`, 'btn--primary', async (e) => {
          const res = await run(e.currentTarget, () => adminApi.importQuestions(course.id, good.map((r) => r.q)));
          if (!res) return;
          menu();
          await load();
          toast(`${res.added} added. Check them, then approve.`);
          if (res.rejected.length) alert(`Not added:\n${res.rejected.map((r) => `Row ${good[r.row - 1].line}: ${importReason(r.reason)}`).join('\n')}`);
        }) : '');
    };
    text.addEventListener('input', () => { setDirty(!!text.value.trim()); preview(); });
    file.addEventListener('change', async () => { if (file.files[0]) { text.value = await file.files[0].text(); setDirty(true); preview(); } });
    top.replaceChildren(el('div', { class: 'card adm-form' },
      el('h2', { text: 'Paste from a spreadsheet' }),
      el('ol', { style: 'padding-left:20px;line-height:1.7' },
        el('li', {}, link, ' and open it in Excel or Google Sheets.'),
        el('li', { text: 'Fill one question per row. In the Answer column type the letter: A, B, C or D.' }),
        isAll && el('li', { text: `In the Subject column type ${subjects.join(' or ')}.` }),
        el('li', { text: 'Select everything in the sheet, copy it and paste it below. Or choose the CSV file.' })),
      text, field('Or choose a CSV file', file), out,
      el('div', {}, button('Cancel', 'btn--outline', menu))));
  }

  box.replaceChildren(el('div', { class: 'adm-stack' },
    el('p', {}, el('a', { href: `#courses/${course.id}`, text: `← Back to ${course.title}` })),
    el('h1', { text: 'Questions' }),
    course.status === 'published' && el('div', { class: 'banner banner--info', text: 'This course is on the website, so changes here apply to the next student who starts it.' }),
    top, listBox));
  menu();
  await load();
}
