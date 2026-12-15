import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findHiddenMark, hiddenMark, marks, pageDocument } from '../supabase/functions/_shared/watermark.mjs';

const page = { n: 3, w: 1920, h: 1080, css: 'p{color:red}', html: '<section><p>Hello</p></section>', name: 'Ana <b>', email: 'ana@test.ph', copy_id: 'AP-00FA-9C1D' };

test('hidden mark round-trips through copied text', () => {
  for (const id of ['AP-0000-0000', 'AP-FFFF-FFFF', 'AP-00FA-9C1D']) assert.equal(findHiddenMark(`x${hiddenMark(id)}y`), id);
  assert.equal(findHiddenMark('nothing'), null);
  assert.equal(findHiddenMark(pageDocument(page)), page.copy_id);
});
test('marks: same for the same copy and page, different otherwise, name escaped, inside the page', () => {
  assert.equal(marks(page), marks(page));
  assert.notEqual(marks(page), marks({ ...page, n: 4 }));
  assert.notEqual(marks(page), marks({ ...page, copy_id: 'AP-00FA-9C1E' }));
  assert.ok(!marks(page).includes('Ana <b>'));
  for (const [, x, y] of marks(page).matchAll(/left:(\d+)px;top:(\d+)px/g)) assert.ok(+x < 1500 && +y < 1000);
});
test('document forbids scripts and css cannot close its tag', () => {
  const d = pageDocument({ ...page, css: '</style><script>x' });
  assert.match(d, /default-src 'none'/);
  assert.ok(!d.includes('</style><script>'));
});
