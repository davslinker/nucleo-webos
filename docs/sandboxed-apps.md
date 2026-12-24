# Apps without an origin

Apps from the web apps channel (`nucleoos-webapps-store`) run **sandboxed**: the shell registers them
with `trust: "sandbox"` and `wm.js` gives their window `sandbox="allow-scripts allow-forms allow-modals"`
without `allow-same-origin`. The frame's origin is `null`. Measured in Chrome (`tests/browser/`):

| In a frame without an origin | Result |
|---|---|
| `import … from '/nucleo-i18n.js'` (module from the device) | refused: module scripts need CORS |
| `localStorage`, `sessionStorage`, `indexedDB` | throw |
| `fetch('/api/…')` | refused: no cookie, no CORS |
| `<script src="/nucleo-app.js">` (classic script) | loads |

So such an app reaches the OS only through the shell's broker (`shell/appbroker.js`), and
`shell/nucleo-app.js` wraps it.

## For app authors

```html
<script src="/nucleo-app.js"></script>
<script type="module">
  await NucleoApp.ready;                          // language + theme known, strings loaded, [data-i18n] painted
  const t = NucleoApp.t;                          // t('key'), t('players', { count: 3 }), t('hi', { name })
  const state = await NucleoApp.kv.get('state', {});
  await NucleoApp.kv.set('state', state);         // JSON values, kept on the device
  NucleoApp.onLang(() => render());               // after the new language's strings are painted
  NucleoApp.onTheme((th) => …);                   // { mode: 'dark'|'light', accent: '#rrggbb', fontSize: '14px' }
</script>
```

- Strings: `www/i18n.<lang>.json` in five languages, as for every app. Same annotations as
  `nucleo-i18n.js` (`data-i18n`, `data-i18n-attr`, `data-i18n-args`), except `data-i18n-html`: text
  that crossed the broker never becomes markup.
- Theme: the runtime sets `data-theme` on `<html>` and the CSS variables `--os-accent` and
  `--os-font-size`; the app decides how to use them.
- The same code runs **sandboxed**, in a **trusted** frame (the broker answers every window the
  shell created) and **opened on its own** (it falls back to `localStorage` and the app's own files),
  so developing it needs no device.
- The channel refuses packages that use browser storage, absolute module imports or direct `/api`
  calls (`tools/store.py` rule): they would work in a trusted frame and break in the real one.

## Broker methods that need no declaration

| Method | Gives | Limits |
|---|---|---|
| `sys.info` | `lang`, `theme` (mode, accent, font size: sanitised) | — |
| `app.i18n` `{lang?}` | the merged flat strings: core, then the app's own, English under the language | own catalogs only; a malformed `lang` falls back to the OS language; cached per app and language |
| `kv.get` `{key}` / `kv.set` `{key, value}` / `kv.remove` `{key}` / `kv.all` | the app's own state, in `/data/apps/<id>/kv.json` on the device | 64 KB, 256 keys, keys `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`, JSON values; writes coalesced, one device request at a time |
| `file.open` `{types, multiple}` | the files the user picked in the shell's **Open sheet**: `[{name, data, where}]` (`where`: `device` or `local`), never a path | types: up to 16 extensions; 64 MB per file, 32 files; one sheet at a time (`busy`); `cancelled` when the user closes it |
| `file.save` `{name, data, formats?}` | the shell's **Save sheet**: the user picks a folder of the device or the download; `{name, where}` | name: no path, extension pdf/png/jpg/jpeg/webp/txt/csv/json/md/docx/nwriter (docx and nwriter from this shell on: an older one answers `bad name`); data: bytes or text, 64 MB. A shell from before the sheet downloads at once (one save every 1.5 s); one from before `file.save` answers `denied: file.save`: say so, do not fail silently `formats` (optional, 2 to 8 of `{ext, label, data}`): the same document in other types for the sheet's "Save as type" list; the answer's `format` names the one written (an older shell ignores the list and saves `data`) |
| `file.launch` | the file the user opened the app WITH (desktop, File Commander, Recent: `openFile` in the shell), `{name, data}` or `null` | only while the app's frame still shows that file; an app-supplied path is ignored |
| `file.write` `{handle, data}` | "Save": rewrites the file a handle stands for (from `file.open`, `file.save` to the device or `file.launch`), no sheet | handles are per app and per shell session; another app's handle, or a path, is `bad handle`; 64 MB |
| `clipboard.pick` `{types?}` | the OS **clipboard history**, drawn by the shell; only the entry the user clicks comes back: `{kind:'text', text}`, `{kind:'image', files:[{name, data, mime}]}` or `{kind:'files', files:[{name, data, where, handle}]}` | core 5. Text up to 1 MB; an image only as PNG, JPEG, WebP or GIF bytes (never SVG); files only from the shared area (as `file.launch`), of the `types` asked, 64 MB each, 128 MB in all, each with a handle for `file.write`; `cancelled` when the menu closes; one sheet at a time (`busy`) |
| `file.dropTarget` `{types}` | the app takes these files when the user drops them from **File Commander** on its window: the shell covers the window while such a drag is in flight and sends the event `files` `{via:'drop', files:[{name, data, where, handle}]}` | core 5. Same reach and limits as `clipboard.pick` files; `[]` stops it. A frame without an origin cannot read that drag itself; files from the computer arrive as an ordinary `drop` event |
| `appfs.read|write|list|remove` `{name, data}` | the app's own binary files in `/data/apps/<id>/files/` | flat names `[A-Za-z0-9][A-Za-z0-9._-]*`, 16 MB per file, 512 files, 64 MB in all |
| `app.doc` `{bridge}` | the page of one of the person's own apps, for `/local-app.html` to write (`docs/myapps.md`) | only for a record the shell built from the person's index (`local`); `bridge` must be a path ending in `/nucleo-app.js` |

### Methods that need a declaration

| Method | Permission | Gives | Limits |
|---|---|---|---|
| `sys.status` | `system.events` | the device telemetry of `/api/status` | read-only |
| `notify` `{text}` | `system.notify` | a toast in the shell | — |
| `ai.ask` `{q}` | `ai.anima` | the device's own deterministic brain: `{reply, intent}`, never an action | 256 characters asked, 8000 back |
| `ai.complete` `{prompt, maxTokens?}` | `ai.cloud` | the model the person chose for ANIMA, run by the SHELL (the key never enters the frame): `{text, maxTokens}` | one request at a time (`busy`), 2 s between two (`rate-limited`), `no-ai` without a model; prompt 8192 characters (4096 before core 5); `maxTokens` 16-1024, default 256 (before core 5 always 256, and the reply has no `maxTokens`); reply cut at 8000 characters |

### Files, the same on every edition

The whole picture, system apps included: `docs/files.md`.

`NucleoApp.files.open({ types, multiple })`, `.save(name, data)` and `.launched()` wrap the three methods
above (null = cancelled). The sheets are `shell/filedialog.js`: the device side browses `/data` through
`/api/fs/list|read|write|mkdir`, which every edition implements, so an app never asks which edition it runs
on; OS folders (`/data/anima`, `/data/agent`, `/data/apps`, `/data/store-apps`) are never shown. The other
side is the computer or phone the OS is used from: a file input and a download, made in the shell because a
frame without an origin may do neither. The Save sheet opens where the app last saved, else where its file
came from. Opened on its own (no shell), `NucleoApp.files` falls back to a file input and a download.

An app that must also run on shells from before `NucleoApp.files` checks for it and keeps its own
`<input type="file">` (inputs work in the sandbox) for opening; for saving it has only `file.save`, or
nothing, and says so (Editor PDF suggests Print, "Save as PDF").

Pushed by the shell to every app frame: `{type: 'nucleo.broker.event', event: 'lang', lang}` and
`{…, event: 'theme', theme}`.

Everything else (files outside the app's corner, notifications, status, AI) stays behind the declared
permissions described in `shell/appbroker.js`.

## Store apps

The Store (`apps/store`, checks in `shell/store-client.js`) installs signed web apps into `paths.apps`
(`/api/system/caps`). The shell runs every app with `store: true` sandboxed, whatever its id. Two ways a
backend serves them:

- **From the device** (Handheld): `/apps/<id>/` serves `<paths.apps>/<id>/www/`, verified at install.
- **From the store, through a proxy** (cloud, `paths.store`): a sandboxed frame is not controlled by the
  service worker (measured), so its files come from `<paths.store>`, a same-origin proxy of GitHub Pages
  (NucleoOS-Web `tools/nginx_conf.py`, `store_locations`). `/api/apps` gives `verify`, and the shell
  re-checks the served package against the installed `.package.sig` before every load (`verifyServed`).
  The proxied app files and `/nucleo-app.js` are public there: a sandboxed page never sends the
  `SameSite=Strict` login cookie for its own files (measured).

An app meant for the store loads `/nucleo-app.js` only: a module import of `/nucleo-i18n.js` or any other
shell file does not work without an origin (the store's scoreboard 1.0.3 does it and stays in English;
1.1.0 in `apps/scoreboard` is the channel version).

## Still open

- **Microphone and camera** inside a frame without an origin: to be checked per browser. An app
  that needs them cannot ship on the channel until the broker covers them.
- **Migration**: an app that moves from same-origin to the channel cannot read its old `localStorage`
  from the sandbox. The shell, which shares that origin, copies it into the app's `kv` once
  (`shell/migrations.js`, `scoreboard-kv`; rule in `docs/migrations.md`). Every such app needs its own entry.
- **Every backend** must serve `/nucleo-app.js` (it ships with the shell) and keep `/api/fs/mkdir`
  and `/api/fs/write` working for `/data/apps/<id>/`. Part of the `/api` contract (phase 3).
- Hosting pages should send `frame-ancestors 'self'` for `/apps/`, so another site cannot frame a
  channel app and act as its "shell".

## Tests

- `node --test tests/appbroker.test.mjs tests/sandboxed-apps.test.mjs`: policy and broker, 41 tests.
  Each defence was removed in turn to check that a test fails without it.
- `tests/browser/`: `python tests/browser/serve.py`, then open `/harness.html` in Chrome. The
  scoreboard runs sandboxed: it saves to the device, survives a reload and changes language live. A
  probe frame shows what the sandbox refuses.
