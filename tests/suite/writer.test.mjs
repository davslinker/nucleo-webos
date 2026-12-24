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
const PG = require(join(WWW, 'js', 'paginate.js'));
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
  assert.deepEqual(order, ['/nucleo-app.js', 'js/runtime-fallback.js', 'js/sanitize.js', 'js/docx.js', 'js/formats.js', 'js/paginate.js', 'js/host.js', 'js/i18n.js', 'js/app.js']);
});

// ── Pages: the sheet is a stack of whole pages (js/paginate.js, drawn by layoutPages in app.js) ────────────
const P = 800, I = 600;                                   // a page 800 px tall with 100 px margins top and bottom
const col = (hs, gap = 12) => { let y = 0; return hs.map((h) => { const b = { top: y, bottom: y + h }; y += h + gap; return b; }); };

test('pages: text that fits on one page is left alone, and the sheet is one page', () => {
  const r = PG.plan(col([20, 20, 300]), { pageH: P, inner: I, border: 2 });
  assert.deepEqual(r.pushes, []);
  assert.equal(r.pages, 1);
  assert.equal(PG.plan([], { pageH: P, inner: I }).pages, 1, 'an empty document is one page');
});

test('pages: a block that would straddle the bottom margin starts the next page, with the margin that puts it there', () => {
  const blocks = col(Array(40).fill(20));                  // 32 px a line: line 18 (top 576) ends at 596, line 19 (608) would end at 628 > 600
  const r = PG.plan(blocks, { pageH: P, inner: I, border: 2 });
  assert.equal(r.pushes[0].i, 19);
  assert.equal(r.pushes[0].mt, P - blocks[18].bottom, 'margin-top = distance from the block before to the next page top');
  assert.deepEqual(r.pushes.map((x) => x.i), [19, 38], 'a page holds 19 lines of this column');
  assert.equal(r.pages, 3);
});

test('pages: a block that starts inside the bottom margin goes to the next page too', () => {
  const r = PG.plan([{ top: 0, bottom: 20 }, { top: 640, bottom: 660 }], { pageH: P, inner: I });
  assert.deepEqual(r.pushes, [{ i: 1, mt: P - 20 }]);
});

test('pages: a block taller than a page runs on; what follows is placed on a page, not in a margin', () => {
  // the tall block (900) starts on page 1 and ends inside page 2's text area: the next line simply follows it
  let r = PG.plan([{ top: 0, bottom: 20 }, { top: 32, bottom: 932 }, { top: 944, bottom: 964 }], { pageH: P, inner: I });
  assert.deepEqual(r.pushes, []);
  assert.equal(r.pages, 2);
  // a taller one ends in page 2's bottom margin: the next line goes to page 3
  r = PG.plan([{ top: 0, bottom: 20 }, { top: 32, bottom: 1420 }, { top: 1432, bottom: 1452 }], { pageH: P, inner: I });
  assert.deepEqual(r.pushes, [{ i: 2, mt: 2 * P - 1420 }]);
  assert.equal(r.pages, 3);
});

test('pages: a page break sends the next block to the next page; hidden blocks take no room', () => {
  const r = PG.plan([{ top: 0, bottom: 20 }, { top: 32, bottom: 34, pb: true }, { top: 34, bottom: 34 }, { top: 46, bottom: 66 }], { pageH: P, inner: I });
  assert.deepEqual(r.pushes.map((x) => x.i), [3]);
  assert.equal(r.pages, 2);
});

test('pages: the sheet counts its own margins and border: a last line reaching the bottom margin still fits, one more pixel opens a page', () => {
  assert.equal(PG.plan([{ top: 0, bottom: 598 }], { pageH: P, inner: I, border: 2 }).pages, 1);
  assert.equal(PG.plan([{ top: 0, bottom: 599 }], { pageH: P, inner: I, border: 2 }).pages, 2);
});

test('pages: for any run of blocks, nothing that fits a page ends up across a page margin, and the pages are whole', () => {
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let round = 0; round < 200; round++) {
    const hs = Array.from({ length: 1 + Math.floor(rnd() * 80) }, () => 8 + Math.floor(rnd() * (rnd() < 0.05 ? 900 : 120)));
    const blocks = col(hs, Math.floor(rnd() * 30));
    const r = PG.plan(blocks, { pageH: P, inner: I, border: 2 });
    const push = new Map(r.pushes.map((x) => [x.i, x.mt]));
    let shift = 0, prev = 0, end = 0;
    blocks.forEach((b, i) => {
      if (push.has(i)) shift = prev + push.get(i) - b.top;  // where the margin actually puts the block
      const top = b.top + shift, bottom = b.bottom + shift, h = bottom - top, k = Math.floor((top + 0.5) / P);
      assert.ok(top - k * P <= I + 0.5, 'round ' + round + ' block ' + i + ' starts in a margin at ' + top);
      if (h <= I) assert.ok(bottom - k * P <= I + 0.5, 'round ' + round + ' block ' + i + ' straddles a margin: ' + top + '..' + bottom);
      prev = bottom; end = bottom;
    });
    assert.equal(r.pages, Math.max(1, Math.ceil((end + (P - I) + 2 - 0.5) / P)), 'round ' + round + ': pages cover the content and the sheet margins');
  }
});

test('pages: the sheet is sized by layoutPages from the paper, in whole pages, and print is left to the browser', () => {
  const app = readFileSync(join(WWW, 'js', 'app.js'), 'utf8'), css = readFileSync(join(WWW, 'css', 'writer.css'), 'utf8');
  const apply = app.slice(app.indexOf('function applyPage()'), app.indexOf('// ---------- pages ----------'));
  assert.doesNotMatch(apply, /minHeight/, 'applyPage never sets the sheet height itself: a landscape or small sheet came out too tall');
  assert.match(apply, /layoutPages\(\)/);
  assert.match(apply, /setProperty\("--pad"/, 'where the page is zoomed, the margins of Page setup reach the sheet through --pad, which beats the small-screen padding');
  assert.doesNotMatch(apply, /setProperty\("padding"/, 'an inline !important padding would beat the print rule and double the margins on paper');
  assert.match(css, /@supports \(zoom:2\)\{\.page\{padding:var\(--pad,96px\)!important\}@media print\{\.page\{padding:0!important\}\}\}/, 'print: the page rule carries the margins, the sheet padding is 0');
  assert.match(app, /function applyZoom\(\)\{[^}]*flowSoon\(\)/, 'a zoom change lays the pages out again');
  assert.match(css, /\.editor\{outline:none;min-height:0;/, 'the editor has no fixed minimum height of its own');
  const print = css.match(/@media print\{body\{[^\n]*/)[0];
  assert.match(print, /\.editor\{min-height:0!important\}/, 'an inline min-height must not add blank pages when printing');
  assert.match(print, /\.page::before\{display:none!important\}/);
});

test('paper: B5 means two sheets, ISO 176 x 250 and JIS 182 x 257, and a Word file keeps the one it was made for', async () => {
  const app = readFileSync(join(WWW, 'js', 'app.js'), 'utf8');
  assert.match(app, /\["b5","B5 ISO \(176 × 250 mm\)",176\/25\.4,250\/25\.4\]/, 'B5 keeps its id and its size, so saved documents are unchanged');
  assert.match(app, /\["jb5","B5 JIS \(182 × 257 mm\)",182\/25\.4,257\/25\.4\]/, 'the B5 of Windows, Word and Japanese printers');
  for (const [id, w, h] of [['jb3', 364, 515], ['jb4', 257, 364], ['jb6', 128, 182]]) assert.match(app, new RegExp(`\\["${id}","B\\d JIS \\(${w} × ${h} mm\\)"`));
  // The importers pick the nearest sheet from their own table: both tables must tell JIS and ISO B5 apart.
  for (const f of ['docx.js', 'formats.js']) {
    const src = readFileSync(join(WWW, 'js', f), 'utf8');
    const table = new Function('return ' + /const PAPER = (\{[^\n]*\});/.exec(src)[1])();
    const nearest = (wMm, hMm) => { let best = '', d = Infinity; for (const [k, [w, h]] of Object.entries(table)) { const e = Math.abs(w - wMm / 25.4) + Math.abs(h - hMm / 25.4); if (e < d) { d = e; best = k; } } return best; };
    for (const [id, w, h] of [['jb5', 182, 257], ['b5', 176, 250], ['jb4', 257, 364], ['jb6', 128, 182], ['a4', 210, 297], ['a5', 148, 210]]) assert.equal(nearest(w, h), id, `${f}: ${w} x ${h} mm is ${id}`);
  }
});

test('docx spacing: a line in the file is the height it has on screen, and neighbouring margins add up to the gap drawn', () => {
  const src = readFileSync(join(WWW, 'js', 'docx.js'), 'utf8');
  assert.doesNotMatch(src, /\*\s*240\)[^;]*lineRule="auto"/, 'a "multiple" line is lh x the font\'s own line height in Word, not lh x the font size as on screen');
  assert.match(src, /lineAtLeast\(/);
  assert.match(src, /w:lineRule="atLeast"/, 'the screen height is written as "at least", so a tall inline picture can still grow the line');
  assert.match(src, /function edgeMar\(/, 'the margins as drawn (collapsed on screen, added up in Word) are written per paragraph');
  assert.match(src, /getElementById\("pageFlow"\)[\s\S]{0,120}disabled=true/, "the sheet's own page-flow spacing is not measured as the document's margins");
});
