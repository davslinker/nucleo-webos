/* SPDX-License-Identifier: AGPL-3.0-or-later */
// zip.js — the ZIP layer of a .pptx: written with text parts deflated where the browser can (images stored), read
// back with the same limits as Writer's (no encryption, no "bombs"). Also xml() for the generated parts.
'use strict';
const encoder = new TextEncoder(), decoder = new TextDecoder();
const CRCT = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = -1; for (let i = 0; i < b.length; i++) c = CRCT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
const u16 = (n) => [n & 255, (n >>> 8) & 255];
const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const canStream = (kind) => typeof self[kind] === 'function';
const zipErr = (code) => Object.assign(new Error(code), { code });

async function zipPipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
// { name: string | Uint8Array } → Uint8Array
async function zipPack(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nb = encoder.encode(name), data = typeof content === 'string' ? encoder.encode(content) : content, crc = crc32(data);
    let body = data, method = 0;
    if (!/\.(png|jpe?g|gif|webp)$/i.test(name) && data.length > 256 && canStream('CompressionStream')) {
      try { const z = await zipPipe(data, new self.CompressionStream('deflate-raw')); if (z.length < data.length) { body = z; method = 8; } } catch (e) { /* stored */ }
    }
    const lh = [0x50, 0x4b, 3, 4, ...u16(20), ...u16(0x0800), ...u16(method), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(body.length), ...u32(data.length), ...u16(nb.length), ...u16(0)];
    local.push(new Uint8Array(lh), nb, body);
    central.push(new Uint8Array([0x50, 0x4b, 1, 2, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(method), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(body.length), ...u32(data.length), ...u16(nb.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), nb);
    offset += lh.length + nb.length + body.length;
  }
  const csize = central.reduce((s, x) => s + x.length, 0), count = Object.keys(files).length;
  const end = new Uint8Array([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(count), ...u16(count), ...u32(csize), ...u32(offset), 0, 0]);
  const parts = [...local, ...central, end];
  const out = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
  let p = 0;
  for (const x of parts) { out.set(x, p); p += x.length; }
  return out;
}

// Uint8Array → Map(name → { method, crc, csize, size, offset, flags }). Throws 'not-zip' when it is not one.
function zipEntries(u) {
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  let e = u.length - 22;
  const stop = Math.max(0, u.length - 22 - 65535);
  while (e >= stop && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < stop) throw zipErr('not-zip');
  const n = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const out = new Map();
  for (let i = 0; i < n; i++) {
    if (p + 46 > u.length || dv.getUint32(p, true) !== 0x02014b50) throw zipErr('corrupt');
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    out.set(decoder.decode(u.subarray(p + 46, p + 46 + nl)), { method: dv.getUint16(p + 10, true), crc: dv.getUint32(p + 16, true),
      csize: dv.getUint32(p + 20, true), size: dv.getUint32(p + 24, true), offset: dv.getUint32(p + 42, true), flags: dv.getUint16(p + 8, true) });
    p += 46 + nl + el + cl;
  }
  return out;
}
async function zipRead(u, ent) {
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  if (ent.flags & 1) throw zipErr('encrypted');
  const s = ent.offset + 30 + dv.getUint16(ent.offset + 26, true) + dv.getUint16(ent.offset + 28, true);
  const data = u.subarray(s, s + ent.csize);
  if (ent.method === 0) return data;
  if (ent.method !== 8 || !canStream('DecompressionStream')) throw zipErr('unsupported');
  if (ent.size > 256 * 1024 * 1024 || ent.size > 1000 * Math.max(ent.csize, 1024)) throw zipErr('too-large');
  return zipPipe(data, new self.DecompressionStream('deflate-raw'));
}
function xml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
