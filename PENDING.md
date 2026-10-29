# Pending fixes

Fixes made to the web OS inside an edition (Cardputer, Handheld, P4, Web) before that edition
consumes this repository. Each one must be carried over during the merge, then removed from here.

| Date | Edition | File | What | Commit |
|---|---|---|---|---|

Nothing pending (29/10/2026: `python tools/migration/drift.py` finds nothing to bring in from any edition).

## Open decisions (not fixes to carry over)

| Date | Where | Question |
|---|---|---|
| 2026-10-27 | `apps/scoreboard` | Two channels publish it: the Cardputer store's web channel has 1.0.3 (version_code 4, nucleoos-cardputer-store fac4c81: the same `www/` as 1.0.2 plus `device-icon.txt`, the 32x32 launcher icon the Cardputer firmware shows for store apps); nucleoos-webapps-store has 1.1.0 (5) from here, without the icon. The owner decides which channel carries it; if both, 1.1.0 needs the icon. |
