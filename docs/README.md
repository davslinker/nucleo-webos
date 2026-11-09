# Documentation

Start with **[core.md](core.md)**: how to write an app once for every device, and which core module does what.
The rules that keep it that way: **[architecture.md](architecture.md)**.

## Writing apps

| Document | What's in it |
|---|---|
| [core.md](core.md) | the core modules, what they guarantee, a system app and a store app from scratch |
| [files.md](files.md) | `/nucleo-fs.js` and `NucleoApp.files`: atomic writes, space checks, the Open/Save sheet, handles, an app's own folder |
| [shell-services.md](shell-services.md) | `/nucleo-shell.js`: theme, device status, opening apps and files, dialogs, toasts, clipboard — and what comes next |
| [sandboxed-apps.md](sandboxed-apps.md) | store apps without an origin: `/nucleo-app.js`, the broker's methods and limits |
| [myapps.md](myapps.md) | the person's own apps: "write me an app" in ANIMA, the review, the install in their folder, how such an app runs |
| [capabilities.md](capabilities.md) | GENERATED: the capability vocabulary and which edition has what |
| [languages.md](languages.md) | the six languages: where the words are, what the device stores (`DEVICE_LANGS`), the guards, adding one |
| [user/README.md](user/README.md) | the user manual the Help app shows: written here in six languages, filtered by what the device can do |

## Tools

| Document | What's in it |
|---|---|
| [../cli/README.md](../cli/README.md) | `nucleo`: the device's files from a terminal or a script, and `nucleo mcp` for AI assistants — on the same core file layer as the shell |

## Shipping

| Document | What's in it |
|---|---|
| [versions.md](versions.md) | every version number (web OS, core level, contract, capabilities, apps, edition pins): where each is written, when it moves, what checks it |
| [build.md](build.md) | building the web OS for one edition (`tools/build.py`, `profiles/`) |
| [compatibility.md](compatibility.md) | the promise to devices on old firmware, and the checks before a release |
| [migrations.md](migrations.md) | moving stored data to a new format without losing any |
| [testing.md](testing.md) | the test layers, what each covers on which edition, how to run them |
| [../contract/README.md](../contract/README.md) | the `/api` contract every backend serves, and conformance tests |
| [multiuser.md](multiuser.md) | accounts and administrator: per-user file spaces, roles, sign-in, Settings › Accounts, the wizard step |
| [cloud-archive.md](cloud-archive.md) | the encrypted cloud archive (Cloudflare R2): the `/r2` drive, one archive per user, relay or signed URLs |
| [shell-cache-log.md](shell-cache-log.md) | why the service worker's cache version was rolled, version by version |

## History

| Document | What's in it |
|---|---|
| [migration/shell.md](migration/shell.md) | phase 1: how the three shells were merged |
| [migration/apps.md](migration/apps.md) | phase 2: how the 55 apps were merged |

Rules for changes (licence, six languages, no secrets, tests to run): `../CONTRIBUTING.md` and
`../.claude/skills/nucleo-webos/SKILL.md`.
