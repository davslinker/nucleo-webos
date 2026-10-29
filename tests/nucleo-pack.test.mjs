/* SPDX-License-Identifier: AGPL-3.0-or-later */
// shell/nucleo-pack.js with the real engine (libarchive built by tools/libarchive-wasm, run in-process): archives made
// by RAR and 7-Zip read here, every format written here read back (and by Python where it can), hostile archives
// refused, and extract/compress straight onto every edition's /api/fs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import createLibarchive from '../shell/vendor/libarchive/libarchive.mjs';
import { createEngine } from '../shell/nucleo-pack-engine.js';
import { createPack, localEngine, detect, kindOf, isArchive, messageKey } from '../shell/nucleo-pack.js';
import { createFs } from '../shell/nucleo-fs.js';
import { EDITIONS, model } from './lib/edition-models.mjs';

const engine = createEngine(await createLibarchive());
const pack = createPack({ engine: localEngine(engine) });
const FX = (n) => new Uint8Array(readFileSync(new URL('./fixtures/archives/' + n, import.meta.url)));
const text = (b) => new TextDecoder().decode(b);
const u8 = (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
const all = async (bytes, opts) => { const o = {}; for await (const e of pack.entries(bytes, opts)) if (!e.dir && !e.skipped) o[e.name] = e.data; return o; };

// A tar written by hand, with whatever names and types a hostile one would carry.
function tar(entries) {
  const blocks = [];
  for (const { name, data = new Uint8Array(0), type = '0', link = '' } of entries) {
    const h = new Uint8Array(512);
    const put = (s, at, len) => h.set(new TextEncoder().encode(s).subarray(0, len), at);
    put(name, 0, 100); put('0000644\0', 100, 8); put('0000000\0', 108, 8); put('0000000\0', 116, 8);
    put(data.length.toString(8).padStart(11, '0') + '\0', 124, 12); put('00000000000\0', 136, 12);
    put('        ', 148, 8); put(type, 156, 1); put(link, 157, 100); put('ustar\0', 257, 6); put('00', 263, 2);
    const sum = h.reduce((a, b) => a + b, 0);
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    blocks.push(h, data, new Uint8Array((512 - (data.length % 512)) % 512));
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((n, b) => n + b.length, 0));
  let p = 0; for (const b of blocks) { out.set(b, p); p += b.length; }
  return out;
}

test('the engine is our own build: libarchive 3.8 with zlib, bzip2, liblzma, zstd, lz4 and mbed TLS, no OpenSSL', () => {
  const v = engine.version();
  assert.match(v, /libarchive 3\.8\./);
  for (const lib of ['zlib/', 'liblzma/', 'bz2lib/', 'libzstd/', 'liblz4/']) assert.ok(v.includes(lib), lib + ' in ' + v);
  assert.ok(!/openssl/i.test(v), v);
});

test('RAR 4 and RAR 5 archives made by RAR open: names, folders, contents', async () => {
  const r4 = await pack.list(FX('test_read_format_rar.rar'));
  assert.equal(r4.format.startsWith('RAR'), true);
  assert.deepEqual(r4.entries.filter((e) => !e.dir && !e.unsafe).map((e) => e.name).sort(), ['test.txt', 'testdir/test.txt']);
  assert.deepEqual(r4.entries.filter((e) => e.type === 'link').map((e) => e.name), ['testlink'], 'a link is listed, never written');
  const f4 = await all(FX('test_read_format_rar.rar'));
  assert.equal(text(f4['test.txt']), 'test text document\r\n');
  const r5 = await all(FX('test_read_format_rar5_compressed.rar'));
  assert.equal(r5['test.bin'].length, 1200);
  assert.match(text((await all(FX('test_read_format_rar5_stored.rar')))['helloworld.txt']), /hello/i);
});

test('7z archives made by 7-Zip open with LZMA, LZMA2 and BZip2, to the same bytes', async () => {
  const got = [];
  for (const n of ['lzma1', 'lzma2', 'bzip2']) got.push((await all(FX(`test_read_format_7zip_${n}.7z`))).file1);
  assert.equal(got[0].length, 2844);
  assert.deepEqual(got[1], got[0]);
  assert.deepEqual(got[2], got[0]);
});

test('an encrypted RAR is reported, and refused without its password', async () => {
  const b = FX('test_read_format_rar_encryption_data.rar');
  assert.equal((await pack.list(b)).encrypted, true);
  const { fs } = withDevice('handheld');
  await fs.write('/data/s.rar', b);
  await assert.rejects(pack.extractTo(fs, '/data/s.rar', '/data/s'), { code: 'password' });
  assert.equal(messageKey({ code: 'password' }), 'zip_err_password');
});

test('every format written here reads back; tar.gz and tar.xz also open in Python', async () => {
  const files = [{ name: 'Docs', dir: true }, { name: 'Docs/nota.txt', data: 'ciao '.repeat(500) }, { name: 'àèì.bin', data: new Uint8Array(4000).map((_, i) => i * 31) }];
  for (const format of pack.formats.write) {
    const bytes = await pack.create(files, { format });
    const got = await all(bytes);
    assert.equal(text(got['Docs/nota.txt']), 'ciao '.repeat(500), format);
    assert.equal(got['àèì.bin'].length, 4000, format);
    assert.equal(kindOf('x.' + format), format === 'tgz' ? 'tgz' : format);
  }
  assert.equal(detect(await pack.create(files, { format: '7z' })), '7z');
  for (const format of ['tar.gz', 'tar.xz', 'tar.bz2']) {
    const bytes = await pack.create(files, { format });
    let out;
    try {
      out = execFileSync('python', ['-I', '-c', 'import tarfile,sys,io;t=tarfile.open(fileobj=io.BytesIO(sys.stdin.buffer.read()));print(sorted(m.name for m in t.getmembers()))'], { input: Buffer.from(bytes) }).toString();
    } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    assert.match(out, /Docs\/nota\.txt/, format);
  }
});

test('a ZIP with a password: AES-256 written, read back only with the right password', async () => {
  const bytes = await pack.create([{ name: 'segreto.txt', data: 'solo per te' }], { format: 'zip', password: 'pw-123' });
  assert.equal((await pack.list(bytes)).encrypted, true);
  assert.equal(text((await all(bytes, { password: 'pw-123' }))['segreto.txt']), 'solo per te');
  await assert.rejects(all(bytes, { password: 'wrong' }), (e) => e.code === 'password' || e.code === 'corrupt');
  await assert.rejects(pack.create([{ name: 'a', data: 'x' }], { format: 'tar.gz', password: 'x' }), { code: 'unsupported' });
});

test('one compressed file (.gz, .xz, .zst) opens as that file, named after the archive', async () => {
  const gz = u8(zlib.gzipSync(Buffer.from('riga\n'.repeat(100))));
  const l = await pack.list(gz, { name: 'diario.txt.gz' });
  assert.deepEqual(l.entries.map((e) => e.name), ['diario.txt']);
  const { fs } = withDevice('p4');
  await fs.write('/data/diario.txt.gz', gz);
  const r = await pack.extractTo(fs, '/data/diario.txt.gz', '/data/out');
  assert.equal(r.files, 1);
  assert.equal(await fs.readText('/data/out/diario.txt'), 'riga\n'.repeat(100));
  await assert.rejects(pack.list(new TextEncoder().encode('just some text, not an archive')), { code: 'not-archive' });
});

test('hostile archives: names that climb out, absolute names, links and devices are never written', async () => {
  const evil = tar([{ name: '../evil.txt', data: new TextEncoder().encode('x') }, { name: '/etc/passwd', data: new TextEncoder().encode('x') },
    { name: 'link', type: '2', link: '/etc/shadow' }, { name: 'ok.txt', data: new TextEncoder().encode('fine') }]);
  const { m, fs } = withDevice('cardputer');
  const r = await pack.extractTo(fs, evil, '/data/t', { name: 'evil.tar' });
  assert.equal(r.files, 1);
  assert.deepEqual(r.skipped.sort(), ['../evil.txt', '/etc/passwd', 'link'].sort());
  assert.deepEqual([...m.files.keys()].filter((k) => k.startsWith('/data/t')), ['/data/t/ok.txt']);
});

test('bombs stop while decompressing, whatever the headers say', async () => {
  const bomb = u8(zlib.gzipSync(Buffer.alloc(80 * 1024 * 1024, 0x61), { level: 9 }));   // 80 MB of one letter in ~80 KB
  await assert.rejects(all(bomb, { name: 'z.gz' }), { code: 'bomb' });
  const big = tar([{ name: 'a.bin', data: new Uint8Array(2 * 1024 * 1024) }]);
  await assert.rejects(all(big, { limits: { entries: 10, total: 1e9, entry: 1024 * 1024, ratio: 1000 } }), { code: 'too-large' });
});

test('what the OS treats as an archive', () => {
  for (const n of ['a.zip', 'a.7z', 'a.rar', 'a.tar.gz', 'a.tgz', 'a.tar.zst', 'a.iso', 'a.cab', 'a.deb', 'a.xz']) assert.ok(isArchive(n), n);
  for (const n of ['a.txt', 'a.pdf', 'a.docx', 'a.epub', 'a.apk']) assert.ok(!isArchive(n), n);
});

function withDevice(name) { const m = model(name); return { m, fs: createFs({ fetchFn: m.fetchFn, caps: m.caps }) }; }

for (const name of Object.keys(EDITIONS)) {
  test(`${name}: a RAR extracted and a folder packed as 7z and tar.xz, on the device`, async () => {
    const { fs } = withDevice(name);
    await fs.write('/data/in/a.rar', FX('test_read_format_rar.rar'));
    const r = await pack.extractTo(fs, '/data/in/a.rar', '/data/out', { onProgress: () => {} });
    assert.equal(r.files, 2);
    assert.equal(await fs.readText('/data/out/testdir/test.txt'), 'test text document\r\n');
    for (const ext of ['7z', 'tar.xz']) {
      const res = await pack.compressTo(fs, ['/data/out'], '/data/pack.' + ext);
      assert.equal(res.files, 2, ext);
      const back = await all(await fs.read('/data/pack.' + ext));
      assert.equal(text(back['out/test.txt']), 'test text document\r\n', ext);
    }
    await assert.rejects(pack.compressTo(fs, ['/data/out'], '/data/pack.7z'), { code: 'exists' });
  });
}
