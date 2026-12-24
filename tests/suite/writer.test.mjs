/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Writer (apps/writer): the parts that need no DOM — the ZIP layer and Writer's own copy inside a .docx, the URL
// and CSS filters of sanitize.js, the RTF/CSV readers and Markdown writer of formats.js, the six catalogs, and the
// rules a Store app must keep. The HTML filter and the Word/ODT readers need a real DOM: they are checked in a
// browser (docs in apps/writer/caps.json; tests/browser/ for the sandboxed run). Each test names what it guards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const ROOT = join(import.meta.dirname, '..', '..');
const APP = join(ROOT, 'apps', 'writer');
const WWW = join(APP, 'www');
globalThis.self = globalThis;                       // the modules look for CompressionStream on self, as in a page
const require = createRequire(import.meta.url);
const D = require(join(WWW, 'js', 'docx.js'));
const S = require(join(WWW, 'js', 'sanitize.js'));
const F = require(join(WWW, 'js', 'formats.js'));
const enc = new TextEncoder(), dec = new TextDecoder();

// ── ZIP and the .docx copy ─────────────────────────────────────────────────────────────────────────────
test('crc32 is the standard one (ZIP readers reject anything else)', () => {
  assert.equal(D.crc32(enc.encode('123456789')), 0xCBF43926);
});

test('a ZIP written by Writer reads back byte for byte, text deflated and images stored', async () => {
  const text = 'Lorem ipsum dolor sit amet. '.repeat(200), png = new Uint8Array(3000).map((_, i) => i * 7);
  const z = await D.zip({ 'word/document.xml': text, 'word/media/image1.png': png, 'ü/ñame.txt': 'utf-8 name' });
  const e = D.entries(z);
  assert.deepEqual([...e.keys()], ['word/document.xml', 'word/media/image1.png', 'ü/ñame.txt']);
  assert.equal(e.get('word/document.xml').method, 8, 'text is deflated where the runtime can');
  assert.equal(e.get('word/media/image1.png').method, 0, 'images are stored: deflating them only costs time');
  assert.equal(dec.decode(await D.read(z, e.get('word/document.xml'))), text);
  assert.deepEqual([...(await D.read(z, e.get('word/media/image1.png')))], [...png]);
  assert.equal(dec.decode(await D.read(z, e.get('ü/ñame.txt'))), 'utf-8 name');
});

test('a file that is not a ZIP, or an encrypted one, says so with a code the app can explain', async () => {
  assert.throws(() => D.entries(enc.encode('just some text, not a zip at all, long enough to look')), (e) => e.code === 'not-zip');
  const z = await D.zip({ 'a.txt': 'secret' });
  const e = D.entries(z).get('a.txt');
  await assert.rejects(D.read(z, { ...e, flags: e.flags | 1 }), (x) => x.code === 'encrypted');
  await assert.rejects(D.read(z, { ...e, method: 8, size: 300 * 1024 * 1024, csize: 10 }), (x) => x.code === 'too-large',
    'a "bomb" (tiny compressed, huge expanded) is refused before it is inflated');
  await assert.rejects(D.readDocx(await D.zip({ 'x.xml': '<a/>' })), (x) => x.code === 'not-docx');
});

test("Writer's own copy comes back exactly, images restored from their media parts", async () => {
  const docXml = '<w:document/>', png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const copy = { format: 3, app: 'writer', crc: D.crc32(enc.encode(docXml)),
    doc: { name: 'Lettera', html: '<p>Ciao</p><p><img src="nw-media:media/image1.png"></p>', page: { size: 'a4' } } };
  const z = await D.zip({ 'word/document.xml': docXml, 'word/media/image1.png': png, 'nucleo/writer.json': JSON.stringify(copy) });
  const r = await D.readDocx(z, () => { throw new Error('the Word parts must not be read'); });
  assert.equal(r.exact, true);
  assert.equal(r.name, 'Lettera');
  assert.equal(r.page.size, 'a4');
  assert.match(r.html, /<img src="data:image\/png;base64,iVBORwECAw=="/);
});

test('a copy whose document.xml was changed since (edited in Word) is NOT trusted', async () => {
  const copy = { crc: D.crc32(enc.encode('<old/>')), doc: { html: '<p>stale</p>' } };
  const z = await D.zip({ 'word/document.xml': '<w:document/>', 'nucleo/writer.json': JSON.stringify(copy) });
  let parsed = false;
  await D.readDocx(z, () => { parsed = true; throw new Error('stop'); }).catch(() => {});
  assert.equal(parsed, true, 'it falls back to the Word parts');
});

// ── sanitize.js: the pieces without a DOM ──────────────────────────────────────────────────────────────
test('links: only web, mail and phone addresses, and anchors to headings or bookmarks', () => {
  for (const ok of ['https://example.com/a?b=1', 'http://x.y', 'mailto:a@b.c', 'tel:+39123', '#h-intro', '#bm-budget'])
    assert.equal(S.safeHref(ok), ok, ok);
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,<b>', 'vbscript:x', '#toast', '#editor',
    'file:///etc/passwd', 'https://x.y/"onmouseover="a', '//evil.example', 'blob:https://x/y'])
    assert.equal(S.safeHref(bad), '', bad);
});

test('styles: typography and layout kept; url(), expressions, positioning and comments dropped', () => {
  assert.equal(S.cleanStyle('color:#c00; font-weight:bold; text-align:center'), 'color:#c00;font-weight:bold;text-align:center');
  for (const bad of ['background:url(https://x/t.png)', 'width:expression(alert(1))', 'position:fixed', 'top:0',
    'color:red/**/;', 'background-image:url(x)', 'display:none', 'behavior:url(x.htc)', 'font-family:"a<b"'])
    assert.equal(S.cleanStyle(bad), '', bad);
});

// ── formats.js ─────────────────────────────────────────────────────────────────────────────────────────
const RTF = String.raw`{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0\fnil Calibri;}}{\colortbl ;\red255\green0\blue0;}
{\*\generator Riched20 10.0}\pard\qc\b Titolo\b0\par
\pard Testo \i corsivo\i0 , \cf1 rosso\cf0 , caff\'e8 \u8364? fine.\par
{\field{\*\fldinst{HYPERLINK "https://example.com"}}{\fldrslt{link}}}\par
\trowd\cellx1000\cellx2000\pard\intbl A\cell B\cell\row
\trowd\cellx1000\cellx2000\pard\intbl C\cell D\cell\row
\pard Dopo\par
{\pict\pngblip\picwgoal1500 89504e470d0a1a0a0000}\par}`;

test('RTF: text, formatting, colours, accents, Unicode, links, tables and pictures', () => {
  const h = F.readRtf(RTF).html;
  assert.match(h, /<p style="text-align:center"><span style="font-weight:bold">Titolo<\/span><\/p>/);
  assert.match(h, /<span style="font-style:italic">corsivo<\/span>/);
  assert.match(h, /<span style="color:#ff0000">rosso<\/span>/);
  assert.match(h, /caffè € fine\./, "\\'e8 is cp1252, \\u8364 is the euro and its ? fallback is skipped");
  assert.match(h, /<a href="https:\/\/example.com">link<\/a>/);
  assert.match(h, /<table><tr><td><p>A<\/p><\/td><td><p>B<\/p><\/td><\/tr><tr><td><p>C<\/p><\/td><td><p>D<\/p><\/td><\/tr><\/table><p>Dopo<\/p>/,
    'the table ends at the first paragraph outside it');
  assert.match(h, /<img src="data:image\/png;base64,iVBORw0KGgoAAA==" style="width:100px">/);
  assert.doesNotMatch(h, /Calibri|Riched20/, 'font table and generator are not text');
  assert.throws(() => F.readRtf('hello'), (e) => e.code === 'not-doc');
});

test('RTF: markup in the text stays text (the filter is the second line, not the first)', () => {
  const h = F.readRtf(String.raw`{\rtf1 <img src=x onerror=alert(1)> \{braces\}\par}`).html;
  assert.match(h, /&lt;img src=x onerror=alert\(1\)&gt; \{braces\}/);
});

test('CSV/TSV: separator found, quotes and doubled quotes, header row', () => {
  const h = F.readCsv('Nome;Città;Nota\n"Rossi, Mario";Roma;"dice ""ciao"""\nBianchi;Milano;\n').html;
  assert.match(h, /^<table><tr><th>Nome<\/th><th>Città<\/th><th>Nota<\/th><\/tr>/);
  assert.match(h, /<td>Rossi, Mario<\/td><td>Roma<\/td><td>dice &quot;ciao&quot;<\/td>/);
  assert.match(F.readCsv('a\tb\n1\t2', '\t').html, /<td>1<\/td><td>2<\/td>/);
  assert.match(F.readCsv('<b>x</b>,y').html, /&lt;b&gt;x&lt;\/b&gt;/);
});

test('lengths: cm, mm, in, pt to CSS px', () => {
  assert.equal(Math.round(F.px('2.54cm')), 96);
  assert.equal(Math.round(F.px('25.4mm')), 96);
  assert.equal(F.px('1in'), 96);
  assert.equal(F.px('12pt'), 16);
  assert.ok(Number.isNaN(F.px('auto')));
});

// A minimal element tree for toMarkdown (it only reads tagName, children, childNodes, attributes, classList).
function el(tag, attrs, ...kids) {
  const node = { nodeType: 1, tagName: tag.toUpperCase(), attrs: attrs || {}, childNodes: [], getAttribute: (a) => node.attrs[a] ?? null,
    classList: { contains: (c) => String(node.attrs.class || '').split(' ').includes(c) } };
  for (const k of kids) node.childNodes.push(typeof k === 'string' ? { nodeType: 3, nodeValue: k } : k);
  Object.defineProperty(node, 'children', { get: () => node.childNodes.filter((c) => c.nodeType === 1) });
  Object.defineProperty(node, 'textContent', { get: () => node.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('') });
  node.cloneNode = () => node;
  node.querySelectorAll = () => [];
  return node;
}
test('Markdown out: headings, emphasis, links, lists, quotes, page breaks', () => {
  const doc = el('article', {},
    el('h1', {}, 'Titolo'), el('p', {}, 'Un ', el('b', {}, 'grassetto'), ' e un ', el('a', { href: 'https://x.y' }, 'link'), ' *non* enfasi'),
    el('ul', {}, el('li', {}, 'uno'), el('li', {}, 'due')), el('blockquote', {}, 'cit'), el('div', { class: 'pb' }));
  assert.equal(F.toMarkdown(doc), '# Titolo\n\nUn **grassetto** e un [link](https://x.y) \\*non\\* enfasi\n\n- uno\n- due\n\n> cit\n\n---\n');
});

// ── catalogs and Store rules ───────────────────────────────────────────────────────────────────────────
const LANGS = ['en', 'it', 'es', 'fr', 'de', 'zh'];
const cat = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(readFileSync(join(WWW, `i18n.${l}.json`), 'utf8'))]));
const vars = (v) => [...JSON.stringify(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

test('six catalogs, the same keys, the same {placeholders}', () => {
  const keys = Object.keys(cat.en).sort();
  for (const l of LANGS) {
    assert.deepEqual(Object.keys(cat[l]).sort(), keys, l + ': same keys as English');
    for (const k of keys) if (k[0] !== '_') assert.equal(vars(cat[l][k]), vars(cat.en[k]), `${l}: ${k}`);
  }
});

test('every string the code translates is in the catalog', () => {
  const src = readFileSync(join(WWW, 'js', 'app.js'), 'utf8');
  const missing = new Set();
  for (const m of src.matchAll(/\b(?:TR|toast|setStatus)\(\s*"((?:[^"\\]|\\.)+)"/g)) {
    const k = JSON.parse('"' + m[1] + '"');
    if (!(k in cat.en)) missing.add(k);
  }
  for (const m of src.matchAll(/\[\s*"([^"]{2,120})"\s*,\s*"(?:ai|zoom|tog|cmd|ls|blk|case|pb|hr|new|open|save|saveas|rename|txt|md|print|setup|del|cut|copy|paste|pastetxt|find|fullscreen|tablepick|image|link|bookmark|toc|tocup|date|chars|styles|spell|wc|pdict|fonts|settings|keys|about)[:"]/g))
    if (!(m[1] in cat.en)) missing.add(m[1]);
  assert.deepEqual([...missing], []);
});

test('a Store app without an origin: no browser storage, no /api, no module imports, neutral words', () => {
  for (const f of readdirSync(join(WWW, 'js'))) {
    const src = readFileSync(join(WWW, 'js', f), 'utf8');
    if (f === 'runtime-fallback.js') continue;     // the stand-in for firmware without nucleo-app.js, by design
    assert.doesNotMatch(src, /\blocalStorage\b|\bindexedDB\b|fetch\(\s*['"`]\/api|^\s*import\s|\bimport\(/m, f);
    assert.doesNotMatch(src, /Cardputer|\bSD card\b|ESP32/i, f);
  }
});

test('manifest, store.json and the page agree', () => {
  const m = JSON.parse(readFileSync(join(APP, 'manifest.json'), 'utf8')), s = JSON.parse(readFileSync(join(APP, 'store.json'), 'utf8'));
  assert.equal(m.version, s.version);
  assert.equal(m.version_code, s.version_code);
  // the signed manifest carries the broker permission (the shell grants ai.cloud from it); store.json's permissions are
  // the channel's DEVICE vocabulary (net, mic, ...), of which Writer needs none
  assert.deepEqual(m.permissions, ['ai.cloud'], 'only the ANIMA menu needs a permission');
  assert.deepEqual(s.permissions, []);
  assert.ok(m.handles.extensions.includes('docx'));
  const html = readFileSync(join(WWW, 'index.html'), 'utf8');
  assert.match(html, /Content-Security-Policy/);
  assert.doesNotMatch(html.match(/script-src[^;]*/)[0], /unsafe-inline|'self'/, 'inline handlers never run; no self in a frame without an origin');
  const order = [...html.matchAll(/<script src="([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual(order, ['/nucleo-app.js', 'js/runtime-fallback.js', 'js/sanitize.js', 'js/docx.js', 'js/formats.js', 'js/host.js', 'js/i18n.js', 'js/app.js']);
});

test('Insert image opens the OS Open sheet (device storage first, "from this computer" in the sheet), not a bare file input', () => {
  const html = readFileSync(join(WWW, 'index.html'), 'utf8'), app = readFileSync(join(WWW, 'js', 'app.js'), 'utf8');
  assert.doesNotMatch(html, /type="file"/, 'the browser picker is reached through the sheet, never opened first');
  const fn = app.slice(app.indexOf('async function pickImage'), app.indexOf('async function insertImageFile'));
  assert.match(fn, /H\.files\.open\(IMG_TYPES\)/);
  assert.match(app, /\$\("imageBtn"\)\.onclick=pickImage/);
  assert.match(app, /const IMG_TYPES=Object\.keys\(IMG_MIME\)/);
});
