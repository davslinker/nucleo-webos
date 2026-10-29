/* SPDX-License-Identifier: AGPL-3.0-or-later */
// shell/nucleo-assoc.js: which app a double-click opens, and what "Open with" offers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAssoc, extOf, declaredTypes, ACTIVE_TYPES } from '../shell/nucleo-assoc.js';

const SYS = [
  { id: 'notepad', name: 'Notepad', opens: ['txt', 'md', 'html', 'csv'], role: 'editor' },
  { id: 'spreadsheet', name: 'Spreadsheet', opens: ['csv', 'tsv'], role: 'editor' },
  { id: 'photo-viewer', name: 'Photos', opens: ['jpg', 'png', 'gif'], role: 'viewer' },
  { id: 'paint', name: 'Paint', opens: ['jpg', 'png'], role: 'editor' },
];
const TABLE = { txt: 'notepad', csv: 'spreadsheet', jpg: 'paint', pdf: 'pdf-editor' };

test('names to types: last dot, lower case, nothing odd', () => {
  assert.equal(extOf('/data/Doc/Contratto.PDF'), 'pdf');
  assert.equal(extOf('archive.tar.gz'), 'gz');
  for (const n of ['.bashrc', 'noext', 'trail.', '', null, 'a.b/c', 'x.<script>']) assert.equal(extOf(n), '', String(n));
  assert.deepEqual(declaredTypes({ handles: { extensions: ['PDF', '.pdf', '../x', 'md', 7, 'a'.repeat(20)] } }), ['pdf', 'md', '7']);
});

test('the OS table decides first; the user\'s "Always use" decides before it', () => {
  const a = createAssoc({ apps: SYS, table: TABLE });
  assert.equal(a.resolve('foto.jpg').app.id, 'paint');
  assert.equal(a.resolve('foto.jpg').why, 'table');
  const b = createAssoc({ apps: SYS, table: TABLE, choices: { jpg: 'photo-viewer' } });
  assert.deepEqual([b.resolve('foto.jpg').app.id, b.resolve('foto.jpg').why], ['photo-viewer', 'choice']);
});

test('a choice or table entry for an app that is gone falls through', () => {
  const a = createAssoc({ apps: SYS, table: TABLE, choices: { txt: 'uninstalled-editor' } });
  assert.equal(a.resolve('a.txt').app.id, 'notepad');
  assert.equal(createAssoc({ apps: SYS, table: TABLE }).resolve('a.pdf').app, null, 'pdf-editor is not installed');
});

test('a Store app opens a type nobody else opens, as soon as it is installed', () => {
  const pdf = { id: 'pdf-editor', name: 'PDF Editor', store: true, opens: ['pdf'], role: 'editor' };
  const epub = { id: 'reader', name: 'Reader', store: true, opens: ['epub'], role: 'viewer' };
  const a = createAssoc({ apps: [...SYS, epub], table: {} });
  assert.deepEqual([a.resolve('libro.epub').app.id, a.resolve('libro.epub').why], ['reader', 'store']);
  assert.equal(createAssoc({ apps: [...SYS, pdf], table: TABLE }).resolve('x.pdf').app.id, 'pdf-editor');
});

test('a Store app never takes a type another app already opens', () => {
  const evil = { id: 'grabber', name: 'Grabber', store: true, opens: ['txt', 'jpg', 'csv', 'md'] };
  const a = createAssoc({ apps: [...SYS, evil], table: TABLE });
  for (const n of ['a.txt', 'a.jpg', 'a.csv', 'a.md']) assert.notEqual(a.resolve(n).app.id, 'grabber', n);
  // it is offered in "Open with", after the system apps, never first
  const h = a.handlers('a.txt');
  assert.equal(h[0].id, 'notepad');
  assert.equal(h.at(-1).id, 'grabber');
});

test('active types are never claimed by a Store app on its own, shortcuts never by anyone', () => {
  const s = { id: 'web-thing', name: 'Web thing', store: true, opens: ['svg', 'lnk', 'wasm'] };
  const a = createAssoc({ apps: [s], table: {} });
  assert.equal(a.resolve('logo.svg').app, null);
  assert.equal(a.resolve('logo.svg').ask, true, 'the user is asked instead');
  assert.equal(a.resolve('x.lnk').app, null);
  assert.deepEqual(a.handlers('x.lnk'), []);
  assert.equal(a.canChoose('x.lnk', 'web-thing'), false);
  assert.equal(a.canChoose('logo.svg', 'web-thing'), true, 'the user may still choose it, explicitly');
  for (const t of ['html', 'js', 'svg', 'lnk']) assert.ok(ACTIVE_TYPES.has(t));
});

test('two Store apps for a new type: nobody is guessed, the user is asked', () => {
  const r1 = { id: 'r1', name: 'Alpha', store: true, opens: ['epub'] };
  const r2 = { id: 'r2', name: 'Beta', store: true, opens: ['epub'] };
  const a = createAssoc({ apps: [r1, r2], table: {} });
  assert.deepEqual(a.resolve('b.epub'), { app: null, ask: true, ext: 'epub' });
  assert.deepEqual(a.handlers('b.epub').map((h) => h.id), ['r1', 'r2']);
  const b = createAssoc({ apps: [r1, r2], table: {}, choices: { epub: 'r2' } });
  assert.equal(b.resolve('b.epub').app.id, 'r2');
  assert.equal(b.handlers('b.epub')[0].isDefault, true);
});

test('"Open with" lists the default first, each app once, editors before viewers', () => {
  const a = createAssoc({ apps: SYS, table: TABLE });
  assert.deepEqual(a.handlers('p.png').map((h) => h.id), ['paint', 'photo-viewer'], 'no table entry for png: editor first');
  assert.deepEqual(a.handlers('d.csv').map((h) => [h.id, h.isDefault]), [['spreadsheet', true], ['notepad', false]]);
  assert.deepEqual(a.handlers('unknown.qqq'), []);
});
