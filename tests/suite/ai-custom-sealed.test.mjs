/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The OpenAI-compatible provider on a SEALED vault (the device keeps the keys and its relay adds them: P4 firmware). Its
// own file because the sealed state is module state of shell/ai.js. What must hold there: a plain-http server on the
// LAN is accepted (that relay reaches LAN hosts), every call rides the relay with no key header from the page, and the
// test of a saved key works without the page ever holding it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as AI from '../../shell/ai.js';

const LAN = 'http://192.168.1.20:8080/v1';
const seen = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  seen.push([u, (opts.headers || {}).authorization || '']);
  const json = (j) => new Response(JSON.stringify(j), { status: 200 });
  if (u === '/api/system/caps') return json({ api: 1, edition: 'p4', version: '1.3.0', caps: ['vault.sealed', 'ai.relay'] });
  if (u === '/api/anima/teacher') return json({ provider: 'custom', base: LAN, model: 'qwen', key_set: true,
    keys: { custom: { base: LAN, model: 'qwen', key_set: true, key_hint: 'abcd' } } });
  if (u.startsWith('/api/llm')) {
    const target = decodeURIComponent(u.split('url=')[1] || '');
    return target.endsWith('/models') ? json({ data: [{ id: 'qwen' }] }) : json({ choices: [{ message: { content: 'ok' } }] });
  }
  return new Response('no', { status: 404 });
};

test('a sealed vault: the saved custom entry comes back with the placeholder key, and the vault is known as sealed', async () => {
  const t = await AI.readTeacher({ fresh: true });
  assert.equal(AI.sealedVault(), true);
  assert.equal(t.provider, 'custom'); assert.equal(t.base, LAN); assert.equal(t.key, AI.VAULT_KEY);
  assert.equal(t.keys.custom.key, AI.VAULT_KEY);
});

test('a sealed vault: a plain-http LAN address is accepted (its relay reaches LAN hosts), the Internet still needs https', () => {
  assert.deepEqual(AI.normalizeBase(LAN), { base: LAN });
  assert.equal(AI.normalizeBase('http://llm.example.com/v1').error, 'insecure');
});

test('a sealed vault: every call rides the relay, and the page sends no key', async () => {
  assert.match(AI.apiUrl({ provider: 'custom', base: LAN, key: AI.VAULT_KEY }, '/chat/completions'), /^\/api\/llm\?url=/);
  assert.deepEqual(AI.authHeaders({ provider: 'custom', key: AI.VAULT_KEY }), { 'content-type': 'application/json' });
  seen.length = 0;
  const r = await AI.probeEndpoint({ base: LAN, key: AI.VAULT_KEY, model: 'qwen' });
  assert.equal(r.ok, true); assert.equal(r.proxy, true);
  assert.ok(seen.length === 2 && seen.every(([u, auth]) => u.startsWith('/api/llm') && !auth), JSON.stringify(seen));
});

test('a sealed vault: what is written back keeps the device\'s key ("" = keep it) and never the placeholder', () => {
  const doc = AI.buildTeacherDoc({ provider: 'custom', base: LAN, model: 'qwen', key: AI.VAULT_KEY, keys: { custom: { base: LAN, model: 'qwen', key: AI.VAULT_KEY } } });
  assert.equal(doc.key, ''); assert.equal(doc.keys.custom.key, '');
  assert.ok(!JSON.stringify(doc).includes(AI.VAULT_KEY));
});
