// SPDX-License-Identifier: AGPL-3.0-or-later
// The Arcade's shared library: the file the device's Games gallery also reads, the card's game pictures, the
// scraper's name matching and where a new ROM goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLibrary, formatLibrary, toggleFav, notePlayed, mergeLegacy, RECENT_MAX,
  decodeSnp, encodeSnap, fitSnap, snapCandidates, systemFor, snapPath,
} from '../apps/arcade/www/library.js';

test('library: round trip, unknown lines kept, recent newest first and unique', () => {
  const lib = parseLibrary('# head\nF /data/ROMs/nes/A.nes\nX future kind\nR 3 /data/ROMs/nes/A.nes\nR 7 /data/ROMs/pcengine/B.pce\nR 5 /data/ROMs/nes/A.nes\n');
  assert.deepEqual(lib.favs, ['/data/ROMs/nes/A.nes']);
  assert.deepEqual(lib.recent.map((r) => r.path), ['/data/ROMs/pcengine/B.pce', '/data/ROMs/nes/A.nes']);
  assert.equal(lib.recent[1].n, 5);
  const again = parseLibrary(formatLibrary(lib));
  assert.deepEqual(again, lib);
  assert.ok(formatLibrary(lib).includes('X future kind'));
});

test('library: star toggles, a play goes on top, at most RECENT_MAX', () => {
  const lib = parseLibrary('');
  assert.equal(toggleFav(lib, '/data/ROMs/gb/T.gb'), true);
  assert.equal(toggleFav(lib, '/data/ROMs/gb/T.gb'), false);
  for (let i = 0; i < RECENT_MAX + 5; i++) notePlayed(lib, '/g/' + i);
  notePlayed(lib, '/g/3');
  assert.equal(lib.recent.length, RECENT_MAX);
  assert.equal(lib.recent[0].path, '/g/3');
  assert.ok(lib.recent[0].n > lib.recent[1].n);
});

test('library: the browser\'s old shelf is folded in once, below what the file had', () => {
  const lib = parseLibrary('R 4 /data/ROMs/nes/New.nes\n');
  const changed = mergeLegacy(lib, ['gb/Old.gb'], [{ s: 'gb', f: 'Older.gb', ts: 1 }, { s: 'gb', f: 'Old.gb', ts: 2 }], '/data/ROMs/');
  assert.equal(changed, true);
  assert.deepEqual(lib.favs, ['/data/ROMs/gb/Old.gb']);
  assert.deepEqual(lib.recent.map((r) => r.path), ['/data/ROMs/nes/New.nes', '/data/ROMs/gb/Old.gb', '/data/ROMs/gb/Older.gb']);
  assert.equal(mergeLegacy(lib, ['gb/Old.gb'], [], '/data/ROMs/'), false);
});

test('snaps: .snp round trip, .pic header and byte order', async () => {
  const w = 3, h = 2, rgba = new Uint8ClampedArray(w * h * 4);
  [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [0, 0, 0], [128, 64, 32]].forEach((c, i) => rgba.set([...c, 255], i * 4));
  const { snp, pic } = await encodeSnap(w, h, rgba);
  assert.equal(String.fromCharCode(...snp.slice(0, 4)), 'SNP1');
  assert.equal(String.fromCharCode(...pic.slice(0, 4)), 'PIC1');
  assert.equal(pic.length, 16 + w * h * 2);
  assert.deepEqual([pic[16], pic[17]], [0xf8, 0x00]);           // red, high byte first
  const back = await decodeSnp(snp);
  assert.equal(back.w, w); assert.equal(back.h, h);
  assert.deepEqual([...back.rgba.slice(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...back.rgba.slice(8, 12)], [0, 0, 255, 255]);
  assert.equal(await decodeSnp(new Uint8Array([1, 2, 3])), null);
});

test('snaps: an integer upscale is undone, then the picture fits 112 x 101', () => {
  assert.deepEqual(fitSnap(512, 480, [256, 240]), { w: 108, h: 101, pre: [256, 240] });
  assert.deepEqual(fitSnap(160, 144, [160, 144]), { w: 112, h: 101, pre: [160, 144] });
  assert.deepEqual(fitSnap(100, 50, null), { w: 100, h: 50, pre: [100, 50] });
  assert.equal(snapPath('/data/ROMs/nes/', 'A.nes', 'pic'), '/data/ROMs/nes/.snaps/A.nes.pic');
});

test('scraper: the same No-Intro name first, then looser, the international release ahead', () => {
  const names = ['Bonk\'s Adventure (USA)', 'PC Genjin (Japan)', 'Mega Man II (Europe)', 'Mega Man 2 (USA)',
    'Dr. Mario (World)', 'Dr. Mario (Japan) (Beta)', 'Street Fighter II\' - Champion Edition (Japan)'];
  assert.deepEqual(snapCandidates(names, 'Bonk\'s Adventure (USA).pce'), ['Bonk\'s Adventure (USA)']);
  assert.equal(snapCandidates(names, 'MegaMan 2.nes')[0], 'Mega Man 2 (USA)');
  assert.deepEqual(snapCandidates(names, 'Dr. Mario.gb'), ['Dr. Mario (World)', 'Dr. Mario (Japan) (Beta)']);
  assert.equal(snapCandidates(names, 'Street Fighter II\' - Champion Edition (Japan).pce')[0], names[6]);
  assert.deepEqual(snapCandidates(names, 'Nothing Like It.pce'), []);
});

test('new ROMs: the extension picks the console, shared ones need the console shown', () => {
  const S = [{ id: 'gb', exts: ['gb', 'zip'] }, { id: 'gbc', exts: ['gbc', 'gb', 'zip'] }, { id: 'pcengine', exts: ['pce', 'zip'] },
    { id: 'megadrive', exts: ['md', 'bin', 'zip'] }];
  assert.equal(systemFor('Bonk.PCE', S).id, 'pcengine');
  assert.equal(systemFor('Tetris.gb', S).id, 'gb');
  assert.equal(systemFor('Tetris.gb', S, S[1]).id, 'gbc');
  assert.equal(systemFor('set.zip', S), null);
  assert.equal(systemFor('set.zip', S, S[2]).id, 'pcengine');
  assert.equal(systemFor('readme', S), null);
});
