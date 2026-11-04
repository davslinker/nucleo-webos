/* SPDX-License-Identifier: AGPL-3.0-or-later */
// ANIMA's model picker (apps/anima/www/model-pick.js): what the "◆ Auto ▾" pop-over offers. Groups come from what
// this device really has: the cloud keys in teacher.json (keys{} included, a sealed vault's placeholder counting as a
// key), the hosting server's models only with ai.server, the PC servers only when one answers. Known models first,
// then the rest of a key's live list; the effort levels per model; every string in the five ANIMA catalogs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const AI = await import('../../shell/ai.js');
const MP = await import('../../apps/anima/www/model-pick.js');
const T = (k, v) => k + (v ? JSON.stringify(v) : '');

const TEACHER = { provider: 'anthropic', base: 'https://api.anthropic.com', model: 'claude-opus-5-5', key: 'sk-ant-x', effort: 'high',
  keys: { anthropic: { key: 'sk-ant-x', model: 'claude-opus-5-5' }, openai: { key: 'gsk_x', base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
    box: { key: 'server', base: '/ai/v1', model: 'gemma' }, xai: { key: '' } } };

test('groups: Auto + Private, one group per key on the device; no server or PC group where there is none', () => {
  const { groups, any } = MP.buildGroups(AI, T, { teacher: TEACHER, live: {} });
  assert.equal(any, true);
  assert.deepEqual(groups.map((g) => g.g), ['', 'mpKeyDevice{"provider":"Claude"}', 'mpKeyDevice{"provider":"Groq"}'], 'no box (server) key, no keyless xAI');
  assert.deepEqual(groups[0].items.map((i) => i.p.kind), ['auto', 'private']);
  assert.equal(groups[0].items[0].badge, 'mpRecommended');
  assert.deepEqual(groups[0].items[0].levels, AI.EFFORTS, 'Auto starts from Opus 5.5: its effort is offered');
  assert.equal(groups[0].items[0].effort, 'high', 'Settings ▸ AI effort');
  assert.deepEqual(groups[1].items.map((i) => i.p.model), ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-1'], 'built-in list without a live one');
  assert.equal(groups[1].items.find((i) => i.p.model === 'claude-opus-5-5').badge, 'mpSaved');
  assert.deepEqual(groups[2].items[0].levels, [], 'no effort for Groq');
});

test('a live /models list: the known models it still serves first, then the rest strongest first; a retired one is gone', () => {
  const live = { anthropic: ['claude-haiku-5-5', 'claude-opus-4-8', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-4-5'] };
  const ids = MP.buildGroups(AI, T, { teacher: TEACHER, live }).groups[1].items.map((i) => i.p.model);
  assert.deepEqual(ids.slice(0, 3), ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']);
  assert.ok(!ids.includes('claude-fable-5-1'), 'this key does not serve Fable');
  assert.deepEqual(ids.slice(3), ['claude-opus-4-8', 'claude-haiku-4-5']);
  const o48 = MP.buildGroups(AI, T, { teacher: TEACHER, live }).groups[1].items.find((i) => i.p.model === 'claude-opus-4-8');
  assert.equal(o48.label, 'Opus 4.8');
  assert.deepEqual(MP.buildGroups(AI, T, { teacher: TEACHER, live }).groups[1].items.find((i) => i.p.model === 'claude-haiku-4-5').levels, []);
});

test('server (ai.server) and PC groups appear only with something behind them', () => {
  const server = { base: '/ai/v1', models: [{ id: 'gemma-3', name: 'Gemma 3' }] };
  const pcs = [{ id: 'ollama', label: 'Ollama', models: [{ id: 'qwen3:8b', name: 'qwen3:8b' }] }, { id: 'jan', label: 'Jan', models: [] }];
  const { groups } = MP.buildGroups(AI, T, { teacher: TEACHER, server, pcs });
  const names = groups.map((g) => g.g);
  assert.ok(names.includes('mpServer'));
  assert.ok(names.includes('mpPc{"server":"Ollama"}'));
  assert.ok(!names.some((n) => n.includes('Jan')), 'a server with no model is not a group');
  assert.deepEqual(groups.find((g) => g.g === 'mpServer').items[0].p, { kind: 'server', model: 'gemma-3', base: '/ai/v1' });
  const empty = MP.buildGroups(AI, T, { teacher: TEACHER, server: { base: '', models: [], unavailable: 'quota' } }).groups.find((g) => g.g === 'mpServer');
  assert.equal(empty.items[0].off, true, 'an honest "no model on the server" line');
});

test('empty state: no key, no server, no PC → any=false (the pop-over says how to connect one)', () => {
  const r = MP.buildGroups(AI, T, { teacher: { provider: 'anthropic', key: '', keys: {} }, server: null, pcs: [] });
  assert.equal(r.any, false);
  assert.deepEqual(r.groups.map((g) => g.g), ['']);
  assert.equal(MP.buildGroups(AI, T, { teacher: { unpaired: true } }).any, false);
});

test('a sealed vault: the placeholder is a key (the relay adds the real one)', () => {
  const t = { provider: 'anthropic', key: AI.VAULT_KEY, model: 'claude-sonnet-5-5', keys: { anthropic: { key: AI.VAULT_KEY, model: 'claude-sonnet-5-5' } } };
  const vk = MP.vaultKeys(AI, t);
  assert.deepEqual(Object.keys(vk), ['anthropic']);
  assert.equal(vk.anthropic.key, AI.VAULT_KEY);
});

test('picks: validation, identity without the effort, search, effort steps', () => {
  assert.ok(MP.pickValid({ kind: 'auto' }));
  assert.ok(MP.pickValid({ kind: 'cloud', provider: 'anthropic', model: 'claude-opus-5-5', effort: 'xhigh' }));
  assert.ok(!MP.pickValid({ kind: 'cloud', provider: 'anthropic', model: 'claude-opus-5-5', effort: 'huge' }));
  assert.ok(!MP.pickValid({ kind: 'cloud', provider: 'anthropic', model: '<img>' }));
  assert.ok(!MP.pickValid({ kind: 'server', model: 'x', base: 'https://evil.example/' }), 'the server base is same-origin only');
  assert.ok(!MP.pickValid({ kind: 'relay' }));
  assert.equal(MP.pickKey({ kind: 'cloud', provider: 'anthropic', model: 'm', effort: 'low' }), MP.pickKey({ kind: 'cloud', provider: 'anthropic', model: 'm' }));
  const { groups } = MP.buildGroups(AI, T, { teacher: TEACHER, live: {} });
  const hit = MP.filterGroups(groups, 'HAÏKU');
  assert.deepEqual(hit.flatMap((g) => g.items.map((i) => i.p.model)), ['claude-haiku-5-5']);
  assert.deepEqual(MP.filterGroups(groups, 'groq').flatMap((g) => g.items).length, 2, 'the group name matches too');
  assert.equal(MP.stepEffort(AI.EFFORTS, 'medium', 1), 'high');
  assert.equal(MP.stepEffort(AI.EFFORTS, 'low', -1), 'low');
  assert.equal(MP.stepEffort(['low', 'medium', 'high', 'max'], 'high', 1), 'max');
  assert.equal(MP.stepEffort([], 'high', 1), '');
});

test('the per-conversation pick wins over Settings for the effort shown', () => {
  const pick = { kind: 'cloud', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' };
  const it = MP.buildGroups(AI, T, { teacher: TEACHER, live: {}, pick }).groups[1].items.find((i) => i.p.model === 'claude-sonnet-5-5');
  assert.equal(it.effort, 'low');
});

test('every picker string exists in the six ANIMA catalogs', () => {
  const src = readFileSync(new URL('../../apps/anima/www/model-pick.js', import.meta.url), 'utf8')
    + readFileSync(new URL('../../apps/anima/www/index.html', import.meta.url), 'utf8');
  const keys = new Set([...src.matchAll(/\b[TL]\('((?:mp|cmd)[A-Za-z]+|mode(?:Auto|Private)|engPrivDesc)'/g)].map((m) => m[1]));
  assert.ok(keys.size >= 18, 'found the call sites: ' + keys.size);
  const missing = [];
  for (const l of ['it', 'en', 'es', 'fr', 'de', 'zh']) {
    const c = JSON.parse(readFileSync(new URL(`../../apps/anima/www/i18n.${l}.json`, import.meta.url), 'utf8'));
    for (const k of keys) if (typeof c[k] !== 'string' || !c[k]) missing.push(l + ':' + k);
  }
  assert.deepEqual(missing, []);
});
