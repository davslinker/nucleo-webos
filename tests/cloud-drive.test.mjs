/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Who serves /r2: the core's own archive, or the device itself (mode "device", the Web edition's service worker).
// Two archives in one origin would be two writers of one index: one of them would lose the other's changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCloudDrive } from '../shell/cloud-drive.js';

function setup({ caps = ['cloud.archive'], status = async () => ({ configured: true, mode: 'relay' }) } = {}) {
  const calls = { status: 0, load: 0 };
  const drive = { name: 'core archive' };
  const cloudDrive = createCloudDrive({
    has: async (c) => caps.includes(c),
    status: async () => { calls.status++; return status(); },
    load: () => { calls.load++; return drive; },
  });
  return { cloudDrive, calls, drive };
}

test('a device whose archive works through its own /api/fs keeps /r2: the core mounts nothing', async () => {
  const { cloudDrive, calls } = setup({ status: async () => ({ configured: true, mode: 'device' }) });
  assert.equal(await cloudDrive('/r2'), null);
  assert.equal(await cloudDrive('/r2/a/b.txt'), null);
  assert.equal(calls.load, 0);
  assert.equal(calls.status, 1, 'asked once');
});

test('relay and sign devices, and a bucket not set up yet, get the core archive', async () => {
  for (const status of [async () => ({ mode: 'relay' }), async () => ({ mode: 'sign' }), async () => ({})]) {
    const { cloudDrive, drive } = setup({ status });
    assert.equal(await cloudDrive('/r2/x'), drive);
  }
});

test('only /r2 paths, only where the device has cloud.archive', async () => {
  const { cloudDrive, calls } = setup();
  assert.equal(await cloudDrive('/data/r2'), null);
  assert.equal(await cloudDrive('/r2x'), null);
  assert.equal(calls.status, 0);
  const none = setup({ caps: [] });
  assert.equal(await none.cloudDrive('/r2'), null);
  assert.equal(none.calls.status, 0);
});

test('an unreachable status is asked again; the core archive answers meanwhile (its own offline reason)', async () => {
  let fail = true;
  const { cloudDrive, calls, drive } = setup({ status: async () => { if (fail) throw new Error('offline'); return { mode: 'device' }; } });
  assert.equal(await cloudDrive('/r2'), drive);
  fail = false;
  assert.equal(await cloudDrive('/r2'), null, 'the device answered: its own /r2 from now on');
  assert.equal(calls.status, 2);
});
