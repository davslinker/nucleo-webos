/* SPDX-License-Identifier: AGPL-3.0-or-later */
import { readFileSync } from 'node:fs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
