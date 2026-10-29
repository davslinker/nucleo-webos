/* SPDX-License-Identifier: AGPL-3.0-or-later */
// What a sandboxed app (web apps channel) gets back from the shell: its own small state (kv.*), its own
// strings (app.i18n), the language and theme (sys.info + pushed events). Written adversarially like
// appbroker.test.mjs: the app on the other side was signed by us, but these are the walls that hold if a
// signing key ever leaks.
//
//   node --test tests/sandboxed-apps.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBroker, brokerEvent, themeInfo, kvPath, KV_MAX_BYTES, KV_MAX_KEYS } from '../shell/appbroker.js';

// A device in memory: the file API the broker uses, the public catalogs, and a record of every request.
function fakeDevice(files = {}) {
  const fs = new Map(Object.entries(files));
  const log = [];
  let inflight = 0, maxInflight = 0, failWrites = false;
  const fetchFn = async (url, opts = {}) => {
    inflight++; maxInflight = Math.max(maxInflight, inflight);
    await new Promise((r) => setTimeout(r, 2));                  // a real round-trip, so overlaps would show
    try {
      const u = new URL(url, 'http://device');
      const method = opts.method || 'GET';
      log.push(method + ' ' + u.pathname + (u.search ? u.search : ''));
      const path = u.searchParams.get('path');
      if (u.pathname === '/api/fs/read') return fs.has(path) ? new Response(fs.get(path)) : new Response('no', { status: 404 });
      if (u.pathname === '/api/fs/write') {
        if (failWrites) return new Response('full', { status: 507 });
        fs.set(path, typeof opts.body === 'string' ? opts.body : await new Response(opts.body).text()); return new Response('ok');
      }
      if (u.pathname === '/api/fs/mkdir') return new Response('ok');
      // what the core file layer (nucleo-fs.js) needs for its atomic replace
      if (u.pathname === '/api/fs/list') {
        const dir = path.replace(/\/+$/, '');
        const entries = [...fs.keys()].filter((k) => k.startsWith(dir + '/') && !k.slice(dir.length + 1).includes('/'))
          .map((k) => ({ name: k.slice(dir.length + 1), type: 'file', size: new TextEncoder().encode(fs.get(k)).byteLength }));
        return Response.json({ entries });
      }
      if (u.pathname === '/api/fs/move') {
        const from = u.searchParams.get('from'), to = u.searchParams.get('to');
        if (!fs.has(from) || fs.has(to)) return new Response('no', { status: 400 });
        fs.set(to, fs.get(from)); fs.delete(from); return new Response('ok');
      }
      if (u.pathname === '/api/fs/delete') return fs.delete(path) ? new Response('ok') : new Response('no', { status: 404 });
      return fs.has(u.pathname) ? new Response(fs.get(u.pathname)) : new Response('no', { status: 404 });
    } finally { inflight--; }
  };
  return { fs, log, fetchFn, get maxInflight() { return maxInflight; }, set failWrites(v) { failWrites = v; } };
}

function harness(dev, { lang = 'it', theme = null } = {}) {
  const apps = new Map();
  const broker = createBroker({ fetchFn: dev.fetchFn, findApp: (src) => apps.get(src) || null, getLang: () => lang, getTheme: () => theme });
  let n = 0;
  return {
    frame(id, permissions = []) {
      const replies = new Map();
      const src = { postMessage: (m) => replies.set(m.id, m) };
      apps.set(src, { id, permissions });
      return async (method, args) => {
        const mid = ++n;
        await broker({ data: { type: 'nucleo.broker', id: mid, method, args }, source: src });
        return replies.get(mid);
      };
    },
  };
}

const CATALOGS = {
  '/i18n/core.en.json': JSON.stringify({ save: 'Save', cancel: 'Cancel' }),
  '/i18n/core.it.json': JSON.stringify({ _lang: 'it', save: 'Salva' }),
  '/apps/scoreboard/i18n.en.json': JSON.stringify({ _lang: 'en', title: 'Scoreboard', players: { one: '{count} player', other: '{count} players' }, only_en: 'E' }),
  '/apps/scoreboard/i18n.it.json': JSON.stringify({ _lang: 'it', title: 'Segnapunti', players: { one: '{count} giocatore', other: '{count} giocatori' } }),
  '/apps/other/i18n.it.json': JSON.stringify({ title: 'NOT YOURS' }),
};

// ── kv.* ──────────────────────────────────────────────────────────────────────────────────────────────
test('kv: what an app saves is on the device, in its own file, and survives a new shell', async () => {
  const dev = fakeDevice();
  const call = harness(dev).frame('scoreboard');
  assert.equal((await call('kv.set', { key: 'state', value: { players: [{ name: 'Ada', score: 3 }] } })).ok, true);
  assert.deepEqual(JSON.parse(dev.fs.get(kvPath('scoreboard'))), { state: { players: [{ name: 'Ada', score: 3 }] } });
  const again = harness(dev).frame('scoreboard');                 // the user reloads the browser
  assert.deepEqual((await again('kv.get', { key: 'state' })).value, { players: [{ name: 'Ada', score: 3 }] });
  assert.deepEqual((await again('kv.all')).values, { state: { players: [{ name: 'Ada', score: 3 }] } });
  assert.equal((await again('kv.remove', { key: 'state' })).ok, true);
  assert.equal((await again('kv.get', { key: 'state' })).value, null);
});

test('kv: one app can never see or touch another app\'s state', async () => {
  const dev = fakeDevice({ [kvPath('authenticator')]: JSON.stringify({ secret: 'TOTP-SEED' }) });
  const h = harness(dev);
  const evil = h.frame('scoreboard');
  assert.equal((await evil('kv.get', { key: 'secret' })).value, null);
  assert.deepEqual((await evil('kv.all')).values, {});
  await evil('kv.set', { key: 'secret', value: 'overwritten?' });
  assert.deepEqual(JSON.parse(dev.fs.get(kvPath('authenticator'))), { secret: 'TOTP-SEED' }, 'untouched');
  for (const line of dev.log.filter((l) => l.includes('/api/fs/'))) {
    assert.ok(!line.includes('authenticator'), 'the broker never even asked for another app\'s file: ' + line);
  }
});

test('kv: keys cannot carry paths, hidden names or __proto__', async () => {
  const call = harness(fakeDevice()).frame('x');
  for (const key of ['../other/kv', 'a/b', '', '__proto__', '_hidden', '.dot', 'x'.repeat(65), 'sp ace', null, 42]) {
    const r = await call('kv.set', { key, value: 1 });
    assert.equal(r.ok, false, 'must refuse key ' + JSON.stringify(key));
  }
  assert.deepEqual((await call('kv.all')).values, {});
});

test('kv: bounded — too big, too many keys or not JSON is refused and changes nothing', async () => {
  const dev = fakeDevice();
  const call = harness(dev).frame('x');
  await call('kv.set', { key: 'keep', value: 'me' });
  assert.equal((await call('kv.set', { key: 'big', value: 'x'.repeat(KV_MAX_BYTES) })).ok, false);
  assert.equal((await call('kv.set', { key: 'fn', value: undefined })).ok, false);
  for (let i = 1; i < KV_MAX_KEYS; i++) await call('kv.set', { key: 'k' + i, value: i });
  assert.equal((await call('kv.set', { key: 'one-too-many', value: 1 })).ok, false);
  const all = (await call('kv.all')).values;
  assert.equal(Object.keys(all).length, KV_MAX_KEYS);
  assert.equal(all.keep, 'me');
  assert.ok(JSON.parse(dev.fs.get(kvPath('x'))).keep === 'me');
});

test('kv: a burst of saves is a handful of writes, never two device requests at once, ending on the last state', async () => {
  const dev = fakeDevice(CATALOGS);
  const h = harness(dev);
  const call = h.frame('x');
  await call('kv.get', { key: 'warm' });                            // first read done
  // Another window opening at the same moment: its catalog reads share the one door with the writes.
  const other = ['scoreboard', 'a', 'b', 'c'].map((id) => h.frame(id)('app.i18n', {}));
  await Promise.all([...other, ...Array.from({ length: 20 }, (_, i) => call('kv.set', { key: 'score', value: i }))]);
  const writes = dev.log.filter((l) => l.startsWith('POST /api/fs/write')).length;
  assert.ok(writes <= 3, `20 taps cost ${writes} writes`);
  assert.equal(dev.maxInflight, 1, 'the device never had two broker requests at once');
  assert.equal(JSON.parse(dev.fs.get(kvPath('x'))).score, 19);
});

test('kv: a failed write is reported, and the app does not believe it saved', async () => {
  const dev = fakeDevice();
  const call = harness(dev).frame('x');
  await call('kv.set', { key: 'a', value: 1 });
  dev.failWrites = true;
  const r = await call('kv.set', { key: 'a', value: 2 });
  assert.equal(r.ok, false);
  assert.equal((await call('kv.get', { key: 'a' })).value, 1);
});

test('kv: a damaged file starts over instead of wedging the app', async () => {
  const dev = fakeDevice({ [kvPath('x')]: '{not json' });
  const call = harness(dev).frame('x');
  assert.deepEqual((await call('kv.all')).values, {});
  assert.equal((await call('kv.set', { key: 'a', value: 1 })).ok, true);
});

// ── app.i18n ──────────────────────────────────────────────────────────────────────────────────────────

test('app.i18n: core under the app, English under the language — like nucleo-i18n.js', async () => {
  const call = harness(fakeDevice(CATALOGS)).frame('scoreboard');
  const r = await call('app.i18n', {});
  assert.equal(r.ok, true);
  assert.equal(r.lang, 'it');
  assert.deepEqual(r.strings, {
    save: 'Salva', cancel: 'Cancel', title: 'Segnapunti', only_en: 'E',
    players: { one: '{count} giocatore', other: '{count} giocatori' },
  });
});

test('app.i18n: an app gets its own strings only, and a crafted language opens no file', async () => {
  const dev = fakeDevice(CATALOGS);
  const call = harness(dev).frame('scoreboard');
  for (const lang of ['../other', 'it/../../other', '../../data/anima/teacher', 'IT', 'ita']) {
    const r = await call('app.i18n', { lang });
    assert.equal(r.lang, 'it', 'falls back to the OS language for ' + lang);
    assert.notEqual(r.strings.title, 'NOT YOURS');
  }
  for (const line of dev.log) {
    assert.match(line, /^GET \/(i18n\/core|apps\/scoreboard\/i18n)\.[a-z]{2}\.json$/, 'unexpected request: ' + line);
  }
});

test('app.i18n: cached per app and language, so reopening a window costs the device nothing', async () => {
  const dev = fakeDevice(CATALOGS);
  const h = harness(dev);
  await h.frame('scoreboard')('app.i18n', {});
  const before = dev.log.length;
  await h.frame('scoreboard')('app.i18n', {});
  assert.equal(dev.log.length, before);
  await h.frame('scoreboard')('app.i18n', { lang: 'en' });
  assert.ok(dev.log.length > before, 'another language is another fetch');
});

test('app.i18n: missing catalogs are an empty map, not an error', async () => {
  const r = await harness(fakeDevice()).frame('nothing')('app.i18n', {});
  assert.deepEqual(r, { type: 'nucleo.broker.reply', id: r.id, ok: true, lang: 'it', strings: {} });
});

// ── language and theme ───────────────────────────────────────────────────────────────────────────────
test('sys.info: the language and a sanitised theme, nothing else of the shell', async () => {
  const theme = { theme: 'light', accent: 'red;background:url(//evil)', fontSize: 'calc(100vw)', wallpaper: '/me.jpg' };
  const r = await harness(fakeDevice(), { lang: 'de', theme }).frame('x')('sys.info', {});
  assert.deepEqual(r.theme, { mode: 'light', accent: '#4ea1ff', fontSize: '14px' });
  assert.equal(r.lang, 'de');
});

test('pushed events carry only what they name', () => {
  assert.deepEqual(brokerEvent('lang', { lang: 'fr' }), { type: 'nucleo.broker.event', event: 'lang', lang: 'fr' });
  assert.deepEqual(brokerEvent('theme', { theme: themeInfo({ theme: 'dark', accent: '#abcdef', fontSize: '15px' }) }),
    { type: 'nucleo.broker.event', event: 'theme', theme: { mode: 'dark', accent: '#abcdef', fontSize: '15px' } });
});

// ── file.write handles and appfs.*: through the core file layer ─────────────────────────────────────────
test('file.write: only a handle the user granted to THIS app writes, and only that file', async () => {
  const dev = fakeDevice({ '/data/Documents/a.pdf': 'old' });
  const apps = new Map();
  const broker = createBroker({ fetchFn: dev.fetchFn, findApp: (src) => apps.get(src) || null,
    pickOpen: async () => [{ name: 'a.pdf', bytes: new TextEncoder().encode('old').buffer, path: '/data/Documents/a.pdf' }] });
  const frame = (id) => {
    const replies = new Map(); let n = 0;
    const src = { postMessage: (m) => replies.set(m.id, m) };
    apps.set(src, { id, permissions: [] });
    return async (method, args) => { const id2 = ++n; await broker({ data: { type: 'nucleo.broker', id: id2, method, args }, source: src }); return replies.get(id2); };
  };
  const pdf = frame('pdf-editor'), other = frame('scoreboard');
  const opened = await pdf('file.open', { types: ['pdf'] });
  const h = opened.files[0].handle;
  assert.match(h, /^h[0-9a-f]{32}$/);
  assert.equal((await other('file.write', { handle: h, data: 'stolen' })).error, 'bad handle', 'another app cannot use it');
  assert.equal((await pdf('file.write', { handle: 'h' + '0'.repeat(32), data: 'x' })).error, 'bad handle');
  assert.equal((await pdf('file.write', { handle: '/data/Documents/a.pdf', data: 'x' })).error, 'bad handle', 'a path is not a handle');
  const ok = await pdf('file.write', { handle: h, data: 'new signed' });
  assert.deepEqual([ok.ok, ok.name, ok.where], [true, 'a.pdf', 'device']);
  assert.equal(dev.fs.get('/data/Documents/a.pdf'), 'new signed');
  assert.deepEqual([...dev.fs.keys()], ['/data/Documents/a.pdf'], 'atomic: no temporary file left');
});

test('appfs: an app\'s own binary files, confined, bounded and listed', async () => {
  const dev = fakeDevice({ '/data/apps/other/files/secret.png': 'NOT YOURS' });
  const call = harness(dev).frame('pdf-editor');
  for (const name of ['../other/files/secret.png', 'a/b.png', '.hidden', '', null, 'x'.repeat(97)]) {
    assert.equal((await call('appfs.write', { name, data: 'x' })).error, 'bad name', JSON.stringify(name));
  }
  assert.equal((await call('appfs.write', { name: 'firma-1.png', data: new Uint8Array([80, 78, 71, 33]) })).ok, true);   // ASCII: the fake device keeps text
  assert.equal(dev.fs.has('/data/apps/pdf-editor/files/firma-1.png'), true);
  const back = await call('appfs.read', { name: 'firma-1.png' });
  assert.equal(back.data.byteLength, 4);
  assert.equal((await call('appfs.read', { name: 'nope.png' })).data, null);
  assert.deepEqual((await call('appfs.list')).entries.map((e) => e.name), ['firma-1.png']);
  assert.equal((await call('appfs.remove', { name: 'firma-1.png' })).removed, true);
  assert.deepEqual((await call('appfs.list')).entries, []);
  assert.equal(dev.fs.get('/data/apps/other/files/secret.png'), 'NOT YOURS');
});
