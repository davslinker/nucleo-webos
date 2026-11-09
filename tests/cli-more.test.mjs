/* SPDX-License-Identifier: AGPL-3.0-or-later */
// cli/ — sync, filters, the safety rules (Recycle Bin overflow, names that climb out of a folder, case-folding cards,
// resume identity, Ctrl+C cleanup), doctor, tab completion, mDNS parsing, the config under concurrent writers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { main } from '../cli/lib/cli.mjs';
import * as ops from '../cli/lib/ops.mjs';
import { toCliError } from '../cli/lib/errors.mjs';
import { loadConfig } from '../cli/lib/config.mjs';
import { encodeQuery, parseMessage } from '../cli/lib/discover.mjs';
import { script, splitLine } from '../cli/lib/complete.mjs';
import { makeFilter } from '../cli/lib/transfer.mjs';
import { fakeDevice } from './lib/cli-fake-device.mjs';

const work = mkdtempSync(join(tmpdir(), 'nucleo-cli-more-'));
const env = { NUCLEO_CONFIG_DIR: join(work, 'config'), NO_COLOR: '1' };

async function run(args, { stdin = '', signal = null } = {}) {
  let out = '', err = '';
  const stdout = new Writable({ write(c, _e, cb) { out += c; cb(); } });
  const stderr = new Writable({ write(c, _e, cb) { err += c; cb(); } });
  const code = await main(args, { env, stdout, stderr, stdin: Readable.from([Buffer.from(stdin)]), signal });
  return { code, out, err, json: () => JSON.parse(out) };
}
const tmpNames = (dev) => [...dev.files.keys()].filter((k) => /\/\.~nfs[a-z0-9]{5}$/.test(k));

let dev;
before(async () => {
  dev = await fakeDevice({ dialect: 'cardputer', pin: '555555' });
  assert.equal((await run(['connect', dev.url, '--pin', '555555'])).code, 0);
});
after(async () => { await dev.close(); rmSync(work, { recursive: true, force: true }); });

test('the CLI\'s idea of the Recycle Bin size is the core\'s', () => {
  const core = readFileSync(new URL('../shell/nucleo-fs.js', import.meta.url), 'utf8');
  assert.equal(Number(/const TRASH_CAP = (\d+);/.exec(core)[1]), ops.TRASH_CAP);
});

test('rm never lets a full Recycle Bin erase its oldest item unannounced', async () => {
  await run(['write', 'Bin/a.txt'], { stdin: 'a' });
  dev.fillTrash(ops.TRASH_CAP);
  const r = await run(['rm', 'Bin/a.txt', '--json']);
  assert.equal(r.code, 6);
  assert.match(r.json().error.message, /would be erased/);
  assert.ok(dev.files.has('/data/Bin/a.txt'), 'nothing was deleted');
  assert.ok(dev.files.has('/system/.trash/1000_1_old0.txt'));
  assert.equal((await run(['rm', 'Bin/a.txt', '-y'])).code, 0, '-y accepts it');
  dev.files.delete('/system/config/trash.json');
});

test('a firmware that protects /system: rm still goes to a Recycle Bin, restorable, nothing stranded', async () => {
  const prot = await fakeDevice({ dialect: 'cardputer', pin: '424242', protectSystem: true });
  try {
    assert.equal((await run(['connect', prot.url, '--pin', '424242', '--name', 'prot', '--no-default'])).code, 0);
    await run(['write', 'Docs/note.txt', '-d', 'prot'], { stdin: 'keep me' });
    const r = await run(['rm', 'Docs/note.txt', '-d', 'prot']);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.err, /temporary/);
    assert.equal(prot.files.has('/data/Docs/note.txt'), false);
    const bin = [...prot.files.keys()].filter((k) => /\.trash\//.test(k));
    assert.equal(bin.length, 1);
    assert.match(bin[0], /^\/system\/config\/\.trash\//);
    assert.equal(tmpNames(prot).length, 0, 'no hidden file left in the refused bin');
    const ls = await run(['trash', 'ls', '--json', '-d', 'prot']);
    assert.equal(ls.json().length ?? ls.json().items.length, 1);
    assert.equal((await run(['trash', 'restore', 'note.txt', '-d', 'prot'])).code, 0);
    assert.equal(prot.files.get('/data/Docs/note.txt').toString(), 'keep me');
  } finally { await prot.close(); }
});

test('sync push: copies, replaces by size, leaves equal files, skips OS junk and --exclude', async () => {
  const src = join(work, 'music');
  mkdirSync(join(src, 'Album'), { recursive: true });
  writeFileSync(join(src, 'Album', 'one.mp3'), randomBytes(5000));
  writeFileSync(join(src, 'Album', 'two.mp3'), randomBytes(3000));
  writeFileSync(join(src, 'notes.tmp'), 'x');
  writeFileSync(join(src, '.DS_Store'), 'junk');
  writeFileSync(join(src, 'Thumbs.db'), 'junk');
  const dry = await run(['sync', src, ':Music', '-x', '*.tmp', '--dry-run', '--json']);
  assert.equal(dry.code, 0, dry.err);
  assert.equal(dry.json().copy, 2);
  assert.ok(!dev.dirs.has('/data/Music'), 'dry-run changes nothing');
  const r = await run(['sync', src, ':Music', '-x', '*.tmp', '--json']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual([...dev.files.keys()].filter((k) => k.startsWith('/data/Music/')).sort(), ['/data/Music/Album/one.mp3', '/data/Music/Album/two.mp3']);
  const again = await run(['sync', src, ':Music', '-x', '*.tmp', '--json']);
  assert.equal(again.json().unchanged, 2, 'a second run copies nothing');
  writeFileSync(join(src, 'Album', 'two.mp3'), randomBytes(3500));
  const changed = await run(['sync', src, ':Music', '-x', '*.tmp', '--json']);
  assert.equal(changed.json().transferred, 1);
  assert.equal(dev.files.get('/data/Music/Album/two.mp3').length, 3500);
});

test('sync --delete sets removed files aside, asks first, and --purge erases', async () => {
  const src = join(work, 'music');
  rmSync(join(src, 'Album', 'one.mp3'));
  const refuse = await run(['sync', src, ':Music', '-x', '*.tmp', '--delete']);
  assert.equal(refuse.code, 2, 'a script must say -y');
  assert.ok(dev.files.has('/data/Music/Album/one.mp3'));
  const r = await run(['sync', src, ':Music', '-x', '*.tmp', '--delete', '-y', '--json']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json().removed, 1);
  assert.ok(!dev.files.has('/data/Music/Album/one.mp3'));
  const kept = [...dev.files.keys()].find((k) => /^\/data\/Music\/\.nucleo-removed-\d{8}-\d{6}\/Album\/one\.mp3$/.test(k));
  assert.ok(kept, 'the removed file is set aside, not erased');
  const again = await run(['sync', src, ':Music', '-x', '*.tmp', '--delete', '--json']);
  assert.equal(again.code, 0, 'nothing to remove: no confirmation needed');
  assert.equal(again.json().unchanged, 1, 'the set-aside folder is not part of the mirror');
  // --purge: erased, not set aside
  rmSync(join(src, 'Album', 'two.mp3'));
  const purge = await run(['sync', src, ':Music', '-x', '*.tmp', '--delete', '--purge', '-y', '--json']);
  assert.equal(purge.json().removed, 1);
  assert.equal(purge.json().kept, null);
  assert.ok(![...dev.files.keys()].some((k) => k.endsWith('/Album/two.mp3') && k.startsWith('/data/Music/Album')));
  writeFileSync(join(src, 'Album', 'two.mp3'), randomBytes(3500));
  await run(['sync', src, ':Music', '-x', '*.tmp']);
});

test('sync pull mirrors the device into a folder; local removals are set aside too', async () => {
  const dst = join(work, 'pulled');
  const r = await run(['sync', ':Music', dst, '--json']);
  assert.equal(r.code, 0, r.err);
  assert.equal(readFileSync(join(dst, 'Album', 'two.mp3')).length, 3500);
  writeFileSync(join(dst, 'stray.txt'), 'not on the device');
  const d = await run(['sync', ':Music', dst, '--delete', '-y', '--json']);
  assert.equal(d.json().removed, 1);
  assert.ok(!existsSync(join(dst, 'stray.txt')));
  assert.ok(readdirSync(dst).some((n) => n.startsWith('.nucleo-removed-')));
  assert.equal((await run(['sync', join(work, 'nope'), ':Music'])).code, 5);
  assert.equal((await run(['sync', join(work, 'music'), join(work, 'x')])).code, 2, 'one side must be on the device');
});

test('put -r --exclude and patterns the shell did not expand', async () => {
  const src = join(work, 'pics');
  mkdirSync(join(src, 'raw'), { recursive: true });
  writeFileSync(join(src, 'a.jpg'), 'a'); writeFileSync(join(src, 'b.JPG'), 'b'); writeFileSync(join(src, 'c.png'), 'c');
  writeFileSync(join(src, 'raw', 'x.cr2'), 'raw');
  assert.equal((await run(['put', '-r', src, ':Pics/', '-x', 'raw', '-x', '*.png'])).code, 0);
  assert.deepEqual([...dev.files.keys()].filter((k) => k.startsWith('/data/Pics/')).sort(), ['/data/Pics/pics/a.jpg', '/data/Pics/pics/b.JPG']);
  assert.equal((await run(['put', join(src, '*.jpg'), ':Globbed/'])).code, 0);
  assert.deepEqual([...dev.files.keys()].filter((k) => k.startsWith('/data/Globbed/')).sort(), ['/data/Globbed/a.jpg', '/data/Globbed/b.JPG']);
  const f = makeFilter({ exclude: ['raw/*.cr2'] });
  assert.ok(f('raw/x.cr2') && !f('other/raw/x.cr2') && f('.DS_Store') && f('a/._x') && !f('a.jpg'));
});

test('a device name that would climb out of the destination is refused', async () => {
  dev.dirs.add('/data/Evil');
  dev.files.set('/data/Evil/..\\..\\evil.txt', Buffer.from('x'));
  const dst = join(work, 'safe', 'inside');
  const r = await run(['get', '-r', 'Evil', dst]);
  assert.ok(!existsSync(join(work, 'evil.txt')) && !existsSync(join(work, 'safe', 'evil.txt')), 'nothing written outside');
  if (process.platform === 'win32') assert.equal(r.code, 2);
  dev.files.delete('/data/Evil/..\\..\\evil.txt');
});

test('replacing "photo.jpg" over "Photo.JPG" keeps the card\'s spelling', async () => {
  dev.dirs.add('/data/Case');
  dev.files.set('/data/Case/Photo.JPG', Buffer.from('old'));
  writeFileSync(join(work, 'photo.jpg'), 'new content');
  const r = await run(['put', join(work, 'photo.jpg'), ':Case/', '--overwrite']);
  assert.equal(r.code, 0, r.err);
  assert.equal(dev.files.get('/data/Case/Photo.JPG').toString(), 'new content');
  assert.ok(!dev.files.has('/data/Case/photo.jpg'));
});

test('a download resumes only the same file from the same device', async () => {
  const big = randomBytes(400000);
  dev.files.set('/data/Case/big.bin', big);
  const dst = join(work, 'big.bin');
  writeFileSync(dst + '.nucleo-part', big.subarray(0, 150000));
  writeFileSync(dst + '.nucleo-part.json', JSON.stringify({ device: dev.url + '/', src: '/data/Case/big.bin', size: big.length }));
  dev.log.length = 0;
  assert.equal((await run(['get', 'Case/big.bin', dst])).code, 0);
  assert.deepEqual(readFileSync(dst), big);
  assert.ok(dev.log.some((l) => l.includes(`range=bytes=${150000 - 65536}-`)), 'it asked for the rest, from a little before');
  assert.ok(!existsSync(dst + '.nucleo-part.json'));
  // the same name and size, but another file now (replaced on the device): the overlap differs, start over
  rmSync(dst);
  const other = randomBytes(400000);
  dev.files.set('/data/Case/big.bin', other);
  writeFileSync(dst + '.nucleo-part', big.subarray(0, 150000));
  writeFileSync(dst + '.nucleo-part.json', JSON.stringify({ device: dev.url + '/', src: '/data/Case/big.bin', size: big.length }));
  dev.log.length = 0;
  assert.equal((await run(['get', 'Case/big.bin', dst])).code, 0);
  assert.deepEqual(readFileSync(dst), other, 'never two versions glued together');
  assert.ok(dev.log.some((l) => l.includes('/api/fs/read') && !l.includes('range=')), 'downloaded again from the start');
  dev.files.set('/data/Case/big.bin', big);
  // a part file of ANOTHER file: thrown away, never continued
  rmSync(dst);
  writeFileSync(dst + '.nucleo-part', randomBytes(150000));
  writeFileSync(dst + '.nucleo-part.json', JSON.stringify({ device: dev.url + '/', src: '/data/Other/big.bin', size: big.length }));
  dev.log.length = 0;
  assert.equal((await run(['get', 'Case/big.bin', dst])).code, 0);
  assert.deepEqual(readFileSync(dst), big);
  assert.ok(!dev.log.some((l) => l.includes('range=')));
});

test('Ctrl+C in the middle of an upload removes the hidden temporary file from the device', async () => {
  const slow = await fakeDevice({ dialect: 'cardputer', pin: '777777', writeDelayMs: 150 });
  try {
    assert.equal((await run(['connect', slow.url, '--pin', '777777', '--name', 'slow', '--no-default'])).code, 0);
    writeFileSync(join(work, 'slow.bin'), randomBytes(1200 * 1024));
    const ctl = new AbortController();
    const p = run(['put', join(work, 'slow.bin'), ':Up/', '-d', 'slow'], { signal: ctl.signal });
    for (let i = 0; i < 100 && !slow.log.some((l) => /append=1/.test(l)); i++) await new Promise((r) => setTimeout(r, 20));
    ctl.abort();
    const r = await p;
    assert.equal(r.code, 130);
    assert.deepEqual(tmpNames(slow), [], 'no .~nfs file left behind');
    assert.ok(!slow.files.has('/data/Up/slow.bin'));
    assert.match(r.err, /removed 1 unfinished temporary file/);
  } finally { await slow.close(); }
});

test('Ctrl+C between the two moves of an atomic replace puts the previous version back', async () => {
  for (const when of ['first', 'second']) {
    const slow = await fakeDevice({ dialect: 'cardputer', pin: '777777', moveDelayMs: 250 });
    try {
      assert.equal((await run(['connect', slow.url, '--pin', '777777', '--name', 'slowmv-' + when, '--no-default'])).code, 0);
      slow.files.set('/data/Rep/doc.txt', Buffer.from('ORIGINAL'));
      writeFileSync(join(work, 'doc.txt'), 'NEW VERSION');
      const ctl = new AbortController();
      const p = run(['put', '-f', join(work, 'doc.txt'), ':Rep/doc.txt', '-d', 'slowmv-' + when], { signal: ctl.signal });
      const n = when === 'first' ? 1 : 2;
      for (let i = 0; i < 200 && slow.log.filter((l) => l.includes('/api/fs/move')).length < n; i++) await new Promise((r) => setTimeout(r, 10));
      ctl.abort();
      const r = await p;
      assert.equal(r.code, 130);
      await new Promise((r) => setTimeout(r, 300));
      const doc = slow.files.get('/data/Rep/doc.txt');
      assert.ok(doc, `${when} move: the file is still there`);
      assert.ok(['ORIGINAL', 'NEW VERSION'].includes(doc.toString()), 'one whole version, never nothing');
      assert.deepEqual(tmpNames(slow), [], 'no hidden temporary left behind');
    } finally { await slow.close(); }
  }
});

test('cp refuses to mix the current device with another one', async () => {
  const other = await fakeDevice({ dialect: 'p4' });
  try {
    assert.equal((await run(['connect', other.url, '--name', 'other', '--no-default'])).code, 0);
    const r = await run(['cp', ':Case/Photo.JPG', 'other:x.jpg']);
    assert.equal(r.code, 2);
    assert.match(r.err, /current device/);
  } finally { await other.close(); }
});

test('doctor checks everything and leaves nothing on the device', async () => {
  const r = await run(['doctor', '--json']);
  assert.equal(r.code, 0, r.out);
  const by = Object.fromEntries(r.json().checks.map((c) => [c.name, c]));
  assert.equal(by.reach.status, 'ok');
  assert.equal(by.access.status, 'ok');
  assert.equal(by['write test'].status, 'ok', JSON.stringify(by['write test']));
  assert.ok(![...dev.files.keys()].some((k) => k.includes('.nucleo-doctor-')));
  const offline = await run(['doctor', '--json', '-d', '127.0.0.1:1']);
  assert.equal(offline.code, 1);
});

test('--verbose traces every request on stderr, never the session', async () => {
  const r = await run(['ls', '-v', 'Case']);
  assert.match(r.err, /GET\s+\/api\/fs\/list\?path=\/data\/Case → 200/);
  const cookie = JSON.parse(readFileSync(join(env.NUCLEO_CONFIG_DIR, 'devices.json'), 'utf8')).devices.cardputer.cookies.nucleo_session;
  assert.ok(!r.err.includes(cookie));
});

test('tab completion: commands, options, values, device paths, files', async () => {
  for (const sh of ['bash', 'zsh', 'fish', 'powershell']) { const r = await run(['completion', sh]); assert.equal(r.code, 0); assert.match(r.out, /__complete/); }
  assert.equal((await run(['completion', 'tcsh'])).code, 2);
  const c = async (...words) => (await run(['__complete', '--shell', 'zsh', '--', ...words])).out.trim().split('\n').filter(Boolean);
  assert.deepEqual((await c('lo')).sort(), ['login', 'logout']);
  assert.ok((await c('ls', '--s')).includes('--sort'));
  assert.deepEqual(await c('ls', '--sort', ''), ['name', 'size', 'time']);
  assert.ok((await c('ls', '-d', '')).includes('cardputer'));
  assert.deepEqual(await c('ls', 'Ca'), ['Case/']);
  assert.ok((await c('ls', 'Case/P')).includes('Case/Photo.JPG'));
  assert.deepEqual(await c('cp', ':Ca'), [':Case/']);
  assert.deepEqual(await c('put', './lo'), ['__files__']);
  assert.deepEqual(await c('fs', 'sy'), ['sync']);
  // bash splits words at ":" — only what follows it is replaced
  const b = await run(['__complete', '--shell', 'bash', '--line', 'nucleo cp :Ca']);
  assert.equal(b.out.trim(), 'Case/');
  assert.deepEqual(splitLine('nucleo cp "a b" c\\ d '), ['nucleo', 'cp', 'a b', 'c d', '']);
  assert.match(script('powershell'), /Register-ArgumentCompleter/);
});

test('mDNS: a question for the service, and an answer with compression parsed', () => {
  const q = encodeQuery('_nucleoos._tcp.local');
  assert.equal(q.readUInt16BE(4), 1);
  assert.ok(q.includes(Buffer.from('_nucleoos')));
  // answer: PTR _nucleoos._tcp.local → NucleoOS._nucleoos._tcp.local; SRV → cardputer.local:80; TXT; A
  const name = (s) => Buffer.concat([...s.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]);
  const rr = (n, type, data) => { const h = Buffer.alloc(10); h.writeUInt16BE(type, 0); h.writeUInt16BE(1, 2); h.writeUInt32BE(120, 4); h.writeUInt16BE(data.length, 8); return Buffer.concat([n, h, data]); };
  const header = Buffer.alloc(12); header.writeUInt16BE(0x8400, 2); header.writeUInt16BE(4, 6);
  const svc = name('_nucleoos._tcp.local');                       // at offset 12
  const ptrData = Buffer.concat([Buffer.from([8]), Buffer.from('NucleoOS'), Buffer.from([0xc0, 12])]);
  const ptr = rr(svc, 12, ptrData);
  const instAt = 12 + svc.length + 10;                             // where "NucleoOS…" starts inside ptrData
  const inst = Buffer.from([0xc0, instAt]);
  const srv = Buffer.alloc(6); srv.writeUInt16BE(80, 4);
  const srvRR = rr(inst, 33, Buffer.concat([srv, name('cardputer.local')]));
  const txt = Buffer.concat([Buffer.from([11]), Buffer.from('os=NucleoOS'), Buffer.from([9]), Buffer.from('ver=0.8.5')]);
  const msg = Buffer.concat([header, ptr, srvRR, rr(inst, 16, txt), rr(name('cardputer.local'), 1, Buffer.from([192, 168, 1, 40]))]);
  const m = parseMessage(msg);
  assert.equal(m.answers[0].data, 'nucleoos._nucleoos._tcp.local'.replace('nucleoos.', 'NucleoOS.'));
  assert.deepEqual(m.answers[1].data, { port: 80, target: 'cardputer.local' });
  assert.equal(m.answers[2].data.ver, '0.8.5');
  assert.equal(m.answers[3].data, '192.168.1.40');
});

test('a timeout is "offline", not a crash; a long-running process does not overwrite a newer config', () => {
  assert.equal(toCliError(Object.assign(new Error('x'), { name: 'TimeoutError' })).code, 'offline');
  const dir = join(work, 'cfg-race');
  const e = { NUCLEO_CONFIG_DIR: dir };
  const a = loadConfig(e); a.set('one', { url: 'http://a/', cookies: {} }); a.save();
  const longLived = loadConfig(e);                                // e.g. nucleo mcp, started now
  const b = loadConfig(e); b.set('two', { url: 'http://b/', cookies: {} }); b.save();   // a `nucleo connect` meanwhile
  longLived.patch('one', { cookies: { nucleo_session: 'renewed' } });
  const now = loadConfig(e);
  assert.ok(now.get('two'), 'the other device survived');
  assert.equal(now.get('one').cookies.nucleo_session, 'renewed');
});

test('device paths: backslashes are separators, never a way past the root', () => {
  assert.equal(ops.devicePath('Documents\\notes.txt'), '/data/Documents/notes.txt');
  assert.equal(ops.devicePath('..\\..\\system'), '/system');
  assert.ok(!ops.within(ops.devicePath('..\\..\\system'), '/data'));
});

test('Git Bash: its rewrite of /data/... is taken back off; a Windows path is never sent as a device path', () => {
  const gitBash = { MSYSTEM: 'MINGW64', EXEPATH: 'C:\\Program Files\\Git\\bin' };
  assert.equal(ops.undoMsysRewrite('C:/Program Files/Git/data/x.txt', gitBash), '/data/x.txt');
  assert.equal(ops.undoMsysRewrite('c:/program files/git/system', gitBash), '/system');
  assert.equal(ops.undoMsysRewrite('C:/Program Files/Git', gitBash), '/');
  assert.equal(ops.undoMsysRewrite('C:/Users/x/file', gitBash), 'C:/Users/x/file', 'another folder is left as it is');
  assert.equal(ops.undoMsysRewrite('C:/Program Files/Git/data/x', {}), 'C:/Program Files/Git/data/x', 'only under Git Bash');
  assert.throws(() => ops.devicePath('C:\\Users\\x\\file.txt'), (e) => e.code === 'bad-path' && /on this computer/.test(e.message));
  assert.throws(() => ops.devicePath('D:'), (e) => e.code === 'bad-path');
  assert.equal(ops.devicePath('a:b.txt'), '/data/a:b.txt', 'a colon inside a name is not a drive');
});

test('"-" streams: get to stdout, put from stdin; find takes a glob as an argument; numbers are checked', async () => {
  assert.equal((await run(['put', '-', 'Dash/in.txt'], { stdin: 'from stdin' })).code, 0);
  const g = await run(['get', 'Dash/in.txt', '-']);
  assert.equal(g.code, 0);
  assert.equal(g.out, 'from stdin');
  assert.equal((await run(['get', 'Dash/in.txt', 'Dash/in.txt', '-'])).code, 2, 'one file only to stdout');
  assert.equal((await run(['put', '-', 'x.txt', 'Dash/'])).code, 2);
  const f = await run(['find', 'Dash', '*.TXT', '--json']);
  assert.deepEqual(f.json().results.map((h) => h.path), ['/data/Dash/in.txt']);
  assert.deepEqual((await run(['find', '*.txt', '--json'])).json().results.map((h) => h.path).filter((p) => p.startsWith('/data/Dash')), ['/data/Dash/in.txt']);
  assert.equal((await run(['find', 'Dash', '*.txt', '--name', '*.md'])).code, 2);
  assert.equal((await run(['find', '--limit', 'ten'])).code, 2);
  assert.equal((await run(['tree', '--depth', 'x'])).code, 2);
  assert.equal((await run(['mkdir', '-p', 'Dash/a/b'])).code, 0);
  // and a whole number is taken: every numeric option, as a separate word and with "="
  assert.deepEqual((await run(['find', 'Dash', '--max-depth', '1', '--json'])).json().results.map((h) => h.path).sort(), ['/data/Dash/a', '/data/Dash/in.txt']);
  assert.equal((await run(['find', '--limit=1', '--json'])).json().results.length, 1);
  assert.equal((await run(['tree', 'Dash', '--depth', '2'])).code, 0);
  assert.deepEqual((await run(['find', '*.txt', 'Dash', '--json'])).json().results.map((h) => h.path), ['/data/Dash/in.txt'], 'pattern first works too');
});

test('device reasons are said in words; a refused copy says how to choose', async () => {
  const e = toCliError({ code: 'failed', status: 400, detail: '/data/f.bin', reason: 'not_a_directory' });
  assert.match(e.message, /^\/data\/f\.bin: a file is in the way/);
  await run(['write', 'Conf/a.txt'], { stdin: 'one' });
  const local = join(work, 'a.txt'); writeFileSync(local, 'two');
  const r = await run(['put', local, 'Conf/']);
  assert.equal(r.code, 6);
  assert.match(r.err, /--overwrite \(-f\), --skip-existing \(-n\) or --update/);
});
