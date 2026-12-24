/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The Open/Save sheet opens on the OS desktop and offers the device's folders in a sidebar, in every language.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(ROOT, 'shell', 'filedialog.js'), 'utf8');
const css = readFileSync(join(ROOT, 'shell', 'style.css'), 'utf8');

test('the sheet starts on the desktop folder unless an earlier folder is remembered', async () => {
  const m = await import('../shell/filedialog.js');
  assert.equal(m.DESKTOP, '/data/Desktop');
  assert.equal(m.browsable(m.DESKTOP), true, 'the desktop folder may be shown');
  assert.match(src, /if \(!browsable\(dir\)\) dir = DESKTOP;/, 'the last fallback is the desktop, not the storage root');
  assert.ok(src.includes('browsable(startDir) ? startDir : recall && recall(dirKey)'), 'the folder the app used last still comes first');
});

test('the sidebar lists the desktop, the device storage and the top-level folders, and the computer button stays', () => {
  assert.match(src, /class="fd-places"/);
  assert.match(src, /PLACE_ICON\.desktop/);
  assert.match(src, /list\(ROOT\)/, 'the top-level folders come from the device');
  assert.match(src, /e\.type === 'dir' && joinPath\(ROOT, e\.name\) !== DESKTOP/, 'the desktop is not listed twice');
  assert.match(src, /class="os-dialog-btn fd-alt"/, 'From this computer or phone stays on the bottom row');
  assert.match(css, /\.os-files \.fd-places\b/);
  assert.match(css, /@media \(max-width: 560px\)\s*\{\s*\.os-files \.fd-body \{ flex-direction: column/, 'on a phone the places become a row above the list');
});

test('the new strings exist in all six languages', () => {
  for (const l of ['it', 'en', 'es', 'fr', 'de', 'zh']) {
    const cat = JSON.parse(readFileSync(join(ROOT, 'shell', 'i18n', `shell.${l}.json`), 'utf8'));
    for (const k of ['fd_desktop', 'fd_places']) assert.ok(cat[k] && cat[k].length, `${l}: ${k}`);
  }
});

test('Back, Forward and Up are separate, and the sheet lists every folder of the device', () => {
  for (const k of ['fd-back', 'fd-fwd', 'fd-up']) assert.match(src, new RegExp(`class="${k}"`), k);
  assert.match(src, /hist\.splice\(hpos \+ 1\)/, 'a new folder drops the forward history, like a file manager');
  assert.match(src, /Backspace[\s\S]{0,80}back\(\)/, 'Backspace goes back');
  assert.match(src, /ArrowRight' && ev\.altKey[\s\S]{0,60}forward\(\)/);
  assert.doesNotMatch(src, /\.slice\(0, 40\)/, 'no folder is left out of the sidebar');
});

test('Save as type: a list of formats, the typed extension picks the type, the bytes follow the type', () => {
  assert.match(src, /class="fd-type"|fd-name fd-type/);
  assert.match(src, /bytesFor\(fext\)/, 'the bytes written are those of the chosen type');
  assert.match(src, /close\(\{ where: 'device', path, name: n, format: fext \}\)/, 'the answer names the type written');
  assert.match(src, /fmts\.some\(\(f\) => f\.ext === te\)/, 'a typed .nwriter switches the type instead of becoming .nwriter.docx');
});

test('the new strings exist in all six languages (back, forward, type)', () => {
  for (const l of ['it', 'en', 'es', 'fr', 'de', 'zh']) {
    const cat = JSON.parse(readFileSync(join(ROOT, 'shell', 'i18n', `shell.${l}.json`), 'utf8'));
    for (const k of ['fd_back', 'fd_forward', 'fd_save_type']) assert.ok(cat[k] && cat[k].length, `${l}: ${k}`);
  }
});
