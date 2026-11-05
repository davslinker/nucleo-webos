/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The OpenAI-compatible provider where people meet it (Cardputer issue #10): the key manager (shell/ai-keys.js), the
// first-run wizard (shell/onboarding.js), Settings > AI, the presets, and the two clients that call it (ANIMA, the agent).
// Read from the sources: every string in six languages, the fields in the order they are filled in, the provider/key
// section out of "Advanced", the wizard's sentences all translated, and the relay flag honoured by every caller.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as AI from '../../shell/ai.js';
import { buildRegistry, PRESETS, defaultSig } from '../../apps/settings/www/preset-engine.js';

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const LANGS = ['it', 'en', 'es', 'fr', 'de', 'zh'];

test('key manager: every string of the OpenAI-compatible provider exists in all six languages', () => {
  const src = read('shell/ai-keys.js');
  for (const k of ['customph', 'customnote', 'badurl', 'insecure', 'endpoint', 'unreach', 'nomodels', 'okdirect', 'okrelay',
    'notok', 'saveanyway2', 'badkey', 'nomodel', 'execRelay', 'toolong']) {
    const n = (src.match(new RegExp('\\n    (?:[a-z]+: .*, )?' + k + ': ', 'g')) || []).length;
    assert.equal(n, LANGS.length, `${k}: ${n} languages`);
  }
  assert.ok(!/AI\.providerOf\(id\)\.custom \? t\(\)\.custom/.test(src), 'the provider name comes from the core (providerLabel)');
  assert.ok(/AI\.providerLabel\(id, lang\)/.test(src));
});

test('key manager: the fields in the order they are filled in — what it is, address, key, model, then how it runs', () => {
  const src = read('shell/ai-keys.js');
  const at = (el) => { const i = src.indexOf(`data-el="${el}"`); assert.ok(i > 0, el + ' missing'); return i; };
  const order = ['chips', 'cap', 'localnote', 'baserow', 'key', 'model', 'effrow', 'tierrow', 'exec', 'save', 'stat'];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), `${order[i - 1]} before ${order[i]}`);
});

test('key manager: Save checks the device limits and tests a service it has not tested yet', () => {
  const src = read('shell/ai-keys.js');
  const save = src.slice(src.indexOf('} else if (p.custom) {'), src.indexOf('} else {', src.indexOf('} else if (p.custom) {')));
  assert.ok(/AI\.normalizeBase\(|checkBase\(\)/.test(save), 'the address is checked');
  assert.ok(/AI\.deviceFieldTooLong\(/.test(save), 'the firmware limits are checked');
  assert.ok(/AI\.probeEndpoint\(/.test(save), 'an untested service is tested before it is saved');
  assert.ok(/cfg\.proxy = /.test(save), 'the way that worked is saved');
});

test('wizard: the OpenAI-compatible choice and every sentence of its step translated in es, fr, de, zh', () => {
  const src = read('shell/onboarding.js');
  assert.ok(/mk\('custom', /.test(src), 'the choice is offered');
  assert.ok(/state\.provider === 'custom'\) renderCustomKey\(\)/.test(src), 'it leads to its own step');
  const step = src.slice(src.indexOf('function renderCustomKey()'), src.indexOf('// ---- footer'));
  const L10N = src.slice(src.indexOf('const L10N = {'), src.indexOf('\n};', src.indexOf('const L10N = {')));
  const block = (lg) => { const s = L10N.indexOf(`\n  ${lg}: {`); const e = L10N.indexOf('\n  },', s); assert.ok(s > 0, lg); return L10N.slice(s, e); };
  const pairs = [...(step + src.slice(src.indexOf('const LBL = {'), src.indexOf('\n', src.indexOf('const LBL = {'))))
    .matchAll(/TR\('((?:[^'\\]|\\.)*)',\s*'((?:[^'\\]|\\.)*)'\)/g)].map((m) => m[2]);
  assert.ok(pairs.length >= 20, 'found ' + pairs.length + ' sentences');
  const LEAD = /^(\p{Extended_Pictographic}️?\s*)(.+)$/su;   // the wizard's TR also finds a key without its pictograph
  for (const lg of ['es', 'fr', 'de', 'zh']) {
    const b = block(lg);
    for (const en of pairs) {
      const m = LEAD.exec(en);
      assert.ok(b.includes(`'${en}':`) || (m && b.includes(`'${m[2]}':`)), `${lg}: "${en}" is not translated`);
    }
  }
  assert.ok(/AI\.deviceFieldTooLong\(/.test(step) && /AI\.probeEndpoint\(/.test(step) && /AI\.normalizeBase\(/.test(step));
  assert.ok(/proxy: !!\(r\.ok && r\.proxy\)/.test(step), 'the way that worked is saved with the key');
  assert.ok(!/innerHTML|html:/.test(step), 'what a server sends (model ids, errors) is never parsed as HTML');
});

test('Settings > AI: the provider/key section follows the AI profile, outside "Advanced", in six languages', () => {
  const html = read('apps/settings/www/index.html');
  const i = (s) => { const n = html.indexOf(s); assert.ok(n > 0, s); return n; };
  assert.ok(i('id="ai-presets-sect"') < i('id="ai-keys-sect"'));
  assert.ok(i('id="ai-keys-sect"') < i('id="ai-local-sect"'));
  assert.ok(i('id="ai-keys-sect"') < i('id="ai-adv"'), 'not inside "Advanced"');
  assert.ok(i('id="ai-keys-mount"') < i('id="ai-adv"'));
  assert.ok(/keys = \{[^}]*custom: false/.test(html), 'the presets see a custom key');
  assert.ok(/buildRegistry\(ai\.PROVIDERS, ai\.CAPMATRIX, ai\.TIERS, \(id\) => ai\.providerLabel\(id, lang\)\)/.test(html));
  assert.ok(!/'✓ ' \+ sig\.provider\)/.test(html), 'the tier band never shows a provider id');
  for (const lg of LANGS) {
    const j = JSON.parse(read(`apps/settings/www/i18n.${lg}.json`));
    for (const k of ['aiAssistant', 'aiOnlineHint', 'advSettings', 'brain1Desc']) assert.ok(j[k], `${lg}: ${k}`);
    assert.ok(/OpenAI/.test(j.aiOnlineHint) && /OpenAI/.test(j.brain1Desc), lg);
  }
});

test('presets: the provider is named in the page\'s language, read when shown; Max shows the user\'s own model', () => {
  let lang = 'en';
  const reg = buildRegistry(AI.PROVIDERS, AI.CAPMATRIX, AI.TIERS, (id) => AI.providerLabel(id, lang));
  assert.equal(reg.providers.custom.label, 'OpenAI-compatible');
  lang = 'it';
  assert.equal(reg.providers.custom.label, 'Compatibile OpenAI', 'follows a language known only after the registry was built');
  assert.equal(reg.providers.anthropic.label, 'Claude');
  const max = PRESETS.find((p) => p.id === 'max');
  const sig = Object.assign(defaultSig(), { provider: 'custom', model: 'deepseek-chat', hasKey: true, online: true, enabled: true });
  const plan = max.plan(sig, reg);
  assert.equal(plan.teacherModel, null, 'a preset never rewrites the model of the user\'s own service');
  assert.equal(plan.using.it, 'Compatibile OpenAI · deepseek-chat');
  assert.ok(!/ · $/.test(max.plan(Object.assign({}, sig, { model: '' }), reg).using.en), 'no dangling separator');
});

test('ANIMA and the agent: a host the vault marks `proxy` is relayed, and the teacher label names the real service', () => {
  const anima = read('apps/anima/www/index.html');
  assert.ok(/keyCfg\.proxy=c\.proxy===true;/.test(anima), 'ANIMA keeps the flag from the vault');
  assert.ok(/function relayedKey\(\)\{ return !!\(curProv\(\)\.proxy \|\| keyCfg\.proxy\); \}/.test(anima));
  assert.ok(!/!curProv\(\)\.proxy/.test(anima), 'every "relayed?" decision goes through relayedKey()');
  assert.ok(/\.replace\('Grok', \(AI\.brandOf\(keyCfg\) \|\| 'Grok'\)\)/.test(anima), 'the online teacher is named by its service');
  const agent = read('apps/agent/www/runtime.js');
  assert.ok(/!providerOf\(r\.provider\)\.proxy && !r\.proxy\)/.test(agent), 'the agent loop keeps a relayed host out, like Gemini');
});

test('the online teacher is named by the service that answered', () => {
  assert.equal(AI.brandOf({ provider: 'custom', base: 'https://openrouter.ai/api/v1' }), 'openrouter.ai');
  assert.equal(AI.brandOf({ provider: 'anthropic' }), 'Claude');
  assert.equal(AI.brandOf({ provider: 'openai', base: 'https://api.groq.com/openai/v1' }), 'Groq');
});
