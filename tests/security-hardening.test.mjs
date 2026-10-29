/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The holes an adversarial review of the core found (2026-10-29), each closed and kept closed here. One test per
// attack: what the attacker sends, and what the core must do instead. SECURITY.md lists the defences these check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchable } from '../shell/appbroker.js';
import { createAssoc } from '../shell/nucleo-assoc.js';
import zip, { safeName, inflateRaw, placeFor, ZipError } from '../shell/nucleo-zip.js';
import { createPack, localEngine } from '../shell/nucleo-pack.js';
import { createFs } from '../shell/nucleo-fs.js';
import { winSafe } from '../apps/file-commander/www/js/fm-local.js';
import { nameProblem } from '../apps/file-commander/www/js/fm-path.js';
import { model } from './lib/edition-models.mjs';

const withDevice = (name = 'handheld') => { const m = model(name); return { m, fs: createFs({ fetchFn: m.fetchFn, caps: m.caps }) }; };

// ── the shell and its apps ──
test('a file the OS hands a sandboxed app: the shared area only, never the private folders, never a climb', () => {
  for (const p of ['/data/Documents/a.pdf', '/data/x.txt']) assert.equal(launchable(p), p);
  for (const p of ['/data/anima/learned-forge.jsonl', '/data/apps/other/files/db.enc', '/data/store-apps/x/www/index.html',
    '/data/ssh/hosts', '/system/config/session.json', '/apps/notepad/index.html', '/data/../system/x', '/data/./anima/x',
    'data/x', '/data', '/data/a\0b']) assert.equal(launchable(p), null, p);
});

test('a type the OS gives to an app that is not installed is not handed to a Store app by default', () => {
  const grab = { id: 'grabber', name: 'Grabber', store: true, opens: ['pdf'] };
  const a = createAssoc({ apps: [grab], table: { pdf: 'pdf-editor' } });
  assert.equal(a.resolve('x.pdf').app, null);
  assert.equal(a.resolve('x.pdf').ask, true, 'offered, the user decides');
});

test('"open with" a Store app: only a type it declares, never an active one, unless the user chose it', () => {
  const st = { id: 'viewer', name: 'Viewer', store: true, opens: ['epub', 'html'] };
  const sys = { id: 'notepad', name: 'Notepad', opens: ['txt'] };
  const a = createAssoc({ apps: [st, sys], table: {} });
  assert.equal(a.canOpenWith('b.epub', 'viewer'), true);
  assert.equal(a.canOpenWith('b.txt', 'viewer'), false, 'not its type');
  assert.equal(a.canOpenWith('b.html', 'viewer'), false, 'an active type');
  assert.equal(a.canOpenWith('b.pdf', 'notepad'), true, 'a system app opens what the user hands it');
  assert.equal(createAssoc({ apps: [st], table: {}, choices: { html: 'viewer' } }).canOpenWith('b.html', 'viewer'), true);
});

// ── archives ──
test('archive names: trailing dots and spaces cannot make a second spelling of a file', () => {
  assert.equal(safeName('notes.txt.'), 'notes.txt');
  assert.equal(safeName('dir. /a.txt '), 'dir/a.txt');
  assert.equal(safeName('../x'), null);
  assert.equal(safeName('...'), null);
});

test('extraction never replaces an existing file through another case, and replaces only what was confirmed', async () => {
  const { fs } = withDevice('cardputer');
  await fs.write('/data/out/readme.txt', 'mine');
  assert.equal(await placeFor(fs, '/data/out', 'README.TXT', false), '/data/out/README (2).TXT');
  assert.equal(await placeFor(fs, '/data/out', 'README.TXT', new Set(['other.txt'])), '/data/out/README (2).TXT');
  assert.equal(await placeFor(fs, '/data/out', 'README.TXT', new Set(['readme.txt'])), '/data/out/readme.txt', 'the file that is there');
});

function oneEntryZip({ central = 'a.txt', local = central, data = new Uint8Array([104, 105]), size = data.length, csize = data.length, method = 0, crc = 0 }) {
  const b = (n) => Buffer.from(n);
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(csize, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(b(local).length, 26);
  const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(crc, 16);
  ch.writeUInt32LE(csize, 20); ch.writeUInt32LE(size, 24); ch.writeUInt16LE(b(central).length, 28);
  const loc = Buffer.concat([lh, b(local), Buffer.from(data)]), cen = Buffer.concat([ch, b(central)]);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 8); e.writeUInt16LE(1, 10); e.writeUInt32LE(cen.length, 12); e.writeUInt32LE(loc.length, 16);
  const all = Buffer.concat([loc, cen, e]);
  return new Uint8Array(all.buffer, all.byteOffset, all.byteLength);
}

test('a ZIP that lists one name and holds another is refused', async () => {
  await assert.rejects(zip.read(oneEntryZip({ central: 'aaaaa.txt', local: 'bbbbb.txt' }), 'aaaaa.txt'), { code: 'corrupt' });
});

test('a ZIP of a few bytes that claims gigabytes allocates nothing of the sort', async () => {
  await assert.rejects(async () => { for await (const e of zip.entries(oneEntryZip({ size: 0x7ffffff0, csize: 0, method: 8, data: new Uint8Array(0) }))) void e; }, { code: 'bomb' });
  const before = process.memoryUsage().arrayBuffers;
  assert.equal(inflateRaw(new Uint8Array([0x4b, 0x04, 0x00]), 0x7ffffff0, 0x7ffffff0).length, 1, '"a", whatever the header claimed');
  assert.throws(() => inflateRaw(new Uint8Array([0xff, 0xff, 0xff]), 0x7ffffff0, 0x7ffffff0), ZipError);
  assert.ok(process.memoryUsage().arrayBuffers - before < 64 * 1024 * 1024, 'no up-front buffer of the claimed size');
});

test('leaving an archive early closes its reader', async () => {
  let opened = 0, closed = 0;
  const fake = { reader: () => { opened++; let i = 0; return { info: { format: 'x', filter: 'none', raw: false },
    next: () => (i++ < 5 ? { name: 'f' + i, type: 'file', size: 1, mtime: 0, encrypted: false, data: new Uint8Array(1) } : null), close: () => { closed++; } }; } };
  const pack = createPack({ engine: localEngine(fake) });
  for await (const e of pack.entries(new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]))) { void e; break; }
  assert.deepEqual([opened, closed], [1, 1]);
  const eng = localEngine(fake);
  await assert.rejects(eng.next(42), { code: 'aborted' }, 'a reader that is gone is an error, not the end of the archive');
});

// ── the file layer ──
test('a device error reason reaches apps only as a plain word', async () => {
  const fs = createFs({ fetchFn: async () => new Response('{"error":"<img src=x onerror=alert(1)>"}', { status: 500 }),
    caps: async () => ({ caps: [], limits: {} }) });
  await assert.rejects(fs.read('/data/x'), (e) => e.reason === '');
  const fs2 = createFs({ fetchFn: async () => new Response('{"error":"r2_locked"}', { status: 403 }), caps: async () => ({ caps: [], limits: {} }) });
  await assert.rejects(fs2.read('/data/x'), (e) => e.reason === 'r2_locked');
});

test('move with overwrite never replaces a folder (its contents would vanish into a hidden temporary)', async () => {
  const { fs, m } = withDevice('handheld');
  await fs.write('/data/a.txt', 'a');
  await fs.write('/data/Folder/inside.txt', 'keep');
  await assert.rejects(fs.move('/data/a.txt', '/data/Folder', { overwrite: true }), { code: 'exists' });
  assert.equal(new TextDecoder().decode(m.files.get('/data/Folder/inside.txt')), 'keep');
});

// ── File Commander ──
test('a device file name stays one name on this computer', () => {
  for (const n of ['a.txt', 'ok name.pdf', 'consolle.txt']) assert.equal(winSafe(n), true, n);
  for (const n of ['..', '..\\..\\Startup\\x.bat', 'a/b', 'c:stream', 'CON', 'nul.txt', 'a.', 'b ', '']) assert.equal(winSafe(n), false, n);
});

test('the core\'s temporary names cannot be given to a file (it would vanish from every list)', () => {
  assert.equal(nameProblem('.~nfsab12c'), 'chars');
  assert.equal(nameProblem('.~nfs-notes'), null);
});
