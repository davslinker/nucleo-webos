/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Words that live in code, not in a catalog, are in every OS language too. Two shapes are checked in every shell and
// app source file:
//   { it: '…', en: '…', es: '…', fr: '…', de: '…' }      one string per language (labels, error texts)
//   { es: { … }, fr: { … }, de: { … } }                   one table per language (overlays keyed by the English)
// Each must also carry zh (docs/languages.md). A table that is a GRAMMAR (what an offline parser understands, or the
// sentences sent to the device in a language it speaks) is not a translation: those files are listed below, each
// with the reason, and the module keeps its logic language apart from the language of its words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const SKIP = /(^|\/)(vendor|emulatorjs|vosk|node_modules|models|wasm)(\/|$)|\.min\.js$/;

// Grammars and device-language tables: no zh on purpose.
export const GRAMMARS = {
  'apps/anima/www/local/cascade.js': 'the offline engine: what it parses and answers, in the languages it was written for',
  'apps/anima/www/local/weather.js': 'the weather question parser and its answers, read in the language of the question',
  'apps/anima/www/local/nlmath.js': 'the arithmetic phrase parser',
  'apps/anima/www/local/game-kb.js': 'the game-library question grammar',
  'apps/anima/www/local/console-i18n.js': "ANIMA's console replies, in ANIMA's logic language (English for zh)",
  'apps/paint/www/nlcommand.js': "Paint's command-bar grammar",
  'apps/miei-fatti/www/index.html': "the sentences taught to the device's ANIMA (LEAD/COPW), in a device language",
  'shell/nucleo-myapps.js': 'what a request to make an app looks like, and the strings of the apps it writes (device languages)',
};

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name), rel = relative(ROOT, p).split(sep).join('/');
    if (SKIP.test(rel)) continue;
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(js|mjs|html)$/.test(name)) yield rel;
  }
}

// The object literal around position i: [start, end] of its braces, skipping strings and comments.
function enclosing(src, i) {
  let d = 0;
  for (let j = i; j >= 0; j--) {
    const c = src[j];
    if (c === '}') d++;
    else if (c === '{') { if (d === 0) return [j, close(src, j)]; d--; }
  }
  return null;
}
function close(src, start) {
  let d = 0, q = null;
  for (let j = start; j < src.length; j++) {
    const c = src[j];
    if (q) { if (c === '\\') { j++; continue; } if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; continue; }
    if (c === '/' && src[j + 1] === '/') { j = src.indexOf('\n', j); if (j < 0) return src.length; continue; }
    if (c === '{') d++; else if (c === '}' && --d === 0) return j;
  }
  return src.length;
}
// Keys at the first level of the object src[s..e].
function topKeys(src, s, e) {
  const keys = new Set();
  let d = 0, q = null;
  for (let j = s + 1; j < e; j++) {
    const c = src[j];
    if (q) { if (c === '\\') { j++; continue; } if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; continue; }
    if (c === '{' || c === '[' || c === '(') { d++; continue; }
    if (c === '}' || c === ']' || c === ')') { d--; continue; }
    if (d === 0) {
      const m = /^[\s,{]*['"]?([A-Za-z]{2})['"]?\s*:/.exec(src.slice(j, j + 12));
      if (m && (j === s + 1 || /[\s,{]/.test(src[j - 1]) || /[\s,]/.test(c))) keys.add(m[1]);
    }
  }
  return keys;
}

test('every five-language table in code carries zh too (grammars excepted)', () => {
  const bad = [];
  let tables = 0;
  for (const rel of [...files(join(ROOT, 'shell')), ...files(join(ROOT, 'apps'))]) {
    if (GRAMMARS[rel]) continue;
    const src = readFileSync(join(ROOT, rel), 'utf8');
    const seen = new Set();
    for (const m of src.matchAll(/(?<![\w$.])['"]?de['"]?\s*:\s*(['"`{])/g)) {
      const box = enclosing(src, m.index);
      if (!box || seen.has(box[0])) continue;
      seen.add(box[0]);
      const keys = topKeys(src, box[0], box[1]);
      if (!(keys.has('es') && keys.has('fr') && keys.has('de'))) continue;   // not a language table
      tables++;
      if (keys.has('zh')) continue;
      // `const T = { es: {…}, … }; … T.zh = {…}`: the sixth table attached after the literal.
      const name = /([A-Za-z_$][\w$]*)\s*=\s*$/.exec(src.slice(Math.max(0, box[0] - 80), box[0]));
      if (name && new RegExp('\\b' + name[1].replace(/\$/g, '\\$') + '\\.zh\\s*=').test(src)) continue;
      bad.push(`${rel}:${src.slice(0, box[0]).split('\n').length}`);
    }
  }
  assert.ok(tables > 100, 'the language tables were found (' + tables + ')');
  assert.deepEqual(bad, [], 'add zh to these tables (or, if one is a grammar, list its file in GRAMMARS with the reason)');
});

test('every grammar listed still exists and still has five-language tables', () => {
  for (const rel of Object.keys(GRAMMARS)) {
    const src = readFileSync(join(ROOT, rel), 'utf8');
    assert.match(src, /\bde['"]?\s*:/, rel + ': no language table left — drop it from GRAMMARS');
  }
});
