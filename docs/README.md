# Documentation

Start with **[core.md](core.md)**: how to write an app once for every device, and which core module does what.

## Writing apps

| Document | What's in it |
|---|---|
| [core.md](core.md) | the core modules, what they guarantee, a system app and a store app from scratch |
| [files.md](files.md) | `/nucleo-fs.js` and `NucleoApp.files`: atomic writes, space checks, the Open/Save sheet, handles, an app's own folder |
| [shell-services.md](shell-services.md) | `/nucleo-shell.js`: theme, device status, opening apps and files, dialogs, toasts, clipboard — and what comes next |
| [sandboxed-apps.md](sandboxed-apps.md) | store apps without an origin: `/nucleo-app.js`, the broker's methods and limits |
| [capabilities.md](capabilities.md) | GENERATED: the capability vocabulary and which edition has what |

## Shipping

| Document | What's in it |
|---|---|
| [build.md](build.md) | building the web OS for one edition (`tools/build.py`, `profiles/`) |
| [compatibility.md](compatibility.md) | the promise to devices on old firmware, and the checks before a release |
| [migrations.md](migrations.md) | moving stored data to a new format without losing any |
| [testing.md](testing.md) | the test layers, what each covers on which edition, how to run them |
| [../contract/README.md](../contract/README.md) | the `/api` contract every backend serves, and conformance tests |

## History

| Document | What's in it |
|---|---|
| [migration/shell.md](migration/shell.md) | phase 1: how the three shells were merged |
| [migration/apps.md](migration/apps.md) | phase 2: how the 55 apps were merged |

Rules for changes (licence, five languages, no secrets, tests to run): `../CONTRIBUTING.md` and
`../.claude/skills/nucleo-webos/SKILL.md`.
