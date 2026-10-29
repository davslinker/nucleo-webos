/* SPDX-License-Identifier: AGPL-3.0-or-later */
// shell/nucleo-archive.js: the encrypted cloud archive (docs/cloud-archive.md), with WebCrypto as in the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { createArchive, createTransport, createDrive, memoryKeyStore, PIECE, ROOT, wrapKey } from '../shell/nucleo-archive.js';
import { createFs } from '../shell/nucleo-fs.js';

const NAME_RE = /^(b\/[0-9a-f]{32}|indice|chiave|recupero)$/;
function bucket() {
  const objects = new Map();
  const log = { puts: [], dels: [] };
  return {
    objects, log,
    async status() { return { configured: true, mode: 'relay', used: [...objects.values()].reduce((s, b) => s + b.length, 0), cap: 1e12, piece_max: PIECE + 65536 }; },
    async get(n) { if (!objects.has(n)) throw Object.assign(new Error('not_found'), { code: 'not_found', status: 404 }); return objects.get(n).slice(); },
    async put(n, b) { assert.match(n, NAME_RE); assert.ok(b.length >= 28, 'only ciphertext reaches the bucket'); objects.set(n, new Uint8Array(b)); log.puts.push(n); },
    async del(ns) { for (const n of ns) { objects.delete(n); log.dels.push(n); } },
  };
}
const seqStore = () => { const m = new Map(); return { get: (id) => m.get(id) || 0, set: (id, n) => m.set(id, n) }; };
const make = (b = bucket(), who = 'u1', keys = memoryKeyStore(), seq = seqStore()) =>
  ({ b, keys, seq, a: createArchive({ transport: b, keys, who: async () => who, seq }) });
const PHRASE = 'a long enough phrase 42';
const bytes = (n, seed = 1) => { const u = new Uint8Array(n); for (let i = 0; i < n; i++) u[i] = (i * 31 + seed) & 255; return u; };

test('create, lock, unlock with the phrase or the recovery code; never with anything else', async () => {
  const { a, b } = make();
  await assert.rejects(a.create('short'), { code: 'weak_phrase' });
  const code = await a.create(PHRASE);
  assert.match(code, /^([A-HJ-NP-Z2-9]{5}-){4}[A-HJ-NP-Z2-9]{5}$/);
  await assert.rejects(a.create(PHRASE), { code: 'exists' }, 'one archive: never silently replaced');
  assert.equal(await a.isUnlocked(), true);
  await a.lock();
  await assert.rejects(a.list(ROOT), { code: 'locked' });
  await assert.rejects(a.unlock('wrong phrase here'), { code: 'wrong_secret' });
  await a.unlock(PHRASE);
  await a.lock();
  await a.unlock(code.toLowerCase().replace(/-/g, ' '));
  assert.equal(await a.isUnlocked(), true);
  for (const v of b.objects.values()) assert.ok(!new TextDecoder().decode(v).includes(PHRASE), 'the phrase is never stored');
});

test('files of several pieces, partial reads, and the list are all encrypted', async () => {
  const { a, b } = make();
  await a.create(PHRASE);
  const big = bytes(PIECE + 1000);
  await a.write('/r2/Video/clip.bin', big);
  await a.write('/r2/note.txt', 'hello');
  assert.deepEqual((await a.list(ROOT)).map((e) => e.name).sort(), ['Video', 'note.txt']);
  assert.deepEqual(await a.read('/r2/Video/clip.bin'), big);
  assert.deepEqual(await a.read('/r2/Video/clip.bin', PIECE - 5, PIECE + 4), big.subarray(PIECE - 5, PIECE + 5));
  assert.equal(new TextDecoder().decode(await a.read('/r2/note.txt')), 'hello');
  const all = [...b.objects.values()].map((v) => new TextDecoder('latin1').decode(v)).join('');
  assert.ok(!all.includes('note.txt') && !all.includes('Video'), 'paths never reach the bucket in clear');
  assert.equal(await a.read('/r2/missing'), null);
});

test('unchanged pieces are not uploaded again; replaced ones are deleted', async () => {
  const { a, b } = make();
  await a.create(PHRASE);
  const data = bytes(PIECE * 2);
  await a.write('/r2/a.bin', data);
  const pieces = () => [...b.objects.keys()].filter((n) => n.startsWith('b/')).length;
  assert.equal(pieces(), 2);
  const changed = data.slice(); changed[PIECE + 5] ^= 1;
  b.log.puts.length = 0;
  await a.write('/r2/a.bin', changed);
  assert.equal(b.log.puts.filter((n) => n.startsWith('b/')).length, 1, 'only the changed piece travels');
  assert.equal(pieces(), 2, 'the replaced piece is gone');
  await a.relocate('/r2/a.bin', '/r2/copy.bin', { keep: true });
  assert.equal(pieces(), 2, 'a copy inside the drive shares the pieces');
  await a.remove('/r2/a.bin');
  assert.equal(pieces(), 2, 'still used by the copy');
  await a.remove('/r2/copy.bin');
  assert.equal(pieces(), 0);
});

test('a changed or swapped piece is refused', async () => {
  const { a, b } = make();
  await a.create(PHRASE);
  await a.write('/r2/x', bytes(100, 1));
  await a.write('/r2/y', bytes(100, 2));
  const [p1, p2] = [...b.objects.keys()].filter((n) => n.startsWith('b/'));
  const one = b.objects.get(p1), two = b.objects.get(p2);
  b.objects.set(p1, two); b.objects.set(p2, one);                       // swapped: authenticated with their own names
  await assert.rejects(a.read('/r2/x'), { code: 'tampered' });
  b.objects.set(p1, one); b.objects.set(p2, two);
  one[20] ^= 1;
  await assert.rejects(a.read('/r2/x').then(() => a.read('/r2/y')), { code: 'tampered' });
});

test('a server replaying an older list is caught', async () => {
  const { a, b } = make();
  await a.create(PHRASE);
  await a.write('/r2/one', 'v1');
  const old = b.objects.get('indice').slice();
  await a.write('/r2/two', 'v2');
  b.objects.set('indice', old);
  await new Promise((r) => setTimeout(r, 5100));                         // past the short read cache
  await assert.rejects(a.list(ROOT), { code: 'rolled_back' });
});

test('two users of one device: separate keys, and a key of one never opens the other', async () => {
  const keys = memoryKeyStore();
  const anna = make(bucket(), 'u2', keys), bob = make(bucket(), 'u3', keys);
  await anna.a.create(PHRASE);
  await bob.a.create('another long phrase 99');
  await anna.a.write('/r2/secret', 'anna');
  // what a mixed-up server would do: hand Anna's objects to Bob
  for (const [n, v] of anna.b.objects) bob.b.objects.set(n, v);
  await assert.rejects(bob.a.read('/r2/secret'), { code: 'tampered' });
});

test('sign mode: the device signs, the browser talks to the bucket itself', async () => {
  const store = new Map();
  const signs = [];
  const fetchFn = async (url, o = {}) => {
    if (url.endsWith('status')) return new Response(JSON.stringify({ configured: true, mode: 'sign' }));
    if (url.endsWith('sign')) { const b = JSON.parse(o.body); signs.push(b); return new Response(JSON.stringify({ url: 'https://bucket.example/' + b.name + '?X-Amz-Signature=x', headers: {} })); }
    return new Response('', { status: 404 });
  };
  const directFetch = async (url, o) => {
    const name = decodeURIComponent(new URL(url).pathname.slice(1));
    assert.equal(o.credentials, 'omit', 'no cookie ever goes to the bucket');
    if (o.method === 'PUT') { store.set(name, new Uint8Array(await new Response(o.body).arrayBuffer())); return new Response(''); }
    if (o.method === 'DELETE') { store.delete(name); return new Response('', { status: 204 }); }
    return store.has(name) ? new Response(store.get(name)) : new Response('', { status: 404 });
  };
  const a = createArchive({ transport: createTransport({ fetchFn, directFetch }), keys: memoryKeyStore(), who: async () => 'owner', seq: seqStore() });
  await a.create(PHRASE);
  await a.write('/r2/f.txt', 'over the bucket');
  assert.equal(new TextDecoder().decode(await a.read('/r2/f.txt')), 'over the bucket');
  assert.ok(signs.every((s) => ['GET', 'PUT', 'DELETE'].includes(s.method) && NAME_RE.test(s.name)));
});

test('the drive in the core file layer: /r2 next to the device, copy both ways', async () => {
  const disk = new Map([['/data/Documents/a.txt', new TextEncoder().encode('from the device')]]);
  const fetchFn = async (url, o = {}) => {
    const u = new URL(url, 'http://d'), p = u.searchParams.get('path');
    if (u.pathname === '/api/fs/read') return disk.has(p) ? new Response(disk.get(p)) : new Response('', { status: 404 });
    if (u.pathname === '/api/fs/list') {
      const kids = [...disk.keys()].filter((k) => k.startsWith(p + '/')).map((k) => ({ name: k.slice(p.length + 1).split('/')[0], type: 'file', size: disk.get(k).length }));
      return kids.length ? new Response(JSON.stringify({ entries: kids })) : new Response('', { status: 404 });
    }
    if (u.pathname === '/api/fs/write') { disk.set(p, new Uint8Array(await new Response(o.body).arrayBuffer())); return new Response('{}'); }
    if (u.pathname === '/api/fs/move') { const f = u.searchParams.get('from'), t = u.searchParams.get('to'); disk.set(t, disk.get(f)); disk.delete(f); return new Response('{}'); }
    if (u.pathname === '/api/fs/delete') { disk.delete(p); return new Response('{}'); }
    if (u.pathname === '/api/fs/mkdir') return new Response('{}');
    return new Response('', { status: 404 });
  };
  const { a } = make();
  await a.create(PHRASE);
  let drive;
  const fs = createFs({ fetchFn, caps: async () => ({ caps: [], limits: {} }), drives: async (p) => (p === '/r2' || p.startsWith('/r2/') ? drive : null) });
  drive = createDrive(a, fs);
  await fs.copy('/data/Documents/a.txt', '/r2/Docs/a.txt');
  assert.equal(await fs.readText('/r2/Docs/a.txt'), 'from the device');
  assert.deepEqual((await fs.list('/r2')).map((e) => e.name), ['Docs']);
  await fs.write('/r2/Docs/b.txt', 'written in the cloud');
  await fs.copy('/r2/Docs/b.txt', '/data/Documents/b.txt');
  assert.equal(new TextDecoder().decode(disk.get('/data/Documents/b.txt')), 'written in the cloud');
  await a.lock();
  await assert.rejects(fs.read('/r2/Docs/a.txt'), (e) => e.code === 'denied' && e.reason === 'r2_locked');
});

// The archives the browser edition already created must open with the core, unchanged.
const WEB = new URL('../../NucleoOS-Web/porta/archivio.js', import.meta.url);
test('an archive written by the browser edition opens with the core', { skip: !existsSync(WEB) && 'NucleoOS-Web not next to this repository' }, async () => {
  const ctx = vm.createContext({ BASE: '/', crypto, TextEncoder, TextDecoder, btoa, atob, Uint8Array, Promise, JSON, Array, String, Math, Error, Object, Set, Map, Date });
  vm.runInContext(readFileSync(WEB, 'utf8') + '\n;globalThis.__ar = { arAvvolgi, arCifra };', ctx);
  const { arAvvolgi, arCifra } = ctx.__ar;
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const k = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const b = bucket();
  b.objects.set('chiave', new Uint8Array(await arAvvolgi(raw, PHRASE)));
  const piece = new TextEncoder().encode('made by NucleoOS Web');
  const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', piece)), (x) => x.toString(16).padStart(2, '0')).join('');
  const n = 'b/' + '0'.repeat(32);
  b.objects.set(n, new Uint8Array(await arCifra(k, n, piece)));
  const index = { v: 1, file: { '/r2/web.txt': { size: piece.length, mtime: 1, blocchi: [{ n, h, l: piece.length }] } } };
  b.objects.set('indice', new Uint8Array(await arCifra(k, 'indice', new TextEncoder().encode(JSON.stringify(index)))));
  const { a } = make(b);
  await a.unlock(PHRASE);
  assert.equal(new TextDecoder().decode(await a.read('/r2/web.txt')), 'made by NucleoOS Web');
  // and what the core writes, the browser edition's format reads (same wrapping)
  assert.deepEqual(Object.keys(JSON.parse(new TextDecoder().decode(await wrapKey(raw, PHRASE)))).sort(), ['ct', 'iter', 'iv', 'kdf', 'sale', 'v']);
});
