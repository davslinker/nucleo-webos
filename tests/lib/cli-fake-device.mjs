/* SPDX-License-Identifier: AGPL-3.0-or-later */
// A NucleoOS device over real HTTP, in memory, for the CLI and MCP tests. Two dialects of /api/fs:
//   cardputer  PIN pairing (cookie), no /api/system/caps (the CLI must use the release table), move refuses an
//              existing target, resumable appends (fs.append), mkdir single level, protected /system/core
//   p4         open (no pairing), serves /api/system/caps, move replaces the target, no append
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

// Names fold case as on a FAT card; caseSensitive: true makes a device whose storage tells "a" and "A" apart.
// writeDelayMs / moveDelayMs: each /api/fs/write or /api/fs/move waits this long before answering (to stop an upload
// halfway, or an atomic replace between its two moves, in a test).
// protectSystem: the Cardputer firmware's rule — every move or delete under /system is refused (403) except in its
// state folder /system/config; a write there is let through.
export async function fakeDevice({ dialect = 'cardputer', pin = '123456', free = 1e9, writeDelayMs = 0, moveDelayMs = 0, caseSensitive = false, protectSystem = false } = {}) {
  const files = new Map();                       // path -> Buffer
  const dirs = new Set(['/', '/data', '/system', '/system/config', '/system/core']);
  files.set('/system/core/kernel.bin', Buffer.from('core'));
  const tokens = new Set();
  const lies = new Map();                        // path -> the size the device CLAIMS (a misbehaving device, in tests)
  const quirks = { ignoreRange: false };         // a device that answers a Range with the whole file (tests)
  const log = [];
  const parent = (p) => p.replace(/\/[^/]*$/, '') || '/';
  const plain = (p) => '/' + String(p || '').split('/').filter((s) => s && s !== '.').join('/');
  // a FAT card (both dialects, unless caseSensitive: storage like ext4 on a Linux device): a name in another case IS
  // the existing file or folder, its own spelling kept
  const norm = (p) => {
    const n = plain(p);
    if (caseSensitive) return n;
    let cur = '';
    for (const seg of n.split('/').filter(Boolean)) {
      const want = (cur + '/' + seg).toLowerCase();
      const hit = [...dirs, ...files.keys()].find((k) => k.toLowerCase() === want);
      cur = hit || cur + '/' + seg;
    }
    return cur || '/';
  };
  const isProtected = (p) => p === '/system/core' || p.startsWith('/system/core/') ||
    (protectSystem && p.startsWith('/system/') && p !== '/system/config' && !p.startsWith('/system/config/'));

  const server = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://d');
    const q = u.searchParams;
    const body = await new Promise((ok) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); });
    log.push(`${req.method} ${u.pathname}${u.search}${req.headers.range ? ` range=${req.headers.range}` : ''}`);
    if (writeDelayMs && u.pathname === '/api/fs/write') await new Promise((ok) => setTimeout(ok, writeDelayMs));
    if (moveDelayMs && u.pathname === '/api/fs/move') await new Promise((ok) => setTimeout(ok, moveDelayMs));
    const send = (status, data = '', type = 'application/json', headers = {}) => {
      res.writeHead(status, { 'content-type': type, ...headers });
      res.end(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
    };
    const cookie = /nucleo_session=([0-9a-f]+)/.exec(req.headers.cookie || '');
    const authed = dialect !== 'cardputer' || (cookie && tokens.has(cookie[1]));
    switch (u.pathname) {
      case '/api/status':
        return send(200, dialect === 'cardputer'
          ? { os: 'NucleoOS', version: '0.8.5', ota: { running: false }, storage: { free_bytes: free, total_bytes: 2e9 } }
          : { os: 'NucleoOS', version: '1.2.0', ota: { active: false }, storage: { free_bytes: free, total_bytes: 2e9 } });
      case '/api/system/caps':
        if (dialect === 'cardputer') return send(404, 'not found', 'text/plain');
        return send(200, { api: 1, edition: 'p4', version: '1.2.0', caps: ['fs.stat'], limits: { max_inflight: 2 } });
      case '/api/auth/status':
        return send(200, dialect === 'cardputer' ? { required: true, paired: !!authed, sessions: tokens.size } : { required: false, paired: true });
      case '/api/pair': {
        let p = '';
        try { p = String(JSON.parse(body.toString()).pin); } catch {}
        if (p !== pin) return send(401, { error: 'bad pin', locked: false });
        const t = randomBytes(24).toString('hex');
        tokens.add(t);
        return send(200, { ok: true }, 'application/json', { 'set-cookie': `nucleo_session=${t}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax` });
      }
    }
    if (u.pathname.startsWith('/api/fs/')) {
      if (!authed) return send(401, { error: 'unpaired' });
      const p = q.get('path') != null ? norm(q.get('path')) : null;
      switch (u.pathname) {
        case '/api/fs/list': {
          if (!dirs.has(p)) return send(404, 'no dir', 'text/plain');
          const entries = [];
          for (const d of dirs) if (d !== p && parent(d) === p) entries.push({ name: d.split('/').pop(), type: 'dir', size: 0, ...(isProtected(d) ? { protected: true } : {}) });
          for (const [f, b] of files) if (parent(f) === p) entries.push({ name: f.split('/').pop(), type: 'file', size: lies.has(f) ? lies.get(f) : b.length, ...(isProtected(f) ? { protected: true } : {}) });
          return send(200, { entries });
        }
        case '/api/fs/stat': {
          if (dialect === 'cardputer') return send(404, 'not found', 'text/plain');
          if (dirs.has(p)) return send(200, { ok: true, exists: true, type: 'dir', size: 0 });
          if (files.has(p)) return send(200, { ok: true, exists: true, type: 'file', size: lies.has(p) ? lies.get(p) : files.get(p).length });
          return send(404, { ok: false, exists: false });
        }
        case '/api/fs/read': {
          const b = files.get(p);
          if (!b) return send(404, 'no file', 'text/plain');
          const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
          if (m && !quirks.ignoreRange) {
            const s = Number(m[1]), e = m[2] ? Math.min(Number(m[2]), b.length - 1) : b.length - 1;
            if (s >= b.length) return send(416, '', 'text/plain', { 'content-range': `bytes */${b.length}` });
            return send(206, b.subarray(s, e + 1), 'application/octet-stream', { 'content-range': `bytes ${s}-${e}/${b.length}` });
          }
          return send(200, b, 'application/octet-stream');
        }
        case '/api/fs/write': {
          if (!dirs.has(parent(p))) return send(500, 'open', 'text/plain');
          if (body.length > free) return send(500, 'not enough free space on SD', 'text/plain');
          if (dialect === 'cardputer' && q.get('append') === '1') {
            const cur = files.get(p) || Buffer.alloc(0);
            if (q.has('at') && Number(q.get('at')) !== cur.length) return send(409, { ok: false, size: cur.length });
            files.set(p, Buffer.concat([cur, body]));
            return send(200, { ok: true, size: cur.length + body.length });
          }
          files.set(p, body);
          return send(200, { ok: true, bytes: body.length });
        }
        case '/api/fs/mkdir':
          if (!dirs.has(parent(p))) return send(500, 'mkdir', 'text/plain');
          dirs.add(p);
          return send(200, { ok: true });
        case '/api/fs/delete': {
          if (isProtected(p)) return send(403, 'protected system file', 'text/plain');
          if (files.delete(p)) return send(200, { ok: true });
          if (dirs.has(p)) {
            if ([...dirs, ...files.keys()].some((x) => x !== p && parent(x) === p)) return send(404, 'no entry', 'text/plain');
            dirs.delete(p); return send(200, { ok: true });
          }
          return send(404, 'no entry', 'text/plain');
        }
        case '/api/fs/move': {
          const from = norm(q.get('from')), to = norm(q.get('to'));
          if (isProtected(from) || isProtected(to)) return send(403, 'protected system file', 'text/plain');
          if (!files.has(from) && !dirs.has(from)) return send(500, 'rename', 'text/plain');
          if (files.has(to) || dirs.has(to)) {
            if (dialect === 'cardputer' && q.get('overwrite') !== '1') return send(400, 'destination exists', 'text/plain');
            files.delete(to);
          }
          if (!dirs.has(parent(to))) dirs.add(parent(to));
          if (files.has(from)) { files.set(to, files.get(from)); files.delete(from); }
          else {
            for (const d of [...dirs]) if (d === from || d.startsWith(from + '/')) { dirs.delete(d); dirs.add(to + d.slice(from.length)); }
            for (const [f, b] of [...files]) if (f.startsWith(from + '/')) { files.delete(f); files.set(to + f.slice(from.length), b); }
          }
          return send(200, { ok: true });
        }
      }
    }
    return send(404, 'not found', 'text/plain');
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}`;
  // A Recycle Bin index with n items (the format nucleo-fs.js writes), their files in /system/.trash.
  const fillTrash = (n) => {
    dirs.add('/system/.trash');
    const items = [];
    for (let i = 0; i < n; i++) {
      const trash = `/system/.trash/${1000 + i}_1_old${i}.txt`;
      files.set(trash, Buffer.from('old ' + i));
      items.push({ orig: `/data/old${i}.txt`, trash, name: `old${i}.txt`, ts: 1000 + i });
    }
    files.set('/system/config/trash.json', Buffer.from(JSON.stringify({ items })));
  };
  return { url, files, dirs, tokens, log, lies, quirks, fillTrash, close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); }) };
}
