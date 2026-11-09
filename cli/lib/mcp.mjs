/* SPDX-License-Identifier: AGPL-3.0-or-later */
// `nucleo mcp`: a Model Context Protocol server over stdio that lets an AI assistant work with the files of a
// NucleoOS device — browse, read (text, images, byte ranges), search, write, edit, copy, move, delete to the Recycle
// Bin, restore — through the same core file layer as the CLI and the web OS.
//
// Safety, by default:
//   • confined to one device folder (--root, default /data: the user's files, never the OS);
//   • "delete" goes to the Recycle Bin; erasing for good needs --allow-permanent-delete;
//   • --read-only exposes only the tools that cannot change anything;
//   • the computer's own disk is out of reach unless --local-root names the one folder that may be used;
//   • the assistant never sees or sends a PIN or password: the session is the one `nucleo connect` saved;
//   • every tool carries MCP annotations (read-only / destructive / idempotent) so the client can ask the user.
// stdout carries JSON-RPC only; diagnostics go to stderr.
import { createInterface } from 'node:readline';
import { openAsBlob, realpathSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { CliError, httpError, toCliError } from './errors.mjs';
import * as ops from './ops.mjs';
import { downloadFile, localSafe } from './transfer.mjs';
import { human } from './ui.mjs';
import { VERSION } from './version.mjs';

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const TEXT_MAX = 256 * 1024;          // bytes of text per read_file call (more: page with offset)
const READ_HARD_MAX = 1024 * 1024;
const IMAGE_MAX = 3 * 1024 * 1024;
const RESOURCE_MAX = 5 * 1024 * 1024;
const LIST_MAX = 1000;

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  txt: 'text/plain', md: 'text/markdown', json: 'application/json', csv: 'text/csv', html: 'text/html', htm: 'text/html', css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript', xml: 'application/xml', yaml: 'application/yaml', yml: 'application/yaml', ini: 'text/plain',
  log: 'text/plain', py: 'text/x-python', c: 'text/x-c', h: 'text/x-c', cpp: 'text/x-c++', lua: 'text/x-lua', sh: 'text/x-shellscript',
  pdf: 'application/pdf', zip: 'application/zip', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4',
};
const extOf = (p) => (/\.([a-z0-9]+)$/i.exec(p) || [])[1]?.toLowerCase() || '';
const mimeOf = (p) => MIME[extOf(p)] || 'application/octet-stream';
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

// ── tool table ──
const S = {
  path: (d) => ({ type: 'string', description: d }),
  bool: (d, def) => ({ type: 'boolean', description: d, default: def }),
  int: (d, min, max, def) => ({ type: 'integer', description: d, minimum: min, ...(max != null ? { maximum: max } : {}), ...(def != null ? { default: def } : {}) }),
};
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = (destructive, idempotent) => ({ readOnlyHint: false, destructiveHint: destructive, idempotentHint: idempotent, openWorldHint: false });
const PATH_DOC = 'Device path. Relative paths start in the server\'s root folder; absolute paths must stay inside it.';

function toolDefs({ readOnly, allowPermanentDelete, localRoot }) {
  const t = [
    { name: 'device_info', title: 'Device info', description: 'The connected NucleoOS device: name, OS version, edition, free space, file features, and the folder this server may use.', inputSchema: obj({}), annotations: RO },
    { name: 'list_directory', title: 'List folder', description: 'Files and folders in one device folder, with sizes. Folders end with "/".', inputSchema: obj({ path: S.path(PATH_DOC + ' Default: the root.'), show_hidden: S.bool('Include names starting with "."', false) }), annotations: RO },
    { name: 'directory_tree', title: 'Folder tree', description: 'A folder and its sub-folders as a tree, a few levels deep. Use it to get oriented; prefer search_files to find something specific.', inputSchema: obj({ path: S.path(PATH_DOC), depth: S.int('Levels to descend', 1, 6, 2), max_entries: S.int('Stop after this many entries', 1, 5000, 500) }), annotations: RO },
    { name: 'get_file_info', title: 'File info', description: 'Type and size of a file or folder (and, where the device says, whether it is protected).', inputSchema: obj({ path: S.path(PATH_DOC) }, ['path']), annotations: RO },
    { name: 'read_file', title: 'Read file', description: 'Read a device file. Text comes back as text; PNG/JPEG/GIF/WebP images as images; other binary data as base64. Large files are read in pages: pass the returned next_offset as offset.', inputSchema: obj({ path: S.path(PATH_DOC), offset: S.int('Byte offset to start at', 0, null, 0), length: S.int('Bytes to read (max 1 MiB)', 1, READ_HARD_MAX, TEXT_MAX), encoding: { type: 'string', enum: ['auto', 'text', 'base64'], default: 'auto', description: 'auto: text when the bytes are UTF-8, image for images, else base64' } }, ['path']), annotations: RO },
    { name: 'search_files', title: 'Search files', description: 'Find files and folders by name pattern (glob: * ? [abc] {a,b}, case-insensitive), type and size, recursively.', inputSchema: obj({ path: S.path(PATH_DOC + ' Default: the root.'), pattern: { type: 'string', description: 'Name glob, e.g. "*.txt" or "IMG_*.{jpg,png}"' }, type: { type: 'string', enum: ['file', 'dir'] }, min_size: S.int('Minimum size in bytes', 0), max_size: S.int('Maximum size in bytes', 0), max_depth: S.int('Folder levels to descend', 1, 32, 12), max_results: S.int('Stop after this many results', 1, 5000, 200) }), annotations: RO },
    { name: 'disk_usage', title: 'Disk usage', description: 'Free space on the device, and optionally the total size, file and folder count of one folder.', inputSchema: obj({ path: S.path(PATH_DOC + ' Optional: measure this folder too.') }), annotations: RO },
    { name: 'list_trash', title: 'List Recycle Bin', description: 'Items in the device\'s Recycle Bin, newest first, with their original paths.', inputSchema: obj({}), annotations: RO },
  ];
  if (!readOnly) {
    t.push(
      { name: 'write_file', title: 'Write file', description: allowPermanentDelete ? 'Create or replace a device file. Atomic: if anything fails the old file stays. Folders are created as needed. Refuses to replace an existing file unless overwrite is true; a replaced file is gone.' : 'Create or replace a device file. Atomic: if anything fails the old file stays. Folders are created as needed. Refuses to replace an existing file unless overwrite is true; the replaced version goes to the Recycle Bin.', inputSchema: obj({ path: S.path(PATH_DOC), content: { type: 'string', description: 'The file content (text, or base64 with encoding "base64")' }, encoding: { type: 'string', enum: ['text', 'base64'], default: 'text' }, overwrite: S.bool('Replace an existing file', false) }, ['path', 'content']), annotations: WRITE(true, true) },
      { name: 'edit_file', title: 'Edit text file', description: 'Replace exact text in a UTF-8 file. Each old_text must occur exactly once. Applied atomically; dry_run shows the result without saving.', inputSchema: obj({ path: S.path(PATH_DOC), edits: { type: 'array', minItems: 1, items: obj({ old_text: { type: 'string', minLength: 1 }, new_text: { type: 'string' } }, ['old_text', 'new_text']) }, dry_run: S.bool('Only show what would change', false) }, ['path', 'edits']), annotations: WRITE(true, false) },
      { name: 'create_directory', title: 'Create folder', description: 'Create a folder and any missing parents. Succeeds if it already exists.', inputSchema: obj({ path: S.path(PATH_DOC) }, ['path']), annotations: WRITE(false, true) },
      { name: 'move', title: 'Move or rename', description: 'Move or rename a file or folder on the device. Refuses to replace an existing target unless overwrite is true (never a folder)' + (allowPermanentDelete ? '.' : '; a replaced file goes to the Recycle Bin.'), inputSchema: obj({ from: S.path(PATH_DOC), to: S.path(PATH_DOC), overwrite: S.bool('Replace an existing file at the target', false) }, ['from', 'to']), annotations: WRITE(true, false) },
      { name: 'copy', title: 'Copy', description: 'Copy a file or a whole folder on the device. Refuses to replace an existing target unless overwrite is true' + (allowPermanentDelete ? '.' : ' (a replaced file goes to the Recycle Bin; a folder is never copied over an existing one).'), inputSchema: obj({ from: S.path(PATH_DOC), to: S.path(PATH_DOC), overwrite: S.bool('Replace existing files at the target', false) }, ['from', 'to']), annotations: WRITE(true, true) },
      { name: 'delete', title: 'Delete', description: allowPermanentDelete ? 'Move a file or folder to the Recycle Bin (restorable). permanent=true erases it for good.' : 'Move a file or folder to the Recycle Bin, where restore_from_trash can bring it back.', inputSchema: obj(allowPermanentDelete ? { path: S.path(PATH_DOC), permanent: S.bool('Erase for good instead of the Recycle Bin', false) } : { path: S.path(PATH_DOC) }, ['path']), annotations: WRITE(true, false) },
      { name: 'restore_from_trash', title: 'Restore from Recycle Bin', description: 'Put a Recycle Bin item back where it was (or at "to"). Identify it by its list number, original path or name.', inputSchema: obj({ item: { type: 'string', description: 'Number from list_trash, original path, or name' }, to: S.path('Optional new location'), overwrite: S.bool('Replace a file now at that location', false) }, ['item']), annotations: WRITE(true, false) },
    );
  }
  if (localRoot && !readOnly) {
    t.push({ name: 'download_to_computer', title: 'Copy device → computer', description: `Copy a device file to this computer, inside ${localRoot}. Resumes an interrupted download.${allowPermanentDelete ? '' : ' Never replaces a file already there.'}`, inputSchema: obj({ device_path: S.path(PATH_DOC), local_path: { type: 'string', description: `Path relative to ${localRoot}` }, ...(allowPermanentDelete ? { overwrite: S.bool('Replace an existing local file (it is gone for good)', false) } : {}) }, ['device_path', 'local_path']), annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } });
    t.push({ name: 'upload_from_computer', title: 'Copy computer → device', description: `Copy a file from this computer (inside ${localRoot}) to the device. Atomic on the device side.`, inputSchema: obj({ local_path: { type: 'string', description: `Path relative to ${localRoot}` }, device_path: S.path(PATH_DOC), overwrite: S.bool('Replace an existing device file', false) }, ['local_path', 'device_path']), annotations: WRITE(true, true) });
  }
  return t;
}

// ── a minimal JSON Schema check for the shapes above (types, required, enum, bounds, no extra keys) ──
function check(schema, v, at = 'arguments') {
  if (schema.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return `${at} must be an object`;
    for (const k of schema.required || []) if (!Object.hasOwn(v, k)) return `${at}.${k} is required`;
    for (const [k, x] of Object.entries(v)) {
      const s = schema.properties && Object.hasOwn(schema.properties, k) ? schema.properties[k] : null;
      if (!s) { if (schema.additionalProperties === false) return `${at}.${k} is not a known argument`; continue; }
      const e = check(s, x, `${at}.${k}`); if (e) return e;
    }
    return null;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(v)) return `${at} must be an array`;
    if (schema.minItems && v.length < schema.minItems) return `${at} needs at least ${schema.minItems} item(s)`;
    for (let i = 0; i < v.length; i++) { const e = check(schema.items, v[i], `${at}[${i}]`); if (e) return e; }
    return null;
  }
  if (schema.type === 'integer' && !Number.isInteger(v)) return `${at} must be an integer`;
  if (schema.type === 'string' && typeof v !== 'string') return `${at} must be a string`;
  if (schema.type === 'boolean' && typeof v !== 'boolean') return `${at} must be true or false`;
  if (schema.enum && !schema.enum.includes(v)) return `${at} must be one of ${schema.enum.join(', ')}`;
  if (schema.minimum != null && v < schema.minimum) return `${at} must be ≥ ${schema.minimum}`;
  if (schema.maximum != null && v > schema.maximum) return `${at} must be ≤ ${schema.maximum}`;
  if (schema.minLength && v.length < schema.minLength) return `${at} must not be empty`;
  return null;
}

const ok = (text, data) => ({ content: [{ type: 'text', text }], ...(data !== undefined ? { structuredContent: data } : {}) });
const fail = (err) => ({ content: [{ type: 'text', text: `Error (${err.code}): ${err.message}${err.hint ? `\nHint: ${err.hint}` : ''}` }], structuredContent: { error: err.toJSON() }, isError: true });

// A file, or bytes [start, end) of it, read as a stream and never held past what was asked: what a device announces
// is not trusted, and one that sends more (a whole file for a Range, gigabytes for a small file) is cut off here,
// before it can fill the memory.
async function readCapped(dev, p, max, { start = 0, end = null } = {}) {
  const ctl = new AbortController();
  let r;
  try {
    r = await dev.fetch('/api/fs/read?path=' + encodeURIComponent(p), { headers: end != null ? { Range: `bytes=${start}-${end - 1}` } : {}, signal: ctl.signal });
  } catch (e) { throw toCliError(e, p); }
  if (r.status === 404) { await r.body?.cancel().catch(() => {}); throw new CliError('not-found', `${p}: no such file`); }
  if (!r.ok) throw await httpError(r, p);
  const want = end != null ? end - start : null;
  let skip = end != null && r.status !== 206 ? start : 0;      // the Range was ignored: the bytes before it are dropped
  const parts = [];
  let kept = 0;
  try {
    for await (const chunk of r.body || []) {
      let c = chunk;
      if (skip) { const d = Math.min(skip, c.length); skip -= d; c = c.subarray(d); }
      if (want != null && kept + c.length > want) c = c.subarray(0, want - kept);
      kept += c.length;
      if (kept > max) throw new CliError('too-large', `${p}: larger than the ${human(max)} this tool returns`);
      parts.push(c);
      if (want != null && kept >= want) break;
    }
  } finally { ctl.abort(); }
  return new Uint8Array(Buffer.concat(parts));
}

function renderEntries(entries) {
  return entries.map((e) => (e.type === 'dir' ? `${e.name}/` : `${e.name}  (${human(e.size)})`) + (e.protected ? '  [protected]' : '')).join('\n');
}

export function createMcpServer({ deviceFactory, root = ops.HOME, readOnly = false, allowPermanentDelete = false, localRoot = null, notify = null, log = (m) => process.stderr.write(`[nucleo mcp] ${m}\n`) } = {}) {
  const ROOT = ops.normPath(root);
  // Recycle Bin items this server shows and restores: deleted from inside the root, and kept inside a bin (the bin
  // is shared with everything else on the device, and its index is a file anyone on the device can edit)
  const mineInBin = (i) => { try { return ops.within(ops.normPath(i.orig || '/'), ROOT) && ops.inBin(i.trash); } catch { return false; } };
  const tools = toolDefs({ readOnly, allowPermanentDelete, localRoot });
  const byName = new Map(tools.map((t) => [t.name, t]));
  let dev = null;
  let current = null;                  // the device as seen by the tool call running now (its own cancel signal)
  let protocol = PROTOCOL_VERSIONS[0];

  const base = () => {
    if (!dev) {
      try { dev = deviceFactory(); }
      catch (e) { throw toCliError(e); }
    }
    return dev;
  };
  const device = () => {
    if (current) return current;
    return base();
  };
  // A device path the assistant gave → absolute, and inside ROOT.
  const P = (p, { allowRoot = true } = {}) => {
    const abs = ops.devicePath(p == null || p === '' ? ROOT : p, ROOT);
    if (!ops.within(abs, ROOT)) throw new CliError('denied', `${abs} is outside the folder this server may use (${ROOT})`, { hint: 'use paths inside ' + ROOT });
    if (!allowRoot && abs === ROOT) throw new CliError('denied', `refusing to change the root folder ${ROOT} itself`);
    return abs;
  };
  // A local path the assistant gave → absolute, inside --local-root. Links and junctions are resolved on the deepest
  // part that exists (the missing rest is appended as is), so "link/new/f.txt" cannot climb out through "link".
  const L = (p) => {
    if (!localRoot) throw new CliError('denied', 'access to this computer\'s files is off (start the server with --local-root <folder>)');
    if (typeof p !== 'string' || !p || p.includes('\0')) throw new CliError('bad-path', 'local_path is empty');
    const base = realpathSync(localRoot);
    // a network path (\\host\share, //host/share, \\?\...) is refused before anything touches it: on Windows merely
    // resolving one makes the computer contact that host. Then the path is checked as text, and only then are links
    // and junctions resolved (realpath) for the part that exists.
    if (/^[\\/]{2}/.test(p)) throw new CliError('denied', `${p} is outside ${localRoot}`);
    const abs = resolve(base, p);
    const lexical = relative(base, abs);
    if (lexical === '' || lexical === '..' || lexical.startsWith('..' + sep) || isAbsolute(lexical)) throw new CliError('denied', `${p} is outside ${localRoot}`);
    if (!lexical.split(sep).every(localSafe)) throw new CliError('bad-path', `${p}: not a name this computer can hold safely`);
    let probe = abs;
    const missing = [];
    for (;;) {
      try { probe = realpathSync(probe); break; } catch {
        const up = dirname(probe);
        if (up === probe) throw new CliError('bad-path', `${p}: not a usable path`);
        missing.unshift(basename(probe));
        probe = up;
      }
    }
    const real = missing.length ? join(probe, ...missing) : probe;
    const rel = relative(base, real);
    if (rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new CliError('denied', `${p} is outside ${localRoot}`);
    return real;
  };
  // Without --allow-permanent-delete nothing the assistant does may destroy a file for good: a file about to be
  // replaced goes to the Recycle Bin first, and only while the bin has room (a full bin erases its oldest item).
  const setAside = async (p) => {
    if (allowPermanentDelete) return;
    const fs = device().fs;
    if (await ops.trashOverflow(fs, 1) > 0) {
      throw new CliError('denied', `replacing ${p} would push the oldest Recycle Bin item out for good (the bin keeps ${ops.TRASH_CAP})`, { hint: 'ask the user to empty or restore Recycle Bin items, or write to a new name' });
    }
    await fs.trash(p).catch((e) => { throw toCliError(e, p); });
  };

  const run = {
    async device_info() {
      const d = device();
      const [s, caps, auth] = await Promise.all([d.status(), d.caps(), d.authStatus()]);
      const st = s.storage || {};
      const data = {
        device: d.alias || d.host, url: d.base, os: s.os, version: s.version, edition: caps.edition,
        allowed: auth.paired, access: auth.method, free_bytes: Number(st.free_bytes) || null, total_bytes: Number(st.total_bytes) || null,
        features: (caps.caps || []).filter((c) => c.startsWith('fs.') || c.startsWith('users.')), root: ROOT, read_only: readOnly,
        permanent_delete: allowPermanentDelete, local_root: localRoot,
      };
      const text = [`${data.device}: NucleoOS ${data.version || '?'}${data.edition ? ` (${data.edition})` : ''} at ${data.url}`,
        `access: ${auth.paired ? 'allowed' : 'NOT paired — run `nucleo connect` in a terminal'}`,
        data.total_bytes ? `storage: ${human(data.free_bytes)} free of ${human(data.total_bytes)}` : 'storage: not reported',
        `this server may use: ${ROOT}${readOnly ? ' (read-only)' : ''}; delete → ${allowPermanentDelete ? 'Recycle Bin, or erase with permanent=true' : 'Recycle Bin only'}`,
        localRoot ? `computer folder for transfers: ${localRoot}` : 'transfers with this computer: off'].join('\n');
      return ok(text, data);
    },
    async list_directory({ path, show_hidden = false }) {
      const p = P(path);
      const st = await ops.statOrThrow(device().fs, p);
      if (st.type !== 'dir') throw new CliError('usage', `${p} is a file`, { hint: 'use get_file_info or read_file' });
      let entries = (await device().fs.list(p).catch((e) => { throw toCliError(e, p); })).filter((e) => show_hidden || !ops.isHidden(e.name));
      entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
      const truncated = entries.length > LIST_MAX;
      entries = entries.slice(0, LIST_MAX).map(({ has_subdirs, ...e }) => e);
      const text = `${p}/ — ${entries.length}${truncated ? '+' : ''} item(s)\n` + (renderEntries(entries) || '(empty)') + (truncated ? `\n… more than ${LIST_MAX}; use search_files to narrow down` : '');
      return ok(text, { path: p, entries, truncated });
    },
    async directory_tree({ path, depth = 2, max_entries = 500 }) {
      const p = P(path);
      const r = await ops.tree(device().fs, p, { maxDepth: depth, limit: max_entries });
      const lines = [r.tree.path + '/'];
      const draw = (n, pre) => (n.children || []).forEach((k, i, a) => {
        const last = i === a.length - 1;
        lines.push(`${pre}${last ? '└── ' : '├── '}${k.type === 'dir' ? k.name + '/' : `${k.name} (${human(k.size)})`}`);
        if (k.type === 'dir') draw(k, pre + (last ? '    ' : '│   '));
      });
      draw(r.tree, '');
      if (r.truncated) lines.push(`… stopped at ${max_entries} entries`);
      return ok(lines.join('\n'), r);
    },
    async get_file_info({ path }) {
      const p = P(path);
      const st = await ops.statOrThrow(device().fs, p);
      const data = { path: p, ...st, mime: st.type === 'file' ? mimeOf(p) : null };
      return ok(`${p}: ${st.type}${st.type === 'file' ? `, ${human(st.size)} (${st.size} bytes), ${data.mime}` : ''}${st.protected ? ', protected' : ''}`, data);
    },
    async read_file({ path, offset = 0, length = TEXT_MAX, encoding = 'auto' }) {
      const p = P(path);
      const fs = device().fs;
      const st = await ops.statOrThrow(fs, p);
      if (st.type !== 'file') throw new CliError('usage', `${p} is a folder`, { hint: 'use list_directory' });
      const size = st.size || 0;
      const mime = mimeOf(p);
      if (encoding === 'auto' && IMAGE_TYPES.has(mime) && offset === 0) {
        if (size > IMAGE_MAX) throw new CliError('too-large', `${p}: image of ${human(size)} is over the ${human(IMAGE_MAX)} the server returns`, { hint: localRoot ? 'use download_to_computer' : 'read it with encoding "base64" in pages' });
        const b = await readCapped(device(), p, IMAGE_MAX);
        return { content: [{ type: 'image', data: Buffer.from(b).toString('base64'), mimeType: mime }, { type: 'text', text: `${p} (${mime}, ${human(size)})` }], structuredContent: { path: p, size, mime, encoding: 'image' } };
      }
      if (offset > size) throw new CliError('usage', `offset ${offset} is past the end of the file (${size} bytes)`);
      const end = Math.min(size, offset + length);
      let bytes;
      if (size === 0 || offset === end) bytes = new Uint8Array(0);
      else if (offset === 0 && end === size) bytes = await readCapped(device(), p, end);
      else {
        bytes = await readCapped(device(), p, end - offset, { start: offset, end });
      }
      let enc = encoding, text;
      if (enc !== 'base64') {
        try {
          text = new TextDecoder('utf-8', { fatal: enc === 'auto' }).decode(bytes);
          if (enc === 'auto' && text.includes('\0')) throw new Error('binary');
          enc = 'text';
        } catch {
          // a page boundary may cut a multi-byte character: retry without the last 1-3 bytes before calling it binary
          let fixed = null;
          for (let cut = 1; cut <= 3 && end < size && !fixed; cut++) { try { fixed = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytes.length - cut)); bytes = bytes.subarray(0, bytes.length - cut); } catch {} }
          if (fixed != null && !fixed.includes('\0')) { text = fixed; enc = 'text'; } else enc = 'base64';
        }
      }
      if (enc === 'base64') text = Buffer.from(bytes).toString('base64');
      const next = offset + bytes.length < size ? offset + bytes.length : null;
      const meta = { path: p, size, offset, bytes: bytes.length, encoding: enc, mime, next_offset: next };
      const note = next != null ? `\n\n[bytes ${offset}–${offset + bytes.length - 1} of ${size}; call read_file again with offset=${next} for the rest]` : '';
      return ok((enc === 'base64' ? `[base64, ${mime}]\n` : '') + text + note, meta);
    },
    async search_files({ path, pattern, type, min_size, max_size, max_depth = 12, max_results = 200 }) {
      const p = P(path);
      const r = await ops.find(device().fs, p, { name: pattern || null, type: type || null, minSize: min_size ?? null, maxSize: max_size ?? null, maxDepth: max_depth, limit: max_results });
      const text = r.results.length ? r.results.map((h) => (h.type === 'dir' ? h.path + '/' : `${h.path}  (${human(h.size)})`)).join('\n') + (r.truncated ? `\n… more than ${max_results} results` : '') : 'No matches.';
      return ok(text, r);
    },
    async disk_usage({ path }) {
      const d = device();
      const s = await d.storage();
      const data = { free_bytes: s.free, total_bytes: s.total };
      let text = s.total != null ? `${human(s.free)} free of ${human(s.total)}` : 'The device does not report its free space.';
      if (path != null) {
        const u = await ops.usage(d.fs, P(path));
        Object.assign(data, { path: u.path, bytes: u.bytes, files: u.files, folders: u.folders });
        text += `\n${u.path}: ${human(u.bytes)} in ${u.files} files, ${u.folders} folders`;
      }
      return ok(text, data);
    },
    async list_trash() {
      // the same items, in the same order, that restore_from_trash numbers
      const items = (await ops.trashList(device().fs)).filter(mineInBin).map((i, n) => ({ ...i, id: n + 1 }));
      return ok(items.length ? items.map((i) => `${i.id}. ${i.orig}  (deleted ${String(i.deleted || '').slice(0, 16).replace('T', ' ')})`).join('\n') : 'The Recycle Bin is empty.', { items });
    },
    async write_file({ path, content, encoding = 'text', overwrite = false }) {
      let p = P(path, { allowRoot: false });
      const bytes = encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
      if (encoding === 'base64' && bytes.toString('base64').replace(/=+$/, '') !== content.replace(/\s+/g, '').replace(/=+$/, '')) throw new CliError('usage', 'content is not valid base64');
      const fs = device().fs;
      const st = await ops.entryCI(fs, p);
      if (st && st.type === 'dir') throw new CliError('exists', `${p} is a folder`);
      if (st && !overwrite) throw new CliError('exists', `${p} already exists`, { hint: 'pass overwrite: true to replace it' });
      if (st) { p = ops.joinPath(ops.dirOf(p), st.name); await setAside(p); }
      await fs.write(p, bytes, { overwrite: true }).catch((e) => { throw toCliError(e, p); });
      return ok(`${st ? 'Replaced' : 'Created'} ${p} (${human(bytes.length)})${st && !allowPermanentDelete ? '; the previous version is in the Recycle Bin' : ''}`, { path: p, bytes: bytes.length, replaced: !!st });
    },
    async edit_file({ path, edits, dry_run = false }) {
      const p = P(path, { allowRoot: false });
      const fs = device().fs;
      const st = await ops.statOrThrow(fs, p);
      if (st.type !== 'file') throw new CliError('usage', `${p} is a folder`);
      if (st.size > 2 * 1024 * 1024) throw new CliError('too-large', `${p} is too large to edit here (${human(st.size)})`);
      const raw = await readCapped(device(), p, 2 * 1024 * 1024);
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { throw new CliError('usage', `${p} is not a UTF-8 text file`); }
      let out = text;
      const changes = [];
      for (const [i, e] of edits.entries()) {
        const n = out.split(e.old_text).length - 1;
        if (n !== 1) throw new CliError('usage', `edit ${i + 1}: old_text occurs ${n} times (it must occur exactly once)`, { hint: n ? 'include more surrounding text' : 'read the file again: the text differs' });
        const at = out.indexOf(e.old_text);
        const line = out.slice(0, at).split('\n').length;
        out = out.slice(0, at) + e.new_text + out.slice(at + e.old_text.length);
        changes.push({ edit: i + 1, line, removed: e.old_text.split('\n').length, added: e.new_text.split('\n').length });
      }
      const diff = changes.map((c, i) => `@@ line ${c.line} @@\n` + edits[i].old_text.split('\n').map((l) => '- ' + l).join('\n') + '\n' + edits[i].new_text.split('\n').map((l) => '+ ' + l).join('\n')).join('\n');
      // an edit is reversible by the edit that swaps old and new text back: the file is not set aside
      if (!dry_run && out !== text) await fs.write(p, out).catch((e) => { throw toCliError(e, p); });
      return ok(`${dry_run ? 'Would change' : 'Changed'} ${p}:\n${diff}`, { path: p, changes, saved: !dry_run, bytes: Buffer.byteLength(out) });
    },
    async create_directory({ path }) {
      const p = P(path);
      const st = await device().fs.stat(p).catch(() => null);
      if (st && st.type !== 'dir') throw new CliError('exists', `${p}: a file has that name`);
      await device().fs.mkdirp(p).catch((e) => { throw toCliError(e, p); });
      return ok(st ? `${p}/ already exists` : `Created ${p}/`, { path: p, created: !st });
    },
    async move({ from, to, overwrite = false }) {
      const a = P(from, { allowRoot: false });
      let b = P(to, { allowRoot: false });
      const fs = device().fs;
      if (ops.within(b, a) && a !== b) throw new CliError('usage', `cannot move ${a} into itself`);
      await ops.statOrThrow(fs, a);
      const there = a.toLowerCase() === b.toLowerCase() ? null : await ops.entryCI(fs, b);   // a case-only rename is a rename
      if (there && there.type === 'dir') throw new CliError('exists', `${b} is a folder`, { hint: 'give the full new path, folder name included' });
      if (there && !overwrite) throw new CliError('exists', `${b} already exists`, { hint: 'pass overwrite: true to replace it' });
      if (there) { b = ops.joinPath(ops.dirOf(b), there.name); await setAside(b); }
      await fs.move(a, b, { overwrite: true }).catch((e) => { throw toCliError(e, e && e.code === 'exists' ? b : a); });
      return ok(`Moved ${a} → ${b}${there && !allowPermanentDelete ? ' (the file it replaced is in the Recycle Bin)' : ''}`, { from: a, to: b });
    },
    async copy({ from, to, overwrite = false }, op) {
      const a = P(from), b = P(to, { allowRoot: false });
      const fs = device().fs;
      const src = await ops.statOrThrow(fs, a);
      const there = await ops.entryCI(fs, b);
      if (there && !overwrite) throw new CliError('exists', `${b} already exists`, { hint: 'pass overwrite: true, or copy to a new name' });
      if (there && src.type === 'file') { if (there.type === 'dir') throw new CliError('exists', `${b} is a folder`); await setAside(ops.joinPath(ops.dirOf(b), there.name)); }
      // into an existing folder, files it already has would be replaced one by one: only where erasing is allowed
      // (else refused up front, never stopped halfway at the first file that exists)
      if (there && src.type === 'dir' && !allowPermanentDelete) throw new CliError('exists', `${b} already exists`, { hint: 'copy the folder to a new name' });
      const replaceInside = src.type === 'dir' && there && allowPermanentDelete;
      let n = 0;
      const r = await ops.copyTree(fs, a, b, { overwrite: replaceInside, onItem: () => op.progress(++n, null, `copied ${n} file(s)`) });
      return ok(`Copied ${a} → ${b} (${r.files} file(s))`, { from: a, to: b, ...r });
    },
    async delete({ path, permanent = false }, op) {
      const p = P(path, { allowRoot: false });
      if (p.split('/').length < 3) throw new CliError('denied', `${p}: refusing to delete a top-level folder`);
      if (permanent && !allowPermanentDelete) throw new CliError('denied', 'erasing for good is off on this server', { hint: 'the item can go to the Recycle Bin instead (permanent: false)' });
      const fs = device().fs;
      const st = await ops.statOrThrow(fs, p);
      if (permanent) {
        let n = 0;
        const r = await ops.removeTree(fs, p, { onItem: () => op.progress(++n, null, `erased ${n} item(s)`) });
        return ok(`Erased ${p} for good (${r.files} file(s), ${r.folders} folder(s))`, { path: p, permanent: true, ...r });
      }
      // a full Recycle Bin erases its oldest item to make room: that is an erase, and needs the server's permission
      if (!allowPermanentDelete && (await ops.trashOverflow(fs, 1)) > 0) {
        throw new CliError('denied', `the Recycle Bin is full (${ops.TRASH_CAP} items): deleting ${p} would erase its oldest item for good`, { hint: 'ask the user to empty or restore Recycle Bin items first' });
      }
      const entry = await fs.trash(p).catch((e) => { throw toCliError(e, p); });
      return ok(`Moved ${p}${st.type === 'dir' ? '/' : ''} to the Recycle Bin (restore_from_trash can bring it back)`, { path: p, permanent: false, trash: entry && entry.trash ? entry.trash : null });
    },
    async restore_from_trash({ item, to, overwrite = false }) {
      const fs = device().fs;
      const items = await ops.trashList(fs);
      const key = /^\d+$/.test(item) ? item : item.startsWith('/') ? P(item) : item;
      const mine = mineInBin;
      const shown = items.filter(mine);
      const target = /^\d+$/.test(key) ? shown[Number(key) - 1] : shown.find((i) => (key.startsWith('/') ? i.orig === key : i.name === key));
      if (!target || !mine(target) || !target.trash) throw new CliError('not-found', `nothing in the Recycle Bin matches "${item}"`, { hint: 'see list_trash' });
      let dest = to ? P(to, { allowRoot: false }) : P(target.orig, { allowRoot: false });
      if (to) { const d = await fs.stat(dest).catch(() => null); if (d && d.type === 'dir') dest = P(ops.joinPath(dest, target.name), { allowRoot: false }); }
      const there = await ops.entryCI(fs, dest);
      if (there && !overwrite) throw new CliError('exists', `${dest} exists now`, { hint: 'pass overwrite: true, or a new place with "to"' });
      if (there) { if (there.type === 'dir') throw new CliError('exists', `${dest} is a folder now`); dest = ops.joinPath(ops.dirOf(dest), there.name); await setAside(dest); }
      const r = await ops.trashRestore(fs, target.trash, { to: dest, overwrite: true, accept: (i) => i.trash === target.trash && mine(i) });
      return ok(`Restored ${r.restored}`, r);
    },
    async download_to_computer({ device_path, local_path, overwrite = false }, op) {
      const p = P(device_path);
      const local = L(local_path);
      const st = await ops.statOrThrow(device().fs, p);
      if (st.type !== 'file') throw new CliError('usage', `${p} is a folder: copy its files one by one`);
      if (existsSync(local) && !overwrite) throw new CliError('exists', `${local} already exists`, { hint: allowPermanentDelete ? 'pass overwrite: true' : 'save it under a new name' });
      mkdirSync(dirname(local), { recursive: true });
      const n = await downloadFile(device(), p, local, st.size, (done) => op.progress(done, st.size), st.mtime ?? null);
      return ok(`Saved ${p} to ${local} (${human(n)})`, { device_path: p, local_path: local, bytes: n });
    },
    async upload_from_computer({ local_path, device_path, overwrite = false }, op) {
      const local = L(local_path);
      let ls;
      try { ls = statSync(local); } catch { throw new CliError('not-found', `${local}: no such local file`); }
      if (!ls.isFile()) throw new CliError('usage', `${local} is not a file`);
      let p = P(device_path, { allowRoot: false });
      const d = device();
      const st = await ops.entryCI(d.fs, p);
      if (st && st.type === 'dir') throw new CliError('exists', `${p} is a folder: give the full file path`);
      if (st && !overwrite) throw new CliError('exists', `${p} already exists`, { hint: 'pass overwrite: true' });
      if (st) { p = ops.joinPath(ops.dirOf(p), st.name); await setAside(p); }
      let base = 0, inflight = 0;
      d.meter = (n) => { inflight += n; op.progress(Math.min(ls.size, base + inflight), ls.size); };
      try {
        await d.fs.write(p, await openAsBlob(local), { overwrite: true, onProgress: (at) => { base = at; inflight = 0; op.progress(at, ls.size); } });
      } catch (e) { throw toCliError(e, p); } finally { d.meter = null; }
      return ok(`Uploaded ${local} to ${p} (${human(ls.size)})`, { local_path: local, device_path: p, bytes: ls.size });
    },
  };

  // ── resources: device files as nucleo:///path ──
  const uriToPath = (uri) => {
    const m = /^nucleo:\/\/[^/]*(\/.*)$/.exec(String(uri));
    if (!m) throw new CliError('bad-path', `not a nucleo:// URI: ${uri}`);
    let p;
    try { p = decodeURIComponent(m[1]); } catch { throw new CliError('bad-path', `not a valid nucleo:// URI: ${uri}`); }
    return P(p);
  };
  const pathToUri = (p) => 'nucleo://' + p.split('/').map(encodeURIComponent).join('/');

  async function readResource(uri) {
    const p = uriToPath(uri);
    const st = await ops.statOrThrow(device().fs, p);
    if (st.type !== 'file') throw new CliError('usage', `${p} is a folder`);
    if (st.size > RESOURCE_MAX) throw new CliError('too-large', `${p} is over ${human(RESOURCE_MAX)}`);
    const b = await readCapped(device(), p, RESOURCE_MAX);
    const mime = mimeOf(p);
    try { const text = new TextDecoder('utf-8', { fatal: true }).decode(b); if (!text.includes('\0')) return { contents: [{ uri, mimeType: mime === 'application/octet-stream' ? 'text/plain' : mime, text }] }; } catch {}
    return { contents: [{ uri, mimeType: mime, blob: Buffer.from(b).toString('base64') }] };
  }

  const instructions = [
    `Files of a NucleoOS device (a small appliance OS). This server may use ${ROOT}${readOnly ? ', read-only' : ''}.`,
    'Paths are POSIX-style; relative paths start in that folder. User files usually live in /data (Documents, Pictures, Music, …).',
    'On most devices the storage is a FAT card, where names are case-insensitive. Devices are small: prefer search_files and directory_tree with a low depth over walking everything.',
    readOnly ? '' : allowPermanentDelete
      ? 'delete moves to the Recycle Bin (restore_from_trash undoes it); permanent: true erases for good, and overwrite: true replaces for good: ask the user first.'
      : `Nothing can be erased for good from here: delete moves to the Recycle Bin (restore_from_trash undoes it), and a file replaced with overwrite: true goes there first. The bin keeps ${ops.TRASH_CAP} items: when it is full, deleting and replacing are refused until the user empties it.`,
  ].filter(Boolean).join(' ');

  // Requests in flight (id → AbortController) and ids cancelled before they started.
  const inflight = new Map();
  const cancelled = new Set();

  async function handle(msg) {
    if (Array.isArray(msg)) {
      // batches: gone from MCP since 2025-06-18, still answered for older clients; never nested
      if (!msg.length) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'empty batch' } };
      const out = [];
      for (const m of msg) {
        const r = Array.isArray(m) ? { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request' } } : await handle(m);
        if (r) out.push(r);
      }
      return out.length ? out : null;
    }
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && typeof msg === 'object' && ('result' in msg || 'error' in msg)) return null;   // a response to us: we send no requests
      return { jsonrpc: '2.0', id: (msg && msg.id) ?? null, error: { code: -32600, message: 'invalid request' } };
    }
    const { id, method } = msg;
    if ('id' in msg && !(typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id)))) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request: id must be a string or a number' } };
    }
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    const isNote = !('id' in msg);
    const reply = (result) => (isNote ? null : { jsonrpc: '2.0', id, result });
    const error = (code, message, data) => (isNote ? null : { jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
    try {
      switch (method) {
        case 'initialize': {
          const asked = params.protocolVersion;
          protocol = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
          const ci = params.clientInfo && typeof params.clientInfo === 'object' ? params.clientInfo : null;
          log(`client ${ci ? `${ci.name} ${ci.version || ''}` : '?'} · protocol ${protocol} · root ${ROOT}${readOnly ? ' · read-only' : ''}`);
          return reply({
            protocolVersion: protocol,
            capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
            serverInfo: { name: 'nucleo', title: 'NucleoOS device files', version: VERSION },
            instructions,
          });
        }
        case 'ping': return reply({});
        case 'tools/list': return reply({ tools });
        case 'tools/call': {
          const name = params.name;
          const tool = byName.get(name);
          if (!tool) return error(-32602, `unknown tool: ${name}`);
          const args = params.arguments == null ? {} : params.arguments;
          const bad = check(tool.inputSchema, args);
          if (bad) return reply(fail(new CliError('usage', bad)));
          if (cancelled.delete(id)) return null;                 // cancelled while it waited: no answer (spec)
          const ctl = new AbortController();
          if (!isNote) inflight.set(id, ctl);
          // progress, if the client asked for it: increasing, at most four a second
          const tok = params._meta && params._meta.progressToken;
          const token = typeof tok === 'string' || typeof tok === 'number' ? tok : null;
          let last = -1, lastAt = 0;
          const op = {
            signal: ctl.signal,
            progress(n, total = null, message = '') {
              if (token == null || !notify || n <= last) return;
              const now = Date.now();
              if (now - lastAt < 250 && (total == null || n < total)) return;
              last = n; lastAt = now;
              notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: n, ...(total != null ? { total } : {}), ...(message ? { message } : {}) } });
            },
          };
          let d = null;
          try { d = base().fork(ctl.signal); current = d; } catch {}
          // a cancelled call answers nothing, at once: whatever it was waiting for is abandoned (a stopped device's
          // requests never settle, so nothing carries on behind the next request)
          const cancel = new Promise((resolve) => ctl.signal.addEventListener('abort', () => resolve(null), { once: true }));
          try {
            const out = await Promise.race([run[name](args, op).then(reply), cancel]);
            if (ctl.signal.aborted) { log(`${name}: cancelled by the client`); return null; }
            if (d && d._caps && dev && !dev._caps) dev._caps = d._caps;   // what the device can do, learnt once
            return out;
          } catch (e) {
            if (ctl.signal.aborted) { log(`${name}: cancelled by the client`); return null; }
            const err = toCliError(e); log(`${name}: ${err.code}: ${err.message}`); return reply(fail(err));
          } finally {
            current = null;
            if (d) await d.cleanup().catch(() => {});
            inflight.delete(id);
          }
        }
        case 'resources/list': {
          let resources = [];
          try {
            const entries = await device().fs.list(ROOT);
            resources = entries.filter((e) => e.type === 'file' && !ops.isHidden(e.name)).slice(0, 100)
              .map((e) => ({ uri: pathToUri(ops.joinPath(ROOT, e.name)), name: e.name, mimeType: mimeOf(e.name), size: e.size }));
          } catch (e) { log(`resources/list: ${toCliError(e).message}`); }
          return reply({ resources });
        }
        case 'resources/templates/list':
          return reply({ resourceTemplates: [{ uriTemplate: 'nucleo://{+path}', name: 'device-file', title: 'File on the NucleoOS device', description: `Any file under ${ROOT}, e.g. nucleo://${ROOT}/Documents/notes.txt` }] });
        case 'resources/read': {
          try { return reply(await readResource(params.uri)); }
          catch (e) {
            const err = toCliError(e);
            const code = err.code === 'not-found' ? -32002 : ['denied', 'bad-path', 'usage'].includes(err.code) ? -32602 : -32603;
            return error(code, err.message, err.toJSON());
          }
        }
        case 'notifications/cancelled': {
          const rid = params.requestId;
          const c = inflight.get(rid);
          if (c) c.abort();
          else if (typeof rid === 'string' || typeof rid === 'number') { cancelled.add(rid); if (cancelled.size > 256) cancelled.delete(cancelled.values().next().value); }
          return null;
        }
        case 'notifications/initialized':
        case 'notifications/roots/list_changed':
          return null;
        default:
          if (isNote) return null;                                // unknown notifications are ignored
          return error(-32601, `method not found: ${method}`);
      }
    } catch (e) {
      return error(-32603, String((e && e.message) || e));
    }
  }

  return { handle, tools, get protocol() { return protocol; } };
}

export async function runMcpStdio(opts) {
  const send = (o) => { if (o) process.stdout.write(JSON.stringify(o) + '\n'); };
  const server = createMcpServer({ ...opts, notify: send });
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  // Requests run one after another, in the order they came: the device serves one thing at a time anyway, and an
  // assistant that writes then reads must see its own write. Pings and cancellations go straight through.
  let queue = Promise.resolve();
  await new Promise((resolveRun) => {
    rl.on('line', (raw) => {
      const line = raw.replace(/^﻿/, '');
      if (!line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); } catch { queue = queue.then(() => send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })); return; }
      const go = () => server.handle(msg).then(send, (e) => send({ jsonrpc: '2.0', id: (msg && msg.id) ?? null, error: { code: -32603, message: String(e && e.message) } }));
      if (msg && (msg.method === 'ping' || msg.method === 'notifications/cancelled')) go();
      else queue = queue.then(go);
    });
    rl.on('close', () => queue.then(resolveRun));
    if (opts.signal) opts.signal.addEventListener('abort', () => rl.close(), { once: true });
  });
}
