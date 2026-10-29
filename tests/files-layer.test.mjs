/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The disk through ONE layer (docs/files.md): no app or shell module talks to /api/fs by hand any more.
// A new `fetch('/api/fs/write…')` would quietly bring back what the layer took away — half-written files, a full
// card discovered after the upload, each edition's own move semantics — so this test refuses it.
// Comments may mention the routes; code may not, except in the files listed with their reason, or on a line that
// says why it must: `// nucleo-fs: allow (<reason>)` (the key vault, mostly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
// Also a route built by concatenation ('/api/fs/' + op), which the first pattern alone never saw.
const ROUTE = /\/api\/fs\/(read|write|list|mkdir|delete|move|copy|stat|mounts)\b|['"`]\/api\/fs\/['"`]\s*\+/;
// Files that keep their own access, and why.
const ALLOWED = new Map([
  ['shell/nucleo-fs.js', 'the layer itself'],
  ['shell/sw.js', 'the service worker routes the requests, it does not make them'],
  ['shell/ai.js', 'the key vault: its own endpoint and rules'],
  ['shell/migrations.js', 'takes an injected fetchFn so every migration is testable without a browser'],
  ['shell/boot-fetch.js', 'boot reads with their own retries before anything else is loaded'],
  ['apps/anima/www/fsclient.js', "ANIMA's confined workspace client: a layer of its own, behind the device throttle"],
  ['apps/agent/www/runtime.js', 'publish_app only: the human-gated write into /apps and the registry, behind the Agent throttle'],
]);
const SKIP_DIR = /(^|[\\/])(vendor|emulatorjs|vosk|node_modules|models)([\\/]|$)/;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (SKIP_DIR.test(relative(ROOT, full))) continue;
    if (statSync(full).isDirectory()) yield* files(full);
    else if (/\.(m?js|html)$/.test(name)) yield full;
  }
}
// The code of a line, without its // comment and without block-comment lines.
function codeLines(text) {
  const out = [];
  let inBlock = false;
  text.split('\n').forEach((line, i) => {
    let l = line;
    if (inBlock) { const e = l.indexOf('*/'); if (e < 0) return; l = l.slice(e + 2); inBlock = false; }
    l = l.replace(/\/\*.*?\*\//g, '');
    const b = l.indexOf('/*');
    if (b >= 0) { l = l.slice(0, b); inBlock = true; }
    if (/^\s*(\/\/|\*|<!--)/.test(l) || /nucleo-fs: allow \(.+\)/.test(line)) return;
    const c = l.search(/(^|[^:'"`\\])\/\/(?![^'"`]*['"`])/);
    out.push([i + 1, c >= 0 ? l.slice(0, c) : l]);
  });
  return out;
}

test('no app or shell module calls /api/fs by hand (use /nucleo-fs.js or NucleoApp.files)', () => {
  const hits = [];
  for (const top of ['shell', 'apps']) {
    for (const f of files(join(ROOT, top))) {
      const rel = relative(ROOT, f).split(sep).join('/');
      if (ALLOWED.has(rel)) continue;
      for (const [n, code] of codeLines(readFileSync(f, 'utf8'))) if (ROUTE.test(code)) hits.push(rel + ':' + n + '  ' + code.trim().slice(0, 100));
    }
  }
  assert.deepEqual(hits, [], 'direct /api/fs calls:\n' + hits.join('\n'));
});
