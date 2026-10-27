// SPDX-License-Identifier: AGPL-3.0-or-later
// Before an edition switches to the shared web OS (or ships a new build): does the new web OS still read
// every place the old one kept user data? Browser storage keys (localStorage / sessionStorage getItem,
// setItem, removeItem with a literal key), IndexedDB names, device paths (/data/..., /sd/...). Anything the old
// tree uses and the new one never mentions is data a user would lose sight of after the update: keep the
// key, or move it with a migration (shell/migrations.js, docs/migrations.md).
//
//     node tools/migration/data_keys.mjs OLD_ROOT NEW_ROOT      (each holds shell/ and apps/)
//
// e.g. OLD_ROOT = `git archive <edition main> <its web OS>` unpacked, NEW_ROOT = tools/build.py output.
// Exit 1 when something is missing; review each line (a removed app, a key that was never written).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [OLD, NEW] = process.argv.slice(2);
const acorn = await import(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps/code-runner/www/vendor/acorn.mjs')).href);
const SKIP = new Set(['vendor', 'emulatorjs', 'vosk', 'node_modules', 'tests', 'tools']);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p, out); }
    else if (/\.(m?js|html)$/.test(e.name)) out.push(p);
  }
  return out;
}
function scripts(file) {
  const src = fs.readFileSync(file, 'utf8');
  if (!file.endsWith('.html')) return [src];
  return [...src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => !/\bsrc=/.test(m[1])).map((m) => m[2]);
}
function tokens(src) {
  for (const sourceType of ['module', 'script']) {
    try { return [...acorn.tokenizer(src, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true })]; } catch {}
  }
  return [];
}
// per area (shell or apps/<id>): {keys:Set, idb:Set, paths:Set, literals:Set}
function scan(root) {
  const areas = {};
  for (const f of [...walk(path.join(root, 'shell')), ...walk(path.join(root, 'apps'))]) {
    const rel = path.relative(root, f).replace(/\\/g, '/');
    const area = rel.startsWith('shell/') ? 'shell' : rel.split('/').slice(0, 2).join('/');
    const A = areas[area] || (areas[area] = { keys: new Set(), idb: new Set(), paths: new Set(), literals: new Set() });
    for (const src of scripts(f)) {
      const ts = tokens(src);
      for (let i = 0; i < ts.length; i++) {
        const t = ts[i];
        if (t.type.label === 'string') {
          const v = String(t.value);
          A.literals.add(v);
          if (/^\/(data|sd)\//.test(v)) A.paths.add(v);
        }
        if (t.type.label === 'template') A.literals.add(String(t.value));
        // localStorage.getItem('k') / sessionStorage.setItem('k', ...) / indexedDB.open('db')
        if (t.type.label === 'name' && /^(localStorage|sessionStorage)$/.test(t.value) && ts[i + 1]?.type.label === '.' &&
            /^(getItem|setItem|removeItem)$/.test(ts[i + 2]?.value) && ts[i + 4]?.type.label === 'string') A.keys.add(String(ts[i + 4].value));
        if (t.type.label === 'name' && t.value === 'indexedDB' && ts[i + 2]?.value === 'open' && ts[i + 4]?.type.label === 'string') A.idb.add(String(ts[i + 4].value));
        // localStorage['k'] / localStorage.k is rare: not scanned
      }
    }
  }
  return areas;
}
const O = scan(OLD), N = scan(NEW);
const allNew = new Set(); for (const a of Object.values(N)) for (const l of a.literals) allNew.add(l);
let n = 0;
for (const [area, a] of Object.entries(O).sort()) {
  const b = N[area];
  const miss = [];
  for (const k of a.keys) if (!allNew.has(k)) miss.push('localStorage ' + k);
  for (const k of a.idb) if (!allNew.has(k)) miss.push('indexedDB ' + k);
  // a path may be written with or without its leading slash, or built from a prefix ('data/anima/akb5/' + name)
  const bare = (s) => s.replace(/^\/+/, '');
  for (const p of a.paths) if (![...allNew].some((l) => bare(l) === bare(p) || (bare(l).length > 5 && bare(p).startsWith(bare(l))) || bare(l).startsWith(bare(p)))) miss.push('path ' + p);
  if (!b) miss.unshift('(area gone)');
  if (miss.length) { n += miss.length; console.log(area + ':\n   ' + miss.join('\n   ')); }
}
console.log('missing:', n);
process.exitCode = n ? 1 : 0;
