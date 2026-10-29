/* SPDX-License-Identifier: AGPL-3.0-or-later */
// File Commander's pure logic, straight from its modules (apps/file-commander/www/js/): file types and their words,
// sorting, hidden files, the address bar, names, back/forward, preferences, keyboard movement, type-ahead, error
// words and the bounds of "Search in subfolders".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extOf, categoryOf, typeLabel, iconFor, isImage, isTextLike, isRunnable, CATEGORIES } from '../../apps/file-commander/www/js/fm-types.js';
import { norm, join, dirOf, nameOf, crumbs, parseAddress, nameProblem, uniqueName, splitExt, isInside } from '../../apps/file-commander/www/js/fm-path.js';
import { sortEntries, visibleEntries, createHistory, sanitizePrefs, loadPrefs, savePrefs, DEFAULT_PREFS, normMtime, hasMtime,
  formatSize, errorText, errorKey, moveIndex, createTypeAhead, findByPrefix, summarize } from '../../apps/file-commander/www/js/fm-state.js';
import { searchTree, matcher, SEARCH_LIMITS } from '../../apps/file-commander/www/js/fm-search.js';

const t = (k, v) => k + (v ? JSON.stringify(v) : '');
const f = (name, size = 0, extra = {}) => ({ name, type: 'file', size, ...extra });
const d = (name, extra = {}) => ({ name, type: 'dir', size: 0, ...extra });

// ── types ──
test('types: extension, category and the words of the Type column', () => {
  assert.equal(extOf('Photo.JPG'), 'jpg');
  assert.equal(extOf('a.tar.gz'), 'gz');
  assert.equal(extOf('.bashrc'), '', 'a hidden name has no extension');
  assert.equal(extOf('README'), '');
  assert.equal(extOf('dot.'), '');
  assert.equal(categoryOf('x.png'), 'image');
  assert.equal(categoryOf('x.mp3'), 'audio');
  assert.equal(categoryOf('x.mkv'), 'video');
  assert.equal(categoryOf('x.md'), 'text');
  assert.equal(categoryOf('x.js'), 'code');
  assert.equal(categoryOf('x.zip'), 'archive');
  assert.equal(categoryOf('x.pdf'), 'pdf');
  assert.equal(categoryOf('x.docx'), 'document');
  assert.equal(categoryOf('x.csv'), 'spreadsheet');
  assert.equal(categoryOf('x.exe'), 'app');
  assert.equal(categoryOf('x.qqq'), 'unknown');
  assert.equal(categoryOf('anything', true), 'folder');
  assert.equal(typeLabel('a.pdf', false, t), 'type_pdf{"ext":"PDF"}');
  assert.equal(typeLabel('a.png', false, t), 'type_image{"ext":"PNG"}');
  assert.equal(typeLabel('a.md', false, t), 'type_markdown{"ext":"MD"}');
  assert.equal(typeLabel('a.xyz', false, t), 'type_file{"ext":"XYZ"}');
  assert.equal(typeLabel('Makefile', false, t), 'type_file_noext');
  assert.equal(typeLabel('Music', true, t), 'type_folder');
});

test('types: every category has an SVG icon with its colour class, and no emoji anywhere', () => {
  const sample = { folder: ['x', true], image: ['a.png'], audio: ['a.mp3'], video: ['a.mp4'], text: ['a.txt'], code: ['a.js'], archive: ['a.zip'],
    pdf: ['a.pdf'], document: ['a.docx'], spreadsheet: ['a.xlsx'], presentation: ['a.pptx'], app: ['a.exe'], font: ['a.ttf'], shortcut: ['a.lnk'], unknown: ['a.qqq'] };
  for (const c of CATEGORIES) {
    const [name, dir] = sample[c];
    const svg = iconFor(name, !!dir);
    assert.match(svg, /^<svg class="ti ti-/);
    assert.ok(svg.includes('ti-' + c), c);
    assert.doesNotMatch(svg, /\p{Extended_Pictographic}/u);
  }
  assert.ok(isImage('a.webp') && !isImage('a.pdf'));
  assert.ok(isTextLike('a.json') && isTextLike('notes.md') && !isTextLike('a.mp3'));
  assert.ok(isRunnable('x.mjs') && !isRunnable('x.json'));
});

// ── sorting and filtering ──
test('sort: folders first in both directions, numeric names, then by the key', () => {
  const list = [f('file10.txt', 5), d('b'), f('file2.txt', 50), d('A10'), f('file1.txt', 500), d('a2')];
  assert.deepEqual(sortEntries(list, { key: 'name', dir: 1 }).map((e) => e.name), ['a2', 'A10', 'b', 'file1.txt', 'file2.txt', 'file10.txt']);
  assert.deepEqual(sortEntries(list, { key: 'name', dir: -1 }).map((e) => e.name), ['b', 'A10', 'a2', 'file10.txt', 'file2.txt', 'file1.txt'],
    'descending keeps folders on top');
  assert.deepEqual(sortEntries(list, { key: 'size', dir: 1 }).filter((e) => e.type === 'file').map((e) => e.size), [5, 50, 500]);
  assert.deepEqual(sortEntries(list, { key: 'size', dir: -1 }).slice(0, 3).map((e) => e.type), ['dir', 'dir', 'dir']);
});

test('sort: by type groups extensions, by date uses mtime in seconds or milliseconds', () => {
  const list = [f('b.txt'), f('a.png'), f('c.txt'), f('z.mp3')];
  const byType = sortEntries(list, { key: 'type', dir: 1 }).map((e) => e.name);
  assert.equal(byType.indexOf('c.txt') - byType.indexOf('b.txt'), 1, 'same type side by side, by name');
  const dated = [f('old', 0, { mtime: 1600000000 }), f('new', 0, { mtime: 1700000000000 }), f('none')];
  assert.deepEqual(sortEntries(dated, { key: 'mtime', dir: -1 }).map((e) => e.name), ['new', 'old', 'none']);
  assert.equal(normMtime(1600000000), 1600000000000);
  assert.equal(normMtime('2024-01-02T03:04:05Z'), Date.parse('2024-01-02T03:04:05Z'));
  assert.equal(normMtime('nope'), null);
  assert.equal(normMtime(0), null);
  assert.ok(hasMtime(dated) && !hasMtime([f('x')]));
});

test('hidden files: names starting with "." are left out unless asked for; the filter is case-insensitive', () => {
  const list = [f('.env'), d('.git'), f('Notes.txt'), f('photo.png')];
  assert.deepEqual(visibleEntries(list).map((e) => e.name), ['Notes.txt', 'photo.png']);
  assert.deepEqual(visibleEntries(list, { showHidden: true }).map((e) => e.name), ['.env', '.git', 'Notes.txt', 'photo.png']);
  assert.deepEqual(visibleEntries(list, { filter: 'NOTE' }).map((e) => e.name), ['Notes.txt']);
  assert.deepEqual(visibleEntries(list, { filter: 'e', showHidden: false }).map((e) => e.name), ['Notes.txt']);
});

test('summary and sizes: what the status bar says', () => {
  assert.deepEqual(summarize([f('a', 1000), f('b', 24), d('c')]), { count: 3, files: 2, dirs: 1, bytes: 1024 });
  assert.equal(formatSize(0, 'en-US'), '0 B');
  assert.equal(formatSize(1536, 'en-US'), '1.5 KB');
  assert.equal(formatSize(50 * 1048576, 'en-US'), '50 MB');
  assert.equal(formatSize(1536, 'it-IT'), '1,5 KB');
});

// ── paths and the address bar ──
test('paths: join, parent, name, breadcrumbs, inside', () => {
  assert.equal(norm('/data//a/./b/../c/'), '/data/a/c');
  assert.equal(norm('/../..'), '/');
  assert.equal(join('/data', 'Music'), '/data/Music');
  assert.equal(join('/', 'data'), '/data');
  assert.equal(dirOf('/data/a.txt'), '/data');
  assert.equal(dirOf('/data'), '/');
  assert.equal(nameOf('/data/x/y.png'), 'y.png');
  assert.deepEqual(crumbs('/data/Music/Live').map((c) => c.path), ['/', '/data', '/data/Music', '/data/Music/Live']);
  assert.deepEqual(crumbs('/').map((c) => c.name), ['/']);
  assert.ok(isInside('/data/a/b', '/data/a') && isInside('/data/a', '/data/a') && !isInside('/data/ab', '/data/a'));
  assert.ok(isInside('/x', '/'));
});

test('address bar: absolute, relative, home, quotes, and what it refuses', () => {
  assert.deepEqual(parseAddress('/data/Music', '/data'), { ok: true, path: '/data/Music' });
  assert.deepEqual(parseAddress('  /data//Music/ ', '/'), { ok: true, path: '/data/Music' });
  assert.deepEqual(parseAddress('Music', '/data'), { ok: true, path: '/data/Music' });
  assert.deepEqual(parseAddress('../Pictures', '/data/Music'), { ok: true, path: '/data/Pictures' });
  assert.deepEqual(parseAddress('./a/../b', '/data'), { ok: true, path: '/data/b' });
  assert.deepEqual(parseAddress('../../../..', '/data/x'), { ok: true, path: '/' }, 'never above the root');
  assert.deepEqual(parseAddress('~', '/system'), { ok: true, path: '/data' });
  assert.deepEqual(parseAddress('~/Documents', '/system'), { ok: true, path: '/data/Documents' });
  assert.deepEqual(parseAddress('"/data/My Files"', '/'), { ok: true, path: '/data/My Files' });
  assert.deepEqual(parseAddress('SD:/data/x', '/'), { ok: true, path: '/data/x' }, 'the location label the app shows is accepted');
  assert.deepEqual(parseAddress('', '/data'), { ok: false, reason: 'empty' });
  assert.deepEqual(parseAddress('   ', '/data'), { ok: false, reason: 'empty' });
  assert.deepEqual(parseAddress('C:\\Windows\\x', '/data'), { ok: false, reason: 'foreign' });
  assert.deepEqual(parseAddress('\\\\server\\share', '/data'), { ok: false, reason: 'foreign' });
  assert.deepEqual(parseAddress('/data/a?b', '/data'), { ok: false, reason: 'chars' });
  assert.deepEqual(parseAddress('/data/a\u0001', '/data'), { ok: false, reason: 'chars' });
});

test('names: what a new or renamed item may be called; unique names in a batch', () => {
  assert.equal(nameProblem('report.txt'), null);
  assert.equal(nameProblem('  '), 'empty');
  assert.equal(nameProblem('..'), 'dots');
  assert.equal(nameProblem('a/b'), 'slash');
  assert.equal(nameProblem('a:b'), 'chars');
  assert.equal(nameProblem('x'.repeat(201)), 'long');
  assert.deepEqual(splitExt('a.tar.gz'), ['a.tar', '.gz']);
  assert.deepEqual(splitExt('.bashrc'), ['.bashrc', '']);
  const taken = new Set(['a.txt', 'a (1).txt']);
  assert.equal(uniqueName('a.txt', taken), 'a (2).txt');
  assert.equal(uniqueName('a.txt', taken), 'a (3).txt', 'the batch does not collide with itself');
  assert.equal(uniqueName('b.txt', taken), 'b.txt');
});

// ── history ──
test('history: back and forward like a browser; a new place drops the forward branch', () => {
  const h = createHistory();
  assert.equal(h.canBack, false);
  h.push({ loc: 'sd', path: '/data' });
  h.push({ loc: 'sd', path: '/data/Music' });
  assert.equal(h.push({ loc: 'sd', path: '/data/Music' }), false, 'the same place twice is one entry');
  h.push({ loc: 'sd', path: '/data/Music/Live' });
  assert.equal(h.back().path, '/data/Music');
  assert.equal(h.back().path, '/data');
  assert.equal(h.canBack, false);
  assert.equal(h.back().path, '/data', 'back at the start stays');
  assert.equal(h.forward().path, '/data/Music');
  assert.ok(h.canForward);
  h.push({ loc: 'sd', path: '/data/Pictures' });
  assert.equal(h.canForward, false, 'going somewhere new forgets the forward places');
  assert.equal(h.back().path, '/data/Music');
  h.drop((p) => p.path === '/data/Pictures');
  assert.equal(h.canForward, false);
  const small = createHistory({ cap: 3 });
  for (let i = 0; i < 10; i++) small.push({ i });
  assert.equal(small.size, 3);
});

// ── preferences ──
test('preferences: remembered per user, damaged values fall back, storage errors do not break the app', () => {
  const mem = { m: new Map(), getItem(k) { return this.m.get(k) ?? null; }, setItem(k, v) { this.m.set(k, v); } };
  assert.deepEqual(loadPrefs(mem), DEFAULT_PREFS);
  assert.ok(savePrefs(mem, { ...DEFAULT_PREFS, view: 'icons', sortKey: 'size', sortDir: -1, showHidden: true, favorites: ['/data/Music', '/data/Music', 'relative'] }));
  const p = loadPrefs(mem);
  assert.equal(p.view, 'icons'); assert.equal(p.sortKey, 'size'); assert.equal(p.sortDir, -1); assert.equal(p.showHidden, true);
  assert.deepEqual(p.favorites, ['/data/Music'], 'duplicates and relative paths are dropped');
  assert.deepEqual(sanitizePrefs({ view: 'huge', sortKey: 'colour', sortDir: 7 }), DEFAULT_PREFS);
  mem.m.set('fc.prefs', '{not json');
  assert.deepEqual(loadPrefs(mem), DEFAULT_PREFS);
  const broken = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('QuotaExceeded'); } };
  assert.deepEqual(loadPrefs(broken), DEFAULT_PREFS);
  assert.equal(savePrefs(broken, DEFAULT_PREFS), false);
});

// ── keyboard ──
test('keyboard: arrows, Home/End, pages, and left/right only where items wrap', () => {
  const o = { count: 10, cols: 1, page: 4 };
  assert.equal(moveIndex(-1, 'ArrowDown', o), 0);
  assert.equal(moveIndex(3, 'ArrowDown', o), 4);
  assert.equal(moveIndex(9, 'ArrowDown', o), 9);
  assert.equal(moveIndex(0, 'ArrowUp', o), 0);
  assert.equal(moveIndex(5, 'Home', o), 0);
  assert.equal(moveIndex(5, 'End', o), 9);
  assert.equal(moveIndex(1, 'PageDown', o), 5);
  assert.equal(moveIndex(8, 'PageDown', o), 9);
  assert.equal(moveIndex(2, 'PageUp', o), 0);
  assert.equal(moveIndex(4, 'ArrowRight', o), 4, 'details view: no sideways move');
  const g = { count: 10, cols: 4, page: 2 };
  assert.equal(moveIndex(1, 'ArrowDown', g), 5);
  assert.equal(moveIndex(5, 'ArrowUp', g), 1);
  assert.equal(moveIndex(5, 'ArrowRight', g), 6);
  assert.equal(moveIndex(0, 'ArrowLeft', g), 0);
  assert.equal(moveIndex(0, 'PageDown', g), 8);
  assert.equal(moveIndex(0, 'ArrowDown', { count: 0 }), -1);
});

test('type-ahead: letters typed together form a prefix; the same letter again cycles', () => {
  const names = ['alpha', 'beta', 'bravo', 'Bridge', 'charlie'];
  const ta = createTypeAhead(900);
  assert.equal(ta.feed('b', 1000), 'b');
  assert.equal(findByPrefix(names, 'b', -1), 1);
  assert.equal(ta.feed('r', 1300), 'br');
  assert.equal(findByPrefix(names, 'br', 1), 2);
  assert.equal(ta.feed('x', 5000), 'x', 'a pause starts a new prefix');
  assert.equal(findByPrefix(names, 'bb', 1), 2, 'b, b: the next name starting with b');
  assert.equal(findByPrefix(names, 'bb', 3), 1, 'and it wraps');
  assert.equal(findByPrefix(names, 'BRI', 0), 3, 'case-insensitive');
  assert.equal(findByPrefix(names, 'z', 0), -1);
});

// ── error words ──
test('errors: every FsError code has its own words, the device reason is added when short', () => {
  for (const c of ['not-found', 'exists', 'no-space', 'denied', 'offline', 'too-large', 'bad-path', 'unsupported', 'failed']) {
    assert.equal(errorKey({ code: c }), 'err_' + c.replace(/-/g, '_'));
  }
  assert.equal(errorKey(new Error('x')), 'err_failed');
  assert.equal(errorKey(null), 'err_failed');
  assert.equal(errorText({ code: 'denied', reason: 'r2_locked' }, (k) => k), 'err_denied (r2_locked)');
  assert.equal(errorText({ code: 'failed', reason: '<html>long page</html>' }, (k) => k), 'err_failed', 'markup is never shown');
  assert.equal(errorText({ user: true, message: 'already worded' }, (k) => k), 'already worded');
});

// ── search in subfolders ──
function fakeTree(n = 3, depth = 4) {
  // /data with n folders per level, each holding a "match.txt" and "other.bin"
  const lists = new Map();
  (function make(dir, lvl) {
    const kids = [f('match-' + lvl + '.txt', 10), f('other.bin', 5), f('.hidden-match', 1)];
    if (lvl < depth) for (let i = 0; i < n; i++) { kids.push(d('sub' + i)); make(dir + '/sub' + i, lvl + 1); }
    lists.set(dir, kids);
  })('/data', 0);
  const calls = [];
  return { calls, list: async (dir) => { calls.push(dir); if (!lists.has(dir)) throw new Error('gone'); return lists.get(dir); } };
}

test('search: walks subfolders, matches names (wildcards too), skips hidden ones unless shown', async () => {
  const tree = fakeTree(2, 2);
  const r = await searchTree({ list: tree.list, root: '/data', query: 'MATCH' });
  assert.equal(r.results.length, 1 + 2 + 4, 'one per folder');
  assert.ok(r.results.every((x) => x.path === x.dir + '/' + x.name));
  assert.equal(r.truncated, false);
  const withHidden = await searchTree({ list: fakeTree(2, 2).list, root: '/data', query: 'match', showHidden: true });
  assert.equal(withHidden.results.length, 14);
  assert.ok(matcher('*.txt')('a.TXT') && !matcher('*.txt')('a.txt.bak'));
  assert.ok(matcher('ph?to')('photo') && !matcher('ph?to')('phooto'));
  assert.equal(matcher('')('x'), false);
});

test('search: results, folders and depth are capped; a cancel stops at once', async () => {
  const capped = await searchTree({ list: fakeTree(3, 4).list, root: '/data', query: 'match', limits: { maxResults: 5 } });
  assert.equal(capped.results.length, 5);
  assert.equal(capped.truncated, 'results');
  const t2 = fakeTree(3, 4);
  const dirs = await searchTree({ list: t2.list, root: '/data', query: 'match', limits: { maxDirs: 4 } });
  assert.equal(dirs.truncated, 'dirs');
  assert.equal(t2.calls.length, 4, 'never more folders listed than allowed');
  const t3 = fakeTree(2, 5);
  const shallow = await searchTree({ list: t3.list, root: '/data', query: 'match', limits: { maxDepth: 1 } });
  assert.ok(shallow.results.every((x) => x.dir.split('/').length <= 3), 'no deeper than one level below the root');
  const sig = { aborted: false };
  let seen = 0;
  const c = await searchTree({ list: fakeTree(3, 4).list, root: '/data', query: 'match', signal: sig, onProgress: () => { if (++seen === 2) sig.aborted = true; } });
  assert.equal(c.cancelled, true);
  assert.equal(c.dirs, 2, 'no folder listed after the cancel');
  assert.ok(SEARCH_LIMITS.maxResults > 0 && SEARCH_LIMITS.maxDepth > 0 && SEARCH_LIMITS.maxDirs > 0);
});

test('search: an unreadable folder is skipped; /system is not walked from /', async () => {
  const lists = { '/': [d('data'), d('system')], '/data': [d('gone'), f('x-match')], '/system': [f('trash-match')] };
  const calls = [];
  const r = await searchTree({ root: '/', query: 'match', list: async (p) => { calls.push(p); if (!(p in lists)) throw new Error('404'); return lists[p]; } });
  assert.deepEqual(r.results.map((x) => x.path), ['/data/x-match']);
  assert.ok(!calls.includes('/system'));
  const inside = await searchTree({ root: '/system', query: 'match', list: async (p) => lists[p] || [] });
  assert.deepEqual(inside.results.map((x) => x.path), ['/system/trash-match'], 'a search started there looks there');
});
