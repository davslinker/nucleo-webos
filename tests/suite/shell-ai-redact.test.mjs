/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Ported from the Cardputer repository (NucleoOs tools/shell-ai-redact.test.mjs): it tests the shared web OS, so it
// runs here, on the one source every edition builds from.
// A provider error can echo the request's credentials ("Invalid API key: gsk_…", "Bearer sk-…"). The shared
// explainer (shell/ai.js explainAiError) puts up to 160 chars of that text into EVERY app's UI and logs.
// Keys must never reach the screen: only a masked form may.
import test from 'node:test';
import assert from 'node:assert/strict';

const AI = await import('../../shell/ai.js');
// Fake keys of each provider's shape, assembled at run time: the source holds nothing key-shaped
// (tools/check_secrets.py refuses that anywhere in the repository).
const fake = (prefix, body) => prefix + body;
const KEY = fake('gsk' + '_', 'SECRETabcdefghijklmnop1234567890');
const resp = (status, body) => ({ status, headers: { get: () => null }, text: async () => body });

test('an error body echoing the configured key never shows the key', async () => {
  const e = await AI.aiErrorFromResponse(resp(401, JSON.stringify({ error: { message: 'Invalid API key ' + KEY } })), { provider: 'openai', key: KEY });
  const shown = AI.explainAiError(e, 'en');
  assert.ok(!shown.includes(KEY) && !String(e.message).includes(KEY), shown);
});

test('key-shaped tokens and bearer headers are masked even when the key is not known', async () => {
  for (const secret of [fake('sk-' + 'ant-', 'api03-ABCDEFGHIJKLMNOPQRSTUV'), fake('xai' + '-', 'ABCDEFGHIJKLMNOPQRSTUV123'), fake('AIza' + 'Sy', 'ABCDEFGHIJKLMNOPQRSTUVW'), fake('gsk' + '_', 'ABCDEFGHIJKLMNOPQRSTUV')]) {
    const e = AI.toAiError(Object.assign(new Error('rejected header Authorization: Bearer ' + secret), { status: 401 }), { provider: 'openai' });
    const shown = AI.explainAiError(e, 'it');
    assert.ok(!shown.includes(secret), shown);
  }
});

test('ordinary error text is kept (the user still learns what went wrong)', async () => {
  const e = await AI.aiErrorFromResponse(resp(400, JSON.stringify({ error: { message: 'messages.0.content: field required' } })), { provider: 'openai', key: KEY });
  assert.match(AI.explainAiError(e, 'en'), /messages.0.content: field required/);
});
