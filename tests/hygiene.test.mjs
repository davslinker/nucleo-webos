/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The hygiene ratchet (tools/hygiene.mjs): no file may gain a history-narrating comment, an emoji or an Italian
// comment, and a new file starts clean. After a cleanup, `node tools/hygiene.mjs --update` lowers the ceiling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { count, readBaseline, split } from '../tools/hygiene.mjs';

test('no file is worse than its hygiene baseline, no new file has any', () => {
  const base = readBaseline();
  const worse = [];
  for (const [file, c] of Object.entries(count())) {
    const b = base[file] || { history: 0, emoji: 0, italian: 0 };
    for (const k of ['history', 'emoji', 'italian']) {
      if (c[k] > b[k]) worse.push(`${file}: ${k} ${c[k]} (at most ${b[k]})`);
    }
  }
  assert.deepEqual(worse, [], 'see tools/hygiene.mjs for what each count means');
});

test('a "/*" inside a line comment opens no block comment', () => {
  const rows = split('a(); // covers /api/fs/* and\nconst s = "no longer";\nb(); /* real\nstill comment */ c();', false);
  assert.deepEqual(rows.map(([, code]) => code.trim()), ['a();', 'const s = "no longer";', 'b();', 'c();']);
  assert.equal(rows[1][0], '', 'the line after it is code, not comment');
});
