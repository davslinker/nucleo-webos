/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Stored-state migrations (shell/migrations.js): an update from any older web OS keeps the user's data.
// A fake device (in-memory files behind /api/fs) and a fake localStorage; every request is logged, so the
// device discipline (one read when nothing is pending) is measured, not assumed.
//
//   node --test tests/migrations.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MIGRATIONS, DEVICE_LOG, BROWSER_KEY, createContext, runMigrations, _resetForTests } from '../shell/migrations.js';
import { createBroker, kvPath } from '../shell/appbroker.js';

const SETTINGS = '/system/config/settings.json';
const SB_KV = kvPath('scoreboard');
const SB_OLD = { players: [{ id: 'a1', name: 'Ada', score: 12 }, { id: 'b2', name: 'Bob', score: 7 }], target: 21, sort: true };

function fakeDevice(files = {}) {
  const fs = new Map(Object.entries(files));
  const log = [];
  const fail = { read: new Set(), write: new Set() };
  const fetchFn = async (url, opts = {}) => {
    await new Promise((r) => setTimeout(r, 1));
    const u = new URL(url, 'http://device');
    const method = opts.method || 'GET';
    const path = u.searchParams.get('path');
    log.push(method + ' ' + u.pathname + ' ' + path);
    if (u.pathname === '/api/fs/read') {
      if (fail.read.has(path)) return new Response('busy', { status: 503 });
      return fs.has(path) ? new Response(fs.get(path)) : new Response('no', { status: 404 });
    }
    if (u.pathname === '/api/fs/write') {
      // a write to the core layer's temporary twin of a failing file fails too (nucleo-fs.js writes atomically)
      const tmpOfFailing = /\/\.~nfs[a-z0-9]{5}$/.test(path) && [...fail.write].some((f) => f.slice(0, f.lastIndexOf('/')) === path.slice(0, path.lastIndexOf('/')));
      if (fail.write.has(path) || tmpOfFailing) return new Response('full', { status: 507 });
      fs.set(path, typeof opts.body === 'string' ? opts.body : await new Response(opts.body).text()); return new Response('ok');
    }
    if (u.pathname === '/api/fs/mkdir') return new Response('ok');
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
    return new Response('no', { status: 404 });
  };
  return { fs, log, fail, fetchFn, reads: (p) => log.filter((l) => l === 'GET /api/fs/read ' + p).length };
}

function fakeStorage(items = {}) {
  const m = new Map(Object.entries(items));
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

const quiet = { info() {}, warn() {} };
const capsOf = (edition, source = 'device') => ({ info: async () => ({ source, edition, caps: [] }) });

function setup({ files = {}, items = {}, edition = 'cardputer', caps, bootLang, kvSeed, changed } = {}) {
  const dev = fakeDevice(files);
  const storage = fakeStorage(items);
  const ctx = () => createContext({ fetchFn: dev.fetchFn, storage, caps: caps || capsOf(edition), logger: quiet, bootLang, kvSeed, onChange: changed });
  const run = (opts = {}) => runMigrations({ ctx: ctx(), once: false, isPaired: () => true, ...opts });
  return { dev, storage, run, ctx };
}
const deviceLog = (dev) => JSON.parse(dev.fs.get(DEVICE_LOG));
const browserLog = (storage) => JSON.parse(storage.getItem(BROWSER_KEY));

beforeEach(() => _resetForTests());

// ── the runner ────────────────────────────────────────────────────────────────────────────────────────
test('registry: unique ids, a known scope, a description and a run() each', () => {
  const ids = new Set();
  for (const m of MIGRATIONS) {
    assert.ok(/^[a-z0-9][a-z0-9.-]*$/.test(m.id), m.id);
    assert.ok(!ids.has(m.id), 'duplicate ' + m.id); ids.add(m.id);
    assert.ok(m.scope === 'device' || m.scope === 'browser', m.id);
    assert.ok(typeof m.description === 'string' && m.description.length > 20, m.id);
    assert.equal(typeof m.run, 'function');
  }
});

test('nothing runs before pairing: no request, no storage write', async () => {
  const { dev, storage, run } = setup({ items: { 'scoreboard.v1': JSON.stringify(SB_OLD) } });
  const r = await run({ isPaired: () => false });
  assert.equal(r.state, 'unpaired');
  assert.deepEqual(dev.log, []);
  assert.equal(storage.getItem(BROWSER_KEY), null);
  assert.equal(dev.fs.has(SB_KV), false);
});

test('runs once per page load', async () => {
  const { dev, ctx } = setup();
  const first = await runMigrations({ ctx: ctx(), isPaired: () => true });
  assert.equal(first.state, 'done');
  const n = dev.log.length;
  const second = await runMigrations({ ctx: ctx(), isPaired: () => true });
  assert.equal(second.state, 'already-ran');
  assert.equal(dev.log.length, n);
});

test('first run records every id; the next boot makes exactly one read of migrations.json and nothing else', async () => {
  const { dev, storage, run } = setup();
  const r = await run();
  assert.deepEqual(r.failed, []);
  const dev1 = deviceLog(dev), br1 = browserLog(storage);
  for (const m of MIGRATIONS) assert.ok((m.scope === 'device' ? dev1 : br1).done[m.id], 'recorded ' + m.id);
  dev.log.length = 0;
  const again = await run();
  assert.deepEqual(again.ran, []);
  assert.deepEqual(dev.log, ['GET /api/fs/read ' + DEVICE_LOG]);
});

test('every migration is idempotent: run with its id forgotten, nothing changes', async () => {
  const { dev, storage, run } = setup({
    edition: 'handheld', bootLang: 'de',
    files: { [SETTINGS]: JSON.stringify({ device: { name: 'x' }, ui: { theme: 'light' } }) },
    items: { 'scoreboard.v1': JSON.stringify(SB_OLD), nucleo_browser_settings: JSON.stringify({ searchEngine: 'ddg' }) },
  });
  await run();
  const files = new Map(dev.fs), items = new Map(storage.m);
  dev.fs.delete(DEVICE_LOG); storage.removeItem(BROWSER_KEY);
  await run();
  for (const [k, v] of files) if (k !== DEVICE_LOG) assert.equal(dev.fs.get(k), v, k);
  for (const [k, v] of items) if (k !== BROWSER_KEY) assert.equal(storage.getItem(k), v, k);
});

test('a failing migration does not stop the others, is not recorded, and is retried next boot', async () => {
  let calls = 0, flaky = true;
  const list = [
    { id: 'a-browser', scope: 'browser', description: 'browser step that works', run: () => 'ok' },
    { id: 'b-device', scope: 'device', description: 'device step that fails once', run: () => { calls++; if (flaky) throw new Error('boom'); return 'ok'; } },
    { id: 'c-device', scope: 'device', description: 'device step that works', run: () => 'ok' },
  ];
  const { dev, storage, run } = setup();
  const r1 = await run({ migrations: list });
  assert.equal(r1.state, 'partial');
  assert.deepEqual(r1.failed.map((f) => f.id), ['b-device']);
  assert.deepEqual(r1.ran.map((x) => x.id), ['a-browser', 'c-device']);
  assert.ok(deviceLog(dev).done['c-device']);
  assert.equal(deviceLog(dev).done['b-device'], undefined);
  assert.ok(browserLog(storage).done['a-browser']);
  flaky = false;
  const r2 = await run({ migrations: list });
  assert.deepEqual(r2.ran.map((x) => x.id), ['b-device']);
  assert.equal(calls, 2);
  assert.ok(deviceLog(dev).done['b-device'] && deviceLog(dev).done['c-device']);
});

test('migrations.json unreadable (busy device): device steps wait, browser steps still run, nothing is overwritten', async () => {
  const list = [
    { id: 'a-browser', scope: 'browser', description: 'browser step that works', run: () => 'ok' },
    { id: 'b-device', scope: 'device', description: 'device step', run: () => { throw new Error('must not run'); } },
  ];
  const { dev, storage, run } = setup({ files: { [DEVICE_LOG]: JSON.stringify({ version: 1, done: { old: 'x' } }) } });
  dev.fail.read.add(DEVICE_LOG);
  const r = await run({ migrations: list });
  assert.deepEqual(r.skipped, ['b-device']);
  assert.deepEqual(r.failed, []);
  assert.ok(browserLog(storage).done['a-browser']);
  assert.deepEqual(deviceLog(dev).done, { old: 'x' });
  assert.equal(dev.log.filter((l) => l.startsWith('POST')).length, 0);
});

test('a failed write of migrations.json only means the steps run again next time', async () => {
  const list = [{ id: 'd', scope: 'device', description: 'device step that works', run: () => 'ok' }];
  const { dev, run } = setup();
  dev.fail.write.add(DEVICE_LOG);
  const r = await run({ migrations: list });
  assert.deepEqual(r.failed, []);
  assert.equal(dev.fs.has(DEVICE_LOG), false);
  dev.fail.write.clear();
  assert.deepEqual((await run({ migrations: list })).ran.map((x) => x.id), ['d']);
});

test('the first device request waits for beforeDevice(); browser-only steps do not', async () => {
  const { dev, storage } = setup({ items: { nucleo_browser_settings: '{"a":1}' } });
  let open;
  const gate = new Promise((r) => { open = r; });
  const ctx = createContext({ fetchFn: dev.fetchFn, storage, caps: capsOf('cardputer'), logger: quiet, beforeDevice: () => gate });
  const p = runMigrations({ ctx, once: false, isPaired: () => true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(storage.getItem('aegis_browser_settings'), '{"a":1}');
  assert.deepEqual(dev.log, []);
  open();
  await p;
  assert.ok(dev.log.length > 0);
});

// ── scoreboard: localStorage 'scoreboard.v1' → /data/apps/scoreboard/kv.json ──────────────────────────
test('scoreboard: old state is copied into kv.json under the same key, in the broker\'s shape; localStorage keeps it', async () => {
  const raw = JSON.stringify(SB_OLD);
  const { dev, storage, run } = setup({ items: { 'scoreboard.v1': raw } });
  const r = await run();
  assert.equal(r.ran.find((x) => x.id === 'scoreboard-kv').result, 'written');
  assert.deepEqual(JSON.parse(dev.fs.get(SB_KV)), { 'scoreboard.v1': SB_OLD });
  assert.equal(storage.getItem('scoreboard.v1'), raw);
  // and the sandboxed app reads it back through the broker
  const broker = createBroker({ fetchFn: dev.fetchFn, findApp: (s) => s.app });
  let reply;
  const src = { app: { id: 'scoreboard', permissions: [] }, postMessage: (m) => { reply = m; } };
  await broker({ data: { type: 'nucleo.broker', id: 1, method: 'kv.get', args: { key: 'scoreboard.v1' } }, source: src });
  assert.deepEqual(reply.value, SB_OLD);
});

test('scoreboard: nothing in localStorage → no device request for it', async () => {
  const { dev, run } = setup();
  const r = await run();
  assert.equal(r.ran.find((x) => x.id === 'scoreboard-kv').result, 'nothing');
  assert.equal(dev.log.some((l) => l.includes('/data/apps')), false);
});

test('scoreboard: kv.json already has the key (the user played on 1.1.0) → never overwritten', async () => {
  const mine = JSON.stringify({ 'scoreboard.v1': { players: [{ id: 'n', name: 'New', score: 1 }] }, other: 5 });
  const { dev, run } = setup({ items: { 'scoreboard.v1': JSON.stringify(SB_OLD) }, files: { [SB_KV]: mine } });
  const r = await run();
  assert.equal(r.ran.find((x) => x.id === 'scoreboard-kv').result, 'exists');
  assert.equal(dev.fs.get(SB_KV), mine);
});

test('scoreboard: other keys already in kv.json are kept', async () => {
  const { dev, run } = setup({ items: { 'scoreboard.v1': JSON.stringify(SB_OLD) }, files: { [SB_KV]: JSON.stringify({ other: 5 }) } });
  await run();
  assert.deepEqual(JSON.parse(dev.fs.get(SB_KV)), { other: 5, 'scoreboard.v1': SB_OLD });
});

test('scoreboard: corrupt localStorage JSON → nothing written, source kept, recorded (the old app ignored it too)', async () => {
  const { dev, storage, run } = setup({ items: { 'scoreboard.v1': '{"players":[' } });
  const r = await run();
  assert.equal(r.ran.find((x) => x.id === 'scoreboard-kv').result, 'unreadable');
  assert.equal(dev.fs.has(SB_KV), false);
  assert.equal(storage.getItem('scoreboard.v1'), '{"players":[');
  assert.ok(browserLog(storage).done['scoreboard-kv']);
});

test('scoreboard: device unreachable for kv.json → failed, source kept, retried next boot', async () => {
  const { dev, storage, run } = setup({ items: { 'scoreboard.v1': JSON.stringify(SB_OLD) } });
  dev.fail.read.add(SB_KV);
  const r = await run();
  assert.deepEqual(r.failed.map((f) => f.id), ['scoreboard-kv']);
  assert.equal(browserLog(storage).done['scoreboard-kv'], undefined);
  dev.fail.read.clear();
  await run();
  assert.deepEqual(JSON.parse(dev.fs.get(SB_KV)), { 'scoreboard.v1': SB_OLD });
});

test('scoreboard through the broker (as the shell runs it): an app that already loaded its kv sees the copy, no lost write', async () => {
  const { dev, storage } = setup({ items: { 'scoreboard.v1': JSON.stringify(SB_OLD) } });
  const broker = createBroker({ fetchFn: dev.fetchFn, findApp: (s) => s.app });
  const replies = [];
  const src = { app: { id: 'scoreboard', permissions: [] }, postMessage: (m) => replies.push(m) };
  const call = (id, method, args) => broker({ data: { type: 'nucleo.broker', id, method, args }, source: src });
  await call(1, 'kv.set', { key: 'pref', value: 1 });               // the app was open before the migration
  const ctx = createContext({ fetchFn: dev.fetchFn, storage, caps: capsOf('cardputer'), logger: quiet, kvSeed: broker.kvSeed });
  await runMigrations({ ctx, once: false, isPaired: () => true });
  await call(2, 'kv.get', { key: 'scoreboard.v1' });
  assert.deepEqual(replies[1].value, SB_OLD);                       // the broker's cache knows about it
  await call(3, 'kv.set', { key: 'pref', value: 2 });
  assert.deepEqual(JSON.parse(dev.fs.get(SB_KV)), { pref: 2, 'scoreboard.v1': SB_OLD });
  assert.equal(await broker.kvSeed('scoreboard', 'scoreboard.v1', { players: [] }), 'exists');
});

// ── Browser app: Handheld key → shared key ────────────────────────────────────────────────────────────
test('browser settings: the Handheld key is copied to the key the shared app reads; source kept', async () => {
  const v = JSON.stringify({ searchEngine: 'ddg', bookmarks: [{ title: 'W', url: 'wikipedia.org' }] });
  const { storage, run } = setup({ items: { nucleo_browser_settings: v } });
  await run();
  assert.equal(storage.getItem('aegis_browser_settings'), v);
  assert.equal(storage.getItem('nucleo_browser_settings'), v);
});

test('browser settings: the shared key already exists → untouched; corrupt source → nothing copied', async () => {
  const a = setup({ items: { nucleo_browser_settings: '{"x":1}', aegis_browser_settings: '{"y":2}' } });
  await a.run();
  assert.equal(a.storage.getItem('aegis_browser_settings'), '{"y":2}');
  const b = setup({ items: { nucleo_browser_settings: 'not json' } });
  await b.run();
  assert.equal(b.storage.getItem('aegis_browser_settings'), null);
  assert.equal(b.storage.getItem('nucleo_browser_settings'), 'not json');
});

// ── settings.json ui.language ─────────────────────────────────────────────────────────────────────────
test('language: Handheld settings.json without ui.language gets the browser\'s language; everything else kept', async () => {
  let changed = null;
  const s = { schema: 1, device: { name: 'r36', locale: 'it-IT' }, ui: { theme: 'light', accent: '#2dd4bf' }, ai: { preset: 'auto' } };
  const { dev, run } = setup({ edition: 'handheld', bootLang: 'fr', files: { [SETTINGS]: JSON.stringify(s) }, changed: (p) => { changed = p; } });
  await run();
  assert.deepEqual(JSON.parse(dev.fs.get(SETTINGS)), { ...s, ui: { ...s.ui, language: 'fr' } });
  assert.equal(changed, SETTINGS);
});

test('language: no browser language → the old Handheld/P4 rule (Italian unless the locale is en-*)', async () => {
  const a = setup({ edition: 'p4', bootLang: '', files: { [SETTINGS]: JSON.stringify({ device: { locale: 'de-DE' } }) } });
  await a.run();
  assert.equal(JSON.parse(a.dev.fs.get(SETTINGS)).ui.language, 'it');
  const b = setup({ edition: 'web', bootLang: '', files: { [SETTINGS]: JSON.stringify({ device: { locale: 'en-GB' } }) } });
  await b.run();
  assert.equal(JSON.parse(b.dev.fs.get(SETTINGS)).ui.language, 'en');
});

test('language: a valid ui.language is never changed; the Cardputer is left alone (same rule as now)', async () => {
  const keep = JSON.stringify({ ui: { language: 'es' } });
  const a = setup({ edition: 'handheld', bootLang: 'it', files: { [SETTINGS]: keep } });
  await a.run();
  assert.equal(a.dev.fs.get(SETTINGS), keep);
  const raw = JSON.stringify({ ui: { theme: 'dark' } });
  const b = setup({ edition: 'cardputer', bootLang: 'it', files: { [SETTINGS]: raw } });
  const r = await b.run();
  assert.equal(r.ran.find((x) => x.id === 'settings-language').result, 'not-needed');
  assert.equal(b.dev.fs.get(SETTINGS), raw);
  assert.equal(b.dev.reads(SETTINGS), 0);
});

test('language: no settings.json → created with the browser\'s language only if there is one', async () => {
  const a = setup({ edition: 'handheld', bootLang: 'it' });
  await a.run();
  assert.deepEqual(JSON.parse(a.dev.fs.get(SETTINGS)), { ui: { language: 'it' } });
  const b = setup({ edition: 'handheld', bootLang: '' });
  await b.run();
  assert.equal(b.dev.fs.has(SETTINGS), false);
});

test('language: unreadable settings.json is never written; edition not known yet → retried', async () => {
  const a = setup({ edition: 'handheld', bootLang: 'it', files: { [SETTINGS]: '{oops' } });
  await a.run();
  assert.equal(a.dev.fs.get(SETTINGS), '{oops');
  const b = setup({ caps: capsOf(null, 'none'), bootLang: 'it', files: { [SETTINGS]: '{}' } });
  const r = await b.run();
  assert.deepEqual(r.failed.map((f) => f.id), ['settings-language']);
  assert.equal(b.dev.fs.has(DEVICE_LOG), false);                   // nothing recorded: the only device step failed
  const c = setup({ edition: 'handheld', bootLang: 'it', files: { [SETTINGS]: '{}' } });
  c.dev.fail.read.add(SETTINGS);
  assert.deepEqual((await c.run()).failed.map((f) => f.id), ['settings-language']);
});
