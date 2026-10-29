/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The REAL core modules (shell/nucleo-fs.js, shell/nucleo-shell.js) for host tests that run an app's inline
// script in node:vm. Those harnesses strip `import` lines (a vm script is not a module); since every system app
// reaches the disk through `fs` and the OS through `os`, stripping them left both undefined. Instead:
//
//   code = wireCore(code);                        // imports of the core → the sandbox's bound copies
//   bindCore(sandbox);                            // createFs(sandbox fetch, no caps) + createOs(sandbox window)
//   vm.runInContext(code, vm.createContext(sandbox));
//
// so an app under test sends exactly the requests and shell messages it sends on a device.
// fakeDisk() is a small /api/fs device for the fakes: the core's writes are atomic (temporary file, listing,
// move), so a fake has to answer listings and moves the way a device does.
import { createFs } from '../../../shell/nucleo-fs.js';
import { createOs } from '../../../shell/nucleo-shell.js';

const MOD = { fs: 'fs', shell: 'os' };

// `import fs from '/nucleo-fs.js'` → `const fs = __nucleoCore.fs;` (the app's own local name is kept), and
// `import('/nucleo-shell.js')` → a promise of `{ default: __nucleoCore.os }`. Run it BEFORE a harness strips
// the remaining import lines.
export function wireCore(code) {
  return code
    .replace(/^([ \t]*)import\s+([A-Za-z_$][\w$]*)\s+from\s+(['"])\/nucleo-(fs|shell)\.js\3\s*;?/gm,
      (_, ind, name, _q, mod) => `${ind}const ${name} = __nucleoCore.${MOD[mod]};`)
    .replace(/\bimport\(\s*(['"])\/nucleo-(fs|shell)\.js\1\s*\)/g,
      (_, _q, mod) => `Promise.resolve({ default: __nucleoCore.${MOD[mod]} })`);
}

// The capability answer of a device that says nothing: the core's plainest behaviour, no fs.append/fs.stat.
export const NO_CAPS = async () => ({ caps: [], limits: {} });

// Binds the core to the sandbox's fakes and puts it where wireCore's code looks for it (sandbox.__nucleoCore).
// win: the window the app sees (its parent/top is the fake that records postMessage); fetch: defaults to
// whatever sandbox.fetch is at call time, so a test may swap it later.
// renewFs(): a fresh core file layer behind the same `fs` the app holds, as after a page load — for a harness
// that wipes its fake card between tests (the core remembers the folders it made, per page).
export function bindCore(sandbox, { win = sandbox.window, fetch, caps = NO_CAPS } = {}) {
  const fetchFn = fetch || ((...a) => sandbox.fetch(...a));
  const listeners = new Set();
  const make = () => createFs({ fetchFn, caps, onChange: (p) => { for (const fn of listeners) { try { fn(p); } catch {} } } });
  let cur = make();
  const fs = {};
  for (const k of Object.keys(cur)) fs[k] = typeof cur[k] === 'function' && k !== 'FsError' ? (...a) => cur[k](...a) : cur[k];
  fs.onChange = (fn) => { if (typeof fn === 'function') listeners.add(fn); return () => listeners.delete(fn); };
  const renewFs = () => { cur = make(); };
  const os = createOs({
    window: win,
    location: win.location || sandbox.location || {},
    document: sandbox.document,
    fetch: fetchFn,
    setTimeout: (fn, ms) => (sandbox.setTimeout || setTimeout)(fn, ms),
    getComputedStyle: win.getComputedStyle || sandbox.getComputedStyle || (() => ({ getPropertyValue: () => '' })),
    requestAnimationFrame: sandbox.requestAnimationFrame || ((fn) => setTimeout(fn, 0)),
    matchMedia: win.matchMedia || sandbox.matchMedia || (() => ({ matches: false })),
    navigator: sandbox.navigator || {},
  });
  sandbox.__nucleoCore = { fs, os };
  return { fs, os, renewFs };
}

// ── a tiny device for the fakes ──
const TMP_RE = /^\.~nfs[a-z0-9]{5}$/;
const isTmp = (p) => TMP_RE.test(p.split('/').pop());
const parentOf = (p) => p.replace(/\/[^/]*$/, '') || '/';
const dec = new TextDecoder();
function answer(status, body = '') {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return {
    ok: status >= 200 && status < 300, status,
    text: async () => dec.decode(bytes),
    json: async () => JSON.parse(dec.decode(bytes)),
    arrayBuffer: async () => bytes.slice().buffer,
  };
}
async function bodyBytes(body) {
  if (body == null) return new Uint8Array(0);
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (typeof body.arrayBuffer === 'function') return new Uint8Array(await body.arrayBuffer());
  return new TextEncoder().encode(String(body));
}

// fakeDisk({ '/data/a.txt': 'text' }, { other }) → { fetch, text(path), files, replaced, requests }
//   replaced: every user-visible file that received new content, in order (a write straight to it, or the
//   core's temporary file taking its name) — the core's own temporary names never appear.
//   other(url, opts): answers any non-/api/fs request (default: 404).
export function fakeDisk(initial = {}, { other } = {}) {
  const files = new Map(Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? new TextEncoder().encode(v) : v]));
  const dirs = new Set(['/', '/data']);
  for (const p of files.keys()) for (let d = parentOf(p); d !== '/'; d = parentOf(d)) dirs.add(d);
  const replaced = [];
  const requests = [];
  async function fetch(url, opts = {}) {
    const u = new URL(String(url), 'http://device');
    const method = (opts.method || 'GET').toUpperCase();
    requests.push({ url: String(url), method });
    const p = u.searchParams.get('path');
    switch (u.pathname) {
      case '/api/fs/read':
        return files.has(p) ? answer(200, files.get(p)) : answer(404, 'not found');
      case '/api/fs/write': {
        const bytes = await bodyBytes(opts.body);
        files.set(p, bytes);
        if (!isTmp(p)) replaced.push(p);
        return answer(200, '{"ok":true}');
      }
      case '/api/fs/list': {
        if (!dirs.has(p)) return answer(404, 'no dir');
        const kids = new Map();
        for (const [f, b] of files) if (parentOf(f) === p) kids.set(f.split('/').pop(), { name: f.split('/').pop(), type: 'file', size: b.byteLength });
        for (const d of dirs) if (d !== p && parentOf(d) === p) kids.set(d.split('/').pop(), { name: d.split('/').pop(), type: 'dir', size: 0 });
        return answer(200, JSON.stringify({ entries: [...kids.values()] }));
      }
      case '/api/fs/mkdir':
        dirs.add(p);
        return answer(200, '{"ok":true}');
      case '/api/fs/move': {
        const from = u.searchParams.get('from'), to = u.searchParams.get('to');
        if (!files.has(from)) return answer(404, 'not found');
        if (files.has(to)) return answer(409, 'exists');           // the strictest dialect (the Cardputer's)
        files.set(to, files.get(from)); files.delete(from);
        if (!isTmp(to)) replaced.push(to);
        return answer(200, '{"ok":true}');
      }
      case '/api/fs/delete':
        if (!files.delete(p)) return dirs.delete(p) ? answer(200, '{"ok":true}') : answer(404, 'not found');
        return answer(200, '{"ok":true}');
      default:
        return other ? other(String(url), opts) : answer(404, 'not found');
    }
  }
  const text = (p) => (files.has(p) ? dec.decode(files.get(p)) : null);
  return { fetch, text, files, dirs, replaced, requests };
}

// Waits (on real timers) until cond() holds: the core's atomic write is a chain of requests, not one tick.
export async function until(cond, what = 'condition', ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await new Promise((r) => setTimeout(r, 5));
  }
}
