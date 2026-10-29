/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Faithful models of each edition's /api/fs (sources cited in tests/editions.test.mjs), shared by every test that
// must hold on all of them: the core file layer, the ZIP layer, whatever comes next.
import { normPath } from '../../shell/nucleo-fs.js';

export const EDITIONS = {
  cardputer: { listMissing: 404, maxPath: 199, moveExisting: 400, mkdirParents: false, writeParents: false, append: true,
    full: () => ({ status: 500, body: 'not enough free space on SD' }), maxInflight: 2 },
  p4: { listMissing: 200, maxPath: 255, moveExisting: 500, mkdirParents: true, writeParents: true, append: false,
    full: () => ({ status: 500, body: 'write failed' }), unlinkOnFail: true, maxInflight: 4 },
  handheld: { listMissing: 404, maxPath: 4096, moveExisting: 400, mkdirParents: true, writeParents: false, append: false,
    full: () => ({ status: 507, body: 'no space' }), stat: true, mounts: true, maxInflight: 8 },
  web: { listMissing: 404, maxPath: 4096, moveExisting: 400, mkdirParents: true, writeParents: true, append: false,
    full: () => ({ status: 507, body: 'quota' }), maxInflight: 16 },
};

export function model(name, { free = 1e9, cutWrite = null, statusSaysSpace = true } = {}) {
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
