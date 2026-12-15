import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTable, readQuestions } from '../web/js/admin/import.mjs';

test('pasted spreadsheet rows (tabs), with and without a header', () => {
  const row = 'Which order is plain?\tDoric\tIonic\tCorinthian\tComposite\tA\tPlain capital\tGreek\tA';
  for (const t of [row, `Question\tA\tB\tC\tD\tAnswer\tExplanation\tTopic\tSubject\n${row}\n`]) {
    const { rows } = readQuestions(t, 'A');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].problem, null);
    assert.deepEqual(rows[0].q.options, ['Doric', 'Ionic', 'Corinthian', 'Composite']);
    assert.equal(rows[0].q.correct_index, 0);
    assert.equal(rows[0].q.subject, undefined);
  }
});
test('CSV with quotes, commas, newlines, CRLF and a BOM', () => {
  assert.deepEqual(parseTable('﻿a,"b, ""c""\nd"\r\ne,f\r\n'), [['a', 'b, "c"\nd'], ['e', 'f']]);
  assert.deepEqual(parseTable('a;b, c;d\n'), [['a', 'b, c', 'd']]);
});
test('columns in another order; answer given as the choice text', () => {
  const { rows } = readQuestions('Answer,Question,Option A,Option B\nTwo,Pick two?,One,Two\n', 'B');
  assert.equal(rows[0].problem, null);
  assert.equal(rows[0].q.correct_index, 1);
});
test('problems are named per row', () => {
  const p = (line, s = 'A') => readQuestions(line, s).rows[0].problem;
  assert.match(p('Q one?\tx\t\ty\t\tA'), /empty/);
  assert.match(p('Q one?\tx\tX\t\t\tA'), /same/);
  assert.match(p('Q one?\tx\ty\t\t\tD'), /answer/);
  assert.match(p('Q one?\tx\ty\t\t\t'), /answer/);
  assert.match(p('Q one?\tx\t\t\t\tA'), /two choices/);
  assert.match(p('Q one?\tx\ty\t\t\tA', 'ALL'), /Subject/);
  assert.equal(p('Q one?\tx\ty\t\t\tb.\t\t\tsubject b', 'ALL'), null);
});
test('limit and empty input', () => {
  assert.ok(readQuestions('  ', 'A').error);
  assert.match(readQuestions('q q?\ta\tb\t\t\tA\n'.repeat(501), 'A').error, /500/);
});
