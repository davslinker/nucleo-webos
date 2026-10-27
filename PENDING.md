# Pending fixes

Fixes made to the web OS inside an edition (Cardputer, Handheld, P4, Web) before that edition
consumes this repository. Each one must be carried over during the merge, then removed from here.

| Date | Edition | File | What | Commit |
|---|---|---|---|---|
| 2026-10-27 | Cardputer store | `apps/scoreboard` 1.0.3 (version_code 4) in nucleoos-cardputer-store | in progress there; nucleo-webos has 1.1.0 (runtime nucleo-app.js) built on the committed 1.0.2 | uncommitted |
| 2026-10-27 | Cardputer | `apps/miei-fatti/www/{index.html,i18n.*.json}` | `saveProfile` checks every `/api/anima` reply: "Profile saved and taught" only when ANIMA confirmed each field, else new key `profNotTaught` (+ `noconn` when the device is unreachable) | NucleoOs 078c476d |
| 2026-10-27 | Cardputer | `apps/anima/www/index.html`, `apps/terminal/www/index.html`, `apps/settings/www/index.html` | `/api/anima` 503 `{"error":"not_ready"}` (device ANIMA memory-only in the web profile, firmware change) is not retried as "busy"; Settings ping no longer counts a 503 body as an answer | NucleoOs 078c476d |
