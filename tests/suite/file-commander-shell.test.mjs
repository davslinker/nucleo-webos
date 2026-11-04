/* SPDX-License-Identifier: AGPL-3.0-or-later */
// File Commander and the shell: the os-shortcut messages the shell posts (shell.js osKeydown → sendToActive) and its
// fs.changed events, the right-click menus, and the disk operations behind them — run against the REAL core modules
// bound to a fake device (lib/core-sandbox.mjs: createFs on fakeDisk, createOs on a window whose parent records what
// the app posts), the way app-shortcuts.test.mjs drives the other apps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { bindCore, fakeDisk, until } from './lib/core-sandbox.mjs';
import { handleShellMessage, FS_NOISE } from '../../apps/file-commander/www/js/fm-shortcuts.js';
import { createOps, TRASH_DB } from '../../apps/file-commander/www/js/fm-ops.js';
import { itemMenu, multiMenu, backgroundMenu, placeMenu, fillOpenWith, KEYS } from '../../apps/file-commander/www/js/fm-menus.js';

const APP = join(import.meta.dirname, '..', '..', 'apps', 'file-commander', 'www');
const t = (k, v) => k + (v ? JSON.stringify(v) : '');

// A window like an app frame's: messages to it are dispatched to its listeners; its parent records what is posted.
function fakeWindow() {
  const listeners = [];
  const posted = [];
  const parent = { postMessage: (m) => posted.push(m), location: { origin: 'http://device' } };
  const win = {
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    removeEventListener() {},
    location: { origin: 'http://device', search: '' },
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    confirm: () => true, prompt: () => null, alert: () => {},
  };
  win.top = parent; win.parent = parent;
  const deliver = (data) => { for (const fn of listeners) fn({ data, source: parent }); };
  return { win, posted, deliver };
}

// The same wiring fm-app.js does: shell messages → handleShellMessage → actions on the selection, through ops.
function harness(files, { local = false, writable = true } = {}) {
  const disk = fakeDisk(files);
  const fw = fakeWindow();
  const sandbox = { window: fw.win, document: { documentElement: { dataset: {} } }, fetch: disk.fetch, setTimeout, location: fw.win.location };
  const { fs, os } = bindCore(sandbox);
  const toasts = [];
  const ops = createOps({ fs, Caps: { has: async () => false }, t, notify: (m) => toasts.push(m) });
  const S = { cwd: '/data', selected: [], all: [], prompts: [], osClip: null };
  const calls = [];
  const ctrl = {
    local: () => local, writable: () => writable,
    copy: () => { calls.push('copy'); os.copy({ op: 'copy', paths: S.selected }, 'files'); },
    cut: () => { calls.push('cut'); os.copy({ op: 'cut', paths: S.selected }, 'files'); },
    paste: (clip) => { calls.push('paste'); return ops.pasteFiles(clip || S.osClip, S.cwd); },
    selectAll: () => { calls.push('selectAll'); S.selected = S.all.slice(); },
    del: async () => { calls.push('delete'); for (const p of S.selected) await ops.toTrash(p).catch(() => {}); },
    rename: async () => { calls.push('rename'); if (!S.selected.length) return; const v = await os.prompt('modal_new_name', { value: S.selected[0].split('/').pop() }); if (v) await fs.move(S.selected[0], S.cwd + '/' + v); },
    undo: () => { calls.push('undo'); return ops.undo(); },
    refresh: () => calls.push('refresh'),
    newWindow: () => calls.push('newWindow'),
    fsChanged: (p) => calls.push('fs:' + p),
  };
  fw.win.addEventListener('message', (e) => handleShellMessage(e.data, ctrl));
  const shortcut = (action, extra = {}) => fw.deliver({ type: 'os-shortcut', action, ...extra });
  return { disk, fs, os, ops, S, calls, toasts, posted: fw.posted, shortcut, deliver: fw.deliver };
}

test('the app takes commands from the shell only: same origin, the window that holds it', () => {
  const src = readFileSync(join(APP, 'js', 'fm-app.js'), 'utf8');
  assert.match(src, /const fromShell = \(e\) => e\.origin === location\.origin && \(window\.parent !== window \? e\.source === window\.parent : e\.source === window\)/);
  assert.match(src, /window\.addEventListener\('message', \(e\) => \{ if \(fromShell\(e\)\) shellMessage\(e\.data\); \}\)/);
  assert.match(src, /const shellMessage = \(d\) => handleShellMessage\(d, ctrl\)/);
  assert.match(readFileSync(join(APP, 'index.html'), 'utf8'), /import \{ boot \} from '\.\/js\/fm-app\.js'/);
});

test('os-shortcut copy and cut put the selected device files on the OS clipboard', () => {
  const h = harness({ '/data/a.txt': 'A' });
  h.S.selected = ['/data/a.txt'];
  h.shortcut('copy');
  h.shortcut('cut');
  const clips = h.posted.filter((m) => m.type === 'clipboard-write');
  assert.deepEqual(clips.map((c) => [c.kind, c.data.op, c.data.paths]), [['files', 'copy', ['/data/a.txt']], ['files', 'cut', ['/data/a.txt']]]);
});

test('os-shortcut paste copies the clipboard files here; a cut moves them through the Recycle Bin', async () => {
  const h = harness({ '/data/Music/song.mp3': 'tune', '/data/Docs/n.txt': 'note' });
  h.S.cwd = '/data/Docs';
  h.S.osClip = { kind: 'files', data: { op: 'copy', paths: ['/data/Music/song.mp3'] } }; h.shortcut('paste');
  await until(() => h.disk.text('/data/Docs/song.mp3') === 'tune', 'the copy');
  assert.equal(h.disk.text('/data/Music/song.mp3'), 'tune', 'a copy leaves the source');
  h.S.osClip = { kind: 'files', data: { op: 'cut', paths: ['/data/Docs/n.txt'] } }; h.shortcut('paste');
  await new Promise((r) => setTimeout(r, 30));
  h.S.cwd = '/data/Music';
  h.S.osClip = { kind: 'files', data: { op: 'copy', paths: ['/data/Music/song.mp3'] } }; h.shortcut('paste');
  await until(() => [...h.disk.files.keys()].some((p) => /^\/data\/Music\/song - copy_word\.mp3$/.test(p)), 'a paste onto itself makes a named copy');
  h.S.cwd = '/data';
  h.S.osClip = { kind: 'files', data: { op: 'cut', paths: ['/data/Docs/song.mp3'] } }; h.shortcut('paste');
  await until(() => h.disk.text('/data/song.mp3') === 'tune' && h.disk.text('/data/Docs/song.mp3') == null, 'the move');
  const db = JSON.parse(h.disk.text(TRASH_DB));
  assert.equal(db.items[0].orig, '/data/Docs/song.mp3', 'the source of a cut went to the Recycle Bin, not away for good');
  assert.equal(h.disk.text(db.items[0].trash), 'tune');
});

test('os-shortcut delete sends files to the Recycle Bin and undo brings them back', async () => {
  const h = harness({ '/data/a.txt': 'alpha', '/data/b.txt': 'beta' });
  h.S.selected = ['/data/a.txt', '/data/b.txt'];
  h.shortcut('delete');
  await until(() => h.disk.text('/data/a.txt') == null && h.disk.text('/data/b.txt') == null, 'both deleted');
  const db = JSON.parse(h.disk.text(TRASH_DB));
  assert.deepEqual(db.items.map((i) => i.orig).sort(), ['/data/a.txt', '/data/b.txt']);
  assert.equal(h.ops.undoSize, 2);
  h.shortcut('undo');
  await until(() => h.disk.text('/data/b.txt') === 'beta', 'the last delete undone');
  assert.equal(h.disk.text('/data/a.txt'), null, 'one undo, one file');
  h.shortcut('undo');
  await until(() => h.disk.text('/data/a.txt') === 'alpha', 'the first delete undone');
  assert.deepEqual(JSON.parse(h.disk.text(TRASH_DB)).items, [], 'the bin index forgets what came back');
});

test('toTrash uses the core fs.trash when this OS has it, and keeps the undo record', async () => {
  const h = harness({ '/data/a.txt': 'alpha' });
  const seen = [];
  const fsWithTrash = { ...h.fs, trash: async (p) => { seen.push(p); await h.fs.move(p, '/system/.trash/1_a.txt'); return { orig: p, trash: '/system/.trash/1_a.txt', name: 'a.txt', ts: 1 }; } };
  const ops = createOps({ fs: fsWithTrash, Caps: { has: async () => false }, t });
  const entry = await ops.toTrash('/data/a.txt');
  assert.deepEqual(seen, ['/data/a.txt']);
  assert.equal(entry.trash, '/system/.trash/1_a.txt');
  assert.equal(h.disk.text('/system/.trash/1_a.txt'), 'alpha');
  assert.equal(ops.undoSize, 1);
  assert.equal(h.disk.text(TRASH_DB), null, 'the app did not write its own index');
});

test('os-shortcut rename asks through the OS dialog (no native prompt), selectAll, refresh, Ctrl+N', async () => {
  const h = harness({ '/data/a.txt': 'x' });
  h.S.all = ['/data/a.txt'];
  h.shortcut('selectAll');
  assert.deepEqual(h.S.selected, ['/data/a.txt']);
  h.shortcut('rename');
  await until(() => h.posted.some((m) => m.type === 'os-ask'), 'the OS prompt');
  const ask = h.posted.find((m) => m.type === 'os-ask');
  assert.equal(ask.kind, 'prompt');
  assert.equal(ask.value, 'a.txt');
  h.deliver({ type: 'os-ask-result', id: ask.id, value: 'b.txt' });
  await until(() => h.disk.text('/data/b.txt') === 'x', 'the rename');
  h.shortcut('refresh'); h.shortcut('new'); h.shortcut('redo');
  assert.deepEqual(h.calls.slice(-2), ['refresh', 'newWindow'], 'an unknown action is ignored');
});

test('on a read-only folder of this computer only reading actions run; undo is the device\'s', () => {
  const h = harness({}, { local: true, writable: false });
  for (const a of ['copy', 'cut', 'paste', 'delete', 'rename', 'selectAll', 'refresh', 'undo']) h.shortcut(a);
  assert.deepEqual(h.calls, ['copy', 'selectAll', 'refresh']);
  const w = harness({}, { local: true, writable: true });
  w.S.selected = ['/data/x'];
  for (const a of ['cut', 'paste', 'delete', 'rename', 'undo']) w.shortcut(a);
  assert.deepEqual(w.calls, ['cut', 'paste', 'delete', 'rename']);
});

test('fs.changed events reach the app; the OS\'s own bookkeeping files are known noise', () => {
  const h = harness({});
  h.deliver({ t: 'fs.changed', d: { path: '/data/new.txt' } });
  h.deliver({ t: 'fs.changed', d: {} });
  h.deliver({ type: 'something-else' });
  assert.deepEqual(h.calls, ['fs:/data/new.txt', 'fs:null']);
  assert.ok(FS_NOISE.has('/system/config/trash.json'));
});

test('duplicate, permanent delete and folder size work on whole folders', async () => {
  const h = harness({ '/data/P/a.txt': 'aa', '/data/P/sub/b.txt': 'bbbb', '/data/note.txt': 'n' });
  const made = await h.ops.duplicate([{ name: 'P', type: 'dir', path: '/data/P' }, { name: 'note.txt', type: 'file', path: '/data/note.txt' }]);
  assert.deepEqual(made, ['/data/P (2)', '/data/note (2).txt']);
  assert.equal(h.disk.text('/data/P (2)/sub/b.txt'), 'bbbb');
  const size = await h.ops.folderSize('/data/P');
  assert.deepEqual({ bytes: size.bytes, files: size.files, dirs: size.dirs }, { bytes: 6, files: 2, dirs: 1 });
  assert.equal(await h.ops.removeForever('/data/P (2)', true), true);
  assert.ok(![...h.disk.files.keys()].some((p) => p.startsWith('/data/P (2)')));
  assert.ok(!h.disk.dirs.has('/data/P (2)/sub') && !h.disk.dirs.has('/data/P (2)'));
  await assert.rejects(h.ops.copyTree('/data/P', '/data/P/inside'), /err_into_itself/);
  const stop = { aborted: true };
  assert.equal((await h.ops.folderSize('/data/P', { signal: stop })).cancelled, true);
});

test('a folder delete never empties it silently: the device keeps a full folder and the user is told', async () => {
  const h = harness({ '/data/F/x.txt': 'x' });
  assert.equal(await h.ops.deleteFolder('/data/F'), true, 'the fake device removes folders; the warning path is below');
  const h2 = harness({});
  const ops = createOps({ fs: { ...h2.fs, remove: async () => false }, Caps: null, t, notify: (m) => h2.toasts.push(m) });
  assert.equal(await ops.deleteFolder('/data/Full'), false);
  assert.match(h2.toasts[0], /err_folder_not_empty/);
});

// ── the right-click menus ──
const act = new Proxy({}, { get: (o, k) => (k === 'last' ? o.last : k === 'canRenameLocal' ? () => true : (...a) => (o.last = [k, ...a])) });
const m = (over = {}) => ({ t, act, sd: true, writable: true, hasClip: true, inSearch: false, cwd: '/data', prefs: { view: 'details', sortKey: 'name', sortDir: 1, showHidden: false }, ...over });
const labels = (items) => items.filter((i) => i.label).map((i) => i.label);
const find = (items, label) => items.find((i) => i.label === label);

test('menu of one file: Open with ▸ apps (default marked) + Choose another; shortcuts shown; protected files keep the items, disabled', () => {
  const e = { name: 'a.txt', type: 'file', path: '/data/a.txt', key: '/data/a.txt' };
  const sub = [];
  fillOpenWith(sub, m(), e, null);
  assert.deepEqual(labels(sub), ['ow_loading', 'ow_choose']);
  fillOpenWith(sub, m(), e, [{ id: 'notepad', name: 'Notepad', isDefault: true }, { id: 'code', name: 'Code' }]);
  assert.deepEqual(labels(sub), ['ow_default{"app":"Notepad"}', 'Code', 'ow_choose'], 'the same array, filled in place');
  assert.ok(sub.some((i) => i.sep));
  const items = itemMenu(m(), e, { sub, defaultName: 'Notepad' });
  assert.equal(items[0].label, 'open_with_hint{"app":"Notepad"}');
  assert.equal(items[0].shortcut, 'Enter');
  assert.equal(find(items, 'openWith').sub, sub);
  for (const [l, k] of [['cut', 'Ctrl+X'], ['copy', 'Ctrl+C'], ['paste', 'Ctrl+V'], ['duplicate', 'Ctrl+D'], ['ctx_rename', 'F2'], ['delete', 'Del'], ['ctx_delete_perm', 'Shift+Del'], ['prop_title', 'Alt+Enter']]) {
    assert.equal(find(items, l).shortcut, k, l);
  }
  assert.equal(find(items, 'ctx_delete_perm').danger, true);
  find(items, 'duplicate').fn();
  assert.deepEqual(act.last, ['duplicate', [e]]);
  const prot = itemMenu(m(), { ...e, protected: true }, {});
  assert.equal(prot[0].header, 'ctx_protected');
  for (const l of ['cut', 'ctx_rename', 'delete', 'ctx_delete_perm']) assert.equal(find(prot, l).disabled, true, l);
  const ro = itemMenu(m({ writable: false }), e, {});
  assert.equal(find(ro, 'paste').disabled, true);
  assert.equal(find(ro, 'copy').disabled, false, 'reading stays possible');
});

test('menu of a folder, a zip, a script and a search result', () => {
  const dir = itemMenu(m(), { name: 'Music', type: 'dir', path: '/data/Music' }, { isFav: false });
  for (const l of ['ctx_new_window', 'fav_add', 'ctx_terminal', 'ctx_paste_into']) assert.ok(find(dir, l), l);
  assert.equal(find(dir, 'openWith'), undefined);
  find(dir, 'ctx_terminal').fn();
  assert.deepEqual(act.last, ['openTerminal', '/data/Music']);
  assert.ok(find(itemMenu(m(), { name: 'Music', type: 'dir', path: '/data/Music' }, { isFav: true }), 'fav_remove'));
  assert.ok(find(itemMenu(m(), { name: 'a.zip', type: 'file', path: '/data/a.zip' }), 'ctx_extract'));
  assert.ok(find(itemMenu(m(), { name: 'a.mjs', type: 'file', path: '/data/a.mjs' }), 'ctx_run'));
  const hit = itemMenu(m({ inSearch: true }), { name: 'a.txt', type: 'file', path: '/data/x/a.txt', dir: '/data/x' });
  find(hit, 'ctx_open_location').fn();
  assert.equal(act.last[0], 'openLocation');
});

test('menu of several items, of the background and of a sidebar folder', () => {
  const sel = [{ name: 'a', type: 'file', size: 1, path: '/data/a' }, { name: 'B', type: 'dir', path: '/data/B' }];
  const many = multiMenu(m(), sel);
  assert.equal(many[0].header, 'n_items{"count":2}');
  for (const l of ['ctx_open_all', 'cut', 'copy', 'duplicate', 'ctx_compress', 'ctx_download', 'delete', 'prop_title']) assert.ok(find(many, l), l);
  const bg = backgroundMenu(m());
  const nw = find(bg, 'new').sub;
  assert.deepEqual(labels(nw), ['new_folder', 'new_text', 'new_markdown']);
  assert.equal(find(nw, 'new_folder').shortcut, KEYS.newFolder);
  assert.deepEqual(find(bg, 'view').sub.map((i) => [i.label, i.checked]), [['view_icons', false], ['view_list', false], ['view_details', true]]);
  const sort = find(bg, 'sort_by').sub;
  assert.equal(find(sort, 'col_name').checked, true);
  assert.equal(find(sort, 'sort_asc').checked, true);
  find(sort, 'sort_desc').fn();
  assert.deepEqual(act.last, ['setSort', 'name', -1]);
  assert.equal(find(bg, 'show_hidden').checked, false);
  for (const l of ['selectAll', 'refresh', 'ctx_terminal', 'prop_folder_title']) assert.ok(find(bg, l), l);
  assert.equal(find(backgroundMenu(m({ writable: false })), 'new').disabled, true);
  const pm = placeMenu(m(), '/data/Music', { isFav: true });
  assert.ok(find(pm, 'fav_remove') && find(pm, 'ctx_new_window'));
});

test('the app: SPDX headers, no emoji, no inline handlers, the disk only through the core', () => {
  const files = ['index.html', 'fm.css', ...readdirSync(join(APP, 'js')).map((f) => 'js/' + f)];
  assert.ok(files.length >= 12);
  for (const f of files) {
    const src = readFileSync(join(APP, f), 'utf8');
    assert.match(src.split('\n').slice(0, 5).join('\n'), /SPDX-License-Identifier: AGPL-3\.0-or-later/, f);
    assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, f + ': no emoji');
    assert.doesNotMatch(src, /\son[a-z]+\s*=\s*["']/i, f + ': no inline event handler attribute');
    assert.doesNotMatch(src, /fetch\(\s*['"`]\/api\/fs/, f + ': no direct /api/fs call');
    assert.doesNotMatch(src, /(^|[^.\w])(confirm|prompt|alert)\s*\(/m, f + ': no native dialog');
  }
  for (const l of ['it', 'en', 'es', 'fr', 'de', 'zh']) assert.doesNotMatch(readFileSync(join(APP, `i18n.${l}.json`), 'utf8'), /\p{Extended_Pictographic}/u, l);
});

test('the five catalogs have the same keys, and every key the modules use exists', () => {
  const cat = Object.fromEntries(['it', 'en', 'es', 'fr', 'de', 'zh'].map((l) => [l, JSON.parse(readFileSync(join(APP, `i18n.${l}.json`), 'utf8'))]));
  const core = JSON.parse(readFileSync(join(APP, '..', '..', '..', 'shell', 'i18n', 'core.en.json'), 'utf8'));
  const keys = (o) => Object.keys(o).filter((k) => !k.startsWith('_')).sort();
  for (const l of ['it', 'es', 'fr', 'de', 'zh']) assert.deepEqual(keys(cat[l]), keys(cat.en), l);
  const src = readdirSync(join(APP, 'js')).map((f) => readFileSync(join(APP, 'js', f), 'utf8')).join('\n') + readFileSync(join(APP, 'index.html'), 'utf8');
  const used = new Set([...src.matchAll(/\bt\(\s*'([A-Za-z0-9_]+)'\s*[,)]/g)].map((x) => x[1]));
  for (const x of src.matchAll(/data-i18n(?:-attr)?="([^"]+)"/g)) for (const p of x[1].split(';')) used.add(p.replace(/^[a-z-]+:/, ''));
  const missing = [...used].filter((k) => !(k in cat.en) && !(k in core));
  assert.deepEqual(missing, []);
});

test('a paste never takes its files from the message: a framed store app cannot hand the file manager a list', async () => {
  const h = harness({ '/system/config/secret.json': 'k', '/data/Docs/n.txt': 'note' });
  h.S.cwd = '/data/Docs';
  h.shortcut('paste', { clip: { kind: 'files', data: { op: 'cut', paths: ['/system/config/secret.json'] } } });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(h.disk.text('/system/config/secret.json'), 'k', 'untouched');
  assert.equal(h.disk.text('/data/Docs/secret.json'), null);
});

test('a paste never copies from the system, and never replaces a file that is there', async () => {
  const h = harness({ '/system/config/secret.json': 'k', '/data/a/n.txt': 'new', '/data/Docs/n.txt': 'old' });
  h.S.cwd = '/data/Docs';
  const r = await h.ops.pasteFiles({ kind: 'files', data: { op: 'copy', paths: ['/system/config/secret.json', '/data/a/n.txt'] } }, '/data/Docs');
  assert.equal(r.failed, 1, 'the system file is refused');
  assert.equal(h.disk.text('/data/Docs/n.txt'), 'old', 'the file there is kept');
  assert.equal(h.disk.text('/data/Docs/n (2).txt'), 'new', 'the pasted one lands next to it');
});
