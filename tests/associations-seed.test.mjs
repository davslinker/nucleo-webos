/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Which app opens a file: the shell starts from a SEED (shell.js, state.assoc) until /api/associations answers,
// and the P4 answers /api/associations from shell/associations.json. When the two disagreed, the same photo opened
// in a different app depending on whether that fetch happened to succeed. Same app for every extension in both,
// same fallback; the seed may cover fewer extensions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHELL = join(dirname(fileURLToPath(import.meta.url)), '..', 'shell');

test('the shell seed of file associations agrees with shell/associations.json', () => {
  const src = readFileSync(join(SHELL, 'shell.js'), 'utf8');
  const block = src.match(/assoc:\s*\{\s*default_open:\s*\{([\s\S]*?)\n\s*\},\s*fallback:\s*'([a-z0-9-]+)'/);
  assert.ok(block, 'seed found in shell.js');
  const seed = Object.fromEntries([...block[1].replace(/\/\/[^\n]*/g, '').matchAll(/([a-z0-9]+):\s*'([a-z0-9-]+)'/g)].map((m) => [m[1], m[2]]));
  assert.ok(Object.keys(seed).length > 20, 'seed parsed');
  const json = JSON.parse(readFileSync(join(SHELL, 'associations.json'), 'utf8'));
  const differ = Object.entries(seed).filter(([ext, app]) => ext in json.default_open && json.default_open[ext] !== app)
    .map(([ext, app]) => `${ext}: seed ${app}, associations.json ${json.default_open[ext]}`);
  assert.deepEqual(differ, []);
  assert.equal(block[2], json.fallback);
});
