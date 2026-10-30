/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The person's own apps (shell/nucleo-myapps.js, docs/myapps.md): what ANIMA may install when asked "write me an
// app", and how it runs. Written adversarially where it matters: the page on the other side was written by a model.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { plan, parse, prompt, template, review, compose, record, describe, idFor, isMyApp, createMyApps, DIR, LANGS, CATEGORIES }
  from '../shell/nucleo-myapps.js';
import { createBroker, sanitizeApp, resolveAppPath, OS_PRIVATE } from '../shell/appbroker.js';

const ROOT = join(import.meta.dirname, '..');

// An in-memory disk with the nucleo-fs calls the module uses.
function memFs(seed = {}) {
  const files = new Map(Object.entries(seed));
  const log = [];
  return {
    files, log,
    async readText(p) { return files.has(p) ? files.get(p) : null; },
    async readJSON(p, fb = null) { const t = files.get(p); if (t == null) return fb; try { return JSON.parse(t); } catch { return fb; } },
    async write(p, d) { log.push('write ' + p); files.set(p, String(d)); return { path: p }; },
    async writeJSON(p, v) { log.push('write ' + p); files.set(p, JSON.stringify(v)); return { path: p }; },
    async mkdirp(p) { log.push('mkdir ' + p); },
    async trash(p) {
      log.push('trash ' + p);
      const gone = [...files.keys()].filter((k) => k === p || k.startsWith(p + '/'));
      if (!gone.length) { const e = new Error('nf'); e.code = 'not-found'; throw e; }
      for (const k of gone) files.delete(k);
      return { orig: p };
    },
  };
}
const goodPage = (extra = '') => `<!doctype html><html><head><title data-i18n="title">T</title><style>b{color:var(--os-accent)}</style></head>
<body><h1 data-i18n="title">T</h1><button id="b" data-i18n="go">Go</button><p id="n">0</p>
<script>NucleoApp.ready.then(async () => { let n = await NucleoApp.kv.get('n', 0);
document.getElementById('b').addEventListener('click', async () => { n++; document.getElementById('n').textContent = n; await NucleoApp.kv.set('n', n); }); });${extra}</script></body></html>`;
const STR = { en: { title: 'Counter', go: 'Count' }, it: { title: 'Contatore', go: 'Conta' } };
const answer = (html = goodPage(), strings = STR) => 'NAME: Counter\nCATEGORY: tools\nSTRINGS: ' + JSON.stringify(strings) + '\n```html\n' + html + '\n```\n';

test('a request to MAKE an app, in five languages, and what is not one', () => {
  for (const q of ["scrivi, installa e avvia un'app hello world che stampa questa scritta", 'crea una app per la spesa',
    'make me an app that counts clicks', 'write a small todo app', 'hazme una aplicación de notas', 'fais-moi une application de notes',
    'crée une app «Bonjour»', 'erstelle mir eine App mit einem Timer', 'schreib mir ein Programm, das würfelt']) {
    assert.equal((plan(q) || {}).op, 'create', q);
  }
  for (const q of ["installa l'app meteo", 'apri l\'app calcolatrice', 'make my app faster', 'come si crea un\'app?', 'how do I build an app?',
    'crea un gioco snake', 'che ore sono', '', 'scrivi una mail a Ada']) {
    assert.equal(plan(q), null, q);
  }
  assert.deepEqual(plan("rimuovi l'app ciao mondo"), { op: 'remove', name: 'ciao mondo' });
  assert.deepEqual(plan('uninstall the app «Counter»'), { op: 'remove', name: 'Counter' });
  assert.equal(plan('elimina l\'app'), null, 'no name: not ours to guess');
});

test('the built-in app: a hello world in five languages, showing the quoted text, that passes its own review', () => {
  const t = template('scrivi un\'app che stampa «Ciao Ada»');
  assert.equal(t.strings.it.text, 'Ciao Ada');
  for (const l of LANGS) assert.ok(t.strings[l].title && t.names[l], l);
  assert.equal(template('hello world app').strings.de.text, 'Hello, World!');
  assert.deepEqual(review(t), { ok: true, errors: [] });
  assert.ok(CATEGORIES.includes(t.category));
});

test('THE REVIEW: every way out of the frame is refused before anything is installed', () => {
  const bad = {
    network: ['fetch("/x")', 'new XMLHttpRequest()', 'new WebSocket("ws://h")', 'navigator.sendBeacon("/x")', 'new EventSource("/s")'],
    worker: ['new Worker("w.js")', 'navigator.serviceWorker.register("/s")'],
    storage: ['localStorage.x = 1', 'sessionStorage.getItem("a")', 'indexedDB.open("d")', 'document.cookie = "a=1"'],
    api: ['const u = "/api/fs/read"'],
    module: ['import("/nucleo-fs.js")', '\nimport fs from "/nucleo-fs.js"'],
    eval: ['eval("1")', 'new Function("return 1")', 'setTimeout("go()", 1)'],
    navigation: ['window.open("x")', 'location = "x"', 'location.href = "x"', 'location.replace("x")', 'history.pushState({}, "", "/x")'],
    parent: ['parent.postMessage({}, "*")', 'window.top.document', 'frameElement'],
    remote: ['const u = "https://evil.example/x"', ''],
  };
  for (const [code, list] of Object.entries(bad)) for (const js of list.filter(Boolean)) {
    const r = review({ html: goodPage(';' + js), strings: STR });
    assert.ok(r.errors.some((e) => e.code === code), code + ' not caught: ' + js + ' → ' + JSON.stringify(r.errors));
  }
  const html = (b) => '<!doctype html><html><body><p>x</p>' + b + '</body></html>';
  assert.equal(review({ html: html('<img src="//evil.example/p.png">') }).errors[0].code, 'remote');
  assert.equal(review({ html: html('<iframe src="/"></iframe>') }).errors[0].code, 'element');
  assert.equal(review({ html: html('<object data="x"></object>') }).errors[0].code, 'element');
  assert.equal(review({ html: html('<meta http-equiv="refresh" content="0;url=/">') }).errors[0].code, 'element');
  assert.equal(review({ html: html('<form action="/x"></form>') }).errors[0].code, 'element');
  assert.equal(review({ html: html('<script src="/apps/x/a.js"></script>') }).errors[0].code, 'script_src');
  assert.equal(review({ html: html('<p data-i18n="nope"></p>') }).errors[0].code, 'strings');
  assert.equal(review({ html: 'just text' }).errors[0].code, 'no_html');
  assert.equal(review({ html: html('x'.repeat(100 * 1024)) }).errors[0].code, 'too_large');
  // the SVG namespace is not a remote URL, the bridge is not an outside script, a <link> is dropped (not refused)
  assert.ok(review({ html: html('<svg xmlns="http://www.w3.org/2000/svg"></svg><script src="/nucleo-app.js"></script><link rel="stylesheet" href="https://fonts.example/f.css">') }).ok);
  // a parser, when the caller has one
  const r = review({ html: goodPage('}}}'), strings: STR }, { checkSyntax: (c) => ({ ok: !c.includes('}}}'), error: 'Unexpected token' }) });
  assert.deepEqual(r.errors.map((e) => e.code), ['syntax']);
});

test('the document a window runs: the bridge first in <head>, nothing that would change where it comes from', () => {
  const d = compose('<html><head><base href="https://evil/"><meta http-equiv="Content-Security-Policy" content="x"><script src="/nucleo-app.js"></script></head><body>x</body></html>');
  assert.match(d, /^<!doctype html>/i);
  assert.equal((d.match(/nucleo-app\.js/g) || []).length, 1);
  assert.ok(d.indexOf('/nucleo-app.js') < d.indexOf('<body>'));
  assert.ok(!/<base\b/i.test(d) && !/http-equiv/i.test(d));
  assert.match(compose('<p>x</p>', { bridge: '/nucleo-app.js' }), /<head><meta charset="utf-8"><script src="\/nucleo-app\.js"><\/script><\/head>/);
});

test('a model\'s answer becomes a package; a small model\'s untidy answer still does', () => {
  const p = parse(answer());
  assert.equal(p.name, 'Counter');
  assert.equal(p.category, 'tools');
  assert.equal(p.strings.it.go, 'Conta');
  assert.equal(p.strings.de.go, 'Count', 'a language the model left out speaks English, never raw keys');
  assert.ok(review(p).ok);
  assert.equal(parse(answer().replace('CATEGORY: tools', 'CATEGORY: Games')).category, 'games');
  const sloppy = parse('Sure! **NAME:** Contatore\nCATEGORY: Weird\n' + goodPage() + '\nHope it helps');
  assert.equal(sloppy.name, 'Contatore');
  assert.equal(sloppy.category, 'tools', 'not an allowed category → tools');
  assert.equal(parse('I cannot do that.'), null);
  const pr = prompt('a counter', { lang: 'it' });
  assert.ok(pr.system.length + pr.user.length < 2400, 'small models: the instructions stay short');
  assert.match(pr.user, /Language of the user: it/);
});

test('install: a folder of its own, the index written LAST, versions that only go up', async () => {
  const dfs = memFs();
  const M = createMyApps({ fs: dfs, now: () => Date.UTC(2026, 9, 30) });
  const pkg = parse(answer());
  const r = await M.install(pkg);
  assert.equal(r.id, 'my.counter');
  assert.equal(r.version_code, 1);
  assert.equal(dfs.log[dfs.log.length - 1], 'write ' + DIR + '/index.json', 'the index last: never an app in Start without its files');
  for (const l of LANGS) assert.ok(dfs.files.has(DIR + '/my.counter/www/i18n.' + l + '.json'), l);
  const mf = JSON.parse(dfs.files.get(DIR + '/my.counter/manifest.json'));
  assert.deepEqual([mf.created_by, mf.permissions, mf.runtime], ['agent', [], 'web']);
  for (const p of dfs.files.keys()) assert.ok(p.startsWith(DIR + '/'), 'never outside the folder: ' + p);
  await assert.rejects(M.install(pkg), (e) => e.code === 'exists', 'no silent overwrite');
  const u = await M.install(pkg, { update: true });
  assert.deepEqual([u.version_code, u.updated], [2, true]);
  assert.equal((await M.list()).length, 1);
  assert.equal((await M.list())[0].version, '1.0.1');
  await assert.rejects(M.install({ html: '<p>x</p><script>fetch("/x")</script>' }), (e) => e.code === 'review');
  await assert.rejects(M.install(pkg, { id: 'notepad' }), (e) => e.code === 'bad-id', 'never the id of a system app');
  await assert.rejects(M.install(pkg, { id: 'my.../x' }), (e) => e.code === 'bad-id');
});

test('an index that exists but cannot be read is never written over (it would drop every other app)', async () => {
  const dfs = memFs({ [DIR + '/index.json']: '{"apps": [ {"id": "my.a"' });
  const M = createMyApps({ fs: dfs });
  await assert.rejects(M.install(template('x')), (e) => e.code === 'index');
  assert.equal(dfs.files.get(DIR + '/index.json'), '{"apps": [ {"id": "my.a"');
  assert.deepEqual(await M.list(), []);
});

test('remove: only one of the person\'s apps, index first, the folder to the bin', async () => {
  const dfs = memFs();
  const M = createMyApps({ fs: dfs });
  await M.install(template('x'));
  await M.install(parse(answer()));
  dfs.log.length = 0;
  await M.remove('my.hello-world');
  assert.deepEqual(dfs.log, ['write ' + DIR + '/index.json', 'trash ' + DIR + '/my.hello-world', 'trash /data/apps/my.hello-world']);
  assert.deepEqual((await M.list()).map((a) => a.id), ['my.counter']);
  await assert.rejects(M.remove('notepad'), (e) => e.code === 'bad-id');
  await assert.rejects(M.remove('my.nothing'), (e) => e.code === 'not-found');
  assert.equal((await M.find('contatore')).id, 'my.counter', 'found by its name in any language');
  assert.equal(await M.find('calcolatrice'), null);
});

test('make: the model once, once more only to fix what the review refused, the built-in app without a model', async () => {
  const M = createMyApps({ fs: memFs() });
  const steps = [];
  let asks = 0;
  const ok = await M.make('make me a counter app', { lang: 'en', onStep: (s) => steps.push(s), llm: async () => { asks++; return { text: answer(), model: 'gemma' }; } });
  assert.deepEqual([ok.ok, ok.source, ok.model, ok.id, asks], [true, 'model', 'gemma', 'my.counter', 1]);
  asks = 0;
  const seen = [];
  const fixed = await M.make('a counter', { llm: async (s, u) => { seen.push(u); return ++asks === 1 ? answer(goodPage(';localStorage.n=1')) : answer(); } });
  assert.deepEqual([fixed.ok, asks], [true, 2]);
  assert.match(seen[1], /localStorage/, 'the second ask names the broken rule');
  const refused = await M.make('a counter', { llm: async () => answer(goodPage(';fetch("/x")')) });
  assert.deepEqual([refused.ok, refused.pkg, refused.review.errors[0].code], [false, undefined, 'network']);
  const down = await M.make('a counter', { llm: async () => { throw Object.assign(new Error('x'), { code: 'daily_limit' }); } });
  assert.deepEqual([down.ok, down.source, down.error], [true, 'template', 'daily_limit']);
  const none = await M.make('hello world');
  assert.deepEqual([none.ok, none.source, none.error], [true, 'template', '']);
  assert.ok(steps.includes('write') && steps.includes('review'));
});

test('describe: what the person reads before saying yes (the code included), and the card', () => {
  const t = (k, v) => k + (v ? JSON.stringify(v) : '');
  const made = { ok: true, pkg: parse(answer()), source: 'model', model: 'gemma', id: 'my.counter', existing: null, review: { ok: true, errors: [] } };
  const d = describe(made, { t, lang: 'it' });
  assert.match(d.reply, /myapps_written\{"name":"Contatore","model":"gemma"\}/);
  assert.match(d.reply, /myapps_safety/);
  assert.match(d.reply, /```html\n<!doctype html>/);
  assert.deepEqual([d.card.kind, d.card.op, d.card.id, d.card.title], ['myapp', 'install', 'my.counter', 'Contatore']);
  const up = describe({ ...made, existing: { version: '1.0.0', version_code: 1 } }, { t, lang: 'en' });
  assert.match(up.reply, /myapps_update\{"name":"Counter","from":"1.0.0","to":"1.0.1"\}/);
  const no = describe({ ok: false, review: { errors: [{ code: 'network' }, { code: 'storage' }] } }, { t });
  assert.equal(no.card, null);
  assert.match(no.reply, /myapps_r_network, myapps_r_storage/);
});

test('every text this skill shows exists in all five languages', () => {
  const keys = new Set();
  const src = readFileSync(join(ROOT, 'shell', 'nucleo-myapps.js'), 'utf8');
  for (const m of src.matchAll(/t\('(myapps_[a-z_]+[a-z])'/g)) keys.add(m[1]);
  for (const m of src.matchAll(/\['([a-z_]+)', \//g)) keys.add('myapps_r_' + m[1]);       // the review's codes
  for (const c of ['no_html', 'too_large', 'strings', 'syntax']) keys.add('myapps_r_' + c);
  for (const c of CATEGORIES) keys.add('myapps_cat_' + c);
  for (const k of ['myapps_install_open', 'myapps_installed', 'myapps_updated', 'myapps_failed', 'myapps_expired', 'myapps_remove_ask',
    'myapps_remove_btn', 'myapps_removed', 'myapps_card_mine', 'myapps_trace', 'myapps_step_write', 'myapps_step_fix', 'myapps_step_review']) keys.add(k);
  for (const l of LANGS) {
    const cat = JSON.parse(readFileSync(join(ROOT, 'shell', 'i18n', 'core.' + l + '.json'), 'utf8'));
    for (const k of keys) assert.ok(typeof cat[k] === 'string' && cat[k].trim(), l + ': ' + k);
  }
});

test('the record Start shows: no origin, no permission, always the person\'s', () => {
  const r = record({ id: 'my.counter', name: 'Counter', names: { it: 'Contatore' }, category: 'nope' }, { route: '/local-app.html' });
  assert.deepEqual([r.local, r.created_by, r.trust, r.permissions, r.category, r.route], [true, 'agent', 'sandbox', [], 'tools', '/local-app.html']);
  assert.match(r.icon, /^data:image\/svg\+xml;base64,/);
  assert.equal(record({ id: 'notepad', name: 'x' }), null);
  assert.ok(sanitizeApp(r).icon, 'the inline icon survives the shell\'s record policy');
  assert.equal(sanitizeApp({ id: 'evil', name: 'x', local: true }).local, undefined, 'only the shell marks an app as the person\'s');
  assert.ok(isMyApp(idFor('Ciao mondo!')) && idFor('Ciao mondo!') === 'my.ciao-mondo');
});

test('their folder is the OS\'s: no app reaches it, with any permission', () => {
  assert.ok(OS_PRIVATE.includes(DIR));
  for (const perms of [['storage.app'], ['storage.shared']]) {
    assert.equal(resolveAppPath('my.counter', perms, DIR + '/my.counter/www/index.html'), null);
    assert.equal(resolveAppPath('x', perms, DIR + '/index.json'), null);
  }
});

test('the broker: app.doc and the app\'s strings only for an app the shell marked as the person\'s', async () => {
  const dfs = memFs();
  const M = createMyApps({ fs: dfs });
  await M.install(parse(answer()));
  const sent = [];
  const source = { postMessage: (m) => sent.push(m) };
  let app = null;
  const fetchFn = async (u) => ({ ok: /core\.(en|it)\.json$/.test(u), status: 200, text: async () => JSON.stringify({ ok: 'OK' }) });
  const handler = createBroker({ fetchFn, fs: dfs, findApp: (s) => (s === source ? app : null), getLang: () => 'it' });
  const call = async (method, args = {}) => { sent.length = 0; await handler({ data: { type: 'nucleo.broker', id: 1, method, args }, source, origin: 'null' }); return sent[0]; };

  app = { id: 'my.counter', local: true, permissions: [] };
  const d = await call('app.doc', { bridge: '/nucleo-app.js' });
  assert.equal(d.ok, true);
  assert.match(d.html, /<script src="\/nucleo-app\.js"><\/script>/);
  assert.match((await call('app.doc', { bridge: 'https://evil.example/nucleo-app.js' })).html, /<script src="\/nucleo-app\.js">/, 'the bridge is a local path or the default');
  const s = await call('app.i18n', { lang: 'it' });
  assert.deepEqual([s.strings.go, s.strings.title, s.strings.ok], ['Conta', 'Contatore', 'OK']);

  app = { id: 'my.counter', permissions: [] };                                 // the same id, not marked by the shell
  assert.deepEqual([(await call('app.doc')).ok, (await call('app.doc')).error], [false, 'denied: app.doc']);
  app = { id: 'notepad', local: true, permissions: ['storage.shared'] };          // marked, but not an id of the person's
  assert.equal((await call('app.doc')).ok, false);
  app = { id: 'my.gone', local: true, permissions: [] };
  assert.deepEqual([(await call('app.doc')).ok, (await call('app.doc')).error], [false, 'not-found']);
});

test('the page that runs them: its own policy, no network, the bridge path written literally', () => {
  const h = readFileSync(join(ROOT, 'shell', 'local-app.html'), 'utf8');
  const csp = (/http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(h) || [])[1] || '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /script-src 'unsafe-inline' 'self';/);
  assert.ok(!/unsafe-eval|https?:/.test(csp));
  assert.match(h, /method: 'app\.doc', args: \{ bridge: '\/nucleo-app\.js' \}/);
  assert.match(h, /e\.source !== window\.parent/, 'only the shell answers it');
});
