// SPDX-License-Identifier: AGPL-3.0-or-later
// The shared web OS runs on every edition, so what the user reads says "the device" (il dispositivo, el
// dispositivo, l'appareil, das Gerät), never one edition's product name: a Handheld user was told about "the
// Cardputer" and ANIMA described a 512 KB ESP32 to a model running on a console. Comments, code values and
// the user's own words recognised by ANIMA are not text shown to the user and are not checked.
//
// The same goes for one edition's hardware stack, the words tools/gen_help.py (ONE_DEVICE) already keeps out
// of the man pages: ESP-NOW, ESP-IDF, lwIP, a battery's "120 mAh". "chip" is left out: in the UI it is also a
// button shape (the AI provider chips, the spreadsheet's chips) and CSS class names say it everywhere.
//
// Allowed: a FORMAT named after the Cardputer's screen (Video Studio's "Cardputer 240×135" target), which
// is a target, not "this device".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const acorn = await import(pathToFileURL(path.join(ROOT, 'apps/code-runner/www/vendor/acorn.mjs')).href);
const SKIP_DIRS = new Set(['vendor', 'emulatorjs', 'vosk', 'node_modules', 'tests', 'tools']);
const EDITION = /\bCardputer\b/;
const HARDWARE = /\besp-?now\b|\besp-?idf\b|\blwip\b|\b\d+\s?mAh\b/i;
const NAME = { test: (s) => EDITION.test(s) || HARDWARE.test(s) };
const ALLOWED = /240×135|320×240/;

function files(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) files(p, out); } else out.push(p);
  }
  return out;
}

function jsStrings(src) {
  for (const sourceType of ['module', 'script']) {
    try {
      return [...acorn.tokenizer(src, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true })]
        .filter((t) => t.type.label === 'string' || t.type.label === 'template').map((t) => String(t.value ?? src.slice(t.start, t.end)));
    } catch { /* try the other source type */ }
  }
  throw new Error('does not parse');
}

function shownText(file) {
  const src = fs.readFileSync(file, 'utf8');
  if (!NAME.test(src)) return [];
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (file.endsWith('.json')) {
    // i18n catalogs and app descriptions: every string value (keys are identifiers)
    if (!/\.(it|en|es|fr|de|zh)\.json$|manifest\.json$|app-catalog\.json$/.test(file)) return [];
    const out = [];
    const walk = (o) => { if (typeof o === 'string') out.push(o); else if (o && typeof o === 'object') for (const v of Object.values(o)) walk(v); };
    walk(JSON.parse(src));
    return out.map((s) => [rel, s]);
  }
  if (/\.m?js$/.test(file)) return jsStrings(src).map((s) => [rel, s]);
  if (file.endsWith('.html')) {
    const out = [];
    let markup = src.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (m, attrs, body) => {
      if (!/\bsrc=/.test(attrs) && !/type=["']?(application\/json|importmap)/i.test(attrs)) for (const s of jsStrings(body)) out.push([rel, s]);
      return ' ';
    });
    markup = markup.replace(/<!--[\s\S]*?-->|<style\b[\s\S]*?<\/style>/gi, ' ');
    // text nodes and attribute values (data-i18n keys such as saveToCardputer are identifiers: no word boundary)
    for (const m of markup.matchAll(/>([^<]+)</g)) out.push([rel, m[1]]);
    for (const m of markup.matchAll(/="([^"]*)"/g)) out.push([rel, m[1]]);
    return out;
  }
  return [];
}

test('user-visible text says "the device", not an edition name or its hardware', () => {
  const bad = [];
  for (const top of ['shell', 'apps']) {
    for (const f of files(path.join(ROOT, top))) {
      for (const [rel, s] of shownText(f)) if (NAME.test(s) && !ALLOWED.test(s)) bad.push(`${rel}: ${s.slice(0, 120)}`);
    }
  }
  assert.deepEqual(bad, []);
});
