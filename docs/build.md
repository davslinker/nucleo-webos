# Building an edition

`tools/build.py` turns this repository into the tree one edition puts on its device. The profile
(`profiles/<edition>.json`) says where things go; the capabilities decide which apps go.

```sh
python tools/build.py --profile cardputer --out dist/cardputer
python tools/build.py --profile handheld  --out dist/handheld
python tools/build.py --profile p4        --out dist/p4
python tools/build.py --profile web       --out dist/web --externals skip
```

`--externals DIR` is the folder that holds the repositories named in
`docs/migration/external-resources.json` (default: the parent of nucleo-webos, where the edition
repositories sit side by side). Each file is read at that repository's HEAD and checked against its size and
SHA-256; a mismatch stops the build. `--externals skip` leaves them out and lists them: the apps that use them
(anima, arcade, paint, video-studio) are then incomplete. `--out` is wiped first, but only if it is empty or a
previous build.

Only **tracked** files are built (`git ls-files`), read from the working tree. `build.json` records the commit
and how many tracked files had uncommitted changes; a new file ships once it is added to git.

## Profiles

| | Cardputer | Handheld | P4 | Web |
|---|---|---|---|---|
| Output root | the SD card | rootfs `shell/` + SD `apps/` | `/sdcard/web` | source tree for NucleoOS-Web |
| Shell in | `www/shell/` | `shell/` | the root | `shell/` |
| App files | `apps/<id>/www/<f>` | `apps/<id>/www/<f>` | `apps/<id>/<f>` (flat) | `apps/<id>/www/<f>` |
| `.gz` twins | js mjs css html json webmanifest svg wasm | html css js mjs json svg webmanifest txt map xml | html js mjs css json svg webmanifest txt md wasm | none |
| Base path | `/` | `/` | `/` | `/nucleo/` |
| Budget | 72 MiB (Arcade cores exempt) | - | - | - |

`manifest.json` always sits at `apps/<id>/`. Why each choice, with the server code it follows, is in the
profile's `why` fields. In short: every device server serves `<file>.gz` first when the browser accepts gzip
and the raw file for Range requests, so both ship; twins are gzip -9 with no name and mtime 0, written only
when smaller. The Handheld server ignores a twin older than its file: deploy must keep mtimes. NucleoOS-Web's
`tools/costruisci.py` makes its own twins and moves URLs under `/nucleo/`, so the web build has none and is
not rewritten here (`base` is recorded in `build.json`).

## Apps in each build

An app ships when every capability in its `caps.json` `requires` is in the edition's **newest** row of
`shell/caps-fallback.json`. The build prints the others with what they miss. Today:

- Cardputer: all but cast, console, library, roms, store.
- Handheld: all but automation-studio, dictation, ir-remote, miei-fatti, nearby, passkeys, swarm, voice-manager.
- P4: all but automation-studio, cast, console, dictation, ir-remote, library, mail, nearby, passkeys, roms,
  store, swarm, updates, voice-manager.
- Web: all but automation-studio, cast, dictation, ir-remote, mail, miei-fatti, nearby, passkeys, store, swarm,
  updates, voice-manager, wifi-scanner.

## Never shipped

On every edition (`NEVER_SHIPPED` in `tools/build.py`):

- `apps/<id>/caps.json`: build metadata, it decides which apps enter the build; nothing reads it at runtime.
- `apps/<id>/store.json`: channel metadata for `nucleoos-webapps-store`'s publishing tool.
- Anything in an app outside `manifest.json` and `www/` (`anima/local/` sources, `dj/test/`, `spreadsheet/test.mjs`).
- `apps/*/www/wasm/**`: decoder sources and build scripts (the built `.wasm` is in `www/`).
- Tests (`*.test.mjs`, `test/`, `tests/`), build scripts (`*.ps1`, `*.sh`, `*.py`), dotfiles (`.gitattributes`,
  `.npmignore`), committed `.gz` files (twins are generated), and `libunrar*` (its license is not free
  software, see `docs/migration/external-resources.json`).

On the Cardputer only: the heavy optional assets its own SD release leaves out (`models/`,
`vendor/onnxruntime-web`, `vendor/ffmpeg`, `vendor/wllama`, `forge/vendor`, `*.pcm/.gguf/.npy/.onnx`), installable
in-app.

## Service worker cache

`shell/sw.js` keeps `const CACHE = 'nucleo-shell-vNNN'`. The build appends the first 12 hex digits of a
SHA-256 over the shipped shell files (path and content, `sw.js` as in the repository), for example
`nucleo-shell-v161-3ff5f907d600`. Any shell change rolls the cache on installed browsers; an app change, a
rebuild or a different edition does not. Bump `vNNN` by hand only to force a roll without a content change.

## build.json

Next to the shell's `index.html` (served at `<base>build.json`): generator, edition, base, layout, commit,
uncommitted file count, profile SHA-256, the capability row used, cache name, the apps with version and
version_code, the apps left out, what was not shipped (counts per reason), each external resource's status,
file count, bytes, twins, the budget when there is one, and `hash`: a SHA-256 over every output file's path
and content. No timestamps: two builds of the same commit are byte-identical.

## App versions

A device installs an app only if its `version_code` is **higher** than the one it has. So:

> Every app's `version_code` here must be above every `version_code` any edition or channel ever shipped with
> different content. The same content may keep the same number.

`tools/app_versions.py` reads, for every app, the manifest each edition shipped at HEAD and at every release
tag (Cardputer and P4 tags; Handheld has none, so HEAD), and every commit of the signed channels
(`nucleoos-cardputer-store`, `nucleoos-webapps-store`). Content means the shipped files (the build's rules,
minus external resources) plus the manifest without its version fields, compared by git blob id.

```sh
python tools/app_versions.py report   # the table
python tools/app_versions.py check    # exit 1 if an app needs a bump, 2 if a source repository is missing
python tools/app_versions.py bump     # version_code = highest shipped + 1, version = highest version, patch + 1
```

`bump` is a release decision: run it when a release from this repository is near, then commit the manifests.
`app_versions.py` needs the sibling repositories, so **it is not in CI**; CI runs its logic on a fake history
(`tests/app_versions_test.py`) and the builds of every profile with `--externals skip` (`tests/build_test.py`).
