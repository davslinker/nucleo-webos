// SPDX-License-Identifier: AGPL-3.0-or-later
// The store client (shell/store-client.js): signatures checked both with WebCrypto and in plain JavaScript (the
// LAN pages of the Cardputer and the Handheld are not a secure context), only the apps this device can run,
// and an install that writes nothing until every byte matched, then swaps the version in.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { makeStore, verifySignature, parseIndex, fits, StoreError, SOURCES, viaStore, verifyServed } from '../shell/store-client.js';

const enc = new TextEncoder();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function keypair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  return { privateKey, spki, id: sha(spki).slice(0, 16), b64: spki.toString('base64') };
}
const sign = (k, text) => crypto.sign('sha256', Buffer.from(text), { key: k.privateKey, dsaEncoding: 'der' }).toString('base64');

// A tiny signed store with one web app, laid out like nucleoos-cardputer-store/public/web/.
function fakeStore(k, { serial = 5, requires = '-', files = { 'manifest.json': '{"id":"hello"}', 'www/index.html': '<p>hi</p>' }, tamper } = {}) {
  const net = new Map();
  const base = 'https://store.test/web/';
  const listed = Object.keys(files).sort().map((p) => `${sha(Buffer.from(files[p]))} ${Buffer.byteLength(files[p])} ${p}`);
  const body = ['nucleoos-cardputer-pkg-v1', 'hello', '3', 'web', ...listed].join('\n') + '\n';
  const pkg = body + '--\nkey ' + k.id + '\nsig ' + sign(k, body) + '\n';
  for (const [p, v] of Object.entries(files)) net.set(base + 'apps/hello/3/' + p, Buffer.from(tamper === p ? v + 'x' : v));
  net.set(base + 'apps/hello/3/package.sig', Buffer.from(pkg));
  const line = ['app', 'hello', 'web', '3', '1.0.2', '0.7.0', 'tools', '20', sha(Buffer.from(pkg)), '-',
    'Ciao|Hello|Hola|Salut|Hallo', 'a|b|c|d|e', '1790000000', 'me', '-', requires].join('\t');
  const index = ['nucleoos-cardputer-index-v2', 'channel web', 'serial ' + serial, 'expires ' + (Math.floor(Date.now() / 1000) + 86400), 'apps 1', line].join('\n') + '\n';
  net.set(base + 'index.txt', Buffer.from(index));
  net.set(base + 'index.sig', Buffer.from('nucleoos-cardputer-sig-v1\nkey ' + k.id + '\nsig ' + sign(k, index) + '\n'));
  const fetch = async (url) => {
    const b = net.get(url);
    return b ? { ok: true, status: 200, text: async () => b.toString('utf8'), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }
      : { ok: false, status: 404 };
  };
  return { fetch, base };
}

// The device's file API, in memory.
function fakeDevice() {
  const files = new Map();
  return {
    files,
    readText: async (p) => (files.has(p) ? Buffer.from(files.get(p)).toString('utf8') : null),
    writeBytes: async (p, b) => { files.set(p, Buffer.from(b)); },
    mkdir: async () => {},
    move: async (from, to) => { for (const k of [...files.keys()]) if (k === from || k.startsWith(from + '/')) { files.set(to + k.slice(from.length), files.get(k)); files.delete(k); } },
    remove: async (p) => { files.delete(p); },
  };
}

function storeWith(k, net, dev, caps) {
  // the real sources, the 'web' one pointed at the fake store
  const sourceList = SOURCES.map((x) => (x.id === 'web' ? { ...x, base: net.base } : x));
  return makeStore({ fetch: net.fetch, dev, caps, appsDir: '/apps', keys: { [k.id]: k.b64 }, sourceList });
}

test('signatures: WebCrypto and the plain-JavaScript P-256 agree, and both refuse a changed byte', async () => {
  const k = keypair();
  const msg = enc.encode('nucleoos store catalog\n');
  const der = crypto.sign('sha256', Buffer.from(msg), { key: k.privateKey, dsaEncoding: 'der' });
  for (const subtle of [globalThis.crypto.subtle, null]) {
    assert.equal(await verifySignature(new Uint8Array(k.spki), msg, new Uint8Array(der), { subtle }), true, 'subtle=' + !!subtle);
    const bad = msg.slice(); bad[0] ^= 1;
    assert.equal(await verifySignature(new Uint8Array(k.spki), bad, new Uint8Array(der), { subtle }), false, 'subtle=' + !!subtle);
  }
  const other = keypair();
  assert.equal(await verifySignature(new Uint8Array(other.spki), msg, new Uint8Array(der), { subtle: null }), false);
});

test('catalog lines: 15 fields (firmware-era) and 16 (with requires) both parse', () => {
  const head = 'nucleoos-cardputer-index-v2\nchannel web\nserial 1\nexpires 2000000000\napps 2\n';
  const l = (id, extra) => ['app', id, 'web', '1', '1.0.0', '0.7.0', 'tools', '1', 'x'.repeat(64), '-', 'a|b|c|d|e', 'a|b|c|d|e', '1', 'me', '-', ...extra].join('\t');
  const idx = parseIndex(head + l('one', []) + '\n' + l('two', ['device.mic']) + '\n');
  assert.deepEqual(idx.apps.map((a) => a.requires), [[], ['device.mic']]);
});

test('only what this device can run: requires against capabilities', async () => {
  assert.equal(fits([], []), true);
  assert.equal(fits(['device.mic'], ['fs.copy']), false);
  assert.equal(fits(['device.mic'], ['device.mic', 'apps.install']), true);
  const k = keypair();
  const net = fakeStore(k, { requires: 'device.mic' });
  const cat1 = await storeWith(k, net, fakeDevice(), ['apps.install']).catalog('web');
  assert.equal(cat1.apps.length, 0, 'a microphone app is not shown without the microphone');
  const cat2 = await storeWith(k, net, fakeDevice(), ['apps.install', 'device.mic']).catalog('web');
  assert.equal(cat2.apps.length, 1);
});

test('native sources only where their loader exists', () => {
  const ids = (caps) => makeStore({ dev: fakeDevice(), caps, appsDir: '/apps' }).sources().map((s) => s.id);
  assert.deepEqual(ids(['apps.install']), ['web']);
  assert.deepEqual(ids(['apps.nap']), ['web', 'nap']);
  assert.deepEqual(ids(['apps.p4']), ['web', 'p4']);
  const web = makeStore({ dev: fakeDevice(), caps: [], appsDir: '' }).sources()[0];
  assert.equal(web.installable, false, 'shown, but not installable without apps.install');
  assert.equal(web.deviceStore, false);
  const cp = makeStore({ dev: fakeDevice(), caps: ['apps.nap'], appsDir: '' }).sources()[0];
  assert.equal(cp.deviceStore, true, 'a device with its own store: the message says to install it there');
});

test('install: verified, written beside, swapped in; an update replaces it; uninstall removes it', async () => {
  const k = keypair();
  const dev = fakeDevice();
  const net = fakeStore(k);
  const s = storeWith(k, net, dev, ['apps.install']);
  const cat = await s.catalog('web');
  assert.equal(cat.apps[0].installed, 0);
  await s.install('web', cat.apps[0]);
  assert.equal(Buffer.from(dev.files.get('/apps/hello/www/index.html')).toString(), '<p>hi</p>');
  assert.ok(dev.files.has('/apps/hello/.package.sig'));
  assert.ok(![...dev.files.keys()].some((p) => p.startsWith('/apps/.tmp/')), 'nothing left in .tmp');
  const again = await s.catalog('web');
  assert.equal(again.apps[0].installed, 3);
  await s.uninstall('hello');
  assert.ok(![...dev.files.keys()].some((p) => p.startsWith('/apps/hello')), 'uninstall leaves nothing');
});

test('an app the device already has as its own is told apart from one installed from here', async () => {
  const k = keypair();
  const net = fakeStore(k);
  const entry = async (apps, caps = ['apps.install']) => (await storeWith(k, net, { ...fakeDevice(), ...(apps ? { apps } : {}) }, caps).catalog('web')).apps[0].onDevice;
  assert.equal(await entry(async () => [{ id: 'hello' }]), true, 'shipped with the OS, or from the native store');
  assert.equal(await entry(async () => [{ id: 'hello', store: true }]), false, 'installed from here');
  assert.equal(await entry(async () => [{ id: 'other' }]), false);
  assert.equal(await entry(async () => { throw new Error('offline'); }), false, 'an unreadable list hides nothing');
  assert.equal(await entry(null), false, 'a device layer without the list');
});

test('a changed file, a foreign key or an older catalog: refused, and the installed app is untouched', async () => {
  const k = keypair();
  // tampered file
  const dev = fakeDevice();
  const bad = storeWith(k, fakeStore(k, { tamper: 'www/index.html' }), dev, ['apps.install']);
  const cat = await bad.catalog('web');
  await assert.rejects(bad.install('web', cat.apps[0]), (e) => e instanceof StoreError && e.code === 'bad_file');
  assert.ok(![...dev.files.keys()].some((p) => p.startsWith('/apps/hello')), 'nothing installed from a bad package');
  // a catalog signed by another key
  const other = keypair();
  await assert.rejects(storeWith(k, fakeStore(other), fakeDevice(), ['apps.install']).catalog('web'), (e) => e.code === 'unknown_key');
  // rollback: this device saw serial 9
  const dev3 = fakeDevice();
  await dev3.writeBytes('/system/store/web.json', enc.encode('{"serial":9}'));
  await assert.rejects(storeWith(k, fakeStore(k, { serial: 5 }), dev3, ['apps.install']).catalog('web'), (e) => e.code === 'rollback');
});

test('rollback floor: kept on a file API that does not create parent folders (the Cardputer)', async () => {
  const k = keypair();
  const dev = fakeDevice();
  const dirs = new Set(['/system']);
  const write = dev.writeBytes;
  dev.mkdir = async (p) => { dirs.add(p); };
  dev.writeBytes = async (p, b) => { if (!dirs.has(p.slice(0, p.lastIndexOf('/')))) throw new Error('500'); return write(p, b); };
  await storeWith(k, fakeStore(k, { serial: 9 }), dev, ['apps.install']).catalog('web');
  await assert.rejects(storeWith(k, fakeStore(k, { serial: 5 }), dev, ['apps.install']).catalog('web'), (e) => e.code === 'rollback');
});

test('paths.store: the Cardputer store through a same-origin proxy, nothing else moved', () => {
  const moved = viaStore(SOURCES, '/nucleo/store');
  assert.equal(moved.find((x) => x.id === 'web').base, '/nucleo/store/web/');
  assert.equal(moved.find((x) => x.id === 'nap').base, '/nucleo/store/native/');
  assert.equal(moved.find((x) => x.id === 'p4').base, SOURCES.find((x) => x.id === 'p4').base);    // another store
  assert.equal(viaStore(SOURCES, '/nucleo/store/').find((x) => x.id === 'web').base, '/nucleo/store/web/');
  for (const bad of ['', 'https://evil.test/', '//evil.test/', '//evil.test', '/a/../b/', 'store/', null, 7]) assert.deepEqual(viaStore(SOURCES, bad), SOURCES, String(bad));
});

test('verifyServed: the network copy must be the package signed at install, file by file', async () => {
  const k = keypair();
  const net = fakeStore(k);
  const dev = fakeDevice();
  await storeWith(k, net, dev, ['apps.install']).install('web', (await storeWith(k, net, dev, ['apps.install']).catalog('web')).apps[0]);
  const sigText = await dev.readText('/apps/hello/.package.sig');
  const base = net.base + 'apps/hello/3/';
  assert.equal(await verifyServed({ fetch: net.fetch, sigText, base }), 2);
  // a file changed after install, the package.sig left as it was
  const changed = async (url) => (url === base + 'www/index.html'
    ? { ok: true, status: 200, arrayBuffer: async () => enc.encode('<p>hacked</p>').buffer } : net.fetch(url));
  await assert.rejects(verifyServed({ fetch: changed, sigText, base }), (e) => e instanceof StoreError && e.code === 'bad_file');
  // a different (even validly signed) package served at the same place
  const other = fakeStore(k, { files: { 'manifest.json': '{"id":"hello"}', 'www/index.html': '<p>other</p>' } });
  await assert.rejects(verifyServed({ fetch: other.fetch, sigText, base }), (e) => e instanceof StoreError && e.code === 'bad_package');
  // the proxy unreachable
  await assert.rejects(verifyServed({ fetch: async () => ({ ok: false, status: 502 }), sigText, base }), (e) => e instanceof StoreError && e.code === 'network');
});
