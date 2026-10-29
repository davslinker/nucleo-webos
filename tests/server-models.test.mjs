// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings > AI > Models on the server: "Use with ANIMA" writes the server's model as ANIMA's brain into the one AI
// config, and keeps every other provider the person set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useServerModel, kTok, SERVER_PROVIDER } from '../apps/settings/www/server-models.js';

test('the server model becomes the active brain, other keys kept', () => {
  const before = { provider: 'groq', exec: 'browser', base: 'x', model: 'llama', key: 'k1', keys: { groq: { model: 'llama' } }, other: 1 };
  const after = useServerModel(before, '/nucleo/ai/box/v1', 'gemma');
  assert.equal(after.provider, SERVER_PROVIDER);
  assert.deepEqual(after.keys[SERVER_PROVIDER], { base: '/nucleo/ai/box/v1', model: 'gemma', key: 'server' });
  assert.deepEqual(after.keys.groq, { model: 'llama' }, 'the other provider stays');
  assert.equal(after.other, 1);
  assert.equal(before.provider, 'groq', 'the input is not changed in place');
});

test('an empty or broken config still works', () => {
  for (const c of [null, undefined, [], 'x']) {
    const a = useServerModel(c, '/b', 'm');
    assert.equal(a.provider, SERVER_PROVIDER);
    assert.equal(a.model, 'm');
  }
});

test('token counts read short', () => {
  assert.equal(kTok(8192), '8.2k');
  assert.equal(kTok(16384), '16k');
  assert.equal(kTok(2048), '2k');
  assert.equal(kTok(0), '');
});
