/* SPDX-License-Identifier: AGPL-3.0-or-later */
// shell/nucleo-shell.js in a fake page: what it sends the shell, and how the shell's answers come back.
// The page is an app window (its top is the shell, same origin); one test runs it as a page nested inside an app.
import { test } from 'node:test';
import assert from 'node:assert/strict';

function page({ nested = false, search = '' } = {}) {
  const sent = [];
  const handlers = [];
  const origin = 'http://device';
  const shell = { location: { origin }, postMessage: (msg, target) => sent.push({ msg, target }) };
  const appWindow = nested ? { location: { origin } } : shell;
  const root = { dataset: { theme: 'light' }, style: {} };
  globalThis.window = { top: shell, parent: appWindow, addEventListener: (t, fn) => { if (t === 'message') handlers.push(fn); } };
  globalThis.location = { origin, search, href: origin + '/apps/x/' };
  globalThis.document = { documentElement: root, title: '' };
  globalThis.getComputedStyle = () => ({ getPropertyValue: (k) => ({ '--os-accent': ' #ff8800', '--os-font-size': '16px' }[k] || '') });
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  globalThis.matchMedia = () => ({ matches: false });
  const deliver = (data, source = shell) => handlers.forEach((fn) => fn({ data, source }));
  return { sent, deliver, shell, appWindow, root };
}
async function load(opts) {
  const p = page(opts);
  const mod = await import('../shell/nucleo-shell.js?' + Math.random());
  return { ...p, os: mod.default };
}

test('openApp builds and encodes the query once; open-file, title and close are the shell\'s own messages', async () => {
  const { os, sent } = await load();
  assert.equal(os.inShell, true);
  os.openApp('mail', { to: 'Ada Rossi & co', subject: null }, { reload: true });
  os.openFile('/data/Documents/a.pdf');
  os.setTitle('Doc');
  os.close();
  assert.deepEqual(sent.map((s) => s.msg), [
    { type: 'open-app', id: 'mail', query: 'to=Ada+Rossi+%26+co', reload: true },
    { type: 'open-file', path: '/data/Documents/a.pdf' },
    { type: 'set-window-title', title: 'Doc' },
    { type: 'close-window' },
  ]);
  assert.ok(sent.every((s) => s.target === 'http://device'), 'never posted to "*"');
});

test('confirm / prompt resolve with the shell\'s answer, matched by id', async () => {
  const { os, sent, deliver } = await load();
  const a = os.confirm('Delete?', { danger: true });
  const b = os.prompt('Name', { value: 'x' });
  const [qa, qb] = sent.map((s) => s.msg);
  assert.deepEqual([qa.type, qa.kind, qa.danger, qb.kind, qb.value], ['os-ask', 'confirm', true, 'prompt', 'x']);
  assert.notEqual(qa.id, qb.id);
  deliver({ type: 'os-ask-result', id: qb.id, value: 'Ada' });
  deliver({ type: 'os-ask-result', id: qa.id, value: false });
  assert.equal(await a, false);
  assert.equal(await b, 'Ada');
});

test('status comes from the shell\'s snapshot; onStatus hears every new one', async () => {
  const { os, deliver } = await load();
  const seen = [];
  os.onStatus((s) => seen.push(s.battery));
  const first = os.status();
  deliver({ t: 'status.snapshot', d: { battery: 80 } });
  assert.deepEqual(await first, { battery: 80 });
  deliver({ t: 'status.snapshot', d: { battery: 79 } });
  assert.deepEqual(seen, [80, 79]);
  assert.deepEqual(await os.status(), { battery: 79 }, 'cached: no request of its own');
});

test('theme is read from what the shell set on the page; onTheme fires on either message', async () => {
  const { os, deliver, root } = await load();
  assert.deepEqual(os.theme(), { mode: 'light', accent: '#ff8800', fontSize: '16px' });
  const got = [];
  os.onTheme((t) => got.push(t.mode));
  root.dataset.theme = 'dark';
  deliver({ type: 'nucleo.broker.event', event: 'theme', theme: { mode: 'dark' } });
  deliver({ type: 'set-theme', theme: 'dark' });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(got, ['dark', 'dark']);
});

test('a page nested inside an app still talks to the shell itself, and hears its replies', async () => {
  const { os, sent, deliver, shell } = await load({ nested: true });
  const a = os.confirm('Overwrite the save?');
  assert.equal(sent.length, 1, 'posted to the top window (the shell), not to the app holding it');
  deliver({ type: 'os-ask-result', id: sent[0].msg.id, value: true }, shell);
  assert.equal(await a, true);
});

test('args are this window\'s launch arguments', async () => {
  const { os } = await load({ search: '?path=%2Fdata%2Fa.txt&mode=ro' });
  assert.deepEqual(os.args(), { path: '/data/a.txt', mode: 'ro' });
});
