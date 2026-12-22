# Compatibility: every device, from any version, can update

Devices in users' hands run old firmware, and many never update it. The shared web OS must run on all of
them, and a device must be able to update from whatever it runs today. This page is the rule; the tools
named in it enforce it.

## Where skew can happen

| Edition | What updates | Can the web OS be newer than the backend? |
|---|---|---|
| Cardputer | firmware by OTA; web OS files on the SD (release payload, or pushed through the file API) | **yes**: the SD can be updated without the firmware, and an OTA can roll back |
| P4 | firmware by OTA; web OS under `sd/web` | **yes**, same reasons |
| Handheld | `server.py` and the web OS ship in **one** system update | no: they move together |
| Web | the service worker and the web OS are one deployment | no |

So the shell must work on **every released Cardputer and P4 firmware**, and on the Handheld server it ships
with.

## Supported versions (measured)

`tools/contract/versions.py` reads every release tag of the editions' repositories and checks, for each:
that the shell recognises the edition from that version's `/api/status`, and that it serves the core of
`contract/api.yaml`.

| Edition | Releases | Recognised + core | Oldest supported |
|---|---|---|---|
| Cardputer | 37 (v0.2.0 – v0.8.12) | 37 | **v0.2.0** (every release) |
| P4 | 88 (v1.1.55 – v1.2.201) | 88 | **v1.1.55** (every release) |
| Handheld | no release tags | — | ships together with its web OS |

Re-run it at every release of any edition; a release that drops out of "recognised + core" is a bug in
that release or in the shell, and it blocks the release.

## What the shell assumes about a device

- **Capabilities per version.** A device that answers `/api/system/caps` is believed. One that does not
  (every firmware released so far) gets the row of `shell/caps-fallback.json` for the version it reports in
  `/api/status`. The rows come from the releases themselves, so an old firmware is never told about a
  feature its release did not have. Examples measured: the P4 got `vault.sealed` only in 1.2.118 and
  `anima.device` in 1.1.119; no released Cardputer has `fs.append` (resumable writes): the Video Studio
  writes in one request there instead of corrupting the file.
- **An unreadable version** (a development build, a simulator reporting `0.0.0+0.gnogit`) or one older than
  every release gets only what EVERY release had. Fail closed: a hidden feature, never a broken one.
- **The 404 rule stays** as the last line: an endpoint that answers 404/405/501 is treated as absent.

## Old backends, run for real (`tests/compat/matrix.py`)

Today's web OS against the real backends of earlier versions (Cardputer: its device simulator at each
release; Handheld: the real `server.py` at commits across its history), 2026-10-27:

| Backend | Core contract | Recognised | Notes |
|---|---|---|---|
| Cardputer v0.2.0, v0.5.0, v0.7.0, v0.7.2, v0.7.5 | pass | yes | the simulators lack the native-game save route (the firmware has it) and v0.2.0's listed a missing folder differently from its firmware (verified in the firmware source: 404) |
| Handheld, current server | pass | yes | every claimed capability answers |
| Handheld, Oct 13–14 servers | pass | yes | lack peers, ROM and store routes added later: expected, they ship with their own web OS |
| Handheld, July servers | not run | — | fixed port and paths; ship with their own web OS |
| P4 | — | — | no simulator: every release checked from source by `versions.py` |

## Updating from an older web OS (what users already have)

A user who updates keeps everything the old web OS left behind: in the browser (service-worker caches,
localStorage, IndexedDB) and on the device (files under `/data`, apps installed from a store, files of the old
version that the installer does not delete). The new web OS must start from there.

| What | Rule | Enforced by |
|---|---|---|
| Shell caches | the new service worker deletes only the shell's own old versions (`nucleo-shell-v…`); caches other code owns (WebLLM's downloaded models, Forge models, wallpapers) survive | `tests/sw-update.test.mjs` |
| Browser storage and device paths | every key and `/data` path the old web OS of an edition used is still read, or moved by a migration | `tools/migration/data_keys.mjs OLD NEW` before an edition switches or ships |
| App versions | every app's `version_code` is above anything any edition or channel shipped, or a store would offer the old app back as an "update" | `tools/app_versions.py check` before a release |
| Files the new version no longer has | the Handheld installer extracts over the old tree and deletes nothing: a removed app stays on the card but is listed only if `registry/apps.json` names it; an old `.gz` older than its file is not served (`_gz_fresh`) | registry, server |

Handheld 2026-10-27 (the old `main` web OS against the shared build): no storage key or path lost except
`miei-fatti` (left out on purpose: it needs `anima.device`) and `nucleo.lang` in Library (a key nothing ever
wrote: the language is `anima.lang`).

## Rules for every change

1. **The contract only grows.** `tools/contract/check_compat.py` (CI) refuses: a path or method removed, a
   parameter removed, a new required parameter, a response field made required or removed, a capability
   removed or renamed. A capability is retired with `"deprecated": true` and removed only when no supported
   version uses it.
2. **Two releases to remove anything a device or an app relies on**: first ship the replacement and keep the
   old, then remove the old one in a later release, once the field has moved.
3. **New device features are capabilities.** Add the name to `contract/capabilities.json` first (a route
   marker, or `only` + a `code` regex if there is no route), regenerate with `tools/contract/versions.py`
   and `tools/contract/gen_caps.py`, and gate the feature with `Caps.has()`.
4. **Every backend implements `/api/system/caps`** when it next ships (`contract/backends/`). Firmware that has
   it describes itself; the fallback table then only serves the past.
5. **Tag every release**, Handheld included (`v<version>`): untagged versions cannot be described per version.
6. **Data formats only move forward with a migration** and a test; old data is never deleted
   (`docs/migrations.md`).
7. **App versions only go up**, above anything any edition ever shipped (`tools/app_versions.py`): a device
   updates only to a higher `version_code`.
8. **Before a release**: `versions.py` (all releases still supported), `tests/compat/matrix.py`, the
   conformance suite against the real device (`--read-only` on a device with data you care about).
