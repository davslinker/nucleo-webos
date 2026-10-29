/* SPDX-License-Identifier: AGPL-3.0-or-later */
// shell/nucleo-zip.js: archives written elsewhere read here, archives written here read elsewhere, hostile archives
// refused, and extract/compress straight onto every edition's /api/fs (the models in tests/lib/edition-models.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import zip, { inflateRaw, safeName, crc32, ZipError } from '../shell/nucleo-zip.js';
import { createFs } from '../shell/nucleo-fs.js';
import { EDITIONS, model } from './lib/edition-models.mjs';

// Made by Python's zipfile: hello.txt (deflate), dir/, dir/caffè.txt (stored, UTF-8 name), dir/rand.bin (deflate).
const PY = Buffer.from('UEsDBBQAAAAIAA94XV3NcdsOFQAAAFgCAAAJAAAAaGVsbG8udHh0c85MzFfIzc9LyVdUcB5lj7KpxAYAUEsDBBQAAAAAAA94XV0AAAAAAAAAAAAAAAAEAAAAZGlyL1BLAwQUAAAIAAAPeF1dW3goxgoAAAAKAAAADgAAAGRpci9jYWZmw6gudHh0w6DDqMOsw7LDuVBLAwQUAAAACAAPeF1dsVpyGCYBAAC4CwAADAAAAGRpci9yYW5kLmJpbmPoklxstMf7asq7Wp5pquvtToQ/LPjVKbHIcLfXleS3NdxTVdbZHg97kP+zQ3yhwS7Py0lvqrmmKK+1ORZ6P+9Hu9gC/Z0elxJfV3FOVlpjfTTkXu73NtH5ejvcLya8quSYpLja6kjw3ZxvrSLzdLe7XYh/WcE+UWGV5eGgO9lfW4Tn6mxzPR/3opxtgvxKi0OBt7O+NAvN0d7qci72eRlrv9wK84MBtzI/NwnO1trifDbmWSlLn+xyswP+NzM+NQrM0tzsdCb6aQlzr8wy0/1+N9I/NvDP1NjkeDrqSTFTj/RSk32+19M+1PPNUN/ocCrycRFjt9QS470+11Lf1/FOV9tgfzLiUSHDqNdHvT7q9VGvj3p91OujXh/1+qjXR70+VLwOAFBLAQIUABQAAAAIAA94XV3NcdsOFQAAAFgCAAAJAAAAAAAAAAAAAACAAQAAAABoZWxsby50eHRQSwECFAAUAAAAAAAPeF1dAAAAAAAAAAAAAAAABAAAAAAAAAAAABAA/UE8AAAAZGlyL1BLAQIUABQAAAgAAA94XV1beCjGCgAAAAoAAAAOAAAAAAAAAAAAAACAAV4AAABkaXIvY2FmZsOoLnR4dFBLAQIUABQAAAAIAA94XV2xWnIYJgEAALgLAAAMAAAAAAAAAAAAAACAAZQAAABkaXIvcmFuZC5iaW5QSwUGAAAAAAQABADfAAAA5AEAAAAA', 'base64');
const RAND = Uint8Array.from({ length: 3000 }, (_, i) => (i * 7919) % 251);
const text = (b) => new TextDecoder().decode(b);
const u8 = (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

// A hand-made archive: one entry with whatever header fields the test wants.
function rawZip({ name = 'a.txt', data = new Uint8Array(0), method = 0, size, csize, crc, flags = 0 }) {
  const nb = Buffer.from(name), body = Buffer.from(data);
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
  lh.writeUInt32LE(crc ?? 0, 14); lh.writeUInt32LE(csize ?? body.length, 18); lh.writeUInt32LE(size ?? body.length, 22); lh.writeUInt16LE(nb.length, 26);
  const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10);
  ch.writeUInt32LE(crc ?? 0, 16); ch.writeUInt32LE(csize ?? body.length, 20); ch.writeUInt32LE(size ?? body.length, 24); ch.writeUInt16LE(nb.length, 28);
  const local = Buffer.concat([lh, nb, body]), central = Buffer.concat([ch, nb]);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 8); e.writeUInt16LE(1, 10); e.writeUInt32LE(central.length, 12); e.writeUInt32LE(local.length, 16);
  return u8(Buffer.concat([local, central, e]));
}

test('reads an archive made by another program: names, folders, stored and deflated entries, UTF-8', async () => {
  const list = await zip.list(PY);
  assert.deepEqual(list.map((e) => [e.name, e.dir, e.size]), [['hello.txt', false, 600], ['dir/', true, 0], ['dir/caffè.txt', false, 10], ['dir/rand.bin', false, 3000]]);
  const got = {};
  for await (const e of zip.entries(PY)) if (!e.dir) got[e.name] = e.data;
  assert.equal(text(got['hello.txt']), 'Ciao mondo! '.repeat(50));
  assert.equal(text(got['dir/caffè.txt']), 'àèìòù');
  assert.deepEqual(got['dir/rand.bin'], RAND);
  assert.deepEqual(await zip.read(PY, 'dir/rand.bin'), RAND);
});

test('its own inflater (browsers without DecompressionStream) matches zlib at every level, stored blocks included', () => {
  const samples = [new Uint8Array(0), RAND, new TextEncoder().encode('abc'.repeat(20000)),
    Uint8Array.from({ length: 200000 }, (_, i) => (i * 2654435761) >>> 24)];
  for (const s of samples) for (const level of [0, 1, 6, 9]) {
    const z = u8(zlib.deflateRawSync(s, { level }));
    assert.deepEqual(inflateRaw(z, s.length), s, `level ${level}, ${s.length} bytes`);
  }
  assert.throws(() => inflateRaw(new Uint8Array([0xff, 0xff, 0xff])), ZipError);
});

test('the inflater also runs when the browser has no streams at all', async () => {
  const saved = globalThis.DecompressionStream;
  try {
    globalThis.DecompressionStream = undefined;
    const { default: z } = await import('../shell/nucleo-zip.js?nostreams');
    assert.deepEqual(await z.read(PY, 'dir/rand.bin'), RAND);
  } finally { globalThis.DecompressionStream = saved; }
});

test('archives written here open in another program (Python zipfile), deflated where it pays', async () => {
  const bytes = await zip.create([{ name: 'docs/', data: null }, { name: 'docs/nota.txt', data: 'ciao '.repeat(400) },
    { name: 'docs/€uro.bin', data: RAND }, { name: 'vuoto.txt', data: '' }]);
  const listed = await zip.list(bytes);
  assert.equal(listed.find((e) => e.name === 'docs/nota.txt').method, 8);
  let py;
  try {
    py = execFileSync('python', ['-I', '-c', `import zipfile,sys,io,json
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
assert z.testzip() is None
print(json.dumps({i.filename:[i.file_size,len(z.read(i))] for i in z.infolist()}))`], { input: Buffer.from(bytes) }).toString();
  } catch (e) { if (e.code === 'ENOENT') return; throw e; }       // no Python on this machine: the round trip below still runs
  assert.deepEqual(JSON.parse(py), { 'docs/': [0, 0], 'docs/nota.txt': [2000, 2000], 'docs/€uro.bin': [3000, 3000], 'vuoto.txt': [0, 0] });
});

test('round trip without CompressionStream: stored entries, still a valid archive', async () => {
  const saved = globalThis.CompressionStream;
  try {
    globalThis.CompressionStream = undefined;
    const { default: z } = await import('../shell/nucleo-zip.js?nodeflate');
    const bytes = await z.create([{ name: 'a.txt', data: 'x'.repeat(5000) }]);
    assert.equal((await z.list(bytes))[0].method, 0);
    assert.equal(text(await z.read(bytes, 'a.txt')), 'x'.repeat(5000));
  } finally { globalThis.CompressionStream = saved; }
});

test('names that would escape the destination are refused', () => {
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:/Windows/x', 'C:x', '..\\..\\x', 'a\\..\\..\\b', 'a/b\0c', 'a/con:x', '']) assert.equal(safeName(bad), null, bad);
  assert.equal(safeName('a/./b//c.txt'), 'a/b/c.txt');
  assert.equal(safeName('dir/'), 'dir/');
});

test('hostile archives: bombs, lying sizes, bad checksums, encryption, odd methods', async () => {
  const big = new Uint8Array(4 * 1024 * 1024);
  const bomb = rawZip({ name: 'b.bin', data: u8(zlib.deflateRawSync(big, { level: 9 })), method: 8, size: big.length, crc: crc32(big) });
  await assert.rejects(async () => { for await (const e of zip.entries(bomb)) void e; }, { code: 'bomb' });
  const liar = rawZip({ name: 'l.bin', data: u8(zlib.deflateRawSync(big.subarray(0, 50000))), method: 8, size: 10, crc: 0 });
  await assert.rejects(zip.read(liar, 'l.bin'), { code: 'corrupt' });
  await assert.rejects(zip.read(rawZip({ data: Buffer.from('hello'), crc: 1234 }), 'a.txt'), { code: 'corrupt' });
  await assert.rejects(zip.read(rawZip({ data: Buffer.from('hello'), flags: 1, crc: crc32(Buffer.from('hello')) }), 'a.txt'), { code: 'encrypted' });
  await assert.rejects(zip.read(rawZip({ data: Buffer.from('hello'), method: 14, crc: crc32(Buffer.from('hello')) }), 'a.txt'), { code: 'unsupported' });
  await assert.rejects(zip.list(new TextEncoder().encode('not a zip at all, just text')), { code: 'not-zip' });
  const slip = rawZip({ name: '../../evil.txt', data: Buffer.from('x'), crc: crc32(Buffer.from('x')) });
  const seen = []; for await (const e of zip.entries(slip)) seen.push(e);
  assert.deepEqual(seen, [{ name: '../../evil.txt', skipped: 'unsafe' }]);
});

for (const name of Object.keys(EDITIONS)) {
  const make = () => { const m = model(name); return { m, fs: createFs({ fetchFn: m.fetchFn, caps: m.caps }) }; };

  test(`${name}: extract onto the device, keeping existing files and skipping unsafe names`, async () => {
    const { m, fs } = make();
    await fs.write('/data/in/a.zip', PY);
    await fs.write('/data/out/hello.txt', 'mine');
    const steps = [];
    const r = await zip.extractTo(fs, '/data/in/a.zip', '/data/out', { onProgress: (d, t) => steps.push([d, t]) });
    assert.deepEqual(r, { files: 3, folders: 1, skipped: [] });
    assert.equal(await fs.readText('/data/out/hello.txt'), 'mine', 'never overwritten unless asked');
    assert.equal(await fs.readText('/data/out/hello (2).txt'), 'Ciao mondo! '.repeat(50));
    assert.equal(await fs.readText('/data/out/dir/caffè.txt'), 'àèìòù');
    assert.deepEqual(await fs.read('/data/out/dir/rand.bin'), RAND);
    assert.deepEqual(steps.at(-1), [3610, 3610]);
    const slip = rawZip({ name: '../evil.txt', data: Buffer.from('x'), crc: crc32(Buffer.from('x')) });
    assert.deepEqual((await zip.extractTo(fs, slip, '/data/out2')).skipped, ['../evil.txt']);
    assert.ok(![...m.files.keys()].some((k) => k.endsWith('evil.txt')));
  });

  test(`${name}: compress files and folders into an archive on the device, then read it back`, async () => {
    const { fs } = make();
    await fs.write('/data/Docs/a.txt', 'alpha '.repeat(100));
    await fs.write('/data/Docs/sub/b.bin', RAND);
    await fs.write('/data/c.txt', 'gamma');
    const r = await zip.compressTo(fs, ['/data/Docs', '/data/c.txt'], '/data/pack.zip');
    assert.equal(r.files, 3);
    const back = await fs.read('/data/pack.zip');
    assert.deepEqual((await zip.list(back)).map((e) => e.name).sort(), ['Docs/', 'Docs/a.txt', 'Docs/sub/', 'Docs/sub/b.bin', 'c.txt']);
    assert.deepEqual(await zip.read(back, 'Docs/sub/b.bin'), RAND);
    await assert.rejects(zip.compressTo(fs, ['/data/c.txt'], '/data/pack.zip'), { code: 'exists' });
  });
}
