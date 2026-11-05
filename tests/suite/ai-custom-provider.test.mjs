/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The OpenAI-compatible provider ('custom', shell/ai.js): any service that speaks the OpenAI API, configured by its
// address, model and key in onboarding and Settings ▸ AI (Cardputer issue #10). What must hold:
//   · the address the user types is checked and saved in one form (no /chat/completions, no plain http on the Internet);
//   · the test finds out whether the browser can call the service or the device relay has to (CORS), never throws;
//   · teacher.json keeps provider/base/model/key at the top level, as every firmware reads them, plus `proxy`;
//   · every caller of apiUrl() relays a host the vault marks `proxy`, without carrying the flag itself;
//   · a key typed in AI Chat for an unknown host no longer replaces the Groq key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as AI from '../../shell/ai.js';

const BASE = 'https://llm.example.com/v1';

test('normalizeBase: one saved form, and the reason when the address cannot be used', () => {
  assert.deepEqual(AI.normalizeBase('https://llm.example.com/v1/'), { base: BASE });
  assert.deepEqual(AI.normalizeBase('  llm.example.com/v1 '), { base: BASE }, 'no scheme: https is assumed');
  assert.deepEqual(AI.normalizeBase('https://openrouter.ai/api/v1'), { base: 'https://openrouter.ai/api/v1' });
  assert.deepEqual(AI.normalizeBase(BASE + '/chat/completions'), { error: 'endpoint', base: BASE });
  assert.equal(AI.normalizeBase('http://llm.example.com/v1').error, 'insecure', 'a key never travels in clear over the Internet');
  assert.equal(AI.normalizeBase('http://192.168.1.10:11434/v1').error, 'insecure', 'a LAN server only where the relay reaches it (the local provider)');
  for (const bad of ['', 'not a url at all', 'ftp://x.example/v1', 'https://user:pw@x.example/v1', 'https://x.example/v1?k=1'])
    assert.equal(AI.normalizeBase(bad).error, 'bad_url', JSON.stringify(bad));
});

test('providerLabel: the OpenAI-compatible provider is named in each language, brands stay brands', () => {
  assert.equal(AI.providerLabel('custom', 'it'), 'Compatibile OpenAI');
  assert.equal(AI.providerLabel('custom', 'de-DE'), 'OpenAI-kompatibel');
  assert.equal(AI.providerLabel('custom', 'xx'), 'OpenAI-compatible', 'English is the floor');
  for (const l of ['it', 'en', 'es', 'fr', 'de', 'zh']) assert.ok(AI.PROVIDERS.custom.labels[l], 'missing ' + l);
  assert.equal(AI.providerLabel('anthropic', 'it'), 'Claude');
  assert.match(AI.explainAiError(new AI.AiError('auth', 'x', { provider: 'custom' }), 'it'), /Compatibile OpenAI/);
});

test('the provider is listed everywhere, promises chat only, and is never routed without its own address', () => {
  assert.ok(Object.keys(AI.PROVIDERS).includes('custom'), 'enumerable: the key manager shows its chip on every edition');
  assert.equal(AI.CAPMATRIX.custom.chat, true);
  assert.equal(AI.CAPMATRIX.custom.whisper, false);
  assert.equal(AI.routeFor({ difficulty: 'mid' }, { custom: { key: 'sk-x', model: 'm' } }, null), null, 'no base: unusable');
  const r = AI.routeFor({ difficulty: 'mid' }, { custom: { key: 'sk-x', model: 'deepseek-chat', base: BASE, proxy: true } }, null);
  assert.equal(r.provider, 'custom'); assert.equal(r.base, BASE); assert.equal(r.model, 'deepseek-chat'); assert.equal(r.proxy, true);
  assert.equal(AI.routeFor({ capability: 'whisper' }, { custom: { key: 'sk-x', model: 'm', base: BASE } }, null), null, 'no transcription promised');
});

test('teacher.json: the firmware fields at the top level, `proxy` only for this provider, dropped when the host takes browser calls', () => {
  const doc = AI.buildTeacherDoc({ provider: 'custom', base: BASE, model: 'deepseek-chat', key: 'sk-live', proxy: true, keys: {} });
  assert.equal(doc.provider, 'custom'); assert.equal(doc.base, BASE); assert.equal(doc.model, 'deepseek-chat'); assert.equal(doc.key, 'sk-live');
  assert.equal(doc.proxy, true);
  assert.equal(doc.keys.custom.proxy, true);
  const direct = AI.buildTeacherDoc({ provider: 'custom', base: BASE, model: 'deepseek-chat', key: 'sk-live', keys: doc.keys });
  assert.equal(direct.proxy, undefined); assert.equal(direct.keys.custom.proxy, undefined);
  const claude = AI.buildTeacherDoc({ provider: 'anthropic', key: 'sk-ant-x', proxy: true, keys: doc.keys });
  assert.equal(claude.proxy, undefined, 'never on another provider');
  assert.equal(claude.keys.custom.proxy, true, 'the other entry keeps its own');
});

test('a host the vault marks `proxy` is relayed by every caller of apiUrl(); other hosts are not', async () => {
  globalThis.fetch = async (url) => {
    if (!String(url).includes('teacher.json')) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ provider: 'anthropic', key: 'sk-ant-x',
      keys: { anthropic: { key: 'sk-ant-x' }, custom: { key: 'sk-c', base: BASE, model: 'm', proxy: true } } }) };
  };
  const t = await AI.readTeacher({ fresh: true });
  assert.equal(t.provider, 'anthropic'); assert.equal(t.proxy, undefined);
  assert.ok(AI.relaysOrigin(BASE + '/chat/completions'));
  assert.match(AI.apiUrl({ provider: 'custom', base: BASE, key: 'sk-c' }, '/chat/completions'), /^\/api\/llm\?url=/);
  assert.equal(AI.apiUrl({ provider: 'openai', base: 'https://api.groq.com/openai/v1', key: 'gsk_x' }, '/models'), 'https://api.groq.com/openai/v1/models');
  assert.match(AI.viaProxy('openai', BASE + '/images/generations'), /^\/api\/llm\?url=/);
});

// fetch mock for probeEndpoint: `direct` and `relay` answer a path, or throw like a CORS refusal.
function net({ direct, relay }) {
  const seen = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const relayed = u.startsWith('/api/llm');
    const target = relayed ? decodeURIComponent(u.split('url=')[1] || '') : u;
    seen.push((relayed ? 'relay ' : 'direct ') + target.replace(BASE, ''));
    const h = relayed ? relay : direct;
    if (u === '/api/llm') return new Response('missing url', { status: 400 });
    if (!h) throw new TypeError('Failed to fetch');
    const r = h(target.replace(BASE, ''), opts);
    return new Response(JSON.stringify(r.json), { status: r.status });
  };
  return seen;
}
const service = (models, chat = () => ({ status: 200, json: { choices: [{ message: { content: 'ok' } }] } })) => (path, opts) =>
  (path === '/models' ? (models ? { status: 200, json: { data: models.map((id) => ({ id })) } } : { status: 404, json: { error: 'not found' } }) : chat(JSON.parse(opts.body || '{}')));

test('probeEndpoint: straight from the browser when the service allows it', async () => {
  const seen = net({ direct: service(['deepseek-chat', 'deepseek-reasoner']) });
  const r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: 'deepseek-chat' });
  assert.equal(r.ok, true); assert.equal(r.proxy, false); assert.equal(r.model, 'deepseek-chat');
  assert.deepEqual(r.models, ['deepseek-chat', 'deepseek-reasoner']);
  assert.deepEqual(seen, ['direct /models', 'direct /chat/completions']);
});

test('probeEndpoint: through the device when the browser is refused, and the model picked from the list', async () => {
  const seen = net({ direct: null, relay: service(['text-embedding-3-small', 'gpt-4o-mini']) });
  const r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: '' });
  assert.equal(r.ok, true); assert.equal(r.proxy, true); assert.equal(r.model, 'gpt-4o-mini', 'never an embedding model');
  assert.deepEqual(seen, ['direct /models', 'relay /models', 'relay /chat/completions']);
});

test('probeEndpoint: the reasons the user can act on, never a throw', async () => {
  net({ direct: () => ({ status: 401, json: { error: { message: 'Invalid API key' } } }) });
  let r = await AI.probeEndpoint({ base: BASE, key: 'sk-bad', model: 'm' });
  assert.equal(r.ok, false); assert.equal(r.kind, 'auth');
  net({ direct: service(null) });
  r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: '' });
  assert.equal(r.kind, 'no_model', 'no /models and no model typed');
  net({ direct: service(['a'], () => ({ status: 404, json: { error: { message: 'model `nope` does not exist' } } })) });
  r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: 'nope' });
  assert.equal(r.kind, 'model');
  net({ direct: null, relay: null });
  r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: 'm' });
  assert.equal(r.ok, false); assert.equal(r.kind, 'network');
  net({ direct: service(['m'], () => ({ status: 200, json: { hello: 'not an OpenAI reply' } })) });
  r = await AI.probeEndpoint({ base: BASE, key: 'sk-x', model: 'm' });
  assert.equal(r.ok, false); assert.equal(r.kind, 'bad_request');
});

test('a key AI Chat saves for an unknown host goes to the OpenAI-compatible entry, not over the Groq key', async () => {
  let written = null;
  const vaultDoc = { provider: 'openai', key: 'gsk_groq', base: 'https://api.groq.com/openai/v1', keys: { openai: { key: 'gsk_groq', base: 'https://api.groq.com/openai/v1' } } };
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('/api/fs/write')) { written = JSON.parse(opts.body); return { ok: true, status: 200, text: async () => '' }; }
    if (u.includes('teacher.json')) return { ok: true, status: 200, text: async () => JSON.stringify(vaultDoc) };
    return { ok: false, status: 404, text: async () => '' };
  };
  assert.equal(await AI.saveAppKey(BASE, 'sk-other', 'm'), true);
  assert.equal(written.keys.openai.key, 'gsk_groq', 'the Groq key is untouched');
  assert.equal(written.keys.custom.key, 'sk-other');
  assert.equal(written.keys.custom.base, BASE);
  assert.equal(written.provider, 'openai', 'the active provider stays');
});
