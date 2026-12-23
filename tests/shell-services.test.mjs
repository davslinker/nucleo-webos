/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The OS around an app through ONE module (docs/shell-services.md): system apps ask /nucleo-shell.js, they do not
// re-implement it. This test refuses what the migration removed, so it cannot creep back:
//   • native confirm() / prompt() / alert(): the device's keys and a joypad cannot answer them (os.confirm…);
//   • a timer that polls /api/status: the shell polls once for every app (os.status / os.onStatus);
//   • a message listener for 'set-theme' that only sets data-theme: the shell sets it itself (os.onTheme).
// A line that must keep one says why: `// nucleo-shell: allow (<reason>)`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SKIP_DIR = /(^|[\\/])(vendor|emulatorjs|vosk|node_modules|models|test)([\\/]|$)/;
// Store apps run without an origin and use nucleo-app.js; nucleo-shell.js itself holds the fallbacks.
const SKIP_APPS = new Set(['scoreboard', 'pdf-editor', 'writer', 'present']);

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (SKIP_DIR.test(relative(ROOT, full))) continue;
    if (statSync(full).isDirectory()) yield* files(full);
    else if (/\.(m?js|html)$/.test(name) && !/anima-local\.mjs$/.test(name)) yield full;   // that one is generated (Emscripten)
  }
}
function scan(re, why) {
  const hits = [];
  for (const id of readdirSync(join(ROOT, 'apps'))) {
    if (SKIP_APPS.has(id) || !statSync(join(ROOT, 'apps', id)).isDirectory()) continue;
    for (const f of files(join(ROOT, 'apps', id))) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        if (/nucleo-shell: allow \(.+\)/.test(line) || /^\s*(\/\/|\*)/.test(line)) return;
        // the code of the line: string literals out (a message may say "prompt"), method definitions out
        const code = line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
        if (re.test(code) && !/^\s*(async\s+)?\w+\s*\([^)]*\)\s*\{/.test(code)) hits.push(relative(ROOT, f).split(sep).join('/') + ':' + (i + 1) + '  ' + line.trim().slice(0, 100));
      });
    }
  }
  assert.deepEqual(hits, [], why + ':\n' + hits.join('\n'));
}

test('no native confirm / prompt / alert in system apps (use os.confirm / os.prompt / os.alert)', () => {
  scan(/(^|[^.\w$])(window\.)?(confirm|prompt|alert)\s*\(\s*(?!\))/, 'native dialogs');
});

test('no app polls /api/status on its own timer (use os.status / os.onStatus)', () => {
  scan(/set(Interval|Timeout)\s*\([^\n]*\/api\/status['"`?]/, 'own /api/status polling');
});

test('no message listener only for set-theme (the shell sets data-theme itself; use os.onTheme)', () => {
  scan(/type\s*===\s*['"]set-theme['"][^\n]*dataset\.theme\s*=/, 'set-theme listeners');
});
