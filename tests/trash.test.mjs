/* SPDX-License-Identifier: AGPL-3.0-or-later */
// fs.trash(): the Recycle Bin of every app (shell/nucleo-fs.js). A delete must never lose a file: the entry is in the
// index before the file moves, the original goes last, and every failure leaves things as they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFs } from '../shell/nucleo-fs.js';

function device({ caps = [], moveFails = false, deleteFails = new Set(), serverBin = false, protectOldBin = false, loseAnswer = null } = {}) {
  const files = new Map();
  const dirs = new Set(['/data', '/system', '/system/config']);
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
  const calls = [];
  // the Cardputer's firmware: /system is protected except its state folders; a write is let through, a move or a
  // delete touching a protected path answers 403
  const isProt = (x) => protectOldBin && !!x && x.startsWith('/system/') && !x.startsWith('/system/config/');
  const fetchFn = async (url, o = {}) => {
    const u = new URL(url, 'http://d'), p = u.searchParams.get('path'), op = u.pathname.replace('/api/fs/', '');
    calls.push(op + ' ' + (p || u.searchParams.get('from') + ' -> ' + u.searchParams.get('to')));
    if ((op === 'move' && (isProt(u.searchParams.get('from')) || isProt(u.searchParams.get('to')))) || (op === 'delete' && isProt(p))) {
      return new Response('protected system file', { status: 403 });
    }
    const body = async () => new Uint8Array(await new Response(o.body).arrayBuffer());
    if (op === 'read') return files.has(p) ? new Response(files.get(p)) : new Response('', { status: 404 });
    if (op === 'write') { files.set(p, await body()); return json({ ok: true }); }
    if (op === 'mkdir') { dirs.add(p); return json({ ok: true }); }
    if (op === 'list') {
      const kids = new Map();
      for (const k of [...files.keys(), ...dirs]) if (k.startsWith(p + '/')) { const n = k.slice(p.length + 1).split('/')[0]; if (!kids.has(n)) { const f = files.get(p + '/' + n); kids.set(n, { name: n, type: f ? 'file' : 'dir', size: f ? f.length : 0 }); } }
      return dirs.has(p) ? json({ entries: [...kids.values()] }) : new Response('', { status: 404 });
    }
    if (op === 'stat') {
      if (files.has(p)) return json({ type: 'file', size: files.get(p).length, trash: serverBin });
      return dirs.has(p) ? json({ type: 'dir', size: 0 }) : new Response('', { status: 404 });
    }
    if (op === 'move') {
      const f = u.searchParams.get('from'), t = u.searchParams.get('to');
      // two disks: the move into the bin cannot be a rename (the atomic saves inside one folder still are)
      if (moveFails && t.startsWith('/system/.trash/') && !f.startsWith('/system/.trash/')) return json({ ok: false, error: 'cross_device' }, 500);
      if (!files.has(f)) return new Response('', { status: 404 });
      files.set(t, files.get(f)); files.delete(f);
      // the device did it, the answer never arrived (weak Wi-Fi)
      if (loseAnswer === 'move' && /\.trash\//.test(t)) throw new TypeError('fetch failed');
      return json({ ok: true });
    }
    if (op === 'delete') {
      if (deleteFails.has(p)) return json({ ok: false }, 500);
      if (!files.has(p)) return new Response('', { status: 404 });
      files.delete(p);
      if (loseAnswer === 'delete' && p.startsWith('/data/')) throw new TypeError('fetch failed');
      if (serverBin) {               // the Handheld: the device itself moves it and writes the entry
        const db = JSON.parse(new TextDecoder().decode(files.get('/system/config/trash.json') || new TextEncoder().encode('{"items":[]}')));
        db.items.unshift({ orig: p, trash: '/media/.nucleos-trash/x', name: p.split('/').pop(), ts: 1 });
        files.set('/system/config/trash.json', new TextEncoder().encode(JSON.stringify(db)));
      }
      return json({ ok: true });
    }
    return new Response('', { status: 404 });
  };
  const fs = createFs({ fetchFn, caps: async () => ({ caps, limits: {} }) });
  const index = () => JSON.parse(new TextDecoder().decode(files.get('/system/config/trash.json')));
  return { fs, files, index, calls };
}
const put = (d, p, text) => d.files.set(p, new TextEncoder().encode(text));

test('a file goes to the bin with an entry the Recycle Bin app reads, and comes back', async () => {
  const d = device();
  put(d, '/data/Desktop/note.txt', 'hello');
  const e = await d.fs.trash('/data/Desktop/note.txt');
  assert.equal(d.files.has('/data/Desktop/note.txt'), false);
  assert.match(e.trash, /^\/system\/\.trash\/\d+_\d+_note\.txt$/, 'where every edition has always kept it');
  assert.deepEqual(Object.keys(d.index().items[0]).sort(), ['name', 'orig', 'trash', 'ts']);
  assert.equal(d.index().items[0].orig, '/data/Desktop/note.txt');
  await d.fs.move(e.trash, e.orig);                       // what the Recycle Bin app does to restore
  assert.equal(new TextDecoder().decode(d.files.get('/data/Desktop/note.txt')), 'hello');
});

test('with accounts the bin is the user\'s own', async () => {
  const d = device({ caps: ['users.multi'] });
  put(d, '/data/a.txt', 'x');
  assert.match((await d.fs.trash('/data/a.txt')).trash, /^\/system\/config\/\.trash\//);
});

test('a firmware that protects /system/.trash gets the bin in /system/config/.trash: nothing left behind, restorable', async () => {
  const d = device({ protectOldBin: true });
  put(d, '/data/a.txt', 'alpha');
  put(d, '/data/b.txt', 'beta');
  const a = await d.fs.trash('/data/a.txt');
  assert.match(a.trash, /^\/system\/config\/\.trash\/\d+_\d+_a\.txt$/);
  assert.equal(d.files.has('/data/a.txt'), false);
  assert.equal(new TextDecoder().decode(d.files.get(a.trash)), 'alpha');
  assert.equal([...d.files.keys()].filter((k) => k.startsWith('/system/.trash')).length, 0, 'not a byte in the refused bin');
  assert.deepEqual(d.index().items.map((i) => i.trash), [a.trash], 'one entry, the refused attempt unlisted');
  d.calls.length = 0;
  const b = await d.fs.trash('/data/b.txt');
  assert.match(b.trash, /^\/system\/config\/\.trash\//);
  assert.equal(d.calls.filter((c) => c.includes('/system/.trash')).length, 0, 'the refusal is remembered: no second try');
  await d.fs.move(a.trash, a.orig);                       // the Recycle Bin app's restore
  assert.equal(new TextDecoder().decode(d.files.get('/data/a.txt')), 'alpha');
  await d.fs.remove(b.trash);                             // and its "delete for good"
  assert.equal(d.files.has(b.trash), false);
});

test('a refused bin never becomes a way to move a protected file: it stays, nothing is listed', async () => {
  const d = device({ protectOldBin: true });
  put(d, '/system/registry/apps.json', '{}');
  await assert.rejects(d.fs.trash('/system/registry/apps.json'));
  assert.equal(new TextDecoder().decode(d.files.get('/system/registry/apps.json')), '{}');
  assert.equal(d.index().items.length, 0);
  assert.equal([...d.files.keys()].filter((k) => /\.trash\//.test(k)).length, 0, 'no copy left in any bin');
});

test('the oldest items go from whichever bin holds them', async () => {
  const d = device({ protectOldBin: false });
  const items = [];
  for (let i = 0; i < 20; i++) {
    const t = `/system/.trash/${i}_1_old${i}.txt`;
    put(d, t, String(i));
    items.push({ orig: `/data/old${i}.txt`, trash: t, name: `old${i}.txt`, ts: i });
  }
  items.push({ orig: '/data/x', trash: '/data/keep.txt', name: 'x', ts: 0 });   // an edited index: outside every bin
  put(d, '/data/keep.txt', 'mine');
  put(d, '/system/config/trash.json', JSON.stringify({ items }));
  put(d, '/data/new.txt', 'n');
  await d.fs.trash('/data/new.txt');
  assert.equal(d.index().items.length, 20);
  assert.equal(new TextDecoder().decode(d.files.get('/data/keep.txt')), 'mine', 'only what lies inside a bin is erased');
});

test('a move into the bin whose answer is lost is recognised as done: the file is in the bin, listed, never erased', async () => {
  const d = device({ loseAnswer: 'move' });
  put(d, '/data/doc.txt', 'only copy');
  const e = await d.fs.trash('/data/doc.txt');
  assert.equal(d.files.has('/data/doc.txt'), false);
  assert.equal(new TextDecoder().decode(d.files.get(e.trash)), 'only copy');
  assert.deepEqual(d.index().items.map((i) => i.trash), [e.trash]);
});

test('across two disks, a remove whose answer is lost keeps the copy in the bin', async () => {
  const d = device({ moveFails: true, loseAnswer: 'delete' });
  put(d, '/data/Music/song.mp3', 'abc');
  const e = await d.fs.trash('/data/Music/song.mp3');
  assert.equal(d.files.has('/data/Music/song.mp3'), false);
  assert.equal(new TextDecoder().decode(d.files.get(e.trash)), 'abc');
  assert.equal(d.index().items.length, 1);
});

test('across two disks the bytes are copied, and the original goes only once the copy is there', async () => {
  const d = device({ moveFails: true });
  put(d, '/data/Music/song.mp3', 'abc');
  const e = await d.fs.trash('/data/Music/song.mp3');
  assert.equal(new TextDecoder().decode(d.files.get(e.trash)), 'abc');
  assert.equal(d.files.has('/data/Music/song.mp3'), false);
});

test('a delete that fails changes nothing: the file stays, no copy, no entry', async () => {
  const d = device({ moveFails: true, deleteFails: new Set(['/data/locked.txt']) });
  put(d, '/data/locked.txt', 'keep me');
  await assert.rejects(d.fs.trash('/data/locked.txt'));
  assert.equal(new TextDecoder().decode(d.files.get('/data/locked.txt')), 'keep me');
  assert.equal(d.index().items.length, 0);
  assert.equal([...d.files.keys()].filter((k) => k.startsWith('/system/.trash/')).length, 0);
});

test('where the device trashes by itself, its own entry is used (no double entry, no bytes through the browser)', async () => {
  const d = device({ caps: ['fs.stat'], serverBin: true });
  put(d, '/data/Videos/big.mkv', 'video');
  const e = await d.fs.trash('/data/Videos/big.mkv');
  assert.equal(e.trash, '/media/.nucleos-trash/x');
  assert.equal(d.index().items.length, 1);
});

test('the bin keeps the 20 newest; the oldest leave only after the new one is in', async () => {
  const d = device();
  for (let i = 0; i < 22; i++) { put(d, `/data/f${i}.txt`, String(i)); await d.fs.trash(`/data/f${i}.txt`); }
  assert.equal(d.index().items.length, 20);
  assert.equal(d.index().items[0].name, 'f21.txt');
  assert.equal([...d.files.keys()].filter((k) => k.startsWith('/system/.trash/')).length, 20);
});

test('a damaged index is kept aside, never overwritten by an empty one', async () => {
  const d = device();
  put(d, '/system/config/trash.json', '{ not json');
  put(d, '/data/x.txt', 'x');
  await d.fs.trash('/data/x.txt');
  assert.equal(new TextDecoder().decode(d.files.get('/system/config/trash.corrupt.json')), '{ not json');
  assert.equal(d.index().items.length, 1);
});

test('the user\'s own folders are never trashed whole', async () => {
  const d = device();
  await assert.rejects(d.fs.trash('/data'), { code: 'denied' });
  await assert.rejects(d.fs.trash('/system'), { code: 'denied' });
});
