/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Effort for Claude (shell/ai.js withEffort): output_config.effort on every Anthropic request the web OS builds, the
// level clamped to what the model takes, room left for the thinking a 5.x model always does, never a `thinking`
// field (claude-opus-5-5, claude-sonnet-5-5 and claude-fable-5-1 answer `thinking:{type:"disabled"}` with a 400),
// and only `text` blocks read back. teacher.json carries the level (top level + keys.<provider>.effort) and every
// field it does not know survives a read/write. Network is mocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const AI = await import('../../shell/ai.js');
const { chatComplete } = await import('../../apps/anima/www/stream.js');

const anth = (over = {}) => ({ provider: 'anthropic', base: 'https://api.anthropic.com', key: 'sk-ant-test-' + Math.random(), version: '2023-06-01', ...over });
// Anthropic reply as the 5.x models send it: an (empty, "omitted") thinking block before the text.
const REPLY = { type: 'message', content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: 'ok' }], stop_reason: 'end_turn' };

function capture(models = null) {
  const bodies = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/v1/models')) return new Response(JSON.stringify({ data: (models || []).map((id) => ({ id })) }), { status: models ? 200 : 500 });
    const b = JSON.parse(opts.body || '{}');
    bodies.push(b);
    if (u.includes('/chat/completions')) return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
    return new Response(JSON.stringify(REPLY), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return bodies;
}

test('effort levels per model: 5.x and Opus 4.7/4.8 all five, 4.6 without xhigh, Opus 4.5 three, Haiku/Sonnet 4.5 none', () => {
  const all = ['low', 'medium', 'high', 'xhigh', 'max'];
  for (const m of ['claude-fable-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-opus-4-8', 'claude-opus-4-7'])
    assert.deepEqual(AI.effortLevels('anthropic', m), all, m);
  assert.deepEqual(AI.effortLevels('anthropic', 'claude-opus-4-6'), ['low', 'medium', 'high', 'max']);
  assert.deepEqual(AI.effortLevels('anthropic', 'claude-sonnet-4-6'), ['low', 'medium', 'high', 'max']);
  assert.deepEqual(AI.effortLevels('anthropic', 'claude-opus-4-5-20251101'), ['low', 'medium', 'high']);
  for (const m of ['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-4-5', 'claude-3-5-haiku-20241022'])
    assert.deepEqual(AI.effortLevels('anthropic', m), [], m);
  assert.deepEqual(AI.effortLevels('openai', 'openai/gpt-oss-120b'), [], 'nothing invented for an OpenAI-compatible model');
  assert.equal(AI.effortFor('anthropic', 'claude-opus-4-6', 'xhigh'), 'high', 'clamped down to a level the model takes');
  assert.equal(AI.effortFor('anthropic', 'claude-opus-4-5', 'max'), 'high');
  assert.equal(AI.effortFor('anthropic', 'claude-sonnet-5-5', ''), 'medium', 'absent = medium');
  assert.equal(AI.effortFor('anthropic', 'claude-sonnet-5-5', 'bogus'), 'medium');
});

test('withEffort: output_config.effort (never top-level), a max_tokens floor on 5.x, other bodies untouched', () => {
  const b = AI.withEffort(anth({ effort: 'xhigh' }), { model: 'claude-sonnet-5-5', max_tokens: 16, messages: [] });
  assert.deepEqual(b.output_config, { effort: 'xhigh' });
  assert.equal(b.effort, undefined);
  assert.equal(b.thinking, undefined);
  assert.equal(b.max_tokens, AI.EFFORT_FLOOR.xhigh);
  assert.equal(AI.withEffort(anth(), { model: 'claude-opus-5-5', max_tokens: 64000, messages: [] }).max_tokens, 64000, 'a bigger budget is kept');
  assert.equal(AI.withEffort(anth({ effort: 'high' }), { model: 'claude-opus-4-8', max_tokens: 700, messages: [] }).max_tokens, 700, 'Opus 4.8 does not think unless asked');
  const h = { model: 'claude-haiku-4-5', max_tokens: 100, messages: [] };
  assert.equal(AI.withEffort(anth({ effort: 'high' }), h), h, 'no effort field for Haiku 4.5');
  const o = { model: 'llama-3.3-70b-versatile', max_tokens: 100, messages: [] };
  assert.equal(AI.withEffort({ provider: 'openai', effort: 'high' }, o), o);
  assert.deepEqual(AI.anthThinking('claude-sonnet-5-5'), {}, 'the old export never disables thinking any more');
});

test('cloudComplete / cloudChat / cloudToolCall send the effort and read only the text blocks', async () => {
  const bodies = capture(['claude-sonnet-5-5', 'claude-haiku-4-5']);
  assert.equal(await AI.cloudComplete(anth({ model: 'claude-sonnet-5-5', effort: 'low' }), 'sys', 'hi', 16), 'ok');
  assert.equal(await AI.cloudChat(anth({ model: 'claude-sonnet-5-5', effort: 'max' }), { user: 'hi', maxTokens: 300 }), 'ok');
  const tc = await AI.cloudToolCall(anth({ model: 'claude-sonnet-5-5' }), { messages: [{ role: 'user', content: 'hi' }], tools: [] });
  assert.deepEqual(tc, { text: 'ok' });
  assert.deepEqual(bodies.map((b) => b.output_config && b.output_config.effort), ['low', 'max', 'medium']);
  assert.deepEqual(bodies.map((b) => b.max_tokens), [2048, 32000, 4096]);
  assert.ok(bodies.every((b) => !('thinking' in b) && !('effort' in b)));
  bodies.length = 0;
  await AI.cloudComplete(anth({ model: 'claude-haiku-4-5', effort: 'high' }), null, 'hi', 16);
  assert.equal(bodies[0].output_config, undefined, 'Haiku 4.5 gets no effort');
  assert.equal(bodies[0].max_tokens, 16);
});

test('ANIMA stream.js: the effort through prepare, the shared address and key header, text blocks only', async () => {
  const bodies = capture();
  const seen = [];
  const f = globalThis.fetch;
  globalThis.fetch = (url, o) => { seen.push([String(url), o.headers]); return f(url, o); };
  const cfg = { provider: 'anthropic', base: 'https://api.anthropic.com', model: 'claude-opus-5-5', key: AI.VAULT_KEY, version: '2023-06-01' };
  const txt = await chatComplete(cfg, { system: 's', messages: [{ role: 'user', content: 'hi' }], maxTokens: 1024 },
    { apiUrl: AI.apiUrl, authHeaders: AI.authHeaders, prepare: (c, b) => AI.withEffort({ ...c, effort: 'high' }, b) });
  assert.equal(txt, 'ok', 'the empty thinking block is not the answer');
  assert.equal(bodies[0].output_config.effort, 'high');
  assert.ok(!('thinking' in bodies[0]));
  assert.ok(seen[0][0].startsWith('/api/llm?url='), 'a saved (sealed) key rides the device relay');
  assert.ok(!('x-api-key' in seen[0][1]), 'and is never put in a header');
  globalThis.fetch = f;
});

test('no request builder sends a thinking field or disables thinking', () => {
  for (const f of ['shell/ai.js', 'apps/anima/www/stream.js', 'apps/agent/www/runtime.js']) {
    const src = readFileSync(new URL('../../' + f, import.meta.url), 'utf8').replace(/\/\/[^\n]*/g, '');
    assert.ok(!/type:\s*['"]disabled['"]/.test(src), f + ' disables thinking');
    assert.ok(!/budget_tokens/.test(src), f + ' sends budget_tokens');
    assert.ok(!/anthThinking\(/.test(src), f + ' still applies the old thinking rule');
  }
  assert.ok(/withEffort\(cfg, \{ model, max_tokens/.test(readFileSync(new URL('../../apps/agent/www/runtime.js', import.meta.url), 'utf8')), 'the agent runtime applies the effort');
});

test('static Claude list: Sonnet 5.5 default, Opus 5.5, Haiku 5.5 as the fast tier, Fable 5.1; old ids still read', () => {
  const ids = AI.PROVIDERS.anthropic.models.map((m) => m[0]);
  assert.deepEqual(ids, ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-1']);
  assert.equal(AI.PROVIDERS.anthropic.def, 'claude-sonnet-5-5');
  assert.equal(AI.TIERS.anthropic.fast, 'claude-haiku-5-5');
  assert.ok(AI.PROVIDERS.anthropic.models.every((m) => m.length === 6 && !/\d{8}/.test(m[0])), 'five languages, no date suffix');
  assert.equal(AI.modelName('anthropic', 'claude-haiku-4-5').name, 'Haiku 4.5');
  assert.equal(AI.modelName('anthropic', 'claude-fable-5-1').name, 'Fable 5.1');
  assert.notEqual(AI.rankModels(['claude-fable-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5'], 'max')[0], 'claude-fable-5-1', 'never picked on its own: it is the expensive one');
});

// ── teacher.json ──────────────────────────────────────────────────────────────────────────────────────
function classicVault(doc) {
  const state = { doc, writes: [] };
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('/api/anima/teacher') || u.startsWith('/api/system/caps')) return new Response('', { status: 404 });
    if (u.startsWith('/api/fs/read')) return state.doc == null ? new Response('', { status: 404 }) : new Response(JSON.stringify(state.doc), { status: 200 });
    if (u.startsWith('/api/fs/write')) { state.writes.push(opts.body); state.doc = JSON.parse(opts.body); return new Response('{}', { status: 200 }); }
    return new Response('', { status: 404 });
  };
  return state;
}

test('teacher.json: effort round-trip (top level + keys.<provider>.effort), absent = medium, unknown fields kept', async () => {
  const v = classicVault({ provider: 'anthropic', base: 'https://api.anthropic.com', model: 'claude-opus-5-5', key: 'sk-ant-k', version: '2023-06-01',
    future_field: { a: 1 }, fw_flag: true,
    keys: { anthropic: { key: 'sk-ant-k', model: 'claude-opus-5-5', base: 'https://api.anthropic.com', extra_sub: 'x' }, openai: { key: 'gsk_k', model: 'llama-3.3-70b-versatile', effort: 'low' } } });
  const t = await AI.readTeacher({ fresh: true });
  assert.equal(t.effort, '', 'absent in the file');
  assert.equal(AI.normEffort(t.effort), 'medium');
  assert.equal(await AI.writeTeacher({ ...t, effort: 'xhigh' }), true);
  const d = JSON.parse(v.writes[0]);
  assert.equal(d.effort, 'xhigh', 'the active effort at the top level (what the firmware reads)');
  assert.equal(d.keys.anthropic.effort, 'xhigh');
  assert.equal(d.keys.openai.effort, 'low', 'another key keeps its own');
  assert.deepEqual(d.future_field, { a: 1 }, 'a field this shell does not know survives');
  assert.equal(d.fw_flag, true);
  assert.equal(d.keys.anthropic.extra_sub, 'x');
  for (const k of ['provider', 'base', 'model', 'key', 'version']) assert.ok(k in d, k);
  const back = await AI.readTeacher({ fresh: true });
  assert.equal(back.effort, 'xhigh');
  assert.equal(back.keys.anthropic.effort, 'xhigh');
  // medium is written out too: a device that MERGES the document can be set back to the default
  await AI.writeTeacher({ ...back, effort: '' });
  assert.equal(JSON.parse(v.writes[1]).effort, 'medium');
});

test('teacher.json stays under 4096 bytes with every provider set, and a bigger one is refused, not truncated', async () => {
  const P = AI.PROVIDERS;
  const keys = {};
  for (const p of Object.keys(P)) keys[p] = { base: P[p].base, model: P[p].def || 'm', key: 'k'.repeat(120), effort: 'medium' };
  keys.local = { base: 'http://192.168.1.10:11434/v1', model: 'qwen3:8b', key: '' };
  const cfg = { provider: 'anthropic', base: P.anthropic.base, model: 'claude-sonnet-5-5', key: 'k'.repeat(120), version: '2023-06-01', effort: 'high', exec: 'browser',
    keys, geminiTier: 'paid', stt_url: 'http://192.168.1.20:8080/inference', stt_model: 'small', vision_model: 'qwen2.5vl:7b', vision_base: 'http://192.168.1.10:11434/v1', vision: true };
  const size = new TextEncoder().encode(JSON.stringify(AI.buildTeacherDoc(cfg))).length;
  assert.ok(size < AI.TEACHER_MAX_BYTES, 'full document: ' + size + ' bytes');
  classicVault(null);
  assert.equal(await AI.writeTeacher({ ...cfg, _extra: { blob: 'x'.repeat(5000) } }), 'too_big');
});

test('a sealed vault: the saved key goes back blank (the device keeps it), the effort goes with it', () => {
  const d = AI.buildTeacherDoc({ provider: 'anthropic', model: 'claude-sonnet-5-5', key: AI.VAULT_KEY, effort: 'low',
    keys: { anthropic: { key: AI.VAULT_KEY, keyHint: 'sk-ant…abcd', model: 'claude-opus-5-5' } } });
  assert.equal(d.key, '');
  assert.equal(d.effort, 'low');
  assert.equal(d.keys.anthropic.key, '');
  assert.equal(d.keys.anthropic.effort, 'low');
  assert.ok(!('keyHint' in d.keys.anthropic));
});
