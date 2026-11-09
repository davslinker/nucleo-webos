/* SPDX-License-Identifier: AGPL-3.0-or-later */
// cli/lib/mcp.mjs — the MCP server: protocol (initialize, version negotiation, tools, resources, errors), the safety
// rules (root confinement, Recycle Bin by default, read-only, the computer's files only under --local-root), and the
// stdio framing of `nucleo mcp`, against fake devices over real HTTP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMcpServer, PROTOCOL_VERSIONS } from '../cli/lib/mcp.mjs';
import { Device } from '../cli/lib/device.mjs';
import { fakeDevice } from './lib/cli-fake-device.mjs';

const work = mkdtempSync(join(tmpdir(), 'nucleo-mcp-test-'));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let dev, card;
let id = 0;
const quiet = () => {};

function server(opts = {}) {
  const s = createMcpServer({ deviceFactory: () => new Device({ url: dev.url }), log: quiet, ...opts });
  const call = async (name, args = {}) => (await s.handle({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })).result;
  return { ...s, call, rpc: (method, params) => s.handle({ jsonrpc: '2.0', id: ++id, method, params }) };
}

before(async () => { dev = await fakeDevice({ dialect: 'p4' }); card = await fakeDevice({ dialect: 'cardputer', pin: '111111' }); });
after(async () => { await dev.close(); await card.close(); rmSync(work, { recursive: true, force: true }); });

test('initialize negotiates the protocol version and describes the server', async () => {
  const s = server();
  const r = (await s.rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't' } })).result;
  assert.equal(r.protocolVersion, '2025-03-26');
  assert.equal(r.serverInfo.name, 'nucleo');
  assert.ok(r.capabilities.tools && r.capabilities.resources);
  assert.match(r.instructions, /\/data/);
  const r2 = (await s.rpc('initialize', { protocolVersion: '1999-01-01' })).result;
  assert.equal(r2.protocolVersion, PROTOCOL_VERSIONS[0], 'an unknown version gets the newest');
  assert.equal(await s.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual((await s.rpc('ping')).result, {});
  assert.equal((await s.rpc('no/such')).error.code, -32601);
  assert.equal((await s.rpc('tools/call', { name: 'nope', arguments: {} })).error.code, -32602);
});

test('every tool has a schema and honest annotations; read-only leaves only tools that change nothing', async () => {
  const all = server().tools;
  for (const t of all) {
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal(typeof t.annotations.readOnlyHint, 'boolean', t.name);
  }
  assert.ok(all.find((t) => t.name === 'delete').annotations.destructiveHint);
  assert.ok(!all.some((t) => t.name === 'upload_from_computer'), 'computer transfers are off by default');
  const ro = server({ readOnly: true }).tools;
  assert.ok(ro.length > 4 && ro.every((t) => t.annotations.readOnlyHint), ro.map((t) => t.name).join());
});

test('write, read, edit and page through a text file', async () => {
  const s = server();
  assert.ok(!(await s.call('write_file', { path: 'Docs/a.md', content: '# A\nline two\n' })).isError);
  assert.equal(dev.files.get('/data/Docs/a.md').toString(), '# A\nline two\n');
  const again = await s.call('write_file', { path: 'Docs/a.md', content: 'x' });
  assert.ok(again.isError, 'no silent replace');
  assert.equal(again.structuredContent.error.code, 'exists');
  const ed = await s.call('edit_file', { path: 'Docs/a.md', edits: [{ old_text: 'line two', new_text: 'line 2' }] });
  assert.ok(!ed.isError, ed.content[0].text);
  assert.equal(dev.files.get('/data/Docs/a.md').toString(), '# A\nline 2\n');
  const amb = await s.call('edit_file', { path: 'Docs/a.md', edits: [{ old_text: 'nothing like this', new_text: '' }] });
  assert.ok(amb.isError);
  const r = await s.call('read_file', { path: '/data/Docs/a.md' });
  assert.equal(r.content[0].text, '# A\nline 2\n');
  const long = 'é'.repeat(3000);                                     // 2 bytes each: pages can cut a character
  await s.call('write_file', { path: 'Docs/long.txt', content: long });
  let text = '', off = 0;
  for (let i = 0; i < 20 && off != null; i++) {
    const p = await s.call('read_file', { path: 'Docs/long.txt', offset: off, length: 1001 });
    assert.equal(p.structuredContent.encoding, 'text');
    text += p.content[0].text.replace(/\n\n\[bytes .*\]$/s, '');
    off = p.structuredContent.next_offset;
  }
  assert.equal(text, long, 'pages put back together give the file');
});

test('images come back as images, binary as base64', async () => {
  const s = server();
  await s.call('write_file', { path: 'Pictures/dot.png', content: PNG.toString('base64'), encoding: 'base64' });
  assert.deepEqual(dev.files.get('/data/Pictures/dot.png'), PNG);
  const img = await s.call('read_file', { path: 'Pictures/dot.png' });
  assert.equal(img.content[0].type, 'image');
  assert.equal(img.content[0].mimeType, 'image/png');
  assert.equal(img.content[0].data, PNG.toString('base64'));
  const bin = await s.call('read_file', { path: 'Pictures/dot.png', encoding: 'base64' });
  assert.equal(bin.structuredContent.encoding, 'base64');
  assert.ok((await s.call('write_file', { path: 'x.bin', content: '***', encoding: 'base64' })).isError, 'bad base64 is refused');
});

test('the root confines every path; the root itself is never removed or replaced', async () => {
  const s = server();
  for (const [name, args] of [['read_file', { path: '/system/config/trash.json' }], ['list_directory', { path: '/' }], ['list_directory', { path: '../system' }], ['move', { from: 'Docs/a.md', to: '/www/a.md' }], ['delete', { path: '/data' }]]) {
    const r = await s.call(name, args);
    assert.ok(r.isError, `${name} ${JSON.stringify(args)}`);
    assert.equal(r.structuredContent.error.code, 'denied');
  }
  const narrow = server({ root: '/data/Docs' });
  assert.ok(!(await narrow.call('list_directory', {})).isError);
  assert.ok((await narrow.call('read_file', { path: '/data/Pictures/dot.png' })).isError);
  assert.equal((await narrow.call('get_file_info', { path: 'a.md' })).structuredContent.path, '/data/Docs/a.md');
});

test('delete goes to the Recycle Bin and restore brings it back; erasing needs the server flag', async () => {
  const s = server();
  const perm = await s.call('delete', { path: 'Docs/a.md', permanent: true });
  assert.ok(perm.isError, 'permanent is not even an argument without --allow-permanent-delete');
  assert.ok(!(await s.call('delete', { path: 'Docs' })).isError);
  assert.ok(!dev.dirs.has('/data/Docs'));
  const bin = await s.call('list_trash');
  assert.equal(bin.structuredContent.items[0].orig, '/data/Docs');
  assert.ok(!(await s.call('restore_from_trash', { item: '/data/Docs' })).isError);
  assert.ok(dev.files.has('/data/Docs/a.md'));
  const eraser = server({ allowPermanentDelete: true });
  assert.ok(!(await eraser.call('delete', { path: 'Docs/long.txt', permanent: true })).isError);
  assert.ok(!dev.files.has('/data/Docs/long.txt'));
});

test('search, tree, info, copy, move, folders, disk usage', async () => {
  const s = server();
  assert.ok(!(await s.call('create_directory', { path: 'Music/Live' })).isError);
  assert.ok(!(await s.call('copy', { from: 'Docs', to: 'Docs2' })).isError);
  assert.ok(dev.files.has('/data/Docs2/a.md'));
  assert.ok(!(await s.call('move', { from: 'Docs2/a.md', to: 'Docs2/b.md' })).isError);
  const found = await s.call('search_files', { pattern: '*.md' });
  assert.deepEqual(found.structuredContent.results.map((r) => r.path).sort(), ['/data/Docs/a.md', '/data/Docs2/b.md']);
  const tree = await s.call('directory_tree', { depth: 1 });
  assert.match(tree.content[0].text, /Music\//);
  const du = await s.call('disk_usage', { path: 'Docs' });
  assert.equal(du.structuredContent.files, 1);
  assert.equal(typeof du.structuredContent.free_bytes, 'number');
  const info = await s.call('device_info');
  assert.equal(info.structuredContent.edition, 'p4');
  assert.equal(info.structuredContent.root, '/data');
});

test('arguments are checked against the schema', async () => {
  const s = server();
  for (const args of [{}, { path: 5 }, { path: 'a', depth: 'x' }, { path: 'a', extra: true }]) {
    const r = await s.call('get_file_info', args);
    assert.ok(r.isError, JSON.stringify(args));
    assert.equal(r.structuredContent.error.code, 'usage');
  }
});

test('resources: device files by nucleo:// URI, inside the root only', async () => {
  const s = server();
  const r = (await s.rpc('resources/read', { uri: 'nucleo:///data/Docs/a.md' })).result;
  assert.equal(r.contents[0].text, '# A\nline 2\n');
  const img = (await s.rpc('resources/read', { uri: 'nucleo:///data/Pictures/dot.png' })).result;
  assert.equal(img.contents[0].blob, PNG.toString('base64'));
  assert.ok((await s.rpc('resources/read', { uri: 'nucleo:///system/config/trash.json' })).error);
  assert.equal((await s.rpc('resources/templates/list')).result.resourceTemplates[0].uriTemplate, 'nucleo://{+path}');
});

test('the computer\'s files: only with --local-root, and never outside it', async () => {
  const local = join(work, 'local');
  mkdirSync(local);
  writeFileSync(join(local, 'in.txt'), 'from the PC');
  const s = server({ localRoot: local });
  assert.ok(!(await s.call('upload_from_computer', { local_path: 'in.txt', device_path: 'From/in.txt' })).isError);
  assert.equal(dev.files.get('/data/From/in.txt').toString(), 'from the PC');
  assert.ok(!(await s.call('download_to_computer', { device_path: 'Docs/a.md', local_path: 'out/a.md' })).isError);
  assert.equal(readFileSync(join(local, 'out', 'a.md'), 'utf8'), '# A\nline 2\n');
  for (const p of ['../escape.txt', join(work, 'abs.txt'), '..']) {
    const r = await s.call('download_to_computer', { device_path: 'Docs/a.md', local_path: p });
    assert.ok(r.isError, p);
    assert.equal(r.structuredContent.error.code, 'denied');
  }
  const off = await server().rpc('tools/call', { name: 'download_to_computer', arguments: { device_path: 'Docs/a.md', local_path: 'x' } });
  assert.equal(off.error.code, -32602, 'without --local-root the tool does not exist');
});

test('an unpaired device answers every tool with an error that says how to pair', async () => {
  const s = createMcpServer({ deviceFactory: () => new Device({ url: card.url }), log: quiet });
  const r = (await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_directory', arguments: {} } })).result;
  assert.ok(r.isError);
  assert.equal(r.structuredContent.error.code, 'auth');
  assert.match(r.content[0].text, /nucleo connect/);
});

test('without --allow-permanent-delete nothing is lost: a replaced file goes to the Recycle Bin, a full bin refuses', async () => {
  const s = server();
  await s.call('write_file', { path: 'Keep/v.txt', content: 'version 1' });
  const r = await s.call('write_file', { path: 'Keep/V.TXT', content: 'version 2', overwrite: true });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(dev.files.get('/data/Keep/v.txt').toString(), 'version 2', 'replaced under the name it had');
  const bin = (await s.call('list_trash')).structuredContent.items;
  assert.equal(bin[0].orig, '/data/Keep/v.txt');
  assert.equal(dev.files.get(bin[0].trash).toString(), 'version 1', 'the old version is in the bin');
  await s.call('write_file', { path: 'Keep/w.txt', content: 'w' });
  assert.ok(!(await s.call('move', { from: 'Keep/w.txt', to: 'Keep/v.txt', overwrite: true })).isError);
  dev.fillTrash(20);
  for (const [name, args] of [['delete', { path: 'Keep/v.txt' }], ['write_file', { path: 'Keep/v.txt', content: 'x', overwrite: true }]]) {
    const full = await s.call(name, args);
    assert.ok(full.isError, name);
    assert.equal(full.structuredContent.error.code, 'denied');
    assert.match(full.content[0].text, /Recycle Bin/);
  }
  assert.ok(dev.files.has('/system/.trash/1000_1_old0.txt'), 'the oldest item is still there');
  assert.ok(!(await server({ allowPermanentDelete: true }).call('write_file', { path: 'Keep/v.txt', content: 'x', overwrite: true })).isError, 'allowed with the flag');
  dev.files.delete('/system/config/trash.json');
});

test('restore_from_trash only brings back what came from inside the root', async () => {
  dev.fillTrash(2);                                                // their orig is /data/old0.txt, /data/old1.txt
  const narrow = server({ root: '/data/Keep' });
  const r = await narrow.call('restore_from_trash', { item: '1', to: 'restored.txt' });
  assert.ok(r.isError);
  assert.equal(r.structuredContent.error.code, 'not-found');
  assert.ok(!dev.files.has('/data/Keep/restored.txt'));
  assert.equal((await narrow.call('list_trash')).structuredContent.items.length, 0);
  dev.files.delete('/system/config/trash.json');
});

test('--local-root cannot be left through a link or junction', async (t) => {
  const local = join(work, 'local2'), outside = join(work, 'outside');
  mkdirSync(local); mkdirSync(outside);
  try { symlinkSync(outside, join(local, 'link'), 'junction'); } catch { t.skip('cannot create a link here'); return; }
  const s = server({ localRoot: local });
  const r = await s.call('download_to_computer', { device_path: 'Docs/a.md', local_path: 'link/new/f.txt' });
  assert.ok(r.isError);
  assert.equal(r.structuredContent.error.code, 'denied');
  assert.ok(!existsSync(join(outside, 'new')), 'no folder made outside');
});

test('progress notifications while copying a big file, increasing, with a total', async () => {
  const local = join(work, 'local3');
  mkdirSync(local);
  writeFileSync(join(local, 'big.bin'), Buffer.alloc(900 * 1024, 7));
  const notes = [];
  const slow = await fakeDevice({ dialect: 'cardputer', pin: '246810', writeDelayMs: 300 });
  const d = new Device({ url: slow.url });
  await d.pair('246810');
  const s = createMcpServer({ deviceFactory: () => new Device({ url: slow.url, cookies: d.cookies }), localRoot: local, log: quiet, notify: (n) => notes.push(n) });
  try {
    const res = await s.handle({ jsonrpc: '2.0', id: 'p1', method: 'tools/call', params: { name: 'upload_from_computer', arguments: { local_path: 'big.bin', device_path: 'big.bin' }, _meta: { progressToken: 'tok' } } });
    assert.ok(res && !res.result.isError, JSON.stringify(res));
    assert.ok(notes.length >= 2, `notifications: ${notes.length}`);
    const ps = notes.map((n) => n.params.progress);
    assert.ok(ps.every((p, i) => i === 0 || p > ps[i - 1]), 'increasing');
    assert.ok(notes.every((n) => n.method === 'notifications/progress' && n.params.progressToken === 'tok' && n.params.total === 900 * 1024));
  } finally { await slow.close(); }
});

test('a cancelled request answers nothing, stops at once and leaves no temporary file', async () => {
  const local = join(work, 'local4');
  mkdirSync(local);
  writeFileSync(join(local, 'big.bin'), Buffer.alloc(1200 * 1024, 3));
  const slow = await fakeDevice({ dialect: 'p4', writeDelayMs: 200 });
  try {
    const s = createMcpServer({ deviceFactory: () => new Device({ url: slow.url }), localRoot: local, log: quiet });
    const call = s.handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'upload_from_computer', arguments: { local_path: 'big.bin', device_path: 'big.bin' } } });
    for (let i = 0; i < 100 && !slow.log.some((l) => l.includes('/api/fs/write')); i++) await new Promise((r) => setTimeout(r, 10));
    const t0 = Date.now();
    assert.equal(await s.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9, reason: 'user' } }), null);
    assert.equal(await call, null, 'no answer for a cancelled request');
    assert.ok(Date.now() - t0 < 2000, 'stopped at once');
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual([...slow.files.keys()].filter((k) => /\.~nfs/.test(k)), []);
    assert.ok(!slow.files.has('/data/big.bin'));
    // the server keeps working after a cancellation
    const next = await s.handle({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'list_directory', arguments: {} } });
    assert.ok(!next.result.isError);
  } finally { await slow.close(); }
});

test('protocol edge cases: batches in order, null params, URIs outside the root', async () => {
  const s = server();
  const out = await s.handle([
    { jsonrpc: '2.0', id: 'a', method: 'tools/call', params: { name: 'write_file', arguments: { path: 'Batch/x.txt', content: 'first' } } },
    { jsonrpc: '2.0', id: 'b', method: 'tools/call', params: { name: 'read_file', arguments: { path: 'Batch/x.txt' } } },
    { jsonrpc: '2.0', method: 'notifications/whatever' },
  ]);
  assert.deepEqual(out.map((m) => m.id), ['a', 'b']);
  assert.equal(out[1].result.content[0].text, 'first');
  const init = await s.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: null });
  assert.ok(init.result.protocolVersion);
  assert.equal((await s.rpc('resources/read', { uri: 'nucleo:///system/config/trash.json' })).error.code, -32602);
  assert.equal((await s.rpc('resources/read', { uri: 'nucleo:///data/none.txt' })).error.code, -32002);
});

test('nucleo mcp over stdio: one JSON-RPC message per line, in order, nothing else on stdout', async () => {
  const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'cli', 'bin', 'nucleo.mjs'), 'mcp', '--device', dev.url], {
    env: { ...process.env, NUCLEO_CONFIG_DIR: join(work, 'cfg-stdio') }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stdio-test' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'write_file', arguments: { path: 'stdio.txt', content: 'one' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_file', arguments: { path: 'stdio.txt' } } },
  ];
  child.stdin.write('﻿' + lines.map((l) => JSON.stringify(l)).join('\n') + '\nnot json\n');
  child.stdin.end();
  const code = await new Promise((ok) => child.on('close', ok));
  assert.equal(code, 0);
  const msgs = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(msgs.map((m) => m.id), [1, 2, 3, null]);
  assert.equal(msgs[2].result.content[0].text, 'one', 'the read sees the write sent before it');
  assert.equal(msgs[3].error.code, -32700);
});
