// SPDX-License-Identifier: AGPL-3.0-or-later
// Which apps of the registry get the shell's origin (appbroker.js registryTrust): only the OS's own. A web app a device's
// own store installed was written into the registry without an author (Cardputer up to 0.8.10) and must never be
// trusted: it would get the shell's cookie, /api and the key vault.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registryTrust } from '../shell/appbroker.js';

const BUILTIN = new Set(['settings', 'file-commander']);

test('an entry of the OS: trusted', () => {
  assert.equal(registryTrust('settings', { id: 'settings', path: '/apps/settings' }, BUILTIN), 'trusted');
});

test('an entry with an author: sandboxed, whatever its id', () => {
  assert.equal(registryTrust('settings', { id: 'settings', created_by: 'agent' }, BUILTIN), 'sandbox');
  assert.equal(registryTrust('writer', { id: 'writer', created_by: 'store' }, BUILTIN), 'sandbox');
});

test('no author, but the OS never shipped it (a device store install): sandboxed', () => {
  assert.equal(registryTrust('writer', { id: 'writer', path: '/apps/writer' }, BUILTIN), 'sandbox');
});

test('shipped list unreadable: the registry alone decides, as before', () => {
  assert.equal(registryTrust('writer', { id: 'writer' }, null), 'trusted');
  assert.equal(registryTrust('writer', { id: 'writer', created_by: 'store' }, null), 'sandbox');
});

test('no entry: never trusted by this rule', () => {
  assert.equal(registryTrust('x', null, BUILTIN), 'sandbox');
});
