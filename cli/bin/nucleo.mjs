#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-or-later */
// nucleo — manage the files of a NucleoOS device from a terminal or a script; `nucleo mcp` serves them to AI
// assistants over the Model Context Protocol. See ../README.md.
import { existsSync } from 'node:fs';

const [major, minor] = process.versions.node.split('.').map(Number);
const atLeast = (M, m) => major > M || (major === M && minor >= m);
// The installed package carries its own copy of the web OS core (core/, ES modules marked as such). Run from a checkout
// of the repository it imports ../../shell, whose files Node must recognise as modules by their syntax: 22.7 / 20.19.
const packed = existsSync(new URL('../core/nucleo-fs.js', import.meta.url));
if (!atLeast(20, 10) || (!packed && !(atLeast(22, 7) || (major === 20 && minor >= 19)))) {
  process.stderr.write(`nucleo needs Node.js ${packed ? '20.10' : '22.7 (or 20.19)'} or newer${packed ? '' : ' to run from the repository'} (this is ${process.versions.node})\n`);
  process.exit(1);
}

const { main } = await import('../lib/cli.mjs');
const ctl = new AbortController();
let hits = 0;
process.on('SIGINT', () => {
  if (++hits > 1) process.exit(130);           // a second Ctrl+C does not wait for the cleanup
  ctl.abort();
});
// stdout closed early (`nucleo ls | head`): stop quietly
process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); });

process.exitCode = await main(process.argv.slice(2), { signal: ctl.signal });
// Interrupted: work abandoned on purpose may still hold a socket open; the answer is given, leave now.
if (ctl.signal.aborted) process.exit(process.exitCode);
// The command is over. A connection the device is slow to close (a WebSocket whose closing handshake it never
// answers, a keep-alive socket) must not keep the terminal waiting: normally the process ends by itself first.
setTimeout(() => process.exit(process.exitCode), 1500).unref();
