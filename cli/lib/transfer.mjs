/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Moving bytes between this computer and the device: files, whole folders, and one-way sync.
//
// Uploads go through the core (device.fs.write): atomic replace, space checked first, resumable appends on the
// devices that take them. Downloads stream straight to disk into "<name>.nucleo-part" and resume from it with a
// Range request, so a 600 MB video never sits in memory and a cut link does not start over.
//
// Conflicts: 'ask' (a terminal), 'overwrite', 'skip', 'update' (replace only when the sizes differ), 'fail'
// (a script that said nothing: never replace silently).
//
// Sync never erases: what is gone from the source is moved into "<destination>/.nucleo-removed-<time>/" (--delete),
// where it can be checked and put back; --purge erases it instead, after a confirmation.
import { createWriteStream, existsSync, lstatSync, openAsBlob, readdirSync, renameSync, rmSync, statSync, mkdirSync } from 'node:fs';
import * as nodeFs from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { once } from 'node:events';
import { CliError, httpError, toCliError } from './errors.mjs';
import { joinPath, nameOf, dirOf, normPath, statOrThrow, walk, globToRegExp, removeTree, foldsCase } from './ops.mjs';
import { IDLE_MS } from './device.mjs';
import { human, duration } from './ui.mjs';

export const PART = '.nucleo-part';
export const REMOVED_PREFIX = '.nucleo-removed-';
// Files operating systems leave in every folder; never worth sending to (or bringing back from) a small device.
export const JUNK = ['.DS_Store', 'Thumbs.db', 'desktop.ini', 'ehthumbs.db', '._*', '.Spotlight-V100', '.Trashes', '.fseventsd', '$RECYCLE.BIN', 'System Volume Information'];
const TMP_RE = /^\.~nfs[a-z0-9]{5}$/;            // the core's temporaries during an atomic replace

// A filter for names and relative paths: a pattern without "/" matches a name at any depth, one with "/" matches the
// path from the root of the transfer. Excluding a folder skips everything in it.
export function makeFilter({ exclude = [], junk = true } = {}) {
  const pats = [...(junk ? JUNK : []), ...exclude].map((p) => String(p).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter(Boolean);
  const byName = pats.filter((p) => !p.includes('/')).map(globToRegExp);
  const byPath = pats.filter((p) => p.includes('/')).map(globToRegExp);
  return (rel) => {
    const r = String(rel).replace(/\\/g, '/');
    const name = r.split('/').pop();
    if (name.endsWith(PART) || name.endsWith(PART + '.json') || TMP_RE.test(name) || name.startsWith(REMOVED_PREFIX)) return true;
    return byName.some((re) => re.test(name)) || byPath.some((re) => re.test(r));
  };
}
const NONE = () => false;

// Expand a local pattern ("*.jpg", "photos/IMG_*.jpg") where the shell did not: Windows shells pass it as is.
// Wildcards in the last part only, case-insensitive, without needing fs.globSync (Node 22+).
export function expandLocal(arg) {
  if (existsSync(arg) || !/[*?[{]/.test(arg)) return [arg];
  const dir = dirname(arg), pat = basename(arg);
  if (/[*?[{]/.test(dir)) {
    if (typeof nodeFs.globSync !== 'function') return [arg];
    const hits = nodeFs.globSync(arg.split(sep).join('/'));
    return hits.length ? hits.sort() : [arg];
  }
  let names;
  try { names = readdirSync(dir); } catch { return [arg]; }
  const re = globToRegExp(pat);
  const hits = names.filter((n) => re.test(n) && (pat.startsWith('.') || !n.startsWith('.'))).sort().map((n) => (dir === '.' && !arg.startsWith('.') ? n : join(dir, n)));
  return hits.length ? hits : [arg];
}

// Names Windows cannot store (a device file called "a:b" or "con"), and on every system the ones that would climb out
// of the destination ("..", a backslash that Windows reads as a separator: "..\..\Startup\x.bat").
const WIN_BAD = /[<>:"|?*\\\x00-\x1f]|^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$|[. ]$/i;
export const localSafe = (seg) => seg !== '' && seg !== '.' && seg !== '..' && !seg.includes('/') && !(process.platform === 'win32' && WIN_BAD.test(seg));
// …and, whatever the names, the final path must still be inside the destination.
function inside(root, p) {
  const rel = relative(resolve(root), resolve(p));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

// ── local and device trees ──
function* walkLocal(root, filter = NONE, rel = '') {
  let names;
  try { names = readdirSync(join(root, rel)).sort(); } catch (e) { throw new CliError('failed', `${join(root, rel)}: ${e.code === 'EACCES' || e.code === 'EPERM' ? 'permission denied' : e.message}`); }
  for (const n of names) {
    const r = rel ? join(rel, n) : n;
    if (filter(r.split(sep).join('/'))) continue;
    const p = join(root, r);
    let st;
    try { st = lstatSync(p); } catch { continue; }                 // vanished while listing
    if (st.isSymbolicLink()) continue;                              // never follow links out of the tree
    if (st.isDirectory()) { yield { path: p, rel: r.split(sep).join('/'), dir: true, size: 0, mtime: st.mtimeMs }; yield* walkLocal(root, filter, r); }
    else if (st.isFile()) yield { path: p, rel: r.split(sep).join('/'), dir: false, size: st.size, mtime: st.mtimeMs };
  }
}

async function walkDevice(dev, root, filter = NONE) {
  const out = [];
  await walk(dev.fs, root, {
    signal: dev.stopSignal(),
    visit: (e) => {
      const rel = e.path.slice(root === '/' ? 1 : root.length + 1);
      if (filter(rel)) return false;
      out.push({ path: e.path, rel, dir: e.type === 'dir', size: e.size || 0, mtime: e.mtime ?? null });
      return true;
    },
  });
  return out;
}

// ── planning ──
// Each job: { kind: 'file'|'dir', src, dst, size }
export async function planUpload(dev, sources, dest, { recursive = false, filter = NONE } = {}) {
  const fs = dev.fs;
  const locals = sources.flatMap(expandLocal);
  const destStat = await fs.stat(dest).catch((e) => { throw toCliError(e, dest); });
  const intoDir = locals.length > 1 || (destStat && destStat.type === 'dir') || /\/$/.test(String(dest));
  if (destStat && destStat.type !== 'dir' && locals.length > 1) throw new CliError('usage', `${dest} is a file: several sources need a folder as destination`);
  const jobs = [];
  for (const l of locals) {
    let st;
    try { st = statSync(l); } catch { throw new CliError('not-found', `${l}: no such local file or folder`, { path: l }); }
    const target = intoDir ? joinPath(dest, basename(resolve(l))) : dest;
    if (st.isDirectory()) {
      if (!recursive) throw new CliError('usage', `${l} is a folder`, { hint: 'add -r to copy folders' });
      jobs.push({ kind: 'dir', src: l, dst: target, size: 0 });
      for (const f of walkLocal(l, filter)) jobs.push({ kind: f.dir ? 'dir' : 'file', src: f.path, dst: joinPath(target, f.rel), size: f.size });
    } else if (st.isFile()) jobs.push({ kind: 'file', src: l, dst: target, size: st.size });
    else throw new CliError('usage', `${l}: not a regular file`);
  }
  return jobs;
}

export async function planDownload(dev, sources, dest, { recursive = false, filter = NONE } = {}) {
  const fs = dev.fs;
  let destIsDir = false;
  try { destIsDir = statSync(dest).isDirectory(); } catch {}
  const intoDir = sources.length > 1 || destIsDir || /[\\/]$/.test(dest);
  const jobs = [];
  for (const s of sources) {
    const st = await statOrThrow(fs, s);
    const name = nameOf(s) || 'root';
    if (intoDir && !localSafe(name)) throw new CliError('bad-path', `${s}: this name cannot be saved on this computer`);
    const target = intoDir ? join(dest, name) : dest;
    if (st.type === 'dir') {
      if (!recursive) throw new CliError('usage', `${s} is a folder`, { hint: 'add -r to copy folders' });
      jobs.push({ kind: 'dir', src: s, dst: target, size: 0 });
      for (const e of await walkDevice(dev, s, filter)) {
        const segs = e.rel.split('/');
        const dst = join(target, ...segs);
        if (!segs.every(localSafe) || !inside(target, dst)) throw new CliError('bad-path', `${e.path}: this name cannot be saved on this computer`, { hint: 'exclude it with --exclude, or rename it on the device' });
        jobs.push({ kind: e.dir ? 'dir' : 'file', src: e.path, dst, size: e.size, mtime: e.mtime });
      }
    } else jobs.push({ kind: 'file', src: s, dst: target, size: st.size || 0, mtime: st.mtime ?? null });
  }
  return jobs;
}

// ── progress of a whole batch ──
// "[3/12] ↑ photo.jpg  45%  ·  total 38% of 120 MiB  ·  1.2 MiB/s  ·  ETA 1m02s"
export function batchMeter(ui, arrow, jobs) {
  const files = jobs.filter((j) => j.kind === 'file');
  let total = files.reduce((n, j) => n + j.size, 0);
  const count = files.length;
  const started = Date.now();
  let index = 0, before = 0, cur = null, curDone = 0, last = 0;
  const draw = (force) => {
    if (!ui || !cur) return;
    const now = Date.now();
    if (!force && now - last < 100) return;                         // ten redraws a second is plenty
    last = now;
    const done = before + Math.min(cur.size, curDone);
    const el = (now - started) / 1000;
    const rate = el > 0.5 ? done / el : 0;
    const pct = (a, b) => (b > 0 ? Math.min(100, Math.floor((a / b) * 100)) : 100);
    const parts = [`${count > 1 ? `[${index}/${count}] ` : ''}${arrow} ${nameOf(String(cur.dst).replace(/\\/g, '/'))}  ${String(pct(curDone, cur.size)).padStart(3)}%`];
    if (count > 1) parts.push(`total ${pct(done, total)}% of ${human(total)}`);
    else parts.push(`${human(curDone)}/${human(cur.size)}`);
    if (rate) parts.push(`${human(rate)}/s`);
    if (rate && total > done) parts.push(`ETA ${duration((total - done) / rate)}`);
    ui.progress(parts.join('  ·  '));
  };
  return {
    start(job) { index++; cur = job; curDone = 0; draw(true); },
    update(n) { curDone = n; draw(false); },
    finish(job) { before += job.size; cur = null; ui && ui.clearProgress(); },
    skip(job) { index++; total -= job.size; },
    get bytes() { return before; },
    get seconds() { return (Date.now() - started) / 1000; },
  };
}

// ── conflicts ──
export async function decide(policy, ui, what, srcSize, dstSize) {
  if (policy === 'overwrite') return 'write';
  if (policy === 'skip') return 'skip';
  if (policy === 'update') return srcSize === dstSize ? 'skip' : 'write';
  if (policy === 'ask' && ui && ui.interactive) {
    for (;;) {
      const a = await ui.ask(`${what} exists (${human(dstSize)} there, ${human(srcSize)} new). Replace? [y]es [n]o [a]ll [N]one [q]uit: `);
      const t = String(a == null ? 'q' : a).trim();
      if (t === 'y' || t === 'yes') return 'write';
      if (t === 'n' || t === 'no' || t === '') return 'skip';
      if (t === 'a' || t === 'all') return 'write-all';
      if (t === 'N' || t === 'none') return 'skip-all';
      if (t === 'q' || t === 'quit') throw new CliError('declined', 'stopped: nothing more was transferred');
    }
  }
  throw new CliError('exists', `${what}: already exists`, { path: what, hint: 'choose with --overwrite, --skip-existing or --update' });
}

const fatal = (err, failFast) => failFast || ['cancelled', 'declined', 'auth', 'offline', 'no-space'].includes(err.code);

// ── execution ──
export async function runUpload(dev, jobs, { policy = 'fail', ui = null, dryRun = false, failFast = false } = {}) {
  const fs = dev.fs;
  const res = { transferred: 0, skipped: 0, folders: 0, bytes: 0, failed: [], items: [] };
  const meter = batchMeter(ui, '↑', jobs);
  const known = new Map();                                       // device folder → Map(lowercased name → entry)
  const entryOf = async (p) => {
    const d = dirOf(p);
    if (!known.has(d)) {
      let list = [];
      try { list = await fs.list(d); } catch (e) { const err = toCliError(e, d); if (err.code !== 'not-found') throw err; }
      known.set(d, new Map(list.map((e) => [e.name.toLowerCase(), e])));
    }
    return known.get(d).get(nameOf(p).toLowerCase()) || null;
  };
  for (let j of jobs) {
    if (dev.stopped) throw new CliError('cancelled', 'interrupted');
    try {
      let there = await entryOf(j.dst);
      if (j.kind === 'dir') {
        if (there && there.type !== 'dir') throw new CliError('exists', `${j.dst}: a file is in the way of this folder`, { path: j.dst });
        if (!dryRun && !there) await fs.mkdirp(j.dst).catch((e) => { throw toCliError(e, j.dst); });
        if (!there) {
          res.folders++;
          known.get(dirOf(j.dst))?.set(nameOf(j.dst).toLowerCase(), { name: nameOf(j.dst), type: 'dir', size: 0 });
          known.set(j.dst, new Map());                             // a folder just made is empty: no need to list it
        }
        continue;
      }
      if (there && there.type === 'dir') throw new CliError('exists', `${j.dst}: a folder is in the way of this file`, { path: j.dst });
      // FAT folds case: "photo.jpg" over "Photo.JPG" is the same file; replace it under the name it already has
      // (else the core's swap meets a "destination exists" it cannot see).
      if (there && there.name !== nameOf(j.dst) && !(await foldsCase(fs, j.dst, there))) there = null;   // another file here
      if (there && there.name !== nameOf(j.dst)) j = { ...j, dst: joinPath(dirOf(j.dst), there.name) };
      if (there) {
        const d = await decide(policy, ui, j.dst, j.size, there.size);
        if (d === 'write-all') policy = 'overwrite';
        if (d === 'skip-all') policy = 'skip';
        if (d.startsWith('skip')) { meter.skip(j); res.skipped++; res.items.push({ src: j.src, dst: j.dst, action: 'skipped' }); continue; }
      }
      if (dryRun) { res.transferred++; res.bytes += j.size; res.items.push({ src: j.src, dst: j.dst, bytes: j.size, action: there ? 'would-replace' : 'would-upload' }); continue; }
      meter.start(j);
      let base = 0, inflight = 0;
      dev.meter = (n) => { inflight += n; meter.update(base + inflight); };
      try {
        const blob = await openAsBlob(j.src);
        await fs.write(j.dst, blob, { overwrite: true, onProgress: (at) => { base = at; inflight = 0; meter.update(at); } });
      } catch (e) {
        if (e && e.code === 'ENOENT') throw new CliError('not-found', `${j.src}: the local file disappeared`, { path: j.src });
        throw e;
      } finally { dev.meter = null; }
      meter.finish(j);
      known.get(dirOf(j.dst))?.set(nameOf(j.dst).toLowerCase(), { name: nameOf(j.dst), type: 'file', size: j.size });
      res.transferred++; res.bytes += j.size;
      res.items.push({ src: j.src, dst: j.dst, bytes: j.size, action: there ? 'replaced' : 'uploaded' });
      if (ui) ui.info(`${ui.c.green(there ? '↻' : '↑')} ${j.dst}  ${ui.c.dim(human(j.size))}`);
    } catch (e) {
      const err = toCliError(e, j.dst);
      if (fatal(err, failFast)) { err.partial = res; throw err; }
      res.failed.push({ src: j.src, dst: j.dst, error: err.toJSON() });
      if (ui) ui.warn(err.message.startsWith('/') ? err.message : `${j.dst}: ${err.message}`);
    }
  }
  res.seconds = Math.round(meter.seconds * 10) / 10;
  return res;
}

export async function runDownload(dev, jobs, { policy = 'fail', ui = null, dryRun = false, failFast = false } = {}) {
  const res = { transferred: 0, skipped: 0, folders: 0, bytes: 0, failed: [], items: [] };
  const meter = batchMeter(ui, '↓', jobs);
  for (const j of jobs) {
    if (dev.stopped) throw new CliError('cancelled', 'interrupted');
    try {
      let there = null;
      try { there = statSync(j.dst); } catch {}
      if (j.kind === 'dir') {
        if (there && !there.isDirectory()) throw new CliError('exists', `${j.dst}: a file is in the way of this folder`, { path: j.dst });
        if (!there) { if (!dryRun) mkdirSync(j.dst, { recursive: true }); res.folders++; }
        continue;
      }
      if (there && there.isDirectory()) throw new CliError('exists', `${j.dst}: a folder is in the way of this file`, { path: j.dst });
      if (there) {
        const d = await decide(policy, ui, j.dst, j.size, there.size);
        if (d === 'write-all') policy = 'overwrite';
        if (d === 'skip-all') policy = 'skip';
        if (d.startsWith('skip')) { meter.skip(j); res.skipped++; res.items.push({ src: j.src, dst: j.dst, action: 'skipped' }); continue; }
      }
      if (dryRun) { res.transferred++; res.bytes += j.size; res.items.push({ src: j.src, dst: j.dst, bytes: j.size, action: there ? 'would-replace' : 'would-download' }); continue; }
      mkdirSync(dirname(j.dst), { recursive: true });
      meter.start(j);
      const got = await downloadFile(dev, j.src, j.dst, j.size, (done) => meter.update(done), j.mtime);
      meter.finish(j);
      res.transferred++; res.bytes += got;
      res.items.push({ src: j.src, dst: j.dst, bytes: got, action: there ? 'replaced' : 'downloaded' });
      if (ui) ui.info(`${ui.c.green(there ? '↻' : '↓')} ${j.dst}  ${ui.c.dim(human(got))}`);
    } catch (e) {
      const err = toCliError(e, j.src);
      if (fatal(err, failFast)) { err.partial = res; throw err; }
      res.failed.push({ src: j.src, dst: j.dst, error: err.toJSON() });
      if (ui) ui.warn(err.message.includes(j.src) || err.message.includes(j.dst) ? err.message : `${j.src}: ${err.message}`);
    }
  }
  res.seconds = Math.round(meter.seconds * 10) / 10;
  return res;
}

// One file, streamed into <dst>.nucleo-part, resumed from it, then renamed into place.
// A part file is continued only when it is a piece of the very same file: a sidecar "<part>.json" names the device,
// the path, the size and (where the device gives one) the modification time; and the resumed request starts
// OVERLAP bytes early, which must equal the end of the part file. A file replaced on the device by another one of the
// same size is caught there, and the download starts over instead of gluing two versions together.
const OVERLAP = 64 * 1024;

export async function downloadFile(dev, src, dst, size, onProgress, mtime = null) {
  const part = dst + PART;
  const side = part + '.json';
  const id = { device: dev.base, src: normPath(src), size: size ?? null, mtime: mtime ?? null };
  let have = 0;
  try { have = statSync(part).size; } catch {}
  if (have > 0) {
    let same = false;
    try {
      const s = JSON.parse(nodeFs.readFileSync(side, 'utf8'));
      same = s.device === id.device && s.src === id.src && s.size === id.size && (s.mtime ?? null) === id.mtime;
    } catch {}
    if (!same || (size != null && have > size)) { rmSync(part, { force: true }); have = 0; }
  }
  const ctl = new AbortController();
  let idle = setTimeout(() => ctl.abort(), IDLE_MS);
  const kick = () => { clearTimeout(idle); idle = setTimeout(() => ctl.abort(), IDLE_MS); };
  let restart = false, over = false;
  try {
    let r;
    const back = have > 0 ? Math.min(have, OVERLAP) : 0;
    const route = '/api/fs/read?path=' + encodeURIComponent(normPath(src));
    try {
      r = await dev.fetch(route, { headers: have > 0 ? { Range: `bytes=${have - back}-` } : {}, signal: ctl.signal });
    } catch (e) { throw ctl.signal.aborted && !dev.stopped ? new CliError('offline', 'the device stopped answering') : toCliError(e, src); }
    kick();
    if (r.status === 404) { await r.body?.cancel().catch(() => {}); throw new CliError('not-found', `${src}: no such file`, { path: src }); }
    if (!r.ok) throw await httpError(r, src);
    let resume = have > 0 && r.status === 206;
    if (resume) {
      // the piece must start exactly where it was asked to, or appending it would corrupt the file
      const m = /bytes\s+(\d+)-\d+\/(\d+|\*)/i.exec(r.headers.get('content-range') || '');
      if (!m || Number(m[1]) !== have - back || (m[2] !== '*' && size != null && Number(m[2]) !== size)) {
        await r.body?.cancel().catch(() => {});
        rmSync(part, { force: true });
        throw new CliError('failed', `${src}: the device answered a different piece than asked; the partial download was discarded`, { hint: 'run the same command again' });
      }
    }
    if (!resume) have = 0;
    nodeFs.writeFileSync(side, JSON.stringify(id));             // only now: the device answered with this file
    const tail = resume ? readTail(part, back) : null;
    let skip = resume ? back : 0;                                 // overlap bytes still to check, not to write
    const out = createWriteStream(part, { flags: resume ? 'a' : 'w' });
    try {
      if (r.body) {
        for await (let chunk of r.body) {
          kick();
          if (skip > 0) {
            const n = Math.min(skip, chunk.length);
            const off = back - skip;
            if (Buffer.compare(Buffer.from(chunk.subarray(0, n)), tail.subarray(off, off + n)) !== 0) { restart = true; break; }
            skip -= n;
            chunk = chunk.subarray(n);
            if (!chunk.length) continue;
          }
          if (size != null && have + chunk.length > size) { over = true; break; }
          if (!out.write(chunk)) await once(out, 'drain');
          have += chunk.length;
          if (onProgress) onProgress(have);
        }
      }
      if (restart || over) await r.body?.cancel().catch(() => {});
      out.end();
      await once(out, 'finish');
      if (over) {
        rmSync(part, { force: true }); rmSync(side, { force: true });
        throw new CliError('failed', `${src}: the device sent more than the ${size} bytes it announced; nothing was kept`, { path: src });
      }
    } catch (e) {
      out.destroy();
      if (dev.stopped) throw new CliError('cancelled', 'interrupted (run the same command again to resume)');
      if (e && (e.code === 'ENOSPC' || e.code === 'EDQUOT')) throw new CliError('no-space', `${dst}: this computer's disk is full`, { path: dst });
      throw ctl.signal.aborted ? new CliError('offline', `${src}: the device stopped answering (run the same command again to resume)`) : toCliError(e, src);
    }
    if (!restart) {
      if (skip > 0) throw new CliError('failed', `${src}: the device sent less than asked (run the same command again)`, { path: src });
      if (size != null && have !== size) {
        throw new CliError('failed', `${src}: received ${have} of ${size} bytes (run the same command again to resume)`, { path: src });
      }
      renameSync(part, dst);
      rmSync(side, { force: true });
      return have;
    }
  } finally { clearTimeout(idle); }
  // the part file was a piece of another version of this file: start over, once
  rmSync(part, { force: true });
  rmSync(side, { force: true });
  return downloadFile(dev, src, dst, size, onProgress, mtime);
}

function readTail(file, n) {
  const fd = nodeFs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const size = nodeFs.fstatSync(fd).size;
    nodeFs.readSync(fd, buf, 0, n, size - n);
    return buf;
  } finally { nodeFs.closeSync(fd); }
}

// ── sync: make the destination folder look like the source folder ──
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');

// direction 'push': local → device; 'pull': device → local. Returns the plan; nothing is changed.
export async function planSync(dev, { direction, local, device, filter = NONE, del = false }) {
  const localRoot = resolve(local);
  if (direction === 'push') {
    let st;
    try { st = statSync(localRoot); } catch { throw new CliError('not-found', `${local}: no such local folder`, { path: local }); }
    if (!st.isDirectory()) throw new CliError('usage', `${local} is not a folder: sync works on folders (use cp for one file)`);
    const dst = await dev.fs.stat(device).catch((e) => { throw toCliError(e, device); });
    if (dst && dst.type !== 'dir') throw new CliError('exists', `${device} is a file`, { path: device });
  } else {
    const src = await statOrThrow(dev.fs, device);
    if (src.type !== 'dir') throw new CliError('usage', `${device} is not a folder: sync works on folders (use cp for one file)`);
    try { if (!statSync(localRoot).isDirectory()) throw new CliError('exists', `${local} is a file`, { path: local }); } catch (e) { if (e instanceof CliError) throw e; }
  }
  const localItems = existsSync(localRoot) ? [...walkLocal(localRoot, filter)] : [];
  const deviceItems = (await dev.fs.stat(device).catch(() => null)) ? await walkDevice(dev, device, filter) : [];
  const [srcItems, dstItems] = direction === 'push' ? [localItems, deviceItems] : [deviceItems, localItems];
  // Names are compared the way the destination compares them: a FAT card (most devices) or Windows/macOS fold case,
  // other storage does not. For the device it is asked once, on a name both sides spell differently.
  let fold;
  if (direction === 'pull') fold = process.platform === 'win32' || process.platform === 'darwin';
  else {
    fold = false;
    const exact = new Set(srcItems.map((i) => i.rel));
    const lower = new Map(srcItems.map((i) => [i.rel.toLowerCase(), i]));
    const probe = dstItems.find((d) => !exact.has(d.rel) && lower.has(d.rel.toLowerCase()));
    if (probe) fold = await foldsCase(dev.fs, joinPath(device, lower.get(probe.rel.toLowerCase()).rel), { type: probe.dir ? 'dir' : 'file', size: probe.size, name: nameOf(probe.path) });
  }
  const key = (rel) => (fold ? rel.toLowerCase() : rel);
  const dstBy = new Map(dstItems.map((i) => [key(i.rel), i]));
  const srcBy = new Map();
  const clash = [];
  for (const i of srcItems) { if (srcBy.has(key(i.rel))) clash.push(i.rel); else srcBy.set(key(i.rel), i); }
  const toDst = (rel) => (direction === 'push' ? joinPath(device, rel) : join(localRoot, ...rel.split('/')));
  const plan = { direction, local: localRoot, device, create: [], replace: [], remove: [], same: 0, conflicts: [], bytes: 0 };
  if (direction === 'pull') for (const i of srcItems) if (!i.rel.split('/').every(localSafe)) throw new CliError('bad-path', `${i.path}: this name cannot be saved on this computer`, { hint: 'exclude it with --exclude' });
  // both names are left out and reported: copying one of the two would be a guess
  const clashed = new Set(clash.map(key));
  for (const i of srcItems) if (clashed.has(key(i.rel))) plan.conflicts.push({ rel: i.rel, reason: 'another name differs from it only in upper/lower case, and the destination cannot hold both' });
  for (const i of srcItems) {
    if (clashed.has(key(i.rel))) continue;
    const d = dstBy.get(key(i.rel));
    const job = { kind: i.dir ? 'dir' : 'file', src: i.path, dst: toDst(i.rel), size: i.size, rel: i.rel };
    if (!d) { plan.create.push(job); if (!i.dir) plan.bytes += i.size; continue; }
    if (d.dir !== i.dir) { plan.conflicts.push({ rel: i.rel, reason: i.dir ? 'a file is where the folder goes' : 'a folder is where the file goes' }); continue; }
    // replaced under the name the destination already has ("Photo.JPG" stays "Photo.JPG" on a FAT card)
    if (!i.dir && d.size !== i.size) { plan.replace.push({ ...job, dst: d.path }); plan.bytes += i.size; continue; }
    if (!i.dir) plan.same++;
  }
  if (del) {
    const gone = dstItems.filter((d) => !srcBy.has(key(d.rel)));
    const goneDirs = new Set(gone.filter((d) => d.dir).map((d) => key(d.rel)));
    const covered = (rel) => { const parts = key(rel).split('/'); for (let n = 1; n < parts.length; n++) if (goneDirs.has(parts.slice(0, n).join('/'))) return true; return false; };
    for (const d of gone) if (!covered(d.rel)) plan.remove.push({ rel: d.rel, path: d.path, dir: d.dir, size: d.size });
  }
  return plan;
}

// Carry the plan out. Removals happen last, once every copy is in place.
export async function runSync(dev, plan, { ui = null, purge = false, failFast = false } = {}) {
  const jobs = [...plan.create, ...plan.replace].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  // folders first within their own branch: a sorted list puts "a" before "a/b"
  const res = plan.direction === 'push'
    ? await runUpload(dev, jobs, { policy: 'overwrite', ui, failFast })
    : await runDownload(dev, jobs, { policy: 'overwrite', ui, failFast });
  res.removed = 0; res.kept = null;
  if (!plan.remove.length) return res;
  if (res.failed.length || plan.conflicts.length) { if (ui) ui.warn(`${res.failed.length ? 'some copies failed' : 'some items are in conflict'}: nothing was removed`); return res; }
  const tag = REMOVED_PREFIX + stamp();
  if (plan.direction === 'push') {
    const keep = joinPath(plan.device, tag);
    for (const r of plan.remove) {
      try {
        if (purge) await removeTree(dev.fs, r.path);
        else await dev.fs.move(r.path, joinPath(keep, r.rel));
        res.removed++;
        if (ui) ui.info(`${ui.c.red('−')} ${r.path}`);
      } catch (e) {
        const err = toCliError(e, r.path);
        if (fatal(err, failFast)) throw err;
        res.failed.push({ src: r.path, dst: null, error: err.toJSON() });
        if (ui) ui.warn(err.message);
      }
    }
    if (!purge && res.removed) res.kept = keep;
  } else {
    const keep = join(plan.local, tag);
    for (const r of plan.remove) {
      const p = join(plan.local, ...r.rel.split('/'));
      try {
        if (purge) rmSync(p, { recursive: true, force: true });
        else { const to = join(keep, ...r.rel.split('/')); mkdirSync(dirname(to), { recursive: true }); renameSync(p, to); }
        res.removed++;
        if (ui) ui.info(`${ui.c.red('−')} ${p}`);
      } catch (e) {
        res.failed.push({ src: p, dst: null, error: new CliError('failed', `${p}: ${e.message}`).toJSON() });
        if (ui) ui.warn(`${p}: ${e.message}`);
      }
    }
    if (!purge && res.removed) res.kept = keep;
  }
  return res;
}
