/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The command line: parsing, the device a command talks to, every command, help, exit codes.
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { statSync } from 'node:fs';
import { CliError, EXIT, toCliError, usage, httpError } from './errors.mjs';
import { loadConfig, freeAlias, validAlias } from './config.mjs';
import { Device, normalizeAddress } from './device.mjs';
import { createUi, human, duration } from './ui.mjs';
import { VERSION } from './version.mjs';
import * as ops from './ops.mjs';
import { planUpload, planDownload, runUpload, runDownload, planSync, runSync, makeFilter, decide } from './transfer.mjs';
import { watch, probeEvents } from './watch.mjs';

export const GLOBAL = {
  device: { type: 'string', short: 'd' },
  json: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  verbose: { type: 'boolean', short: 'v' },
  yes: { type: 'boolean', short: 'y' },
  'no-color': { type: 'boolean' },
  timeout: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
};
const FILTER = {
  exclude: { type: 'string', short: 'x', multiple: true },
  'no-default-excludes': { type: 'boolean' },
};
const CONFLICT = {
  overwrite: { type: 'boolean', short: 'f' },
  'skip-existing': { type: 'boolean', short: 'n' },
  update: { type: 'boolean', short: 'u' },
  'dry-run': { type: 'boolean' },
  'fail-fast': { type: 'boolean' },
  recursive: { type: 'boolean', short: 'r' },
  ...FILTER,
};
const filterOf = (values) => makeFilter({ exclude: values.exclude || [], junk: !values['no-default-excludes'] });

// ── context ──
function makeContext({ env, signal, values, stdout, stderr, stdin }) {
  const ui = createUi({ json: !!values.json, quiet: !!values.quiet, color: values['no-color'] ? false : undefined, stdout, stderr, stdin });
  const cfg = loadConfig(env);
  const timeoutMs = values.timeout ? Math.max(1000, Number(values.timeout) * 1000) : 20000;
  if (values.timeout && !(Number(values.timeout) > 0)) throw usage('--timeout takes a number of seconds');
  const opened = [];
  return {
    env, signal, values, ui, cfg, timeoutMs, stdout, stdin, opened,
    // The device a command talks to: --device, else $NUCLEO_DEVICE, else the current one. An alias or an address.
    device(ref = values.device || env.NUCLEO_DEVICE || cfg.data.current) {
      if (!ref) throw new CliError('usage', 'no device yet', { hint: 'connect one with: nucleo connect <address>' });
      let alias = cfg.get(ref) ? ref : null;
      let entry = alias ? cfg.get(alias) : null;
      if (!entry) {
        // not a saved alias: an address then (with a dot, a port or a scheme), never a guess at a bare word
        if (!/[.:/]/.test(ref) && ref !== 'localhost') {
          const known = Object.keys(cfg.data.devices || {});
          throw new CliError('usage', `no saved device called "${ref}"`, { hint: known.length ? `saved: ${known.join(', ')} (nucleo devices)` : 'connect one with: nucleo connect <address>' });
        }
        const url = normalizeAddress(ref);
        alias = cfg.aliasOf(url);
        entry = alias ? cfg.get(alias) : { url, cookies: {} };
      }
      let cookies = entry.cookies || {};
      if (env.NUCLEO_SESSION) {        // CI / containers: a session handed in from outside, never saved
        const s = env.NUCLEO_SESSION.trim();
        cookies = Object.fromEntries(s.split(';').map((x) => x.trim()).filter(Boolean).map((x) => (x.includes('=') ? x.split(/=(.*)/s).slice(0, 2) : ['nucleo_session', x])));
      }
      const dev = new Device({
        url: entry.url, cookies, signal, timeoutMs,
        onCookies: alias && !env.NUCLEO_SESSION ? (c) => { try { cfg.patch(alias, { cookies: c, lastSeen: new Date().toISOString() }); } catch {} } : null,
      });
      dev.alias = alias;
      if (values.verbose) dev.trace = (line) => ui.trace(line);
      opened.push(dev);
      return dev;
    },
  };
}

// Device path argument → absolute path (relative ones start in /data).
const dp = (p) => ops.devicePath(p);

// Device path arguments with a glob in their last part ("Pictures/IMG_*.jpg", quoted so the shell leaves it alone)
// → the paths that match, in name order. A name that exists as written is taken as written; "*" does not match names
// starting with "." unless the pattern does; no match is an error, never an empty list that does nothing.
async function dps(dev, args) {
  const out = [];
  for (const a of args) {
    const p = dp(a);
    const name = ops.nameOf(p);
    if (!/[*?[{]/.test(name) || (await dev.fs.stat(p).catch(() => null))) { out.push(p); continue; }
    const re = ops.globToRegExp(name);
    const dir = ops.dirOf(p);
    const hits = (await dev.fs.list(dir).catch((e) => { throw toCliError(e, dir); }))
      .filter((e) => re.test(e.name) && (name.startsWith('.') || !ops.isHidden(e.name)))
      .map((e) => ops.joinPath(dir, e.name)).sort();
    if (!hits.length) throw new CliError('not-found', `${p}: nothing matches`, { path: p });
    out.push(...hits);
  }
  return out;
}

function parse(argv, options, { min = 0, max = Infinity, name }) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { ...GLOBAL, ...options }, allowPositionals: true, strict: true });
  } catch (e) {
    throw usage(e.message.replace(/^TypeError \[[A-Z_]+\]: /, ''), `see: nucleo ${name} --help`);
  }
  const { positionals, values } = parsed;
  if (!values.help && (positionals.length < min || positionals.length > max)) throw usage(`wrong number of arguments for "${name}"`, `see: nucleo ${name} --help`);
  return { positionals, values };
}

// The OS's own files (outside /data) are not changed by accident; the Recycle Bin's index and folder never by hand
// (the bin would point at files that are gone, or lose track of ones that are there).
function guardSystem(p, values, verb) {
  if (/^\/system\/config\/trash\.json$|^\/system\/(config\/)?\.trash(\/|$)/i.test(p)) {
    throw new CliError('denied', `${p}: the Recycle Bin's own files change only through nucleo trash`, { path: p, hint: 'nucleo trash ls / restore / empty' });
  }
  if (!ops.within(p, ops.HOME) && !values.system) {
    throw new CliError('denied', `${p} is a system file (outside /data): refusing to ${verb} it`, { path: p, hint: 'add --system if you really mean it' });
  }
}

function policyOf(values, ui) {
  const picked = ['overwrite', 'skip-existing', 'update'].filter((k) => values[k]);
  if (picked.length > 1) throw usage(`--${picked.join(' and --')} cannot be used together`);
  if (values.overwrite || values.yes) return 'overwrite';
  if (values['skip-existing']) return 'skip';
  if (values.update) return 'update';
  return ui.interactive ? 'ask' : 'fail';
}

// A whole number for an option (--limit 50): anything else is a usage error, not NaN quietly matching nothing.
function count(s, flag) {
  if (!/^\d+$/.test(String(s).trim())) throw usage(`${flag} takes a whole number`);
  return Number(s);
}

function parseSize(s, flag) {
  if (s == null) return null;
  const m = /^(\d+(?:\.\d+)?)\s*([kmgt]?)i?b?$/i.exec(String(s).trim());
  if (!m) throw usage(`${flag} takes a size like 500, 64K, 10M or 2G`);
  return Math.round(Number(m[1]) * 1024 ** ' kmgt'.indexOf((m[2] || ' ').toLowerCase()));
}

function batchExit(res) {
  if (!res.failed.length) return EXIT.OK;
  return res.transferred > 0 || res.skipped > 0 ? EXIT.PARTIAL : (res.failed[0].error && new CliError(res.failed[0].error.code, '').exit) || EXIT.FAILED;
}

function summary(ctx, res, verb) {
  const { ui } = ctx;
  const dry = !!ctx.values['dry-run'];
  if (ui.json) { ui.data({ ok: !res.failed.length, ...(dry ? { dryRun: true } : {}), ...res }); return; }
  if (dry) {
    for (const i of res.items) {
      const mark = { 'would-replace': ui.c.yellow('~'), skipped: ui.c.dim('=') }[i.action] || ui.c.green('+');
      ui.out(`${mark} ${i.dst}${i.bytes != null ? '  ' + ui.c.dim(human(i.bytes)) : ''}${i.action === 'skipped' ? ui.c.dim('  (already there)') : ''}`);
    }
  }
  const parts = [`${res.transferred} ${verb}`];
  if (res.bytes) parts.push(human(res.bytes) + (res.seconds >= 0.5 ? ` in ${duration(res.seconds)} (${human(res.bytes / res.seconds)}/s)` : ''));
  if (res.folders) parts.push(`${res.folders} folder${res.folders === 1 ? '' : 's'} created`);
  if (res.skipped) parts.push(`${res.skipped} skipped`);
  if (res.failed.length) parts.push(ui.c.red(`${res.failed.length} failed`));
  ui.info(parts.join(', '));
  if (res.failed.some((f) => f.error && f.error.code === 'exists')) {
    ui.info(ui.c.dim('  hint: to decide for files already there: --overwrite (-f), --skip-existing (-n) or --update (-u, only when the size differs)'));
  }
}

// A modification time where the device gives one (seconds or milliseconds since 1970), as "2026-11-08 20:31  ".
function when(t) {
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n < 1e12 ? n * 1000 : n);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}  `;
}

// scp-like operands: ":path" or "<alias>:path" is on a device; anything else is local.
function operand(ctx, arg) {
  const s = String(arg);
  if (s.startsWith(':')) return { remote: true, path: dp(s.slice(1)) };
  const m = /^([A-Za-z0-9][A-Za-z0-9_-]+):(.*)$/.exec(s);
  if (m && ctx.cfg.get(m[1])) return { remote: true, alias: m[1], path: dp(m[2]) };
  return { remote: false, path: s };
}

// ── commands ──
const C = {};

C.connect = {
  summary: 'Pair this computer with a device (PIN or account) and make it the current one',
  usage: 'nucleo connect <address> [--pin <digits>] [--name <alias>] [--user <name> --password-stdin]',
  details: [
    'The address is what you type in the browser: 192.168.1.40, <device-name>.local, http://host:8080, https://host/nucleo/.',
    'With a PIN, read the 6 digits on the device screen (Settings > Connection). Without --pin you are asked for it.',
    'Devices with accounts ask for a name and password instead (--user, then --password-stdin or a prompt).',
    'Scripts: NUCLEO_PIN / NUCLEO_PASSWORD are read when the flags are missing.',
  ],
  options: { pin: { type: 'string' }, name: { type: 'string' }, user: { type: 'string' }, 'password-stdin': { type: 'boolean' }, 'no-default': { type: 'boolean' } },
  args: [1, 1],
  async run(ctx, [address]) {
    const { values, ui, cfg, env } = ctx;
    const url = normalizeAddress(address);
    if (values.name && !validAlias(values.name)) throw usage('an alias is 2-32 letters, digits, - or _');
    const prev = cfg.aliasOf(url);
    const other = values.name ? cfg.get(values.name) : null;
    if (other && other.url !== url) {
      throw new CliError('exists', `"${values.name}" already names ${other.url}`, { hint: `pick another --name, or first: nucleo forget ${values.name}` });
    }
    const entry = prev ? cfg.get(prev) : { url, cookies: {} };
    const dev = new Device({ url, cookies: entry.cookies || {}, signal: ctx.signal, timeoutMs: ctx.timeoutMs });
    if (values.verbose) dev.trace = (line) => ui.trace(line);
    const status = await dev.identify();
    const caps = await dev.caps();
    let auth = await dev.authStatus();
    let user = auth.user || null;
    if (!auth.paired) {
      if (auth.method === 'account') {
        const name = values.user || env.NUCLEO_USER || (await ui.ask('Name: '));
        if (!name) throw new CliError('auth', 'this device uses accounts', { hint: 'pass --user <name> and --password-stdin' });
        let password = env.NUCLEO_PASSWORD || null;
        if (values['password-stdin']) password = (await readAll(ctx.stdin)).toString('utf8').replace(/^﻿/, '').replace(/\r?\n$/, '');
        if (password == null) password = await ui.secret(`Password for ${name}: `);
        if (!password) throw new CliError('auth', 'no password given', { hint: 'use --password-stdin in scripts' });
        user = await dev.login(name.trim(), password);
      } else {
        let pin = values.pin || env.NUCLEO_PIN || null;
        if (!pin) {
          ui.info(`Pairing with ${dev.host}: the PIN is on the device screen (Settings > Connection).`);
          pin = await ui.ask('PIN: ');
        }
        if (!pin) throw new CliError('auth', 'a PIN is needed to pair', { hint: 'pass --pin <digits> (shown on the device screen)' });
        await dev.pair(pin);
      }
      auth = await dev.authStatus();
      if (!auth.paired) throw new CliError('auth', 'the device did not accept this computer\'s session', { hint: 'try again; if it persists, revoke old sessions in Settings > Connection' });
    }
    const alias = prev || values.name || freeAlias(cfg, caps.edition || 'device');
    if (prev && values.name && values.name !== prev) { cfg.remove(prev); }
    const finalAlias = values.name || alias;
    cfg.set(finalAlias, { url, cookies: dev.cookies, edition: caps.edition || null, version: status.version || null, added: entry.added || new Date().toISOString(), lastSeen: new Date().toISOString() });
    if (!values['no-default'] || !cfg.data.current) cfg.data.current = finalAlias;
    cfg.save();
    const result = { ok: true, alias: finalAlias, url, edition: caps.edition, version: status.version, auth: auth.method, user: user ? user.name : null, current: cfg.data.current === finalAlias };
    if (ui.json) ui.data(result);
    else ui.info(`${ui.c.green('✓')} ${finalAlias}: NucleoOS ${status.version || '?'}${caps.edition ? ` (${caps.edition})` : ''} at ${url}${user ? ` as ${user.name}` : ''}${result.current ? ui.c.dim('  [current]') : ''}`);
  },
};

C.login = { ...C.connect, summary: 'Same as connect (sign in to a device with accounts)', usage: 'nucleo login <address> --user <name> [--password-stdin]' };

C.logout = {
  summary: 'Drop this computer\'s session with a device (sign out where the device has accounts)',
  usage: 'nucleo logout [<alias>]',
  args: [0, 1],
  async run(ctx, [alias]) {
    const { cfg, ui } = ctx;
    const a = alias || ctx.values.device || cfg.data.current;
    const entry = a && cfg.get(a);
    if (!entry) throw new CliError('not-found', `no saved device "${a || ''}"`, { hint: 'see: nucleo devices' });
    const dev = ctx.device(a);
    let signedOut = false;
    try { const st = await dev.authStatus(); if (st.method === 'account') signedOut = await dev.logout(); } catch {}
    entry.cookies = {};
    cfg.save();
    if (ui.json) return ui.data({ ok: true, alias: a, revoked: signedOut });
    ui.info(`${ui.c.green('✓')} ${a}: session dropped${signedOut ? ' and revoked on the device' : ''}`);
    if (!signedOut) ui.info(ui.c.dim('  The device keeps the pairing until it expires (90 idle days) or you revoke sessions in Settings > Connection.'));
  },
};

C.devices = {
  summary: 'List the devices this computer knows',
  usage: 'nucleo devices [--json]',
  args: [0, 0],
  async run(ctx) {
    const { cfg, ui } = ctx;
    const list = Object.entries(cfg.data.devices).map(([alias, d]) => ({
      alias, url: d.url, edition: d.edition || null, version: d.version || null, paired: !!(d.cookies && Object.keys(d.cookies).length),
      current: cfg.data.current === alias, lastSeen: d.lastSeen || null,
    }));
    if (ui.json) return ui.data(list);
    if (!list.length) return ui.info('No devices yet. Connect one with: nucleo connect <address>');
    for (const d of list) ui.out(`${d.current ? ui.c.green('*') : ' '} ${ui.c.bold(d.alias.padEnd(14))} ${d.url.padEnd(30)} ${(d.edition || '').padEnd(10)} ${d.version || ''}${d.paired ? '' : ui.c.yellow('  (not paired)')}`);
  },
};

C.use = {
  summary: 'Make a saved device the current one',
  usage: 'nucleo use <alias>',
  args: [1, 1],
  async run(ctx, [alias]) {
    if (!ctx.cfg.get(alias)) throw new CliError('not-found', `no saved device "${alias}"`, { hint: 'see: nucleo devices' });
    ctx.cfg.data.current = alias; ctx.cfg.save();
    ctx.ui.json ? ctx.ui.data({ ok: true, current: alias }) : ctx.ui.info(`${ctx.ui.c.green('✓')} current device: ${alias}`);
  },
};

C.forget = {
  summary: 'Remove a saved device (and its session) from this computer',
  usage: 'nucleo forget <alias>',
  args: [1, 1],
  async run(ctx, [alias]) {
    if (!ctx.cfg.get(alias)) throw new CliError('not-found', `no saved device "${alias}"`, { hint: 'see: nucleo devices' });
    ctx.cfg.remove(alias); ctx.cfg.save();
    ctx.ui.json ? ctx.ui.data({ ok: true, removed: alias }) : ctx.ui.info(`${ctx.ui.c.green('✓')} forgot ${alias}`);
  },
};

C.status = {
  summary: 'Device, connection, storage and file features at a glance',
  usage: 'nucleo status [--json]',
  args: [0, 0],
  async run(ctx) {
    const { ui } = ctx;
    const dev = ctx.device();
    const t0 = Date.now();
    const s = await dev.identify();
    const latency = Date.now() - t0;
    const [caps, auth] = await Promise.all([dev.caps(), dev.authStatus()]);
    const st = s.storage || {};
    const fsCaps = (caps.caps || []).filter((c) => c.startsWith('fs.') || c.startsWith('users.') || c === 'cloud.archive');
    const out = {
      alias: dev.alias, url: dev.base, os: s.os, version: s.version, edition: caps.edition, capsSource: caps.source, latencyMs: latency,
      auth: { method: auth.method, paired: auth.paired, user: auth.user ? auth.user.name : null },
      storage: { free: Number.isFinite(Number(st.free_bytes)) ? Number(st.free_bytes) : null, total: Number.isFinite(Number(st.total_bytes)) ? Number(st.total_bytes) : null },
      features: fsCaps, limits: caps.limits || {}, cli: VERSION,
    };
    if (ui.json) return ui.data(out);
    const yes = (b) => (b ? ui.c.green('yes') : ui.c.red('no'));
    ui.out(`${ui.c.bold(dev.alias || dev.host)}  NucleoOS ${s.version || '?'}${caps.edition ? ` · ${caps.edition}` : ''}`);
    ui.out(`  address    ${dev.base}  (${latency} ms)`);
    ui.out(`  access     ${auth.method}${auth.user ? ` as ${auth.user.name}` : ''}, allowed: ${yes(auth.paired)}${auth.paired ? '' : ui.c.dim('  → nucleo connect ' + dev.host)}`);
    if (out.storage.total) ui.out(`  storage    ${human(out.storage.free)} free of ${human(out.storage.total)}`);
    ui.out(`  features   ${fsCaps.length ? fsCaps.join(' ') : 'basic file API'}${ui.c.dim(`  (from ${caps.source === 'device' ? 'the device' : 'the release table'})`)}`);
    ui.out(`  cli        ${VERSION}`);
  },
};

// ── fs ──
const FS = {};

FS.ls = {
  summary: 'List a folder (relative paths start in /data)',
  usage: 'nucleo ls [<path>...] [-l] [-a] [-R] [--sort name|size|time] [--json]',
  options: { long: { type: 'boolean', short: 'l' }, all: { type: 'boolean', short: 'a' }, recursive: { type: 'boolean', short: 'R' }, sort: { type: 'string' } },
  args: [0, Infinity],
  async run(ctx, args) {
    const { ui, values } = ctx;
    const dev = ctx.device();
    const paths = await dps(dev, args.length ? args : ['']);
    const sort = values.sort || 'name';
    if (!['name', 'size', 'time'].includes(sort)) throw usage('--sort is name, size or time');
    const results = [];
    for (const p of paths) {
      const st = await ops.statOrThrow(dev.fs, p);
      let entries;
      if (st.type !== 'dir') entries = [{ name: ops.nameOf(p), path: p, ...st }];
      else if (values.recursive) entries = (await ops.walk(dev.fs, p, { hidden: !!values.all, signal: ctx.signal })).entries.map((e) => ({ ...e, name: e.path.slice(p === '/' ? 1 : p.length + 1) }));
      else entries = (await dev.fs.list(p).catch((e) => { throw toCliError(e, p); })).filter((e) => values.all || !ops.isHidden(e.name)).map((e) => ({ ...e, path: ops.joinPath(p, e.name) }));
      // by name: folders first (a recursive listing is already in that order, folder by folder); size and time: biggest
      // and newest first
      if (sort === 'size') entries.sort((a, b) => (b.size || 0) - (a.size || 0));
      else if (sort === 'time') entries.sort((a, b) => (Number(b.mtime) || 0) - (Number(a.mtime) || 0));
      else if (!values.recursive) entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
      results.push({ path: p, type: st.type, entries: entries.map(({ depth, has_subdirs, ...e }) => e) });
    }
    if (ui.json) return ui.data(results.length === 1 ? results[0] : results);
    // like ls: the files named first, together and without a heading; then each folder under its own
    const filesNamed = results.filter((r) => r.type !== 'dir');
    const folders = results.filter((r) => r.type === 'dir');
    const groups = filesNamed.length ? [{ path: null, type: 'files', entries: filesNamed.flatMap((r) => r.entries.map((e) => ({ ...e, name: e.path }))) }, ...folders] : folders;
    for (const r of groups) {
      if (groups.length > 1 && r.path) ui.out(ui.c.bold(r.path + ':'));
      for (const e of r.entries) {
        const name = e.type === 'dir' ? ui.c.blue(ui.c.bold(e.name + '/')) : e.name;
        const lock = e.protected ? ui.c.dim(' (protected)') : '';
        if (values.long) ui.out(`${e.type === 'dir' ? 'd' : '-'}  ${(e.type === 'dir' ? '-' : human(e.size)).padStart(9)}  ${when(e.mtime)}${name}${lock}`);
        else ui.out(name + lock);
      }
      if (values.long && r.type === 'dir') {
        const files = r.entries.filter((e) => e.type === 'file');
        ui.out(ui.c.dim(`${r.entries.length - files.length} folder(s), ${files.length} file(s), ${human(files.reduce((n, e) => n + (e.size || 0), 0))}`));
      }
      if (groups.length > 1 && r !== groups[groups.length - 1]) ui.out();
    }
  },
};

FS.tree = {
  summary: 'Show a folder as a tree',
  usage: 'nucleo tree [<path>] [--depth <n>] [-a] [--json]',
  options: { depth: { type: 'string' }, all: { type: 'boolean', short: 'a' }, limit: { type: 'string' } },
  args: [0, 1],
  async run(ctx, [p]) {
    const { ui, values } = ctx;
    const dev = ctx.device();
    const depth = values.depth != null ? count(values.depth, '--depth') : 3;
    if (!(depth >= 1)) throw usage('--depth is a number from 1');
    const r = await ops.tree(dev.fs, dp(p), { maxDepth: depth, hidden: !!values.all, limit: values.limit != null ? count(values.limit, '--limit') : 5000 });
    if (ui.json) return ui.data(r);
    const draw = (node, prefix) => {
      const kids = node.children || [];
      kids.forEach((k, i) => {
        const lastKid = i === kids.length - 1;
        ui.out(`${prefix}${lastKid ? '└── ' : '├── '}${k.type === 'dir' ? ui.c.blue(ui.c.bold(k.name + '/')) : `${k.name} ${ui.c.dim(human(k.size))}`}`);
        if (k.type === 'dir') draw(k, prefix + (lastKid ? '    ' : '│   '));
      });
    };
    ui.out(ui.c.bold(r.tree.path));
    draw(r.tree, '');
    if (r.truncated) ui.warn('the listing was cut short (--limit)');
  },
};

FS.stat = {
  summary: 'Details of a file or folder',
  usage: 'nucleo stat <path>... [--json]',
  args: [1, Infinity],
  async run(ctx, args) {
    const dev = ctx.device();
    const out = [];
    for (const p of await dps(dev, args)) out.push({ path: p, ...(await ops.statOrThrow(dev.fs, p)) });
    if (ctx.ui.json) return ctx.ui.data(out.length === 1 ? out[0] : out);
    const FLAGS = { read_only: 'read-only', protected: 'protected by the system', link: 'a link', trash: 'in the Recycle Bin' };
    out.forEach((s, i) => {
      if (i) ctx.ui.out('');
      ctx.ui.out(ctx.ui.c.bold(s.path));
      ctx.ui.out(`  type      ${s.type === 'dir' ? 'folder' : s.type}`);
      if (s.type === 'file') ctx.ui.out(`  size      ${human(s.size)} (${Number(s.size).toLocaleString('en-US')} bytes)`);
      const m = when(s.mtime).trim();
      if (m) ctx.ui.out(`  modified  ${m}`);
      const flags = Object.keys(FLAGS).filter((k) => s[k] === true).map((k) => FLAGS[k]);
      if (flags.length) ctx.ui.out(`  note      ${flags.join(', ')}`);
    });
  },
};

FS.cat = {
  summary: 'Print files to standard output (bytes as they are)',
  usage: 'nucleo cat <path>...',
  args: [1, Infinity],
  async run(ctx, args) {
    const dev = ctx.device();
    for (const p of await dps(dev, args)) {
      const r = await dev.fetch('/api/fs/read?path=' + encodeURIComponent(p)).catch((e) => { throw toCliError(e, p); });
      if (r.status === 404 || r.status === 400) {
        await r.body?.cancel().catch(() => {});
        const st = await dev.fs.stat(p).catch(() => null);
        if (st && st.type === 'dir') throw usage(`${p} is a folder`, `list it with: nucleo ls ${p}`);
        throw new CliError('not-found', `${p}: no such file`, { path: p });
      }
      if (!r.ok) throw await httpError(r, p);
      if (r.body) for await (const chunk of r.body) if (!ctx.stdout.write(chunk)) await new Promise((ok) => ctx.stdout.once('drain', ok));
    }
  },
};

FS.get = {
  summary: 'Download files or folders from the device',
  usage: 'nucleo get <device-path>... [<local-path>] [-r] [--overwrite|--skip-existing|--update] [--dry-run]',
  details: ['With one argument the file lands in the current folder. Interrupted downloads resume where they stopped.',
    '"-" as the destination writes one file to standard output (like nucleo cat).'],
  options: CONFLICT,
  args: [1, Infinity],
  async run(ctx, args) {
    if (args[args.length - 1] === '-') {
      if (args.length !== 2) throw usage('"-" (standard output) takes exactly one device file');
      return FS.cat.run(ctx, [args[0]]);
    }
    const dev = ctx.device();
    const local = args.length > 1 ? args[args.length - 1] : '.';
    const srcs = await dps(dev, args.length > 1 ? args.slice(0, -1) : args);
    return download(ctx, dev, srcs, local);
  },
};

FS.put = {
  summary: 'Upload files or folders to the device',
  usage: 'nucleo put <local-path>... <device-path> [-r] [--overwrite|--skip-existing|--update] [--dry-run]',
  details: ['With one argument the file goes to /data. Folders need -r. Replaced files are swapped in atomically.',
    '"-" as the source uploads standard input to the device file named last (like nucleo write).'],
  options: CONFLICT,
  args: [1, Infinity],
  async run(ctx, args) {
    if (args.includes('-')) {
      if (args.length !== 2 || args[0] !== '-' || args[1].endsWith('/')) throw usage('"-" (standard input) needs one device file name after it', 'e.g. date | nucleo put - logs/today.txt');
      return FS.write.run(ctx, [args[1]]);
    }
    const dev = ctx.device();
    const dest = args.length > 1 ? dp(args[args.length - 1]) + (/\/$/.test(args[args.length - 1]) ? '/' : '') : '/data/';
    const srcs = args.length > 1 ? args.slice(0, -1) : args;
    return upload(ctx, dev, srcs, dest);
  },
};

async function upload(ctx, dev, srcs, dest) {
  const jobs = await planUpload(dev, srcs, dest, { recursive: !!ctx.values.recursive, filter: filterOf(ctx.values) });
  const res = await runUpload(dev, jobs, { policy: policyOf(ctx.values, ctx.ui), ui: ctx.ui, dryRun: !!ctx.values['dry-run'], failFast: !!ctx.values['fail-fast'] });
  summary(ctx, res, ctx.values['dry-run'] ? 'to upload' : 'uploaded');
  return batchExit(res);
}

async function download(ctx, dev, srcs, local) {
  const jobs = await planDownload(dev, srcs, local, { recursive: !!ctx.values.recursive, filter: filterOf(ctx.values) });
  const res = await runDownload(dev, jobs, { policy: policyOf(ctx.values, ctx.ui), ui: ctx.ui, dryRun: !!ctx.values['dry-run'], failFast: !!ctx.values['fail-fast'] });
  summary(ctx, res, ctx.values['dry-run'] ? 'to download' : 'downloaded');
  return batchExit(res);
}

FS.cp = {
  summary: 'Copy: computer ↔ device (mark device paths with ":") or on the device',
  usage: 'nucleo cp <source>... <dest> [-r] [--overwrite|--skip-existing|--update] [--dry-run]',
  details: [
    'nucleo cp report.pdf :Documents/          upload (":" = on the device)',
    'nucleo cp -r :Pictures ./backup           download a folder',
    'nucleo cp :notes.txt :Documents/notes.txt  copy on the device (also without any ":")',
    'nucleo cp photo.jpg cardputer:Pictures/   a saved device by its alias',
  ],
  options: CONFLICT,
  args: [2, Infinity],
  async run(ctx, args) {
    const ops_ = args.map((a) => operand(ctx, a));
    const marked = ops_.some((o) => o.remote);
    const dst = ops_[ops_.length - 1], srcs = ops_.slice(0, -1);
    const aliases = [...new Set(ops_.filter((o) => o.alias).map((o) => o.alias))];
    if (aliases.length > 1) throw usage('copying between two devices is not supported yet: download, then upload');
    // ":x" means the current device: next to "other:y" it would silently be read from "other" instead
    const current = ctx.values.device || ctx.env.NUCLEO_DEVICE || ctx.cfg.data.current;
    if (aliases.length === 1 && ops_.some((o) => o.remote && !o.alias) && aliases[0] !== current) {
      throw usage(`some device paths name "${aliases[0]}" and others the current device (${current || 'none'})`, `write "${aliases[0]}:" on each, or use -d ${aliases[0]}`);
    }
    if (!marked) {
      const local = args.find((a) => /^(\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/])/.test(a));
      if (local) throw usage(`"${local}" is a path on this computer: mark the device side with ":"`, `e.g. nucleo cp ${args.slice(0, -1).join(' ')} :${args[args.length - 1]}`);
    }
    const dev = ctx.device(aliases[0]);
    if (!marked || (dst.remote && srcs.every((s) => s.remote))) {
      const to = marked ? dst.path : dp(args[args.length - 1]);
      const from = marked ? srcs.map((s) => s.path) : args.slice(0, -1).map(dp);
      return deviceCopy(ctx, dev, from, to, /\/$/.test(args[args.length - 1]));
    }
    if (srcs.some((s) => s.remote) && srcs.some((s) => !s.remote)) throw usage('sources must be all on the computer or all on the device');
    if (dst.remote) return upload(ctx, dev, srcs.map((s) => s.path), dst.path + (/\/$/.test(args[args.length - 1]) ? '/' : ''));
    return download(ctx, dev, srcs.map((s) => s.path), dst.path);
  },
};

async function deviceCopy(ctx, dev, from, to, slash) {
  const { ui, values } = ctx;
  let policy = policyOf(values, ui);
  // one answer for a file already at the destination; "all"/"none" at a prompt hold for the rest
  const choose = async (target, srcSize, dstSize) => {
    const d = await decide(policy, ui, target, srcSize, dstSize);
    if (d === 'write-all') policy = 'overwrite';
    if (d === 'skip-all') policy = 'skip';
    return d.startsWith('skip') ? 'skip' : 'write';
  };
  const toSt = await dev.fs.stat(to).catch((e) => { throw toCliError(e, to); });
  const intoDir = from.length > 1 || slash || (toSt && toSt.type === 'dir');
  if (from.length > 1 && toSt && toSt.type !== 'dir') throw usage(`${to} is a file: several sources need a folder as destination`);
  let copied = 0, skipped = 0;
  for (const f of from) {
    const target = intoDir ? ops.joinPath(to, ops.nameOf(f)) : to;
    const st = await ops.statOrThrow(dev.fs, f);
    if (st.type === 'dir' && !values.recursive) throw usage(`${f} is a folder`, 'add -r to copy folders');
    const there = await ops.entryCI(dev.fs, target);
    if (there && (there.type === 'dir') !== (st.type === 'dir')) throw new CliError('exists', `${target}: a ${there.type === 'dir' ? 'folder' : 'file'} is in the way`, { path: target });
    if (values['dry-run']) { ui.info(`would copy ${f} → ${target}${there ? ' (merging into / replacing what is there)' : ''}`); copied++; continue; }
    let r;
    if (st.type === 'file') {
      if (there && (await choose(target, st.size, there.size)) === 'skip') { skipped++; continue; }
      r = await ops.copyTree(dev.fs, f, there ? ops.joinPath(ops.dirOf(target), there.name) : target, { overwrite: !!there });
    } else {
      // into a folder that exists: decided file by file (-n, -u, the prompt), never all or nothing
      r = await ops.copyTree(dev.fs, f, target, {
        decide: there ? async (dst, e, ex) => { const d = await choose(dst, e.size, ex.size); if (d === 'skip') skipped++; return d; } : null,
        onItem: (p) => ui.progress(`copying ${p}`),
      });
    }
    copied += r.files;
    ui.info(`${ui.c.green('✓')} ${f} → ${target}`);
  }
  if (ui.json) ui.data({ ok: true, copied, skipped });
  else if (skipped) ui.info(`${copied} copied, ${skipped} skipped`);
  return EXIT.OK;
}

FS.sync = {
  summary: 'Make a device folder match a local one, or the other way round',
  usage: 'nucleo sync <source-folder> <dest-folder> [--delete [--purge]] [-x <glob>]... [--dry-run] [-y]',
  details: [
    'One side is on the device (":" or "<alias>:"), the other on this computer; the direction is source → destination.',
    'New files are copied, files whose size changed are replaced (atomically on the device), equal ones are left alone.',
    '--delete also takes away what is no longer in the source: it is MOVED into <dest>/.nucleo-removed-<time>/,',
    '  never erased, so you can check it and put it back. --purge erases it instead (asks first; -y in scripts).',
    'Without --delete nothing in the destination is ever removed. --dry-run shows the plan and changes nothing.',
    'OS junk (.DS_Store, Thumbs.db, desktop.ini, ._*) is skipped; --no-default-excludes keeps it.',
  ],
  options: { delete: { type: 'boolean' }, purge: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'fail-fast': { type: 'boolean' }, ...FILTER },
  args: [2, 2],
  async run(ctx, args) {
    const { ui, values } = ctx;
    if (values.purge && !values.delete) throw usage('--purge goes with --delete');
    const [a, b] = args.map((x) => operand(ctx, x));
    if (a.remote === b.remote) throw usage('one folder must be on the device (mark it with ":") and the other on this computer', 'e.g. nucleo sync ./photos :Pictures');
    if ((a.alias && b.alias)) throw usage('syncing two devices is not supported');
    const dev = ctx.device(a.alias || b.alias);
    const direction = b.remote ? 'push' : 'pull';
    const plan = await planSync(dev, { direction, local: b.remote ? a.path : b.path, device: b.remote ? b.path : a.path, filter: filterOf(values), del: !!values.delete });
    const arrow = direction === 'push' ? '↑' : '↓';
    const nFiles = (l) => l.filter((j) => j.kind === 'file').length;
    const brief = { copy: nFiles(plan.create), replace: plan.replace.length, remove: plan.remove.length, unchanged: plan.same, conflicts: plan.conflicts.length, bytes: plan.bytes };
    // The whole plan for --dry-run; before a removal that needs a yes, what would be removed.
    const showAll = values['dry-run'] && !ui.json;
    const showRemovals = !ui.json && plan.remove.length && !values.yes;
    if (showAll) {
      for (const j of plan.create) if (j.kind === 'file') ui.out(`${ui.c.green('+')} ${j.rel}  ${ui.c.dim(human(j.size))}`);
      for (const j of plan.replace) ui.out(`${ui.c.yellow('~')} ${j.rel}  ${ui.c.dim(human(j.size))}`);
      for (const c of plan.conflicts) ui.out(`${ui.c.red('!')} ${c.rel}  ${ui.c.dim(c.reason)}`);
    }
    if (!showAll && !ui.json) for (const c of plan.conflicts) ui.warn(`${c.rel}: ${c.reason}`);
    if (showAll || showRemovals) {
      for (const r of plan.remove) ui.out(`${ui.c.red('-')} ${r.rel}${r.dir ? '/' : ''}`);
      ui.out(ui.c.bold(`${arrow} ${brief.copy} new, ${brief.replace} changed (${human(plan.bytes)}), ${brief.remove} to ${values.purge ? 'erase' : 'set aside'}, ${brief.unchanged} unchanged${brief.conflicts ? `, ${brief.conflicts} in conflict` : ''}`));
    }
    if (values['dry-run']) { if (ui.json) ui.data({ ok: true, dryRun: true, direction, ...brief, plan }); return EXIT.OK; }
    if (!plan.create.length && !plan.replace.length && !plan.remove.length) {
      if (ui.json) ui.data({ ok: !plan.conflicts.length, direction, ...brief, transferred: 0, removed: 0, failed: plan.conflicts.map((c) => ({ src: c.rel, dst: null, error: { code: 'exists', message: `${c.rel}: ${c.reason}` } })) });
      else if (!plan.conflicts.length) ui.info(`${ui.c.green('✓')} already in sync`);
      return plan.conflicts.length ? EXIT.EXISTS : EXIT.OK;
    }
    if (plan.remove.length && !values.yes) {
      const ok = await ui.confirm(values.purge ? `Erase ${plan.remove.length} item(s) for good?` : `Set ${plan.remove.length} item(s) aside in .nucleo-removed-…?`);
      if (ok == null) throw usage('refusing to remove anything without confirmation', 'add -y to confirm from a script, or --dry-run to look first');
      if (!ok) throw new CliError('declined', 'nothing changed');
    }
    const res = await runSync(dev, plan, { ui, purge: !!values.purge, failFast: !!values['fail-fast'] });
    for (const c of plan.conflicts) res.failed.push({ src: c.rel, dst: null, error: { code: 'exists', message: `${c.rel}: ${c.reason}` } });
    if (ui.json) ui.data({ ok: !res.failed.length, direction, unchanged: plan.same, ...res });
    else {
      if (res.transferred || res.skipped || res.failed.length || res.folders) summary(ctx, res, direction === 'push' ? 'uploaded' : 'downloaded');
      if (res.removed) ui.info(`${res.removed} ${values.purge ? 'erased' : `set aside in ${res.kept}`}`);
    }
    return batchExit(res);
  },
};

FS.mv = {
  summary: 'Move or rename on the device',
  usage: 'nucleo mv <from>... <to> [--overwrite]',
  details: ['Outside /data (the system\'s own files) it needs --system.'],
  options: { overwrite: { type: 'boolean', short: 'f' }, system: { type: 'boolean' } },
  args: [2, Infinity],
  async run(ctx, args) {
    const { ui, values } = ctx;
    const dev = ctx.device();
    const to = dp(args[args.length - 1]);
    const from = await dps(dev, args.slice(0, -1));
    for (const p of [...from, to]) guardSystem(p, values, 'move');
    const toSt = await dev.fs.stat(to).catch((e) => { throw toCliError(e, to); });
    const intoDir = from.length > 1 || /\/$/.test(args[args.length - 1]) || (toSt && toSt.type === 'dir');
    if (from.length > 1 && toSt && toSt.type !== 'dir') throw usage(`${to} is not a folder`);
    const moved = [];
    for (const f of from) {
      const target = intoDir ? ops.joinPath(to, ops.nameOf(f)) : to;
      if (ops.within(target, f) && target !== f) throw usage(`cannot move ${f} into itself`);
      let overwrite = !!(values.overwrite || values.yes);
      if (!overwrite && (await dev.fs.exists(target).catch(() => false))) {
        if (ui.interactive && (await ui.confirm(`${target} exists. Replace?`))) overwrite = true;
        else throw new CliError('exists', `${target}: already exists`, { path: target, hint: 'use --overwrite to replace it' });
      }
      try { await dev.fs.move(f, target, { overwrite }); } catch (e) { throw toCliError(e, e && e.code === 'exists' ? target : f); }
      moved.push({ from: f, to: target });
      ui.info(`${ui.c.green('✓')} ${f} → ${target}`);
    }
    if (ui.json) ui.data({ ok: true, moved });
  },
};

FS.rm = {
  summary: 'Delete: to the Recycle Bin by default, --permanent to erase',
  usage: 'nucleo rm <path>... [-r] [--permanent] [-f] [-y]',
  details: [
    'Without --permanent files and folders go to the device\'s Recycle Bin (nucleo trash ls / restore).',
    `The Recycle Bin keeps ${20} items: when it would overflow (its oldest erased), you are asked first; -y accepts.`,
    '--permanent erases for good and asks first; -y answers yes (needed in scripts). -f ignores missing paths.',
    'Outside /data (the system\'s own files) it needs --system; the Recycle Bin\'s own files only change through nucleo trash.',
  ],
  options: { recursive: { type: 'boolean', short: 'r' }, permanent: { type: 'boolean' }, force: { type: 'boolean', short: 'f' }, system: { type: 'boolean' } },
  args: [1, Infinity],
  async run(ctx, args) {
    const { ui, values } = ctx;
    const dev = ctx.device();
    const paths = values.force ? await dps(dev, args).catch((e) => { if (e.code === 'not-found') return args.map(dp); throw e; }) : await dps(dev, args);
    for (const p of paths) {
      if (p.split('/').length < 3) throw new CliError('denied', `${p}: refusing to delete a top-level folder`, { path: p });
      guardSystem(p, values, 'delete');
    }
    const targets = [];
    for (const p of paths) {
      const st = await dev.fs.stat(p).catch((e) => { throw toCliError(e, p); });
      if (!st) { if (values.force) continue; throw new CliError('not-found', `${p}: no such file or folder`, { path: p }); }
      if (st.type === 'dir' && !values.recursive) throw usage(`${p} is a folder`, 'add -r to delete folders');
      targets.push({ path: p, ...st });
    }
    if (values.permanent && targets.length && !values.yes) {
      const list = targets.map((t) => t.path + (t.type === 'dir' ? '/ (and everything in it)' : '')).join('\n  ');
      const ok = await ui.confirm(`Erase for good (no Recycle Bin):\n  ${list}\nContinue?`);
      if (ok == null) throw usage('refusing to erase without confirmation', 'add -y (--yes) to erase from a script');
      if (!ok) throw new CliError('declined', 'nothing erased');
    }
    // The Recycle Bin holds 20 items: more pushes the oldest out, erased. Never let that happen unannounced.
    if (!values.permanent && targets.length) {
      const over = await ops.trashOverflow(dev.fs, targets.length);
      if (over > 0 && !values.yes) {
        const ok = await ui.confirm(`The Recycle Bin keeps ${ops.TRASH_CAP} items: this pushes its ${over} oldest out, ERASED for good. Continue?`);
        if (ok == null) throw new CliError('trash-full', `the Recycle Bin is full: ${over} of its oldest item(s) would be erased for good`, { hint: 'empty or restore some (nucleo trash ls), or add -y to accept' });
        if (!ok) throw new CliError('declined', 'nothing deleted');
      }
    }
    const done = [];
    for (const t of targets) {
      if (values.permanent) {
        const r = await ops.removeTree(dev.fs, t.path, { onItem: (p) => ui.progress(`erasing ${p}`) });
        done.push({ path: t.path, action: 'erased', ...r });
        ui.info(`${ui.c.green('✓')} erased ${t.path}`);
      } else {
        try { await dev.fs.trash(t.path); } catch (e) { throw toCliError(e, t.path); }
        done.push({ path: t.path, action: 'trashed' });
        ui.info(`${ui.c.green('✓')} ${t.path} → Recycle Bin`);
      }
    }
    if (ui.json) ui.data({ ok: true, items: done });
  },
};

FS.mkdir = {
  summary: 'Create folders (parents included)',
  usage: 'nucleo mkdir <path>...',
  details: ['Missing parent folders are always created; -p is accepted for habit and changes nothing.'],
  options: { parents: { type: 'boolean', short: 'p' } },
  args: [1, Infinity],
  async run(ctx, args) {
    const dev = ctx.device();
    const made = [];
    for (const a of args) {
      const p = dp(a);
      const st = await dev.fs.stat(p).catch(() => null);
      if (st && st.type !== 'dir') throw new CliError('exists', `${p}: a file has that name`, { path: p });
      try { await dev.fs.mkdirp(p); } catch (e) { throw toCliError(e, p); }
      made.push(p);
      ctx.ui.info(`${ctx.ui.c.green('✓')} ${p}/`);
    }
    if (ctx.ui.json) ctx.ui.data({ ok: true, created: made });
  },
};

FS.write = {
  summary: 'Write standard input to a device file',
  usage: 'echo hello | nucleo write <path> [--overwrite]',
  options: { overwrite: { type: 'boolean', short: 'f' } },
  args: [1, 1],
  async run(ctx, [a]) {
    const dev = ctx.device();
    const p = dp(a);
    if (ctx.stdin.isTTY) ctx.ui.info(ctx.ui.c.dim(`type the content, then ${process.platform === 'win32' ? 'Ctrl+Z and Enter' : 'Ctrl+D'} (or pipe a file in)`));
    const body = await readAll(ctx.stdin);
    try { await dev.fs.write(p, body, { overwrite: !!(ctx.values.overwrite || ctx.values.yes) }); } catch (e) { throw toCliError(e, p); }
    ctx.ui.json ? ctx.ui.data({ ok: true, path: p, bytes: body.length }) : ctx.ui.info(`${ctx.ui.c.green('✓')} ${p}  ${human(body.length)}`);
  },
};

FS.find = {
  summary: 'Search by name, type and size',
  usage: 'nucleo find [<path>] [<glob>] [--name <glob>] [--type f|d] [--min-size 1M] [--max-size 10M] [--max-depth n] [-a] [--json]',
  details: ['A glob after the path is the same as --name: nucleo find Pictures "*.jpg". Names match without regard to case.'],
  options: { name: { type: 'string' }, type: { type: 'string' }, 'min-size': { type: 'string' }, 'max-size': { type: 'string' }, 'max-depth': { type: 'string' }, all: { type: 'boolean', short: 'a' }, limit: { type: 'string' } },
  args: [0, 2],
  async run(ctx, args) {
    const { values, ui } = ctx;
    let [p, glob] = args;
    const wild = (s) => /[*?[{]/.test(s);
    if (args.length === 1 && wild(p) && !values.name) { glob = p; p = undefined; }
    else if (args.length === 2 && wild(p) && !wild(glob)) [p, glob] = [glob, p];     // find '*.jpg' Pictures
    if (glob != null && values.name) throw usage('give the name pattern once: as an argument or with --name');
    const dev = ctx.device();
    const type = values.type == null ? null : { f: 'file', file: 'file', d: 'dir', dir: 'dir' }[values.type];
    if (values.type != null && !type) throw usage('--type is f (files) or d (folders)');
    const r = await ops.find(dev.fs, dp(p), {
      name: values.name || glob || null, type, minSize: parseSize(values['min-size'], '--min-size'), maxSize: parseSize(values['max-size'], '--max-size'),
      maxDepth: values['max-depth'] != null ? count(values['max-depth'], '--max-depth') : Infinity, hidden: !!values.all,
      limit: values.limit != null ? count(values.limit, '--limit') : 10000,
    });
    r.results.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    if (ui.json) return ui.data(r);
    for (const h of r.results) ui.out(h.type === 'dir' ? ui.c.blue(h.path + '/') : `${h.path}  ${ui.c.dim(human(h.size))}`);
    if (r.truncated) ui.warn('more results than --limit');
  },
};

FS.du = {
  summary: 'Total size of files and folders',
  usage: 'nucleo du [<path>...] [--json]',
  args: [0, Infinity],
  async run(ctx, args) {
    const dev = ctx.device();
    const out = [];
    for (const p of await dps(dev, args.length ? args : [''])) { ctx.ui.progress(`measuring ${p}…`); out.push(await ops.usage(dev.fs, p)); }
    if (ctx.ui.json) return ctx.ui.data(out.length === 1 ? out[0] : out);
    for (const u of out) ctx.ui.out(`${human(u.bytes).padStart(9)}  ${u.path}  ${ctx.ui.c.dim(`${u.files} files, ${u.folders} folders`)}`);
  },
};

FS.df = {
  summary: 'Free space on the device',
  usage: 'nucleo df [--json]',
  args: [0, 0],
  async run(ctx) {
    const dev = ctx.device();
    const s = await dev.storage();
    const m = await dev.fs.mounts().catch(() => ({ mounts: [] }));
    const out = { free: s.free, total: s.total, used: s.total != null && s.free != null ? s.total - s.free : null, mounts: m.mounts || [] };
    if (ctx.ui.json) return ctx.ui.data(out);
    if (out.total == null) ctx.ui.out('The device does not report its free space.');
    else ctx.ui.out(`${human(out.free)} free of ${human(out.total)} (${Math.round((out.used / out.total) * 100)}% used)`);
    if (out.mounts.length) {
      const names = out.mounts.map((mt) => '/' + String(mt.name || mt.path || '?').replace(/^\/+/, '') + (mt.writable === false ? ' (read-only)' : ''));
      ctx.ui.out(`Top folders: ${names.join('  ')}`);
    }
  },
};

FS.watch = {
  endsOnInterrupt: true,                       // Ctrl+C is how it ends: exit 0
  summary: 'Show file changes on the device as they happen',
  usage: 'nucleo watch [<path>] [--json]',
  details: ['Runs until Ctrl+C. With --json, one JSON object per line (for scripts).'],
  args: [0, 1],
  async run(ctx, [p]) {
    const { ui } = ctx;
    const dev = ctx.device();
    const root = dp(p ?? '/');
    const auth = await dev.authStatus();
    if (!auth.paired) throw new CliError('auth', 'this computer is not paired with the device', { hint: 'pair again with: nucleo connect ' + dev.host });
    await watch(dev, root, (ev) => {
      if (ui.json) ctx.stdout.write(JSON.stringify(ev) + '\n');
      else ui.out(`${ui.c.dim(ev.time.slice(11, 19))}  ${({ write: ui.c.green('write '), delete: ui.c.red('delete'), mkdir: ui.c.blue('mkdir '), move: ui.c.yellow('move  ') })[ev.op] || ev.op.padEnd(6)}  ${ev.path || '?'}`);
    }, { signal: ctx.signal, onState: (s) => ui.info(ui.c.dim(`[${s}] watching ${root} on ${dev.host}`)) });
  },
};

// ── trash ──
const TRASH = {};
TRASH.ls = {
  summary: 'What is in the Recycle Bin',
  usage: 'nucleo trash ls [--json]',
  args: [0, 0],
  async run(ctx) {
    const items = await ops.trashList(ctx.device().fs);
    if (ctx.ui.json) return ctx.ui.data(items);
    if (!items.length) return ctx.ui.info('The Recycle Bin is empty.');
    for (const i of items) ctx.ui.out(`${String(i.id).padStart(3)}  ${when(Date.parse(i.deleted)) || ''.padEnd(18)}${i.orig}`);
  },
};
TRASH.restore = {
  summary: 'Put an item back (by number, original path or name)',
  usage: 'nucleo trash restore <number|path|name> [--to <path>] [--overwrite]',
  options: { to: { type: 'string' }, overwrite: { type: 'boolean', short: 'f' } },
  args: [1, 1],
  async run(ctx, [key]) {
    const r = await ops.trashRestore(ctx.device().fs, key, { to: ctx.values.to ? dp(ctx.values.to) + (/[/\\]$/.test(ctx.values.to) ? '/' : '') : null, overwrite: !!ctx.values.overwrite });
    ctx.ui.json ? ctx.ui.data({ ok: true, ...r }) : ctx.ui.info(`${ctx.ui.c.green('✓')} restored ${r.restored}`);
  },
};
TRASH.empty = {
  summary: 'Erase everything in the Recycle Bin for good',
  usage: 'nucleo trash empty [-y]',
  args: [0, 0],
  async run(ctx) {
    const dev = ctx.device();
    if (!ctx.values.yes) {
      const n = (await ops.trashList(dev.fs)).length;
      if (!n) return ctx.ui.info('The Recycle Bin is already empty.');
      const ok = await ctx.ui.confirm(`Erase the ${n} item${n === 1 ? '' : 's'} in the Recycle Bin for good?`);
      if (ok == null) throw usage('refusing to erase without confirmation', 'add -y to empty it from a script');
      if (!ok) throw new CliError('declined', 'nothing erased');
    }
    const r = await ops.trashEmpty(dev.fs);
    ctx.ui.json ? ctx.ui.data({ ok: true, ...r }) : ctx.ui.info(`${ctx.ui.c.green('✓')} ${r.removed} erased${r.kept ? `, ${r.kept} kept (could not be erased)` : ''}`);
  },
};

C.fs = { summary: 'File commands (also usable without "fs": nucleo ls, nucleo cp …)', group: FS };
C.trash = { summary: 'The device\'s Recycle Bin', group: TRASH };

C.doctor = {
  summary: 'Check the connection end to end: address, access, storage, a write/read test, live events',
  usage: 'nucleo doctor [--no-write] [--json]',
  details: [
    'The write test sends a 300 KiB file to /data, reads it back, compares it byte for byte and deletes it;',
    'it also measures upload and download speed. --no-write skips it (nothing on the device changes).',
  ],
  options: { 'no-write': { type: 'boolean' } },
  args: [0, 0],
  async run(ctx) {
    const { ui, values } = ctx;
    const checks = [];
    const mark = { ok: ui.c.green('✓'), warn: ui.c.yellow('!'), fail: ui.c.red('✗'), skip: ui.c.dim('–') };
    const add = (name, status, detail, hint = '', data = null) => {
      checks.push({ name, status, detail, ...(hint ? { hint } : {}), ...(data || {}) });
      if (!ui.json) ui.out(`${mark[status]} ${name.padEnd(12)} ${detail}${hint ? ui.c.dim(`  → ${hint}`) : ''}`);
    };
    const finish = () => {
      const bad = checks.some((c) => c.status === 'fail');
      if (ui.json) ui.data({ ok: !bad, checks });
      return bad ? EXIT.FAILED : EXIT.OK;
    };
    const [major] = process.versions.node.split('.').map(Number);
    add('node', major >= 22 ? 'ok' : 'warn', `Node.js ${process.versions.node}, nucleo ${VERSION}`, major >= 22 ? '' : 'Node.js 22+ is needed for watch and the event check');
    let dev;
    try { dev = ctx.device(); } catch (e) { add('device', 'fail', toCliError(e).message, 'connect one with: nucleo connect <address>'); return finish(); }
    let s;
    const t0 = Date.now();
    try { s = await dev.identify(); } catch (e) { const err = toCliError(e); add('reach', 'fail', `${dev.base}: ${err.message}`, err.hint); return finish(); }
    const ms = Date.now() - t0;
    add('reach', ms < 1500 ? 'ok' : 'warn', `${dev.base} answered in ${ms} ms`, ms < 1500 ? '' : 'slow link: weak Wi-Fi or a busy device', { latencyMs: ms });
    const caps = await dev.caps();
    add('device', 'ok', `NucleoOS ${s.version || '?'}${caps.edition ? ` (${caps.edition})` : ''}; features from ${caps.source === 'device' ? 'the device' : caps.source === 'fallback' ? 'the release table' : 'nowhere (basic file API assumed)'}`);
    let auth;
    try { auth = await dev.authStatus(); } catch (e) { add('access', 'fail', toCliError(e).message); return finish(); }
    if (!auth.paired) { add('access', 'fail', `not allowed in (${auth.method})`, `nucleo connect ${dev.host}`); return finish(); }
    add('access', 'ok', `${auth.method}${auth.user ? ` as ${auth.user.name}` : ''}`);
    const st = s.storage || {};
    const free = Number(st.free_bytes), total = Number(st.total_bytes);
    if (total > 0) add('storage', free / total < 0.05 ? 'warn' : 'ok', `${human(free)} free of ${human(total)}`, free / total < 0.05 ? 'the card is almost full' : '', { freeBytes: free, totalBytes: total });
    else add('storage', 'skip', 'not reported by the device');
    if (values['no-write']) add('write test', 'skip', 'skipped (--no-write)');
    else {
      const probe = `/data/.nucleo-doctor-${Math.random().toString(36).slice(2, 8)}.bin`;
      const bytes = new Uint8Array(300 * 1024);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 2654435761) >>> 24;
      try {
        const a = Date.now();
        await dev.fs.write(probe, bytes, { overwrite: false });
        const up = (Date.now() - a) / 1000;
        const b = Date.now();
        const back = await dev.fs.read(probe);
        const down = (Date.now() - b) / 1000;
        const same = back && back.length === bytes.length && Buffer.compare(Buffer.from(back), Buffer.from(bytes)) === 0;
        add('write test', same ? 'ok' : 'fail', same ? `300 KiB written, read back identical — ↑ ${human(bytes.length / up)}/s, ↓ ${human(bytes.length / down)}/s` : 'the file read back differs from the one written', same ? '' : 'the card may be failing: back it up', same ? { bytes: bytes.length, uploadBytesPerSecond: Math.round(bytes.length / up), downloadBytesPerSecond: Math.round(bytes.length / down) } : null);
      } catch (e) { const err = toCliError(e); add('write test', 'fail', err.message, err.hint); }
      finally { await dev.fs.remove(probe).catch(() => {}); }
    }
    try { const t = await probeEvents(dev); add('events', 'ok', `live event stream answered in ${t} ms`, '', { latencyMs: t }); }
    catch (e) { add('events', e.code === 'unsupported' ? 'skip' : 'warn', `live events: ${e.message}`, e.code === 'unsupported' ? '' : 'nucleo watch will not work; files still do'); }
    add('config', 'ok', ctx.cfg.file);
    return finish();
  },
};

C.discover = {
  summary: 'Find NucleoOS devices on this network',
  usage: 'nucleo discover [--scan] [--timeout <seconds>] [--json]',
  details: [
    'Asks over mDNS for devices that announce themselves (_nucleoos._tcp). --scan also asks every address of this',
    'computer\'s private subnets (up to 1024 per network adapter) for the editions that do not announce.',
  ],
  options: { scan: { type: 'boolean' }, port: { type: 'string', multiple: true } },
  args: [0, 0],
  async run(ctx) {
    const { ui, values, cfg } = ctx;
    const { discover } = await import('./discover.mjs');
    const ports = (values.port || ['80']).map(Number);
    if (ports.some((p) => !(p > 0 && p < 65536))) throw usage('--port takes a TCP port number');
    ui.info(ui.c.dim(`looking for devices${values.scan ? ' (mDNS and a scan of this network)' : ' (mDNS)'}…`));
    const known = (url) => Object.keys(cfg.data.devices).find((a) => cfg.data.devices[a].url === url) || null;
    const list = await discover({
      timeoutMs: values.timeout ? Number(values.timeout) * 1000 : 2500, scan: !!values.scan, ports,
      onProgress: (n, total) => ui.progress(`scanning ${n}/${total} addresses…`),
      onFound: (d) => { if (!ui.json) ui.out(`${ui.c.bold(d.address.padEnd(21))} NucleoOS ${(d.version || '?').padEnd(18)} ${(d.edition || '').padEnd(10)} ${d.host ? ui.c.dim(d.host + ' ') : ''}${known(d.url) ? ui.c.green(`[${known(d.url)}]`) : ''}`); },
    });
    if (ui.json) return ui.data(list.map((d) => ({ ...d, alias: known(d.url) })));
    if (!list.length) ui.info(values.scan ? 'No device found. Is it on, and on the same network as this computer?' : 'No device announced itself. Try: nucleo discover --scan');
    else if (list.some((d) => !known(d.url))) ui.info(ui.c.dim(`connect with: nucleo connect ${list.find((d) => !known(d.url)).address}`));
  },
};

C.completion = {
  summary: 'Print the tab-completion script for a shell (bash, zsh, fish, powershell)',
  usage: 'nucleo completion <bash|zsh|fish|powershell>',
  details: [
    'bash:        echo \'eval "$(nucleo completion bash)"\' >> ~/.bashrc',
    'zsh:         echo \'eval "$(nucleo completion zsh)"\' >> ~/.zshrc',
    'fish:        nucleo completion fish > ~/.config/fish/completions/nucleo.fish',
    'PowerShell:  nucleo completion powershell | Out-String | Invoke-Expression   (add it to $PROFILE)',
    'Device paths complete too: names come from the current device as you type (":Docu<Tab>").',
  ],
  args: [1, 1],
  async run(ctx, [shell]) {
    const { script } = await import('./complete.mjs');
    const s = script(shell);
    if (!s) throw usage(`no completion for "${shell}"`, 'one of: bash, zsh, fish, powershell');
    ctx.stdout.write(s);
  },
};

C.mcp = {
  endsOnInterrupt: true,
  summary: 'Run the MCP server (stdio) so AI assistants can work with the device\'s files',
  usage: 'nucleo mcp [--root /data] [--read-only] [--allow-permanent-delete] [--local-root <folder>]',
  details: [
    'Speaks MCP over standard input/output. By default the assistant stays in /data, and nothing it does can lose a file',
    'for good: deletions and replaced files go to the Recycle Bin, and a full bin is refused. It uses the device and',
    'session saved by nucleo connect, and never sees a PIN or a password.',
  ],
  options: { root: { type: 'string' }, 'read-only': { type: 'boolean' }, 'allow-permanent-delete': { type: 'boolean' }, 'local-root': { type: 'string' } },
  args: [0, 0],
  async run(ctx) {
    const { runMcpStdio } = await import('./mcp.mjs');
    const v = ctx.values;
    if (v['local-root']) {
      let st = null;
      try { st = statSync(v['local-root']); } catch {}
      if (!st || !st.isDirectory()) throw usage(`--local-root ${v['local-root']}: no such folder on this computer`);
    }
    await runMcpStdio({
      deviceFactory: () => ctx.device(),
      root: v.root ? ops.devicePath(v.root) : ops.HOME,
      readOnly: !!v['read-only'],
      allowPermanentDelete: !!v['allow-permanent-delete'],
      localRoot: v['local-root'] ? resolve(v['local-root']) : null,
      signal: ctx.signal,
    });
  },
};

C.version = { summary: 'Print the version', usage: 'nucleo version', args: [0, 0], async run(ctx) { ctx.ui.json ? ctx.ui.data({ version: VERSION, node: process.versions.node }) : ctx.ui.out(VERSION); } };

// Top-level shortcuts for the file commands.
const SHORT = Object.keys(FS);

// ── help ──
function helpText(ui, cmdPath, spec) {
  const lines = [];
  if (!spec) {
    lines.push(`${ui.c.bold('nucleo')} ${VERSION} — files of a NucleoOS device, from a terminal, a script or an AI assistant`, '');
    lines.push(ui.c.bold('Usage:') + ' nucleo <command> [options]', '', ui.c.bold('Devices:'));
    for (const k of ['discover', 'connect', 'login', 'logout', 'devices', 'use', 'forget', 'status', 'doctor']) lines.push(`  ${k.padEnd(12)} ${C[k].summary}`);
    lines.push('', ui.c.bold('Files') + ui.c.dim(' (nucleo <cmd> or nucleo fs <cmd>; relative device paths start in /data; ":" marks a device path in cp/sync):'));
    for (const k of SHORT) lines.push(`  ${k.padEnd(12)} ${FS[k].summary}`);
    lines.push('', ui.c.bold('Recycle Bin:'));
    for (const k of Object.keys(TRASH)) lines.push(`  ${('trash ' + k).padEnd(12)} ${TRASH[k].summary}`);
    lines.push('', ui.c.bold('AI assistants:'), `  mcp          ${C.mcp.summary}`);
    lines.push('', ui.c.bold('Shell:'), `  completion   ${C.completion.summary}`, `  version      ${C.version.summary}`);
    lines.push('', ui.c.bold('Global options:'),
      '  -d, --device <alias|address>  device to use (default: the current one, or $NUCLEO_DEVICE)',
      '  --json                        machine-readable output on stdout (errors too)',
      '  -q, --quiet                   no progress or info lines',
      '  -v, --verbose                 one line per HTTP request on stderr (never the session)',
      '  -y, --yes                     answer yes: overwrite, erase without asking',
      '  --timeout <seconds>           per request (default 20; transfers wait as long as bytes keep moving)',
      '  --no-color                    no colours (also $NO_COLOR)',
      '  -h, --help                    help; -V, --version: the version',
      '', `Exit codes: 0 ok · 1 failed · 2 usage · 3 offline · 4 not paired/refused · 5 not found · 6 exists · 7 no space · 8 partly failed · 130 interrupted`,
      'Global options go before or after the command. More: nucleo help <command>');
    return lines.join('\n');
  }
  lines.push(`${ui.c.bold('nucleo ' + cmdPath)} — ${spec.summary}`, '');
  if (spec.group) {
    for (const [k, s] of Object.entries(spec.group)) lines.push(`  ${(cmdPath + ' ' + k).padEnd(16)} ${s.summary}`);
    return lines.join('\n');
  }
  lines.push(ui.c.bold('Usage:') + ' ' + spec.usage);
  if (spec.details) lines.push('', ...spec.details.map((d) => '  ' + d));
  const opts = Object.keys(spec.options || {});
  if (opts.length) {
    const cmd = cmdPath.split(' ').pop();
    const rows = opts.map((k) => {
      const [arg, text] = OPT_DOC[`${cmd}:${k}`] || OPT_DOC[k] || ['', ''];
      return [(spec.options[k].short ? `-${spec.options[k].short}, ` : '    ') + '--' + k + (arg ? ' ' + arg : ''), text];
    });
    const w = Math.min(34, Math.max(...rows.map((r) => r[0].length)) + 2);
    lines.push('', ui.c.bold('Options:'), ...rows.map(([a, t]) => `  ${a.padEnd(w)}${t}`));
  }
  const ex = EXAMPLES[cmdPath] || EXAMPLES[cmdPath.split(' ').pop()];
  if (ex) lines.push('', ui.c.bold('Examples:'), ...ex.map((e) => '  ' + e));
  lines.push('', ui.c.dim('Global options: -d/--device --json -q/--quiet -v/--verbose -y/--yes --timeout --no-color  (nucleo --help)'));
  return lines.join('\n');
}

// What each option does, for "nucleo help <command>": [value name, text]. "<command>:<option>" for a meaning of its own.
const OPT_DOC = {
  overwrite: ['', 'replace files that are already there'],
  'skip-existing': ['', 'leave files that are already there alone'],
  update: ['', 'replace a file only when its size differs'],
  'dry-run': ['', 'show what would happen, change nothing'],
  'fail-fast': ['', 'stop at the first file that fails (default: carry on, report at the end)'],
  recursive: ['', 'folders and everything in them'],
  exclude: ['<glob>', 'skip names (or paths, with "/") that match; repeatable'],
  'no-default-excludes': ['', 'also copy OS leftovers (.DS_Store, Thumbs.db, desktop.ini, ._*…)'],
  long: ['', 'size, date and protection of each entry'],
  all: ['', 'include names starting with "."'],
  sort: ['name|size|time', 'order of the entries (default name)'],
  depth: ['<n>', 'levels to show (default 3)'],
  limit: ['<n>', 'stop after this many entries'],
  permanent: ['', 'erase for good instead of the Recycle Bin (asks first; -y in scripts)'],
  force: ['', 'no error for paths that do not exist'],
  parents: ['', 'accepted for habit: parents are always created'],
  type: ['f|d', 'files or folders only'],
  'min-size': ['<size>', 'at least this big (500, 64K, 10M, 2G)'],
  'max-size': ['<size>', 'at most this big'],
  'max-depth': ['<n>', 'folder levels to descend'],
  to: ['<path>', 'restore there instead (a folder: into it)'],
  pin: ['<pin>', 'the PIN shown on the device (else asked; or $NUCLEO_PIN)'],
  name: ['<alias>', 'name to save the device under (default: from the device)'],
  user: ['<name>', 'account name, on devices with accounts (or $NUCLEO_USER)'],
  'password-stdin': ['', 'read the password from standard input (scripts)'],
  'no-default': ['', 'do not make it the current device'],
  'no-write': ['', 'skip the write/read test'],
  scan: ['', 'also ask every address of this computer\'s private networks'],
  port: ['<port>', 'with --scan: port to try (default 80); repeatable'],
  delete: ['', 'set aside what is no longer in the source (in <dest>/.nucleo-removed-<time>/)'],
  purge: ['', 'with --delete: erase instead of setting aside (asks first)'],
  root: ['<folder>', 'device folder the assistant may use (default /data; relative = inside /data; / for all)'],
  'read-only': ['', 'only the tools that cannot change anything'],
  'allow-permanent-delete': ['', 'let the assistant erase and replace for good'],
  'local-root': ['<folder>', 'the one folder of this computer the assistant may read and write'],
  system: ['', 'allow it outside /data, on the system\'s own files'],
  'find:name': ['<glob>', 'name pattern (same as the glob argument)'],
  'ls:recursive': ['', 'list sub-folders too'],
  'write:overwrite': ['', 'replace the file if it exists'],
  'mv:overwrite': ['', 'replace a file at the target'],
};

const EXAMPLES = {
  connect: ['nucleo connect 192.168.1.40                  # asks for the PIN on the device screen', 'nucleo connect cardputer.local --pin 123456 --name desk', 'echo "$PASS" | nucleo login https://host/nucleo/ --user anna --password-stdin'],
  discover: ['nucleo discover', 'nucleo discover --scan --json'],
  login: ['nucleo login https://host/nucleo/ --user anna', 'echo "$PASS" | nucleo login https://host/nucleo/ --user anna --password-stdin'],
  logout: ['nucleo logout', 'nucleo logout desk'],
  devices: ['nucleo devices', 'nucleo devices --json'],
  use: ['nucleo use desk'],
  forget: ['nucleo forget desk'],
  stat: ['nucleo stat Pictures/a.jpg', 'nucleo stat "Pictures/*.jpg" --json'],
  df: ['nucleo df', 'nucleo df --json'],
  version: ['nucleo version', 'nucleo --version --json'],
  status: ['nucleo status', 'nucleo status -d desk --json | jq .storage'],
  doctor: ['nucleo doctor', 'nucleo doctor --no-write --json'],
  ls: ['nucleo ls -l Pictures', 'nucleo ls -la /system/config', 'nucleo ls --sort size -l Music --json'],
  tree: ['nucleo tree Documents --depth 2'],
  cat: ['nucleo cat Documents/notes.txt | less', 'nucleo cat Pictures/a.jpg > a.jpg'],
  get: ['nucleo get Documents/report.pdf', 'nucleo get -r Pictures ./backup --update', 'nucleo get -r Music . -x "*.wav"'],
  put: ['nucleo put report.pdf Documents/', 'nucleo put -r ./holiday Pictures/ --skip-existing', 'nucleo put *.mp3 Music/ --dry-run'],
  cp: ['nucleo cp report.pdf :Documents/', 'nucleo cp -r :Pictures ./backup', 'nucleo cp :notes.txt :Archive/notes-2026.txt', 'nucleo cp photo.jpg desk:Pictures/'],
  sync: ['nucleo sync ./music :Music --dry-run', 'nucleo sync ./music :Music --delete -y', 'nucleo sync :Documents ./docs-backup -x "*.tmp"'],
  mv: ['nucleo mv Documents/draft.txt Documents/final.txt', 'nucleo mv a.jpg b.jpg Pictures/'],
  rm: ['nucleo rm Pictures/blurry.jpg            # to the Recycle Bin', 'nucleo rm -r Downloads/old', 'nucleo rm --permanent -y Temp/cache.bin'],
  mkdir: ['nucleo mkdir Projects/2026/q4'],
  write: ['echo "buy milk" | nucleo write Notes/todo.txt', 'nucleo write Notes/todo.txt --overwrite < todo.txt'],
  find: ['nucleo find --name "*.jpg" --min-size 2M', 'nucleo find Music --type d --max-depth 1'],
  du: ['nucleo du Pictures Music'],
  watch: ['nucleo watch Documents', 'nucleo watch --json | jq -r .path'],
  'trash restore': ['nucleo trash ls', 'nucleo trash restore 1', 'nucleo trash restore /data/Pictures/a.jpg --to Pictures/a-restored.jpg', 'nucleo trash restore 2 --to Documents/'],
  'trash ls': ['nucleo trash ls', 'nucleo trash ls --json'],
  'trash empty': ['nucleo trash empty', 'nucleo trash empty -y'],
  mcp: ['claude mcp add nucleo -- nucleo mcp', 'nucleo mcp --root /data/Documents --read-only', 'nucleo mcp --local-root ~/Desktop/for-the-device'],
  completion: ['eval "$(nucleo completion bash)"', 'nucleo completion powershell | Out-String | Invoke-Expression'],
};

// Global options written before the command move behind it, where the command's parser reads them.
function hoistGlobals(argv) {
  const lead = [];
  let i = 0;
  const flag = (a) => {
    if (a.startsWith('--')) { const n = a.slice(2).split('=')[0]; return GLOBAL[n] ? [n, GLOBAL[n]] : null; }
    if (/^-[a-zA-Z]$/.test(a)) { const e = Object.entries(GLOBAL).find(([, o]) => o.short === a[1]); return e || null; }
    return null;
  };
  while (i < argv.length && argv[i].startsWith('-') && argv[i] !== '-' && argv[i] !== '--') {
    const f = flag(argv[i]);
    if (!f || f[0] === 'help') break;
    lead.push(argv[i]);
    if (f[1].type === 'string' && !argv[i].includes('=')) { if (i + 1 < argv.length) lead.push(argv[i + 1]); i++; }
    i++;
  }
  if (!lead.length || i >= argv.length) return argv;
  const rest = argv.slice(i);
  const found = lookup(rest);
  if (!found) return argv;
  const head = rest.length - found.rest.length;                     // "trash ls" is two words
  return [...rest.slice(0, head), ...lead, ...found.rest];
}

function lookup(argv) {
  const [a, b] = argv;
  if (a === 'fs' || a === 'trash') {
    const group = a === 'fs' ? FS : TRASH;
    const alias = { download: 'get', pull: 'get', upload: 'put', push: 'put', list: 'ls', dir: 'ls', del: 'rm', delete: 'rm', move: 'mv', copy: 'cp', md: 'mkdir', ren: 'mv', rename: 'mv', restore: 'restore' }[b] || b;
    if (b == null || b.startsWith('-')) return { path: a, spec: C[a], rest: argv.slice(1) };
    if (!group[alias]) throw usage(`unknown command "${a} ${b}"`, `see: nucleo help ${a}`);
    return { path: `${a} ${alias}`, spec: group[alias], rest: argv.slice(2) };
  }
  const alias = { download: 'get', pull: 'get', upload: 'put', push: 'put', list: 'ls', dir: 'ls', del: 'rm', delete: 'rm', move: 'mv', copy: 'cp', rename: 'mv' }[a] || a;
  if (C[alias] && !C[alias].group) return { path: alias, spec: C[alias], rest: argv.slice(1) };
  if (FS[alias]) return { path: alias, spec: FS[alias], rest: argv.slice(1) };
  return null;
}

// ── tab completion (`nucleo __complete`, called by the scripts of complete.mjs) ──
// Which positional arguments are device paths, local paths, or either (scp-like).
const POS = {
  ls: 'device', tree: 'device', stat: 'device', cat: 'device', mv: 'device', rm: 'device', mkdir: 'device', find: 'device',
  du: 'device', watch: 'device', write: 'device', get: 'get', put: 'mixed', cp: 'mixed', sync: 'mixed',
  use: 'alias', forget: 'alias', logout: 'alias', completion: 'shell', help: 'command',
};
const VALUES = { sort: ['name', 'size', 'time'], type: ['f', 'd'] };

async function complete(argv, { env, stdout }) {
  let shell = 'bash', words;
  const i = argv.indexOf('--');
  const si = argv.indexOf('--shell');
  if (si >= 0) shell = argv[si + 1];
  const li = argv.indexOf('--line');
  if (li >= 0) words = (await import('./complete.mjs')).splitLine(argv[li + 1] || '').slice(1);     // drop "nucleo"
  else words = i >= 0 ? argv.slice(i + 1) : [];
  const { FILES, EMPTY } = await import('./complete.mjs');
  words = words.map((w) => (w === EMPTY ? '' : w));
  if (!words.length) words = [''];
  const cur = words[words.length - 1];
  const prev = words.slice(0, -1);
  const cfg = loadConfig(env);
  const aliases = Object.keys(cfg.data.devices);
  const starts = (list, w = cur) => list.filter((x) => x.toLowerCase().startsWith(w.toLowerCase()));
  const say = (list) => {
    // bash breaks words at ":": it only replaces what follows the last ":" of the word being typed
    const cut = shell === 'bash' && cur.includes(':') ? cur.lastIndexOf(':') + 1 : 0;
    // A name from the device with a control or direction character (a newline splits one name into two candidates,
    // an escape draws on the terminal) is never offered: it is typed by hand or not at all.
    list = list.filter((x) => !/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(x));
    stdout.write(list.map((x) => x.slice(cut)).join('\n') + (list.length ? '\n' : ''));
  };
  const commands = [...Object.keys(C).filter((k) => !C[k].hidden), ...SHORT];

  // the command
  if (!prev.length) return say(starts(commands));
  if (prev[0] === 'help') return say(prev.length === 1 ? starts([...commands, 'fs', 'trash']) : []);
  let spec, path, rest;
  if ((prev[0] === 'fs' || prev[0] === 'trash')) {
    const group = prev[0] === 'fs' ? FS : TRASH;
    if (prev.length === 1) return say(starts(Object.keys(group)));
    spec = group[prev[1]]; path = prev[1]; rest = prev.slice(2);
  } else {
    const f = (() => { try { return lookup(prev); } catch { return null; } })();
    if (!f) return say([]);
    spec = f.spec; path = f.path.split(' ').pop(); rest = f.rest;
  }
  if (!spec || spec.group) return say([]);
  const opts = { ...GLOBAL, ...(spec.options || {}) };
  // the value of an option
  const last = prev[prev.length - 1];
  if (last && /^-/.test(last) && !last.includes('=')) {
    const name = last.startsWith('--') ? last.slice(2) : Object.keys(opts).find((k) => opts[k].short === last.slice(1));
    const o = name && opts[name];
    if (o && o.type === 'string') {
      if (name === 'device') return say(starts(aliases));
      if (VALUES[name]) return say(starts(VALUES[name]));
      if (name === 'root' || name === 'to') return say(await devicePaths(cur, '', env, cfg));
      return say([FILES]);
    }
  }
  if (cur.startsWith('-')) {
    const names = Object.keys(opts).map((k) => '--' + k);
    return say(starts(names));
  }
  // positionals
  const kind = POS[path] || (path === 'restore' ? null : null);
  if (kind === 'alias') return say(starts(aliases));
  if (kind === 'shell') return say(starts(['bash', 'zsh', 'fish', 'powershell']));
  if (kind === 'command') return say(starts(commands));
  if (kind === 'device') return say(await devicePaths(cur, '', env, cfg, deviceOf(rest, cfg, env)));
  if (kind === 'get' || kind === 'mixed') {
    const m = /^([A-Za-z0-9][A-Za-z0-9_-]+):(.*)$/.exec(cur);
    if (cur.startsWith(':')) return say(await devicePaths(cur.slice(1), ':', env, cfg, deviceOf(rest, cfg, env)));
    if (m && cfg.get(m[1])) return say(await devicePaths(m[2], m[1] + ':', env, cfg, m[1]));
    if (kind === 'get' && !/^[.~\\]|^[A-Za-z]:[\\/]|\\/.test(cur) && !rest.filter((w) => !w.startsWith('-')).length) return say(await devicePaths(cur, '', env, cfg, deviceOf(rest, cfg, env)));
    return say([FILES]);
  }
  return say([]);
}

// "-d <alias>" typed earlier on the line, else the current device.
function deviceOf(rest, cfg, env) {
  for (let i = 0; i < rest.length - 1; i++) if (rest[i] === '-d' || rest[i] === '--device') return rest[i + 1];
  return env.NUCLEO_DEVICE || cfg.data.current;
}

// Names in the device folder the word points into; quick (1.5 s) and silent: a completion never prints an error.
async function devicePaths(word, prefix, env, cfg, ref = env.NUCLEO_DEVICE || cfg.data.current) {
  if (!ref) return [];
  const entry = cfg.get(ref);
  if (!entry) return [];
  const slash = word.lastIndexOf('/');
  const dirPart = slash >= 0 ? word.slice(0, slash + 1) : '';
  const namePart = word.slice(slash + 1).toLowerCase();
  const dir = dirPart === '' ? ops.HOME : dirPart === '/' ? '/' : dp(dirPart);
  try {
    const dev = new Device({ url: entry.url, cookies: entry.cookies || {} });
    const r = await dev.fetch('/api/fs/list?path=' + encodeURIComponent(dir), { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return [];
    const j = await r.json();
    return (j.entries || [])
      .filter((e) => e && typeof e.name === 'string' && e.name.toLowerCase().startsWith(namePart) && (namePart.startsWith('.') || !e.name.startsWith('.')))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => prefix + dirPart + e.name + (e.type === 'dir' ? '/' : ''));
  } catch { return []; }
}

async function readAll(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks);
}

// ── entry ──
export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr, stdin = process.stdin, signal = null } = {}) {
  const pre = createUi({ json: argv.includes('--json'), color: argv.includes('--no-color') ? false : undefined, stdout, stderr, stdin });
  let ctx = null;
  try {
    if (!argv.length || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
      const sub = argv[0] === 'help' && argv.length > 1 ? lookup(argv.slice(1)) : null;
      if (argv[0] === 'help' && argv.length > 1 && !sub) throw usage(`unknown command "${argv.slice(1).join(' ')}"`);
      stdout.write(helpText(pre, sub && sub.path, sub && sub.spec) + '\n');
      return EXIT.OK;
    }
    if (argv[0] === '__complete') { await complete(argv.slice(1), { env, stdout }); return EXIT.OK; }
    argv = hoistGlobals(argv);
    if (argv[0] === '--version' || argv[0] === '-V') { stdout.write(argv.includes('--json') ? JSON.stringify({ version: VERSION, node: process.versions.node }) + '\n' : VERSION + '\n'); return EXIT.OK; }
    const found = lookup(argv);
    if (!found) throw usage(`unknown command "${argv[0]}"`, 'see: nucleo --help');
    const { spec, path, rest } = found;
    if (spec.group) { stdout.write(helpText(pre, path, spec) + '\n'); return EXIT.OK; }
    const [min, max] = spec.args || [0, Infinity];
    const { positionals, values } = parse(rest, spec.options || {}, { min, max, name: path });
    if (values.help) { stdout.write(helpText(pre, path, spec) + '\n'); return EXIT.OK; }
    ctx = makeContext({ env, signal, values, stdout, stderr, stdin });
    // Ctrl+C ends the command at once, whatever it was waiting for (requests to a stopped device never settle).
    const work = spec.run(ctx, positionals);
    work.catch(() => {});
    const stop = signal && !spec.endsOnInterrupt ? new Promise((_, reject) => {
      if (signal.aborted) reject(new CliError('cancelled', 'interrupted'));
      signal.addEventListener('abort', () => reject(new CliError('cancelled', 'interrupted')), { once: true });
    }) : null;
    if (stop) stop.catch(() => {});
    const code = await (stop ? Promise.race([work, stop]) : work);
    return typeof code === 'number' ? code : EXIT.OK;
  } catch (e) {
    const err = signal && signal.aborted ? new CliError('cancelled', 'interrupted') : toCliError(e);
    pre.clearProgress();
    // An upload stopped halfway leaves the core's hidden temporary file on the device: take it away.
    let cleaned = 0;
    if (ctx) for (const d of ctx.opened) cleaned += await d.cleanup().catch(() => 0);
    const partial = e && e.partial;
    if (argv.includes('--json')) stdout.write(JSON.stringify({ ok: false, error: err.toJSON(), ...(partial ? { done: { transferred: partial.transferred, bytes: partial.bytes, skipped: partial.skipped } } : {}) }, null, 2) + '\n');
    else {
      if (err.hint && err.hint.includes('<address>') && ctx && ctx.opened[0]) err.hint = err.hint.replace('<address>', ctx.opened[0].host);
      pre.error(err);
      if (partial && partial.transferred) stderr.write(pre.c.dim(`  ${partial.transferred} file(s) (${human(partial.bytes)}) had been transferred before it stopped\n`));
      if (cleaned) stderr.write(pre.c.dim(`  removed ${cleaned} unfinished temporary file(s) from the device\n`));
      if (ctx) for (const d of ctx.opened) for (const p of d.restored) stderr.write(pre.c.dim(`  ${p}: the replace was cut halfway; its previous version is back in place\n`));
      if (ctx) for (const d of ctx.opened) for (const p of d.stuck) pre.warn(`${p}: a hidden temporary file the device would not delete`);
    }
    if (env.NUCLEO_DEBUG && e && e.stack) stderr.write(e.stack + '\n');
    return err.exit;
  }
}
