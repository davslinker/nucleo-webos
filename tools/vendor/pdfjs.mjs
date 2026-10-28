// SPDX-License-Identifier: AGPL-3.0-or-later
// Rebuilds apps/pdf-editor/www/vendor/pdfjs from an unpacked pdfjs-dist package.
//
//   npm pack pdfjs-dist@5.4.296 && tar xzf pdfjs-dist-5.4.296.tgz
//   node tools/vendor/pdfjs.mjs package apps/pdf-editor/www/vendor/pdfjs
//
// Why a rebuild and not the files as published: a channel app runs in a frame without an origin, where
// module scripts (pdf.mjs is one) are refused and nothing can be fetched. So
//   • pdf.js        the library as a CLASSIC script (esbuild IIFE), global `pdfjsLib`;
//   • pdf.worker.js the worker as a string (`self.PDFJS_WORKER_SRC`), started from a blob URL by the app
//                   (a real worker), or run on the page if a browser refuses blob workers;
//   • eval is cut out: pdf.js only uses it to speed up PostScript functions and only when
//     isEvalSupported is true (the font-compile path behind CVE-2024-4367 is the same switch). It now
//     reports false and the remaining `new Function` throws, so the interpreted path is always taken.
// The channel refuses packages containing eval / new Function (nucleoos-webapps-store rules); the
// check at the end fails this build if any are left.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const [pkg, out] = process.argv.slice(2);
if (!pkg || !out) { console.error('usage: node tools/vendor/pdfjs.mjs <pdfjs-dist dir> <out dir>'); process.exit(2); }
const version = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version;
mkdirSync(out, { recursive: true });

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
function iife(entry, extra) {
  return execFileSync(npx, ['--yes', 'esbuild@0.24.2', entry, '--bundle', '--format=iife', '--minify',
    '--target=es2022', '--log-level=error', ...extra], { maxBuffer: 64 << 20, shell: process.platform === 'win32' }).toString('utf8');
}
function noEval(src, what) {
  const evalProbe = 'try{new Function("");return!0}catch{return!1}';
  if (!src.includes(evalProbe)) throw new Error(what + ': isEvalSupported probe not found — check the patch for this version');
  src = src.split(evalProbe).join('return!1');
  src = src.replace(/\bnew\s+Function\s*\(/g, '(()=>{throw new Error("eval disabled")})(');
  return src;
}

// Patched BEFORE bundling: esbuild re-minifies, so the published text is the stable thing to match.
function patched(file, what) {
  const tmp = join(tmpdir(), 'pdfjs-' + process.pid + '-' + file);
  writeFileSync(tmp, noEval(readFileSync(join(pkg, 'build', file), 'utf8'), what));
  return tmp;
}
const lib = iife(patched('pdf.min.mjs', 'pdf.js'), ['--global-name=pdfjsLib']);
const worker = iife(patched('pdf.worker.min.mjs', 'pdf.worker.js'), []);

const head = (name) => `/* ${name}: pdf.js ${version} (Apache-2.0, https://github.com/mozilla/pdf.js), rebuilt by tools/vendor/pdfjs.mjs */\n`;
writeFileSync(join(out, 'pdf.js'), head('pdf.js') + lib);
writeFileSync(join(out, 'pdf.worker.js'), head('pdf.worker.js') + 'self.PDFJS_WORKER_SRC=' + JSON.stringify(worker) + ';\n');
copyFileSync(join(pkg, 'LICENSE'), join(out, 'LICENSE'));

const UNSAFE = /\beval\s*\(|\bnew\s+Function\s*\(|document\.write\s*\(|\bsetTimeout\s*\(\s*["'`]|\bsetInterval\s*\(\s*["'`]|\b(?:localStorage|sessionStorage|indexedDB)\b/;
for (const f of ['pdf.js', 'pdf.worker.js']) {
  const m = readFileSync(join(out, f), 'utf8').match(UNSAFE);
  if (m) throw new Error(f + ': still contains ' + JSON.stringify(m[0]));
}
console.log('pdf.js ' + version + ' → ' + out);
