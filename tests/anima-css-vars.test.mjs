// SPDX-License-Identifier: AGPL-3.0-or-later
// ANIMA defines its whole palette in its own page: every var(--x) it uses must be defined there. An undefined
// one is silently empty — the context inspector once had no background (var(--card)) and square corners
// (var(--r-md)).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('ANIMA uses only CSS variables it defines', () => {
  const s = readFileSync(new URL('../apps/anima/www/index.html', import.meta.url), 'utf8');
  // var(--x, fallback) has its own answer; only bare var(--x) must be defined
  const used = new Set([...s.matchAll(/var\(--([a-zA-Z0-9-]+)\)/g)].map((m) => m[1]));
  const defined = new Set([...s.matchAll(/--([a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  assert.deepEqual([...used].filter((v) => !defined.has(v)).sort(), []);
});
