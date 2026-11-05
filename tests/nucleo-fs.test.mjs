/* SPDX-License-Identifier: AGPL-3.0-or-later */
// shell/nucleo-fs.js against fake devices that speak each edition's dialect of /api/fs:
//   cardputer  move refuses an existing target, appends by offset (fs.append), small max_inflight
//   p4         move replaces the target
//   handheld   move answers 400 on an existing target
//   old        no move route at all (404)
// and against the failures that matter: a write cut halfway, a full card, a busy device.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFs, normPath } from '../shell/nucleo-fs.js';

function device({ dialect = 'p4', free = 1e9, caps = [], limits = {}, failWriteAt = -1, halfAppends = false } = {}) {
  const files = new Map();             // path -> Uint8Array
  const dirs = new Set(['/data']);
  const log = [];
  let inflight = 0, peak = 0, writes = 0;
  const parent = (p) => p.replace(/\/[^/]*$/, '') || '/';
  const res = (status, body = '', type) => ({ status, ok: status >= 200 && status < 300,
    async arrayBuffer() { return body instanceof Uint8Array ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) : new TextEncoder().encode(String(body)).buffer; },
    async json() { return typeof body === 'string' ? JSON.parse(body) : body; }, async text() { return String(body); } });
  async function fetchFn(url, opts = {}) {
    inflight++; peak = Math.max(peak, inflight);
    await new Promise((r) => setTimeout(r, 1));
    try {
      const u = new URL(url, 'http://d');
      const q = u.searchParams;
      log.push((opts.method || 'GET') + ' ' + u.pathname);
      const p = q.get('path') && normPath(q.get('path'));
      switch (u.pathname) {
        case '/api/status': return res(200, { storage: { free_bytes: free, total_bytes: 2e9 } });
        case '/api/fs/read': return files.has(p) ? res(200, files.get(p)) : res(404);
        case '/api/fs/list': {
          if (!dirs.has(p)) return res(404);
          const entries = [];
          for (const d of dirs) if (parent(d) === p && d !== p) entries.push({ name: d.split('/').pop(), type: 'dir' });
          for (const [f, b] of files) if (parent(f) === p) entries.push({ name: f.split('/').pop(), type: 'file', size: b.byteLength });
          return res(200, { entries });
        }
        case '/api/fs/mkdir': if (!dirs.has(parent(p))) return res(500); dirs.add(p); return res(200);
        case '/api/fs/write': {
          if (!dirs.has(parent(p))) return res(500);
          const body = new Uint8Array(await opts.body.arrayBuffer());
          writes++;
          if (failWriteAt === writes) { files.set(p, body.subarray(0, body.byteLength >> 1)); throw new TypeError('network'); }
          if (q.get('append') === '1' && caps.includes('fs.append')) {
            const at = Number(q.get('at')), cur = files.get(p) || new Uint8Array(0);
            if (cur.byteLength !== at) return res(409, { size: cur.byteLength });
            // halfAppends: the card fails halfway through every appended piece; the bytes before stay (the
            // Cardputer's answer to an SD write error: 500 "write failed", the file keeps what landed).
            // (A short tail goes through, or halving would never reach the end.)
            const cut = halfAppends && body.byteLength > 4096;
            const keep = cut ? body.subarray(0, body.byteLength >> 1) : body;
            const n = new Uint8Array(at + keep.byteLength); n.set(cur); n.set(keep, at); files.set(p, n);
            if (cut) return res(500, 'write failed');
          } else files.set(p, body);
          return res(200);
        }
        case '/api/fs/delete': if (!files.delete(p) && !dirs.delete(p)) return res(404); return res(200);
        case '/api/fs/move': {
          if (dialect === 'old') return res(404);
          const a = normPath(q.get('from')), b = normPath(q.get('to'));
          if (!files.has(a)) return res(404);
          if (files.has(b) && dialect === 'cardputer') return res(500);
          if (files.has(b) && dialect === 'handheld') return res(400);
          files.set(b, files.get(a)); files.delete(a); return res(200);
        }
        default: return res(404);
      }
    } finally { inflight--; }
  }
  return { fetchFn, files, dirs, log, get peak() { return peak; }, caps: async () => ({ caps, limits }) };
}
const T = (s) => new TextEncoder().encode(s);
const S = (b) => new TextDecoder().decode(b);

for (const dialect of ['cardputer', 'p4', 'handheld', 'old']) {
  test(`${dialect}: write makes folders, replaces atomically, leaves no temporary file`, async () => {
    const d = device({ dialect });
    const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
    await fs.write('/data/Documents/Lavoro/a.txt', 'one');
    assert.equal(S(d.files.get('/data/Documents/Lavoro/a.txt')), 'one');
    await fs.write('/data/Documents/Lavoro/a.txt', 'two, longer');
    assert.equal(await fs.readText('/data/Documents/Lavoro/a.txt'), 'two, longer');
    assert.deepEqual([...d.files.keys()], ['/data/Documents/Lavoro/a.txt'], 'no .~nfs leftovers');
    assert.deepEqual((await fs.list('/data/Documents/Lavoro')).map((e) => e.name), ['a.txt']);
  });
}

test('a write cut halfway keeps the previous file whole', async () => {
  const d = device({ dialect: 'cardputer', failWriteAt: 2 });
  const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
  await fs.write('/data/x.pdf', 'the signed original');
  await assert.rejects(fs.write('/data/x.pdf', 'a new version that never arrives'), (e) => e.code === 'offline');
  assert.equal(await fs.readText('/data/x.pdf'), 'the signed original');
  assert.deepEqual([...d.files.keys()], ['/data/x.pdf'], 'the half-written temporary file is gone');
});

test('no space: refused before a byte is sent', async () => {
  const d = device({ free: 100 * 1024 });
  const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
  await assert.rejects(fs.write('/data/big.bin', new Uint8Array(200 * 1024)), (e) => e.code === 'no-space');
  assert.equal(d.log.some((l) => l.startsWith('POST /api/fs/write')), false);
});

test('fs.append: a big file goes in resumable pieces of fs_write_max', async () => {
  const d = device({ dialect: 'cardputer', caps: ['fs.append'], limits: { fs_write_max: 32 * 1024, max_inflight: 2 } });
  const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
  const big = new Uint8Array(100 * 1024).map((_, i) => i & 255);
  const seen = [];
  await fs.write('/data/Videos/clip.bin', big, { onProgress: (a, b) => seen.push([a, b]) });
  assert.deepEqual(new Uint8Array(await fs.read('/data/Videos/clip.bin')), big);
  assert.equal(d.log.filter((l) => l === 'POST /api/fs/write').length, 4);
  assert.deepEqual(seen.at(-1), [big.byteLength, big.byteLength]);
});

test('fs.append: pieces that fail halfway still finish the file (what lands is progress, not a miss)', async () => {
  // Every appended piece fails after half its bytes: 500, then 409 with the new size. Before, each 500 and each 409
  // counted as a miss, and 9 in a row with no clean answer gave up a file that was moving all along.
  const d = device({ dialect: 'cardputer', caps: ['fs.append'], limits: { fs_write_max: 16 * 1024 }, halfAppends: true });
  const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
  const big = new Uint8Array(64 * 1024).map((_, i) => (i * 7) & 255);
  const seen = [];
  await fs.write('/data/uploads/big.bin', big, { atomic: false, onProgress: (a) => seen.push(a) });
  assert.deepEqual(new Uint8Array(await fs.read('/data/uploads/big.bin')), big);
  assert.ok(d.log.filter((l) => l === 'POST /api/fs/write').length > 12, 'more failed pieces than the old 8-miss limit');
  assert.ok(seen.every((v, i) => i === 0 || v >= seen[i - 1]), 'progress never goes back');
});

test('requests never exceed max_inflight', async () => {
  const d = device({ limits: { max_inflight: 2 } });
  const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
  d.dirs.add('/data/a');
  await Promise.all(Array.from({ length: 12 }, (_, i) => fs.write('/data/a/f' + i + '.txt', 'x' + i, { atomic: false, mkdir: false })));
  assert.ok(d.peak <= 2, 'peak ' + d.peak);
  assert.equal((await fs.list('/data/a')).length, 12);
});

test('reads: null and [] for what does not exist, JSON fallback for a damaged file', async () => {
  const d = device();
  const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
  assert.equal(await fs.read('/data/nope.txt'), null);
  assert.deepEqual(await fs.list('/data/nope'), []);
  await fs.write('/data/s.json', '{broken');
  assert.deepEqual(await fs.readJSON('/data/s.json', { ok: 1 }), { ok: 1 });
  await fs.writeJSON('/data/s.json', { a: [1, 2] });
  assert.deepEqual(await fs.readJSON('/data/s.json'), { a: [1, 2] });
  assert.equal(await fs.exists('/data/s.json'), true);
  assert.deepEqual(await fs.stat('/data/s.json'), { type: 'file', size: 11 });
});

test('move: the same rule on every edition', async () => {
  for (const dialect of ['cardputer', 'p4', 'handheld']) {
    const d = device({ dialect });
    const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
    await fs.write('/data/a.txt', 'A'); await fs.write('/data/b.txt', 'B');
    await assert.rejects(fs.move('/data/a.txt', '/data/b.txt'), (e) => e.code === 'exists', dialect);
    await fs.move('/data/a.txt', '/data/b.txt', { overwrite: true });
    assert.equal(await fs.readText('/data/b.txt'), 'A', dialect);
    assert.deepEqual([...d.files.keys()], ['/data/b.txt'], dialect);
    await fs.move('/data/b.txt', '/data/sub/dir/c.txt');
    assert.equal(await fs.readText('/data/sub/dir/c.txt'), 'A', dialect);
  }
});

test('copy without fs.copy reads and writes; uniquePath counts up', async () => {
  const d = device();
  const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
  await fs.write('/data/n.txt', 'hello');
  await fs.copy('/data/n.txt', '/data/Copie/n.txt');
  assert.equal(await fs.readText('/data/Copie/n.txt'), 'hello');
  await assert.rejects(fs.copy('/data/n.txt', '/data/Copie/n.txt'), (e) => e.code === 'exists');
  assert.equal(await fs.uniquePath('/data', 'n.txt'), '/data/n (2).txt');
  assert.equal(await fs.uniquePath('/data', 'm.txt'), '/data/m.txt');
  assert.equal(await fs.uniquePath('/data', 'N.TXT'), '/data/N (2).TXT', 'FAT: the same file whatever the case');
});

test('paths: relative, root and climbing are refused', async () => {
  const d = device();
  const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
  for (const bad of ['data/x', '/', '/..', '', null]) await assert.rejects(fs.write(bad, 'x'), (e) => e.code === 'bad-path', String(bad));
  assert.equal(normPath('/data/a/../../../etc'), '/etc');
});

test('a Blob (a dropped File) is streamed, never read whole, also in appended pieces', async () => {
  const d = device({ dialect: 'cardputer', caps: ['fs.append'], limits: { fs_write_max: 32 * 1024 } });
  const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
  const src = new Uint8Array(80 * 1024).map((_, i) => (i * 7) & 255);
  const blob = new Blob([src]);
  blob.arrayBuffer = () => { throw new Error('read whole'); };     // the layer must slice, not load it
  await fs.write('/data/uploads/video.bin', blob);
  assert.deepEqual(new Uint8Array(await fs.read('/data/uploads/video.bin')), src);
});

test('a backend without move or delete: no temporary file left, and no second try', async () => {
  const d = device({ dialect: 'old' });
  const orig = d.fetchFn;
  const fs = createFs({ fetchFn: async (u, o) => (String(u).includes('/api/fs/delete') ? { status: 404, ok: false } : orig(u, o)), caps: d.caps });
  await fs.write('/data/a.txt', 'one');
  await fs.write('/data/a.txt', 'two');
  assert.equal(await fs.readText('/data/a.txt'), 'two');
  assert.ok([...d.files.keys()].filter((k) => k.includes('.~nfs.')).length <= 1, [...d.files.keys()].join(','));
  assert.equal(d.log.filter((l) => l === 'POST /api/fs/move').length, 1, 'learned after the first answer');
});

test('the temporary name is short and fixed: a long name never grows past the path limit', async () => {
  const d = device();
  const seen = [];
  const fs = createFs({ fetchFn: (u, o) => { seen.push(decodeURIComponent(String(u))); return d.fetchFn(u, o); }, caps: d.caps });
  const long = '/data/Saves/' + 'n'.repeat(150) + '.state';
  await fs.write(long, 'x'); await fs.write(long, 'y');
  const longest = Math.max(...seen.filter((u) => u.includes('/api/fs/')).map((u) => (u.split('?')[1] || '').split('&').map((kv) => kv.length).reduce((a, b) => Math.max(a, b), 0)));
  assert.ok(longest <= ('path=' + long).length, 'a temporary path is never longer than the real one: ' + longest);
});

test('a removed folder is made again by the next write under it', async () => {
  const d = device();
  const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
  await fs.write('/data/store/.tmp/app/a.txt', 'x');
  await fs.remove('/data/store/.tmp/app/a.txt');
  d.dirs.delete('/data/store/.tmp/app');                                // the device drops the folder
  await fs.remove('/data/store/.tmp/app');
  await fs.write('/data/store/.tmp/app/b.txt', 'y');
  assert.equal(await fs.readText('/data/store/.tmp/app/b.txt'), 'y');
});

test('two saves of the same file at once: both land in order, nothing left behind', async () => {
  for (const dialect of ['cardputer', 'p4', 'handheld']) {
    const d = device({ dialect });
    const fs = createFs({ fetchFn: d.fetchFn, caps: d.caps });
    await fs.write('/data/n.txt', 'v0');
    await Promise.all([fs.write('/data/n.txt', 'v1'), fs.write('/data/n.txt', 'v2'), fs.write('/data/n.txt', 'v3')]);
    assert.equal(await fs.readText('/data/n.txt'), 'v3', dialect);
    assert.deepEqual([...d.files.keys()], ['/data/n.txt'], dialect);
  }
});

test('an error carries what the device itself said (its JSON error, or a short message)', async () => {
  const answers = { '/api/fs/list': () => new Response('{"ok":false,"error":"r2_locked"}', { status: 403 }),
    '/api/fs/read': () => new Response('protected system file', { status: 403 }) };
  const fs = createFs({ fetchFn: async (u) => (answers[new URL(u, 'http://d').pathname] || (() => new Response('', { status: 500 })))(),
    caps: async () => ({ caps: [], limits: {} }) });
  await assert.rejects(fs.list('/r2/Foto'), (e) => e.code === 'denied' && e.status === 403 && e.reason === 'r2_locked');
  await assert.rejects(fs.read('/system/x'), (e) => e.code === 'denied' && e.reason === 'protected system file');
});
