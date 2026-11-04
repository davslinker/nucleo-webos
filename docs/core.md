# Writing an app once, for every device

NucleoOS runs the same web OS on a Cardputer (ESP32-S3, 4–6 sockets, no PSRAM), a P4 tablet, RK3326 handheld
consoles and a plain browser. An app is written once: everything that differs between those devices lives in the
**core** — a handful of modules the shell serves from its root — and the app only calls them.

**The rule: if two apps need it, it belongs in the core.** An app that talks to `/api` by hand, polls the
device on its own timer or opens a native dialog is re-solving a problem the core has already solved for every
edition — and it will drift from the others.

## Which module, for what

| You need | System app (same origin) | Store app (no origin) | Guide |
|---|---|---|---|
| Files on the device: read, write, list, move, copy | `import fs from '/nucleo-fs.js'` | `NucleoApp.files` (the user picks) and `NucleoApp.files.app` (the app's own folder) | [files.md](files.md) |
| Let the user open or save a file (device or this computer/phone) | `{type:'os-file-dialog'}` (path back) | `NucleoApp.files.open/save` | [files.md](files.md) |
| Which app opens a file, "Open with" | `os.openFile` / `os.openWith` / `os.handlers`, and `handles.extensions` in the manifest | `handles.extensions` in the manifest (the OS opens your files with you) | [files.md](files.md) |
| Archives in every format (ZIP, 7z, RAR, tar.*, ISO…): list, extract, create, passwords | `import pack from '/nucleo-pack.js'` | — | [files.md](files.md) |
| Context menus (submenus, keyboard, touch) | `import menu from '/nucleo-menu.js'` | — | [shell-services.md](shell-services.md) |
| Theme, device status, open an app or a file, window title, dialogs, toasts, clipboard | `import os from '/nucleo-shell.js'` | `NucleoApp.onTheme`, `NucleoApp.caps` | [shell-services.md](shell-services.md) |
| Strings in six languages ([languages.md](languages.md)) | `import I18N from '/nucleo-i18n.js'` | `NucleoApp.t` | [sandboxed-apps.md](sandboxed-apps.md) |
| Does this device have X (mic, joypad, IR, terminal…)? | `import Caps from '/nucleo-caps.js'` | `NucleoApp.caps.has` | [capabilities.md](capabilities.md) |
| Who is using it (accounts, role), on every edition | `import User from '/nucleo-user.js'` | — (a store app never learns who the person is) | [multiuser.md](multiuser.md) |
| Behind a hosting server's sign-in: real lock (passkey), sign out that clears this browser (`host.session`) | `import Host from '/nucleo-host.js'` | — | the module header, [capabilities.md](capabilities.md) |
| Which category an app belongs to (built-in, store, the person's choice) | `import { categoryOf, normalize } from '/app-categories.js'` | — (the store files it by its catalog line) | the module header |
| Write, review, install, run and remove one of the person's own apps ("write me an app") | `import myapps from '/nucleo-myapps.js'` | — | [myapps.md](myapps.md) |
| Small app settings and state | a JSON file through `fs` | `NucleoApp.kv` (64 KB) | [sandboxed-apps.md](sandboxed-apps.md) |
| A route that needs pairing (401) | `/nucleo-pair.js` (`ensurePaired`, `pairedFetch`) | — (the broker is paired) | the module header |
| The device's single microphone | `/micgate.js` | not yet | the module header |
| A large download (models, packs) | `/dlgate.js` (one at a time on small devices) | — | the module header |
| The device's physical joypad in the browser | `/nucleopad.js` | — | the module header |
| What this BROWSER can do (secure context, WebGPU…) | `import('/capabilities.js')` | — | the module header |

## What the core guarantees, so the app does not have to

- **Every edition, every firmware.** Each module knows each backend's dialect (the Cardputer refuses to move onto
  a file, the P4 replaces it, the Handheld answers 400; only some devices append by offset or list mounts) and the
  versions already in users' hands ([compatibility.md](compatibility.md)).
- **No lost data.** Writes are atomic, space is checked first, saves of the same file queue up
  ([files.md](files.md)).
- **Gentle on small devices.** One request queue per page sized from the device's `max_inflight`; the shell polls
  the status once for every app; big downloads take turns.
- **The same answers everywhere.** One error vocabulary for files (`FsError.code`), one dialog look that the keys,
  a joypad and touch can answer, the same theme in every window.

Tests keep it that way: `tests/files-layer.test.mjs` refuses a new `fetch('/api/fs/…')` in any app or shell
module; `tests/neutral-wording.test.mjs` refuses an edition's name in user text.

## Starting a system app

```html
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>My app</title></head>
<body>
  <h1 data-i18n="title">My app</h1>
  <script type="module">
    import I18N from '/nucleo-i18n.js';
    import fs from '/nucleo-fs.js';
    import os from '/nucleo-shell.js';
    await I18N.ready;
    const { path } = os.args();                              // opened with a file?
    const text = path ? await fs.readText(path) : '';
    // … edit …
    async function save(p) { await fs.write(p, text); os.toast(I18N.t('saved'), { kind: 'success' }); }
    os.onTheme(() => redraw());                              // only if the app draws on a canvas
  </script>
</body>
</html>
```

Plus `manifest.json` and `caps.json` (`requires`/`uses`), `www/i18n.<lang>.json` in it, en, es, fr, de, and the
SPDX header on every source file (`CONTRIBUTING.md`).

## Starting a store app

Store apps run without an origin and reach the OS only through `/nucleo-app.js`:
[sandboxed-apps.md](sandboxed-apps.md). Publishing: the Cardputer store's web channel,
`tools/import_web.py` there (`nucleoos-cardputer-store`), which every edition's Store reads.

## Where the core goes next

The services still re-implemented in several apps, measured, with the module each should become, are listed in
[shell-services.md](shell-services.md) ("Next").
