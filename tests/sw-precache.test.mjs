/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The service worker's precache (shell/sw.js ASSETS) must hold every file the desktop needs to START: index.html's
// scripts and stylesheets and every module they import statically, transitively. Its fetch handler never caches a
// shell file it was not told about, so one missing module meant no desktop without the device (nucleo-fs.js and
// filedialog.js were missing for a while), and two extra requests to a small device at every start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const SHELL = join(dirname(fileURLToPath(import.meta.url)), '..', 'shell');

function assets() {
  const src = readFileSync(join(SHELL, 'sw.js'), 'utf8');
  const m = src.match(/const ASSETS = (\[[^\]]*\]);/);
  assert.ok(m, 'ASSETS list found in sw.js');
  return new Set(vm.runInNewContext(m[1]));
}

// Static imports only: `import x from './a.js'`, `import './a.js'`, `export … from './a.js'`. Dynamic import()
// is loaded on demand and may stay out of the precache.
const STATIC = /(?:^|[\n;])\s*(?:import|export)\s+(?:[^'"`;]*?\s+from\s+)?['"](\.{1,2}\/[^'"]+|\/[^'"/][^'"]*)['"]/g;

function needed() {
  const html = readFileSync(join(SHELL, 'index.html'), 'utf8');
  const start = [...html.matchAll(/<(?:script[^>]*\ssrc|link[^>]*\shref)="([^"#?]+)"/g)].map((m) => m[1])
    .filter((u) => !/^(https?:)?\/\//.test(u) && /\.(m?js|css|json|webmanifest|png)$/.test(u));
  const seen = new Set();
  const queue = start.map((u) => normalize(u.replace(/^\.?\//, '')).replace(/\\/g, '/'));
  while (queue.length) {
    const rel = queue.shift();
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (!/\.m?js$/.test(rel) || !existsSync(join(SHELL, rel))) continue;
    for (const m of readFileSync(join(SHELL, rel), 'utf8').matchAll(STATIC)) {
      const spec = m[1];
      const next = spec.startsWith('/') ? spec.slice(1) : normalize(join(dirname(rel), spec)).replace(/\\/g, '/');
      if (!next.startsWith('apps/')) queue.push(next);
    }
  }
  return seen;
}

test('every file the desktop needs to start is precached', () => {
  const have = assets();
  const missing = [...needed()].filter((f) => !have.has(f)).sort();
  assert.deepEqual(missing, []);
});

test('every precached file exists', () => {
  const absent = [...assets()].filter((f) => f !== './' && !existsSync(join(SHELL, f))).sort();
  assert.deepEqual(absent, []);
});
