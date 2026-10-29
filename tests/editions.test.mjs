/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The core file layer (shell/nucleo-fs.js) against a faithful model of EACH edition's /api/fs, and the same
// user scenarios run on all of them. Every rule of a model is taken from that backend's source (cited), so a
// change in the core that works on one edition and breaks another fails here, before any device sees it.
// The real backends are exercised too: tests/compat/matrix.py runs tests/conformance/conformance.mjs (which
// includes the core file layer) on the Cardputer simulator at every release tag and on the Handheld's real
// server.py; the Web edition's service worker gets the same conformance in a browser page.
//
//   cardputer  NucleoOs firmware/components/nucleo_fsapi/nucleo_fsapi.c
//              list of a missing folder 404 (list_get); decoded path at most 199 characters (resolve_key raw[200]);
//              move onto an existing file 400 "destination exists" unless overwrite=1 (move_post); mkdir one level,
//              EEXIST is success (mkdir_post); a full card is 500 "not enough free space on SD" (write_post);
//              resumable append by offset, 409 with the real size (fs.append)
//   p4         NucleoOS-P4 components/nv_web/nv_web.cpp
//              list of a missing folder 200 with no entries (h_fs_list); write and move make the parents
//              (mkdirs_for); a failed write unlinks the file (h_fs_write); move = rename(), which FAT refuses onto an
//              existing file: 500 "move failed" (h_fs_move); paths at most 255 (lf[256]); bodies over 64 MB 400
//   handheld   NucleoOS-Handheld-Edition nucleos-webos/server.py
//              list of a missing folder 404; move onto an existing file 400 unless overwrite=1; /api/fs/stat with
//              protected and trash flags (capability fs.stat); /api/fs/mounts with media_alt (fs.mounts)
//   web        NucleoOS-Web porta/sw.js (IndexedDB behind the service worker)
//              list of a missing folder 404; move onto an existing file 400 unless overwrite=1 (fsCopiaSposta);
//              delete of a missing path 404 (fsDelete)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFs, normPath } from '../shell/nucleo-fs.js';

const EDITIONS = {
  cardputer: { listMissing: 404, maxPath: 199, moveExisting: 400, mkdirParents: false, writeParents: false, append: true,
    full: () => ({ status: 500, body: 'not enough free space on SD' }), maxInflight: 2 },
  p4: { listMissing: 200, maxPath: 255, moveExisting: 500, mkdirParents: true, writeParents: true, append: false,
    full: () => ({ status: 500, body: 'write failed' }), unlinkOnFail: true, maxInflight: 4 },
  handheld: { listMissing: 404, maxPath: 4096, moveExisting: 400, mkdirParents: true, writeParents: false, append: false,
    full: () => ({ status: 507, body: 'no space' }), stat: true, mounts: true, maxInflight: 8 },
  web: { listMissing: 404, maxPath: 4096, moveExisting: 400, mkdirParents: true, writeParents: true, append: false,
    full: () => ({ status: 507, body: 'quota' }), maxInflight: 16 },
};

function model(name, { free = 1e9, cutWrite = null, statusSaysSpace = true } = {}) {
  const ed = EDITIONS[name];
  const files = new Map();
  const dirs = new Set(['/data']);
  const log = [];
  let writes = 0;
  const parent = (p) => p.replace(/\/[^/]*$/, '') || '/';
  const ok = (body = 'ok', type = 'text/plain') => new Response(body, { status: 200, headers: { 'content-type': type } });
  const err = (status, body = '') => new Response(body, { status });
  const mkParents = (p) => { const segs = p.split('/').filter(Boolean); let a = ''; for (const s of segs.slice(0, -1)) { a += '/' + s; dirs.add(a); } };
  const caps = [ed.append && 'fs.append', ed.stat && 'fs.stat', ed.mounts && 'fs.mounts'].filter(Boolean);
  async function fetchFn(url, opts = {}) {
    const u = new URL(url, 'http://dev');
    const q = u.searchParams;
    const method = opts.method || 'GET';
    log.push(method + ' ' + u.pathname);
    for (const k of ['path', 'from', 'to']) if (q.get(k) && q.get(k).length > ed.maxPath) return err(400, 'path');
    const p = q.get('path') && normPath(q.get('path'));
    switch (u.pathname) {
      case '/api/status': return ok(JSON.stringify(statusSaysSpace ? { storage: { mounted: true, free_bytes: free, total_bytes: 8e9 } } : {}), 'application/json');
      case '/api/fs/read': return files.has(p) ? new Response(files.get(p)) : err(404);
      case '/api/fs/list': {
        if (!dirs.has(p)) return ed.listMissing === 200 ? ok('{"entries":[]}', 'application/json') : err(404);
        const entries = [];
        for (const d of dirs) if (d !== p && parent(d) === p) entries.push({ name: d.slice(p.length + 1), type: 'dir', size: 0 });
        for (const [f, b] of files) if (parent(f) === p) entries.push({ name: f.slice(p.length + 1), type: 'file', size: b.byteLength });
        return ok(JSON.stringify({ entries }), 'application/json');
      }
      case '/api/fs/stat': {
        if (!ed.stat) return err(404);
        if (files.has(p)) return ok(JSON.stringify({ ok: true, exists: true, type: 'file', size: files.get(p).byteLength, protected: false, trash: true }), 'application/json');
        if (dirs.has(p)) return ok(JSON.stringify({ ok: true, exists: true, type: 'dir', size: 0, protected: false, trash: false }), 'application/json');
        return err(404, '{"ok":false,"error":"not_found","exists":false}');
      }
      case '/api/fs/mounts': return ed.mounts ? ok(JSON.stringify({ mounts: [{ name: 'data', writable: true }], media_alt: '/roms/media' }), 'application/json') : err(404);
      case '/api/fs/mkdir':
        if (!dirs.has(parent(p))) { if (!ed.mkdirParents) return err(500, 'mkdir'); mkParents(p); }
        dirs.add(p); return ok();
      case '/api/fs/write': {
        if (!dirs.has(parent(p))) { if (!ed.writeParents) return err(500, 'open'); mkParents(p); }
        const body = new Uint8Array(await new Response(opts.body).arrayBuffer());
        writes++;
        if (q.get('append') === '1' && ed.append) {
          const at = Number(q.get('at')), cur = files.get(p) || new Uint8Array(0);
          if (cur.byteLength !== at) return new Response(JSON.stringify({ size: cur.byteLength }), { status: 409 });
          const used = [...files.values()].reduce((t, x) => t + x.byteLength, 0);      // each piece takes room as it lands
          if (used + body.byteLength > free) { const f = ed.full(); return err(f.status, f.body); }
          const n = new Uint8Array(at + body.byteLength); n.set(cur); n.set(body, at); files.set(p, n); return ok();
        }
        const used = [...files.entries()].filter(([k]) => k !== p).reduce((t, [, x]) => t + x.byteLength, 0);
        if (used + body.byteLength > free) { const f = ed.full(); if (ed.unlinkOnFail) files.delete(p); return err(f.status, f.body); }
        if (cutWrite && cutWrite(p, writes)) { if (ed.unlinkOnFail) files.delete(p); throw new TypeError('connection reset'); }
        files.set(p, body); return ok();
      }
      case '/api/fs/delete':
        if (files.delete(p)) return ok();
        if (dirs.has(p) && ![...dirs, ...files.keys()].some((x) => x !== p && x.startsWith(p + '/'))) { dirs.delete(p); return ok(); }
        return err(404);
      case '/api/fs/move': {
        const a = normPath(q.get('from')), b = normPath(q.get('to'));
        if (!files.has(a)) return err(404);
        if (files.has(b)) { if (q.get('overwrite') !== '1' || ed.moveExisting === 500) return err(ed.moveExisting, 'destination exists'); }
        if (!dirs.has(parent(b))) mkParents(b);
        files.set(b, files.get(a)); files.delete(a); return ok();
      }
      default: return err(404);
    }
  }
  return { fetchFn, files, dirs, log, caps: async () => ({ caps, limits: { max_inflight: ed.maxInflight, ...(ed.append ? { fs_write_max: 32 * 1024 } : {}) } }) };
}
const text = (b) => new TextDecoder().decode(b);
const temps = (m) => [...m.files.keys()].filter((k) => /\/\.~nfs[a-z0-9]{5}$/.test(k));

for (const name of Object.keys(EDITIONS)) {
  const make = (o) => { const m = model(name, o); return { m, fs: createFs({ fetchFn: m.fetchFn, caps: m.caps }) }; };

  test(`${name}: a document saved into a new folder, then saved again`, async () => {
    const { m, fs } = make();
    await fs.write('/data/Documents/Lavoro/2026/offerta.txt', 'bozza');
    await fs.write('/data/Documents/Lavoro/2026/offerta.txt', 'versione finale ✓');
    assert.equal(text(m.files.get('/data/Documents/Lavoro/2026/offerta.txt')), 'versione finale ✓');
    assert.deepEqual(temps(m), []);
  });

  test(`${name}: a save cut by the network keeps the previous version`, async () => {
    const { m, fs } = make({ cutWrite: (p, n) => n === 2 });
    await fs.write('/data/firmato.pdf', 'ORIGINALE');
    await assert.rejects(fs.write('/data/firmato.pdf', 'nuova versione'), (e) => e.code === 'offline');
    assert.equal(text(m.files.get('/data/firmato.pdf')), 'ORIGINALE', 'what the user had is still there');
  });

  test(`${name}: a full card is "no-space" before anything is lost`, async () => {
    const { m, fs } = make({ free: 200 * 1024 });
    await fs.write('/data/a.bin', 'keep me');
    await assert.rejects(fs.write('/data/a.bin', new Uint8Array(300 * 1024)), (e) => e.code === 'no-space');
    assert.equal(text(m.files.get('/data/a.bin')), 'keep me');
  });

  test(`${name}: a full card the device itself reports (in its own words) is "no-space" too`, async () => {
    const { m, fs } = make({ free: 100 * 1024, statusSaysSpace: false });
    await fs.write('/data/a.bin', 'keep me');
    await assert.rejects(fs.write('/data/a.bin', new Uint8Array(150 * 1024)), (e) => e.code === 'no-space' || (name === 'p4' && e.code === 'failed'));
    assert.equal(text(m.files.get('/data/a.bin')), 'keep me', 'the old file survives the device refusing the new one');
    assert.deepEqual(temps(m), []);
  });

  test(`${name}: autosave and Ctrl+S at the same moment`, async () => {
    const { m, fs } = make();
    await fs.write('/data/n.txt', '0');
    await Promise.all(['1', '2', '3', '4'].map((v) => fs.write('/data/n.txt', v)));
    assert.equal(text(m.files.get('/data/n.txt')), '4');
    assert.deepEqual(temps(m), []);
  });

  test(`${name}: rename onto an existing name asks, and replaces only when told`, async () => {
    const { m, fs } = make();
    await fs.write('/data/a.txt', 'A'); await fs.write('/data/b.txt', 'B');
    await assert.rejects(fs.move('/data/a.txt', '/data/b.txt'), (e) => e.code === 'exists');
    assert.equal(text(m.files.get('/data/b.txt')), 'B');
    await fs.move('/data/a.txt', '/data/b.txt', { overwrite: true });
    assert.equal(text(m.files.get('/data/b.txt')), 'A');
    assert.equal(m.files.has('/data/a.txt'), false);
  });

  test(`${name}: the longest name the edition takes still saves atomically`, async () => {
    const { m, fs } = make();
    const room = Math.min(EDITIONS[name].maxPath, 199) - '/data/Saves/'.length - '.state'.length;
    const p = '/data/Saves/' + 'x'.repeat(room) + '.state';
    await fs.write(p, 's1'); await fs.write(p, 's2');
    assert.equal(text(m.files.get(p)), 's2');
    assert.deepEqual(temps(m), []);
  });

  test(`${name}: missing things read the same everywhere`, async () => {
    const { fs } = make();
    assert.equal(await fs.read('/data/none.txt'), null);
    assert.deepEqual(await fs.list('/data/none'), []);
    assert.equal(await fs.stat('/data/none.txt'), null);
    assert.equal(await fs.remove('/data/none.txt'), false);
  });

  test(`${name}: a 200 KB file round-trips, in pieces where the device appends`, async () => {
    const { m, fs } = make();
    const big = new Uint8Array(200 * 1024).map((_, i) => (i * 13) & 255);
    await fs.write('/data/Videos/clip.bin', new Blob([big]));
    assert.deepEqual(new Uint8Array(await fs.read('/data/Videos/clip.bin')), big);
    if (EDITIONS[name].append) assert.ok(m.log.filter((l) => l === 'POST /api/fs/write').length > 1, 'sent in pieces');
  });

  test(`${name}: copy, unique names, folders`, async () => {
    const { fs } = make();
    await fs.write('/data/x.txt', 'x');
    await fs.copy('/data/x.txt', '/data/Copie/x.txt');
    assert.equal(await fs.readText('/data/Copie/x.txt'), 'x');
    assert.equal(await fs.uniquePath('/data/Copie', 'x.txt'), '/data/Copie/x (2).txt');
    await fs.mkdirp('/data/a/b/c');
    assert.deepEqual((await fs.list('/data/a/b')).map((e) => e.name), ['c']);
    assert.equal((await fs.stat('/data/a/b/c')).type, 'dir');
  });
}

test('handheld: stat carries the device\'s own flags, mounts carry media_alt', async () => {
  const m = model('handheld');
  const fs = createFs({ fetchFn: m.fetchFn, caps: m.caps });
  await fs.write('/data/Music/a.mp3', 'x');
  const st = await fs.stat('/data/Music/a.mp3');
  assert.equal(st.trash, true, 'File Commander decides from this whether a delete goes to the server bin');
  assert.deepEqual(await fs.mounts(), { mounts: [{ name: 'data', writable: true }], media_alt: '/roms/media' });
  const p4 = model('p4');
  assert.deepEqual(await createFs({ fetchFn: p4.fetchFn, caps: p4.caps }).mounts(), { mounts: [] });
});

test('every edition answers a request queue sized to it', async () => {
  for (const name of Object.keys(EDITIONS)) {
    const m = model(name);
    let live = 0, peak = 0;
    const fetchFn = async (u, o) => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 2)); try { return await m.fetchFn(u, o); } finally { live--; } };
    const fs = createFs({ fetchFn, caps: m.caps });
    await Promise.all(Array.from({ length: 20 }, (_, i) => fs.read('/data/f' + i)));
    assert.ok(peak <= Math.min(8, EDITIONS[name].maxInflight), name + ': peak ' + peak);
  }
});
