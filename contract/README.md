# The /api contract

What a backend must serve for the shared web OS to run on it, and how a device says what it can do.

| File | What |
|---|---|
| `api.yaml` | OpenAPI 3.1: the **core** every backend serves, and `GET /api/system/caps` |
| `capabilities.json` | the capability vocabulary: for each name, the routes that mark it and the documented exceptions |
| `routes.json` | GENERATED: routes each backend registers today, and the ones the web OS calls (`tools/contract/extract_routes.py`) |
| `backends/` | reference implementations of `/api/system/caps` for each backend |

Generated from these: `shell/caps-fallback.json` (`tools/contract/gen_caps.py`) and the tables in
`docs/capabilities.md`.

## How a client decides

`shell/nucleo-caps.js` (curated apps import it; sandboxed apps ask the broker, `sys.caps`):

1. `GET /api/system/caps`, cached for the browser session.
2. A device that predates it (404): the edition is recognised from `/api/status`, and its list read from
   `/caps-fallback.json`. Exact for firmware already shipped: shipped firmware never changes its routes.
3. Nothing recognised: no capability. Features stay hidden; nothing breaks.

A capability says a feature **exists**. Live state (the console's native shell is running, so the pad is
free) is still read from the feature's own endpoint, after the capability says it exists.

## Conformance

```sh
node tests/conformance/conformance.mjs http://<device> [--cookie "name=value"] [--read-only]
```

19 checks: `/api/system/caps` shape and names, status, pairing state, apps, associations, an honest 404
for unknown routes, ANIMA, and the full file API inside a throw-away folder (`--read-only` skips it).

Results on 2026-10-27 (all run locally, none on hardware):

| Backend | How it was run | Required checks | `/api/system/caps` |
|---|---|---|---|
| Cardputer | its device simulator (`tools/serve-shell.mjs` from a copy of the repo) | all pass | missing (fallback) |
| Handheld | the real `server.py` on a throw-away tree (`tests/conformance/start_handheld.py`) | all pass | missing (fallback); with `backends/handheld.py` applied to a copy: **passes** |
| Web | a build of NucleoOS Web in Chrome, the suite run inside the page | all pass | missing (fallback); with `backends/web.js` applied to a copy: **passes** |
| P4 | — | not run | no simulator: needs a board on the network |

The edition fingerprint used by the fallback was checked against the live `/api/status` of the
Cardputer simulator, the Handheld server and the Web build, not only against copied shapes.

## Probes replaced

The shell and all 56 apps now decide device features with `Caps.has()` (sandboxed apps: `NucleoApp.caps.has`).
Before, the shell and the apps sent their own probes (`/api/rec/status`, `/api/pad/state`, `/api/pty/caps`,
`/api/backup/restore`, the `ota` block of `/api/status`...). Now a missing capability means no request at all,
and apps that assumed their device (nearby, voice-manager, cast, console, library, roms, store, passkeys, mail,
wifi-scanner, ir-remote, updates) show a translated "not available on this device" instead of polling or failing.
The old "404/405/501 means absent" handling stays as a second line of defence. Still not behind a capability, on
purpose: ANIMA's own `/api/anima*` (the Handheld runs `/api/anima/act` without `anima.device`), the AI relay
`/api/llm` (decided by the shell's AI routing), the terminal's `screen` command.

Checks after the change: the 69 Cardputer host tests give the same results as on the original apps (except the
old copy of the broker test, updated here on purpose); Handheld's anima and spreadsheet tests pass, its AI test
differs by design as in phase 1.

The Cardputer simulator is not the firmware: run the suite against a real Cardputer and a real P4 before
switching them (phase 4), `--read-only` if the device holds data you care about.
