/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Arcade moves cores and ROMs to the browser in one of three ways (apps/arcade/www/player.html):
//   safe  small windows all the way,
//   auto  small windows, timed, then one larger piece timed against them: clearly faster, the rest goes in larger pieces,
//   fast  the whole file in one request, windows only if the device keeps answering 503.
// Here a fake device with a fake clock serves a file; the real functions are cut out of the page and run.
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

const SIZE = 700_000;
const file = Uint8Array.from({ length: SIZE }, (_, i) => (i * 31 + 7) & 255);
const ROM = { windows: 16384, pause: 20 };

// A request costs `latency` ms before its first byte, then the link moves `rate` bytes/ms: small windows are slow
// mostly because of the first part (16 KB at latency 60, rate 500 is about 175 bytes/ms, a 256 KB piece about 450).
// bulk503: a read over 4096 bytes is refused (the device's memory breaker). cutAt: a larger piece dies after that
// many bytes. slowFrom: the nth larger piece and later run at a quarter of the rate.
function device({ latency = 60, rate = 500, bulk503 = false, cutAt = 0, healthy = true, slowFrom = 0, data = file } = {}) {
  const SIZE = data.length;
  const log = { whole: 0, windows: 0, bursts: 0, burstSizes: [], busy: 0, cancelled: 0 };
  const clock = { now: 0 };
  const reply = (status, body, headers = {}, stream = null) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: (k) => headers[k] ?? headers[k.toLowerCase()] ?? null },
    body: stream, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  });
  const fetch = async (url, opt = {}) => {
    const m = /bytes=(\d+)-(\d*)/.exec((opt.headers || {}).Range || '');
    clock.now += latency;
    if (!m) {
      if (!healthy) { log.busy++; return reply(503, new Uint8Array(0), { 'Retry-After': '0' }); }
      log.whole++; clock.now += SIZE / rate;
      return reply(200, data, { 'content-length': String(SIZE) });
    }
    const a = +m[1], b = m[2] === '' ? SIZE - 1 : Math.min(+m[2], SIZE - 1), n = b - a + 1;
    if (n > 4096 && (bulk503 || !healthy)) { log.busy++; return reply(503, new Uint8Array(0), { 'Retry-After': '0' }); }
    const cr = { 'Content-Range': `bytes ${a}-${b}/${SIZE}` };
    if (n > 65536) {                                       // a larger piece: a stream in 64 KB chunks
      log.bursts++; log.burstSizes.push(n);
      const r = slowFrom && log.bursts >= slowFrom ? rate / 4 : rate;
      let at = a;
      const reader = { read: async () => {
        if (cutAt && at - a >= cutAt) throw new Error('reset');
        if (at > b) return { done: true };
        const e = Math.min(at + 65536, b + 1, cutAt ? a + cutAt : b + 1), v = data.slice(at, e);
        at = e; clock.now += v.length / r;
        return { done: false, value: v };
      } };
      return reply(206, new Uint8Array(0), cr, { getReader: () => reader, cancel: () => { log.cancelled++; } });
    }
    log.windows++; clock.now += n / rate;
    return reply(206, data.slice(a, b + 1), cr);
  };
  return { fetch, log, clock };
}

function load(dev, xfer = 'auto') {
  const msgs = [];
  const ctx = vm.createContext({
    fetch: dev.fetch, Uint8Array, ArrayBuffer, Math, parseInt, Promise, Error, RegExp, URLSearchParams,
    Date: { now: () => dev.clock.now },
    setTimeout: (f) => { f(); return 0; },                 // no real waiting in a test
    q: new URLSearchParams(xfer ? 'xfer=' + xfer : ''), CORE_TRIES: 6,
    t: (k, v) => k + (v ? JSON.stringify(v) : ''),
    say: (a, b) => msgs.push([a, b]), prog: () => {},
  });
  vm.runInContext(code + '\nthis.fetchBlob = fetchBlob; this.XFER = XFER;', ctx);
  return { fetchBlob: ctx.fetchBlob, msgs, XFER: ctx.XFER };
}
const same = (got, data = file) => assert.deepEqual([...new Uint8Array(got.data)], [...data]);

test('the mode comes from the URL; anything unknown, or nothing, means auto', () => {
  assert.equal(load(device(), 'fast').XFER, 'fast');
  assert.equal(load(device(), 'safe').XFER, 'safe');
  assert.equal(load(device(), 'bogus').XFER, 'auto');
  assert.equal(load(device(), '').XFER, 'auto');
});

test('auto: the larger piece is faster than the windows, so the rest goes in growing larger pieces', async () => {
  const dev = device(); const { fetchBlob, msgs } = load(dev);
  const got = await fetchBlob('/rom', 'rom', () => true, { ...ROM, mode: 'auto' });
  assert.ok(!got.error, got.error);
  same(got);
  assert.equal(dev.log.windows, 6, 'only the timing windows');
  assert.deepEqual(dev.log.burstSizes, [262144, SIZE - 6 * 16384 - 262144], 'the trial piece, then what is left');
  assert.ok(msgs.some(([, b]) => /p_fast/.test(b)), 'the person is told the link is being used in larger pieces');
});

test('auto: the pieces double up to 1 MB and no further', async () => {
  const big = Uint8Array.from({ length: 6_000_000 }, (_, i) => (i * 13 + 5) & 255);
  const dev = device({ data: big }); const { fetchBlob } = load(dev);
  const got = await fetchBlob('/rom', 'rom', () => true, { ...ROM, mode: 'auto' });
  assert.ok(!got.error, got.error);
  same(got, big);
  const left = 6_000_000 - 6 * 16384;
  assert.deepEqual(dev.log.burstSizes.slice(0, 5), [262144, 524288, 1048576, 1048576, 1048576]);
  assert.equal(dev.log.burstSizes.reduce((x, y) => x + y, 0), left, 'every byte after the timing windows came in larger pieces');
});

test('auto: when the larger piece is no faster than the windows, the transfer stays in windows after one trial', async () => {
  const dev = device({ latency: 0 }); const { fetchBlob } = load(dev);
  const got = await fetchBlob('/rom', 'rom', () => true, { ...ROM, mode: 'auto' });
  assert.ok(!got.error, got.error);
  same(got);
  assert.equal(dev.log.bursts, 1, 'tried once, not again');
  assert.equal(dev.log.windows, 6 + Math.ceil((SIZE - 6 * 16384 - 262144) / 16384));
});

test('auto: larger pieces stop when they slow down to about the windows again', async () => {
  const dev = device({ slowFrom: 2 }); const { fetchBlob } = load(dev);
  const got = await fetchBlob('/rom', 'rom', () => true, { ...ROM, mode: 'auto' });
  assert.ok(!got.error, got.error);
  same(got);
  assert.equal(dev.log.bursts, 2, 'the second piece was too slow: no third');
});

test('auto: a larger piece that dies midway is carried on in windows from the byte reached, and not tried again', async () => {
  const dev = device({ cutAt: 100_000 }); const { fetchBlob } = load(dev);
  const got = await fetchBlob('/rom', 'rom', () => true, { ...ROM, mode: 'auto' });
  assert.ok(!got.error, got.error);
  same(got);
  assert.equal(dev.log.bursts, 1);
  const kept = 6 * 16384 + 100_000;
  assert.equal(dev.log.windows, 6 + Math.ceil((SIZE - kept) / 16384), 'no byte that arrived is asked for again');
});

test('auto: a larger piece the device refuses (memory breaker) falls back to windows, and the connection is released', async () => {
  const dev = device({ bulk503: true });
  const inner = dev.fetch;
  dev.fetch = async (u, o) => {
    const m = /bytes=(\d+)-(\d+)/.exec((o.headers || {}).Range || '');
    if (m && +m[2] - +m[1] + 1 > 65536) return { ok: false, status: 503, headers: { get: () => '0' }, body: { cancel: () => { dev.log.cancelled++; } } };
    return inner(u, o);
  };
  const { fetchBlob } = load(dev);
  const got = await fetchBlob('/core', 'core', () => true, { windows: 4096, mode: 'auto' });
  assert.ok(!got.error, got.error);
  same(got);
  assert.equal(dev.log.cancelled, 1);
  assert.equal(dev.log.windows, Math.ceil(SIZE / 4096));
});

test('safe never asks for a larger piece, even on a link where it would be faster', async () => {
  const dev = device(); const { fetchBlob } = load(dev, 'safe');
  const got = await fetchBlob('/rom', 'rom', () => true, { ...ROM, mode: 'safe' });
  assert.ok(!got.error, got.error);
  same(got);
  assert.equal(dev.log.bursts, 0);
  assert.equal(dev.log.windows, Math.ceil(SIZE / 16384));
});

test('fast takes the whole file in one request, as the stock app does', async () => {
  const dev = device(); const { fetchBlob } = load(dev, 'fast');
  const got = await fetchBlob('/rom', 'rom', () => true, { ...ROM, mode: 'fast' });
  assert.ok(!got.error, got.error);
  same(got);
  assert.deepEqual([dev.log.whole, dev.log.windows, dev.log.bursts], [1, 0, 0]);
});

test('fast on a device that keeps saying 503 goes to windows after two refusals', async () => {
  const dev = device({ healthy: false }); const { fetchBlob, msgs } = load(dev, 'fast');
  const got = await fetchBlob('/core', 'core', () => true, { windows: 4096, mode: 'fast' });
  assert.ok(!got.error, got.error);
  same(got);
  assert.equal(dev.log.windows, Math.ceil(SIZE / 4096));
  assert.ok(msgs.some(([a]) => a === 'p_chunked'));
});

test('damaged content is refused in every mode', async () => {
  for (const mode of ['auto', 'safe', 'fast']) {
    const dev = device(); const { fetchBlob } = load(dev, mode);
    const got = await fetchBlob('/rom', 'rom', () => 'not a rom', { ...ROM, mode });
    assert.equal(got.error, 'not a rom', mode);
  }
});
