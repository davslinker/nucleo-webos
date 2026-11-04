/* SPDX-License-Identifier: AGPL-3.0-or-later */
// shell/nucleo-langs.js: the one table of the OS languages, and the helpers that pick among them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE, LANGS, CODES, DEVICE_LANGS, normalize, pick, deviceLang, languageName, localeOf, meta } from '../shell/nucleo-langs.js';
import I18N from '../shell/nucleo-i18n.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('six languages; the device stores the five every firmware knows', () => {
  assert.deepEqual(CODES, ['it', 'en', 'es', 'fr', 'de', 'zh']);
  assert.deepEqual(DEVICE_LANGS, ['it', 'en', 'es', 'fr', 'de']);
  assert.equal(BASE, 'en');
  for (const l of LANGS) {
    assert.match(l.locale, /^[a-z]{2}-[A-Z]{2}$/, l.code);
    assert.ok(l.label && l.name && l.flag && l.dir, l.code);
    assert.ok(Object.isFrozen(l), l.code + ' cannot be changed by a caller');
  }
});

test('pick: the language itself when the table has it, else English, never Italian by accident', () => {
  assert.equal(pick('zh'), 'zh');
  assert.equal(pick('zh', ['it', 'en']), 'en');
  assert.equal(pick('zh-CN'), 'zh');
  assert.equal(pick('ZH'), 'zh');
  assert.equal(pick('xx', ['it', 'en']), 'en');
  assert.equal(pick(null), 'en');
  assert.equal(pick('de', ['it', 'de']), 'de');
  assert.equal(pick('fr', ['it', 'de']), 'it', 'a table without English falls back to its first language');
  assert.equal(normalize(' it '), 'it');
  assert.equal(normalize('pt'), null);
});

test('deviceLang, languageName, localeOf', () => {
  for (const l of DEVICE_LANGS) assert.equal(deviceLang(l), l);
  assert.equal(deviceLang('zh'), 'en');
  assert.equal(languageName('zh'), 'Simplified Chinese');
  assert.equal(languageName('xx'), 'English');
  assert.equal(localeOf('zh'), 'zh-CN');
  assert.equal(localeOf('xx'), 'en-US');
  assert.equal(meta('de').label, 'Deutsch');
});

test('the i18n engine serves the same table (one source)', () => {
  assert.equal(I18N.LANGS, LANGS);
  assert.equal(I18N.DEVICE_LANGS, DEVICE_LANGS);
  assert.equal(I18N.deviceLang('zh'), 'en');
});

test('the core modules that knew the languages read them from nucleo-langs.js', () => {
  for (const f of ['nucleo-i18n.js', 'ai.js', 'appbroker.js', 'shell.js']) {
    const src = readFileSync(join(ROOT, 'shell', f), 'utf8');
    assert.match(src, /from '\.\/nucleo-langs\.js'/, f);
    assert.doesNotMatch(src, /\[\s*'it'\s*,\s*'en'\s*,\s*'es'\s*,\s*'(fr|de)'\s*,\s*'(fr|de)'\s*\]/, f + ': a hand-written language list');
  }
});
