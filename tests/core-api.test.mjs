/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The core's public API only grows, and every addition has its level (docs/versions.md): an app built for core level
// N works on every web OS with level N or more, on every edition.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { surface, readRegistry, compare } from '../tools/core_api.mjs';
import { CORE, WEBOS } from '../shell/nucleo-version.js';

test('nothing the core ever offered is gone, nothing new is unrecorded, CORE is the top level', async () => {
  const { removed, added, top } = compare(await surface(), readRegistry());
  assert.deepEqual(removed, [], 'removed from the core');
  assert.deepEqual(added, [], 'new in the core without a level: node tools/core_api.mjs --add-level');
  assert.equal(CORE, top);
});

test('the web OS version is semver, and the changelog names it', async () => {
  assert.match(WEBOS, /^\d+\.\d+\.\d+$/);
  const { readFileSync } = await import('node:fs');
  const log = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  assert.ok(log.includes('## ' + WEBOS) || log.includes('## Unreleased'), 'CHANGELOG.md has a section for ' + WEBOS);
});
