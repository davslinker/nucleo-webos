/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Ported from NucleoOs tools/shell-appbroker.test.mjs (the fence written for agent apps).
// The capability broker's policy (shell/appbroker.js) — the /api/* half of the app boundary.
//
// Context: every app runs in a same-origin iframe, so the pairing cookie rides along on its fetches
// and it can call ANY /api/* route. An app declaring `storage.app` could read /data/anima/teacher.json
// and take the user's Claude, Groq and xAI keys. A service worker cannot police this: on the device
// the OS is served over plain http, which is not a secure context, so no service worker exists there.
// Apps written by the agent therefore lose their origin and reach the OS only through this broker.
//
// These tests are the fence. They are written adversarially on purpose: the app on the other side of
// this boundary was written by a model.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normPath, resolveAppPath, methodAllowed, METHODS, createBroker, sanitizeApp, saveName, brokerToken, withToken, SAVE_TYPES } from '../shell/appbroker.js';
const SAVE_DOCX = SAVE_TYPES.docx;

const APP = ['storage.app'];
const SHARED = ['storage.shared'];

test('normPath resolves .. without ever climbing past the root', () => {
  assert.equal(normPath('/data/apps/x/../y'), '/data/apps/y');
  assert.equal(normPath('/../../../etc/passwd'), '/etc/passwd');   // clamped, not escaped
  assert.equal(normPath('/data//x/./y'), '/data/x/y');
  assert.equal(normPath(''), '/');
});

test('storage.app reaches its OWN folder and nothing else', () => {
  assert.equal(resolveAppPath('todo', APP, '/data/apps/todo/items.json'), '/data/apps/todo/items.json');
  assert.equal(resolveAppPath('todo', APP, '/data/apps/other/items.json'), null, 'another app is off limits');
  assert.equal(resolveAppPath('todo', APP, '/data/Documents/a.txt'), null, 'shared area needs storage.shared');
});

test('traversal cannot buy reach the manifest did not grant', () => {
  for (const p of ['/data/apps/todo/../other/x', '/data/apps/todo/../../anima/teacher.json',
                   '/data/apps/todo/../../../system/config/settings.json', '..%2f..%2fetc']) {
    assert.equal(resolveAppPath('todo', APP, p), null, 'must refuse: ' + p);
  }
});

test('THE ONE THAT MATTERS: the key vault is unreachable, with either permission', () => {
  for (const perms of [APP, SHARED, ['storage.app', 'storage.shared']]) {
    assert.equal(resolveAppPath('x', perms, '/data/anima/teacher.json'), null);
    assert.equal(resolveAppPath('x', perms, '/data/anima/'), null);
    assert.equal(resolveAppPath('x', perms, '/data/agent/workspace/notes.md'), null);
  }
});

test('storage.shared reaches the user area but never the system', () => {
  assert.equal(resolveAppPath('x', SHARED, '/data/Documents/a.txt'), '/data/Documents/a.txt');
  for (const p of ['/system/config/settings.json', '/apps/anima/www/index.html', '/www/shell/shell.js', '/']) {
    assert.equal(resolveAppPath('x', SHARED, p), null, 'must refuse: ' + p);
  }
});

test("storage.shared never reaches another app's data, a store app's code, or SSH hosts", () => {
  for (const p of ['/data/apps/notepad/kv.json', '/data/apps/', '/data/store-apps/pdf-editor/www/app.js',
    '/data/store-apps/x/.package.sig', '/data/ssh/hosts.json', '/data/Documents/../apps/notepad/kv.json']) {
    assert.equal(resolveAppPath('x', SHARED, p), null, 'must refuse: ' + p);
  }
  // its own corner still needs storage.app, and with it the app keeps it
  assert.equal(resolveAppPath('x', ['storage.app', 'storage.shared'], '/data/apps/x/kv.json'), '/data/apps/x/kv.json');
  assert.equal(resolveAppPath('x', ['storage.app', 'storage.shared'], '/data/apps/y/kv.json'), null);
});

test('an app with no storage permission reaches nothing at all', () => {
  for (const p of ['/data/apps/x/a', '/data/b', '/system/c']) {
    assert.equal(resolveAppPath('x', ['system.notify'], p), null);
  }
});

test('a forged app id cannot widen the root', () => {
  assert.equal(resolveAppPath('../anima', APP, '/data/anima/teacher.json'), null);
  assert.equal(resolveAppPath('', APP, '/data/apps//x'), null);
});

test('the method vocabulary is a closed set, gated by declaration', () => {
  assert.deepEqual(METHODS, ['fs.read', 'fs.write', 'fs.list', 'notify', 'sys.info', 'sys.status', 'ai.ask', 'ai.complete',
    'app.i18n', 'kv.get', 'kv.set', 'kv.remove', 'kv.all', 'sys.caps', 'file.save', 'file.open', 'file.launch', 'file.write',
    'appfs.read', 'appfs.write', 'appfs.list', 'appfs.remove', 'app.doc', 'clipboard.pick', 'file.dropTarget']);
  assert.equal(methodAllowed('fs.read', APP), true);
  assert.equal(methodAllowed('notify', APP), false, 'notify needs system.notify');
  assert.equal(methodAllowed('notify', ['system.notify']), true);
  assert.equal(methodAllowed('sys.status', APP), false, 'sys.status needs system.events');
  assert.equal(methodAllowed('sys.status', ['system.events']), true);
  assert.equal(methodAllowed('sys.status', ['storage.app', 'storage.shared', 'system.notify']), false, 'no other permission implies it');
  for (const m of ['fs.remove', 'http.get', 'os.hw.ir.send', 'eval', '__proto__', '', 'kv.', 'kv.delete', 'kv.__proto__', 'app.i18n.x']) {
    assert.equal(methodAllowed(m, ['storage.app', 'storage.shared', 'system.notify', 'ai.anima', 'ai.cloud']), false, 'must refuse: ' + m);
  }
});

test('ai.* is gated by its OWN permission — and buys no other reach', () => {
  assert.equal(methodAllowed('ai.ask', ['ai.anima']), true);
  assert.equal(methodAllowed('ai.ask', ['ai.cloud']), false, 'the two tiers do not imply each other');
  assert.equal(methodAllowed('ai.complete', ['ai.cloud']), true);
  assert.equal(methodAllowed('ai.complete', ['ai.anima']), false);
  for (const m of ['ai.ask', 'ai.complete']) {
    assert.equal(methodAllowed(m, ['storage.app', 'storage.shared', 'system.notify']), false, 'storage/notify must not buy ' + m);
  }
  // and the other way round: an ai permission opens no filesystem door
  assert.equal(methodAllowed('fs.read', ['ai.anima', 'ai.cloud']), false);
  assert.equal(resolveAppPath('x', ['ai.anima', 'ai.cloud'], '/data/apps/x/a'), null);
});

// ── the message surface ───────────────────────────────────────────────────────────────────────
function harness(app, fetchFn) {
  const sent = [];
  const source = { postMessage: (m) => sent.push(m) };
  const handler = createBroker({ fetchFn, findApp: (s) => (s === source && app ? app : null) });
  const call = async (method, args) => {
    sent.length = 0;
    await handler({ data: { type: 'nucleo.broker', id: 1, method, args }, source, origin: 'null' });
    return sent[0];
  };
  return { call, sent };
}

test('an unknown caller is refused — identity is the source, never the origin', async () => {
  const h = harness(null, async () => { throw new Error('must not fetch'); });
  assert.deepEqual(await h.call('fs.read', { path: '/data/apps/x/a' }), { type: 'nucleo.broker.reply', id: 1, ok: false, error: 'unknown caller' });
});

test('a sandboxed frame is told apart from a page it was navigated to: the token travels with the message', async () => {
  const t = brokerToken();
  assert.match(t, /^[0-9a-f]{32}$/);
  assert.notEqual(t, brokerToken());
  assert.equal(withToken('/apps/x/', t), '/apps/x/#nucleo-broker=' + t);
  assert.equal(withToken('/apps/x/#view=2', t), '/apps/x/#view=2&nucleo-broker=' + t);
  assert.equal(withToken('/apps/x/', ''), '/apps/x/');
  const sent = [];
  const source = { postMessage: (m) => sent.push(m) };
  // findApp as shell.js wires it: the frame AND its token
  const handler = createBroker({ fetchFn: async () => ({ ok: true, json: async () => ({}) }),
    findApp: (s, e) => (s === source && e.data.nb === t ? { id: 'x', permissions: [] } : null) });
  await handler({ data: { type: 'nucleo.broker', id: 1, method: 'sys.info', args: {} }, source, origin: 'null' });
  assert.equal(sent[0].error, 'unknown caller', 'no token: the navigated page gets nothing');
  await handler({ data: { type: 'nucleo.broker', id: 2, method: 'sys.info', args: {}, nb: t }, source, origin: 'null' });
  assert.notEqual(sent[1].error, 'unknown caller');
});

test('a denied path never reaches the network', async () => {
  let touched = false;
  const h = harness({ id: 'todo', permissions: APP }, async () => { touched = true; return { ok: true, text: async () => '' }; });
  const r = await h.call('fs.read', { path: '/data/anima/teacher.json' });
  assert.equal(r.ok, false);
  assert.equal(touched, false, 'the device must not even be asked');
});

test('an allowed read is served, and only the declared path is fetched', async () => {
  let url = null;
  const h = harness({ id: 'todo', permissions: APP }, async (u) => { url = u; return new Response('[1,2]'); });
  const r = await h.call('fs.read', { path: '/data/apps/todo/items.json' });
  assert.equal(r.ok, true);
  assert.equal(r.content, '[1,2]');
  assert.ok(url.includes(encodeURIComponent('/data/apps/todo/items.json')), url);
});

test('writes are bounded — an app cannot hand the device megabytes', async () => {
  const h = harness({ id: 'todo', permissions: APP }, async () => ({ ok: true, text: async () => '' }));
  const r = await h.call('fs.write', { path: '/data/apps/todo/big', content: 'x'.repeat(300 * 1024) });
  assert.equal(r.ok, false);
  assert.match(r.error, /too large/);
});

test('brokered calls are SERIALISED — the device never sees two at once', async () => {
  let live = 0, peak = 0;
  const fetchFn = async () => {
    live++; peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 5));
    live--; return new Response('x');
  };
  const source = { postMessage() {} };
  const handler = createBroker({ fetchFn, findApp: () => ({ id: 'todo', permissions: APP }) });
  await Promise.all([1, 2, 3, 4].map((id) =>
    handler({ data: { type: 'nucleo.broker', id, method: 'fs.read', args: { path: '/data/apps/todo/a' } }, source })));
  assert.equal(peak, 1, 'the whole point: N sandboxed apps cannot burst the 4-6 sockets');
});

test('a message that is not ours is ignored entirely', async () => {
  const h = harness({ id: 'todo', permissions: APP }, async () => ({ ok: true, text: async () => '' }));
  h.sent.length = 0;
  const handler = createBroker({ findApp: () => ({ id: 'todo', permissions: APP }) });
  await handler({ data: { type: 'open-app', id: 'calculator' }, source: { postMessage: () => { throw new Error('replied to a foreign message'); } } });
});

test('sys.info needs no declaration — and discloses only the language and a sanitised theme', async () => {
  // A sandboxed app cannot import /nucleo-i18n.js, so without this it would ship monolingual into a
  // five-language OS. It returns the display language the user already chose and can see.
  assert.equal(methodAllowed('sys.info', []), true);
  const source = { postMessage() {} };
  const sent = [];
  const handler = createBroker({ findApp: () => ({ id: 'x', permissions: [] }), getLang: () => 'de' });
  const src = { postMessage: (m) => sent.push(m) };
  const h2 = createBroker({ findApp: (s) => (s === src ? { id: 'x', permissions: [] } : null), getLang: () => 'de' });
  await h2({ data: { type: 'nucleo.broker', id: 9, method: 'sys.info', args: {} }, source: src });
  assert.deepEqual(sent[0], { type: 'nucleo.broker.reply', id: 9, ok: true, lang: 'de', theme: { mode: 'dark', accent: '#4ea1ff', fontSize: '14px' } });
});

test('sys.info does not become a hole: it exposes nothing else', async () => {
  const sent = [];
  const src = { postMessage: (m) => sent.push(m) };
  // The shell's whole theme state goes in; only mode, accent and font size may come out.
  const getTheme = () => ({ theme: 'light', accent: '#123456', fontSize: '16px', wallpaper: '/data/Pictures/me.jpg', secret: 'x' });
  const h = createBroker({ findApp: (s) => (s === src ? { id: 'x', permissions: ['storage.shared'] } : null), getLang: () => 'it', getTheme });
  await h({ data: { type: 'nucleo.broker', id: 1, method: 'sys.info', args: {} }, source: src });
  assert.deepEqual(Object.keys(sent[0]).sort(), ['id', 'lang', 'ok', 'theme', 'type']);
  assert.deepEqual(sent[0].theme, { mode: 'light', accent: '#123456', fontSize: '16px' });
});

// ── ai.* — intelligence as a syscall. The app on the other side is machine-written; these tests
// are the fence around the two things it must never buy: OS effects, and the user's money. ─────
function aiHarness(perms, { fetchFn, aiComplete, aiCooldownMs } = {}) {
  const sent = [];
  const source = { postMessage: (m) => sent.push(m) };
  const handler = createBroker({
    fetchFn, aiComplete, aiCooldownMs,
    findApp: (s) => (s === source ? { id: 'todo', permissions: perms } : null),
    getLang: () => 'it',
  });
  const call = async (method, args) => {
    sent.length = 0;
    await handler({ data: { type: 'nucleo.broker', id: 1, method, args }, source, origin: 'null' });
    return sent[0];
  };
  return { call, sent };
}

test('ai.ask without ai.anima never reaches the device', async () => {
  let touched = false;
  const h = aiHarness(['storage.app', 'storage.shared', 'system.notify'], { fetchFn: async () => { touched = true; } });
  const r = await h.call('ai.ask', { q: 'che ore sono' });
  assert.equal(r.ok, false);
  assert.match(r.error, /denied/);
  assert.equal(touched, false);
});

test('ai.ask asks the OFFLINE engine, with the query bounded and encoded', async () => {
  let url = null;
  const h = aiHarness(['ai.anima'], { fetchFn: async (u) => { url = u; return { ok: true, json: async () => ({ reply: 'Roma', intent: 'kb' }) }; } });
  const r = await h.call('ai.ask', { q: 'capitale d\'Italia?' });
  assert.deepEqual(r, { type: 'nucleo.broker.reply', id: 1, ok: true, reply: 'Roma', intent: 'kb' });
  assert.ok(url.includes('/api/anima?q=' + encodeURIComponent('capitale d\'Italia?')), url);
  assert.ok(url.includes('mode=off'), 'a sandboxed app must not make the device network: ' + url);
  assert.ok(url.includes('lang=it'), url);
  // bounds
  assert.equal((await h.call('ai.ask', { q: '' })).ok, false);
  assert.equal((await h.call('ai.ask', { q: 'x'.repeat(300) })).ok, false, 'query over 256 chars must be refused');
});

test('THE ONE THAT MATTERS for ai.ask: OS effects are stripped before re-entering the sandbox', async () => {
  // /api/anima replies can carry {action,tool,arg} — copilot dispatch payloads. Handing those to
  // machine-written code would let a generated app drive the OS. Only text may cross back.
  const h = aiHarness(['ai.anima'], { fetchFn: async () => ({ ok: true, json: async () => ({ reply: 'ok', intent: 'cmd', action: 'open-app', tool: 'fs_write', arg: '/system/x' }) }) });
  const r = await h.call('ai.ask', { q: 'apri le impostazioni' });
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r).sort(), ['id', 'intent', 'ok', 'reply', 'type'], 'nothing beyond text may cross: ' + JSON.stringify(r));
});

test('ai.ask rides the SAME device chain as fs — never two device calls at once', async () => {
  let live = 0, peak = 0;
  const fetchFn = async () => {
    live++; peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 5));
    live--; return { ok: true, text: async () => 'x', json: async () => ({ reply: 'x' }) };
  };
  const source = { postMessage() {} };
  const handler = createBroker({ fetchFn, findApp: () => ({ id: 'todo', permissions: ['storage.app', 'ai.anima'] }) });
  await Promise.all([
    handler({ data: { type: 'nucleo.broker', id: 1, method: 'fs.read', args: { path: '/data/apps/todo/a' } }, source }),
    handler({ data: { type: 'nucleo.broker', id: 2, method: 'ai.ask', args: { q: 'ciao' } }, source }),
    handler({ data: { type: 'nucleo.broker', id: 3, method: 'fs.read', args: { path: '/data/apps/todo/b' } }, source }),
  ]);
  assert.equal(peak, 1, 'ai.ask is a device call and must respect the one-door discipline');
});

test('ai.complete needs ai.cloud, a configured brain, and returns only text', async () => {
  const denied = aiHarness(['ai.anima'], { aiComplete: async () => 'must not run' });
  assert.match((await denied.call('ai.complete', { prompt: 'hi' })).error, /denied/);
  const noBrain = aiHarness(['ai.cloud'], {});          // no key configured → honest refusal
  assert.equal((await noBrain.call('ai.complete', { prompt: 'hi' })).error, 'no-ai');
  const h = aiHarness(['ai.cloud'], { aiComplete: async (p) => 'echo:' + p, aiCooldownMs: 0 });
  const r = await h.call('ai.complete', { prompt: 'hello' });
  assert.deepEqual(r, { type: 'nucleo.broker.reply', id: 1, ok: true, text: 'echo:hello', maxTokens: 256 });
  assert.equal((await h.call('ai.complete', { prompt: '' })).ok, false);
  assert.equal((await h.call('ai.complete', { prompt: 'x'.repeat(9000) })).ok, false, 'prompt over 8 KB must be refused');
});

test('ai.complete spends the user\'s key: single-flight AND cooled down, refusals immediate', async () => {
  let calls = 0;
  const slow = async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return 'ok'; };
  const sent = [];
  const src2 = { postMessage: (m) => sent.push(m) };
  const h2 = createBroker({ aiComplete: slow, aiCooldownMs: 0, findApp: (s) => (s === src2 ? { id: 'x', permissions: ['ai.cloud'] } : null) });
  await Promise.all([
    h2({ data: { type: 'nucleo.broker', id: 1, method: 'ai.complete', args: { prompt: 'a' } }, source: src2 }),
    h2({ data: { type: 'nucleo.broker', id: 2, method: 'ai.complete', args: { prompt: 'b' } }, source: src2 }),
  ]);
  const errors = sent.filter((m) => !m.ok);
  assert.equal(errors.length, 1, 'exactly one of two concurrent calls must be refused: ' + JSON.stringify(sent));
  assert.equal(errors[0].error, 'busy');
  assert.equal(calls, 1, 'the refused call must not have spent anything');
  // cooldown: with a real cooldown, an immediate sequential retry is refused without spending
  const cool = aiHarness(['ai.cloud'], { aiComplete: async () => 'ok', aiCooldownMs: 60000 });
  assert.equal((await cool.call('ai.complete', { prompt: 'a' })).ok, true);
  const again = await cool.call('ai.complete', { prompt: 'b' });
  assert.equal(again.ok, false);
  assert.equal(again.error, 'rate-limited');
});

test('a huge completion is truncated before it re-enters the sandbox', async () => {
  const h = aiHarness(['ai.cloud'], { aiComplete: async () => 'y'.repeat(50000), aiCooldownMs: 0 });
  const r = await h.call('ai.complete', { prompt: 'go' });
  assert.equal(r.ok, true);
  assert.equal(r.text.length, 8000);
});

test('ai.complete: 256 tokens unless asked, never above 1024, and the reply says which', async () => {
  const seen = [];
  const h = aiHarness(['ai.cloud'], { aiComplete: async (p, o) => { seen.push(o.maxTokens); return 'ok'; }, aiCooldownMs: 0 });
  assert.equal((await h.call('ai.complete', { prompt: 'a' })).maxTokens, 256);
  assert.equal((await h.call('ai.complete', { prompt: 'a', maxTokens: 700 })).maxTokens, 700);
  assert.equal((await h.call('ai.complete', { prompt: 'a', maxTokens: 1e9 })).maxTokens, 1024, 'an app cannot buy a novel on the user\'s key');
  assert.equal((await h.call('ai.complete', { prompt: 'a', maxTokens: 'lots' })).maxTokens, 256);
  assert.equal((await h.call('ai.complete', { prompt: 'a', maxTokens: 1 })).maxTokens, 16);
  assert.deepEqual(seen, [256, 700, 1024, 256, 16]);
});

// ── app record policy: a hostile manifest must be inert before the shell renders it ──────────────
test('sanitizeApp: a store app served from elsewhere keeps its check, or loses its frame', () => {
  const ok = sanitizeApp({ id: 'scoreboard', route: '/nucleo/store/web/apps/scoreboard/4/www/', verify: '/nucleo/store/web/apps/scoreboard/4/' });
  assert.equal(ok.verify, '/nucleo/store/web/apps/scoreboard/4/');
  assert.equal(ok.route, '/nucleo/store/web/apps/scoreboard/4/www/');
  for (const bad of ['https://evil.test/x/', '//evil.test/x/', '/a/../b/', '/no-trailing-slash', '', 7, null]) {
    const r = sanitizeApp({ id: 'x', route: '/r/', verify: bad });
    assert.equal(r.verify, '', String(bad));
    assert.equal(r.route, '', 'a malformed verify must not leave an unchecked frame: ' + String(bad));
  }
  assert.equal('verify' in sanitizeApp({ id: 'notepad', route: '/apps/notepad/' }), false);
});

test('sanitizeApp keeps a curated app record intact', () => {
  const a = sanitizeApp({ id: 'notepad', name: 'Notepad', route: '/apps/notepad/', icon: '/apps/notepad/icon.svg', enabled: true });
  assert.deepEqual(a, { id: 'notepad', name: 'Notepad', route: '/apps/notepad/', icon: '/apps/notepad/icon.svg', enabled: true });
  assert.equal(sanitizeApp({ id: 'weather', name: 'Meteo', route: '/apps/weather/', icon: 'icon.svg' }).icon, 'icon.svg', 'relative icon kept');
});

test('sanitizeApp drops records whose id is not a plain slug', () => {
  for (const id of ['', '<img>', 'a"b', '../x', 'x y', 'a/b', null, 42]) assert.equal(sanitizeApp({ id, name: 'x' }), null, String(id));
  assert.equal(sanitizeApp(null), null);
});

test('sanitizeApp neutralises script-bearing routes and icons', () => {
  const evil = sanitizeApp({ id: 'evil', name: '<img src=x onerror=alert(1)>', route: 'javascript:alert(1)', icon: 'x" onerror="alert(1)' });
  assert.equal(evil.route, '', 'a scheme is never a route');
  assert.equal(evil.icon, '', 'a quote-bearing icon is dropped');
  assert.equal(evil.name, '<img src=x onerror=alert(1)>', 'the name is kept as TEXT — every render site escapes it');
  assert.equal(sanitizeApp({ id: 'e', route: '//evil.example/x' }).route, '', 'protocol-relative URL is off-origin');
  assert.equal(sanitizeApp({ id: 'e', route: '/apps/../system/' }).route, '', 'no traversal');
  assert.equal(sanitizeApp({ id: 'e', icon: 'https://tracker.example/p.png' }).icon, '', 'remote icons would leak presence');
  assert.equal(sanitizeApp({ id: 'e', icon: 'data:text/html;base64,PHNjcmlwdD4=' }).icon, '', 'only image data: URLs');
  assert.ok(sanitizeApp({ id: 'e', icon: 'data:image/png;base64,iVBORw0KGgo=' }).icon.startsWith('data:image/png'));
});

test('sanitizeApp strips control characters and bounds the name', () => {
  assert.equal(sanitizeApp({ id: 'e', name: 'a\u0000b\nc' }).name, 'abc');
  assert.equal(sanitizeApp({ id: 'e', name: 'x'.repeat(500) }).name.length, 80);
  assert.equal(sanitizeApp({ id: 'e' }).name, 'e', 'missing name falls back to the id');
});

// ── file.save: a download from the shell's origin, for frames that have no allow-downloads ──
test('file.save names: no path, no reserved characters, only inert types', () => {
  assert.equal(saveName('contratto firmato.pdf'), 'contratto firmato.pdf');
  assert.equal(saveName('../../etc/x.pdf'), 'x.pdf');
  assert.equal(saveName('C:\\Users\\a\\b.png'), 'b.png');
  assert.equal(saveName('a<b>:"c|?*.txt'), 'abc.txt');
  assert.equal(saveName('Lettera.docx'), 'Lettera.docx', 'Writer saves Word documents');
  for (const bad of ['x.html', 'x.svg', 'x.exe', 'x.js', 'x.docm', 'noext', '.pdf', '', null]) {
    assert.equal(saveName(bad), null, 'must refuse: ' + bad);
  }
});

test('file.save needs no declaration, hands the bytes to the shell and is rate limited', async () => {
  const got = [];
  const source = { postMessage: (m) => got.push(m) };
  const handler = createBroker({ findApp: (s) => (s === source ? { id: 'x', permissions: [] } : null),
    download: async (name, mime, bytes) => got.push({ name, mime, len: bytes.byteLength }) });
  const call = async (args) => { await handler({ data: { type: 'nucleo.broker', id: 1, method: 'file.save', args }, source, origin: 'null' }); return got.splice(0); };
  const ok = await call({ name: 'out.pdf', data: new Uint8Array([37, 80, 68, 70]) });
  assert.deepEqual(ok[0], { name: 'out.pdf', mime: 'application/pdf', len: 4 });
  assert.equal(ok[1].ok, true);
  const busy = await call({ name: 'again.pdf', data: new Uint8Array(1) });
  assert.equal(busy.length, 1, 'a second save right away never reaches the download');
  assert.equal(busy[0].error, 'busy');
});

test('file.save refuses bad names, bad data and a shell without downloads', async () => {
  const sent = [];
  const source = { postMessage: (m) => sent.push(m) };
  let n = 0;
  const handler = createBroker({ findApp: () => ({ id: 'x', permissions: [] }), download: async () => { n++; } });
  for (const args of [{ name: 'a.html', data: 'x' }, { name: 'a.pdf', data: 42 }, { name: 'a.pdf' }]) {
    sent.length = 0;
    await handler({ data: { type: 'nucleo.broker', id: 1, method: 'file.save', args }, source, origin: 'null' });
    assert.equal(sent[0].ok, false);
  }
  assert.equal(n, 0);
  const bare = createBroker({ findApp: () => ({ id: 'x', permissions: [] }) });
  sent.length = 0;
  await bare({ data: { type: 'nucleo.broker', id: 1, method: 'file.save', args: { name: 'a.pdf', data: 'x' } }, source, origin: 'null' });
  assert.equal(sent[0].error, 'unsupported');
});

// ── file.open / file.save / file.launch through the OS sheet: the user's choice is the only grant ──
test('file.save with the Save sheet: the sheet decides, a cancel writes nothing, one sheet at a time', async () => {
  const sent = [];
  const source = { postMessage: (m) => sent.push(m) };
  let answer = { where: 'device', path: '/data/Documents/out.pdf', name: 'out.pdf' };
  let release;
  const seen = [];
  const changed = [];
  const handler = createBroker({ findApp: () => ({ id: 'x', permissions: [] }), onFsChange: (p) => changed.push(p),
    pickSave: async (app, o) => { seen.push({ id: app.id, name: o.name, mime: o.mime, len: o.bytes.byteLength }); if (release) await release; return answer; } });
  const call = async (args) => { sent.length = 0; await handler({ data: { type: 'nucleo.broker', id: 1, method: 'file.save', args }, source, origin: 'null' }); return sent[0]; };
  const r = await call({ name: 'out.pdf', data: new Uint8Array(5) });
  assert.deepEqual(r && { ok: r.ok, where: r.where, name: r.name }, { ok: true, where: 'device', name: 'out.pdf' });
  assert.equal('path' in r, false, 'the app is not told where on the device');
  assert.match(r.handle, /^h[0-9a-f]{32}$/, 'a handle for "Save" next time, instead of the path');
  assert.deepEqual(seen[0], { id: 'x', name: 'out.pdf', mime: 'application/pdf', len: 5 });
  assert.deepEqual(changed, [], 'the sheet writes through the core file layer, which reports its own changes');
  answer = null;
  assert.equal((await call({ name: 'out.pdf', data: 'x' })).error, 'cancelled');
  // a second sheet while one is up is refused, not queued
  answer = { where: 'download', name: 'a.pdf' };
  let open; release = new Promise((r2) => { open = r2; });
  const first = handler({ data: { type: 'nucleo.broker', id: 2, method: 'file.save', args: { name: 'a.pdf', data: 'x' } }, source, origin: 'null' });
  sent.length = 0;
  await handler({ data: { type: 'nucleo.broker', id: 3, method: 'file.save', args: { name: 'b.pdf', data: 'x' } }, source, origin: 'null' });
  assert.equal(sent[0].error, 'busy');
  open(); await first;
});

test('file.open: only what the user picked, names without paths, types sanitised', async () => {
  const sent = [];
  const source = { postMessage: (m) => sent.push(m) };
  let asked = null;
  let files = [{ name: '../x/contratto.pdf', bytes: new ArrayBuffer(3), path: '/data/Documents/contratto.pdf' }, { name: 'C:\\a\\b.pdf', bytes: new ArrayBuffer(1) }];
  const handler = createBroker({ findApp: () => ({ id: 'x', permissions: [] }), pickOpen: async (app, o) => { asked = o; return files; } });
  const call = async (args) => { sent.length = 0; await handler({ data: { type: 'nucleo.broker', id: 1, method: 'file.open', args }, source, origin: 'null' }); return sent[0]; };
  const r = await call({ types: ['.PDF', 'pdf', '../x', 'a b', 7, 'toolongextension'], multiple: 1 });
  assert.deepEqual(asked, { types: ['pdf', '7'], multiple: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.files.map((f) => [f.name, f.where, f.data.byteLength]), [['contratto.pdf', 'device', 3], ['b.pdf', 'local', 1]]);
  assert.equal(JSON.stringify(r).includes('/data'), false, 'no device path crosses into the sandbox');
  files = null;
  assert.equal((await call({})).error, 'cancelled');
  const bare = createBroker({ findApp: () => ({ id: 'x', permissions: [] }) });
  sent.length = 0;
  await bare({ data: { type: 'nucleo.broker', id: 1, method: 'file.open', args: {} }, source, origin: 'null' });
  assert.equal(sent[0].error, 'unsupported');
});

test('file.launch: the file the shell opened the app with, or nothing', async () => {
  const sent = [];
  const source = { postMessage: (m) => sent.push(m) };
  const handler = createBroker({ findApp: () => ({ id: 'pdf-editor', permissions: [] }),
    launchFile: async (app) => (app.id === 'pdf-editor' ? { name: 'a.pdf', bytes: new ArrayBuffer(2) } : null) });
  await handler({ data: { type: 'nucleo.broker', id: 1, method: 'file.launch', args: { path: '/data/anima/teacher.json' } }, source, origin: 'null' });
  assert.equal(sent[0].ok, true);
  assert.equal(sent[0].file.name, 'a.pdf', 'an app-supplied path is ignored: only the grant counts');
  const none = createBroker({ findApp: () => ({ id: 'x', permissions: [] }) });
  sent.length = 0;
  await none({ data: { type: 'nucleo.broker', id: 1, method: 'file.launch', args: {} }, source, origin: 'null' });
  assert.deepEqual([sent[0].ok, sent[0].file], [true, null]);
});

// ── clipboard.pick and File Commander drops: the user's click (or drop) in the SHELL is the only grant ──────────
function memFs(files) {
  return { read: async (p) => (p in files ? new Uint8Array(files[p]) : null), readText: async () => null, list: async () => [] };
}
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
function clipHarness(item, files, extra = {}) {
  const sent = [];
  const source = { postMessage: (m) => sent.push(m) };
  let asked = 0;
  const handler = createBroker({ fs: memFs(files), findApp: (s) => (s === source ? { id: 'writer', permissions: [] } : null),
    pickClip: async () => { asked++; return item; }, ...extra });
  const call = async (method, args) => {
    sent.length = 0;
    await handler({ data: { type: 'nucleo.broker', id: 1, method, args }, source, origin: 'null' });
    return sent[0];
  };
  return { call, handler, asked: () => asked };
}

test('clipboard.pick needs no declaration, and gives only the entry the user picked', async () => {
  assert.equal(methodAllowed('clipboard.pick', []), true);
  const h = clipHarness({ kind: 'text', data: 'ciao' }, {});
  const r = await h.call('clipboard.pick', {});
  assert.deepEqual([r.ok, r.kind, r.text], [true, 'text', 'ciao']);
  assert.equal(h.asked(), 1, 'the shell drew the chooser');
  assert.equal((await clipHarness(null, {}).call('clipboard.pick', {})).error, 'cancelled');
  assert.equal((await clipHarness({ kind: 'text', data: 'x'.repeat(2e6) }, {}).call('clipboard.pick', {})).text.length, 1024 * 1024);
  const none = createBroker({ findApp: () => ({ id: 'x', permissions: [] }) });
  const sent = [];
  await none({ data: { type: 'nucleo.broker', id: 1, method: 'clipboard.pick', args: {} }, source: { postMessage: (m) => sent.push(m) }, origin: 'null' });
  assert.equal(sent[0].error, 'unsupported', 'a shell without the chooser says so');
});

test('clipboard.pick images: real image bytes only, from a launchable path or the shell\'s own origin', async () => {
  const r = await clipHarness({ kind: 'image', data: { path: '/data/Pictures/a.png' } }, { '/data/Pictures/a.png': PNG }).call('clipboard.pick', {});
  assert.deepEqual([r.ok, r.kind, r.files[0].name, r.files[0].mime], [true, 'image', 'image.png', 'image/png']);
  assert.equal(r.files[0].handle, undefined, 'a clipboard image is a copy: no handle onto the file');
  const svg = await clipHarness({ kind: 'image', data: { path: '/data/Pictures/a.svg' } }, { '/data/Pictures/a.svg': [...new TextEncoder().encode('<svg onload=alert(1)>')] }).call('clipboard.pick', {});
  assert.equal(svg.ok, false, 'SVG (or anything that is not a raster image) never goes through');
  const priv = await clipHarness({ kind: 'image', data: { path: '/data/anima/x.png' } }, { '/data/anima/x.png': PNG }).call('clipboard.pick', {});
  assert.equal(priv.ok, false, 'an OS private folder is never read for an app');
  let fetched = null;
  const viaUrl = clipHarness({ kind: 'image', data: { url: 'https://evil.example/x.png' } }, {}, { fetchFn: async (u) => { fetched = u; return new Response(new Uint8Array(PNG)); } });
  assert.equal((await viaUrl.call('clipboard.pick', {})).ok, false);
  assert.equal(fetched, null, 'another site is never fetched with the shell\'s session');
  const dev = clipHarness({ kind: 'image', data: { url: '/api/clipboard/image?seq=3' } }, {}, { fetchFn: async (u) => { fetched = u; return new Response(new Uint8Array(PNG)); } });
  assert.equal((await dev.call('clipboard.pick', {})).ok, true);
  assert.equal(fetched, '/api/clipboard/image?seq=3');
});

test('clipboard.pick files: shared area only, of the types asked, each with a handle for file.write', async () => {
  const files = { '/data/Documents/a.docx': [1, 2], '/data/Documents/b.txt': [3], '/data/anima/teacher.json': [4] };
  const h = clipHarness({ kind: 'files', data: { op: 'copy', paths: ['/data/Documents/a.docx', '/data/Documents/b.txt', '/data/anima/teacher.json', '/data/Documents/../anima/teacher.json', '/data/Documents/gone.docx'] } }, files);
  const r = await h.call('clipboard.pick', { types: ['docx'] });
  assert.deepEqual(r.files.map((f) => f.name), ['a.docx']);
  assert.match(r.files[0].handle, /^h[0-9a-f]{32}$/);
  const all = await h.call('clipboard.pick', {});
  assert.deepEqual(all.files.map((f) => f.name), ['a.docx', 'b.txt'], 'the key vault never, with or without types');
});

test('File Commander drops: only to an app that asked, only its types, delivered to its own frame', async () => {
  const files = { '/data/Documents/a.docx': [1], '/data/Documents/c.png': [2], '/data/system/x.docx': [3] };
  const h = clipHarness(null, files);
  const items = [{ path: '/data/Documents/a.docx' }, { path: '/data/Documents/c.png' }, { path: '/data/Documents', isDir: true }, { path: '/system/x.docx' }];
  const app = { id: 'writer', permissions: [] };
  const got = [];
  assert.equal(await h.handler.offerDrop(app, items, (m) => got.push(m)), 0, 'no dropTarget yet: nothing is read');
  assert.equal(h.handler.dropTypes('writer'), null);
  assert.deepEqual((await h.call('file.dropTarget', { types: ['.DOCX', 'odt', '../x'] })).types, ['docx', 'odt']);
  assert.deepEqual(h.handler.dropTypes('writer'), ['docx', 'odt']);
  assert.equal(await h.handler.offerDrop(app, items, (m) => got.push(m)), 1);
  assert.equal(got.length, 1);
  assert.equal(got[0].type, 'nucleo.broker.event');
  assert.equal(got[0].event, 'files');
  assert.deepEqual(got[0].files.map((f) => f.name), ['a.docx']);
  assert.equal(await h.handler.offerDrop({ id: 'other', permissions: [] }, items, () => assert.fail('another app')), 0);
  await h.call('file.dropTarget', { types: [] });
  assert.equal(h.handler.dropTypes('writer'), null, '[] stops it');
});

// ── file.save formats: "Save as type" ──
test('file.save accepts Writer\'s own .nwriter and still refuses everything runnable', () => {
  assert.equal(saveName('Lettera.nwriter'), 'Lettera.nwriter');
  for (const bad of ['x.nwriterx', 'x.nwriter.exe', 'x.nwriter.html', '.nwriter']) assert.equal(saveName(bad), null, bad);
});

test('file.save formats go to the sheet as validated bytes, and the answer says which one was written', async () => {
  const sent = [];
  const source = { postMessage: (m) => sent.push(m) };
  let seen = null;
  const handler = createBroker({ findApp: () => ({ id: 'x', permissions: [] }),
    pickSave: async (app, o) => { seen = o; return { where: 'device', path: '/data/Documents/a.nwriter', name: 'a.nwriter', format: 'nwriter' }; } });
  const call = async (args) => { sent.length = 0; await handler({ data: { type: 'nucleo.broker', id: 1, method: 'file.save', args }, source, origin: 'null' }); return sent[0]; };
  const fm = [{ ext: 'docx', label: 'Word', data: new Uint8Array([1]) }, { ext: 'nwriter', label: 'Writer', data: new Uint8Array([2, 3]) }, { ext: 'txt', data: 'hi' }];
  const r = await call({ name: 'a.docx', data: new Uint8Array([1]), formats: fm });
  assert.equal(r.ok, true);
  assert.equal(r.format, 'nwriter');
  assert.deepEqual(seen.formats.map((f) => [f.ext, f.bytes.byteLength, f.mime]), [['docx', 1, SAVE_DOCX], ['nwriter', 2, 'application/json'], ['txt', 2, 'text/plain']]);
  // one format is no choice: the sheet gets none
  await call({ name: 'a.docx', data: new Uint8Array([1]), formats: [fm[0]] });
  assert.equal(seen.formats, null);
  // a type that is not on the inert list, a repeated type or a non-bytes payload is refused whole
  for (const bad of [[fm[0], { ext: 'html', data: new Uint8Array(1) }], [fm[0], fm[0]], [fm[0], { ext: 'txt', data: 5 }]]) {
    const x = await call({ name: 'a.docx', data: new Uint8Array([1]), formats: bad });
    assert.equal(x.ok, false, JSON.stringify(bad.map((b) => b.ext)));
  }
});
