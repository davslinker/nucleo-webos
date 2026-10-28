// SPDX-License-Identifier: AGPL-3.0-or-later
// Every translation value is a string, or a plural object with an "other" form (nucleo-i18n.js resolves it with
// Intl.PluralRules). The merge once wrote three shell plurals as lists of [form, text] pairs: the notification
// digest then showed no count. The Cardputer's own i18n gate found it; this keeps it from coming back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const FORMS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

function catalogs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (!['vendor', 'emulatorjs', 'vosk', 'node_modules'].includes(name)) catalogs(p, out); }
    else if (/^(i18n\.[a-z]{2}|core\.[a-z]{2}|shell\.[a-z]{2})\.json$/.test(name)) out.push(p);
  }
  return out;
}

test('translation values are strings or plural objects with an "other" form', () => {
  const files = [...catalogs(join(ROOT, 'shell', 'i18n')), ...catalogs(join(ROOT, 'apps'))];
  assert.ok(files.length > 100, 'catalogs found: ' + files.length);
  const bad = [];
  for (const f of files) {
    const d = JSON.parse(readFileSync(f, 'utf8'));
    for (const [k, v] of Object.entries(d)) {
      if (k.startsWith('_') || typeof v === 'string') continue;
      const ok = v && typeof v === 'object' && !Array.isArray(v) && typeof v.other === 'string'
        && Object.entries(v).every(([form, text]) => FORMS.has(form) && typeof text === 'string');
      if (!ok) bad.push(f.slice(ROOT.length + 1) + ' ' + k);
    }
  }
  assert.deepEqual(bad, []);
});
