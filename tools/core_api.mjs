/* SPDX-License-Identifier: AGPL-3.0-or-later */
// tools/core_api.mjs — the core's public API, measured, against contract/core-api.json (docs/versions.md).
//
//   node tools/core_api.mjs              print what the core exports now
//   node tools/core_api.mjs --check      exit 1 if something was removed, or added without a new level
//   node tools/core_api.mjs --add-level  record what was added as the next level (then raise CORE in nucleo-version.js)
//
// The surface is what an app can reach: each core module's named exports and the members of its default instance.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
export const MODULES = ['nucleo-fs', 'nucleo-shell', 'nucleo-i18n', 'nucleo-langs', 'nucleo-caps', 'nucleo-menu', 'nucleo-zip', 'nucleo-pack',
  'nucleo-user', 'nucleo-archive', 'nucleo-version', 'nucleo-myapps'];
const REGISTRY = join(ROOT, 'contract', 'core-api.json');

// Fakes just good enough for the modules that build their default instance from a window.
function fakeWindow() {
  const loc = { search: '', origin: 'http://device', pathname: '/' };
  const w = { addEventListener() {}, removeEventListener() {}, top: null, parent: null, location: loc };
  const doc = { documentElement: { dataset: {} }, addEventListener() {}, body: { appendChild() {} }, adoptedStyleSheets: [],
    createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, addEventListener() {}, appendChild() {}, setAttribute() {} }) };
  return { w, loc, doc };
}

export async function surface(root = ROOT) {
  const out = {};
  for (const m of MODULES) {
    const x = await import(pathToFileURL(join(root, 'shell', m + '.js')));
    let d = x.default;
    const { w, loc, doc } = fakeWindow();
    if (m === 'nucleo-shell') d = x.createOs({ window: w, location: loc, document: doc, setTimeout, fetch: async () => new Response('{}') });
    if (m === 'nucleo-menu') d = x.createMenu(doc);
    out[m] = [...Object.keys(x).filter((k) => k !== 'default'), ...(d && typeof d === 'object' ? Object.keys(d).map((k) => 'default.' + k) : [])].sort();
  }
  return out;
}

export function readRegistry() { return JSON.parse(readFileSync(REGISTRY, 'utf8')); }

// Everything the registry promises, level by level: { module: Set(names) }
export function promised(reg) {
  const all = {};
  for (const lvl of Object.keys(reg.levels).sort((a, b) => a - b)) {
    for (const [m, names] of Object.entries(reg.levels[lvl].adds)) for (const n of names) (all[m] ||= new Set()).add(n);
  }
  return all;
}

export function compare(now, reg) {
  const want = promised(reg);
  const removed = [], added = [];
  for (const [m, names] of Object.entries(want)) for (const n of names) if (!(now[m] || []).includes(n)) removed.push(m + ': ' + n);
  for (const [m, names] of Object.entries(now)) for (const n of names) if (!(want[m] && want[m].has(n))) added.push(m + ': ' + n);
  return { removed, added, top: Math.max(...Object.keys(reg.levels).map(Number)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const now = await surface();
  const arg = process.argv[2];
  if (!arg) { console.log(JSON.stringify(now, null, 1)); process.exit(0); }
  const reg = readRegistry();
  const { removed, added, top } = compare(now, reg);
  if (arg === '--add-level') {
    if (removed.length) { console.error('removed from the core (never allowed):\n  ' + removed.join('\n  ')); process.exit(1); }
    if (!added.length) { console.log('nothing new: level stays ' + top); process.exit(0); }
    const adds = {};
    for (const a of added) { const [m, n] = a.split(': '); (adds[m] ||= []).push(n); }
    reg.levels[String(top + 1)] = { date: new Date().toISOString().slice(0, 10), what: 'describe what this level adds', adds };
    writeFileSync(REGISTRY, JSON.stringify(reg, null, 1) + '\n');
    console.log(`level ${top + 1} recorded; now set CORE = ${top + 1} in shell/nucleo-version.js and describe it`);
    process.exit(0);
  }
  if (arg === '--check') {
    const { CORE } = await import(pathToFileURL(join(ROOT, 'shell', 'nucleo-version.js')));
    const bad = [];
    if (removed.length) bad.push('removed from the core (the core only grows):\n  ' + removed.join('\n  '));
    if (added.length) bad.push('new in the core without a level (node tools/core_api.mjs --add-level):\n  ' + added.join('\n  '));
    if (CORE !== top) bad.push(`CORE is ${CORE} in shell/nucleo-version.js, the registry's top level is ${top}`);
    if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
    console.log(`core API: level ${top}, ${Object.values(now).flat().length} names, nothing removed`);
  }
}
