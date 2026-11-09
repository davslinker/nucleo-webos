# NucleoOS web OS

The web desktop of NucleoOS: shell, apps, translations and the `/api` contract that every
NucleoOS edition implements. One source, every edition:

| Edition | Device | Backend that serves this web OS |
|---|---|---|
| [NucleoOS](https://github.com/indecenti/NucleoOs) | M5Stack Cardputer (ESP32-S3) | firmware, C |
| [NucleoOS Handheld Edition](https://github.com/indecenti/NucleoOS-Handheld-Edition) | RK3326 handhelds (R36S, K36, R39Max…) | Python server |
| [NucleoOS P4](https://github.com/indecenti/NucleoOS-P4) | Guition ESP32-P4 7" | firmware, C++ |
| [NucleoOS Web](https://github.com/Index-Hub/NucleoOS-Web) | any browser | service worker |

Every edition runs this web OS from its pinned copy (`webos.lock`, `tools/webos-sync.py`), so an app written
here runs on all of them. **To write one, start with [docs/core.md](docs/core.md)**: the core modules (files,
OS services, strings, capabilities) carry every difference between the devices; the documentation index is
[docs/README.md](docs/README.md).

## How it fits together

- **`contract/`**: the `/api` specification, the capabilities, who may call what on a device with accounts
  (`roles.json`), and `backends/users.py`, the accounts module. A backend that passes `tests/conformance/` can run
  this web OS.
- **`shell/`, `apps/`, `i18n/`, `icons/`**: the code every edition shares, in six languages (Simplified Chinese in the browser only: [docs/languages.md](docs/languages.md))
  (it, en, es, fr, de). The core modules apps build on are in `shell/`: `nucleo-fs.js` (files),
  `nucleo-shell.js` (the OS around an app), `nucleo-app.js` (store apps), `nucleo-i18n.js`, `nucleo-caps.js`,
  `nucleo-user.js` (who is using it).
- **`profiles/`**: what each edition includes and how it is built (apps, base path, compression, an optional
  size budget).
- **`overlays/`**: reserved for files that would have to differ per edition. Empty, and `tools/build.py` does not
  apply overlays: differences go through capabilities and profiles.
- **`anima/`**: reserved for the intents and test phrases every ANIMA implementation will share
  (`../PIANO-BASE-COMUNE.md`). Empty for now.
- **`cli/`**: `nucleo`, the command line and MCP server for a device's files, built on the same `nucleo-fs.js`
  ([cli/README.md](cli/README.md)). Installed on its own (`npm install -g @nucleoos/cli`), never part of a device build.
- **`tools/`**: build and checks; **`tests/`**: unit, suite, conformance, compatibility (`docs/testing.md`).

Each edition pins a version of this repository in `webos.lock` and never edits its copy by hand.

## License

- Code: **[AGPL-3.0-or-later](LICENSE)**. Free for any use, commercial included, if you follow
  the AGPL.
- Closed products, hosted services without publishing source, preinstalled devices:
  **[commercial license](COMMERCIAL.md)**.
- Contributions: under the **[CLA](CLA.md)**, see [CONTRIBUTING.md](CONTRIBUTING.md).
- Name and logo: **[trademark policy](TRADEMARKS.md)**.

© 2026 indecenti
