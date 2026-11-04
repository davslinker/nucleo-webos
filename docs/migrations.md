# Stored-state migrations

A user who updates from any older web OS (Cardputer, Handheld, P4, Web) to this one keeps their settings
and data. `shell/migrations.js` does the one-time moves; `tests/migrations.test.mjs` proves them.

## The rule

**A change to a stored format ships with a migration and a test. Old data is never deleted.**

That covers a renamed key, a moved file, a changed value format, or a new default that changes how a
missing value is read. A migration copies, then records that it ran. The source stays where it was, so a
rollback to the old version still finds it.

## Registry API

```js
// shell/migrations.js, MIGRATIONS (ordered)
{ id: 'scoreboard-kv', scope: 'browser' | 'device', description: '…', run(ctx) { … } }
```

- **`scope: 'device'`**: about the device's files. It runs once per device. Its id is recorded in
  `/system/config/migrations.json` as `{"version":1,"done":{"<id>":"<ISO time>"}}`.
- **`scope: 'browser'`**: about this browser's storage. It runs once per browser. Its id is recorded in
  localStorage `nucleo.migrations.v1`, in the same shape.
- **`run(ctx)`**:
  - It must be idempotent: check before writing, never overwrite what the new code has already saved.
  - It returns a short result (`'written'`, `'kept'`, `'nothing'`…). Any return records the id.
  - It throws when it should try again next boot: the device is busy, or the edition is not known yet.
  - Source data that cannot be read is a result (`'unreadable'`), not a failure. The old code ignored it too.
- **`ctx`**:
  - `fs.read(path)` returns `{status, text}`, and a 404 is an answer.
  - `fs.write(path, body)` throws if the write does not land. `fs.mkdir(path)` ignores errors.
  - `storage.get(k)` and `storage.set(k, v)` wrap localStorage in try/catch. `set` returns `false` when the write is refused.
  - `kvSeed(appId, key, value)` returns `'written'`, `'exists'` or `'too-large'`.
    - In the shell it goes through the broker (`appbroker.js`), so it shares the app's own kv chain and cache.
    - Without the broker it writes `kvPath(appId)` directly, with the same rules.
  - `caps` is `nucleo-caps.js`: `caps.info().edition` gives the edition, for old edition-specific formats only.
  - `bootLang` is `anima.lang` as it was before any app window opened.
  - `changed(path)` is called after a device file was rewritten.
  - `log.info` and `log.warn` log to the console.

The runner, `runMigrations({ctx, isPaired})`, never throws.
- A failure is logged and not recorded, so it is retried next boot. The other migrations still run.
- It runs nothing before pairing. It runs at most once per page load.

The shell (`startMigrations()` in `shell.js`) starts it when the desktop services start: after pairing
succeeded, the desktop painted and the registry permissions were read.
- The module is imported lazily, so it adds no request to the boot burst.
- localStorage-only steps run as soon as it loads.
- The first device request waits 6 s. After that the runner reads `migrations.json` once and runs only what is pending.
- It writes `migrations.json` at most once, at the end.
- When nothing is pending, the device sees exactly one read.

User-visible text: none. Migrations only log to the console.

## Migrations

| id | scope | What |
|---|---|---|
| `browser-settings-hh-key` | browser | The Handheld renamed the Browser app's settings to `nucleo_browser_settings` and deleted `aegis_browser_settings`. The shared app reads `aegis_browser_settings`. The Handheld value is copied there when that key is missing. |
| `scoreboard-kv` | browser | Before 1.1.0, the Scoreboard kept localStorage `scoreboard.v1` in the shell's origin. 1.1.0 runs sandboxed and reads `NucleoApp.kv`. The value is copied into `/data/apps/scoreboard/kv.json` as `{"scoreboard.v1": {...}}`, unless that key exists. The localStorage copy stays. |
| `settings-language` | device | Applies to Handheld, P4 and Web only. Their Settings app read a missing `ui.language` as Italian, unless the locale was `en-*`. The shared one reads it as English and rewrites `anima.lang` when it opens. The migration stores the user's language in `settings.json`: the browser's `anima.lang`, otherwise the old rule. Everything else in the file is kept. With no `settings.json`, it creates `{ui:{language}}`, but only if the browser had a language: none of these backends reads that file natively. |

## Inventory (2026-10-27)

What the shell and apps keep, and where the editions differed before the merge. Sources: Cardputer
`1d6d1f03`, Handheld `373d36c`, P4 `ed362041`, NucleoOS-Web (built from the Handheld tree plus
`porta/sostituzioni`, with a service worker as the backend).

| State | Where | Differed between editions? | Handled by |
|---|---|---|---|
| UI state (pins, desktop, startPins, recent, iconSize, autoArrange, wallpaper) | `/system/config/ui-state.json` | wallpaper: CP gradient object, HH `{type:'console'}` + `wpv:2`, P4 bare path string | `normalizeWallpaper` (shell.js), wpv block in `boot()` |
| Session (windows, geometry) | `/system/config/session.json` | no | — |
| Settings (`ui.theme/accent/fontSize/language/regionLocale`, `device.*`, `ai.preset`) | `/system/config/settings.json` | defaults: CP `en`/`en-US`, HH and P4 `it`/`it-IT`; missing language read as `it` on HH/P4 | `settings-language` |
| OS language | localStorage `anima.lang`; device `/api/lang` (CP: settings.json, HH: `system/lang` file, Web: IndexedDB kv) | empty key: HH/P4 used `navigator.language`, then `it`; the shared engine uses `en` | partly by `settings-language` (see open points) |
| Theme cache, wallpaper caches, brightness, eco, notifications, onboarding, update, fs index, caps | localStorage `nucleo.*` (e.g. `nucleo.theme.cache`, `nucleo.notify.*`, `nucleo.fsindex.v1`, `nucleo.update.*`) | same names; P4 cached the wallpaper as a raw string | shell.js tolerates the string |
| AI keys | `/data/anima/teacher.json` (vault); old `groq.key`/`groq.base` in localStorage | no | `adoptBrowserKey` (ai.js) |
| AI effort (Claude) | `teacher.json` top-level `effort` (the active one, what the firmware reads) and `keys.<provider>.effort`; optional, absent = `medium`. Fields the shell does not know are written back untouched (`_extra`), the file is refused past 4096 bytes | no (new, optional) | none needed (`buildTeacherDoc`, `tests/suite/ai-effort.test.mjs`) |
| ANIMA model picker | `session.pick` per conversation, localStorage `anima.pick` the default | no (new) | `pickValid` drops anything malformed (model-pick.js) |
| ANIMA mode | localStorage `anima.mode` | HH values off/on/local/edge/only | `LEGACY` map (anima-mode.js) |
| Browser app settings | localStorage | CP/P4 `aegis_browser_settings`, HH `nucleo_browser_settings` | `browser-settings-hh-key` |
| Scoreboard | localStorage `scoreboard.v1` (≤1.0.2), `/data/apps/scoreboard/kv.json` (1.1.0) | format moved, not per edition | `scoreboard-kv` |
| Per-app keys (dictation, contacts, authenticator, metronome, games, console, paint, help, file commander…) | localStorage | no | — |
| IndexedDB (`anima-local`, `anima-webindex`, `sdxs-cache-<rev>`, arcade, `nucleos-pcsync`) | browser | no (Web keeps its device files in `nucleo-device`, served by its SW) | — |
| Copilot conversation (P4 `anima.conv`, `anima.net`) | localStorage | P4 only; the shared copilot uses sessionStorage | not migrated: a conversation id and a cache |

Ad-hoc migrations already in the code. They are not moved into the registry, because each works where it is:
- `shell.js` `migrateLegacy`: localStorage `nucleo.pins` and `nucleo.wallpaper` are lifted into ui-state.json on a device that has none. This one removes the keys.
- `shell.js` `boot()`: the wpv 2 block (old default gradient → console wallpaper), active only where the console wallpaper is the default.
- `shell.js` `normalizeWallpaper`: a bare string becomes an image descriptor.
- `ai.js` `adoptBrowserKey`: `groq.key` moves into the vault.
- `anima-mode.js`: the `LEGACY` map of old mode values.
- Settings: invalid `ui.language` cleaned up; `preset-engine.js` re-derives `anima.mode` from `ai.preset`.
- ANIMA: `anima.history` → sessions.
- games `nucleo-play.js`: the old bare-array format.
- paint `model-cache.js`: per-revision IndexedDB.
- ANIMA `forge/local-models.js`: old WebLLM model ids.

## Open points

- Handheld: the device language lives in the server's `system/lang` file, not in `settings.json`, and the
  shell reads only `settings.json`. A one-time migration cannot keep them in sync. The backend or the shell
  has to settle on one source (phase 4).
- A browser with no `anima.lang`, on a device whose `settings.json` has no language, now starts in English
  where the Handheld and P4 started in the browser's language or Italian. This follows the "English first,
  the wizard asks" decision and is left as is.
- `saveUiState` writes `wpv` only where the console wallpaper is the default. If a Handheld overlay brings
  that default back, Handheld users who picked the gradient would be switched once more. Keep `wpv` when
  the overlay lands.
- `apps/library` reads localStorage `nucleo.lang`, which no edition ever wrote. This is a bug, not a
  migration: it should read the OS language.
- The Handheld renamed the Browser key to retire the old brand. If the shared app switches keys too, that
  change ships with its own migration.
