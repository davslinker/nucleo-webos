/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Cross-app URLs. Every backend serves apps/<id>/www/<file> at /apps/<id>/<file> (the P4 flat, the others by
// adding www/ itself), so a URL with /www/ in it is www/www/… on every device: a 404. And a script one app loads
// from another must exist. Both broke silently before (the Agent's recipe learning, the Copilot's dictation).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', 'vendor', 'emulatorjs', 'vosk', 'wasm']);

function* sources(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* sources(p);
    else if (/\.(m?js|html)$/.test(name)) yield p;
  }
}

// Big files kept out of git on purpose: they exist on the device without being in this tree.
const EXTERNAL = new Set(JSON.parse(readFileSync(join(ROOT, 'docs', 'migration', 'external-resources.json'), 'utf8'))
  .resources.map((r) => r.app + '/' + r.path));
const MOUNTED = {   // provided by each edition itself, with the reason
  'console/www/emulatorjs/loader.js': 'EmulatorJS, mounted by the edition (NucleoOS-Web: porta/risorse.json, from its CDN, hash-checked)',
};
const USE = /(?:import\(\s*|from\s+|fetch\(\s*|src\s*=\s*|href\s*=\s*)['"`](\/apps\/([a-z0-9-]+)\/([^'"`?#\s]+))/g;

test('no URL to /apps/<id>/www/…, and every script or stylesheet one app loads from another exists', () => {
  const bad = [];
  for (const top of ['shell', 'apps']) {
    for (const file of sources(join(ROOT, top))) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(USE)) {
        const [, url, app, sub] = m;
        const where = file.slice(ROOT.length + 1).replace(/\\/g, '/');
        if (sub.startsWith('www/')) { bad.push(`${where}: ${url} (www/ is added by the device)`); continue; }
        if (/\$\{|\.\.\./.test(sub) || !/\.(m?js|css)$/.test(sub)) continue;      // built at run time, or a folder, model, page
        const rel = app + '/www/' + sub;
        if (EXTERNAL.has(rel) || MOUNTED[rel]) continue;
        if (!existsSync(join(ROOT, 'apps', app, 'www', sub))) bad.push(`${where}: ${url} (no apps/${app}/www/${sub})`);
      }
    }
  }
  assert.deepEqual(bad, []);
});
