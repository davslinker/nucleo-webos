/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The accounts conformance checks (tests/conformance/conformance.mjs, runUsersConformance) against the reference
// wiring of contract/backends/users.py (tests/conformance/users_ref_server.py): proves the checks and the module
// agree before any edition adopts them. Needs Python 3 on PATH (CI has it); skipped otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runUsersConformance } from './conformance/conformance.mjs';

const server = fileURLToPath(new URL('./conformance/users_ref_server.py', import.meta.url));
const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);

test('accounts: isolation, roles, sign-out (reference backend)', { skip: !python && 'no python on PATH', timeout: 60000 }, async () => {
  const proc = spawn(python, [server, '--until-stdin-closes'], { stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    const info = await new Promise((resolve, reject) => {
      let buf = '';
      proc.stdout.on('data', (d) => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) resolve(JSON.parse(buf.slice(0, i))); });
      proc.on('exit', (c) => reject(new Error('reference server exited ' + c)));
    });
    const out = await runUsersConformance({ base: info.url, admin: info.admin, password: info.password });
    const failed = out.results.filter((r) => r.level === 'required' && !r.ok);
    assert.deepEqual(failed, []);
    assert.ok(out.results.length >= 18, 'every check ran: ' + out.results.length);
  } finally {
    // closing stdin stops the server cleanly, and it removes its temporary tree (a kill would leave it behind)
    await new Promise((done) => { if (proc.exitCode !== null) return done(); const t = setTimeout(() => { proc.kill(); done(); }, 5000); proc.once('exit', () => { clearTimeout(t); done(); }); proc.stdin.end(); });
  }
});
