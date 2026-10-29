// SPDX-License-Identifier: AGPL-3.0-or-later
// Choosing a language reaches the OS even when this page already shows it: a page written in Italian
// (<html lang="it">) reads as Italian while the OS has chosen nothing (a new browser, or right after
// Sign out cleared everything). Before the fix, setLang('it') there returned early: nothing was saved,
// the shell was never told, and the OS (and ANIMA) stayed in English.
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
const posted = [];
const attrs = { lang: 'it' };
const root = {
  getAttribute: (k) => attrs[k] ?? null,
  setAttribute: (k, v) => { attrs[k] = String(v); },
  removeAttribute: (k) => { delete attrs[k]; },
};
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};
globalThis.document = {
  documentElement: root, title: '', readyState: 'complete',
  querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
};
const parent = { postMessage: (m) => posted.push(m) };
globalThis.window = globalThis;
globalThis.parent = parent;
globalThis.addEventListener = () => {};
globalThis.location = { pathname: '/apps/configurazione/', origin: 'http://x' };
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });

const { default: I18N } = await import('../shell/nucleo-i18n.js');

test("a page in Italian, nothing chosen yet: picking Italian is saved and the shell is told", async () => {
  assert.equal(I18N.lang, 'it', 'the page reads as Italian (its own <html lang>)');
  assert.equal(store.get('anima.lang'), undefined, 'the OS has chosen nothing');
  await I18N.setLang('it');
  assert.equal(store.get('anima.lang'), 'it', 'saved where the whole OS reads it');
  assert.deepEqual(posted.at(-1), { type: 'set-language', lang: 'it' }, 'the shell is asked to persist it');
});

test('choosing the language the OS already has is a no-op', async () => {
  const n = posted.length;
  await I18N.setLang('it');
  assert.equal(posted.length, n);
});
