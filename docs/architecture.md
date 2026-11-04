# Architecture

One web OS, four very different machines (a Cardputer with a few sockets and no PSRAM, a P4 tablet, RK3326
handheld consoles, a browser or a cloud server). What keeps that possible is one rule: **dependencies point inward,
and every difference between machines lives at the edge.**

## The layers

```
 apps/<id>/          what the user sees: system apps (same origin) and store apps (sandboxed, no origin)
     │  uses only
 shell/ core         nucleo-fs  nucleo-shell  nucleo-user  nucleo-caps  nucleo-i18n  nucleo-archive  appbroker
     │  speaks only
 contract/           api.yaml, capabilities.json, roles.json: what any backend must answer
     │  implemented by
 backends            Cardputer and P4 firmware, the Handheld's server.py, the cloud server, NucleoOS Web's service
                     worker; the shared Python pieces live in contract/backends/ (users.py, archive.py)
```

| Rule | How it is enforced |
|---|---|
| An app never talks to the device directly: files through `nucleo-fs.js` (store apps: `NucleoApp.files`), the OS through `nucleo-shell.js` | `tests/files-layer.test.mjs`, the broker's method list |
| An app never asks which edition it runs on, only whether a capability exists | `Caps.has()`; `tests/neutral-wording.test.mjs` for what users read |
| A store app has no origin and reaches nothing the user did not hand it | sandboxed frame, per-frame broker token, `OS_PRIVATE` folders |
| The contract only grows; a route has a role before anyone can call it | `tools/contract/check_compat.py`, `tools/contract/check_roles.py` |
| No app reaches into another app's files | `tests/app-urls.test.mjs` |
| Edition differences are data (profiles, capability tables), not copies of files | `profiles/`, `shell/caps-fallback.json` |

## Inside a core module

Each core module is a factory with its I/O injected, and one default instance for the page:

```js
export function createFs({ fetchFn, caps, drives }) { … }        // the logic
const fs = createFs({ … the real fetch, the device's caps … });   // the page's instance
export default fs;
```

`createFs`, `createUser`, `createArchive`, `createTransport`, `createBroker`, `createOs` all follow it. The logic is
tested in Node against fakes of each backend's rules (`tests/editions.test.mjs`) and against real backends
(`tests/conformance/`); the browser-only part left untested is a thin shell around it.

## Backend pieces shared by every edition

`contract/backends/users.py` (accounts, sessions, roles, a file space per user) and `contract/backends/archive.py`
(the encrypted cloud archive's relay and signer) are standard-library Python, imported by the Handheld's server and
the cloud server. The firmware editions implement the same contract in C, checked by the same conformance suite.

## Where new code goes

- A device feature: a capability in `contract/capabilities.json`, a route in `api.yaml` with its role, then the app.
- Something two apps need: a core module, not a copy (`docs/core.md`).
- A difference between editions: a capability, a profile entry or a manifest field; an overlay file only as the last
  resort.

## Code that reads as written by someone who cares

Comments say why, not what happened (history goes in the commit). No emoji in code or interface text; icons are SVG.
Code and comments in English, everything a user reads in six languages ([languages.md](languages.md)). `tools/hygiene.mjs` holds the line: no file
may get worse, new files start clean.
