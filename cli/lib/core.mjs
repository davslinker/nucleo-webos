/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The web OS core this tool is built on: the SAME nucleo-fs.js and nucleo-caps.js every app of the web OS uses, so
// the CLI speaks each edition's dialect of /api/fs exactly like the shell does (atomic replace, resumable appends,
// one error vocabulary, one "move" on every edition) instead of carrying a second implementation of it.
//
// Installed package: core/ is a copy made by scripts/bundle-core.mjs when the package is packed.
// Working tree: the modules are read straight from ../../shell.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = [join(here, '..', 'core'), join(here, '..', '..', 'shell')].find((d) => existsSync(join(d, 'nucleo-fs.js')));
if (!dir) throw new Error('nucleo: the web OS core (nucleo-fs.js) is missing from this installation; reinstall the package');

const load = (name) => import(pathToFileURL(join(dir, name)).href);
export const fsCore = await load('nucleo-fs.js');
export const capsCore = await load('nucleo-caps.js');
// Capabilities of every released firmware, for devices that predate GET /api/system/caps (exact: shipped firmware
// never changes its routes). The CLI's copy is used instead of the device's own: it knows every release up to the
// CLI's build, the device only those before its own.
export const capsFallback = JSON.parse(readFileSync(join(dir, 'caps-fallback.json'), 'utf8'));
