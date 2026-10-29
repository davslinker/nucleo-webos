# Shell merge (phase 1)

Merged on 2026-10-27 from three diverged copies into `shell/`:

| Edition | Copy | Commit |
|---|---|---|
| Cardputer (CP) | `NucleoOs/web/shell` | `b7d86da9` |
| Handheld (HH) | `NucleoOS-Handheld-Edition/nucleos-webos/shell` | `373d36c` |
| P4 | `NucleoOS-P4/sd/web` (without `apps/`) | `ed362041` |

## Method

HH (from 2026-07-17) and P4 (from 2026-07-05) copied their files from CP and then changed them on
their own. For each file the copied CP version was found in CP's history (closest match to the
other edition's first commit).

`tools/migration/merge3.py` (removed once the merge was done: git history, 121667b) starts from CP's current file (the most evolved) and applies only what
HH and P4 changed **after** copying: base = their first committed version, theirs = their current
one. So the adaptations they made when importing are not replayed as deletions of CP code.

Result: 55 files, 102 conflict hunks, all resolved by hand with one rule. Fixes from every side are
kept. A behaviour that belongs to one edition is either made conditional on something the code can
detect, or kept from CP and listed below. Nothing an edition has was dropped.

| Group | Files | Hunks |
|---|---|---|
| shell | `shell.js` | 21 |
| ai | `ai.js`, `copilot.js`, `ai-keys.js`, `copilot.css` | 32 |
| ui | `wm.js`, `notify.js`, `style.css`, `index.html` | 31 |
| rest | `sw.js`, `onboarding.js`, `fsindex.js`, `boot-fetch.js`, `dlgate.js`, `i18n/shell.*.json` | 18 |

Silent merges were reviewed too. Three of them would have broken the shell, and were fixed:
- a lost `createBusyController` import;
- a duplicated `const` in `tickClock`;
- a pairing check written only in HH's response format.

Files from one edition only, all kept:
- HH: `nucleo-pair.js`, `nucleo-pty.js`, `nucleo-term.js`, `nucleopad.js`;
- P4: `webllm.js`, `associations.json`.

P4's `apps.json` is generated from the installed apps and is not source.

## Verification

- No conflict markers; `node --check` passes on every `.js`; every JSON file parses.
- Translations: `i18n/shell.*` + `i18n/core.*` have 530 keys, identical in the five languages. All
  224 keys used by the shell and markup exist (two dynamic prefixes, `act_`/`ws_`, aside). The
  `ai-keys.js` catalog has 135 keys in five languages.
- CP's 27 shell tests: **27/27 pass**, as on the original CP shell.
- HH's `tools/tests/ai/test.mjs` (the shared AI wire): 15 of 19 pass. The other four differ by
  design, they are not breakages:
  1. the shared wire looks up the provider's model list before chatting (CP's auto-model), one
     extra GET;
  2. error messages carry the provider's code (`invalid_api_key · Invalid API Key`) — twice;
  3. `groqCompound` is now a stub that answers "model retired", because Groq retired `compound`
     on 2026-09-21; HH's ANIMA and AI Chat still call it.

  The test has to be updated when HH switches.
- P4's settings sections were checked in a real browser with fake backends (P4, P4 without WebGPU,
  Cardputer, 404 everywhere): 0 JS errors; sections only appear where the device answers.
- **Not yet checked on a device.** Each edition is verified on hardware when it switches (phase 4).

## Edition-specific behaviour (to become capabilities or overlays)

Today the code detects most of these itself (an endpoint's answer, an installed app). Each should
become an explicit field of `/api/system/caps` (phase 3).

| What | Edition | Now |
|---|---|---|
| Pairing status in two formats (`{required}` vs `{auth:'pin'}`) | CP+P4 / HH | both accepted; unify server side |
| PIN read aloud (`/api/pair/speak`, `#pair-speak`) | HH | button shown only with the HH format |
| Sealed key vault + relay adds the key (`/api/anima/teacher`) | P4 | detected; apps calling providers directly must use `AI.viaProxy` |
| LAN model server through the relay (`local` provider) | P4 | tied to the sealed vault (heuristic) |
| Settings ▸ IA: network mode, Telegram, workspace/heartbeat/permissions, wake word, home Whisper, vision model | P4 | each shown only if its endpoint answers |
| Browser-GPU models (`webllm.js`) | all | shown where WebGPU exists |
| Single-seat WebSocket (`/api/diag` `net.clients`) | CP | others fall back to backoff + pairing recheck |
| Games, NucleoLink, "continue" in the taskbar (`/api/library`, `/api/gamemode`, 30 s poll) | HH | wired only if the `library`/`console` app exists |
| Internet over USB, network `usb`/`none` in the tray | HH | stops after the first error |
| `/api/fs/copy`, shared clipboard `/api/clipboard` | HH / P4 | detected from the response |
| Battery in the tray (CP reports % only, no charging state) | HH, CP | low-battery warning can fire while charging on CP |
| Uninstall from the Store (`a.store`) | HH | only for store apps |
| Default wallpaper `console`, accent `#2dd4bf` | HH | overlay |
| Seed file associations (audio → video player, images → photo viewer) | HH | overlay or `/api/associations` |
| MPEG-1/AVI in the video player | P4 | `mpg/mpeg/m1v` open the player; only P4 decodes them |
| Remote/busy tray, link-down banner | CP | kept; check what feeds them on HH |
| Downloads in Start (NucleoConnect, NucleoMind) | CP | show only if `/downloads` serves them |
| https door on :8443 for installing from http | HH | needs "server exposes https on port X" |
| Search index skips `/data/ROMs` (games come from `/api/library`) | HH | harmless elsewhere today |
| `busy.js`, `micgate.js` (HH had deleted them) | CP, P4 | kept |
| SW request gate `MAX_INFLIGHT = 2` | CP | tuned for the Cardputer; could be higher on HH |
| Texts naming "Cardputer"/"console" (welcome, install, pairing, errors) | all | per-edition text overlay |

## Open points

- The SW cache stays `nucleo-shell-v161`: bump it on the first release from this repository.
- es/fr/de translations of the keys added during the merge (≈70 from HH, the P4 settings
  sections) were written by the merge, not by native speakers.
- Long-press on Maximize (Snap layouts, from HH) also fires the click; on touch a plain tap opens
  the flyout after 350 ms. Needs a click guard.
- The P4 copilot's conversation store, memory drawer, slash commands and 10-minute online timeout
  were ported into `shell/copilot.js` on 28/10/2026, gated by capabilities (`anima.conv`, `anima.memory`,
  `anima.net`, `anima.models`; `tests/copilot-features.test.mjs`): without them the copilot stays the
  single-turn bar. The 10 minutes apply to the device's conversation turn (`Mode.STEP_MS.chat`). Left out:
  the P4 WASM-SDK prompt block, the footer status line, and the device-network mode as the order of the
  ladder (`/mode` sets the device's own mode; the copilot keeps its Auto/Private ladder). Not tried on a device.
- `listModels` has different contracts in CP and P4; P4 apps that use it must be adapted (phase 2).
- `whisperKey()` returns the placeholder on P4: apps that call Groq directly must go through
  `AI.viaProxy`.
- Sonnet "thinking" off for 16-token pings (P4): exported, not applied; unverified on current models.
- `webllm.js` `probe()` messages are Italian only (now hidden, but the http/WebGPU hint is lost).
- `i18n/coverage.json` may need regenerating for the new keys.
