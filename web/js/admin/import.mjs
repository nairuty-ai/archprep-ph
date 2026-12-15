/* js/admin/import.mjs — read questions pasted from Excel / Google Sheets, or a
 * CSV file. Pure, unit-tested in tests/admin-import.test.mjs. The server checks
 * every row again (0029 admin_question_problem). */

export const HEADERS = ['Question', 'A', 'B', 'C', 'D', 'Answer', 'Explanation', 'Topic', 'Subject'];

/** Delimited text → rows of cells. Handles quotes, commas and newlines in cells. */
export function parseTable(text) {
  const src = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const first = src.split('\n', 1)[0];
  const sep = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',');
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  row.push(cell); rows.push(row);
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some(Boolean));
}

const norm = (h) => h.toLowerCase().replace(/[^a-z]/g, '');
const ALIASES = {
  question: 'text', questiontext: 'text', a: 0, b: 1, c: 2, d: 3, e: 4, f: 5,
  optiona: 0, optionb: 1, optionc: 2, optiond: 3, optione: 4, optionf: 5,
  choicea: 0, choiceb: 1, choicec: 2, choiced: 3, choicee: 4, choicef: 5,
  answer: 'answer', correct: 'answer', correctanswer: 'answer',
  explanation: 'explanation', rationale: 'explanation', topic: 'topic', subject: 'subject',
};

/**
 * @returns {{ rows: {line:number, q:object, problem:string|null}[], error: string|null }}
 */
export function readQuestions(text, courseSubject, subjects = ['A', 'B']) {
  const table = parseTable(text);
  if (!table.length) return { rows: [], error: 'Nothing to read yet.' };
  let map = HEADERS.map((h) => ALIASES[norm(h)]);
  const head = table[0].map((h) => ALIASES[norm(h)]);
  let start = 0;
  if (head.includes('text') && head.includes('answer')) { map = head; start = 1; }
  if (table.length - start > 500) return { rows: [], error: 'That is more than 500 questions. Split it into smaller parts.' };
  const rows = table.slice(start).map((cells, i) => {
    const opts = [];
    const r = { text: '', answer: '', explanation: '', topic: '', subject: '' };
    cells.forEach((c, k) => {
      const key = map[k];
      if (typeof key === 'number') opts[key] = c;
      else if (key) r[key] = c;
    });
    const all = Array.from(opts, (o) => o || '');
    while (all.length && !all.at(-1)) all.pop();
    let idx = -1;
    const letter = /^\(?([a-f])[).:]?$/i.exec(r.answer);
    if (letter) idx = letter[1].toUpperCase().charCodeAt(0) - 65;
    else if (r.answer) idx = all.findIndex((o) => o.toLowerCase() === r.answer.toLowerCase());
    const subject = r.subject.toUpperCase().replace(/^SUBJECT\s*/, '');
    const q = { text: r.text, options: all, correct_index: idx, explanation: r.explanation, topic: r.topic };
    if (courseSubject === 'ALL') q.subject = subject;
    let problem = null;
    if (r.text.length < 3) problem = 'The question is empty.';
    else if (all.length < 2) problem = 'It needs at least two choices.';
    else if (all.some((o) => !o)) problem = 'One of the choices is empty.';
    else if (new Set(all.map((o) => o.toLowerCase())).size !== all.length) problem = 'Two choices are the same.';
    else if (idx < 0 || idx >= all.length) problem = 'The answer must be a letter like A, B, C or D.';
    else if (courseSubject === 'ALL' && !subjects.includes(subject)) problem = `The Subject column must be ${subjects.join(' or ')}.`;
    return { line: start + i + 1, q, problem };
  });
  return { rows, error: null };
}
