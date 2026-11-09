/* SPDX-License-Identifier: AGPL-3.0-or-later */
// cli/ — the `nucleo` command against fake devices over real HTTP (tests/lib/cli-fake-device.mjs): pairing, every
// file command, conflicts, the Recycle Bin, resumed downloads, exit codes and --json, on the Cardputer dialect
// (PIN, appends, no /api/system/caps) and the P4 one (open, move replaces).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main } from '../cli/lib/cli.mjs';
import { fakeDevice } from './lib/cli-fake-device.mjs';

const work = mkdtempSync(join(tmpdir(), 'nucleo-cli-test-'));
const env = { NUCLEO_CONFIG_DIR: join(work, 'config'), NO_COLOR: '1' };

async function run(args, { stdin = '', extraEnv = {} } = {}) {
  let out = '', err = '';
  const stdout = new Writable({ write(c, _e, cb) { out += c; cb(); } });
  const stderr = new Writable({ write(c, _e, cb) { err += c; cb(); } });
  const code = await main(args, { env: { ...env, ...extraEnv }, stdout, stderr, stdin: Readable.from([Buffer.from(stdin)]) });
  return { code, out, err, json: () => JSON.parse(out) };
}

let card, p4;
before(async () => { card = await fakeDevice({ dialect: 'cardputer', pin: '424242' }); p4 = await fakeDevice({ dialect: 'p4' }); });
after(async () => { await card.close(); await p4.close(); rmSync(work, { recursive: true, force: true }); });

test('help and version need no device', async () => {
  const h = await run(['--help']);
  assert.equal(h.code, 0);
  assert.match(h.out, /Exit codes/);
  assert.equal((await run(['help', 'cp'])).code, 0);
  assert.equal((await run(['frobnicate'])).code, 2);
  assert.equal((await run(['ls', '--bogus'])).code, 2);
});

test('an unpaired computer gets exit 4 and a hint; no device at all is a usage error', async () => {
  assert.equal((await run(['ls'])).code, 2);
  const r = await run(['ls', '--device', card.url, '--json']);
  assert.equal(r.code, 4);
  assert.equal(r.json().error.code, 'auth');
  assert.match(r.json().error.hint, /nucleo connect/);
});

test('an unreachable device is exit 3', async () => {
  const r = await run(['ls', '--device', '127.0.0.1:1']);
  assert.equal(r.code, 3);
});

test('connect: a wrong PIN is refused, the right one pairs and is saved without printing the session', async () => {
  assert.equal((await run(['connect', card.url, '--pin', '000000'])).code, 4);
  const r = await run(['connect', card.url, '--pin', '424242', '--json']);
  assert.equal(r.code, 0, r.err);
  const j = r.json();
  assert.equal(j.alias, 'cardputer');
  assert.equal(j.edition, 'cardputer');
  assert.equal(card.tokens.size, 1);
  const saved = JSON.parse(readFileSync(join(env.NUCLEO_CONFIG_DIR, 'devices.json'), 'utf8'));
  assert.equal(saved.current, 'cardputer');
  assert.ok(saved.devices.cardputer.cookies.nucleo_session);
  const d = await run(['devices', '--json']);
  assert.equal(d.json()[0].paired, true);
  assert.ok(!d.out.includes(saved.devices.cardputer.cookies.nucleo_session), 'the session never appears in output');
  // pairing again reuses the saved session instead of minting another one
  assert.equal((await run(['connect', card.url])).code, 0);
  assert.equal(card.tokens.size, 1);
});

test('status reads the release table for a device without /api/system/caps', async () => {
  const r = await run(['status', '--json']);
  assert.equal(r.code, 0, r.err);
  const j = r.json();
  assert.equal(j.capsSource, 'fallback');
  assert.ok(j.features.includes('fs.append'));
  assert.equal(j.auth.paired, true);
});

test('put/get a folder round-trips byte for byte; big files go in resumable appends', async () => {
  const src = join(work, 'up');
  mkdirSync(join(src, 'sub'), { recursive: true });
  const big = randomBytes(700 * 1024);
  writeFileSync(join(src, 'big.bin'), big);
  writeFileSync(join(src, 'a.txt'), 'alpha');
  writeFileSync(join(src, 'sub', 'b.txt'), 'beta');
  const r = await run(['put', '-r', src, ':Backup/']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(card.files.get('/data/Backup/up/big.bin'), big);
  assert.ok(card.log.some((l) => /append=1&at=\d+/.test(l)), 'the Cardputer gets the file in appended pieces');
  assert.ok(![...card.files.keys()].some((k) => /\.~nfs/.test(k)), 'no temporary file left behind');
  const dst = join(work, 'down');
  const g = await run(['get', '-r', 'Backup/up', dst]);
  assert.equal(g.code, 0, g.err);
  assert.deepEqual(readFileSync(join(dst, 'big.bin')), big);
  assert.equal(readFileSync(join(dst, 'sub', 'b.txt'), 'utf8'), 'beta');
});

test('conflicts: a script never replaces silently; --update, --skip-existing and --overwrite decide', async () => {
  const src = join(work, 'up');
  const again = await run(['put', '-r', src, ':Backup/', '--json']);
  assert.equal(again.code, 6);
  assert.equal(again.json().failed.length, 3);
  assert.equal((await run(['put', '-r', src, ':Backup/', '--update', '--json'])).json().skipped, 3);
  writeFileSync(join(src, 'a.txt'), 'alpha, longer now');
  const up = (await run(['put', '-r', src, ':Backup/', '--update', '--json'])).json();
  assert.equal(up.transferred, 1);
  assert.equal(card.files.get('/data/Backup/up/a.txt').toString(), 'alpha, longer now');
  assert.equal((await run(['put', '-r', src, ':Backup/', '-n', '--json'])).json().skipped, 3);
  assert.equal((await run(['put', '-r', src, ':Backup/', '-f', '--json'])).json().transferred, 3);
  assert.equal((await run(['put', src, ':Backup/', '-f', '-n'])).code, 2, 'two policies at once is a usage error');
});

test('a download cut halfway resumes from the part file', async () => {
  const big = card.files.get('/data/Backup/up/big.bin');
  const dst = join(work, 'resume.bin');
  writeFileSync(dst + '.nucleo-part', big.subarray(0, 300000));
  const r = await run(['get', 'Backup/up/big.bin', dst]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readFileSync(dst), big);
  assert.ok(!existsSync(dst + '.nucleo-part'));
});

test('ls, tree, stat, find, du speak --json with absolute paths; relative paths start in /data', async () => {
  const ls = (await run(['ls', 'Backup/up', '--json'])).json();
  assert.equal(ls.path, '/data/Backup/up');
  assert.deepEqual(ls.entries.map((e) => e.name), ['sub', 'a.txt', 'big.bin']);
  const t = (await run(['tree', 'Backup', '--json'])).json();
  assert.equal(t.tree.children[0].name, 'up');
  assert.equal((await run(['stat', ':/data/Backup/up/a.txt', '--json'])).json().type, 'file');
  const f = (await run(['find', '--name', '*.{txt,md}', '--json'])).json();
  assert.deepEqual(f.results.map((x) => x.path).sort(), ['/data/Backup/up/a.txt', '/data/Backup/up/sub/b.txt']);
  const du = (await run(['du', 'Backup', '--json'])).json();
  assert.equal(du.files, 3);
  assert.equal((await run(['stat', 'nope'])).code, 5);
});

test('cat prints the bytes; write takes stdin and refuses to replace without --overwrite', async () => {
  assert.equal((await run(['write', 'notes/n.txt'], { stdin: 'first' })).code, 0);
  assert.equal((await run(['cat', 'notes/n.txt'])).out, 'first');
  assert.equal((await run(['write', 'notes/n.txt'], { stdin: 'second' })).code, 6);
  assert.equal((await run(['write', 'notes/n.txt', '--overwrite'], { stdin: 'second' })).code, 0);
  assert.equal(card.files.get('/data/notes/n.txt').toString(), 'second');
});

test('mv and cp on the device: same answer whatever the dialect', async () => {
  await run(['write', 'notes/m.txt'], { stdin: 'm' });
  assert.equal((await run(['mv', 'notes/m.txt', 'notes/n.txt'])).code, 6, 'the Cardputer refuses; the CLI says exists');
  assert.equal((await run(['mv', 'notes/m.txt', 'notes/n.txt', '--overwrite'])).code, 0);
  assert.equal(card.files.get('/data/notes/n.txt').toString(), 'm');
  assert.equal((await run(['mv', 'notes/n.txt', 'Backup/'])).code, 0, 'into an existing folder');
  assert.ok(card.files.has('/data/Backup/n.txt'));
  assert.equal((await run(['cp', '-r', ':Backup/up', ':Copy'])).code, 0);
  assert.deepEqual(card.files.get('/data/Copy/big.bin'), card.files.get('/data/Backup/up/big.bin'));
  assert.equal((await run(['cp', 'Backup', 'Copy2'])).code, 2, 'folders need -r');
});

test('rm goes to the Recycle Bin and comes back; erasing needs -y in a script', async () => {
  assert.equal((await run(['rm', 'Copy'])).code, 2, 'a folder needs -r');
  assert.equal((await run(['rm', '-r', 'Copy'])).code, 0);
  assert.ok(!card.dirs.has('/data/Copy'));
  const bin = (await run(['trash', 'ls', '--json'])).json();
  assert.equal(bin[0].orig, '/data/Copy');
  assert.equal((await run(['trash', 'restore', '/data/Copy'])).code, 0);
  assert.ok(card.files.has('/data/Copy/big.bin'));
  assert.equal((await run(['trash', 'ls', '--json'])).json().length, 0);
  assert.equal((await run(['rm', '-r', '--permanent', 'Copy'])).code, 2);
  assert.ok(card.dirs.has('/data/Copy'));
  assert.equal((await run(['rm', '-r', '--permanent', '-y', 'Copy'])).code, 0);
  assert.ok(!card.dirs.has('/data/Copy') && !card.files.has('/data/Copy/big.bin'));
  assert.equal((await run(['rm', 'nothing-here'])).code, 5);
  assert.equal((await run(['rm', '-f', 'nothing-here'])).code, 0);
  assert.equal((await run(['rm', '-r', '/data'])).code, 4, 'top-level folders are refused');
  const prot = await run(['rm', '--permanent', '-y', '/system/core/kernel.bin', '--json']);
  assert.equal(prot.code, 4);
  assert.equal(prot.json().error.code, 'denied');
});

test('the P4 dialect: open device, caps from the device, move replaces', async () => {
  const c = await run(['connect', p4.url, '--name', 'board', '--no-default', '--json']);
  assert.equal(c.code, 0, c.err);
  assert.equal(c.json().auth, 'open');
  assert.equal(c.json().current, false);
  const s = (await run(['status', '-d', 'board', '--json'])).json();
  assert.equal(s.capsSource, 'device');
  const src = join(work, 'up');
  assert.equal((await run(['cp', '-r', src, 'board:Up'])).code, 0, 'alias:path selects a saved device');
  assert.deepEqual(p4.files.get('/data/Up/big.bin'), card.files.get('/data/Backup/up/big.bin'));
  assert.ok(!p4.log.some((l) => l.includes('append=1')), 'no appends where the device has no fs.append');
  await run(['write', 'x.txt', '-d', 'board'], { stdin: 'x' });
  assert.equal((await run(['mv', 'x.txt', 'Up/a.txt', '-d', 'board'])).code, 6, 'the CLI refuses where the P4 would replace');
  assert.equal((await run(['use', 'board'])).code, 0);
  assert.equal((await run(['devices', '--json'])).json().find((d) => d.current).alias, 'board');
});

test('errors in --json are one object with a stable code', async () => {
  const r = await run(['get', 'nope.txt', join(work, 'x'), '--json', '-d', 'cardputer']);
  assert.equal(r.code, 5);
  assert.deepEqual(Object.keys(r.json()), ['ok', 'error']);
  assert.equal(r.json().error.code, 'not-found');
});

const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);
test('accounts (users.multi): sign in, work in one\'s own space, sign out revokes', { skip: !python && 'no python on PATH', timeout: 60000 }, async () => {
  const proc = spawn(python, [fileURLToPath(new URL('./conformance/users_ref_server.py', import.meta.url)), '--until-stdin-closes'], { stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    const info = await new Promise((resolve, reject) => {
      let buf = '';
      proc.stdout.on('data', (d) => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) resolve(JSON.parse(buf.slice(0, i))); });
      proc.on('exit', (c) => reject(new Error('reference server exited ' + c)));
    });
    const pin = await run(['connect', info.url, '--name', 'acct', '--pin', '123456']);
    assert.equal(pin.code, 4, 'a PIN is not how this device lets people in');
    assert.equal((await run(['connect', info.url, '--name', 'acct', '--user', info.admin, '--password-stdin'], { stdin: 'wrong\n' })).code, 4);
    const ok = await run(['connect', info.url, '--name', 'acct', '--no-default', '--user', info.admin, '--password-stdin', '--json'], { stdin: '﻿' + info.password + '\r\n' });
    assert.equal(ok.code, 0, ok.err);
    assert.equal(ok.json().auth, 'account');
    assert.equal(ok.json().user, info.admin);
    assert.equal((await run(['write', 'Docs/mine.txt', '-d', 'acct'], { stdin: 'mine' })).code, 0);
    assert.equal((await run(['cat', 'Docs/mine.txt', '-d', 'acct'])).out, 'mine');
    assert.equal((await run(['logout', 'acct', '--json'])).json().revoked, true);
    assert.equal((await run(['ls', '-d', 'acct'])).code, 4);
  } finally {
    // closing stdin stops the server cleanly, and it removes its temporary tree (a kill would leave it behind)
    await new Promise((done) => { if (proc.exitCode !== null) return done(); const t = setTimeout(() => { proc.kill(); done(); }, 5000); proc.once('exit', () => { clearTimeout(t); done(); }); proc.stdin.end(); });
  }
});

test('NUCLEO_SESSION hands a session in without saving it', async () => {
  const tok = [...card.tokens][0];
  const r = await run(['ls', '--device', card.url, '--json'], { extraEnv: { NUCLEO_SESSION: tok } });
  assert.equal(r.code, 0, r.err);
});
