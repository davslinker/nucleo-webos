/* SPDX-License-Identifier: AGPL-3.0-or-later */
// shell/nucleo-user.js: the same "who is this?" on every edition, and a browser shared by several people.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUser, LAST, STASH, OWNER } from '../shell/nucleo-user.js';

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => m.clear(),
    dump: () => Object.fromEntries(m),
  };
}
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
function fakeCaches() {
  const deleted = [];
  return { deleted, delete: async (n) => { deleted.push(n); return true; } };
}

test('a device without accounts (any edition, any firmware): the implicit owner', async () => {
  for (const st of [{ paired: true, auth: 'open' }, { paired: true, required: true }, null]) {
    const u = createUser({ fetchFn: async () => (st ? json(200, st) : json(404, {})), storage: memStorage(), session: memStorage() });
    assert.deepEqual(await u.current(), { id: 'owner', name: '', role: 'admin', multi: false });
  }
  const offline = createUser({ fetchFn: async () => { throw new Error('down'); }, storage: memStorage(), session: memStorage() });
  assert.equal((await offline.current()).id, 'owner');
});

test('accounts on: the signed-in person, or null', async () => {
  let st = { multi: true, paired: true, user: { id: 'u2', name: 'Anna', role: 'user' } };
  const u = createUser({ fetchFn: async () => json(200, st), storage: memStorage(), session: memStorage() });
  const seen = [];
  u.onChange((me) => seen.push(me && me.id));
  assert.equal((await u.current()).id, 'u2');
  st = { multi: true, paired: false };
  assert.equal(await u.current(), null);
  assert.deepEqual(seen, [null]);
});

test('switching person swaps every key except the browser facts, and back again', async () => {
  const storage = memStorage({ 'nucleo.files.recent': 'A-docs', 'groq.key': 'A-secret', 'nucleo.onboarded': '1',
    'nucleopad.cid': 'browser-1', 'anima.useWebGPU': '1' });
  const session = memStorage({ 'copilot.draft': 'A typing' });
  const cachesApi = fakeCaches();
  const u = createUser({ fetchFn: async () => json(200, {}), storage, session, cachesApi });

  assert.equal(await u.switchTo(OWNER), false, 'state from before accounts belongs to the owner: nothing to do');
  assert.equal(await u.switchTo('u2'), true);
  const b = storage.dump();
  for (const k of ['nucleo.files.recent', 'groq.key', 'nucleo.onboarded']) assert.equal(b[k], undefined, k + ' must not reach u2');
  assert.equal(b['nucleopad.cid'], 'browser-1');
  assert.equal(b['anima.useWebGPU'], '1');
  assert.equal(b[STASH + 'u1:groq.key'], 'A-secret');
  assert.equal(b[LAST], 'u2');
  assert.equal(session.length, 0, 'sessionStorage emptied');
  assert.deepEqual(cachesApi.deleted, ['nucleo-wallpaper'], 'pictures of the previous person dropped');

  storage.setItem('groq.key', 'B-secret');
  assert.equal(await u.switchTo('u1'), true);
  const a = storage.dump();
  assert.equal(a['groq.key'], 'A-secret');
  assert.equal(a['nucleo.files.recent'], 'A-docs');
  assert.equal(a[STASH + 'u2:groq.key'], 'B-secret');
  assert.equal(a[STASH + 'u1:groq.key'], undefined, 'restored keys leave the stash');
  assert.equal(await u.switchTo('u1'), false, 'same person: no reload');
});

test('a full storage never lets a value through to the next person', async () => {
  const storage = memStorage({ 'groq.key': 'A-secret', [LAST]: 'u1' });
  const plainSet = storage.setItem;
  storage.setItem = (k, v) => { if (k.startsWith(STASH)) throw new Error('QuotaExceeded'); plainSet(k, v); };
  const u = createUser({ fetchFn: async () => json(200, {}), storage, session: memStorage(), cachesApi: null });
  assert.equal(await u.switchTo('u2'), true);
  assert.equal(storage.getItem('groq.key'), null);
});

test('sign-in, sign-out, password change speak the contract', async () => {
  const calls = [];
  const answers = {
    '/api/auth/login': json(401, { ok: false, error: 'bad_credentials' }),
    '/api/auth/logout': json(200, { ok: true }),
    '/api/auth/password': json(400, { ok: false, error: 'weak_password' }),
  };
  const cachesApi = fakeCaches();
  const session = memStorage({ x: '1' });
  const u = createUser({ fetchFn: async (p, o) => { calls.push([p, o && o.method, o && o.body]); return answers[p]; }, storage: memStorage(), session, cachesApi });
  assert.deepEqual(await u.signIn('Anna', 'pw', true), { ok: false, error: 'bad_credentials', status: 401, retry_after: undefined });
  assert.deepEqual(JSON.parse(calls[0][2]), { user: 'Anna', password: 'pw', remember: true });
  assert.equal((await u.signOut()).ok, true);
  assert.equal(session.length, 0);
  assert.deepEqual(cachesApi.deleted, ['nucleo-wallpaper']);
  assert.equal((await u.changePassword('a', 'b')).error, 'weak_password');
  const off = createUser({ fetchFn: async () => { throw new Error('down'); }, storage: memStorage(), session: memStorage() });
  assert.equal((await off.signIn('a', 'b')).error, 'offline');
  const old = createUser({ fetchFn: async () => json(404, {}), storage: memStorage(), session: memStorage() });
  assert.equal((await old.signIn('a', 'b')).error, 'unsupported', 'a device without accounts says so');
});
