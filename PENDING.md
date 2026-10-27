# Pending fixes

Fixes made to the web OS inside an edition (Cardputer, Handheld, P4, Web) before that edition
consumes this repository. Each one must be carried over during the merge, then removed from here.

| Date | Edition | File | What | Commit |
|---|---|---|---|---|
| 2026-10-27 | Cardputer | `apps/video-player/www/{index.html,i18n.*.json,nfv4.js}` | plays .nfv v4 (new `nfv4.js`: NfvMedia = canvas + Web Audio, HTTP Range reads, swapped in for `<video>`); i18n keys `nfvOld`, `nfvError` | NucleoOs b835b667 |
| 2026-10-27 | Cardputer | `apps/video-studio/{manifest.json,www/convert.js,www/nfv.js,www/index.html,www/i18n.*.json}` | converts to .nfv v4 (byte-identical to tools/nfv/nfv4.py: strip masks, loudness-normalised IMA ADPCM), screen target select, resumable delivery via `/api/fs/write?append=1&at=N`; manifest 0.2.0 | NucleoOs b835b667 |
| 2026-10-27 | Cardputer | `web/shell/app-catalog.json` | regenerated (video-studio description) | NucleoOs b835b667 |
| 2026-10-27 | Cardputer | `web/device/apps/video.js` | device simulator's Video app plays v4 through `/apps/video-player/nfv4.js`; old versions say "convert it again" | NucleoOs b835b667 |
| 2026-10-27 | Cardputer | `tools/serve-shell.mjs` | simulator mirrors firmware `/api/fs/write?append=1&at=N` (409 + real size on mismatch) | NucleoOs b835b667 |
| 2026-10-27 | Cardputer store | `apps/scoreboard` 1.0.3 (version_code 4) in nucleoos-cardputer-store | in progress there; nucleo-webos has 1.1.0 (runtime nucleo-app.js) built on the committed 1.0.2 | uncommitted |
