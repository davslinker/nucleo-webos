# Pending fixes

Fixes made to the web OS inside an edition (Cardputer, Handheld, P4, Web) before that edition
consumes this repository. Each one must be carried over during the merge, then removed from here.

| Date | Edition | File | What | Commit |
|---|---|---|---|---|
| 2026-10-27 | Cardputer store | `apps/scoreboard` 1.0.3 (version_code 4), published in that store's web channel (`public/web/apps/scoreboard/4`) | same `www/` as 1.0.2 plus `device-icon.txt` (32x32 launcher icon the Cardputer firmware shows for store apps). nucleo-webos has 1.1.0 (5) without the icon. Open: two channels now publish scoreboard (Cardputer store web channel, nucleoos-webapps-store): the owner decides which one carries it | nucleoos-cardputer-store fac4c81 |
