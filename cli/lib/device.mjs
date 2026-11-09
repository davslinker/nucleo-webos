/* SPDX-License-Identifier: AGPL-3.0-or-later */
// A connection to one NucleoOS device: its address, its session cookie, and the core file layer bound to it.
//
// Every request of nucleo-fs.js goes through Device.fetch, which
//   • resolves the web OS's absolute routes ("/api/fs/list?…") under the device's address, base path included
//     (the cloud edition serves the OS under /nucleo/),
//   • carries the session cookie the way a paired browser does, and keeps it when the device renews it,
//   • streams uploads from disk with byte-level progress and an idle timeout instead of a total one (a 600 MB
//     file over a weak link takes what it takes; a device that stops answering is still noticed),
//   • answers /caps-fallback.json from the CLI's own table (see core.mjs).
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { fsCore, capsCore, capsFallback } from './core.mjs';
import { CliError, httpError, toCliError } from './errors.mjs';
import { VERSION } from './version.mjs';

const UA = `nucleo-cli/${VERSION} (node ${process.versions.node})`;
const COOKIE_RE = /^(__Host-)?nucleo_[a-z_]+$/;
const TMP_RE = /^\.~nfs[a-z0-9]{5}$/;
const isTmp = (p) => TMP_RE.test(String(p || '').split('/').pop());
export const IDLE_MS = 60000;            // no byte moved for this long: the device is gone

export function normalizeAddress(addr) {
  let a = String(addr == null ? '' : addr).trim();
  if (!a) throw new CliError('usage', 'no device address given');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(a)) a = 'http://' + a;
  let u;
  try { u = new URL(a); } catch { throw new CliError('usage', `not a device address: ${addr}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new CliError('usage', `only http:// and https:// devices are supported: ${addr}`);
  if (u.username || u.password) throw new CliError('usage', 'put no credentials in the address; use nucleo connect / nucleo login');
  u.search = ''; u.hash = '';
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return u.href;
}

const isBlob = (b) => typeof Blob !== 'undefined' && b instanceof Blob;
const NULL_BODY = new Set([101, 204, 205, 304]);

export class Device {
  // cookies: { name: value }; onCookies(cookies): called when the device sets or renews one (to persist it).
  constructor({ url, cookies = {}, onCookies = null, timeoutMs = 20000, signal = null } = {}) {
    this.base = normalizeAddress(url);
    this.timeoutMs = timeoutMs;
    this.cookies = { ...cookies };
    this.onCookies = onCookies;
    this.signal = signal;                // the whole run's abort (Ctrl+C)
    this.meter = null;                   // (bytes) => void while a transfer wants upload progress
    this.opSignal = null;                // the current operation's abort (MCP cancellation)
    this.trace = null;                   // (line) => void: --verbose
    this.temps = new Set();              // the core's temporary files written and not yet swapped in
    this.parked = new Map();             // temporary name → the path whose previous version was moved there
    this.restored = [];                  // paths whose previous version cleanup() put back
    this.stuck = [];                     // temporaries cleanup() could not delete (the device refused or did not answer)
    this._caps = null;
    this.fs = fsCore.createFs({ fetchFn: (u, o) => this.fetch(u, o), caps: () => this.caps(), timeoutMs });
  }

  get host() { return new URL(this.base).host; }

  resolve(route) {
    const r = String(route);
    return new URL(r.startsWith('/') ? r.slice(1) : r, this.base);
  }

  cookieHeader() {
    return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  }

  takeCookies(list) {
    let changed = false;
    for (const line of list || []) {
      const m = /^\s*([^=;\s]+)=([^;]*)/.exec(line);
      if (!m || !COOKIE_RE.test(m[1])) continue;
      const expired = /;\s*max-age=0\b/i.test(line) || m[2] === '';
      if (expired) { if (m[1] in this.cookies) { delete this.cookies[m[1]]; changed = true; } }
      else if (this.cookies[m[1]] !== m[2]) { this.cookies[m[1]] = m[2]; changed = true; }
    }
    if (changed && this.onCookies) { try { this.onCookies({ ...this.cookies }); } catch {} }
  }

  headers(extra) {
    const h = new Headers(extra || {});
    h.set('user-agent', UA);
    const c = this.cookieHeader();
    if (c) h.set('cookie', c);
    return h;
  }

  // The run's abort (Ctrl+C) and the current operation's (an MCP request the client cancelled), as one signal.
  stopSignal() {
    const s = [this.signal, this.opSignal].filter(Boolean);
    return s.length > 1 ? AbortSignal.any(s) : s[0] || null;
  }
  get stopped() { return !!((this.signal && this.signal.aborted) || (this.opSignal && this.opSignal.aborted)); }

  // Keep count of the core's temporary files (".~nfsXXXXX"). An atomic replace writes the new version to one, moves
  // the old version to another, moves the new one in, deletes the old one. A Ctrl+C can land between any two of those
  // steps and the core cannot finish them, so cleanup() does: the old version goes back where it was if its place is
  // empty, and only then are temporaries deleted. Requests are counted when SENT (one cut before its answer may
  // still have reached the device); cleanup only acts in ways that are harmless if that request never landed.
  noteSent(url, method) {
    if (method !== 'POST') return;
    const q = url.searchParams;
    if (url.pathname.endsWith('/api/fs/write') && isTmp(q.get('path'))) this.temps.add(q.get('path'));
    else if (url.pathname.endsWith('/api/fs/move') && isTmp(q.get('to'))) this.parked.set(q.get('to'), q.get('from'));
  }

  noteTemps(url, method, status) {
    if (method !== 'POST') return;
    const q = url.searchParams;
    const ok = status >= 200 && status < 300;
    if (url.pathname.endsWith('/api/fs/move')) {
      if (!ok && isTmp(q.get('to'))) this.parked.delete(q.get('to'));      // the old version never left
      if (ok) { this.temps.delete(q.get('from')); this.parked.delete(q.get('from')); }
    } else if (ok && url.pathname.endsWith('/api/fs/delete')) { this.temps.delete(q.get('path')); this.parked.delete(q.get('path')); }
  }

  // Best effort, a few seconds at most, never signalled: it runs after the run itself was stopped.
  async cleanup() {
    const parked = [...this.parked];
    const left = [...this.temps].filter((p) => !this.parked.has(p));
    this.parked.clear();
    this.temps.clear();
    if (!parked.length && !left.length) return 0;
    // the device may still be carrying out what reached it before the cut: let it finish first
    await new Promise((r) => setTimeout(r, 400));
    // this device is stopped (its requests never settle): a short-lived twin with the same session does the work
    const d = new Device({ url: this.base, timeoutMs: 4000 });
    d.cookies = this.cookies;
    d._caps = this._caps;
    const post = (route) => fetch(d.resolve(route), { method: 'POST', headers: d.headers(), signal: AbortSignal.timeout(4000), redirect: 'manual' })
      .then((r) => { r.arrayBuffer().catch(() => {}); return r; });
    const where = (p) => d.fs.stat(p).catch(() => undefined);      // entry, null (not there), undefined (unknown)
    for (const [tmp, orig] of parked) {
      // The previous version of <orig> was moved to <tmp>. Its place empty: put it back. Its place taken by the new
      // version: it is the spare copy, delete it. Unknown: leave it, it may be the only copy there is.
      try {
        if (!(await where(tmp))) continue;
        const at = await where(orig);
        if (at === null) {
          const r = await post('/api/fs/move?from=' + encodeURIComponent(tmp) + '&to=' + encodeURIComponent(orig));
          if (r.ok) this.restored.push(orig);
        } else if (at) left.push(tmp);
      } catch {}
    }
    // Counted only when the device confirms: a refused delete (a protected folder) leaves the file, and says so.
    let removed = 0;
    for (const p of left) {
      try {
        const r = await post('/api/fs/delete?path=' + encodeURIComponent(p));
        if (r.ok) removed++;
        else if (r.status !== 404) this.stuck.push(p);
      } catch { this.stuck.push(p); }
    }
    return removed;
  }

  log(method, url, status, t0, extra = '') {
    if (!this.trace) return;
    const u = new URL(url);
    let route = u.pathname + (u.search ? decodeURIComponent(u.search) : '');
    if (route.length > 140) route = route.slice(0, 139) + '…';
    this.trace(`${method.padEnd(4)} ${route} → ${status} ${Date.now() - t0}ms${extra}`);
  }

  // The same device for one operation that can be cancelled on its own (an MCP request): it shares the session and
  // what the device can do, and once its signal fires every request it makes stays pending — so the core's retry
  // loop for an upload that was cancelled stops right there instead of carrying on in the background.
  fork(opSignal) {
    const d = new Device({ url: this.base, cookies: {}, onCookies: this.onCookies, timeoutMs: this.timeoutMs, signal: this.signal });
    d.cookies = this.cookies;                                    // one jar: a renewed cookie reaches both
    d._caps = this._caps;
    d.trace = this.trace;
    d.alias = this.alias;
    d.opSignal = opSignal;
    return d;
  }

  // fetch() as nucleo-fs.js and nucleo-caps.js expect it, aimed at this device.
  async fetch(route, opts = {}) {
    // Stopped (Ctrl+C, a cancelled request): nothing new goes out. The promise never settles, on purpose — the core
    // would answer a failure with a retry after a pause, again and again; a pending promise holds no timer, so the
    // abandoned work simply ends and the process can exit.
    if (this.stopped) return new Promise(() => {});
    if (route === '/caps-fallback.json') {
      return new Response(JSON.stringify(capsFallback), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const url = this.resolve(route);
    const method = String(opts.method || 'GET').toUpperCase();
    const headers = this.headers(opts.headers);
    if (method === 'POST' && isBlob(opts.body)) return this.postBlob(url, opts.body, headers);
    const signals = [opts.signal, this.signal, this.opSignal].filter(Boolean);
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    const t0 = Date.now();
    this.noteSent(url, method);
    let r;
    try {
      r = await fetch(url, { method, headers, body: opts.body, signal, redirect: 'manual' });
    } catch (e) {
      this.log(method, url, 'ERR', t0, ` (${(e && e.cause && e.cause.code) || (e && e.name) || 'error'})`);
      if (this.stopped) throw new CliError('cancelled', 'interrupted');
      throw e;
    }
    this.log(method, url, r.status, t0);
    if (r.status >= 300 && r.status < 400) {
      // A device never redirects its API; a proxy or captive portal in the way does. Say so instead of a parse error.
      throw new CliError('failed', `${this.host} redirected the request (HTTP ${r.status}${r.headers.get('location') ? ` to ${r.headers.get('location')}` : ''})`, { status: r.status, hint: r.headers.get('location') ? `connect to the address it points to, e.g. nucleo connect ${new URL(r.headers.get('location'), url).origin}` : 'check the address' });
    }
    this.takeCookies(r.headers.getSetCookie ? r.headers.getSetCookie() : []);
    this.noteTemps(url, method, r.status);
    return r;
  }

  // POST a Blob streamed from disk with an exact Content-Length (the ESP32 servers do not take chunked bodies).
  postBlob(url, blob, headers) {
    if (this.stopped) return new Promise(() => {});
    const t0 = Date.now();
    return new Promise((resolve, reject) => {
      const h = Object.fromEntries(headers);
      h['content-length'] = String(blob.size);
      h['content-type'] = 'application/octet-stream';
      const mod = url.protocol === 'https:' ? https : http;
      let settled = false;
      const stop = this.stopSignal();
      const done = (fn, v) => {
        if (settled) return;
        settled = true;
        if (stop) stop.removeEventListener('abort', onAbort);
        fn(v);
      };
      const onAbort = () => req.destroy(new CliError('cancelled', 'interrupted'));
      const req = mod.request(url, { method: 'POST', headers: h }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', (e) => done(reject, e));
        res.on('end', () => {
          const sc = res.headers['set-cookie'];
          this.takeCookies(Array.isArray(sc) ? sc : sc ? [sc] : []);
          const hdrs = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (v != null && k !== 'set-cookie') hdrs.set(k, Array.isArray(v) ? v.join(', ') : String(v));
          const status = res.statusCode >= 200 && res.statusCode <= 599 ? res.statusCode : 502;
          this.log('POST', url, status, t0, ` (${blob.size} B)`);
          this.noteTemps(url, 'POST', status);
          done(resolve, new Response(NULL_BODY.has(status) ? null : Buffer.concat(chunks), { status, statusText: res.statusMessage || '', headers: hdrs }));
        });
      });
      req.setTimeout(IDLE_MS, () => req.destroy(new Error('the device stopped answering')));
      req.on('error', (e) => { this.log('POST', url, 'ERR', t0); done(reject, this.stopped ? new CliError('cancelled', 'interrupted') : e); });
      if (stop) {
        if (stop.aborted) { onAbort(); return; }
        stop.addEventListener('abort', onAbort, { once: true });
      }
      // A write to a temporary name is in flight: count it before the answer, so a Ctrl+C mid-body still cleans it.
      this.noteSent(url, 'POST');
      const src = Readable.fromWeb(blob.stream());
      src.on('data', (c) => { if (this.meter) this.meter(c.length); });
      src.on('error', (e) => req.destroy(e));
      src.pipe(req);
    });
  }

  // What this device can do (contract/api.yaml): GET /api/system/caps, else the fallback table for its version.
  async caps() {
    if (this._caps) return this._caps;
    const c = await capsCore.resolveCaps({ fetchFn: (u, o) => this.fetch(u, o) });
    if (c.source !== 'none') this._caps = c;
    return c;
  }

  async getJSON(route, what) {
    let r;
    try { r = await this.fetch(route, { signal: AbortSignal.timeout(10000) }); } catch (e) { throw toCliError(e); }
    if (!r.ok) throw await httpError(r, what || route);
    try { return await r.json(); } catch { throw new CliError('failed', `${what || route}: the device answered something that is not JSON`); }
  }

  async postJSON(route, body, timeoutMs = 15000) {
    try {
      return await this.fetch(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) { throw toCliError(e); }
  }

  // Public: who is this?
  async status() {
    const s = await this.getJSON('/api/status', 'device status');
    if (!s || s.os !== 'NucleoOS') throw new CliError('failed', `${this.host} answers, but it is not a NucleoOS device`);
    return s;
  }

  // Who is this, even on a backend that serves /api/system/caps but no /api/status (a minimal one).
  async identify() {
    try { return await this.status(); } catch (e) {
      if (e.code !== 'not-found') throw e;
      const c = await this.caps();
      if (c.source !== 'device') throw new CliError('failed', `${this.host} answers, but it is not a NucleoOS device`);
      return { os: 'NucleoOS', version: c.version || null, storage: {} };
    }
  }

  // Public: is this client allowed in, and how does it get in (PIN, account, open)?
  async authStatus() {
    let r;
    try { r = await this.fetch('/api/auth/status', { signal: AbortSignal.timeout(10000) }); } catch (e) { throw toCliError(e); }
    if (r.status === 404) return { paired: true, method: 'open' };              // a backend without pairing at all
    if (!r.ok) throw await httpError(r, 'pairing status');
    const a = await r.json().catch(() => ({}));
    const method = a.multi || a.auth === 'account' ? 'account' : (a.required === false || a.auth === 'open') ? 'open' : 'pin';
    return { ...a, paired: a.paired !== false, method };
  }

  // PIN pairing (POST /api/pair): the 6 digits shown on the device's own screen.
  async pair(pin) {
    const p = String(pin == null ? '' : pin).trim();
    if (!/^\d{4,8}$/.test(p)) throw new CliError('usage', 'the PIN is the number shown on the device screen (6 digits)');
    const r = await this.postJSON('/api/pair', { pin: p });
    if (r.ok) {
      if (!Object.keys(this.cookies).length) throw new CliError('failed', 'the device accepted the PIN but sent no session');
      return true;
    }
    const j = await r.json().catch(() => ({}));
    if (r.status === 429 || j.locked) throw new CliError('locked', 'too many wrong PINs: the device is not accepting new pairings for a while', { status: r.status, hint: 'wait a minute (the pause doubles after every 5 misses), then retry' });
    if (r.status === 401) throw new CliError('auth', 'wrong PIN', { status: 401, hint: 'read it again on the device screen (Settings > Connection shows it)' });
    if (r.status === 409) throw new CliError('auth', 'this device uses accounts, not a PIN', { status: 409, hint: 'sign in with: nucleo login <address> --user <name>' });
    throw await httpError(r, 'pairing');
  }

  // Account sign-in (capability users.multi).
  async login(user, password) {
    const r = await this.postJSON('/api/auth/login', { user, password, remember: true });
    if (r.ok) return (await r.json().catch(() => ({}))).user || null;
    const j = await r.json().catch(() => ({}));
    const e = j && j.error;
    if (e === 'bad_credentials') throw new CliError('auth', 'wrong name or password', { status: r.status });
    if (e === 'locked') throw new CliError('locked', `too many attempts: retry in ${j.retry_after || 'a few'} seconds`, { status: r.status });
    if (e === 'disabled') throw new CliError('auth', 'this account is disabled', { status: r.status });
    if (e === 'active_limit') throw new CliError('auth', 'too many people are signed in on this device right now', { status: r.status });
    if (e === 'not_set_up') throw new CliError('auth', 'this device has no administrator yet: finish its setup in a browser first', { status: r.status });
    throw await httpError(r, 'sign-in');
  }

  async logout() {
    const r = await this.postJSON('/api/auth/logout', {});
    return r.ok;
  }

  // Free/total bytes and the device's own storage description.
  async storage() {
    const s = await this.status();
    const st = s.storage || {};
    const free = Number(st.free_bytes), total = Number(st.total_bytes);
    return { free: Number.isFinite(free) ? free : null, total: Number.isFinite(total) && total > 0 ? total : null, raw: st };
  }
}
