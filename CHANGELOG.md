# Changelog

What changes for the people who use NucleoOS, then for the people who build on it. Each edition's release notes
point here for the web OS. Format: newest first; an entry names the edition when it does not apply to all.

## Unreleased

### For users
- **The Open and Save sheet is a file browser**: it opens on the Desktop (then on the folder the app used last), has a
  sidebar with the Desktop, the device storage and every folder at its top, Back, Forward and Up buttons, and "From this
  computer or phone" at the bottom as before. Apps can offer a "Save as type" list.
- **Store web apps install from the browser on the Cardputer and the P4 too** (with their next firmware): the Store in
  the desktop verifies the app and writes it to `/data/store-apps`, where the device serves it. Before, only the
  Handheld could, and the others said "This device does not install store apps yet: it needs an update" even when
  everything was up to date. On older firmware the Store now says what to do: update the firmware or, on a Cardputer,
  install the app from the Store on the device (Web app tab).
- **The Store sees a device updated under an open page**: after the update of the SD content the same browser tab kept
  saying "It cannot be installed from here", even after a reload, until it was closed. Every load of the desktop now asks
  the device again, and when the SD content changes under an open page the desktop says so and offers to reload.
- **A Store app that loses a file while it opens recovers by itself**: the window reloads once, as the system's apps
  already did. Before, it went on without that file (seen with PDF Editor on a Cardputer, which serves four connections
  at a time).
- **Updates shows the SD card content** where the device updates it by itself (web OS, Store and apps live there): the
  version on the card, the one this firmware wants, and a button to Settings ▸ Updates, instead of instructions for
  developers. The Store names that second step too when an app cannot be installed.
- **The Store tells apart the apps the device already has**: an app shipped with the OS, or installed by the device's
  native Store, says "Already on the device" and opens, instead of offering a second copy that would never be seen
  (Metronome). The Cardputer build no longer ships the Scoreboard files, which hid the copy installed from the Store.
- Security: a web app installed from the Cardputer's own Store opened with the desktop's origin, like a system app
  (its registry entry had no author). An app the OS did not ship is now always opened sandboxed.
- **Writer 1.0.0** (Store, new): a word processor that opens and saves Word documents (.docx), and opens ODT, RTF,
  Markdown, text, HTML and CSV; tables with header rows, merged cells, sorting and cell colours; zoom, ruler, page
  setup, spell checking, an ANIMA menu (fix, rewrite, shorten, translate, summarise, continue, ask), pictures and
  files from the NucleoOS clipboard and from File Commander. Six languages. From "Nwriter" by davslinker.
- **Writer 1.1.0** (Store, update): the page and the file are the same size everywhere. The sheet is a stack of whole
  pages of the paper chosen in Page setup, so text flows onto the next page instead of stretching the sheet, at any size,
  orientation, margin and zoom; margins can be 0, and Print says which paper to choose in the browser's print dialog.
  A saved .docx has the lines and gaps it has on screen, so Word and LibreOffice break the pages at the same paragraphs.
  B5 comes in ISO and JIS (and B3, B4, B6 likewise). Save as has a type list (Word, Writer's own .nwriter, Markdown,
  plain text), and .nwriter is a lossless native format. Open and Save use the OS sheet, which now opens on the desktop
  (see "For users" below).
- Cardputer: deleting to the Recycle Bin works (File Commander, the desktop, `nucleo rm`). The firmware
  protects `/system`, where the bin was kept, so a delete was refused and left a hidden file behind; the bin now goes
  to `/system/config/.trash` on such a device. Found by testing `nucleo` on a real device.
- **PDF Editor 1.1.0** (Store): Save as, a zoom menu (fit width, whole page, 50-400%), Home/End/Page Up/Page Down
  between pages, an unsaved-changes mark, Chinese; and 14 fixes — a broken PDF no longer closes the open one, a PDF
  without pages or with a page the writer cannot reach is refused or opened read-only, Enter in the password and
  stamp dialogs does what it says, no double Save/Print/Open, a failed Save offers Save as, Undo after a deletion undoes
  that deletion, long PDFs no longer keep every page in memory.
- **Scoreboard 1.1.1** (Store): the sandboxed version, in six languages, for NucleoOS 0.8.0 and later. The published
  1.0.3 opens in the desktop but its buttons do nothing there: its code is a module, which a sandboxed window cannot load.
- ANIMA: "PC models" (what its own hint says to type) now answers with the models on the PC.
- **Simplified Chinese** (简体中文) in Settings › Language and in the first-run wizard: the shell and every app. It is a
  browser language: the device itself (its screen, its voice, ANIMA's offline answers) stays in English, and another
  browser shows the device's language until Chinese is chosen there too. Online models answer in Chinese. Translation
  started from a draft by Jonathan (`Zhanweelee`) in indecenti/NucleoOs PR 8: thank you.
  Chinese reaches the words modules keep in code too (the first-run wizard, pairing and sign-in, the copilot, the key
  manager, ANIMA, Paint, the game library and console, Settings' presets and scenes) and the manual (Help, `man`);
  the Terminal's `lang zh` sets it for this browser.
- 19 apps had no name of their own in any language and showed their manifest name everywhere (Library and ROM
  Manager in Italian, Terminal and PDF Editor in English): they now have one in every language.
- Settings: the privacy note in Spanish, French and German said logs and diagnostics were public; they need pairing.
- Opening Settings no longer switches the whole system to English on devices that keep the language outside the
  settings file (the Web edition, a Handheld after the setup wizard): Settings keeps the language in use.
- Web edition: the encrypted cloud archive is back in File Commander's side panel.
- **ANIMA writes apps**: "write me an app that…" (five languages) gives a small app written by the model you use (the
  server's model too), or the basic Hello World when there is none. You see it with its code first; "Install and open"
  puts it in your folder and in Start under its category, where it runs isolated (no network, none of your files);
  "remove the app …" sends it to the Recycle Bin.
- **`nucleo`, a command line for the device's files** (`cli/`, indecenti/NucleoOs issue 11, asked for by Jonathan
  (`Zhanweelee`)): find the device on the network (`discover`), pair once, then list, copy both ways (folders, resumed
  downloads, atomic uploads, filters, globs on device paths, stdin and stdout), keep a folder in sync either way
  (`sync`, removals set aside, never erased unasked, nothing removed while anything is in conflict), move, delete to the
  Recycle Bin and restore, search, watch changes live, check the whole link end to end (`doctor`), tab completion with
  live device paths in bash, zsh, fish and PowerShell, `--json` and stable exit codes for scripts. A replace cut by
  Ctrl+C puts the previous version back; a resumed download is checked against the file on the device; the system's
  own files need `--system`. Every edition except the browser-only one; Help has a page about it ("From a computer")
  in the six languages. Install: `npm install -g @nucleoos/cli` (Node.js 20.10 or newer).
- **`nucleo mcp`**: the same files for AI assistants over the Model Context Protocol, confined to `/data` by default,
  read-only on request, with no access to the computer's own files unless one folder is named, and unable to lose
  anything for good unless allowed: deletions and replaced files go to the Recycle Bin, and a full bin is refused
  rather than emptied. Progress for long operations; a cancelled request stops at once.

### For developers
- `apps.install` for devices without `/api/system/caps`: `contract/capabilities.json` gives it to the Cardputer and the
  P4 from the firmware that has the code (markers `NUCLEO_STORE_APPS_DIR`, `kStoreAppsDir`), and a new `paths` field
  names the install folder, copied by `gen_caps.py` into `caps-fallback.json` (`paths.<edition>`); `nucleo-caps.js`
  hands it over only with the capability. `appbroker.js` `registryTrust()` is the rule for registry entries.
- Core level 5. Store apps without an origin can take an entry of the OS clipboard history the user picks in the shell
  (`clipboard.pick`, `NucleoApp.clipboard.pick`: text, an image, device files with handles; system apps: `os.pickClip()`),
  take files dropped from File Commander (`file.dropTarget`, `NucleoApp.files.onDrop`: the shell covers the window during
  the drag and hands the files over), and ask `ai.complete` for longer answers (`maxTokens` up to 1024, prompts up to
  8192 characters; the reply says the `maxTokens` used, so an app can tell an older OS that answered 256).
- `nucleo-i18n.js`: `DEVICE_LANGS` (what a device stores), `deviceLang(code)` (what to send it) and `fromDevice(code)` (what
  to show when it reports a language). A display language outside `DEVICE_LANGS` lives in the browser over the device's
  English (`nucleo.lang.overlay`); code that writes `settings.json` `ui.language` or posts `/api/lang` passes
  `deviceLang()`. Apps with their own five-language tables keep English for zh and must not write it back over the OS.
- `tests/i18n-safety.test.mjs`: every translation has the English string's HTML tags and placeholders, and no invisible
  characters.
- `shell/nucleo-langs.js`: the one table of the OS languages (code, label, locale, English name, stored by the device)
  with `pick()`, `deviceLang()`, `languageName()`, `localeOf()`; the i18n engine, the AI layer, the broker and the
  shell read it instead of their own copies (core level 4).
- `tests/i18n-inline-langs.test.mjs`: every five-language table in code (157 today) has zh too; grammars (offline
  parsers, sentences for the device) are listed with the reason. Guide: `docs/languages.md`.
- Calls to the device's ANIMA (`/api/anima?lang=`) send a device language, never zh (broker `ai.ask`, Settings, the
  copilot, the key manager).
- `GET /api/archive/status` may answer `mode: "device"`: the device keeps the archive and serves `/r2` through its own
  `/api/fs`; the core then mounts no archive of its own (`shell/cloud-drive.js`, `tests/cloud-drive.test.mjs`).
- Settings' default model has no language (`settings-merge.js`).
- Core level 4: `nucleo-myapps.js` (the person's own apps: plan, prompt, parse, review, install, remove) and the page
  that runs them, `local-app.html` (broker method `app.doc`); `/data/my-apps` joins `OS_PRIVATE` (docs/myapps.md).

## 1.0.0 — 2026-10-29

The first numbered web OS (docs/versions.md): core API level 3.

### For users
- **Accounts** (devices that support them: handheld consoles, the cloud): each person has their own files, settings,
  assistant and cloud archive; an administrator manages them in Settings › Accounts. A device updated to accounts asks
  once who will use it; "Only me" keeps everything as it is. Sign-in replaces the PIN once accounts are on.
- **Encrypted cloud archive** (Cloud R2) as a drive of every app's file layer, one archive per person, readable only
  with their own phrase.
- **The desktop starts without the device**: two modules it needs at start were not kept for offline use.
- Every app has its own icon (fifteen system apps showed an emoji or a letter).
- The Agent can save what it learned again, and the Copilot's dictation works again (two broken internal links).
- Archives with `..\` or drive letters in their entry names can no longer write outside the chosen folder.
- Companion app downloads appear only on devices that offer them.
- **A first desktop with only the essentials**: File Commander, Recycle Bin, ANIMA and Help. Every other app is in
  Start; an app installed later still gets its icon once, and an icon removed stays removed.
- **Start by category**: "All apps" groups apps (System, Productivity, Photos music and video, Games, Tools, Network)
  with a chip per category; the first grid holds twelve chosen apps instead of every app; right-click → "Add to
  desktop". At the bottom: the person's name on devices with accounts, a Settings button, and a power menu (lock,
  sign out, restart only where the device can).
- **Recycle Bin for every delete**: a file deleted from the desktop goes to the Recycle Bin like one deleted in File
  Commander (each person has their own); its icon can no longer be removed from the desktop.
- **Setup wizard**: a step that shows where the apps are, how to put one on the desktop and the Store, with an option
  to open the Store at the end. The language chosen in the first step is kept for the account created in the wizard
  (Settings showed English afterwards).
- **Help, a manual for this device**: written in git in five languages and shipped with the web OS, so it always
  matches the version installed; topics that do not apply to the device (accounts, cloud archive, games, terminal...)
  are not shown. The made-up list of terminal commands shown on devices without their own pages is gone.
- **Terminal commands in the manual, in five languages, for every device**: the 68 command pages (once the
  Cardputer's own) ship with the web OS, rewritten for any device, and show only where the command exists (`wifi`
  where the device manages Wi-Fi, none where the Terminal opens the system's own shell). `man` reads the same pages.
  `uname -a` reports the device's edition and version instead of a fixed machine name, `df` the file system the
  device reports instead of "SDCard", `cat` accepts a quoted name with spaces, and `man` says when a command is not
  available on this device.
- Clicking the desktop no longer redraws every icon (they flickered on each click, and a double click could miss).
- The empty "Continue" game button and "Recent games" header no longer show on devices without games.

### Security
- An adversarial review of the core (archives, the shell's messages, the file layer, File Commander) found and closed:
  a shortcut a store app writes can no longer hand it the OS's private files; File Commander takes commands only
  from the shell (a framed store app could make it paste or move any file); outside the shell an .html or .svg from the
  device is downloaded, never run with the device's origin; names from the device cannot climb out of a folder of this
  computer; paste and restore from the Recycle Bin never replace a file that is there; an archive can no longer show
  one name and write another, replace a file by spelling it in another case, or make the browser reserve gigabytes;
  archive readers are always closed. Each case is a test in `tests/security-hardening.test.mjs`.
- The desktop runs under a Content-Security-Policy and refuses to run inside another site's frame.
- A store app's frame that navigates elsewhere loses its access to the device (per-frame broker token).
- Store apps can no longer reach other apps' data, store apps' code or SSH hosts through the shared storage permission.
- Code Runner's sandbox: nested workers and other network channels are closed.
- The Browser app accepts navigation only from its own tabs, and only to web addresses.
- The browser-side model library is pinned to one release instead of whatever is published next.
- On devices with accounts: sign-in throttling, HttpOnly SameSite cookies, Origin checks, roles checked on the device
  for every route, a file space per person (`SECURITY.md`).

### For developers
- Versions in order (`docs/versions.md`): `shell/nucleo-version.js` holds the web OS release (1.0.0), the core API
  level (3) and the contract version; `build.json` carries them; Settings › About shows them. The core's API only grows:
  `contract/core-api.json` lists what each level added, `tools/core_api.mjs --check` (in CI) refuses a removal or an
  unrecorded addition. Store apps that need a core level list `core.<n>` in `requires`.
- Archives in every format: `nucleo-pack.js` (7z, RAR 4/5, tar.*, ISO, CAB…; libarchive built from source by
  `tools/libarchive-wasm`, run in a worker) and `nucleo-zip.js` (ZIP in plain JavaScript). Context menus:
  `nucleo-menu.js`. File associations: `handles.extensions`, `nucleo-assoc.js`, `open-with.js`.
- Core modules: `nucleo-user.js` (who is using it, the same answer on every edition), `nucleo-archive.js`.
- Contract: capabilities `users.multi`, `users.quota`, `cloud.archive`, `downloads.companion`; routes `/api/auth/*`,
  `/api/users*`, `/api/archive/*`; `contract/roles.json` (who may call each route) with `check_roles.py`.
- Backend modules for every Python backend: `contract/backends/users.py`, `contract/backends/archive.py`.
- `contract/routes.json` is extracted from each edition's committed source only (`extract_routes.py --check`).
- Guards: `tests/hygiene.test.mjs` (no new emoji, narrated history or Italian comments), `tests/sw-precache.test.mjs`,
  `tests/app-urls.test.mjs`, `tests/associations-seed.test.mjs`; `files-layer` also catches concatenated routes.
- Removed: the manifest-only `swarm` and `automation-studio` apps, unused three.js files and models, the retired
  `forge-demo.html`, `shell/wallpaper.png`, the finished phase 1 and 2 merge scripts.
- `docs/architecture.md`, `docs/multiuser.md`, `docs/cloud-archive.md`, `SECURITY.md`, `.editorconfig`.
- User manual: `docs/user/` (topics.json + `<lang>/<id>.md`), built into `shell/help/<lang>.json` by
  `tools/gen_help.py` (`--check` in CI). Guide: `docs/user/README.md`.
- Core Recycle Bin: `fs.trash(path)` in `shell/nucleo-fs.js` (index first, copy across disks, rollback on failure,
  20 newest kept, per person with accounts, the device's own bin where it has one); `tests/trash.test.mjs`.
- `docs/user/commands/<id>.json`: one Terminal command page, five languages, `requires`/`any` as the Terminal's
  `CAP_OF`, `unless: [pty]` added by `gen_help.py`, which also refuses a page that names one device or its hardware.
  Help no longer reads `/system/registry/manual`; the Terminal's `man` falls back to it.
- `ensureOnboarding({ openApp, onDone })`; a global `[hidden]` rule in the shell stylesheet.
- `contract/roles.json`: `/api/evilportal/templates` (now committed by the Cardputer) is admin.
