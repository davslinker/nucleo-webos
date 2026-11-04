// SPDX-License-Identifier: AGPL-3.0-or-later
// A display language the device cannot store (zh) lives in the browser over the device's English. Every firmware
// released so far turns an unknown code into 'en' and tells every browser "en" (system.language): without the
// overlay, choosing Chinese would undo itself a second later, and settings.json would say 'en' at the next start.
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};
const attrs = {};
globalThis.document = {
  documentElement: { getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = String(v); }, removeAttribute: (k) => { delete attrs[k]; } },
  title: '', readyState: 'complete', querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
};
globalThis.window = globalThis;
globalThis.parent = { postMessage() {} };
globalThis.addEventListener = () => {};
globalThis.location = { pathname: '/', origin: 'http://x' };
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });

const { default: I18N, DEVICE_LANGS } = await import('../shell/nucleo-i18n.js');

test('the device languages are the five every firmware stores; zh is listed for display only', () => {
  assert.deepEqual(DEVICE_LANGS, ['it', 'en', 'es', 'fr', 'de']);
  assert.ok(I18N.LANGS.some((l) => l.code === 'zh' && l.locale === 'zh-CN'));
  for (const l of DEVICE_LANGS) assert.equal(I18N.deviceLang(l), l);
  assert.equal(I18N.deviceLang('zh'), 'en', 'the device is told English');
  assert.equal(I18N.deviceLang('xx'), 'en');
});

test("choosing zh survives the device's 'en' echo and the next start", async () => {
  await I18N.setLang('it');
  await I18N.setLang('zh');
  assert.equal(I18N.lang, 'zh');
  assert.equal(I18N.fromDevice('en'), 'zh', "the device answering 'en' (it stored deviceLang('zh')) keeps Chinese");
  assert.equal(I18N.fromDevice('EN'), 'zh');
});

test('another language from the device is a real change: it wins and the overlay goes', async () => {
  assert.equal(I18N.fromDevice('it'), 'it', 'someone chose Italian on the device or in another browser');
  await I18N.setLang(I18N.fromDevice('it'));
  assert.equal(I18N.lang, 'it');
  assert.equal(I18N.fromDevice('en'), 'en', 'no overlay left: English from the device is English');
  assert.equal(store.get('nucleo.lang.overlay'), undefined);
});

test('a damaged or foreign overlay is ignored', () => {
  for (const bad of ['{', '{"lang":"zh","over":"xx"}', '{"lang":"it","over":"en"}', '{"lang":"xx","over":"en"}']) {
    store.set('nucleo.lang.overlay', bad);
    assert.equal(I18N.fromDevice('en'), 'en', bad);
  }
  assert.equal(I18N.fromDevice(''), null);
  assert.equal(I18N.fromDevice('xx'), null);
});
