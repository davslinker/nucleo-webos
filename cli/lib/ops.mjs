/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Device-side operations shared by the CLI and the MCP server: path rules, tree walks, search, sizes, recursive
// copy and delete, the Recycle Bin. All of it goes through the core file layer (device.fs = nucleo-fs.js).
import { fsCore } from './core.mjs';
import { CliError, toCliError } from './errors.mjs';

const { normPath, dirOf, nameOf, joinPath } = fsCore;
export { normPath, dirOf, nameOf, joinPath };

export const HOME = '/data';                    // where a relative device path starts: the user's files
const TRASH_DB = '/system/config/trash.json';   // the Recycle Bin index every app of the web OS uses

// "Pictures/a.jpg" → "/data/Pictures/a.jpg"; ":/data/x" (the scp-like marker) → "/data/x"; "" → "/data".
// A backslash is a separator here (what a Windows user types, and what the devices' FAT cards treat as one): it can
// never smuggle a ".." past normPath.
export function devicePath(p, home = HOME) {
  let s = String(p == null ? '' : p).trim().replace(/\\/g, '/');
  if (s.startsWith(':')) s = s.slice(1);
  if (s.includes('\0')) throw new CliError('bad-path', 'a device path cannot contain NUL');
  s = undoMsysRewrite(s);
  if (/^[A-Za-z]:(\/|$)/.test(s)) {
    throw new CliError('bad-path', `${s}: that is a path on this computer, not on the device`, {
      hint: process.env.MSYSTEM ? 'Git Bash rewrites /data/...: write :/data/... or a path relative to /data (Pictures/a.jpg)' : 'device paths look like /data/Pictures or Pictures',
    });
  }
  if (!s || s === '.' || s === '~') return normPath(home);
  if (s.startsWith('~/')) s = home + s.slice(1);
  return normPath(s.startsWith('/') ? s : home + '/' + s);
}

// Git Bash (MSYS) turns an argument "/data/x" into "C:/Program Files/Git/data/x" before Node sees it. Its install
// folder is known (EXEPATH is <git>\bin or <git>\usr\bin): take that prefix back off, so /data/x means /data/x.
export function undoMsysRewrite(s, env = process.env) {
  if (!env.MSYSTEM || !env.EXEPATH || !/^[A-Za-z]:\//.test(s)) return s;
  const root = env.EXEPATH.replace(/\\/g, '/').replace(/\/+$/, '').replace(/\/(usr\/)?bin$/i, '');
  const low = s.toLowerCase(), r = root.toLowerCase();
  if (low === r) return '/';
  return low.startsWith(r + '/') ? s.slice(root.length) : s;
}

export const isHidden = (name) => name.startsWith('.');

// A name as a folder listing may hold it: never empty, ".", "..", or with a "/" (a listing that says otherwise is not
// followed: it could lead out of the folder, or round in a circle). A backslash is an ordinary character on the
// device (Linux keeps it in names); downloads check names against this computer's rules separately.
export const plainName = (n) => typeof n === 'string' && n !== '' && n !== '.' && n !== '..' && !n.includes('/') && !n.includes('\0');

// Is `p` the folder `root` or inside it?
export const within = (p, root) => root === '/' || p === root || p.startsWith(root + '/');

// Glob for names: * ? [abc] [!abc] [a-z] {a,b}; case-insensitive (the devices' cards are FAT). A "[" or "{" that
// is never closed is an ordinary character, so any text is a valid pattern.
export function globToRegExp(glob) {
  const g = [...String(glob)];
  const esc = (ch) => ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  let re = '', alt = 0;
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === '*') re += '.*';
    else if (ch === '?') re += '.';
    else if (ch === '[') {
      let j = i + 1;
      if (g[j] === '!' || g[j] === '^') j++;
      if (g[j] === ']') j++;                                       // "[]a]": a "]" first is part of the class
      while (j < g.length && g[j] !== ']') j++;
      if (j >= g.length) { re += '\\['; continue; }
      let body = '', k = i + 1;
      if (g[k] === '!' || g[k] === '^') { body += '^'; k++; }
      for (; k < j; k++) body += g[k] === '\\' || g[k] === ']' || (g[k] === '^' && body === '') ? '\\' + g[k] : g[k];
      re += '[' + body + ']';
      i = j;
    } else if (ch === '{' && g.indexOf('}', i + 1) > i) { alt++; re += '(?:'; }
    else if (ch === '}' && alt) { alt--; re += ')'; }
    else if (ch === ',' && alt) re += '|';
    else re += esc(ch);
  }
  try { return new RegExp('^' + re + '$', 'i'); } catch { return new RegExp('^' + g.map(esc).join('') + '$', 'i'); }
}

export async function statOrThrow(fs, p) {
  let st;
  try { st = await fs.stat(p); } catch (e) { throw toCliError(e, p); }
  if (!st) throw new CliError('not-found', `${p}: no such file or folder`, { path: p });
  return st;
}

// Depth-first walk under `root` (not included). visit(entry) with entry = {path, name, type, size, depth, …};
// return false from visit to not descend into a folder. Stops after `limit` entries (truncated: true).
export async function walk(fs, root, { maxDepth = Infinity, hidden = true, limit = Infinity, visit = null, signal = null } = {}) {
  const out = [];
  let truncated = false;
  async function rec(dir, depth) {
    if (signal && signal.aborted) throw new CliError('cancelled', 'interrupted');
    let entries;
    try { entries = await fs.list(dir); } catch (e) { throw toCliError(e, dir); }
    entries = entries.filter((e) => plainName(e && e.name));
    entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    for (const e of entries) {
      if (!hidden && isHidden(e.name)) continue;
      if (out.length >= limit) { truncated = true; return; }
      const entry = { ...e, path: joinPath(dir, e.name), depth };
      out.push(entry);
      const go = visit ? await visit(entry) : true;
      if (e.type === 'dir' && go !== false && depth + 1 < maxDepth) await rec(entry.path, depth + 1);
      if (truncated) return;
    }
  }
  await rec(normPath(root), 0);
  return { entries: out, truncated };
}

// A nested tree for display / JSON: {name, path, type, size, children?}.
export async function tree(fs, root, { maxDepth = 3, hidden = false, limit = 2000 } = {}) {
  const st = await statOrThrow(fs, root);
  const top = { name: nameOf(root) || '/', path: root, type: st.type, size: st.size || 0 };
  if (st.type !== 'dir') return { tree: top, truncated: false, count: 0 };
  const byPath = new Map([[root, top]]);
  const { entries, truncated } = await walk(fs, root, { maxDepth, hidden, limit });
  for (const e of entries) {
    const node = { name: e.name, path: e.path, type: e.type, size: e.size || 0 };
    if (e.protected) node.protected = true;
    const parent = byPath.get(dirOf(e.path));
    if (parent) (parent.children ||= []).push(node);
    if (e.type === 'dir') byPath.set(e.path, node);
  }
  return { tree: top, truncated, count: entries.length };
}

export async function find(fs, root, { name = null, type = null, minSize = null, maxSize = null, maxDepth = Infinity, hidden = false, limit = 1000 } = {}) {
  await statOrThrow(fs, root);
  const re = name ? globToRegExp(name) : null;
  const hits = [];
  let truncated = false;
  await walk(fs, root, {
    maxDepth, hidden,
    visit: (e) => {
      if (truncated) return false;
      const ok = (!re || re.test(e.name)) && (!type || e.type === type) &&
        (minSize == null || (e.type === 'file' && e.size >= minSize)) && (maxSize == null || (e.type === 'file' && e.size <= maxSize));
      if (ok) { if (hits.length >= limit) { truncated = true; return false; } hits.push({ path: e.path, type: e.type, size: e.size || 0 }); }
      return true;
    },
  });
  return { results: hits, truncated };
}

export async function usage(fs, root) {
  const st = await statOrThrow(fs, root);
  if (st.type !== 'dir') return { path: root, bytes: st.size || 0, files: 1, folders: 0 };
  let bytes = 0, files = 0, folders = 0;
  await walk(fs, root, { visit: (e) => { if (e.type === 'dir') folders++; else { files++; bytes += e.size || 0; } } });
  return { path: root, bytes, files, folders };
}

// Copy on the device: a file (the device's own copy where it has one) or a whole folder.
// decide(dst, entry, existing) → 'write' | 'skip' for each file already at the destination (merging into a folder);
// without it, `overwrite` decides for all.
export async function copyTree(fs, from, to, { overwrite = false, onItem = null, decide = null } = {}) {
  const st = await statOrThrow(fs, from);
  if (within(to.toLowerCase(), from.toLowerCase())) throw new CliError('usage', `cannot copy ${from} into itself`);
  if (st.type !== 'dir') {
    try { await fs.copy(from, to, { overwrite }); } catch (e) { throw toCliError(e, to); }
    if (onItem) onItem(to);
    return { files: 1, folders: 0 };
  }
  let files = 0, folders = 1;
  try { await fs.mkdirp(to); } catch (e) { throw toCliError(e, to); }
  const { entries } = await walk(fs, from);
  for (const e of entries) {
    const dst = joinPath(to, e.path.slice(from.length));
    try {
      if (e.type === 'dir') { await fs.mkdirp(dst); folders++; }
      else {
        let ow = overwrite;
        if (decide) {
          const there = await fs.stat(dst).catch(() => null);
          if (there && there.type === 'dir') throw new CliError('exists', `${dst}: a folder is in the way of this file`, { path: dst });
          if (there) { if ((await decide(dst, e, there)) === 'skip') continue; ow = true; }
        }
        await fs.copy(e.path, dst, { overwrite: ow }); files++; if (onItem) onItem(dst);
      }
    } catch (err) { throw toCliError(err, dst); }
  }
  return { files, folders };
}

// Delete for good, folders included (deepest first). Protected files make it fail where they are.
export async function removeTree(fs, p, { onItem = null } = {}) {
  const st = await statOrThrow(fs, p);
  let files = 0, folders = 0;
  if (st.type === 'dir') {
    const { entries } = await walk(fs, p);
    for (const e of entries.reverse()) {
      try { await fs.remove(e.path); } catch (err) { throw toCliError(err, e.path); }
      if (e.type === 'dir') folders++; else files++;
      if (onItem) onItem(e.path);
    }
  }
  try { if (!(await fs.remove(p))) throw new CliError('not-found', `${p}: no such file or folder`, { path: p }); } catch (err) { throw toCliError(err, p); }
  if (st.type === 'dir') folders++; else files++;
  return { files, folders };
}

// ── Recycle Bin (the same index File Commander and the Recycle Bin app use) ──
// The core answers null for an index it could not read; say why (not paired, offline…) when the device said.
async function loadTrash(fs) {
  let db;
  try { db = await fs.trashIndex(); } catch (e) { throw toCliError(e, TRASH_DB); }
  if (db) return db;
  try { await fs.read(TRASH_DB); } catch (e) { throw toCliError(e, TRASH_DB); }
  throw new CliError('failed', 'the Recycle Bin index could not be read');
}

// The Recycle Bin keeps this many items; trashing one more ERASES the oldest for good (nucleo-fs.js TRASH_CAP —
// tests/cli.test.mjs checks the two agree). Every "to the Recycle Bin" here checks first.
export const TRASH_CAP = 20;

// How many of the oldest items trashing `n` more would erase for good.
export async function trashOverflow(fs, n = 1) {
  const items = await trashList(fs);
  return Math.max(0, items.length + n - TRASH_CAP);
}

// The entry for `p` in its folder. On a FAT card "photo.jpg" IS "Photo.JPG": then the device's own spelling comes
// back. Whether this device folds case is asked of the device itself (it finds "photo.jpg" or it does not), so a
// device whose storage tells the two apart keeps them apart.
export async function entryCI(fs, p) {
  let list;
  try { list = await fs.list(dirOf(p)); } catch (e) { if (toCliError(e, p).code === 'not-found') return null; throw toCliError(e, p); }
  const exact = list.find((e) => e.name === nameOf(p));
  if (exact) return exact;
  const want = nameOf(p).toLowerCase();
  const folded = list.find((e) => e.name.toLowerCase() === want);
  if (!folded) return null;
  return (await foldsCase(fs, p, folded)) ? folded : null;
}

// Does the device find `p` though its folder lists it as `entry.name`, another spelling? A FAT card does; most other
// file systems do not. Asked by opening it under that spelling (a stat would not do: where the device has no stat
// route the core compares the listing's names itself, exactly).
export async function foldsCase(fs, p, entry) {
  try {
    if (entry.type === 'dir') {
      // a missing folder lists as empty: only a listing that differs from the real one says "not the same folder"
      if ((await fs.list(p)).length) return true;
      return (await fs.list(joinPath(dirOf(p), entry.name))).length === 0;
    }
    const b = entry.size > 0 ? await fs.readRange(p, 0, 0) : await fs.read(p);
    return b != null;
  } catch { return false; }
}

export async function trashList(fs) {
  const db = await loadTrash(fs);
  return (db.items || []).map((i, n) => ({ id: n + 1, name: i.name, orig: i.orig, trash: i.trash, deleted: i.ts ? new Date(i.ts).toISOString() : null }));
}

// Find a bin item by its list number, its original path or its name (the newest wins).
function pickItem(items, key) {
  const k = String(key);
  if (/^\d+$/.test(k)) return items[Number(k) - 1] || null;
  const p = k.startsWith('/') ? normPath(k) : null;
  if (p) return items.find((i) => i.trash === p) || items.find((i) => i.orig === p) || null;   // a bin path is unique
  return items.find((i) => i.name === k) || null;
}

// accept(item): a last check on the item actually picked (the MCP server's root), made on the index as read here.
export async function trashRestore(fs, key, { to = null, overwrite = false, accept = null } = {}) {
  const db = await loadTrash(fs);
  const item = pickItem(db.items || [], key);
  if (!item || (accept && !accept(item))) throw new CliError('not-found', `nothing in the Recycle Bin matches "${key}"`, { hint: 'see the list with: nucleo trash ls' });
  let dest = to ? normPath(to) : item.orig;
  if (to) {
    const st = await fs.stat(dest).catch(() => null);                // "--to Documents/": into that folder
    if ((st && st.type === 'dir') || /\/$/.test(String(to))) dest = joinPath(dest, item.name);
  }
  if (!item.trash) throw new CliError('failed', `${item.name}: this entry was removed by the device itself and cannot be restored from here`);
  // an edited index cannot turn a restore into a move of any file of the device: only what lies in a bin comes back
  if (!inBin(item.trash)) throw new CliError('denied', `${item.name}: its Recycle Bin entry points outside the Recycle Bin (${item.trash})`);
  try { await fs.move(normPath(item.trash), dest, { overwrite }); } catch (e) { throw toCliError(e, dest); }
  db.items = db.items.filter((i) => i !== item);
  try { await fs.write(TRASH_DB, JSON.stringify(db)); } catch (e) { throw toCliError(e, TRASH_DB); }
  return { restored: dest, name: item.name };
}

// A path inside one of the Recycle Bins: the web OS's two (/system/.trash, with accounts or a protected /system the
// one in /system/config/.trash) or a device's own (".nucleos-trash" at the top of a card, the Handheld's).
export function inBin(p) {
  if (typeof p !== 'string' || !p) return false;
  let n;
  try { n = normPath(p); } catch { return false; }
  const d = dirOf(n);
  return d === '/system/.trash' || d === '/system/config/.trash' || /^\/[^/]+\/\.nucleos-trash$/.test(d);
}

export async function trashEmpty(fs) {
  const db = await loadTrash(fs);
  let removed = 0;
  const keep = [];
  for (const i of db.items || []) {
    // only what lies inside a bin folder: an edited index cannot make this delete anything else
    if (typeof i.trash === 'string' && /^\/system\/(config\/)?\.trash\//.test(normPath(i.trash))) {
      try { await removeTree(fs, normPath(i.trash)); removed++; } catch (e) { if (e.code !== 'not-found') { keep.push(i); continue; } removed++; }
    } else keep.push(i);
  }
  db.items = keep;
  try { await fs.write(TRASH_DB, JSON.stringify(db)); } catch (e) { throw toCliError(e, TRASH_DB); }
  return { removed, kept: keep.length };
}
