/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Copy the web OS core modules the CLI runs on into cli/core/ (and the license next to the package), so the packed
// package installs on its own: `npm pack` runs this as prepack, and `--clean` (postpack) removes the copies again.
// The working tree never keeps them: there the CLI reads ../shell directly (lib/core.mjs).
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..');
const shell = join(cli, '..', 'shell');
const core = join(cli, 'core');
export const MODULES = ['nucleo-fs.js', 'nucleo-caps.js', 'nucleo-version.js', 'cloud-drive.js', 'caps-fallback.json'];

if (process.argv.includes('--clean')) {
  rmSync(core, { recursive: true, force: true });
  rmSync(join(cli, 'LICENSE'), { force: true });
} else {
  rmSync(core, { recursive: true, force: true });
  mkdirSync(core, { recursive: true });
  for (const m of MODULES) copyFileSync(join(shell, m), join(core, m));
  copyFileSync(join(cli, '..', 'LICENSE'), join(cli, 'LICENSE'));
  console.log(`bundled ${MODULES.length} core modules into cli/core`);
}
