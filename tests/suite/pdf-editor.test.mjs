/* SPDX-License-Identifier: AGPL-3.0-or-later */
// PDF Editor (apps/pdf-editor): its real host.js and app.js driven in a node:vm context
// (tests/suite/lib/pdf-editor-harness.mjs) the way a person uses it: open, insert, rotate, undo, save,
// print, search, keys, dialogs. Each test names the failure it guards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadEditor, makeEvent, catalog, parsePage, APP, LANGS } from './lib/pdf-editor-harness.mjs';

const TWO = { pages: [[612, 792], [612, 792]] };
const THREE = { pages: [[612, 792], [612, 792], [612, 792]] };
const body = (ed) => ed.doc.body;
const ctrl = (ed, k, o = {}) => ed.key(k, { ctrl: true, ...o }, body(ed));
const scripts = (ed) => ed.doc.head.children.filter((c) => c.localName === 'script');
const thumbKeys = (ed) => ed.$('thumbs').children.map((li) => li.dataset.key);
const CJK = /[一-鿿]/;

async function withStamp(ed, text = 'ACME') {
  ed.click('btnNewStamp');
  ed.doc.querySelector('.tab[data-tab="text"]').click();
  ed.$('txtValue').value = text;
  ed.$('txtValue').dispatchEvent(makeEvent('input'));
  ed.$('newOk').click();
  await ed.settle();
}

// ── opening ──────────────────────────────────────────────────────────────────────────────────────────
test('a PDF with a broken page leaves the open document alone, and the broken one is closed', async () => {
  const ed = await loadEditor({ docs: { a: TWO, bad: { pages: THREE.pages, badPage: 2 } } });
  await ed.open('a');
  await ed.open('bad');
  assert.equal(ed.toast(), ed.t('err.open'));
  assert.equal(ed.$('docName').textContent, 'a.pdf', 'the first document is still the one shown');
  assert.equal(ed.pages().length, 2);
  assert.deepEqual(ed.h.destroyed, ['bad'], 'the half-read file is closed, the shown one is not');
});

test('a PDF without pages is refused with its own message, the open document stays', async () => {
  const ed = await loadEditor({ docs: { a: TWO, empty: { pages: [] } } });
  await ed.open('a');
  await ed.open('empty');
  assert.equal(ed.toast(), ed.t('err.noPages'));
  assert.equal(ed.$('docName').textContent, 'a.pdf');
  assert.equal(ed.pages().length, 2);
});

test('a PDF whose pages the writer cannot find still opens, read-only, and says so up front', async () => {
  const ed = await loadEditor({ docs: { odd: { pages: TWO.pages, noRefs: true, writerBlind: true } } });
  await ed.open('odd');
  assert.equal(ed.pages().length, 2, 'pdf.js can show it');
  assert.equal(ed.$('banner').hidden, false);
  assert.equal(ed.$('bannerText').textContent, ed.t('err.unwritable'));
});

test('a second Open while one is loading is ignored (no two documents interleaved)', async () => {
  const ed = await loadEditor({ docs: { a: TWO } });
  const file = new File([new TextEncoder().encode('%PDF-1.7 a\n')], 'a.pdf');
  const drop = () => ed.$('viewer').dispatchEvent(makeEvent('drop', { dataTransfer: { files: [file], types: ['Files'] } }));
  drop(); drop();
  await ed.settle(20);
  assert.equal(ed.h.tasks.length, 1, 'one pdf.js load');
  assert.equal(ed.pages().length, 2);
});

test('the Open sheet already up (a second click) is not reported as a damaged PDF', async () => {
  const ed = await loadEditor({ docs: { a: TWO } });
  ed.h.openAnswers.push(Object.assign(new Error('busy'), { code: 'busy' }));
  ed.click('btnOpen');
  await ed.settle();
  assert.equal(ed.toast(), '');
});

// ── pdf.js worker and passwords ────────────────────────────────────────────────────────────────────────
test('a password typed after more than 12 s does not move pdf.js off its worker or ask twice', async () => {
  const ed = await loadEditor({ docs: { secret: { pages: TWO.pages, password: 'pw' } } });
  ed.h.openAnswers.push([{ name: 'secret.pdf', data: new TextEncoder().encode('%PDF-1.7 secret\n').buffer }]);
  ed.click('btnOpen');
  await ed.settle();
  assert.equal(ed.$('dlgAsk').open, true, 'the password is asked');
  await ed.tick(13000);
  assert.equal(scripts(ed).length, 0, 'no fallback to the page');
  ed.$('askInput').value = 'pw';
  ed.click('askOk');
  await ed.settle(20);
  assert.equal(ed.$('docName').textContent, 'secret.pdf');
  assert.equal(ed.h.tasks.length, 1, 'one load, one prompt');
});

test('a large file that takes long to parse stays on the worker once the worker has answered', async () => {
  const ed = await loadEditor({ docs: { big: { pages: TWO.pages, holdFirst: true } } });
  await ed.open('big');
  await ed.tick(13000);
  assert.equal(scripts(ed).length, 0);
  ed.h.held.shift()();
  await ed.settle(20);
  assert.equal(ed.$('docName').textContent, 'big.pdf');
  assert.equal(ed.h.tasks.length, 1);
});

test('a worker that never starts: after 12 s pdf.js runs on the page and the file opens', async () => {
  const ed = await loadEditor({ docs: { a: { pages: TWO.pages, holdFirst: true } }, workerReady: false });
  await ed.open('a');
  await ed.tick(12001);
  const s = scripts(ed);
  assert.equal(s.length, 1, 'the worker code is loaded into the page');
  ed.win.pdfjsWorker = {};
  s[0].onload();
  await ed.settle(20);
  assert.equal(ed.$('docName').textContent, 'a.pdf');
});

test('Enter in the password field opens the file (the form\'s first button is Cancel)', async () => {
  const ed = await loadEditor({ docs: { secret: { pages: TWO.pages, password: 'pw' } } });
  await ed.open('secret');
  ed.$('askInput').value = 'pw';
  ed.key('Enter', {}, ed.$('askInput'));
  await ed.settle(20);
  assert.equal(ed.$('docName').textContent, 'secret.pdf');
  assert.notEqual(ed.toast(), ed.t('err.cancelled'));
});

// ── the new stamp dialog ─────────────────────────────────────────────────────────────────────────────
test('Enter in the stamp\'s name field creates it instead of closing the dialog', async () => {
  const ed = await loadEditor();
  ed.click('btnNewStamp');
  ed.doc.querySelector('.tab[data-tab="text"]').click();
  ed.$('txtValue').value = 'ACME';
  ed.$('txtValue').dispatchEvent(makeEvent('input'));
  ed.$('newName').value = 'Company';
  ed.key('Enter', {}, ed.$('newName'));
  await ed.settle();
  assert.equal(ed.$('dlgNew').open, false);
  assert.deepEqual(ed.$('stampList').children.map((li) => li.querySelector('img').alt), ['Company']);
});

test('Create pressed twice makes one stamp', async () => {
  const ed = await loadEditor();
  ed.click('btnNewStamp');
  ed.doc.querySelector('.tab[data-tab="text"]').click();
  ed.$('txtValue').value = 'ACME';
  ed.$('txtValue').dispatchEvent(makeEvent('input'));
  ed.$('newForm').requestSubmit(ed.$('newOk'));
  ed.$('newForm').requestSubmit(ed.$('newOk'));
  await ed.settle();
  assert.equal(ed.h.puts.length, 1, 'one image written');
  assert.equal(ed.$('stampList').children.length, 1);
});

// ── saving ───────────────────────────────────────────────────────────────────────────────────────────
test('Ctrl+S pressed twice while saving opens one Save sheet', async () => {
  const ed = await loadEditor({ docs: { a: TWO } });
  await ed.open('a');
  ed.key('r', {}, body(ed));
  let answer; ed.h.saveAnswers.push(new Promise((r) => { answer = r; }));
  ctrl(ed, 's');
  await ed.settle();
  ctrl(ed, 's');
  await ed.settle();
  assert.equal(ed.h.saves.length, 1);
  answer({ name: 'a.pdf', where: 'device', handle: 'h1' });
  await ed.settle();
  assert.equal(ed.$('dirtyDot').hidden, true, 'saved');
});

test('Save that fails on its file forgets it: the message offers Save as, the next Save asks where', async () => {
  const ed = await loadEditor({ docs: { a: TWO } });
  await ed.open('a');
  ed.key('r', {}, body(ed));
  ctrl(ed, 's'); await ed.settle();
  assert.equal(ed.h.saves[0].handle, undefined, 'the first Save asks where');
  ed.key('r', {}, body(ed));
  ed.h.saveAnswers.push(Object.assign(new Error('write failed'), { code: 'io' }));
  ctrl(ed, 's'); await ed.settle();
  assert.equal(ed.h.saves[1].handle, 'h1', 'Save rewrites the file chosen the first time');
  assert.equal(ed.toast(), ed.t('err.save'));
  assert.equal(ed.$('toastAct').hidden, false);
  assert.equal(ed.$('toastAct').textContent, ed.t('bar.saveAs'));
  ctrl(ed, 's'); await ed.settle();
  assert.equal(ed.h.saves[2].handle, undefined, 'after the failure, Save asks again');
});

test('undoing the insertion of an encrypted PDF unblocks saving', async () => {
  const ed = await loadEditor({ docs: { a: TWO, locked: { encrypted: true } } });
  await ed.open('a');
  ed.key('r', {}, body(ed));
  await ed.insert('locked');
  assert.equal(ed.$('banner').hidden, false, 'the encrypted file blocks saving while it is in');
  ctrl(ed, 'z');
  await ed.settle();
  assert.equal(ed.$('banner').hidden, true);
  ctrl(ed, 's'); await ed.settle();
  assert.equal(ed.$('dlgAsk').open, false, 'no "cannot save"');
  assert.equal(ed.h.saves.length, 1);
  assert.equal(ed.h.writer[0].op, 'stamp');
});

test('a rebuilt file gets only the PDFs the document still uses', async () => {
  const ed = await loadEditor({ docs: { a: TWO, b: TWO, locked: { encrypted: true } } });
  await ed.open('a');
  await ed.insert('b');
  await ed.insert('locked');
  ctrl(ed, 'z'); await ed.settle();
  ctrl(ed, 's'); await ed.settle();
  assert.equal(ed.toast(), ed.t('save.doneDevice', { name: ed.h.saves[0].name }));
  assert.deepEqual([...ed.h.writer[0].files], ['a', 'b']);
  assert.deepEqual([...ed.h.writer[0].spec.pages.map((p) => p.src)], [0, 1, 1, 0], 'b went in after the page in view');
});

test('no app shortcut acts behind an open dialog', async () => {
  const ed = await loadEditor({ docs: { a: TWO } });
  await ed.open('a');
  ed.key('r', {}, body(ed));
  ed.click('btnNewStamp');
  ed.key('s', { ctrl: true }, ed.$('txtValue'));
  ed.key('p', { ctrl: true }, ed.$('txtValue'));
  await ed.settle();
  assert.equal(ed.h.saves.length, 0);
  assert.equal(ed.h.printed, 0);
});

test('a stamp keeps its place on the paper when its page, rotated by /Rotate, is turned again', async () => {
  const ed = await loadEditor({ docs: { r: { pages: [[612, 792, 90]] } } });
  await ed.open('r');
  ctrl(ed, '0');                                        // 100 %: page pixels are points
  await withStamp(ed);
  const page = ed.pages()[0];
  page._rect = { left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612 };
  page.querySelector('.layer').dispatchEvent(makeEvent('pointerdown', { clientX: 300, clientY: 200 }));
  ed.key('Escape', {}, body(ed));
  const centre = (m) => [m[0] / 2 + m[2] / 2 + m[4], m[1] / 2 + m[3] / 2 + m[5]].map((v) => Math.round(v * 1000) / 1000);
  ctrl(ed, 's'); await ed.settle();
  const first = ed.h.writer.at(-1).spec.pages[0];
  assert.equal(first.rotate, undefined, 'the page keeps its own /Rotate');
  // shown at (300, 200) on a page turned 90°: PDF user space (200, 300)
  assert.deepEqual(centre(first.draws[0].matrix), [200, 300]);
  ed.key('r', {}, body(ed));
  ctrl(ed, 's'); await ed.settle();
  const second = ed.h.writer.at(-1).spec.pages[0];
  assert.equal(second.rotate, 180);
  assert.deepEqual(centre(second.draws[0].matrix), [200, 300], 'same spot on the paper');
});

// ── undo ─────────────────────────────────────────────────────────────────────────────────────────────
test('the Undo in the "pages deleted" message takes back that deletion only', async () => {
  const ed = await loadEditor({ docs: { a: THREE } });
  await ed.open('a');
  ed.click('tabPages');
  const first = ed.$('thumbs').children[0];
  first.focus();
  ed.key('Delete', {}, first);
  assert.equal(ed.pages().length, 2);
  ed.key('r', {}, body(ed));                             // another change after the deletion
  const rotated = ed.pages()[0].style.width;
  ed.$('toastAct').click();
  assert.equal(ed.pages().length, 2, 'the deletion is not taken back out of order');
  assert.equal(ed.pages()[0].style.width, rotated, 'and the rotation is not undone by the old message');
});

test('Ctrl+arrows on a thumbnail move the page later and earlier', async () => {
  const ed = await loadEditor({ docs: { a: THREE } });
  await ed.open('a');
  ed.click('tabPages');
  const li = ed.$('thumbs').children[0];
  li.focus();
  ed.key('ArrowDown', { ctrl: true }, li);
  assert.deepEqual(thumbKeys(ed), ['0:1', '0:0', '0:2']);
  ed.key('ArrowRight', { ctrl: true }, li);
  assert.deepEqual(thumbKeys(ed), ['0:1', '0:2', '0:0']);
  ed.key('ArrowUp', { ctrl: true }, li);
  assert.deepEqual(thumbKeys(ed), ['0:1', '0:0', '0:2']);
  ctrl(ed, 'z'); ctrl(ed, 'z'); ctrl(ed, 'z');
  assert.deepEqual(thumbKeys(ed), ['0:0', '0:1', '0:2'], 'each move is one undo step');
});

// ── memory ───────────────────────────────────────────────────────────────────────────────────────────
test('a page scrolled out of view gives its bitmap back; a deleted page too', async () => {
  const ed = await loadEditor({ docs: { a: THREE } });
  await ed.open('a');
  ed.intersect(null, true);
  await ed.settle();
  const [p0, p1] = ed.pages();
  const cv = p0.querySelector('canvas');
  assert.ok(cv, 'drawn while in view');
  ed.intersect([p0], false);
  assert.equal(p0.querySelector('canvas'), null);
  assert.equal(cv.width, 0, 'its memory released, not just detached');
  const cv1 = p1.querySelector('canvas');
  ed.click('tabPages');
  const li = ed.$('thumbs').children[1];
  li.focus();
  ed.key('Delete', {}, li);
  assert.equal(cv1.width, 0);
});

test('printing that fails half way leaves no page images or object URLs behind', async () => {
  const ed = await loadEditor({ docs: { a: { pages: THREE.pages, printFail: 2 } } });
  await ed.open('a');
  const before = ed.h.created.length;
  ctrl(ed, 'p');
  await ed.settle(30);
  assert.equal(ed.toast(), ed.t('err.print'));
  assert.equal(ed.$('printRoot').children.length, 0);
  const made = ed.h.created.slice(before);
  assert.ok(made.length >= 1);
  assert.deepEqual(made.filter((u) => !ed.h.revoked.includes(u)), [], 'every URL revoked');
  assert.equal(ed.h.printed, 0);
});

test('Ctrl+P twice prints the pages once', async () => {
  const ed = await loadEditor({ docs: { a: TWO } });
  await ed.open('a');
  ctrl(ed, 'p'); ctrl(ed, 'p');
  await ed.settle(30);
  assert.equal(ed.h.printed, 1);
  assert.equal(ed.$('printRoot').children.length, 2);
  ed.doc._fire(ed.win, makeEvent('afterprint', { bubbles: false }));
  assert.equal(ed.$('printRoot').children.length, 0);
});

// ── search ───────────────────────────────────────────────────────────────────────────────────────────
test('a search still running when another PDF opens leaves no results on the new one', async () => {
  const ed = await loadEditor({ docs: { a: { pages: TWO.pages, slowText: true, text: [['hello there'], ['hello']] }, b: { text: [['other words']] } } });
  await ed.open('a');
  ctrl(ed, 'f');
  ed.$('searchInput').value = 'hello';
  ed.$('searchInput').dispatchEvent(makeEvent('input'));
  await ed.tick(300);
  await ed.open('b');
  for (let i = 0; i < 4; i++) { ed.h.textHolds.splice(0).forEach((f) => f()); await ed.settle(); }
  assert.equal(ed.doc.querySelectorAll('.hl').length, 0);
  assert.equal(ed.$('searchBar').hidden, true);
  assert.equal(ed.$('searchCount').textContent, '');
});

test('one Chinese character is a search', async () => {
  const ed = await loadEditor({ lang: 'zh', docs: { a: { text: [['合同签名页']] } } });
  await ed.open('a');
  ctrl(ed, 'f');
  ed.$('searchInput').value = '签';
  ed.$('searchInput').dispatchEvent(makeEvent('input'));
  await ed.tick(300);
  assert.equal(ed.$('searchCount').textContent, '1 / 1');
  ed.$('searchInput').value = 'a';                      // one Latin letter is still too little
  ed.$('searchInput').dispatchEvent(makeEvent('input'));
  await ed.tick(300);
  assert.equal(ed.$('searchCount').textContent, '');
});

// ── features ─────────────────────────────────────────────────────────────────────────────────────────
test('Save as: its own button, always asks where; the unsaved mark follows the changes', async () => {
  const ed = await loadEditor({ docs: { a: TWO } });
  await ed.open('a');
  assert.equal(ed.$('btnSaveAs').disabled, true, 'nothing to save yet');
  assert.equal(ed.$('dirtyDot').hidden, true);
  ed.key('r', {}, body(ed));
  assert.equal(ed.$('btnSaveAs').disabled, false);
  assert.equal(ed.$('dirtyDot').hidden, false);
  assert.equal(ed.$('dirtyDot').getAttribute('aria-label'), ed.t('doc.unsaved'));
  ctrl(ed, 's'); await ed.settle();
  assert.equal(ed.$('dirtyDot').hidden, true);
  ed.click('btnSaveAs'); await ed.settle();
  assert.equal(ed.h.saves.length, 2);
  assert.equal(ed.h.saves[1].handle, undefined, 'Save as never rewrites the last file');
  ctrl(ed, 's', { shift: true }); await ed.settle();
  assert.equal(ed.h.saves[2].handle, undefined);
});

test('shortcuts the shell forwards (os-shortcut) work, once, and only from the shell', async () => {
  const ed = await loadEditor({ docs: { a: THREE } });
  await ed.open('a');
  const msg = (action, source = ed.win.parent) => ed.doc._fire(ed.win, makeEvent('message', { bubbles: false, source, data: { type: 'os-shortcut', action } }));
  ed.key('r', {}, body(ed));
  msg('save'); await ed.settle();
  assert.equal(ed.h.saves.length, 1);
  msg('saveAs', {}); await ed.settle();
  assert.equal(ed.h.saves.length, 1, 'another window cannot drive the app');
  ed.key('r', {}, body(ed));
  ed.key('r', {}, body(ed));
  const w = ed.pages()[0].style.width;
  ctrl(ed, 'z');                                        // the key, then the shell's copy of the same key
  msg('undo');
  assert.notEqual(ed.pages()[0].style.width, w, 'one undo');
  assert.equal(ed.$('btnUndo').disabled, false);
  assert.equal(ed.$('btnRedo').disabled, false);
  ctrl(ed, 'y');
  assert.equal(ed.pages()[0].style.width, w, 'exactly one step was undone');
});

test('zoom menu and Ctrl+plus / minus / 0', async () => {
  const ed = await loadEditor({ docs: { a: TWO } });
  await ed.open('a');
  const zoom = ed.$('zoomPick');
  zoom.value = '2'; zoom.dispatchEvent(makeEvent('change'));
  assert.equal(ed.$('zoomCur').textContent, '200%');
  assert.equal(ed.pages()[0].style.width, '1224px');
  assert.equal(zoom.value, 'cur', 'the menu shows the zoom again');
  assert.equal(ed.$('btnFitW').getAttribute('aria-pressed'), 'false');
  ctrl(ed, '0');
  assert.equal(ed.$('zoomCur').textContent, '100%');
  ctrl(ed, '=');
  assert.equal(ed.$('zoomCur').textContent, '110%');
  ctrl(ed, '-'); ctrl(ed, '-');
  assert.equal(ed.$('zoomCur').textContent, '90%');
  zoom.value = 'page'; zoom.dispatchEvent(makeEvent('change'));
  assert.equal(ed.$('btnFitP').getAttribute('aria-pressed'), 'true');
  const ev = ctrl(ed, '+');
  assert.equal(ev.defaultPrevented, true, 'not the browser\'s zoom');
});

test('Home, End, Page Up, Page Down and the page box move through the document', async () => {
  const ed = await loadEditor({ docs: { a: THREE } });
  await ed.open('a');
  const v = ed.$('viewer'), [p0, p1, p2] = ed.pages();
  ed.key('End', {}, body(ed));
  assert.equal(v.scrollTop, p2.offsetTop - 12);
  assert.equal(ed.$('pageInput').value, '3');
  ed.key('Home', {}, body(ed));
  assert.equal(v.scrollTop, p0.offsetTop - 12);
  ed.key('PageDown', {}, body(ed));
  assert.equal(v.scrollTop, p1.offsetTop - 12);
  ed.key('PageUp', {}, body(ed));
  assert.equal(ed.$('pageInput').value, '1');
  const box = ed.$('pageInput');
  box.focus(); box.value = '99';
  ed.key('Enter', {}, box);
  assert.equal(v.scrollTop, p2.offsetTop - 12, 'a number past the end goes to the last page');
  assert.equal(box.value, '3');
  box.focus(); box.value = 'abc';
  ed.key('Enter', {}, box);
  assert.equal(box.value, '3', 'anything else puts the current page back');
});

// ── languages ────────────────────────────────────────────────────────────────────────────────────────
const strip = (o) => Object.keys(o).filter((k) => !k.startsWith('_')).sort();

test('the six catalogs have the same keys, and every key the app uses is in all of them', () => {
  const en = catalog('en');
  for (const l of LANGS) assert.deepEqual(strip(catalog(l)), strip(en), l);
  const used = new Set();
  const js = fs.readFileSync(path.join(APP, 'js', 'app.js'), 'utf8');
  for (const m of js.matchAll(/\bt\(\s*'([A-Za-z0-9_.]+)'/g)) used.add(m[1]);
  for (const id of ['black', 'blue', 'red', 'orig']) used.add('ink.' + id);
  for (const f of ['script', 'serif', 'sans']) used.add('font.' + f);
  const html = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
  for (const m of html.matchAll(/data-i18n="([^"]+)"/g)) used.add(m[1]);
  for (const m of html.matchAll(/data-i18n-attr="([^"]+)"/g)) for (const p of m[1].split(';')) used.add(p.split(':')[1].trim());
  for (const k of [...used]) if (k.endsWith('.')) used.delete(k);          // t('ink.' + id): the ids are listed above
  for (const l of LANGS) {
    const c = catalog(l);
    assert.deepEqual([...used].filter((k) => !(k in c)), [], l);
    for (const [k, v] of Object.entries(c)) if (v && typeof v === 'object') assert.ok(typeof v.other === 'string', `${l}:${k} has "other"`);
  }
});

test('the page has no text of its own outside the catalogs', () => {
  const doc = parsePage();
  const loose = [];
  const walk = (el) => {
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        const s = n.data.trim();
        if (s && !/^[\d%/ .]+$/.test(s) && !el.closest('[data-i18n]')) loose.push(s);
      } else walk(n);
    }
  };
  walk(doc.body);
  assert.deepEqual(loose, []);
});

test('in Chinese the whole interface, its messages and its dialogs are Chinese', async () => {
  const zh = catalog('zh');
  const ed = await loadEditor({ lang: 'zh', docs: { a: THREE, locked: { encrypted: true } } });
  await ed.open('a');
  for (const el of ed.doc.querySelectorAll('[data-i18n]')) assert.equal(el.textContent, zh[el.getAttribute('data-i18n')], el.getAttribute('data-i18n'));
  for (const el of ed.doc.querySelectorAll('[data-i18n-attr]')) {
    for (const p of el.getAttribute('data-i18n-attr').split(';')) { const [a, k] = p.split(':'); assert.equal(el.getAttribute(a), zh[k], k); }
  }
  ed.click('tabPages');
  const li = ed.$('thumbs').children[0];
  li.focus();
  ed.key('Delete', {}, li);
  assert.match(ed.toast(), CJK);
  assert.equal(ed.toast(), zh['pages.deleted'].other.replace('{count}', '1'));
  assert.equal(ed.pages()[0].getAttribute('aria-label'), zh['page.label'].replace('{n}', '1'));
  await ed.insert('locked');
  ctrl(ed, 's'); await ed.settle();
  assert.equal(ed.$('dlgAsk').open, true);
  assert.equal(ed.$('askOk').textContent, zh['common.ok'], 'the alert\'s button too');
  assert.match(ed.$('askTitle').textContent, CJK);
});

function fallback({ stored, navLang }) {
  const mem = new Map(stored ? [['anima.lang', stored]] : []);
  const ctx = {
    localStorage: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), key: () => null, length: 0 },
    navigator: { language: navLang || 'en-US' },
    fetch: async (u) => { const p = path.join(APP, String(u)); return fs.existsSync(p) ? { ok: true, json: async () => JSON.parse(fs.readFileSync(p, 'utf8')) } : { ok: false, json: async () => ({}) }; },
    document: { readyState: 'complete', documentElement: { dataset: {}, lang: '' }, querySelectorAll: () => [] },
    matchMedia: () => ({ matches: false }), Intl, Promise, JSON, Object, String, Number,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(APP, 'js', 'runtime-fallback.js'), 'utf8'), ctx);
  return ctx.NucleoApp;
}

test('on a firmware without /nucleo-app.js, Chinese is picked and its plurals work', async () => {
  const zh = catalog('zh');
  for (const opts of [{ stored: 'zh' }, { navLang: 'zh-CN' }]) {
    const N = fallback(opts);
    await N.ready;
    assert.equal(N.lang, 'zh');
    assert.equal(N.t('app.title'), zh['app.title']);
    assert.equal(N.t('pages.deleted', { count: 3 }), zh['pages.deleted'].other.replace('{count}', '3'));
  }
});

test('store.json and manifest.json agree on the version', () => {
  const store = JSON.parse(fs.readFileSync(path.join(APP, '..', 'store.json'), 'utf8'));
  const man = JSON.parse(fs.readFileSync(path.join(APP, '..', 'manifest.json'), 'utf8'));
  assert.equal(store.version, man.version);
  assert.equal(store.version_code, man.version_code);
  for (const l of ['it', 'en', 'es', 'fr', 'de']) {
    assert.ok(store.name[l] && store.description[l], l);
    assert.ok(/^[\x20-\xff]*$/.test(store.description[l]), `${l}: Latin-1 only (the device fonts)`);
  }
});
