/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The OpenAI-compatible provider ('custom', shell/ai.js), the edges of the connection test and of what the device
// can hold: the firmware's field sizes, a stop, a device without the relay, a browser-only test, a saved key the page
// never sees, and the key never travelling in a URL nor coming back in an error. (Main cases: ai-custom-provider.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as AI from '../../shell/ai.js';

const BASE = 'https://llm.example.com/v1';
const json = (j, status = 200) => new Response(JSON.stringify(j), { status });
const isModels = (u) => /(\/|%2F)models$/.test(String(u));

test('deviceFieldTooLong: the firmware buffers (base and key 159 bytes, model 63), counted in UTF-8 bytes', () => {
  assert.equal(AI.deviceFieldTooLong({ base: BASE, key: 'sk-' + 'x'.repeat(156), model: 'm'.repeat(63) }), null, 'exactly at the limits');
  assert.deepEqual(AI.deviceFieldTooLong({ base: BASE, key: 'sk-' + 'x'.repeat(157), model: 'm' }), { field: 'key', max: 159 });
  assert.deepEqual(AI.deviceFieldTooLong({ base: 'https://h.example/' + 'a'.repeat(142), key: 'k', model: 'm' }), { field: 'base', max: 159 });
  assert.deepEqual(AI.deviceFieldTooLong({ base: BASE, key: 'k', model: 'è'.repeat(32) }), { field: 'model', max: 63 }, '64 bytes in 32 characters');
  assert.equal(AI.deviceFieldTooLong({ base: BASE, key: AI.VAULT_KEY, model: 'm' }), null, 'a saved key the page never sees is not measured');
  assert.equal(AI.deviceFieldTooLong(null), null);
  assert.deepEqual(AI.DEVICE_FIELD_MAX, { base: 159, key: 159, model: 63 });
});

test('probeEndpoint: a stop is a stop, never a "try through the device"', async () => {
  const seen = [];
  globalThis.fetch = async (url) => { seen.push(String(url)); const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
  const r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: 'm' });
  assert.equal(r.ok, false); assert.equal(r.kind, 'stopped');
  assert.equal(seen.length, 1, 'no relay attempt after the user stopped');
});

test('probeEndpoint: a device without the relay says "unreachable", not "this server has no models"', async () => {
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('/api/llm')) return new Response('', { status: 404 });   // no relay at all: every /api/llm is 404
    throw new TypeError('Failed to fetch');
  };
  const r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: 'm' });
  assert.equal(r.ok, false); assert.equal(r.kind, 'network'); assert.equal(r.proxy, true);
});

test('probeEndpoint: through a working relay, a 404 /models only means "no list": the completion still decides', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === '/api/llm') return new Response('missing url', { status: 400 });          // the relay is there
    if (!u.startsWith('/api/llm')) throw new TypeError('Failed to fetch');
    return isModels(u) ? json({ error: 'not found' }, 404) : json({ choices: [{ message: { content: 'ok' } }] });
  };
  const r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: 'my-model' });
  assert.equal(r.ok, true); assert.equal(r.proxy, true); assert.equal(r.models, null); assert.equal(r.model, 'my-model');
});

test('probeEndpoint: relay:false never leaves the browser', async () => {
  const seen = [];
  globalThis.fetch = async (url) => { seen.push(String(url)); throw new TypeError('Failed to fetch'); };
  const r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: 'm' }, { relay: false });
  assert.equal(r.kind, 'network');
  assert.deepEqual(seen, [BASE + '/models']);
});

test('probeEndpoint: a saved key the page never sees goes through the relay only, with no key header', async () => {
  const heads = [];
  globalThis.fetch = async (url, opts = {}) => {
    heads.push([String(url).startsWith('/api/llm') ? 'relay' : 'direct', (opts.headers || {}).authorization || '']);
    return isModels(url) ? json({ data: [{ id: 'm' }] }) : json({ choices: [{ message: { content: 'ok' } }] });
  };
  const r = await AI.probeEndpoint({ base: BASE, key: AI.VAULT_KEY, model: 'm' });
  assert.equal(r.ok, true); assert.equal(r.proxy, true);
  assert.deepEqual(heads, [['relay', ''], ['relay', '']]);
});

test('probeEndpoint: the key travels in a header, never in a URL', async () => {
  const urls = [];
  globalThis.fetch = async (url, opts = {}) => {
    urls.push(String(url)); assert.equal(opts.headers.authorization, 'Bearer sk-secret-123');
    return isModels(url) ? json({ data: [{ id: 'm' }] }) : json({ choices: [{ message: { content: 'ok' } }] });
  };
  assert.equal((await AI.probeEndpoint({ base: BASE, key: 'sk-secret-123', model: 'm' })).ok, true);
  assert.ok(urls.every((u) => !u.includes('sk-secret')), urls.join(' '));
});

test('probeEndpoint: a failure never echoes the key back', async () => {
  globalThis.fetch = async () => json({ error: { message: 'Invalid API key: sk-secret-1234567890' } }, 401);
  const r = await AI.probeEndpoint({ base: BASE, key: 'sk-secret-1234567890', model: 'm' });
  assert.equal(r.kind, 'auth');
  assert.ok(!String(r.error.message).includes('sk-secret-1234567890'), r.error.message);
  assert.ok(!AI.explainAiError(r.error, 'en').includes('sk-secret-1234567890'));
});

test('probeEndpoint: the test asks for one tiny answer with the chosen model, and keeps it', async () => {
  let body = null;
  globalThis.fetch = async (url, opts = {}) => {
    if (isModels(url)) return json({ data: [{ id: 'a' }, { id: 'b' }] });
    body = JSON.parse(opts.body); return json({ choices: [{ message: { content: 'ok' } }] });
  };
  const r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: 'b' });
  assert.equal(r.model, 'b', 'the model the user chose, not the one a ranking prefers');
  assert.equal(body.model, 'b'); assert.ok(body.max_tokens <= 16);
});
