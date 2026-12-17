# Versions: one number for each thing that can change

Four editions run the same web OS on firmware of every age, and apps come from the system and from stores. Each of
those moves at its own pace, so each has its own number, written in exactly one place and checked by a tool.

| Number | What it says | Written in | Moves when | Checked by |
|---|---|---|---|---|
| **Web OS** `WEBOS` (semver, e.g. 1.0.0) | which release of this repository a device runs | `shell/nucleo-version.js`; tag `v<WEBOS>`; `CHANGELOG.md` section | a release of nucleo-webos | `tests/core-api.test.mjs` (semver, changelog), `build.json` `webos` |
| **Core level** `CORE` (integer) | what the core offers apps (`nucleo-fs`, `nucleo-shell`, `nucleo-pack`…) | `shell/nucleo-version.js`, `contract/core-api.json` (what each level added) | by one, when a core module gains something apps can use; never down | `node tools/core_api.mjs --check`, in CI through `tests/core-api.test.mjs` |
| **Contract** `CONTRACT` | the `/api` every backend serves | `contract/api.yaml` `info.version`, mirrored in `nucleo-version.js` | only with a new contract generation; routes are added within one | `tools/contract/check_compat.py` |
| **Capabilities** | what THIS device has (`device.mic`, `fs.append`…) | the device (`/api/system/caps`), or `shell/caps-fallback.json` per firmware version | with the firmware | `tools/contract/gen_caps.py --check`, `tools/contract/versions.py` |
| **Firmware / backend** | the edition's own release (Cardputer v0.8.x, P4 v1.2.x…) | each edition's repository, tag `v<version>` | that edition's release | `docs/compatibility.md` |
| **App** `version` + `version_code` | one app's release | `apps/<id>/manifest.json` | the app changed since it last shipped; only up | `tools/app_versions.py check` |
| **Edition pin** | which web OS an edition ships | the edition's `webos.lock` (commit, build hash, `webos`) | `webos-sync update` in that edition | `webos-sync check`, `tools/migration/drift.py` |
| **Shell cache** | which service-worker cache a browser holds | `shell/sw.js` `CACHE`, plus the build hash | every build | `tests/sw-update.test.mjs` |

## The rules

- **One place per number.** `WEBOS`, `CORE` and `CONTRACT` are written only in `shell/nucleo-version.js`; the build copies
  them into `build.json` (`webos`), the editions' `webos.lock` records them, Settings › About shows them.
- **The core only grows.** `contract/core-api.json` lists, level by level, every name the core modules export. A name may
  never disappear (an app built for it would break on the next update); a new name needs the next level:
  `node tools/core_api.mjs --add-level`, describe it, raise `CORE`. While a level is not released yet, additions join it.
- **Apps say which core they need, the same way they say which device they need.** A store app that uses something from
  core level 3 lists `"core.3"` in its `requires`. `Caps.has('core.3')`, `NucleoApp.caps.has('core.3')` and the store's
  filter (`store-client.js`) answer from this web OS; on an edition still running an older core the app is simply not
  offered. A device cannot claim a core level: one that lists `core.*` among its capabilities is ignored.
- **System apps need no `core.*`**: they ship with the core they were built against.
- **`min_os` in a manifest is the Cardputer store's firmware field** (the native channel); the web OS does not read it.
  Web apps use `requires` for the device and `core.<n>` for the web OS.
- **Releasing the web OS**: raise `WEBOS` (patch: fixes; minor: new core level or features; major: something an edition
  must adapt to), turn the changelog's "Unreleased" into `## <WEBOS>`, tag `v<WEBOS>`, then `webos-sync update` in each
  edition. `docs/compatibility.md` "Before a release" still applies.

## Levels so far

| Core | Web OS | Adds |
|---|---|---|
| 1 | — (2026-10-28, the editions' switch) | files (`nucleo-fs`), the OS around an app (`nucleo-shell`), five languages (`nucleo-i18n`), capabilities (`nucleo-caps`) |
| 2 | — (2026-10-29) | accounts (`nucleo-user`), the encrypted cloud archive (`nucleo-archive`), the Recycle Bin in the file layer |
| 3 | 1.0.0 | every archive format (`nucleo-pack`, `nucleo-zip`), the OS context menu (`nucleo-menu`), Open with, the version module, core levels as capabilities |
| 4 | — (unreleased) | the person's own apps (`nucleo-myapps`, [myapps.md](myapps.md)): written on request, reviewed, installed in their folder, run without an origin; browser-only display languages over the device's own (`nucleo-i18n` `DEVICE_LANGS`, `deviceLang`, `fromDevice`: Simplified Chinese) |
| 5 | — (unreleased) | the OS clipboard history as a chooser (`nucleo-shell` `pickClip`; store apps `clipboard.pick`), File Commander drops for apps without an origin (`file.dropTarget`), `ai.complete` answers up to 1024 tokens ([sandboxed-apps.md](sandboxed-apps.md)) |
