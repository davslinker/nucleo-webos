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

Pushed by the shell to every app frame: `{type: 'nucleo.broker.event', event: 'lang', lang}` and
`{…, event: 'theme', theme}`.

Everything else (files outside the app's corner, notifications, status, AI) stays behind the declared
permissions described in `shell/appbroker.js`.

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
