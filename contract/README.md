# The /api contract

What a backend must serve for the shared web OS to run on it, and how a device says what it can do.

| File | What |
|---|---|
| `api.yaml` | OpenAPI 3.1: the **core** every backend serves, and `GET /api/system/caps` |
| `capabilities.json` | the capability vocabulary: for each name, the routes that mark it and the documented exceptions |
| `routes.json` | GENERATED from each edition's COMMITTED source (never another session's unfinished work): routes each backend registers, and the ones the web OS calls. `python tools/contract/extract_routes.py` (`--check` to see if it is stale; needs the edition repositories, so not in CI) |
| `backends/` | reference implementations of `/api/system/caps` for each backend; `users.py`, the accounts module every backend with `users.multi` imports |
| `roles.json` | who may call each route on a device with accounts (public / user / admin, admin by default); `tools/contract/check_roles.py` keeps it complete |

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

32 checks: `/api/system/caps` shape and names, status, pairing state, apps, associations, an honest 404
for unknown routes, ANIMA, the file API inside a throw-away folder and the core file layer (`nucleo-fs.js`) on
that backend (`--read-only` skips the last two groups).

Results (all run locally, none on hardware):

| Backend | When, how | Required checks | `/api/system/caps` |
|---|---|---|---|
| Handheld | 2026-10-29, the real `server.py` at Handheld 4eb5a59 on a throw-away tree (`tests/conformance/start_handheld.py`) | 32/32 | **served** (since a3aac0e) |
| Cardputer | 2026-10-27, its device simulator (`tools/serve-shell.mjs` from a copy of the repo) | all pass | not served: the fallback table |
| Web | 2026-10-27, a build of NucleoOS Web in Chrome, the suite run inside the page | all pass | served since NucleoOS-Web c441745; suite not re-run since |
| P4 | — | not run | not served; no simulator: needs a board on the network |

The edition fingerprint used by the fallback was checked against the live `/api/status` of the
Cardputer simulator, the Handheld server and the Web build, not only against copied shapes.

## Accounts (users.multi)

A device with accounts (docs/multiuser.md) imports `backends/users.py`: it answers the `/api/auth/*` and
`/api/users*` routes, decides every other route by `roles.json` (`gate`), and turns the file API's logical paths
into the signed-in user's own folders (`resolve`). The wiring, in 150 lines: `tests/conformance/users_ref_server.py`.

```sh
node tests/conformance/conformance.mjs http://<device> --users-admin name:password
```

adds 18 checks: wrong password and unknown name answered alike, two throw-away accounts that cannot see each
other's files (nor can the administrator), 401 without a session, 403 on administrator routes for a user, 403
for a cross-site POST, the cookie dead after sign-out. It creates and erases two `conf-*` accounts. On such a
device the core checks above need `--cookie` of a signed-in user: without one, protected and unknown routes
answer 401 before 404. Run on 2026-10-29 against the reference wiring only (`tests/users-conformance.test.mjs`,
in CI); no edition has accounts yet.

## Probes replaced

The shell and every app decide device features with `Caps.has()` (sandboxed apps: `NucleoApp.caps.has`).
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
