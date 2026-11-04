// SPDX-License-Identifier: AGPL-3.0-or-later
// The copilot's device features (conversation store, memory drawer, network mode, model list) switch on from
// capabilities only: an edition without them keeps the single-turn bar it had. Checked against the real
// fallback table, so a device on any released firmware gets exactly what its backend serves.
//
//   node --test tests/copilot-features.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { featuresFrom, slashCommands, STR } from '../shell/copilot.js';
import { capsForVersion } from '../shell/nucleo-caps.js';

const TABLE = JSON.parse(readFileSync(new URL('../shell/caps-fallback.json', import.meta.url), 'utf8'));
const VOCAB = JSON.parse(readFileSync(new URL('../contract/capabilities.json', import.meta.url), 'utf8')).caps;
const newest = (ed) => { const rows = TABLE.editions[ed]; return rows[rows.length - 1].caps; };
const LANGS = ['it', 'en', 'es', 'fr', 'de', 'zh'];

test('no capability: nothing switches on, only the commands every backend can run', () => {
  const f = featuresFrom([]);
  assert.deepEqual(f, { conv: false, memory: false, net: false, models: false, device: false });
  assert.deepEqual(featuresFrom(undefined), f);
  assert.deepEqual(slashCommands(f), ['help', 'clear', 'model', 'status']);
});

test('the capabilities the copilot reads are in the vocabulary', () => {
  for (const c of ['anima.conv', 'anima.memory', 'anima.net', 'anima.models', 'anima.device']) assert.ok(VOCAB[c], c);
});

test('each edition gets what its newest firmware serves', () => {
  const p4 = featuresFrom(newest('p4'));
  assert.equal(p4.conv, true); assert.equal(p4.memory, true); assert.equal(p4.net, true); assert.equal(p4.models, true);
  assert.deepEqual(slashCommands(p4), ['help', 'clear', 'mode', 'model', 'models', 'status']);
  for (const ed of ['cardputer', 'handheld', 'web']) {
    const f = featuresFrom(newest(ed));
    assert.equal(f.conv || f.memory || f.net || f.models, false, ed + ' must keep the single-turn copilot');
    assert.deepEqual(slashCommands(f), ['help', 'clear', 'model', 'status'], ed);
  }
});

test('P4 firmware older than the conversation store gets no drawer', () => {
  const rows = TABLE.editions.p4;
  const before = featuresFrom(capsForVersion(rows, '1.1.118'));
  assert.equal(before.conv, false); assert.equal(before.memory, false);
  const since = featuresFrom(capsForVersion(rows, '1.1.119'));
  assert.equal(since.conv, true); assert.equal(since.memory, true);
});

test('the new strings exist in every language with the same shape', () => {
  const shape = (o) => Object.keys(o).sort().map((k) => (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) ? k + '{' + shape(o[k]) + '}' : k)).join(',');
  for (const l of LANGS) assert.equal(shape(STR[l]), shape(STR.en), l);
  for (const l of LANGS) {
    for (const c of slashCommands({ conv: true, memory: true, net: true, models: true })) {
      const e = STR[l].cmds[c];
      assert.ok(Array.isArray(e) && e[0].startsWith('/' + c) && e[1], l + ' /' + c);
    }
    assert.equal(STR[l].footHint.length, STR.en.footHint.length, l);
  }
});
