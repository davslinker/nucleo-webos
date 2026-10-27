# Apps merge (phase 2)

Merged on 2026-10-27 into `apps/`: 55 apps from the three editions, plus `scoreboard` (the first channel
app). Script: `tools/migration/merge_apps.py`. Sources, git HEAD only:

| Edition | Copy | Commit |
|---|---|---|
| Cardputer (CP) | `NucleoOs/apps` | `b7d86da9` |
| Handheld (HH) | `NucleoOS-Handheld-Edition/nucleos-webos/apps` | `373d36c` |
| P4 | `NucleoOS-P4/sd/web/apps` (flat: files map to `www/`) | `ed362041` |

Uncommitted work found in the editions' working trees was NOT merged; it is listed in `PENDING.md`.

## Method

Same as the shell (`docs/migration/shell.md`): start from CP, apply only what HH and P4 changed after
copying each file. 775 files, 289 conflict hunks, resolved by five reviewers in parallel (settings 90,
AI apps 60, system apps 59, media 56, rest 24). Every silent merge was reviewed too.

The same three lessons as the shell, larger:
1. **Silent merges broke the Cardputer** in at least seven apps (settings, ssh, system-monitor, mail,
   updates, games, miei-fatti): HH had removed code the Cardputer needs, and the merge applied the
   removal without a conflict. Those apps were rebuilt from CP with HH/P4 intent added on top.
2. **One dangerous change was caught.** HH's file-commander chose the server-side trash from the folder
   name (roms/media/sd2). Merged as is, a folder called "media" on a Cardputer or a P4 would have been
   deleted for real. The server trash is now used only when `/api/fs/stat` says `trash: true`.
3. **Features HH had from its first commit** (audio and the Sources menu in video-player, MP3
   transcription in the browser in recorder) are invisible to a 3-way merge that starts from CP. They
   were ported by hand.

## Device features

The rule (from the owner, 2026-10-27): apps that use a feature of one device (the Cardputer's
microphone, the R36's joypad...) keep it, and it switches itself on only where the device answers. Never
deleted, never enabled everywhere. Vocabulary and per-app table: `docs/capabilities.md`. Every app has
`apps/<id>/caps.json`.

Examples:
- recorder: browser microphone everywhere; the Cardputer's own microphone only if `/api/rec/status`
  answers.
- games: browser Gamepad API everywhere; NucleoPad (the console's joypad) only if `/api/pad/state`
  answers with `core: true`. Before, the pad prompt showed everywhere and on Web the socket retried forever.
- anima, agent: console skills, cheats and game launching only if `/api/library/rev` answers.
- settings: each section appears where its endpoint answers; on the Cardputer, whose routes are
  POST-only, from `ota.running` in `/api/status`.
- video-player: the Sources menu only when there is more than one source.

## Found in the editions (bugs, not merge issues)

- **P4 ships three dead apps**: `ir-remote`, `nearby` and `voice-manager` are enabled in
  `sd/web/apps.json`, but the P4 backend has no `/api/ir*`, `/api/link*` or `/api/voice*`. nearby polls
  missing endpoints every 2.5 s and 5 s. With `caps.json` + build profiles they are no longer shipped there.
- **P4 updates and mail** have no backend (`/api/ota`, `/api/mail/*`) either: same treatment.

## Verification

- 0 conflict markers; `node --check` on every own `.js`/`.mjs` and inline module; every JSON parses;
  the five i18n catalogs of each app have identical key sets (several hundred keys translated into
  es/fr/de, P4 often had only it/en).
- **Cardputer suite, 69 host tests**, run on the original apps and on the merged ones: same results,
  except `shell-appbroker` (the old copy of the broker test, intentionally updated in
  `tests/appbroker.test.mjs`). `app-resource-guard` found that the five HH-only apps lacked the resource
  guard: added. The 6 tests that fail on the original too need the firmware tree.
- **Handheld tests**: `anima` passes (one assertion reworded: CP and HH fixed the same reply-language
  bug differently, the merged Italian prompt is CP's); `spreadsheet` passes; `ai` differs by design (see
  the shell report); `settings` is tied to HH's old i18n module (`www/i18n.js`, removed) and must be
  rewritten for the shared structure when HH switches.
- Reviewers ran app tests and manual checks in the Cardputer simulator, and in fake HH/P4 backends
  they wrote (their answers are invented, not the real server or firmware).
- **Not checked on any real device.** Each edition is verified on hardware when it switches (phase 4).

## External resources

50 third-party binaries (185 MB: ANIMA's speech models and in-browser LLM wasm, Paint's ONNX runtime,
Video Studio's ffmpeg, Arcade's emulator cores) are not in git. `docs/migration/external-resources.json`
lists each with size, SHA-256 and where the bytes are today. The build must fetch and verify them
(NucleoOS-Web already does this for EmulatorJS: `porta/risorse.json`). Until then, apps that need them
are incomplete in this repository.

## Licenses

Third-party code under `vendor/`, `emulatorjs/` and `vosk/` keeps its own license and has no AGPL
header (`THIRD_PARTY.md`). `anima/www/edit-replace.js`, a port of MIT code, is
`AGPL-3.0-or-later AND MIT`. To check before any release: the ffmpeg core's build options, and
`libunrar` in arcade, whose license is not a free-software license.

## Open points

- **Versions**: several apps have the same `version_code` in different editions with different
  content. At the first release from this repository every app gets a version above the highest
  any edition shipped, or devices with that number will not update.
- **`www/wasm/`** in video-player holds decoder sources and build scripts: keep them out of the payload.
- **Texts that said "Cardputer"** (resolved 2026-10-27, owner's choice: neutral wording): every
  user-visible string and every model prompt now says "the device" (il dispositivo, the device, el
  dispositivo, l'appareil, das Gerät): 695 catalog strings, 435 strings in code, app descriptions. German
  pronouns follow the neuter (er → es), sentences where "this device" meant the user's computer were
  reworded. ANIMA's facts no longer describe the Cardputer's hardware (ESP32-S3, 512 KB) to every model.
  Kept on purpose: Video Studio's output formats ("Cardputer 240×135"), a target and not "this device";
  code values (`data-vs="cardputer"`), i18n key names, comments, and ANIMA recognising "cardputer" in what
  the user types. `tests/neutral-wording.test.mjs` refuses a new one. Recorder's device source got its own
  key (`srcDeviceName`). The three Cardputer-only Settings scenes got es/fr/de.
  **When the Cardputer switches**: its host tests `anima-live-status`, `games-catalog-i18n` (with
  `registry/games.json`: Costellazioni's description) and `terminal-commands` still expect the old words.
- **Two "model on the PC" engines** (CP `ai-engines.js`, HH `pc-llm.js`): both kept, to be unified.
- **Visible changes**: miei-fatti requires `anima.device`, so the Handheld build would drop it (on HH it
  only shows a neutral "pending" state). updates requires `ota`, so it leaves P4 and Web. The
  video-player audio and Sources features from HH now also exist on the Cardputer (Sources only with
  two sources).
- **nucleo-play fallback** (games): when WebRTC fails it relays over `/api/fs`, ~3 reads and 4 writes per
  second per player: heavy on a Cardputer.
- **HH-only apps** (console, library, roms, store, cast) and nearby, voice-manager do not detect a
  missing device themselves: they rely on `requires` keeping them out of other editions' builds.
- Settings detects the Handheld from `/api/backup/restore` and the Cardputer from `ota.running`:
  replace with `/api/system/caps` in phase 3.

Detailed logs (every hunk, every decision) were kept outside the repository during the merge; the
decisions that matter are in this file and in each app's `caps.json`.

## Catch-ups

An edition keeps editing its own copy until it switches (phase 4). `python tools/migration/drift.py`
says what it committed since its last merge (`tools/migration/sources.json`); `catchup.py EDITION`
brings it in with the same 3-way method; `drift.py --record EDITION` moves the mark. Uncommitted work
is never taken: it waits in `PENDING.md`. **No edition switches while drift.py reports committed
changes of any edition.**

| Date | Edition | From → to | What came in | Notes |
|---|---|---|---|---|
| 2026-10-27 | Cardputer | `b7d86da9` → `1d6d1f03` | NFV v4 in video-player (`nfv4.js`) and video-studio (v4 converter, resumable delivery), catalog and coverage | 17 hunks. NFV plugs into the video player as a third engine next to AVI and MPEG-1 (loaded only for `.nfv`), not by swapping the `<video>` element; checked in Chrome with a synthetic v4 clip (plays, stats, old-version message). New capability `fs.append` (resumable `/api/fs/write`, Cardputer only): video-studio writes in one request where it is missing, instead of silently keeping only the last part. |
| 2026-10-27 | Cardputer | `1d6d1f03` → `7f9c5b7d` | ANIMA personal memory with the web OS open; `/api/anima` 503 `not_ready` not retried as busy (anima, terminal, settings); miei-fatti confirms each taught field (`profNotTaught`) | clean 3-way merge, 11 files; the 503 answer documented in `contract/api.yaml` |
