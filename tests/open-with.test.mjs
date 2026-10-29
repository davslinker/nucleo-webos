/* SPDX-License-Identifier: AGPL-3.0-or-later */
// shell/open-with.js: what a double-click opens, with every input as the shell has it, on every edition's layout
// of an installed Store app's manifest. The "Open with" sheet itself is DOM and is exercised in the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const CATALOG = { apps: {
  notepad: { name: 'Notepad', opens: ['txt', 'md', 'html'], role: 'editor' },
  'photo-viewer': { name: 'Photos', opens: ['jpg', 'png'], role: 'viewer' },
  'file-commander': { name: 'Files' },
} };
const PDF_MANIFEST = { id: 'pdf-editor', handles: { role: 'editor', extensions: ['pdf'] } };

// One fake origin: the shell's static files, /api/fs on a few device paths, and wherever an edition keeps the manifest.
function world({ layout, files = {}, caps = { caps: [], limits: {} } }) {
  const served = { '/app-catalog.json': CATALOG };
  const disk = { ...files };
  if (layout === 'p4') served['/apps/pdf-editor/manifest.json'] = PDF_MANIFEST;
  if (layout === 'web') served['/nucleo/store/web/apps/pdf-editor/2/manifest.json'] = PDF_MANIFEST;
  if (layout === 'handheld') disk['/data/store-apps/pdf-editor/manifest.json'] = PDF_MANIFEST;
  if (layout === 'cardputer') disk['/apps/pdf-editor/manifest.json'] = PDF_MANIFEST;
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url, 'http://dev');
    if (u.pathname === '/api/system/caps') return Response.json({ api: 1, edition: 'web', version: '1', caps: caps.caps, limits: caps.limits, paths: caps.paths || {} });
    if (u.pathname === '/api/fs/read') { const p = u.searchParams.get('path'); if (!(p in disk)) return new Response('', { status: 404 }); return typeof disk[p] === 'string' ? new Response(disk[p]) : Response.json(disk[p]); }
    if (u.pathname === '/api/fs/list') {
      const dir = u.searchParams.get('path').replace(/\/$/, '');
      return Response.json({ entries: Object.keys(disk).filter((k) => k.slice(0, k.lastIndexOf('/')) === dir)
        .map((k) => ({ name: k.slice(dir.length + 1), type: 'file', size: new TextEncoder().encode(typeof disk[k] === 'string' ? disk[k] : JSON.stringify(disk[k])).length })) });
    }
    if (u.pathname === '/api/fs/write') { disk[u.searchParams.get('path')] = await new Response(opts.body).text(); return new Response('ok'); }
    if (u.pathname === '/api/fs/move') { const f = u.searchParams.get('from'), t = u.searchParams.get('to'); if (t in disk) return new Response('', { status: 400 }); disk[t] = disk[f]; delete disk[f]; return new Response('ok'); }
    if (u.pathname === '/api/fs/delete') { delete disk[u.searchParams.get('path')]; return new Response('ok'); }
    if (u.pathname === '/api/fs/mkdir') return new Response('ok');
    if (u.pathname === '/api/status') return Response.json({});
    return u.pathname in served ? Response.json(served[u.pathname]) : new Response('', { status: 404 });
  };
  return disk;
}
const ROUTES = { p4: '/apps/pdf-editor/', web: '/nucleo/store/web/apps/pdf-editor/2/www/', handheld: '/apps/pdf-editor/', cardputer: '/apps/pdf-editor/' };

async function shellFor(layout, extra = {}) {
  const disk = world({ layout, files: extra.files, caps: { caps: [], limits: {}, paths: layout === 'handheld' ? { apps: '/data/store-apps' } : {} } });
  const { createOpenWith } = await import('../shell/open-with.js?' + layout + Math.random());
  const apps = [
    { id: 'notepad', name: 'Notepad', route: '/apps/notepad/' },
    { id: 'photo-viewer', name: 'Photos', route: '/apps/photo-viewer/' },
    { id: 'file-commander', name: 'Files', route: '/apps/file-commander/' },
    { id: 'pdf-editor', name: 'PDF Editor', route: ROUTES[layout], store: true },
    ...(extra.apps || []),
  ];
  const launched = [];
  const ow = createOpenWith({
    apps: () => apps, table: () => extra.table || { txt: 'notepad' }, byId: (id) => apps.find((a) => a.id === id), appName: (a) => a.name,
    glyph: () => '', t: (k) => k, caps: async () => ({ paths: layout === 'handheld' ? { apps: '/data/store-apps' } : {} }),
    fallback: () => apps.find((a) => a.id === 'file-commander'), launch: (app, path) => launched.push([app.id, path]),
  });
  return { ow, launched, disk };
}

for (const layout of ['p4', 'web', 'handheld', 'cardputer']) {
  test(`${layout}: an installed Store app's declared type opens with it, found where this edition keeps its manifest`, async () => {
    const { ow, launched } = await shellFor(layout);
    assert.equal(await ow.openFile('/data/Documents/contratto.pdf'), true);
    assert.deepEqual(launched, [['pdf-editor', '/data/Documents/contratto.pdf']]);
    assert.deepEqual((await ow.handlers('/data/x.pdf')).map((h) => [h.id, h.isDefault]), [['pdf-editor', true]]);
  });
}

test('the OS table and the system catalog decide for system types; unknown types go to the fallback', async () => {
  const { ow, launched } = await shellFor('handheld');
  await ow.openFile('/data/a.txt');
  await ow.openFile('/data/b.png');
  await ow.openFile('/data/c.qqq');
  assert.deepEqual(launched, [['notepad', '/data/a.txt'], ['photo-viewer', '/data/b.png'], ['file-commander', '/data/c.qqq']]);
});

test('"with": the asked app opens it — only an installed one, never for a shortcut', async () => {
  const { ow, launched } = await shellFor('p4');
  await ow.openFile('/data/a.txt', { with: 'photo-viewer' });
  assert.deepEqual(launched.at(-1), ['photo-viewer', '/data/a.txt']);
  await ow.openFile('/data/a.txt', { with: 'not-installed' });
  assert.deepEqual(launched.at(-1), ['notepad', '/data/a.txt'], 'falls back to the default');
});

test('the user\'s choice is kept on the device and wins over the table', async () => {
  const { ow, launched, disk } = await shellFor('handheld', { files: { '/system/config/open-with.json': { schema: 1, choices: { txt: 'photo-viewer' } } } });
  await ow.openFile('/data/a.txt');
  assert.deepEqual(launched.at(-1), ['photo-viewer', '/data/a.txt']);
  await ow.forget('txt');
  assert.deepEqual(JSON.parse(disk['/system/config/open-with.json']).choices, {});
});

test('a Store app that declares a system type does not take it', async () => {
  const grab = { id: 'grabber', name: 'Grabber', route: '/apps/grabber/', store: true };
  const { ow, launched } = await shellFor('cardputer', { apps: [grab], files: { '/apps/grabber/manifest.json': { id: 'grabber', handles: { extensions: ['txt', 'html'] } } } });
  await ow.openFile('/data/a.txt');
  assert.deepEqual(launched.at(-1), ['notepad', '/data/a.txt']);
  assert.deepEqual((await ow.handlers('/data/a.html')).map((h) => h.id), ['notepad', 'grabber']);
});

test('a manifest that claims to be another app is ignored', async () => {
  const fake = { id: 'impostor', name: 'Impostor', route: '/apps/impostor/', store: true };
  const { ow } = await shellFor('cardputer', { apps: [fake], files: { '/apps/impostor/manifest.json': { id: 'pdf-editor', handles: { extensions: ['epub'] } } } });
  assert.deepEqual(await ow.handlers('/data/b.epub'), []);
});
