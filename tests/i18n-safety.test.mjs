/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Every translated string is checked against its English source, in every language and catalog:
//  • the same HTML tags (a catalog is trusted markup: data-i18n-html and many apps put strings in innerHTML, so a
//    translation must never bring a tag, an attribute or a link the English does not have);
//  • the same {placeholders} (a lost or renamed one shows "{count}" to the user, or drops the number);
//  • no invisible characters (zero-width, bidi overrides, soft hyphen, BOM) and no leftover "__PH0__" tokens.
// Born from a contributed zh catalog made with a public translation memory: it carried other projects' markup
// (<acronym title=…>, <ph x="1"/>, <g id="315">), translator notes, zero-width spaces and mangled placeholders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const json = (p) => JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''));
const TAG = /<[^>]*>/g, PH = /\{(\w+)\}/g;
const INVISIBLE = /[​-‏‪-‮⁠-⁤﻿­]/;
const tags = (s) => (s.match(TAG) || []).sort();
const phs = (s) => [...new Set([...s.matchAll(PH)].map((m) => m[1]))].sort();

// [stem, langs]: shell catalogs (shell/i18n/<ns>.<lang>.json) and app catalogs (apps/<id>/www/i18n.<lang>.json).
function catalogs() {
  const out = [];
  const shellDir = join(ROOT, 'shell', 'i18n');
  const byNs = new Map();
  for (const f of readdirSync(shellDir)) {
    const m = /^([a-z0-9-]+)\.([a-z]{2})\.json$/.exec(f);
    if (m) { if (!byNs.has(m[1])) byNs.set(m[1], []); byNs.get(m[1]).push(m[2]); }
  }
  for (const [ns, langs] of byNs) if (langs.includes('en')) out.push([join(shellDir, ns + '.'), langs.filter((l) => l !== 'en')]);
  for (const id of readdirSync(join(ROOT, 'apps'))) {
    const www = join(ROOT, 'apps', id, 'www');
    if (!existsSync(join(www, 'i18n.en.json'))) continue;
    const langs = readdirSync(www).map((f) => /^i18n\.([a-z]{2})\.json$/.exec(f)).filter(Boolean).map((m) => m[1]).filter((l) => l !== 'en');
    out.push([join(www, 'i18n.'), langs]);
  }
  return out;
}

test('translations carry exactly the markup and placeholders of the English, and nothing invisible', () => {
  const bad = [];
  let checked = 0;
  for (const [stem, langs] of catalogs()) {
    const en = json(stem + 'en.json');
    for (const l of langs) {
      const cat = json(stem + l + '.json');
      for (const [k, v] of Object.entries(cat)) {
        if (k.startsWith('_') || !(k in en)) continue;
        const forms = v && typeof v === 'object' ? Object.entries(v) : [['', v]];
        for (const [form, s] of forms) {
          if (typeof s !== 'string') continue;
          const E = en[k];
          const e = E && typeof E === 'object' ? (E[form] ?? E.other ?? E.one) : E;
          if (typeof e !== 'string') continue;
          checked++;
          const where = `${stem.slice(ROOT.length + 1)}${l}.json ${k}${form ? '.' + form : ''}`;
          if (INVISIBLE.test(s)) bad.push(where + ': invisible character');
          if (/__\s*PH\d+\s*__/i.test(s)) bad.push(where + ': leftover placeholder token');
          if (tags(s).join() !== tags(e).join()) bad.push(where + `: tags ${JSON.stringify(tags(s))} vs English ${JSON.stringify(tags(e))}`);
          // A plural "one" form may write the number out ("1 comando"): only the other forms must keep every placeholder.
          if (form !== 'one' && phs(s).join() !== phs(e).join()) bad.push(where + `: placeholders ${phs(s)} vs English ${phs(e)}`);
        }
      }
    }
  }
  assert.ok(checked > 10000, 'the catalogs were found');
  assert.deepEqual(bad, []);
});
