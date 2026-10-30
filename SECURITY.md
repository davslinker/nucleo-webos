# Security policy

The NucleoOS web OS is served by devices on a home network (Cardputer, P4, handheld consoles) and by
servers on the internet (the cloud edition). It reads and writes the user's files, holds AI keys, runs
third-party store apps and, on devices with accounts, separates several people. Reports are taken seriously.

## Reporting a vulnerability

**Do not open a public issue.** Report it privately on GitHub:
<https://github.com/indecenti/nucleo-webos/security/advisories/new>
(the repository's **Security** tab, **Report a vulnerability**). Include the edition and version
(Settings, or `GET /api/status`), and the steps to reproduce. Reports in Italian, Spanish, French or German
are welcome. Once a fix is released the advisory is published with credit, unless you prefer otherwise.

## Supported versions

The latest release of this repository and the copy each edition pins in its `webos.lock`. Devices on older
firmware keep receiving the current web OS (`docs/compatibility.md`), so a fix here reaches them.

## Scope

In scope: the shell and the apps in this repository, the `/api` contract (`contract/`), the accounts module
(`contract/backends/users.py`) and the build tools. Each edition's own backend (firmware, the Handheld's
server, the cloud server) has its own policy in its repository.

## What is in place, and what checks it

| Area | Defence | Checked by |
|---|---|---|
| Store apps | run in sandboxed frames with no origin; reach the device only through the shell's broker, inside the folders their signed manifest declares; packages are signed (ECDSA) and checked by the store client at install, and again before every load where the device serves them from the network (the cloud) | `tests/appbroker.test.mjs`, `tests/sandboxed-apps.test.mjs`, `tests/store-client.test.mjs` |
| Files | one layer (`nucleo-fs.js`): atomic writes, normalised paths that never climb above the root; a device's error reason reaches apps only as a plain word; overwrite never replaces a folder; the Recycle Bin deletes only inside itself | `tests/files-layer.test.mjs`, `tests/nucleo-fs.test.mjs`, `tests/security-hardening.test.mjs`, conformance |
| Archives | one layer (`nucleo-pack.js`, `nucleo-zip.js`; libarchive built from pinned sources, no OpenSSL): names that would leave the destination, links and devices never written; bombs stopped while decompressing; nothing replaced unless the user confirmed that name, whatever its case; a ZIP that lists one name and holds another refused; the engine runs in a worker, one entry in memory at a time | `tests/nucleo-pack.test.mjs`, `tests/nucleo-zip.test.mjs`, `tests/security-hardening.test.mjs` |
| The person's own apps (written by a model on request) | the model only proposes a page: OS code reviews it (no network, storage, `/api`, imports, eval, navigation, parent, external URLs) and installs it only after the person saw it with its code, in their private folder (`OS_PRIVATE`), the index last, versions only up, never a system or store id; it runs without an origin in `/local-app.html`, whose CSP admits inline code and the bridge and nothing from the network | `tests/myapps.test.mjs`, `tests/browser/myapps.html` |
| Opening files | the user's choice, the OS table, then the apps that declare the type; a store app never takes an active type or one the OS assigns to an app not installed; a sandboxed app is handed a file only where the Open sheet could have given it one (never the OS's private folders, never through a shortcut) | `tests/nucleo-assoc.test.mjs`, `tests/open-with.test.mjs`, `tests/security-hardening.test.mjs` |
| System apps | take commands only from the shell (same origin, the window that holds them); File Commander pastes only what the OS clipboard holds, never from the system folders; outside the shell an active file is downloaded, not shown | `tests/suite/file-commander-shell.test.mjs`, `tests/security-hardening.test.mjs` |
| Versions | the core's API only grows (`contract/core-api.json`); a device cannot claim a core level | `tests/core-api.test.mjs`, `tests/caps.test.mjs` |
| Accounts | server-side, deny-by-default roles per route; per-user file spaces resolved on the server; scrypt, throttled sign-in, HttpOnly SameSite=Strict cookies, Origin check; the first administrator needs proof of possession | `tests/users_test.py`, `tools/contract/check_roles.py`, `tests/users-conformance.test.mjs` |
| Pairing (devices without accounts) | the PIN is read on the device or spoken by it, never sent to a browser; attempts are throttled per address | each edition's backend tests |
| Secrets in the repository | no keys, tokens or personal data, not even in examples | `tools/check_secrets.py` (pre-commit and CI) |
| Third-party code | only AGPL-compatible licences, listed with their origin | `THIRD_PARTY.md`, review |

Known limits are written where they apply, for example: browser storage separates the people sharing one
browser but is not secret from someone with its developer tools (`docs/multiuser.md`).
