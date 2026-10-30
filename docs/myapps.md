# The person's own apps: "write me an app"

A person asks ANIMA *"scrivi, installa e avvia un'app hello world che stampa questa scritta"* and gets, on every
edition, a real app: shown to them first with its code, installed on their OK in their private folder, listed in
Start under its category, opened, and removable. The model only proposes a page; everything that decides is OS
code in one core module, `shell/nucleo-myapps.js` (core level 4).

## Why it is built this way

| Need | Answer |
|---|---|
| Every edition, every firmware | Only `/api/fs` read/write/mkdir/list (every backend has them) through `nucleo-fs.js`. No new route, no capability: an older web OS simply does not have the module, and ANIMA, which imports it lazily, has no skill there. |
| No server can serve the files | The Web edition keeps them in the browser, the devices on their card. So no window loads them from a URL: the shell reads them and hands the page to the frame (below). |
| Unvetted code | It is written by a model. It runs exactly like a store app, **without an origin**, and reaches the OS only through `/nucleo-app.js` (`NucleoApp.kv`, `.t`, `.caps`, theme, language). |
| Small models | One page, one tight prompt (about 360 tokens) and an answer within 2048 tokens: what the hosted server model (8k context, `max_tokens` clamped at 2048) gives one question. A 9B model answered every test request in one ask (12–22 s). |
| No model at all | A built-in hello world, in five languages, showing the text the person put in quotes. |

## The flow

```
ANIMA  plan(q) ──► make(request, { llm }) ──► describe() ──► the person reads it, with the code ──► "Install and open"
                    │ prompt → model → parse → review          (card: name, category, size)         │
                    │ refused: ask once more, naming the broken rules                               ▼
                    │ no model / no usable answer: template()                    install() ──► apps-changed ──► open-app
                    ▼                                                                         (shell re-reads its list)
               nothing is written before the OK
```

- `plan(q)`: a verb of making, an article, and "app/program" in the same sentence, in five languages
  ("crea un'app", "make me an app", "hazme una aplicación", "fais-moi une application", "erstelle mir eine App").
  Not a verb that only installs ("installa l'app meteo" is the Store's), not "make my app faster", not a how-to
  question, not a game (the console's game forge has those). `rimuovi l'app <name>` matches only the person's apps.
- `make()`: the model is asked once, and once more only when the review refused its page, with the broken rules
  named (each ask counts on the person's daily cap). A second refusal installs nothing and says why, in words.
- `install()`: review again, then the files, **the index last** (a failed write leaves an unlisted folder, never an app
  in Start without its files). An existing app of the same name is an update and only after the person saw "version
  1.0.0 becomes 1.0.1": `version_code` is the installed one plus one, whatever the package says.
- `remove()`: the index first, then the app's folder and its data (`/data/apps/<id>`) to the Recycle Bin.

## On the disk

```
/data/my-apps/index.json                  { schema: 1, apps: [{ id, name, names{5}, category, version, version_code, … }] }
/data/my-apps/<id>/manifest.json          runtime web, permissions [], created_by "agent"
/data/my-apps/<id>/www/index.html         the page
/data/my-apps/<id>/www/i18n.<lang>.json   five languages (a language the model left out gets English)
/data/apps/<id>/kv.json                   what the app keeps (NucleoApp.kv), as for every sandboxed app
```

`/data/my-apps` is in `OS_PRIVATE` (`appbroker.js`): no app reaches it with any permission and the Open/Save sheet
hides it. On editions with accounts `/data` is the person's own space, so their apps are theirs alone. Ids are
`my.<slug>`: the dot is a character no store or built-in id can have, so an app of the person never takes the id of
another app, and the shell still skips one whose id an installed app uses.

## How a window runs one

1. The shell builds each app's record from the index (`mergeMyApps` in `shell.js`, after the desktop paints and on
   every apps refresh), never from `/api/apps`: `local: true`, `trust: 'sandbox'`, no permissions, an inline icon.
   `sanitizeApp` strips `local` from anything else, so a backend's list or a manifest cannot claim it.
2. The window loads `/local-app.html` like any sandboxed app (`sandbox` without `allow-same-origin`, the broker token
   in the fragment). That page has its own CSP: `default-src 'none'; script-src 'unsafe-inline' 'self';
   connect-src 'none'; img-src data: blob:` — inline code and the bridge, nothing from the network, not even from the
   device.
3. It asks the broker `app.doc`. The broker knows the app from the frame's token (never from the URL), answers only
   for a record the shell marked as the person's, reads the page through `nucleo-fs`, puts `/nucleo-app.js` first in
   its `<head>` (and drops any `<base>` or `<meta http-equiv>`), and the page writes it (`document.write`). The
   policy of step 2 covers the app from then on.
4. `app.i18n` for such an app reads its catalogs from its folder, the core catalogs as usual.

Measured in Chrome (`tests/browser/myapps.html`, and the Web edition behind its real headers): origin `null`,
`localStorage` and cookies throw, `fetch('/api/…')` and any network refused, an `<img>` from the device refused, the
parent unreachable, `NucleoApp.kv` and the strings work.

### The Web edition

The frame's request is not seen by the service worker (sandboxed), so the server serves `local-app.html` with the
same policy as a header: NucleoOS-Web `tools/intestazioni.py`, variant `app-locale` (`sandbox` + the CSP above, the
bridge as `<origin>/nucleo-app.js`, public like the store apps' bridge). The build leaves the page as it is
(`costruisci.INTATTE`: no `nw-boot.js`, no extracted script, the bridge not moved under the base). ANIMA there is the
pinned fork (`porta/sostituzioni/apps/anima`); its glue is the same as in `apps/anima`, with the server's model.

## The review

`review(pkg)` refuses, with a code the person reads in their language (`myapps_r_<code>`): the network (`fetch`,
XHR, WebSocket, EventSource, beacons), workers, browser storage and cookies, `/api/`, `import`/`export`, `eval` and
string timers, `window.open`/`location`/`history` changes, `parent`/`top`/`opener`, external URLs (`http(s)://`, `//`),
`<iframe>`/`<object>`/`<embed>`/`<base>`/`<meta http-equiv>`/`<form action>`, `<script src>` other than the bridge, a
page over 96 KB, `[data-i18n]` keys without a string, and (with the parser ANIMA has, acorn from Code Runner) a script
that does not parse. A `<link>` is dropped, not refused: it is what small models add most and it could only fail.

The review is the first wall, the frame is the second: a page that slips past the review still has no origin and no
network (the browser test installs one on purpose).

## Limits, said plainly

- Restoring a removed app from the Recycle Bin brings its folder back but not its line in the index: ask ANIMA to
  write it again.
- One page per app (no extra files, no assets beyond inline images); no camera, microphone or device features.
- The Web edition needs the network to open such an app (the sandboxed frame does not go through the service worker).
- Not yet tried on a Cardputer, P4 or Handheld with real firmware: the module uses only the file routes those
  backends already serve (`tests/editions.test.mjs` models them), and a device serves `local-app.html` like any shell
  file.

## Tests

`node --test tests/myapps.test.mjs` (requests in five languages, every review rule, compose, parse, install/update/
remove order, unreadable index, make with and without a model, describe, the broker's `app.doc`/`app.i18n` gates,
the folder in `OS_PRIVATE`, all strings in five languages). In Chrome: `python tests/browser/serve.py`, then
`/myapps.html` (title `PASS`). NucleoOS-Web: `pytest tests/test_costruisci.py -k pagina_delle_app`.
