# Testing: every edition, before any device sees a change

The web OS ships to a Cardputer, a P4 tablet, RK3326 handheld consoles and the browser (Web/cloud). A change is
tested against all four here, in layers, from the fastest to the closest to a real device.

| Layer | What it proves | Editions | Run |
|---|---|---|---|
| Unit | the core modules on their own: broker, nucleo-fs, nucleo-shell, nucleo-user, store client, migrations, caps; and the accounts backend module (`python -m unittest discover -s tests -p users_test.py`, its conformance against the reference wiring in `users-conformance.test.mjs`) | all (pure code) | `node --test tests/*.test.mjs` |
| Edition models | the core file layer against a model of EACH backend's `/api/fs`, rules taken from its source (cited in the file): move onto a file, missing folders, path limits, append, full card, a cut write | Cardputer, P4, Handheld, Web | `node --test tests/editions.test.mjs` |
| Ported host suite | ~50 files, ~390 tests that used to live in the Cardputer repository: terminal, agent, ANIMA, control centre, shell modules, app shortcuts, game saves — on the one source | all | `node --test tests/suite/*.test.mjs` |
| Guards | no app talks to `/api/fs` by hand (also through a concatenated route), no native dialog, no own status polling, no dead theme listener, no edition name in user text, no URL to `/apps/<id>/www/…` and no cross-app script that does not exist (`app-urls`), everything the desktop imports to start is precached (`sw-precache`), the shell's association seed agrees with `associations.json` | all | part of `tests/*.test.mjs` |
| Builds | each edition's build has the core modules (and their `.gz` twins where the device serves them), no Store-only app built in, deterministic output | all four profiles | `python tests/build_test.py` |
| Conformance | a REAL backend serves the contract, including the core file layer's scenarios on it | any device, simulator or server | `node tests/conformance/conformance.mjs http://<device>` (`--read-only` on a device with data) |
| Compatibility matrix | today's web OS on the backends users run: the Cardputer simulator at every release tag, the Handheld's real `server.py` across its history | Cardputer, Handheld (P4: from source, `contract/versions.json`) | `python tests/compat/matrix.py [--quick]`; it writes `tests/compat/last-run.json`, kept in git as the record of the last run |
| Browser | a sandboxed store app with the shell's broker and the Open/Save sheet (`harness.html?app=<id>&sheet=1`), every app starting without a script error (`smoke.html`), the person's own apps in `/local-app.html` and the walls around one that slipped past the review (`myapps.html`) | the browser | `python tests/browser/serve.py`, then Chrome |
| Web edition | the service worker IS the backend: the same conformance runs in a page of a NucleoOS-Web build (`runConformance` with that page's fetch) | Web | NucleoOS-Web `tools/servi.py` + Chrome |

Before a change is done: the commands in `.claude/skills/nucleo-webos/SKILL.md`, plus the layers above that
cover what it touched. Say plainly which ones did not run (no device on the network, no browser run).

## Adding a test

- A rule of one edition's backend → `tests/editions.test.mjs`, in that edition's model, with the source line it
  comes from.
- A behaviour of an app → `tests/suite/`, driving the app's own script (see `app-shortcuts.test.mjs`, which runs
  it in `node:vm` with the real core modules bound to fakes: `createFs`, `createOs`).
- Something a real backend must do → `tests/conformance/conformance.mjs`: it then runs on every device, the
  simulator matrix and the Web edition.
