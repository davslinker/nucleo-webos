/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Code hygiene ratchet: the signals that make a codebase read as careless, counted per file.
//
//   node tools/hygiene.mjs            report the counts, worst files first
//   node tools/hygiene.mjs --update   lower tests/hygiene-baseline.json to today's counts (never raises them)
//
// tests/hygiene.test.mjs fails when a file goes ABOVE its baseline or a new file has any: every change may only
// make things cleaner. What is counted:
//   history  a comment that narrates instead of explaining: "used to", "no longer", "previously", "NB:", "⚠",
//            a version tag (v93) or a date. History belongs in commit messages and docs/shell-cache-log.md.
//   emoji    pictographs in code or in the shell's string catalogs. Icons are SVG; text is text.
//   italian  a comment written in Italian: code and comments are in English (CONTRIBUTING.md).
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BASELINE = join(ROOT, 'tests', 'hygiene-baseline.json');
// Third-party code, tests, and an app's files outside www/ (development material that never ships), and the apps this
// sweep must not open.
const SKIP = /(^|\/)(vendor|emulatorjs|vosk|node_modules|models|test|tests|wasm)(\/|$)|^apps\/passkeys(\/|$)|^apps\/[^/]+\/(?!www(\/|$))/;

const HISTORY = /\b(used to|no longer|previously|anymore|was once)\b|\bNB:|⚠|\bv\d{2,3}\b(?![.\d])|\b\d{1,2}\/\d{1,2}\/20\d\d\b|\b20\d\d-\d\d-\d\d\b/i;
const EMOJI = /\p{Extended_Pictographic}/u;
const IT = new Set(['il', 'lo', 'gli', 'che', 'non', 'per', 'con', 'una', 'del', 'della', 'delle', 'nel', 'nella', 'sono',
  'questo', 'questa', 'quando', 'perché', 'perche', 'anche', 'solo', 'già', 'più', 'come', 'dalla', 'alla', 'sul', 'sulla',
  'ogni', 'deve', 'viene', 'altrimenti', 'invece', 'quindi', 'cosa', 'ancora', 'essere', 'stato', 'fatto', 'qui']);
const EN = new Set(['the', 'and', 'is', 'of', 'to', 'it', 'that', 'this', 'with', 'for', 'when', 'not', 'are', 'be', 'an']);

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative(ROOT, full).split(sep).join('/');
    if (SKIP.test(rel)) continue;
    if (statSync(full).isDirectory()) yield* files(full);
    else if (/\.(m?js|html|css)$/.test(name) || /^shell\/i18n\/.*\.json$/.test(rel)) yield [full, rel];
  }
}

const LINE_COMMENT = /(^|[^:'"`\\])\/\/(?![^'"`]*['"`])/;

// [comment text, code text] for each line; good enough for counting (strings that contain // are rare here).
export function split(text, json) {
  const out = [];
  let inBlock = false;
  for (const line of text.split('\n')) {
    if (json) { out.push(['', line]); continue; }
    let code = '', com = '', l = line;
    if (inBlock) {
      const e = l.indexOf('*/');
      if (e < 0) { out.push([l, '']); continue; }
      com += l.slice(0, e); l = l.slice(e + 2); inBlock = false;
    }
    const html = l.match(/<!--(.*?)(-->|$)/);
    if (html) { com += html[1]; l = l.replace(/<!--.*?(-->|$)/, ''); }
    // A "/*" after a "//" on the same line is text of the line comment and opens nothing.
    const b = l.indexOf('/*'), lc = l.search(LINE_COMMENT);
    if (b >= 0 && !(lc >= 0 && lc < b) && !/['"`][^'"`]*\/\*/.test(l.slice(0, b + 2))) {
      const e = l.indexOf('*/', b + 2);
      com += e >= 0 ? l.slice(b + 2, e) : l.slice(b + 2);
      if (e < 0) inBlock = true;
      l = l.slice(0, b) + (e >= 0 ? l.slice(e + 2) : '');
    }
    const c = l.search(LINE_COMMENT);
    if (c >= 0) { com += l.slice(c); l = l.slice(0, c); }
    code = l;
    out.push([com, code]);
  }
  return out;
}

function italian(comment) {
  const words = comment.toLowerCase().match(/[a-zàèéìòù']+/g) || [];
  let it = 0, en = 0;
  for (const w of words) { if (IT.has(w)) it++; if (EN.has(w)) en++; }
  return it >= 3 && it > en * 2;
}

export function count() {
  const out = {};
  for (const top of ['shell', 'apps']) {
    for (const [full, rel] of files(join(ROOT, top))) {
      const c = { history: 0, emoji: 0, italian: 0 };
      for (const [com, code] of split(readFileSync(full, 'utf8'), rel.endsWith('.json'))) {
        if (com && HISTORY.test(com)) c.history++;
        if (EMOJI.test(code)) c.emoji++;
        if (com && italian(com)) c.italian++;
      }
      if (c.history || c.emoji || c.italian) out[rel] = c;
    }
  }
  return out;
}

export function readBaseline() {
  return existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')).files : {};
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const now = count();
  if (process.argv.includes('--update')) {
    const base = readBaseline();
    const next = {};
    for (const [f, c] of Object.entries(now)) {
      const b = base[f] || (existsSync(BASELINE) ? { history: 0, emoji: 0, italian: 0 } : c);
      const n = { history: Math.min(c.history, b.history), emoji: Math.min(c.emoji, b.emoji), italian: Math.min(c.italian, b.italian) };
      if (n.history || n.emoji || n.italian) next[f] = n;
    }
    writeFileSync(BASELINE, JSON.stringify({ _doc: 'GENERATED by tools/hygiene.mjs --update: the most each file may have. Only goes down.', files: next }, null, 1) + '\n');
  }
  const total = { history: 0, emoji: 0, italian: 0 };
  const rows = Object.entries(now).map(([f, c]) => { for (const k in total) total[k] += c[k]; return [f, c]; })
    .sort((a, b) => (b[1].history + b[1].emoji + b[1].italian) - (a[1].history + a[1].emoji + a[1].italian));
  for (const [f, c] of rows.slice(0, 25)) console.log(`${String(c.history).padStart(4)} ${String(c.emoji).padStart(4)} ${String(c.italian).padStart(4)}  ${f}`);
  console.log(`total: history ${total.history}, emoji ${total.emoji}, italian ${total.italian} in ${rows.length} files`);
}
