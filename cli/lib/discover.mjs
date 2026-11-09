/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Finding NucleoOS devices on the local network, without knowing their address.
//
//  1. mDNS: the devices that advertise themselves answer a question for "_nucleoos._tcp.local" (the Cardputer does,
//     with TXT os=NucleoOS, ver=<version>). The question is sent from an ordinary port, so responders answer us
//     directly (RFC 6762 §6.7, "legacy unicast"): no need to bind 5353, which another program may hold.
//  2. --scan: every address of this computer's own subnets (at most 1024 per interface) is asked GET /api/status,
//     64 at a time, for the editions that do not advertise. Only private networks are scanned.
// Every candidate is confirmed with GET /api/status before it is listed: a stray answer is never shown as a device.
import dgram from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { capsCore } from './core.mjs';

export const SERVICE = '_nucleoos._tcp.local';
const MDNS = { address: '224.0.0.251', port: 5353 };
const T = { A: 1, PTR: 12, TXT: 16, SRV: 33 };

// ── DNS messages (only what discovery needs) ──
export function encodeQuery(name, type = T.PTR, id = 0) {
  const labels = name.split('.').filter(Boolean).map((l) => Buffer.concat([Buffer.from([Buffer.byteLength(l)]), Buffer.from(l)]));
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(1, 4);                                  // one question
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(type, 0);
  tail.writeUInt16BE(1, 2);                                    // class IN (no QU bit: legacy unicast answers us anyway)
  return Buffer.concat([header, ...labels, Buffer.from([0]), tail]);
}

function readName(buf, off, depth = 0) {
  const labels = [];
  let end = -1;
  for (let i = 0; i < 128; i++) {
    if (off >= buf.length) throw new Error('truncated name');
    const len = buf[off];
    if (len === 0) { off++; break; }
    if ((len & 0xc0) === 0xc0) {                               // compression pointer
      if (depth > 8) throw new Error('pointer loop');
      const ptr = ((len & 0x3f) << 8) | buf[off + 1];
      if (end < 0) end = off + 2;
      const inner = readName(buf, ptr, depth + 1);
      labels.push(...inner.name.split('.').filter(Boolean));
      return { name: labels.join('.'), next: end };
    }
    labels.push(buf.toString('utf8', off + 1, off + 1 + len));
    off += 1 + len;
  }
  return { name: labels.join('.'), next: end >= 0 ? end : off };
}

// → { answers: [{ name, type, data }] } (answers, authority and additional records together)
export function parseMessage(buf) {
  if (buf.length < 12) throw new Error('short message');
  const qd = buf.readUInt16BE(4), total = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  let off = 12;
  for (let i = 0; i < qd; i++) off = readName(buf, off).next + 4;
  const answers = [];
  for (let i = 0; i < total && off < buf.length; i++) {
    const { name, next } = readName(buf, off);
    off = next;
    const type = buf.readUInt16BE(off), len = buf.readUInt16BE(off + 8);
    const at = off + 10;
    off = at + len;
    if (off > buf.length) break;
    let data = null;
    if (type === T.PTR) data = readName(buf, at).name;
    else if (type === T.A && len === 4) data = [...buf.subarray(at, at + 4)].join('.');
    else if (type === T.SRV) data = { port: buf.readUInt16BE(at + 4), target: readName(buf, at + 6).name };
    else if (type === T.TXT) {
      data = {};
      for (let p = at; p < at + len;) { const l = buf[p]; const s = buf.toString('utf8', p + 1, p + 1 + l); p += 1 + l; const k = s.indexOf('='); if (k > 0) data[s.slice(0, k).toLowerCase()] = s.slice(k + 1); else if (s) data[s.toLowerCase()] = true; }
    }
    answers.push({ name: name.toLowerCase(), type, data });
  }
  return { answers };
}

// ── this computer's IPv4 networks ──
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip);
const toInt = (ip) => ip.split('.').reduce((n, x) => (n << 8) + Number(x), 0) >>> 0;
const toIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export function localNetworks(ifs = networkInterfaces()) {
  const out = [];
  for (const list of Object.values(ifs)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || !isPrivate(a.address)) continue;
      let mask = toInt(a.netmask || '255.255.255.0');
      if (((~mask) >>> 0) + 1 > 1024) mask = toInt('255.255.255.0');            // a big network: only our /24
      const net = (toInt(a.address) & mask) >>> 0;
      const size = ((~mask) >>> 0) + 1;
      out.push({ address: a.address, first: net + 1, last: net + size - 2 });
    }
  }
  return out;
}

// ── confirming a candidate ──
async function probe(address, port, ms) {
  const host = port === 80 ? address : `${address}:${port}`;
  try {
    const r = await fetch(`http://${host}/api/status`, { signal: AbortSignal.timeout(ms), redirect: 'manual' });
    if (!r.ok) return null;
    const s = await r.json().catch(() => null);
    if (!s || s.os !== 'NucleoOS') return null;
    return { address: host, url: `http://${host}/`, version: s.version || null, edition: capsCore.editionFromStatus(s) };
  } catch { return null; }
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

// mDNS for `ms` milliseconds on every private IPv4 interface.
export async function mdnsBrowse(ms = 2500) {
  const found = new Map();                                     // address → { port, host, txt }
  const sockets = [];
  const nets = localNetworks();
  const sources = nets.length ? nets.map((n) => n.address) : [undefined];
  await Promise.all(sources.map((addr) => new Promise((ok) => {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sockets.push(s);
    s.on('error', () => ok());
    s.on('message', (msg, rinfo) => {
      let m; try { m = parseMessage(msg); } catch { return; }
      const ptr = m.answers.filter((a) => a.type === T.PTR && a.name === SERVICE.toLowerCase());
      if (!ptr.length) return;
      for (const p of ptr) {
        const inst = String(p.data).toLowerCase();
        const srv = m.answers.find((a) => a.type === T.SRV && a.name === inst);
        const txt = m.answers.find((a) => a.type === T.TXT && a.name === inst);
        const a = srv && m.answers.find((x) => x.type === T.A && x.name === srv.data.target.toLowerCase());
        const ip = a ? a.data : rinfo.address;
        found.set(ip, { port: srv ? srv.data.port : 80, host: srv ? srv.data.target : null, txt: txt ? txt.data : {} });
      }
    });
    s.bind(0, addr, () => {
      try { if (addr) s.setMulticastInterface(addr); } catch {}
      const q = encodeQuery(SERVICE);
      const send = () => s.send(q, MDNS.port, MDNS.address, () => {});
      send();
      setTimeout(send, 700);                                   // one repeat: the first packet on a waking Wi-Fi is often lost
      ok();
    });
  })));
  await new Promise((r) => setTimeout(r, ms));
  for (const s of sockets) { try { s.close(); } catch {} }
  return found;
}

// The whole search. onFound(device) as each one is confirmed.
export async function discover({ timeoutMs = 2500, scan = false, ports = [80], onFound = () => {}, onProgress = () => {} } = {}) {
  const devices = new Map();
  const add = (d, via) => {
    if (!d || devices.has(d.address)) return;
    const dev = { ...d, via };
    devices.set(d.address, dev);
    onFound(dev);
  };
  const mdns = await mdnsBrowse(timeoutMs);
  await Promise.all([...mdns].map(async ([ip, info]) => {
    const d = await probe(ip, info.port || 80, 2500);
    if (d) add({ ...d, host: info.host ? info.host.replace(/\.$/, '') : null, version: d.version || info.txt.ver || null }, 'mdns');
  }));
  if (scan) {
    const targets = [];
    // this computer's own address too: a NucleoOS backend can run here (the Handheld's server, a simulator)
    for (const n of localNetworks()) for (let i = n.first; i <= n.last; i++) { const ip = toIp(i); for (const p of ports) targets.push([ip, p]); }
    let done = 0;
    await pool(targets, 128, async ([ip, p]) => {
      const host = p === 80 ? ip : `${ip}:${p}`;
      if (!devices.has(host)) add(await probe(ip, p, 700), 'scan');
      onProgress(++done, targets.length);
    });
  }
  return [...devices.values()].sort((a, b) => toInt(a.address.split(':')[0]) - toInt(b.address.split(':')[0]));
}
