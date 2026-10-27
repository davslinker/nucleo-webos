// SPDX-License-Identifier: AGPL-3.0-or-later
// Updating the shell over an OLD one, in the browser that ran it: the new service worker must drop the old
// shell versions it replaces and nothing else. A browser model downloaded through WebLLM ('webllm/model',
// often more than a gigabyte), ANIMA's Forge models and the wallpapers survive every OS update.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'shell', 'sw.js'), 'utf8');

function loadWorker(existing) {
  const store = new Set(existing);
  const handlers = {};
  const self = {
    location: { origin: 'http://device.test' },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [] },
  };
  const caches = {
    keys: async () => [...store],
    delete: async (k) => store.delete(k),
    open: async (k) => { store.add(k); return { add: async () => {}, put: async () => {}, match: async () => undefined, keys: async () => [], delete: async () => true }; },
    has: async (k) => store.has(k),
    match: async () => undefined,
  };
  const ctx = vm.createContext({ self, caches, fetch: async () => new Response(''), Response, Request, URL, Headers, console, setTimeout, clearTimeout, Promise });
  vm.runInContext(SRC, ctx);
  const current = vm.runInContext('CACHE', ctx);
  return { handlers, store, current };
}

async function activate(w) {
  let done;
  w.handlers.activate({ waitUntil: (p) => { done = p; } });
  await done;
}

test('an update drops only the old shell caches', async () => {
  const old = ['nucleo-shell-v128', 'nucleo-shell-v128-apps', 'nucleo-shell-v93', 'webllm/model', 'webllm/config', 'webllm/wasm',
    'anima-forge-models', 'nucleo-wallpaper', 'transformers-cache'];
  const w = loadWorker(old);
  w.store.add(w.current); w.store.add(w.current + '-apps');
  await activate(w);
  assert.deepEqual([...w.store].sort(), [w.current, w.current + '-apps', 'anima-forge-models', 'nucleo-wallpaper',
    'transformers-cache', 'webllm/config', 'webllm/model', 'webllm/wasm'].sort());
});

test('the shell cache name is versioned with the prefix every release used', () => {
  const { current } = loadWorker([]);
  assert.match(current, /^nucleo-shell-v\d+/);
});
