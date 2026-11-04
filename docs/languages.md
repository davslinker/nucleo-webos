# Languages

The web OS shows six languages: Italian, English, Spanish, French, German and Simplified Chinese. English is the
base: every string exists in English first, and a string missing in a language shows the English one, never a key.

## One table of the languages

`shell/nucleo-langs.js` (pure: no DOM, no storage) is the only list of the OS languages: code, native label, flag,
direction, locale, English name, and whether the device stores it. Code that needs a language imports it instead of
writing its own list:

| Need | Call |
|---|---|
| the language to show among the ones a table has | `pick(code, ['it', 'en', …])` — itself, else English |
| what to send the device (`/api/lang`, `settings.json`, the device's ANIMA) | `deviceLang(code)` |
| how to name it to a model ("Always reply in …") | `languageName(code)` |
| the locale for `Intl` | `localeOf(code)` |

`nucleo-i18n.js` re-exports `LANGS` and `DEVICE_LANGS`; apps that already import the engine use `I18N.LANGS`,
`I18N.deviceLang()`, `I18N.meta(code)`.

## Where the words are

| What | Where | Who picks the language |
|---|---|---|
| Shell and every app's interface | `shell/i18n/<ns>.<lang>.json`, `apps/<id>/www/i18n.<lang>.json` | `nucleo-i18n.js` (`I18N.t`, `data-i18n`) |
| Words a module keeps in code (the wizard, pairing, the copilot, the key manager, ANIMA, Paint…) | tables in the module, one entry per language | the module, from the OS language |
| The manual (Help, the Terminal's `man`) | `docs/user/<lang>/*.md`, `docs/user/commands/*.json` → `tools/gen_help.py` → `shell/help/<lang>.json` | the Help app and the Terminal |
| Store apps (sandboxed) | their own `i18n.<lang>.json` | `NucleoApp.t` through the broker |

Grammars are not translations: the offline command parsers (ANIMA's engine, Paint's command bar, the unit converter,
the spreadsheet's sheet grammar) and the sentences taught to the device's ANIMA understand only the languages they
were written for. A module that has both keeps two languages apart: the one of its words (may be any OS language) and
the one of its logic (one it really parses; English otherwise, never Italian by accident).

## What the device stores: `DEVICE_LANGS`

The OS language is `localStorage['anima.lang']` in the browser and `ui.language` in the device's `settings.json`
(read and written through `/api/lang`). Every firmware and backend released so far accepts only `it en es fr de`
and turns any other code into `en` — and then announces `en` to every browser (`system.language`).

So `nucleo-i18n.js` separates the two:

- `DEVICE_LANGS`: what a device stores. Grow it only behind a capability that says the device stores the new code.
- `I18N.deviceLang(code)`: what to tell the device for a display language — itself, or English.
- `I18N.fromDevice(code)`: what to show when the device reports a language. A display language outside
  `DEVICE_LANGS` (zh) lives in this browser over the device's English (`nucleo.lang.overlay` = `{lang, over}`): the
  device's `en` keeps it; any other language from the device is a real change and wins.

Rules for code: whatever posts `/api/lang` or writes `settings.json` `ui.language` passes `deviceLang()`; whatever
reads the device's language passes it through `fromDevice()`; nothing writes `anima.lang` or calls `setLang` because
its own tables lack the OS language.

What this means for people: Chinese is chosen per browser; the device's own screen, its voice and ANIMA's offline
answers stay in English; online models answer in Chinese (`ai.js` `replyRule`).

## Guards

| Test | What it refuses |
|---|---|
| `tests/i18n-safety.test.mjs` | a translation whose HTML tags or `{placeholders}` differ from the English, invisible characters, leftover `__PH0__` tokens |
| `tests/i18n-inline-langs.test.mjs` | a five-language table in code without the sixth (zh), outside the grammars it lists on purpose |
| `tests/i18n-device-langs.test.mjs` | the device-language overlay: zh survives the device's `en`, another language wins |
| `tests/suite/app-i18n-keys.test.mjs`, `tests/suite/shell-app-names.test.mjs` | a key used in code, or an app name, missing in a language |
| `tests/neutral-wording.test.mjs` | an edition or its hardware named in any catalog |
| `python tools/gen_help.py --check` | a manual page or topic missing in a language |

## Adding a language

1. A row in `LANGS` (`shell/nucleo-langs.js`): code, native label, flag, direction, locale, English name,
   `device: false` (until a capability says the device stores it).
2. The catalogs: `<ns>.<code>.json` next to every `.en.json` (shell and apps), `_lang` first, same keys.
3. The tables in code: `tests/i18n-inline-langs.test.mjs` lists every one that lacks it.
4. The manual: `docs/user/<code>/`, a `<code>` object in every `docs/user/commands/*.json`, `LANGS` in
   `tools/gen_help.py`, then `python tools/gen_help.py`.
5. `COVERAGE_EXTRA` in `tools/build.py`, `LOCALES` in `shell/nucleo-app.js` (a classic script for sandboxed apps:
   it cannot import the table), and the language lists of the tests above.
6. Roll the shell cache (`docs/shell-cache-log.md`) and run the checks of the `nucleo-webos` skill.
