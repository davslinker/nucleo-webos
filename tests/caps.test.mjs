/* SPDX-License-Identifier: AGPL-3.0-or-later */
// nucleo-caps.js: the one answer to "what can this device do". The fallback must recognise every edition
// from the /api/status it really sends today (shapes copied from each backend's source), and fail closed.
//
//   node --test tests/caps.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveCaps, editionFromStatus, capsForVersion, versionKey } from '../shell/nucleo-caps.js';
import { createBroker } from '../shell/appbroker.js';
import { CORE } from '../shell/nucleo-version.js';

const TABLE = JSON.parse(readFileSync(new URL('../shell/caps-fallback.json', import.meta.url), 'utf8'));
const VOCAB = JSON.parse(readFileSync(new URL('../contract/capabilities.json', import.meta.url), 'utf8')).caps;

// What each backend's /api/status returns today (fields that matter; see contract/routes.json for sources).
const STATUS = {
  cardputer: { os: 'NucleoOS', version: '0.7.5', built: 'Oct 24 2026', ota: { running: 'ota_0', pending: false } },
  handheld: { os: 'NucleoOS', version: '0.9.2', webos: '2026.10', uptime_s: 5, mem: { total_bytes: 1, available_bytes: 1 } },
  p4: { os: 'NucleoOS', version: '1.2.189', uptime_s: 9, free_heap: 1, storage: { fs: 'fat' }, ota: { active: 'ota_1', boot: 'ota_1' } },
  web: { os: 'NucleoOS', version: 'web', webos: 'web', mem: { total_bytes: 0 }, storage: { fs: 'IndexedDB' }, network: { mode: 'web' } },
};

function device({ caps = null, status = null, table = TABLE } = {}) {
  const log = [];
  const fetchFn = async (url) => {
    log.push(url);
    const j = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url === '/api/system/caps') return caps ? j(caps) : new Response('{"ok":false,"error":"unimplemented"}', { status: 404 });
    if (url === '/api/status') return status ? j(status) : new Response('no', { status: 404 });
    if (url === '/caps-fallback.json') return table ? j(table) : new Response('no', { status: 404 });
    return new Response('no', { status: 404 });
  };
  return { fetchFn, log };
}

test('the device answer wins, and costs exactly one request', async () => {
  const d = device({ caps: { api: 1, edition: 'p4', version: '1.3.0', caps: ['vault.sealed', 'ai.relay'], limits: { max_inflight: 4 } } });
  const c = await resolveCaps({ fetchFn: d.fetchFn });
  assert.equal(c.source, 'device');
  assert.deepEqual(c.caps, ['vault.sealed', 'ai.relay']);
  assert.deepEqual(c.limits, { max_inflight: 4 });
  assert.deepEqual(d.log, ['/api/system/caps']);
});

test('paths: absolute local folders only, what a device gives is used to write and to fetch', async () => {
  const paths = { apps: '/data/store-apps', store: '/nucleo/store/', up: '/data/../system', far: '//evil.test/x',
    rel: 'data/x', url: 'https://evil.test/', 'Bad-Key': '/x', long: '/' + 'a'.repeat(300), num: 7 };
  const c = await resolveCaps({ fetchFn: device({ caps: { api: 1, edition: 'web', caps: ['apps.install'], paths } }).fetchFn });
  assert.deepEqual(c.paths, { apps: '/data/store-apps', store: '/nucleo/store' });
  const none = await resolveCaps({ fetchFn: device({ caps: { api: 1, edition: 'web', caps: [] } }).fetchFn });
  assert.deepEqual(none.paths, {});
});

test('every edition is recognised from the /api/status it sends today', () => {
  for (const [ed, s] of Object.entries(STATUS)) assert.equal(editionFromStatus(s), ed, ed);
  assert.equal(editionFromStatus({ os: 'Other', ota: { running: 'x' } }), null);
  assert.equal(editionFromStatus({ os: 'NucleoOS' }), null);
  assert.equal(editionFromStatus(null), null);
});

test('without /api/system/caps: the fallback table for the recognised edition', async () => {
  for (const [ed, status] of Object.entries(STATUS)) {
    const c = await resolveCaps({ fetchFn: device({ status }).fetchFn });
    assert.equal(c.source, 'fallback', ed);
    assert.equal(c.edition, ed);
    assert.deepEqual(c.caps, capsForVersion(TABLE.editions[ed], status.version), ed);
  }
});

test('the user\'s two examples: the Cardputer microphone and the R36 joypad stay where they belong', async () => {
  const cp = await resolveCaps({ fetchFn: device({ status: STATUS.cardputer }).fetchFn });
  const hh = await resolveCaps({ fetchFn: device({ status: STATUS.handheld }).fetchFn });
  const p4 = await resolveCaps({ fetchFn: device({ status: STATUS.p4 }).fetchFn });
  const web = await resolveCaps({ fetchFn: device({ status: STATUS.web }).fetchFn });
  assert.ok(cp.caps.includes('device.mic') && !hh.caps.includes('device.mic') && !p4.caps.includes('device.mic') && !web.caps.includes('device.mic'));
  assert.ok(hh.caps.includes('device.pad') && !cp.caps.includes('device.pad') && !p4.caps.includes('device.pad') && !web.caps.includes('device.pad'));
  // and the P4 dead apps found in phase 2 stay dead nowhere: P4 has no IR, link or device voice
  for (const c of ['device.ir', 'device.link', 'device.voice', 'ota', 'mail.smtp']) assert.ok(!p4.caps.includes(c), c);
});

test('fail closed: unknown device, missing table, or nothing reachable means no capability', async () => {
  for (const d of [device({ status: { os: 'NucleoOS', version: '9' } }), device({ status: STATUS.cardputer, table: null }), device()]) {
    const c = await resolveCaps({ fetchFn: d.fetchFn });
    assert.equal(c.source, 'none');
    assert.deepEqual(c.caps, []);
  }
  const throws = await resolveCaps({ fetchFn: async () => { throw new TypeError('offline'); } });
  assert.deepEqual(throws.caps, []);
});

test('a hostile or broken answer cannot inject anything but plain names', async () => {
  const c = await resolveCaps({ fetchFn: device({ caps: { api: 1, edition: '<img>', caps: ['ok.cap', '<script>', 42, null, 'x'.repeat(80)], limits: { a: -1, max_inflight: 2, 'bad key': 3, n: 'x' } } }).fetchFn });
  assert.deepEqual(c.caps, ['ok.cap']);
  assert.equal(c.edition, null);
  assert.deepEqual(c.limits, { max_inflight: 2 });
  const bad = await resolveCaps({ fetchFn: device({ caps: { api: 'one', caps: ['x'] }, status: STATUS.p4 }).fetchFn });
  assert.equal(bad.source, 'fallback', 'a malformed caps answer falls back instead of being trusted');
});

test('a newer contract version is still read: names never change meaning', async () => {
  const c = await resolveCaps({ fetchFn: device({ caps: { api: 3, edition: 'web', version: 'x', caps: ['games.roms', 'future.thing'] } }).fetchFn });
  assert.equal(c.source, 'device');
  assert.deepEqual(c.caps, ['games.roms', 'future.thing']);
});

test('the fallback table only names capabilities of the vocabulary, and covers the four editions', () => {
  assert.deepEqual(Object.keys(TABLE.editions).sort(), ['cardputer', 'handheld', 'p4', 'web']);
  for (const [ed, rows] of Object.entries(TABLE.editions)) for (const r of rows) for (const c of r.caps) assert.ok(c in VOCAB, `${ed}: ${c}`);
});

test('sys.caps hands a sandboxed app the device list plus the core levels, and only that', async () => {
  const sent = [];
  const src = { postMessage: (m) => sent.push(m) };
  const levels = Array.from({ length: CORE }, (_, i) => 'core.' + (i + 1));
  // a device that claims a core level is not believed: the web OS says which core it is
  const getCaps = async () => ({ source: 'device', edition: 'cardputer', version: '1', caps: ['device.mic', 'core.99'], limits: { max_inflight: 2 } });
  const h = createBroker({ findApp: (s) => (s === src ? { id: 'x', permissions: [] } : null), getCaps });
  await h({ data: { type: 'nucleo.broker', id: 1, method: 'sys.caps', args: {} }, source: src });
  assert.deepEqual(sent[0], { type: 'nucleo.broker.reply', id: 1, ok: true, caps: ['device.mic', ...levels] });
  const h2 = createBroker({ findApp: (s) => (s === src ? { id: 'x', permissions: [] } : null) });
  await h2({ data: { type: 'nucleo.broker', id: 2, method: 'sys.caps', args: {} }, source: src });
  assert.deepEqual(sent[1].caps, levels, 'no caps source: the core levels only, not an error');
});

test('core levels: has(core.N) up to this core, never from the device, never in its list', async () => {
  const caps = await resolveCaps({ fetchFn: async (u) => (String(u).includes('/api/system/caps')
    ? new Response(JSON.stringify({ api: 1, caps: ['device.mic', 'core.99'] })) : new Response('', { status: 404 })) });
  assert.deepEqual(caps.caps, ['device.mic'], 'a device cannot claim a core level');
  const { default: Caps } = await import('../shell/nucleo-caps.js');
  assert.equal(await Caps.has('core.' + CORE), true);
  assert.equal(await Caps.has('core.' + (CORE + 1)), false);
});

// ── per version: devices run old firmware, and many never update ─────────────────────────────────────
test('versions are read the way devices report them', () => {
  assert.deepEqual(versionKey('0.7.5'), [0, 7, 5, 0]);
  assert.deepEqual(versionKey('v1.2.189'), [1, 2, 189, 0]);
  assert.deepEqual(versionKey('0.2.6.1'), [0, 2, 6, 1]);
  assert.deepEqual(versionKey('0.7.6-dev+12'), [0, 7, 6, 0]);
  for (const bad of ['web-1feec3c875d5', '', null, 'x.y.z', '7']) assert.equal(versionKey(bad), null, String(bad));
});

test('an old firmware is never told about a feature its release did not have', () => {
  const p4 = TABLE.editions.p4, cp = TABLE.editions.cardputer;
  assert.ok(!capsForVersion(p4, '1.1.60').includes('vault.sealed'), 'the sealed vault arrived in 1.2.118');
  assert.ok(!capsForVersion(p4, '1.1.60').includes('anima.device'), 'device ANIMA arrived in 1.1.119');
  assert.ok(capsForVersion(p4, '1.2.189').includes('vault.sealed'));
  assert.ok(!capsForVersion(cp, '0.7.5').includes('fs.append'), 'no released Cardputer has resumable writes');
  assert.ok(capsForVersion(cp, '0.8.0').includes('fs.append'), 'resumable writes shipped in 0.8.0 (contract/versions.json)');
  assert.ok(!capsForVersion(cp, '0.7.6').includes('fs.append'), 'a build between 0.7.5 and 0.8.0 gets what 0.7.5 had');
  assert.ok(!capsForVersion(cp, '0.7.1').includes('pairing.sessions') && capsForVersion(cp, '0.7.2').includes('pairing.sessions'));
});

test('an unreadable or pre-history version gets only what every release had', () => {
  const p4 = TABLE.editions.p4;
  const common = p4.map((r) => r.caps).reduce((a, c) => a.filter((x) => c.includes(x)));
  assert.deepEqual(capsForVersion(p4, 'garbage'), common);
  assert.deepEqual(capsForVersion(p4, '0.1.0'), common);
  assert.ok(!common.includes('vault.sealed'));
});

test('a format 1 table (one list per edition) still works', () => {
  assert.deepEqual(capsForVersion(['a', 'b'], '9.9.9'), ['a', 'b']);
  assert.deepEqual(capsForVersion([], '1.0.0'), []);
});

test('end to end: a P4 still on 1.1.120 gets its own row, not the newest one', async () => {
  const c = await resolveCaps({ fetchFn: device({ status: { ...STATUS.p4, version: '1.1.120' } }).fetchFn });
  assert.equal(c.source, 'fallback');
  assert.deepEqual(c.caps, capsForVersion(TABLE.editions.p4, '1.1.120'));
  assert.ok(!c.caps.includes('vault.sealed'));
});

test('apps.install from the fallback: the install folder only for firmware that has the capability', async () => {
  const table = {
    api: 1, format: 2, paths: { cardputer: { apps: '/data/store-apps' } },
    editions: { cardputer: [{ since: '0.7.0', caps: ['device.mic'] }, { after: '0.8.10', caps: ['apps.install', 'device.mic'] }] },
  };
  const at = (version) => resolveCaps({ fetchFn: device({ status: { ...STATUS.cardputer, version }, table }).fetchFn });
  const old = await at('0.8.10');
  assert.ok(!old.caps.includes('apps.install'));
  assert.deepEqual(old.paths, {}, 'old firmware gets no folder to write apps into');
  const now = await at('0.8.11+0.gabc');
  assert.ok(now.caps.includes('apps.install'));
  assert.deepEqual(now.paths, { apps: '/data/store-apps' });
});

test('apps.install: every edition that claims it from code names its folder, outside the protected trees', () => {
  const c = VOCAB['apps.install'];
  for (const ed of c.only || []) {
    assert.ok(c.code && c.code[ed], ed + ': a code marker, so older firmware never claims it');
    assert.match(c.paths[ed].apps, /^\/data\/[a-z-]+$/, ed);
  }
  assert.deepEqual(TABLE.paths && Object.keys(TABLE.paths).sort(), (c.only || []).slice().sort(), 'caps-fallback.json carries them');
});

// Seen on a real Cardputer: the SD content (and with it the fallback table) was updated under an open tab, the
// firmware version did not move, and the tab kept its old answer through every reload: "cannot be installed from here".
test('the cached answer lasts one page load of the desktop, not the life of the tab', async () => {
  const saved = { window: globalThis.window, sessionStorage: globalThis.sessionStorage };
  const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  const load = async (n, win, removeItem) => {          // a page that imports the module afresh
    const m = new Map([['nucleo.caps.v1', 'old'], ['nucleo.caps.v2', 'old'], ['other', 'kept']]);
    set('window', win); set('sessionStorage', { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: removeItem || ((k) => m.delete(k)) });
    await import('../shell/nucleo-caps.js?page=' + n);
    return [...m.keys()];
  };
  const top = {}; top.parent = top;
  try {
    assert.deepEqual(await load(1, top), ['other'], 'the desktop asks the device again');
    assert.equal((await load(2, { parent: top })).length, 3, 'an app window shares the answer of the desktop');
    await load(3, top, () => { throw new Error('blocked'); });                 // storage blocked: the module still loads
  } finally { set('window', saved.window); set('sessionStorage', saved.sessionStorage); }
});
