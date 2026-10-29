# The user manual

What the **Help** app shows. Written here, in git, and built into the web OS: every edition ships the
manual of the version it runs, so the text always matches the system in front of the reader.

- `topics.json`: the order of the topics and when each applies — `requires` (every capability),
  `any` (at least one), `app` (the app it is about is installed). The Help app hides a topic that does
  not apply to the device: no page about accounts on a single-user device, no Terminal page without `pty`.
- `<lang>/<id>.md`: the text, in it, en, es, fr, de. First line `# Title`; then `## headings`, `- lists`,
  paragraphs, `**bold**` and `` `keys` ``. Nothing else is rendered (no HTML, no links).
- `python tools/gen_help.py` writes `shell/help/<lang>.json`; `--check` (CI) fails on a stale file, a
  topic missing in a language, an unknown capability or app.

Rules for the text: say "the device", never an edition or its hardware (`tests/neutral-wording.test.mjs`);
describe what the person sees and does, with the names the interface uses in that language; a feature that
exists only on some devices gets its own topic with the right `requires`, not a sentence that is false elsewhere.

The device's own pages (its terminal commands, from `/system/registry/manual` on the device) and the API
reference stay where they are: the Help app adds them after the manual when the device has them.
