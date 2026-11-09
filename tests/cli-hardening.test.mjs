/* SPDX-License-Identifier: AGPL-3.0-or-later */
// cli/ — the cases an adversarial review found: data that must never be lost (sync with conflicts, copies merged into
// a folder, devices that tell "a" from "A"), a device that lies or sends escape sequences, the MCP server's Recycle
// Bin, local paths and JSON-RPC edges, the system's own files, and the command line's own rough edges.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { main } from '../cli/lib/cli.mjs';
import * as ops from '../cli/lib/ops.mjs';
import { CliError } from '../cli/lib/errors.mjs';
import { createMcpServer } from '../cli/lib/mcp.mjs';
import { Device } from '../cli/lib/device.mjs';
import { fakeDevice } from './lib/cli-fake-device.mjs';

const work = mkdtempSync(join(tmpdir(), 'nucleo-cli-hard-'));
const env = { NUCLEO_CONFIG_DIR: join(work, 'config'), NO_COLOR: '1' };

async function run(args, { stdin = '' } = {}) {
  let out = '', err = '';
  const stdout = new Writable({ write(c, _e, cb) { out += c; cb(); } });
  const stderr = new Writable({ write(c, _e, cb) { err += c; cb(); } });
  const code = await main(args, { env, stdout, stderr, stdin: Readable.from([Buffer.from(stdin)]) });
  return { code, out, err, json: () => JSON.parse(out) };
}

let dev, ext;                                    // a FAT device (folds case) and one whose storage does not
before(async () => {
  dev = await fakeDevice({ dialect: 'p4' });
  ext = await fakeDevice({ dialect: 'p4', caseSensitive: true });
  assert.equal((await run(['connect', dev.url, '--name', 'fat'])).code, 0);
  assert.equal((await run(['connect', ext.url, '--name', 'ext', '--no-default'])).code, 0);
});
after(async () => { await dev.close(); await ext.close(); rmSync(work, { recursive: true, force: true }); });

const local = (rel, content) => { const p = join(work, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, content); return p; };

test('sync --delete --purge removes nothing when a conflict stopped a copy', async () => {
  local('S/x', 'a file here');
  dev.dirs.add('/data/S'); dev.dirs.add('/data/S/x');
  dev.files.set('/data/S/x/keep.txt', Buffer.from('precious'));
  const r = await run(['sync', join(work, 'S'), ':S', '--delete', '--purge', '-y']);
  assert.notEqual(r.code, 0);
  assert.ok(dev.files.has('/data/S/x/keep.txt'), 'nothing erased');
  assert.match(r.err, /conflict: nothing was removed|a folder is where the file goes/);
});

test('a device that tells "a" from "A" keeps both: no replacing Photo.JPG with photo.jpg', async () => {
  ext.dirs.add('/data/Case');
  ext.files.set('/data/Case/Photo.JPG', Buffer.from('theirs'));
  const r = await run(['put', local('up/photo.jpg', 'mine'), ':Case/', '-d', 'ext']);
  assert.equal(r.code, 0, r.err);
  assert.equal(ext.files.get('/data/Case/Photo.JPG').toString(), 'theirs');
  assert.equal(ext.files.get('/data/Case/photo.jpg').toString(), 'mine');
  // and on a FAT card the same command replaces under the card's spelling (asked, so here: refused without -f)
  dev.dirs.add('/data/Case');
  dev.files.set('/data/Case/Photo.JPG', Buffer.from('theirs'));
  assert.equal((await run(['put', join(work, 'up/photo.jpg'), ':Case/'])).code, 6);
  assert.equal((await run(['put', join(work, 'up/photo.jpg'), ':Case/', '-f'])).code, 0);
  assert.equal(dev.files.get('/data/Case/Photo.JPG').toString(), 'mine');
});

test('sync pull: two names that differ only in case are a conflict on Windows/macOS, never one silently lost or picked', async () => {
  ext.dirs.add('/data/C');
  ext.files.set('/data/C/A.txt', Buffer.from('upper'));
  ext.files.set('/data/C/a.txt', Buffer.from('lower!'));
  const dst = join(work, 'c8');
  const r = await run(['sync', 'ext:C', dst, '--json']);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    assert.notEqual(r.code, 0);
    assert.equal(r.json().failed.length, 2, 'both reported');
    assert.ok(!existsSync(dst) || readdirSync(dst).length === 0, 'neither copied: keeping one would be a guess');
  } else assert.equal(readdirSync(dst).length, 2);
});

test('cp -r into a folder that exists decides file by file (-u, -n), never all or nothing', async () => {
  dev.dirs.add('/data/A'); dev.dirs.add('/data/B'); dev.dirs.add('/data/B/A');
  dev.files.set('/data/A/new.txt', Buffer.from('new'));
  dev.files.set('/data/A/changed.txt', Buffer.from('version 2'));
  dev.files.set('/data/A/same.txt', Buffer.from('same'));
  dev.files.set('/data/B/A/changed.txt', Buffer.from('v1'));
  dev.files.set('/data/B/A/same.txt', Buffer.from('SAME'));
  const r = await run(['cp', '-r', '-u', ':A', ':B/', '--json']);
  assert.equal(r.code, 0, r.err);
  assert.equal(dev.files.get('/data/B/A/new.txt').toString(), 'new');
  assert.equal(dev.files.get('/data/B/A/changed.txt').toString(), 'version 2');
  assert.equal(dev.files.get('/data/B/A/same.txt').toString(), 'SAME', 'same size: left alone');
  assert.equal(r.json().skipped, 1);
  dev.files.delete('/data/B/A/new.txt');
  assert.equal((await run(['cp', '-r', '-n', ':A', ':B/'])).code, 0);
  assert.equal(dev.files.get('/data/B/A/new.txt').toString(), 'new', '-n still copies what is missing');
});

test('a device that sends more than it announced: nothing kept, nothing read past the cap', async () => {
  dev.files.set('/data/Lie/big.bin', Buffer.alloc(300000, 7));
  dev.dirs.add('/data/Lie');
  dev.lies.set('/data/Lie/big.bin', 10);
  const dst = join(work, 'lie.bin');
  const r = await run(['get', 'Lie/big.bin', dst]);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /more than the 10 bytes/);
  assert.ok(!existsSync(dst) && !existsSync(dst + '.nucleo-part') && !existsSync(dst + '.nucleo-part.json'));
  const s = createMcpServer({ deviceFactory: () => new Device({ url: dev.url }), log: () => {} });
  const res = (await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_file', arguments: { path: 'Lie/big.bin' } } })).result;
  assert.ok(res.isError, 'refused, not 300 KB handed to the model as "10 bytes"');
  dev.lies.clear();
});

test('a download the device refuses leaves no stray sidecar file', async () => {
  const dst = join(work, 'missing.txt');
  assert.equal((await run(['get', 'No/such.txt', dst])).code, 5);
  assert.ok(!existsSync(dst + '.nucleo-part.json'));
});

test('glob patterns: unclosed brackets are characters, [!a] negates; device paths take globs too', () => {
  assert.ok(ops.globToRegExp('a[1').test('a[1'));
  assert.ok(ops.globToRegExp('{a,b').test('{a,b'));
  assert.ok(ops.globToRegExp('[!a]*').test('bcd') && !ops.globToRegExp('[!a]*').test('abc'));
  assert.ok(ops.globToRegExp('IMG_??.{jpg,png}').test('img_01.PNG'));
});

test('rm, ls, get with a glob on the device', async () => {
  dev.dirs.add('/data/G');
  for (const n of ['f1.txt', 'f2.txt', 'g.txt', '.f3.txt']) dev.files.set('/data/G/' + n, Buffer.from(n));
  const l = await run(['ls', 'G/f*.txt', '--json']);
  assert.deepEqual(l.json().map((x) => x.path), ['/data/G/f1.txt', '/data/G/f2.txt'], 'hidden names only when the pattern says so');
  assert.equal((await run(['rm', 'G/f*.txt'])).code, 0);
  assert.ok(!dev.files.has('/data/G/f1.txt') && !dev.files.has('/data/G/f2.txt') && dev.files.has('/data/G/g.txt'));
  assert.equal((await run(['rm', 'G/zz*'])).code, 5, 'no match is an error');
  dev.files.delete('/system/config/trash.json');
});

test('trash restore --to a folder puts the item inside it', async () => {
  await run(['write', 'T/r.txt'], { stdin: 'restore me' });
  assert.equal((await run(['rm', 'T/r.txt'])).code, 0);
  await run(['mkdir', 'Docs']);
  const r = await run(['trash', 'restore', 'r.txt', '--to', 'Docs/']);
  assert.equal(r.code, 0, r.err);
  assert.equal(dev.files.get('/data/Docs/r.txt').toString(), 'restore me');
  dev.files.delete('/system/config/trash.json');
});

test('the system\'s own files need --system; the Recycle Bin\'s own files are never removed by hand', async () => {
  dev.files.set('/system/config/x.cfg', Buffer.from('cfg'));
  let r = await run(['rm', '/system/config/x.cfg']);
  assert.equal(r.code, 4);
  assert.match(r.err, /--system/);
  assert.ok(dev.files.has('/system/config/x.cfg'));
  r = await run(['rm', '/system/config/trash.json', '--system']);
  assert.equal(r.code, 4);
  assert.match(r.err, /nucleo trash/);
  assert.equal((await run(['mv', '/system/config/x.cfg', 'x.cfg'])).code, 4);
});

test('MCP restore_from_trash with overwrite restores the item asked for, never another from outside the root', async () => {
  dev.files.set('/system/.trash/1_secret.cfg', Buffer.from('OS SECRET'));
  dev.files.set('/system/.trash/2_a.txt', Buffer.from('old a'));
  dev.dirs.add('/system/.trash');
  dev.files.set('/system/config/trash.json', Buffer.from(JSON.stringify({ items: [
    { orig: '/system/config/secret.cfg', trash: '/system/.trash/1_secret.cfg', name: 'secret.cfg', ts: 2 },
    { orig: '/data/a.txt', trash: '/system/.trash/2_a.txt', name: 'a.txt', ts: 1 },
  ] })));
  dev.files.set('/data/a.txt', Buffer.from('current a'));
  const s = createMcpServer({ deviceFactory: () => new Device({ url: dev.url }), log: () => {} });
  const call = async (name, args) => (await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;
  const r = await call('restore_from_trash', { item: '/data/a.txt', overwrite: true });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(dev.files.get('/data/a.txt').toString(), 'old a');
  assert.ok(dev.files.has('/system/.trash/1_secret.cfg'), 'the system file stayed in the bin');
  const listed = (await call('list_trash', {})).structuredContent.items;
  assert.ok(listed.every((i) => i.orig.startsWith('/data/')) && listed[0].id === 1, 'numbered as shown');
  dev.files.delete('/system/config/trash.json');
});

test('an edited Recycle Bin index cannot turn a restore into a move of any file of the device', async () => {
  dev.files.set('/system/config/secret.cfg', Buffer.from('OS SECRET'));
  dev.files.set('/system/config/trash.json', Buffer.from(JSON.stringify({ items: [
    { orig: '/data/stolen.cfg', trash: '/system/config/secret.cfg', name: 'stolen.cfg', ts: 2 },
    { orig: '/data/sneaky.cfg', trash: '/system/.trash/../config/secret.cfg', name: 'sneaky.cfg', ts: 1 },
  ] })));
  for (const name of ['stolen.cfg', 'sneaky.cfg']) {
    const r = await run(['trash', 'restore', name]);
    assert.notEqual(r.code, 0, name);
    assert.match(r.err, /outside the Recycle Bin/);
  }
  const s = createMcpServer({ deviceFactory: () => new Device({ url: dev.url }), log: () => {} });
  const call = async (name, args) => (await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;
  assert.equal((await call('list_trash', {})).structuredContent.items.length, 0, 'not even listed to the assistant');
  assert.ok((await call('restore_from_trash', { item: '1' })).isError);
  assert.ok((await call('restore_from_trash', { item: '/data/stolen.cfg' })).isError);
  assert.equal(dev.files.get('/system/config/secret.cfg').toString(), 'OS SECRET');
  assert.ok(!dev.files.has('/data/stolen.cfg') && !dev.files.has('/data/sneaky.cfg'));
  dev.files.delete('/system/config/trash.json');
  dev.files.delete('/system/config/secret.cfg');
});

test('MCP ranged reads keep only the bytes asked for; completion never offers a name with a control character', async () => {
  dev.dirs.add('/data/Rg');
  dev.files.set('/data/Rg/abc.txt', Buffer.from('0123456789'));
  dev.files.set('/data/Rg/two\nlines.txt', Buffer.from('x'));
  const s = createMcpServer({ deviceFactory: () => new Device({ url: dev.url }), log: () => {} });
  const r = (await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_file', arguments: { path: 'Rg/abc.txt', offset: 3, length: 4 } } })).result;
  assert.ok(!r.isError, r.content[0].text);
  assert.match(r.content[0].text, /3456/);
  assert.doesNotMatch(r.content[0].text, /2345|4567/);
  dev.quirks.ignoreRange = true;                 // a device that sends the whole file for a Range: still those bytes
  try {
    const w = (await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_file', arguments: { path: 'Rg/abc.txt', offset: 3, length: 4 } } })).result;
    assert.ok(!w.isError, w.content[0].text);
    assert.match(w.content[0].text, /3456/);
    assert.doesNotMatch(w.content[0].text, /2345|4567/);
  } finally { dev.quirks.ignoreRange = false; }
  const c = await run(['__complete', '--shell', 'bash', '--', 'ls', 'Rg/']);
  assert.match(c.out, /abc\.txt/);
  assert.doesNotMatch(c.out, /lines/);
});

test('MCP local paths: network paths refused at once, reserved names refused, read-only has no download', async () => {
  const root = join(work, 'lr');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'thesis.docx'), 'PRECIOUS');
  const s = createMcpServer({ deviceFactory: () => new Device({ url: dev.url }), log: () => {}, localRoot: root });
  const call = async (name, args) => (await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;
  const t0 = Date.now();
  const unc = await call('upload_from_computer', { local_path: '\\\\192.0.2.1\\share\\x.txt', device_path: 'x.txt' });
  assert.ok(unc.isError && Date.now() - t0 < 1000, 'refused before any network access');
  if (process.platform === 'win32') assert.ok((await call('download_to_computer', { device_path: 'Docs/r.txt', local_path: 'CON' })).isError);
  const over = await call('download_to_computer', { device_path: 'Docs/r.txt', local_path: 'thesis.docx', overwrite: true });
  assert.ok(over.isError, 'no overwrite argument without --allow-permanent-delete');
  assert.equal(readFileSync(join(root, 'thesis.docx'), 'utf8'), 'PRECIOUS');
  const ro = createMcpServer({ deviceFactory: () => new Device({ url: dev.url }), log: () => {}, localRoot: root, readOnly: true });
  assert.ok(!ro.tools.some((t) => t.name === 'download_to_computer'));
});

test('MCP JSON-RPC edges: nested batch, id null, a bad URI, inherited keys', async () => {
  const s = createMcpServer({ deviceFactory: () => new Device({ url: dev.url }), log: () => {} });
  const nested = await s.handle([{ jsonrpc: '2.0', id: 1, method: 'ping' }, [{ jsonrpc: '2.0', id: 2, method: 'ping' }]]);
  assert.ok(nested.every((r) => !Array.isArray(r)));
  assert.equal(nested[1].error.code, -32600);
  assert.equal((await s.handle({ jsonrpc: '2.0', id: null, method: 'ping' })).error.code, -32600);
  assert.equal((await s.handle({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'nucleo:///data/%E0%A4%A' } })).error.code, -32602);
  const r = (await s.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_directory', arguments: { constructor: 1 } } })).result;
  assert.ok(r.isError);
});

test('a listing with ".." or "/" in a name is not followed', async () => {
  const fake = { list: async (d) => (d === '/data' ? [{ name: '..', type: 'dir' }, { name: 'a/b', type: 'dir' }, { name: 'ok.txt', type: 'file', size: 1 }] : []) };
  const { entries } = await ops.walk(fake, '/data');
  assert.deepEqual(entries.map((e) => e.path), ['/data/ok.txt']);
});

test('names from the device cannot drive the terminal', async () => {
  dev.dirs.add('/data/Esc');
  dev.files.set('/data/Esc/evil\x1b[2J\x1b]0;title\x07.txt', Buffer.from('x'));
  const r = await run(['ls', 'Esc']);
  assert.ok(!r.out.includes('\x1b'), JSON.stringify(r.out));
  assert.match(r.out, /evil\?\[2J\?\]0;title\?\.txt/);
});

test('command line: global options before the command, unknown alias, local paths in cp, cat of a folder, help', async () => {
  assert.equal((await run(['--json', '-d', 'fat', 'ls', 'Docs'])).json().path, '/data/Docs');
  const r = await run(['ls', '-d', 'nope']);
  assert.equal(r.code, 2);
  assert.match(r.err, /no saved device called "nope"/);
  const cp = await run(['cp', './a.txt', 'Docs/']);
  assert.equal(cp.code, 2);
  assert.match(cp.err, /mark the device side with ":"/);
  assert.equal((await run(['cat', 'Docs'])).code, 2);
  assert.match((await run(['help', 'trash', 'ls'])).out, /nucleo trash ls --json/);
  assert.match((await run(['help', 'get'])).out, /-u, --update\s+replace a file only when its size differs/);
  assert.deepEqual(Object.keys((await run(['--version', '--json'])).json()), ['version', 'node']);
  assert.equal(new CliError('declined', 'no').exit, 1, 'answering "no" is not an interruption');
  const taken = await run(['connect', ext.url, '--name', 'fat']);
  assert.equal(taken.code, 6, 'an alias of another device is not taken over');
});
