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
reports `trash`). Folders and the user's own top folders are refused (`denied`). Tests: `tests/trash.test.mjs`.

Not through this layer, on purpose: the key vault (`/data/anima/teacher.json`, `shell/ai.js`, `ai-keys.js`:
it has its own endpoint and rules), the service worker, and code with a test-injected `fetchFn`
(`shell/migrations.js`).

## API for store apps (`NucleoApp.files`)

```js
const [f] = await NucleoApp.files.open({ types: ['pdf'], multiple: false }) || [];  // { name, data, where, handle? }
const r = await NucleoApp.files.save('a.pdf', bytes);        // Save as: the OS sheet. { name, where, handle? } | null
await NucleoApp.files.save('a.pdf', bytes, { handle });       // Save: the same file again, no sheet
const f0 = await NucleoApp.files.launched();                   // the file the app was opened with (+ handle)
await NucleoApp.files.app.write('firma-1.png', bytes);         // the app's own folder: /data/apps/<id>/files/
await NucleoApp.files.app.read('firma-1.png');                 // ArrayBuffer | null
await NucleoApp.files.app.list();  await NucleoApp.files.app.remove(name);
```

A handle stands for a file the user chose, for this app, in this session: never a path. The app's own folder
is flat (names `[A-Za-z0-9][A-Za-z0-9._-]*`), 16 MB per file, 512 files, 64 MB in all.
