/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Arcade pulls the core and the ROM through fetchBlob (apps/arcade/www/player.html). The firmware's circuit
// breaker (nucleo_webfs) answers 503 to a read of a file over 512 KB while contiguous memory is low, and never
// gates a ranged read of 4096 bytes or less: after repeated 503s the transfer goes on in 4096-byte windows.
// Here a fake device with that rule serves a file; the real functions are cut out of the page and run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const page = readFileSync(join(import.meta.dirname, '..', 'apps', 'arcade', 'www', 'player.html'), 'utf8');
const from = page.indexOf('const WINDOW = 4096');
const to = page.indexOf('// Returns null when nothing needs doing');
assert.ok(from > 0 && to > from, 'the transfer code is where the test expects it');
const code = page.slice(from, to);

const SIZE = 1_000_000;
const file = Uint8Array.from({ length: SIZE }, (_, i) => (i * 31 + 7) & 255);

// A device under memory pressure: whole-file and large-range reads of a big file get 503, windows of 4096 or less pass.
function device({ ignoreRange = false, dropEvery = 0, healthy = false } = {}) {
  const log = { whole: 0, windows: 0, busy: 0 };
  let n = 0;
  const reply = (status, body, headers = {}) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: (k) => headers[k] ?? headers[k.toLowerCase()] ?? null },
    body: null, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  });
  const fetch = async (url, opt = {}) => {
    const m = /bytes=(\d+)-(\d+)/.exec((opt.headers || {}).Range || '');
    if (m && !ignoreRange) {
      const a = +m[1], b = Math.min(+m[2], SIZE - 1);
      if (b - a + 1 > 4096 && !healthy) { log.busy++; return reply(503, new Uint8Array(0), { 'Retry-After': '0' }); }
      if (dropEvery && ++n % dropEvery === 0) throw new Error('reset');
      log.windows++;
      return reply(206, file.slice(a, b + 1), { 'Content-Range': `bytes ${a}-${b}/${SIZE}` });
    }
    if (!healthy) { log.busy++; return reply(503, new Uint8Array(0), { 'Retry-After': '0' }); }
    log.whole++;
    return reply(200, file, { 'content-length': String(SIZE) });
  };
  return { fetch, log };
}

function load(dev) {
  const msgs = [];
  const ctx = vm.createContext({ pauses: 0,
    fetch: dev.fetch, Uint8Array, ArrayBuffer, Date, Math, parseInt, Promise, Error, RegExp,
    setTimeout: (f, ms) => { if (ms === 20) ctx.pauses++; f(); return 0; },           // no real waiting in a test
    CORE_TRIES: 6, q: new URLSearchParams(''),
    t: (k, v) => k + (v ? JSON.stringify(v) : ''),
    say: (a, b) => msgs.push([a, b]), prog: () => {},
  });
  vm.runInContext(code + '\nthis.fetchBlob = fetchBlob;', ctx);
  return { fetchBlob: ctx.fetchBlob, msgs, ctx };
}

test('a healthy device is read in one request, as before', async () => {
  const dev = device({ healthy: true }); const { fetchBlob } = load(dev);
  const got = await fetchBlob('/core', 'core', () => true);
  assert.equal(got.data.byteLength, SIZE);
  assert.deepEqual(dev.log, { whole: 1, windows: 0, busy: 0 });
});

test('a device that keeps answering 503 is read in 4096-byte windows, byte for byte', async () => {
  const dev = device(); const { fetchBlob, msgs } = load(dev);
  const got = await fetchBlob('/core', 'core', (b) => b.byteLength === SIZE);
  assert.ok(!got.error, got.error);
  assert.deepEqual([...new Uint8Array(got.data)], [...file]);
  assert.equal(dev.log.windows, Math.ceil(SIZE / 4096));
  assert.ok(msgs.some(([a]) => a === 'p_chunked'), 'the person is told the transfer goes in small pieces');
});

test('a window that drops is asked again from where it stopped, not from the start', async () => {
  const dev = device({ dropEvery: 7 }); const { fetchBlob } = load(dev);
  const got = await fetchBlob('/core', 'core', () => true);
  assert.ok(!got.error, got.error);
  assert.deepEqual([...new Uint8Array(got.data)], [...file]);
  assert.ok(dev.log.windows <= Math.ceil(SIZE / 4096) + 1, 'no window is fetched twice');
});

test('damaged content is still refused after a windowed transfer', async () => {
  const dev = device(); const { fetchBlob } = load(dev);
  const got = await fetchBlob('/core', 'core', () => 'not a core');
  assert.equal(got.error, 'not a core');
});

test('a device that ignores Range and keeps saying 503 ends in the low-memory message, not a hang', async () => {
  const dev = device({ ignoreRange: true }); const { fetchBlob } = load(dev);
  const got = await fetchBlob('/core', 'core', () => true);
  assert.equal(got.error, 'p_low_mem');
});

test('a ROM is read in windows from its first request, with a rest between them, never as one stream', async () => {
  const dev = device({ healthy: true }); const { fetchBlob, ctx } = load(dev);
  const got = await fetchBlob('/rom', 'rom', () => true, { windows: 16384, pause: 20 });
  assert.ok(!got.error, got.error);
  assert.deepEqual([...new Uint8Array(got.data)], [...file]);
  assert.equal(dev.log.whole, 0, 'no whole-file request');
  assert.equal(dev.log.windows, Math.ceil(SIZE / 16384));
  assert.equal(ctx.pauses, Math.ceil(SIZE / 16384) - 1, 'one rest between two windows');
});

test('a device that goes away for a while is waited for, and the transfer carries on from the same byte', async () => {
  const dev = device({ healthy: true });
  let n = 0; const inner = dev.fetch;
  dev.fetch = async (u, o) => { if (++n >= 10 && n < 25) throw new Error('offline'); return inner(u, o); };
  const { fetchBlob } = load(dev);
  const got = await fetchBlob('/rom', 'rom', () => true, { windows: 16384, pause: 20 });
  assert.ok(!got.error, got.error);
  assert.deepEqual([...new Uint8Array(got.data)], [...file]);
});
