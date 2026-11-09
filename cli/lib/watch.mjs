/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Live file changes from the device's event stream (/ws, the same one the shell listens to): every fs.changed the
// device publishes, filtered to one folder. Reconnects with a growing pause and resumes from the last event seen
// ("since"), so nothing in between is lost while the device keeps it in its ring.
//
// The socket is opened WITHOUT ?shell=1: that marker is the browser shell's, and it makes the device hand its
// screen over to the browser. A watcher only listens.
import { CliError } from './errors.mjs';
import { normPath, within } from './ops.mjs';

// The ESP32 editions publish absolute paths of their own filesystem ("/sd/data/x"): back to the API's namespace.
export function apiPath(p) {
  const s = normPath(String(p || ''));
  const m = /^\/(sd|sdcard)(\/.*)?$/.exec(s);
  return m ? (m[2] || '/') : s;
}

// Does the event stream answer? Resolves to the milliseconds its first message took, or throws.
export function probeEvents(dev, ms = 4000) {
  if (typeof WebSocket !== 'function') return Promise.reject(new CliError('unsupported', 'needs Node.js 22 or newer'));
  const url = dev.resolve('/ws');
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    let ws;
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new CliError('offline', `no answer in ${ms / 1000}s`)); }, ms);
    try { ws = new WebSocket(url, { headers: dev.headers() }); } catch (e) { clearTimeout(timer); return reject(new CliError('failed', e.message)); }
    ws.onopen = () => ws.send(JSON.stringify({ op: 'subscribe', since: 0 }));
    ws.onmessage = () => { clearTimeout(timer); try { ws.close(); } catch {} resolve(Date.now() - t0); };
    ws.onclose = () => { clearTimeout(timer); reject(new CliError('failed', 'the device closed the event stream')); };
    ws.onerror = () => {};
  });
}

export function watch(dev, root, onEvent, { signal, onState = () => {} } = {}) {
  if (typeof WebSocket !== 'function') throw new CliError('unsupported', 'watch needs Node.js 22 or newer (it uses the built-in WebSocket)');
  const url = dev.resolve('/ws');
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  let last = null, backoff = 1000, ws = null, stopped = false, fails = 0;
  return new Promise((resolve, reject) => {
    const stop = () => { stopped = true; try { ws && ws.close(); } catch {} resolve(); };
    if (signal) { if (signal.aborted) return stop(); signal.addEventListener('abort', stop, { once: true }); }
    const handle = (ev, replay) => {
      if (!ev || typeof ev.t !== 'string') return;
      if (Number.isInteger(ev.seq)) { if (last != null && ev.seq <= last) return; last = ev.seq; }
      if (replay || ev.t !== 'fs.changed') return;
      const path = ev.d && typeof ev.d.path === 'string' ? apiPath(ev.d.path) : null;
      if (path && !within(path, root)) return;
      if (path && /\/\.~nfs[a-z0-9]{5}$/.test(path)) return;      // the core's own temporaries during an atomic save
      onEvent({ op: (ev.d && ev.d.op) || 'change', path, seq: ev.seq ?? null, time: new Date().toISOString() });
    };
    const connect = () => {
      if (stopped) return;
      onState(last == null ? 'connecting' : 'reconnecting');
      // Node's WebSocket (undici) takes request headers: the session cookie, as the browser would send it.
      try { ws = new WebSocket(url, { headers: dev.headers() }); }
      catch (e) { return reject(new CliError('failed', `cannot open the event stream: ${e.message}`)); }
      let opened = false;
      ws.onopen = () => { opened = true; fails = 0; backoff = 1000; onState('live'); ws.send(JSON.stringify({ op: 'subscribe', since: last ?? 0 })); };
      ws.onmessage = (m) => {
        let msg; try { msg = JSON.parse(typeof m.data === 'string' ? m.data : Buffer.from(m.data).toString('utf8')); } catch { return; }
        if (msg && msg.op === 'sync') {
          const first = last == null;
          for (const ev of msg.events || []) handle(ev, first);   // the first sync is history: only its last seq matters
          if (first && last == null) last = 0;
        } else handle(msg, false);
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        if (stopped) return;
        if (!opened && ++fails >= 3 && last == null) {
          return reject(new CliError('failed', 'the device refused its event stream', { hint: 'check the pairing with: nucleo status' }));
        }
        onState('offline');
        setTimeout(connect, backoff);
        backoff = Math.min(30000, backoff * 2);
      };
    };
    connect();
  });
}
