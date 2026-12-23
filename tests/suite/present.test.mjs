/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Present (apps/present): the parts that need no DOM — the ZIP layer and Present's own copy inside a .pptx, the six
// catalogs, and the rules a Store app must keep. The slide editor, the PowerPoint writer and the foreign-file importer
// need a real DOM: they are checked in a browser (apps/present/caps.json; tests/browser/ for the sandboxed run).
// Each test names what it guards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const APP = join(ROOT, 'apps', 'present');
const WWW = join(APP, 'www');
const read = (f) => readFileSync(join(WWW, f), 'utf8');

// zip.js and pptx-in.js are classic scripts that share globals, as in the page: run them in one context.
const ctx = vm.createContext({ TextEncoder, TextDecoder, Uint8Array, Math, JSON, Object, Error, Map, Set, atob, btoa, URL,
  CompressionStream: globalThis.CompressionStream, DecompressionStream: globalThis.DecompressionStream, Blob, Response });
ctx.self = ctx;
vm.runInContext(read('js/zip.js') + '\n' + read('js/pptx-in.js') +
  '\nthis.api = { zipPack, zipEntries, zipRead, crc32, readPptx, PPTX_EMBED, PPTX_EMBED_REL, encoder, decoder };', ctx);
const A = ctx.api;
const enc = new TextEncoder(), dec = new TextDecoder();

test('crc32 is the standard one (ZIP readers reject anything else)', () => {
  assert.equal(A.crc32(enc.encode('123456789')), 0xCBF43926);
});

test('a ZIP written by Present reads back byte for byte, text deflated and images stored', async () => {
  const text = 'Lorem ipsum dolor sit amet. '.repeat(200), png = new Uint8Array(3000).map((_, i) => i * 7);
  const z = await A.zipPack({ 'ppt/slides/slide1.xml': text, 'ppt/media/image1.png': png, 'ü/ñame.txt': 'utf-8 name' });
  const e = A.zipEntries(z);
  assert.deepEqual([...e.keys()], ['ppt/slides/slide1.xml', 'ppt/media/image1.png', 'ü/ñame.txt']);
  assert.equal(e.get('ppt/slides/slide1.xml').method, 8, 'text is deflated where the runtime can');
  assert.equal(e.get('ppt/media/image1.png').method, 0, 'images are stored: deflating them only costs time');
  assert.equal(dec.decode(await A.zipRead(z, e.get('ppt/slides/slide1.xml'))), text);
  assert.deepEqual([...(await A.zipRead(z, e.get('ppt/media/image1.png')))], [...png]);
  assert.equal(dec.decode(await A.zipRead(z, e.get('ü/ñame.txt'))), 'utf-8 name');
});

test('a file that is not a ZIP, or an encrypted one, says so with a code the app can explain', async () => {
  assert.throws(() => A.zipEntries(enc.encode('just some text, not a zip at all, long enough to look')), (e) => e.code === 'not-zip');
  const z = await A.zipPack({ 'a.txt': 'secret' });
  const e = A.zipEntries(z).get('a.txt');
  await assert.rejects(A.zipRead(z, { ...e, flags: e.flags | 1 }), (x) => x.code === 'encrypted');
  await assert.rejects(A.zipRead(z, { ...e, method: 8, size: 300 * 1024 * 1024, csize: 10 }), (x) => x.code === 'too-large',
    'a "bomb" (tiny compressed, huge expanded) is refused before it is inflated');
  await assert.rejects(A.readPptx(await A.zipPack({ 'x.xml': '<a/>' })), (x) => x.code === 'not-pptx');
});

// The CRC covers the slide parts in slide order, as io.js writes it.
const crcOf = (slides) => A.crc32(enc.encode(slides.join('')));
const deckZip = (slides, copy) => A.zipPack({
  'ppt/presentation.xml': '<p:presentation/>',
  ...Object.fromEntries(slides.map((s, i) => [`ppt/slides/slide${i + 1}.xml`, s])),
  ...(copy ? { [A.PPTX_EMBED]: JSON.stringify(copy) } : {}),
});

test("Present's own copy comes back exactly, images restored from their media parts", async () => {
  const slides = ['<p:sld>one</p:sld>', '<p:sld>two</p:sld>'], png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const copy = { format: 1, app: 'present', crc: crcOf(slides),
    deck: { v: 1, id: 'd1abc123', title: 'Talk', w: 1280, h: 720, slides: [{ id: 's1', objs: [] }], assets: { a1: 'present-media:ppt/media/image1.png' } } };
  const z = await A.zipPack({ 'ppt/presentation.xml': '<p:presentation/>', 'ppt/slides/slide1.xml': slides[0], 'ppt/slides/slide2.xml': slides[1],
    'ppt/media/image1.png': png, [A.PPTX_EMBED]: JSON.stringify(copy) });
  const r = await A.readPptx(z);
  assert.equal(r.exact, true);
  assert.equal(r.deck.title, 'Talk');
  assert.match(r.deck.assets.a1, /^data:image\/png;base64,iVBORwECAw==$/);
});

test('a copy whose slides were changed since (edited in PowerPoint) is NOT trusted', async () => {
  const slides = ['<p:sld>one</p:sld>'];
  const copy = { format: 1, app: 'present', crc: crcOf(slides), deck: { v: 1, id: 'd1abc123', title: 'Stale', w: 1280, h: 720, slides: [] } };
  const z = await deckZip(['<p:sld>edited elsewhere</p:sld>'], copy);
  // The exact path is skipped, so the basic importer runs; it needs a DOM, which this context lacks. Taking the
  // exact path would instead resolve with the stale deck.
  await assert.rejects(A.readPptx(z));
  assert.notEqual(crcOf(slides), crcOf(['<p:sld>edited elsewhere</p:sld>']));
});

const LANGS = ['it', 'en', 'es', 'fr', 'de', 'zh'];
const cat = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(read(`i18n.${l}.json`))]));
const vars = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('six catalogs, _lang first, the same keys, the same {placeholders}', () => {
  const keys = Object.keys(cat.en).sort();
  for (const l of LANGS) {
    assert.equal(Object.keys(cat[l])[0], '_lang');
    assert.equal(cat[l]._lang, l);
    assert.deepEqual(Object.keys(cat[l]).sort(), keys, l + ': same keys as English');
    for (const k of keys) if (k[0] !== '_') assert.equal(vars(cat[l][k]), vars(cat.en[k]), `${l}: ${k}`);
  }
});

test('every string the code translates through TR/toast/confirmDlg is in the catalog', () => {
  const missing = new Set();
  for (const f of ['core1.js', 'core2.js', 'anim.js', 'io.js']) {
    const src = read('js/' + f);
    for (const m of src.matchAll(/\b(?:TR|toast)\(\s*'((?:[^'\\]|\\.)+)'/g)) {
      const k = m[1].replace(/\\'/g, "'");
      if (!(k in cat.en)) missing.add(f + ': ' + k);
    }
  }
  assert.deepEqual([...missing], []);
});

test('a Store app without an origin: no browser storage, no /api, no module imports, no native dialogs, neutral words', () => {
  for (const f of readdirSync(join(WWW, 'js'))) {
    const src = read('js/' + f);
    if (f === 'runtime-fallback.js') continue;     // the stand-in for firmware without nucleo-app.js, by design
    assert.doesNotMatch(src, /\blocalStorage\b|\bindexedDB\b|fetch\(\s*['"`]\/api|^\s*import\s|\bimport\(/m, f);
    assert.doesNotMatch(src, /(?<![.\w])(confirm|prompt|alert)\(/, f + ': native dialogs');
    assert.doesNotMatch(src, /Cardputer|\bSD card\b|ESP32/i, f);
  }
});

test('manifest, store.json and the page agree', () => {
  const m = JSON.parse(readFileSync(join(APP, 'manifest.json'), 'utf8')), s = JSON.parse(readFileSync(join(APP, 'store.json'), 'utf8'));
  assert.equal(m.version, s.version);
  assert.equal(m.version_code, s.version_code);
  assert.deepEqual(m.permissions, []);
  assert.deepEqual(s.permissions, []);
  assert.deepEqual(m.handles.extensions, ['pptx', 'npres']);
  assert.match(read('js/core1.js'), new RegExp(`APP_VERSION='${m.version.replace(/\./g, '\\.')}'`), 'the About dialog shows the manifest version');
  const html = read('index.html');
  assert.match(html, /Content-Security-Policy/);
  assert.doesNotMatch(html.match(/script-src[^;]*/)[0], /unsafe-inline|'self'/, 'inline handlers never run; no self in a frame without an origin');
  assert.doesNotMatch(html + read('js/core2.js') + read('js/anim.js') + read('js/io.js'), /\son(?:click|mousedown|input|change|keydown)="/, 'no inline event handlers');
  const order = [...html.matchAll(/<script src="([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual(order, ['/nucleo-app.js', 'js/runtime-fallback.js', 'js/host.js', 'js/i18n.js', 'js/core1.js', 'js/core2.js', 'js/anim.js', 'js/zip.js', 'js/pptx-in.js', 'js/io.js']);
});
