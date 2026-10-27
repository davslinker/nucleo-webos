// SPDX-License-Identifier: AGPL-3.0-or-later
// User state at boot (desktop layout, window session, clipboard): "nothing saved yet" must be told apart from
// "the device did not answer". The first seeds and saves; the second locks the store read-only so a blip can
// never overwrite real state. Every backend's way of saying "nothing yet" must count as nothing yet: the
// Cardputer firmware answers 200 "{}", the Handheld's server.py and the browser edition answer 404 — which
// used to lock a fresh Handheld read-only for good (nothing seeded, nothing ever saved).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFetchJSON, makeLoadState } from '../shell/boot-fetch.js';

function loader(reply) {
  const fetch = async () => { if (reply instanceof Error) throw reply; return reply; };
  const fetchJSON = makeFetchJSON({ fetch, sleep: async () => {} });
  return makeLoadState(fetchJSON);
}
const res = (status, body) => new Response(body, { status, headers: { 'content-type': 'application/json' } });

test('saved state is found', async () => {
  assert.deepEqual(await loader(res(200, '{"a":1}'))('/system/config/ui-state.json'), { state: 'found', data: { a: 1 } });
});

test('nothing saved yet: the firmware\'s 200 "{}" and the other backends\' 404 mean the same', async () => {
  assert.equal((await loader(res(200, '{}'))('/x')).state, 'absent');
  assert.equal((await loader(res(404, '{"ok":false,"error":"not_found"}'))('/x')).state, 'absent');
});

test('not paired, busy or unreachable: never "absent" (no write may follow)', async () => {
  for (const r of [res(401, '{}'), res(403, '{}'), res(503, ''), new TypeError('Failed to fetch')]) {
    assert.equal((await loader(r)('/x', { tries: 2 })).state, 'unreachable', String(r.status || r));
  }
});

test('a corrupt file is replaceable, not a reason to lock the store', async () => {
  assert.equal((await loader(res(200, 'not json'))('/x')).state, 'absent');
});
