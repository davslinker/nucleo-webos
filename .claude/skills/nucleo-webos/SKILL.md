---
name: nucleo-webos
description: Rules and workflow for ANY change to the NucleoOS web OS — the shared shell, web apps, translations, the /api contract, capabilities, the web apps channel — in nucleo-webos or in an edition's copy (NucleoOs/web/shell, NucleoOs/apps, NucleoOS-Handheld-Edition/nucleos-webos, NucleoOS-P4/sd/web). Use it before editing or reviewing a web app or the shell, adding an /api endpoint or a device feature (microphone, joypad, IR, terminal...), changing a stored format, releasing, or bringing an edition's changes in. Covers compatibility with devices on old firmware, capabilities instead of probes, sandboxed channel apps, five languages, licensing and no-secrets rules, and the checks to run before calling it done.
---

# NucleoOS web OS: how to change it without breaking anyone

One web OS serves four editions: Cardputer (ESP32-S3), Handheld (RK3326 consoles), P4 (ESP32-P4 tablet),
Web (browser only). Its single source is **nucleo-webos**. Devices in users' hands run OLD firmware and
must keep working and keep updating. Every rule below exists because of that.

## Where a change goes

- Shell, apps, translations, contract: **in nucleo-webos**. An edition's copy is edited only if that
  edition has not switched yet (phase 4) — then note it in `nucleo-webos/PENDING.md` right away, and
  whoever works on nucleo-webos brings it in with `python tools/migration/drift.py` + `catchup.py <edition>`.
- After an edition switches, its copy is never edited by hand (`webos.lock`).
- Backend code (firmware, server.py, sw.js) stays in each edition's repo, and follows the contract.

## The rules

1. **Device features are capabilities, never edition names or ad-hoc probes.**
   `import Caps from '/nucleo-caps.js'; if (await Caps.has('device.mic')) …` (sandboxed channel apps:
   `NucleoApp.caps.has`). A capability says the feature EXISTS; read its live state from its own endpoint
   after. Browser features (getUserMedia, Gamepad API, WebGPU) are not capabilities. New capability:
   `contract/capabilities.json` first, then `python tools/contract/versions.py` and
   `python tools/contract/gen_caps.py`. Declare `requires`/`uses` in `apps/<id>/caps.json`.
   A new `/api` route also gets its role in `contract/roles.json` (public / user / admin) for devices with
   accounts: `python tools/contract/check_roles.py`. Never widen the public set without saying why.
2. **Never delete a feature of one edition, never switch it on everywhere.** Gate it.
3. **The contract only grows** (`contract/api.yaml`, `docs/compatibility.md`). No removed path, method,
   parameter or field; no new required parameter; no removed capability (`"deprecated": true`). Removing
   anything a device relies on takes two releases. `tools/contract/check_compat.py` enforces it in CI.
4. **Old firmware is the norm.** The fallback table describes every released version; an unreadable
   version gets only what every release had. Keep the 404/405/501-means-absent handling as a second line.
5. **Stored formats move forward with a migration + test**, never deleting old data (`docs/migrations.md`,
   `shell/migrations.js`).
6. **App versions only go up**, above anything any edition shipped (`tools/app_versions.py`).
7. **Channel apps are born sandboxed**: no localStorage, no module imports from `/…`, no direct `/api`;
   use `/nucleo-app.js` (`NucleoApp.kv`, `.t`, `.caps`, `.onLang`, `.onTheme`) — `docs/sandboxed-apps.md`.
8. **The disk through one layer.** System apps and the shell use `import fs from '/nucleo-fs.js'`, store apps
   `NucleoApp.files`; never `fetch('/api/fs/…')` by hand (atomic replace, space check, resumable writes and
   one error vocabulary live there, `docs/files.md`). `tests/files-layer.test.mjs` refuses new direct calls.
9. **Six languages** (it, en, es, fr, de, zh) for every user-facing string, same keys in every file — catalogs,
   tables in code (`tests/i18n-inline-langs.test.mjs`) and the manual. zh is a browser-only language over the device's
   English: post `I18N.deviceLang()` to the device, read it through `I18N.fromDevice()` (`docs/languages.md`).
   Text shown to the user or sent to a model says **"the device"** (il dispositivo, el dispositivo,
   l'appareil, das Gerät), never an edition's name or its hardware (no "Cardputer", no "512 KB"): the same
   text runs on every edition (`tests/neutral-wording.test.mjs`). Only a format named after a screen
   ("Cardputer 240×135") keeps the name.
10. **Licensing**: own code is AGPL-3.0-or-later with an SPDX header; third-party code stays in `vendor/`,
   `emulatorjs/`, `vosk/` with its license and a row in `THIRD_PARTY.md`; nothing non-free (libunrar is
   kept out on purpose); contributions only under the CLA. Do not edit LICENSE, COMMERCIAL.md, CLA.md,
   TRADEMARKS.md unless the owner asks.
11. **No secrets or personal data, ever** — not in code, comments, examples or commits.
    `tools/check_secrets.py` runs before every commit (pre-commit hook) and in CI; the owner's private
    word list lives outside every repo (`~/.nucleo/sensitive-words.txt`).
12. **Commits** are authored by the owner's git identity only: no Claude/Anthropic attribution anywhere.
    Never push without the owner's explicit go-ahead.

## Before calling a change done

```sh
python tools/check_spdx.py
python tools/check_secrets.py
python tools/contract/gen_caps.py --check
python tools/contract/check_compat.py
python tools/contract/check_roles.py
python tools/contract/extract_routes.py --check   # needs the edition repos next to this one: not in CI
node --test tests/*.test.mjs
python tests/build_test.py                       # if the build or an app's files changed
python tools/migration/drift.py                  # nothing committed by an edition left behind
```

Before an edition switches or ships a build: `python tools/app_versions.py check` (no app below what was
ever shipped) and `node tools/migration/data_keys.mjs <old web OS> <build>` (no user data left unread);
the shell's service worker deletes only its own old caches (`tests/sw-update.test.mjs`).

And, for anything that touches an edition's behaviour: run that edition's own host tests on a copy with
the change (see `docs/migration/apps.md`), and `node tests/conformance/conformance.mjs http://<device>`
against a real device (`--read-only` if it holds data). Releasing: `docs/compatibility.md` "Before a
release" and `docs/build.md`. Say plainly what was not verified (no device, no browser run).

## Where things are

| What | Where |
|---|---|
| Plan and phases | `CLAUDE.md`, `../PIANO-BASE-COMUNE.md` |
| Contract, vocabulary, per-version table | `contract/`, `docs/capabilities.md`, `shell/caps-fallback.json` |
| Compatibility policy, supported versions | `docs/compatibility.md`, `contract/versions.json` |
| Sandboxed apps runtime | `shell/appbroker.js`, `shell/nucleo-app.js`, `docs/sandboxed-apps.md` |
| Build per edition, versions | `tools/build.py`, `profiles/`, `tools/app_versions.py`, `docs/build.md` |
| Data migrations | `shell/migrations.js`, `docs/migrations.md` |
| Accounts, roles, per-user files | `docs/multiuser.md`, `contract/roles.json`, `contract/backends/users.py` |
| Merges and catch-ups | `tools/migration/`, `docs/migration/` |
| Web apps channel (signed) | `../nucleoos-webapps-store` (`docs/format.md`, `docs/client.md`) |
