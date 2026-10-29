// SPDX-License-Identifier: AGPL-3.0-or-later
// One category vocabulary: every store word lands in a Start category, the person's choice wins, and every
// category has its name in the five languages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CATEGORY_IDS, normalize, categoryOf, categoryKey } from '../shell/app-categories.js';

const rd = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));

test('every word of the web apps channel maps to a Start category', () => {
  // ../nucleoos-webapps-store/schemas/store.schema.json: games tools media office learn network security system
  const store = { games: 'games', tools: 'tools', media: 'media', office: 'productivity', learn: 'learn',
    network: 'connectivity', security: 'security', system: 'system' };
  for (const [w, c] of Object.entries(store)) assert.equal(normalize(w), c, w);
  assert.equal(normalize('  Office '), 'productivity', 'case and spaces do not matter');
  assert.equal(normalize('nonsense'), '');
});

test('the built-in catalog only uses canonical categories', () => {
  const cat = rd('../shell/app-catalog.json');
  for (const [id, v] of Object.entries(cat.apps)) {
    if (v && v.category) assert.ok(CATEGORY_IDS.includes(v.category), id + ': ' + v.category);
  }
});

test('which category wins: the person, the app, the store, the catalog, then other', () => {
  const a = { id: 'pdf-editor', category: 'office', store_category: 'tools' };
  assert.equal(categoryOf(a), 'productivity', "the app's own category, normalized");
  assert.equal(categoryOf({ id: 'x', store_category: 'network' }), 'connectivity', "the store's when the app names none");
  assert.equal(categoryOf({ id: 'calc' }, { catalog: { calc: 'tools' } }), 'tools');
  assert.equal(categoryOf({ id: 'y' }), 'other');
  assert.equal(categoryOf(a, { overrides: { 'pdf-editor': 'learn' } }), 'learn', "the person's choice first");
  assert.equal(categoryOf(a, { overrides: { 'pdf-editor': 'bogus' } }), 'productivity', 'an unknown choice is ignored');
});

test('every category is named in the five languages', () => {
  for (const lang of ['it', 'en', 'es', 'fr', 'de']) {
    const s = rd(`../shell/i18n/shell.${lang}.json`);
    for (const id of CATEGORY_IDS) assert.ok(s[categoryKey(id)], `${lang}: ${categoryKey(id)}`);
    assert.ok(s.start_cat_all, lang + ': start_cat_all');
  }
});
