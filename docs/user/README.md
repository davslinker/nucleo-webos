# The user manual

What the **Help** app shows. Written here, in git, and built into the web OS: every edition ships the
manual of the version it runs, so the text always matches the system in front of the reader.

- `topics.json`: the order of the topics and when each applies — `requires` (every capability),
  `any` (at least one), `app` (the app it is about is installed). The Help app hides a topic that does
  not apply to the device: no page about accounts on a single-user device, no Terminal page without `pty`.
- `<lang>/<id>.md`: the text, in it, en, es, fr, de, zh. First line `# Title`; then `## headings`, `- lists`,
  paragraphs, `**bold**` and `` `keys` ``. Nothing else is rendered (no HTML, no links).
- `commands/<id>.json`: the page of one Terminal command (`man <id>` in the Terminal, "Terminal commands" in
  Help), the six languages in one file (`title`, `synopsis`, `description`, `details`), with `requires`/`any`
  set to the capability the Terminal checks before it calls the device (its `CAP_OF` table): no `wifi` page
  where the device cannot manage Wi-Fi. The id must be a command of `apps/terminal`.
- `python tools/gen_help.py` writes `shell/help/<lang>.json`; `--check` (CI) fails on a stale file, a
  topic or page missing in a language, an unknown capability, app or command, or a page that names one device
  or its hardware (Cardputer, ESP32, PSRAM...).

Rules for the text: say "the device", never an edition or its hardware (`tests/neutral-wording.test.mjs`);
describe what the person sees and does, with the names the interface uses in that language; a feature that
exists only on some devices gets its own topic with the right `requires`, not a sentence that is false elsewhere.

The command pages came from the Cardputer (`registry/manual`, already in five languages), made true for every
device. Help reads only this manual; the Terminal's `man` falls back to `/system/registry/manual` on the
device for a page this manual does not have. The API reference in Help still comes from the device
(`/system/registry/web-api-spec.json`).
