# Files: one layer for every app on every edition

Every app of the web OS reaches the device's disk through ONE layer of the core, whoever wrote the app and
whichever edition runs it. Nobody writes `fetch('/api/fs/…')` by hand any more.

| Who | Uses | Why |
|---|---|---|
| The shell, system apps (same origin) | `import fs from '/nucleo-fs.js'` (classic scripts: `const { default: fs } = await import('/nucleo-fs.js')`) | full reach, like before, with the guarantees below |
| Store apps (no origin) | `NucleoApp.files` (`/nucleo-app.js`) | the user chooses every file; the app's own folder needs no permission |
| The broker | the same `nucleo-fs.js` | one implementation, one set of tests |

## Guarantees (`shell/nucleo-fs.js`, tested on four edition dialects in `tests/nucleo-fs.test.mjs`)

- **Atomic replace**: bytes go to a hidden temporary file (`.~nfs.*`), its size is checked, then it takes the
  name; the previous file is kept until then and put back if the swap fails. A dropped connection or a full
  card never leaves half a document. `{ atomic: false }` only for throw-away files.
- **Space first**: a write over 64 KB that cannot fit is refused before a byte is sent (`no-space`).
- **Resumable big writes** where the device appends by offset (`fs.append`, the Cardputer), in pieces of
  `limits.fs_write_max`; upload progress byte by byte elsewhere.
  A piece that fails after some bytes landed (the 409 that follows says the new size) counts as progress,
  not as one of the 8 misses that end a write.
- **Gentle**: at most `limits.max_inflight` requests at once per page; reads retried once on a busy device.
- **Same move on every edition**: without `overwrite` an existing target is `exists`; with it the target is
  replaced only once the move is sure (the Cardputer refuses, the P4 replaces, the Handheld answers 400:
  nobody has to know).
- **One error vocabulary**: `FsError.code` ∈ `not-found exists no-space denied offline too-large bad-path
  unsupported failed`; `FsError.status` is the device's HTTP answer (0 when there was none), `FsError.reason` what the
  device itself said (its JSON `error` or a one-line message, e.g. the Web edition's `r2_locked`).

## API for system apps

```js
import fs from '/nucleo-fs.js';
await fs.read(path)            // Uint8Array | null (absent)
await fs.readText(path)        // string | null
await fs.readJSON(path, fb)    // parsed, or fb when absent or damaged
await fs.readRange(path, a, b) // bytes a..b (inclusive)
fs.url(path)                   // for <img>/<video>/<a download>: streamed by the device
await fs.list(dir)             // [{ name, type: 'file'|'dir', size, …the device's own fields }] ([] when absent; '/' allowed)
await fs.stat(path)            // { type, size, …protected, trash where the device has fs.stat } | null
await fs.exists(path)
await fs.free()                // free bytes | null
await fs.mounts()              // { mounts: [{ name, writable }], media_alt } (capability fs.mounts), { mounts: [] } elsewhere
await fs.mkdirp(dir)
await fs.write(path, data, { onProgress, overwrite = true, atomic = true, mkdir = true })   // data: string | bytes | Blob (streamed)
fs.write(path, small, { keepalive: true })   // the one write that survives the page closing (≤ 64 KB, not atomic)
await fs.writeText(path, text) / fs.writeJSON(path, value, { pretty })
await fs.remove(path)          // true | false (absent)
await fs.trash(path)           // to the Recycle Bin: the entry the Recycle Bin app restores ({ orig, trash, name, ts })
await fs.trashIndex()          // the Recycle Bin's index, null when unreadable (never treated as empty)
await fs.move(from, to, { overwrite })
await fs.copy(from, to, { overwrite, onProgress })
await fs.uniquePath(dir, name) // "file (2).txt"
fs.onChange(fn)                // after every change this page made
```

A delete the person can regret goes through `fs.trash`, not `fs.remove`: the entry is written before the file moves,
a move across two disks becomes copy-then-remove, any failure leaves the file where it was, and the 20 newest stay
(`/system/.trash`; with accounts each person's own `/system/config/.trash`; the device's own bin where `fs.stat`
reports `trash`). A firmware that protects `/system` (the Cardputer's refuses every move or delete there) answers the
move into `/system/.trash` with 403: the user's file then goes to `/system/config/.trash`, and the session keeps using
it. A refused move is never turned into a copy, which would leave bytes where nothing may delete them; items already
in either bin stay restorable and are pruned from either. Folders and the user's own top folders are refused (`denied`). Tests:
`tests/trash.test.mjs`.

Not through this layer, on purpose: the key vault (`/data/anima/teacher.json`, `shell/ai.js`, `ai-keys.js`:
it has its own endpoint and rules), the service worker, and code with a test-injected `fetchFn`
(`shell/migrations.js`).

## API for store apps (`NucleoApp.files`)

```js
const [f] = await NucleoApp.files.open({ types: ['pdf'], multiple: false }) || [];  // { name, data, where, handle? }
const r = await NucleoApp.files.save('a.pdf', bytes);        // Save as: the OS sheet. { name, where, handle? } | null
await NucleoApp.files.save('a.pdf', bytes, { handle });       // Save: the same file again, no sheet
// Save as type: the same document in more than one file type. The sheet shows a list; `format` says what was written
// (null on an older shell, which saved the first one).
const r2 = await NucleoApp.files.save('a.docx', docx, { formats: [
  { ext: 'docx', label: 'Word document (.docx)', data: docx }, { ext: 'nwriter', label: 'Writer document (.nwriter)', data: json } ] });
const f0 = await NucleoApp.files.launched();                   // the file the app was opened with (+ handle)
await NucleoApp.files.app.write('firma-1.png', bytes);         // the app's own folder: /data/apps/<id>/files/
await NucleoApp.files.app.read('firma-1.png');                 // ArrayBuffer | null
await NucleoApp.files.app.list();  await NucleoApp.files.app.remove(name);
```

A handle stands for a file the user chose, for this app, in this session: never a path. The app's own folder
is flat (names `[A-Za-z0-9][A-Za-z0-9._-]*`), 16 MB per file, 512 files, 64 MB in all.

## Opening files: which app, decided by the OS

An app declares the file types it opens in its manifest — the same field for system and Store apps:

```json
"handles": { "role": "editor", "extensions": ["pdf"] }
```

The shell gathers it from every installed app (system apps: `app-catalog.json`, written by `tools/build.py`;
Store apps: the manifest installed with them, wherever the edition keeps it) and decides in
`shell/nucleo-assoc.js`, wired in `shell/open-with.js`:

1. the user's "Always use this app" (`/system/config/open-with.json`, written only from the OS sheet);
2. the OS table (the shell's seed and the device's `/api/associations`);
3. a system app that declares the type;
4. a Store app that declares a type no other app opens — installed, it opens its files at once;
5. several Store apps and nothing above: the "Open with" sheet asks once.

A Store app never takes a type another app opens, and never an active type (`html`, `js`, `svg`, scripts, executables)
on its own; shortcuts (`.lnk`) are the shell's. Every file the user opens — desktop, File Commander, Recent, another
app — goes through this one door:

```js
os.openFile(path)                    // the default app
os.openFile(path, { with: appId })   // that app (installed, allowed for the type)
os.openWith(path)                    // the OS "Open with" sheet
await os.handlers(path)              // [{ id, name, icon, store, isDefault }] — an app's own "Open with" ▸
```

## Archives: `shell/nucleo-pack.js` (every format) and `shell/nucleo-zip.js` (ZIP)

One layer for every archive, for every app and every device. Apps use `nucleo-pack.js`; it sends ZIP to
`nucleo-zip.js` (plain JavaScript, no WebAssembly: the smallest device too) and everything else to libarchive,
compiled for the OS by `tools/libarchive-wasm/build.py` and run in a worker (`nucleo-pack-worker.js`) loaded the first
time an archive needs it. The device is reached only through `nucleo-fs.js`.

| | Read | Write |
|---|---|---|
| ZIP | yes (also ZIP64, encrypted ZipCrypto/AES with the password) | yes; with a password: AES-256 |
| 7z | yes (LZMA, LZMA2, BZip2, Deflate, PPMd, BCJ…) | yes (LZMA2) |
| RAR 4 and RAR 5 | yes (libarchive's own reader, not unRAR) | no — no free software can |
| tar, tar.gz/.tgz, tar.xz, tar.bz2, tar.zst, tar.lz4 | yes | tar, gz, xz, bz2, zst |
| one compressed file: .gz .bz2 .xz .zst .lz4 .lzma .Z | yes (named after the archive: `x.txt.gz` → `x.txt`) | — |
| ISO 9660, CAB, cpio, ar/deb, RPM, XAR, LHA/LZH, WARC | yes | — |

```js
import pack from '/nucleo-pack.js';
pack.isArchive('x.7z')                                         // by name; the content decides (pack.detect)
await pack.list(bytes, { name, password })                     // { format, encrypted, entries: [{ name, size, dir, mtime, encrypted, unsafe }] }
for await (const e of pack.entries(bytes, { name, password })) …   // { name, dir, data } or { name, skipped }
await pack.extractTo(fs, '/data/x.rar', '/data/x', { onProgress, overwrite, password, signal })   // → { files, folders, skipped }
await pack.compressTo(fs, ['/data/Foto'], '/data/Foto.7z', { onProgress, password })   // the format from the name
await pack.create([{ name: 'a.txt', data }], { format: 'tar.xz' })                     // → Uint8Array
t(pack.messageKey(err))                                        // the OS's words for an archive problem (core catalog)
```

Safe by construction, the same for every format:

- names that would land outside the destination (absolute, `..`, drive letters, backslashes), links and devices are
  never written; they come back in `skipped`;
- bombs stop while decompressing, whatever the headers claim: an entry past 2 GB, an archive past 4 GB, or past 64 MB
  more than 1000 times the archive's own size;
- one entry is in memory at a time: the worker decompresses the next only when the page has written this one;
- a protected archive throws `password` until the right one is given; nothing is overwritten unless asked
  (`x (2).txt`), and `compressTo` never replaces an existing archive.

Errors carry a `code`: `not-archive`, `corrupt`, `password`, `unsupported`, `bomb`, `too-large`, `too-many`,
`bad-name`, `not-found`, `aborted`, `no-engine` (a browser without WebAssembly). File Commander ("Extract here", "Compress
▸"), Archive Manager, DOS Importer and ANIMA's game forge use this layer.

The engine is built from source with pinned versions and SHA-256 (libarchive 3.8.10, zlib, bzip2, xz, zstd, lz4,
Mbed TLS for the encrypted formats); licenses in `THIRD_PARTY.md` and `shell/vendor/libarchive/licenses/`. Tests:
`tests/nucleo-pack.test.mjs` (archives made by RAR and 7-Zip, every written format read back and by Python, hostile
tars, bombs, the four edition models) and `tests/nucleo-zip.test.mjs`.

### `nucleo-zip.js` on its own

One reader and writer for every app and every device: no library in the app, no browser feature required (it
deflates with the browser's own streams where they exist and inflates with its own code where they do not).
The device is reached only through `nucleo-fs.js`, so it works wherever the file layer does.

```js
import zip, { messageKey } from '/nucleo-zip.js';
await zip.list(bytes)                                   // [{ name, size, csize, dir, mtime, encrypted, method }]
for await (const e of zip.entries(bytes)) …             // { name, dir, data } — or { name, skipped: 'unsafe' }
await zip.read(bytes, 'docs/a.txt')                     // one entry
await zip.create([{ name: 'a/b.txt', data }], { level: 'store' })   // → Uint8Array; level 'auto' deflates where it pays
await zip.extractTo(fs, '/data/x.zip', '/data/x', { onProgress, overwrite, signal })   // → { files, folders, skipped }
await zip.compressTo(fs, ['/data/Photos', '/data/a.txt'], '/data/out.zip', { onProgress, signal })
t(messageKey(err))                                      // the OS's own words for an archive problem (core catalog)
```

Safe by construction, the same for every caller:

- a name that would land outside the destination (absolute, `..`, a drive letter, backslashes) is never written —
  `entries` reports it as skipped, `extractTo` lists it in `skipped`;
- archives that would unpack past 4 GB, or squeeze a large entry more than 1000:1 (zip bombs), are refused before a
  byte is written; an entry that inflates past its declared size stops there; every entry's CRC-32 is checked;
- password-protected entries are reported (`encrypted`), never written as garbage;
- `extractTo` never overwrites unless asked (`x (2).txt`), `compressTo` never replaces an existing archive.

Errors are `ZipError` with a `code`: `not-zip`, `corrupt`, `encrypted`, `unsupported`, `bomb`, `too-large`,
`too-many`, `bad-name`, `not-found`, `aborted`. ZIP64 archives are read; written archives stay under 4 GB.
File Commander's "Compress to ZIP" and "Extract here", Archive Manager, DOS Importer (`.jsdos`) and ANIMA's game
forge (`.love`) all use it. Tests: `tests/nucleo-zip.test.mjs` (archives from Python's `zipfile`, zlib at every
level, hostile archives, the four edition models).
