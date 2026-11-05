/* SPDX-License-Identifier: AGPL-3.0-or-later */
// ANIMA's "which models are on my PC?" question (PC_Q in apps/anima/www/index.html): the words its own hints tell the
// user to type must reach pcStatusReply(), in every word order ("PC models", "models on the PC") and language.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = readFileSync(join(ROOT, 'apps', 'anima', 'www', 'index.html'), 'utf8');
const m = /const PC_Q = (\/.+\/[a-z]*);/.exec(src);
const PC_Q = Function('return ' + m[1])();

test('the PC-models question in the phrasings ANIMA itself suggests', () => {
  for (const q of ['PC models', 'pc model', 'models on the PC', 'modelli del PC', 'Modelos del PC', 'Modèles du PC',
    'Modelle des PCs', 'local models', 'ollama', 'which models are on my computer?'])
    assert.ok(PC_Q.test(q), q);
});

test('ordinary questions are not taken for it', () => {
  for (const q of ['what models do you have', 'show me car models', 'personal computer history']) assert.ok(!PC_Q.test(q), q);
});

test('the hint shown when a PC model server needs localhost names a phrase ANIMA understands, in every language', () => {
  const line = src.split(/\r?\n/).find((l) => l.includes('serve localhost'));
  const phrases = [...line.matchAll(/[«“「]([^»”」]+)[»”」]/g)].map((x) => x[1]);
  assert.ok(phrases.length >= 5, 'one phrase per language');
  for (const p of phrases) assert.ok(PC_Q.test(p), p);
});
