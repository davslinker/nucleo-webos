# Contributing to the NucleoOS web OS

Contributions are welcome: bug reports, fixes, apps, translations, docs.

This repository is the **single source** of the NucleoOS web desktop. The Cardputer, Handheld,
P4 and Web editions consume a pinned copy of it; their copies are never edited by hand. Fix
something here once and every edition gets it.

## How to contribute

1. Open an issue first for anything non-trivial, so we can agree on the approach.
2. Fork, branch, keep changes focused, match the surrounding code style. Code, comments and
   commit messages are in **English**.
3. Anything a user reads ships in **all five device languages**: Italian, English, Spanish, French,
   German. Simplified Chinese (`zh`) is optional: a missing string falls back to English
   (see `docs/languages.md`).
4. A change to an `/api` endpoint starts in `contract/` and comes with conformance tests.
5. Platform differences go through capabilities (`/api/system/caps`), the app manifest
   (`platforms`, `requires`) or a build profile, never through copies of a file.
6. Open a pull request describing **what** changed and **why**, and tick the CLA box.

## Contributor License Agreement (required)

The web OS is offered under a **dual model**: free under the
[AGPL-3.0-or-later](LICENSE), and under separate **commercial licenses**
(see [COMMERCIAL.md](COMMERCIAL.md)). For that to work, the maintainer must be able to license
*all* of the code, including your contributions, under both.

**Every contribution is made under the [NucleoOS Contributor License Agreement](CLA.md).**
In short, by submitting a contribution you agree that:

- you wrote it, or you have the right to submit it;
- you grant the maintainer a perpetual, irrevocable license to use, distribute and
  **relicense** it, **including under commercial terms**, plus a patent license;
- it is also available to everyone under the AGPL-3.0-or-later;
- you keep your copyright.

If you cannot agree, please don't submit code; open an issue instead. Pull requests without the
CLA box ticked are not merged.

## License headers

Every source file starts with an SPDX identifier:

| File | Header |
|---|---|
| `.js`, `.css` | `/* SPDX-License-Identifier: AGPL-3.0-or-later */` |
| `.html` | `<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->` |
| `.py`, `.sh` | `# SPDX-License-Identifier: AGPL-3.0-or-later` |

JSON and binary files are exempt. `python tools/check_spdx.py` checks this, and CI runs it.

## Third-party code

Only components whose license is compatible with the AGPL-3.0-or-later (for example MIT, BSD,
Apache-2.0, MPL-2.0, LGPL, GPL-3.0, SIL OFL for fonts). Each one is listed in `THIRD_PARTY.md`
with its version, origin and license, and its license text stays next to its files.
No code under "noncommercial", "no derivatives" or other non-free terms.

## Security

Do not report vulnerabilities in public issues: see [SECURITY.md](SECURITY.md). Never commit keys,
tokens, passwords, network names, home addresses or personal data, not even in comments or examples.
