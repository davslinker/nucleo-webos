# Console — device ROM library in the web OS

Plays the device's ROM library from the browser:
- **WASM (in-browser)** for light systems via **EmulatorJS** (self-hosted, offline).
- **Stream (NucleoLink)** for heavy systems (PSP/NDS/Dreamcast/Saturn) -> `/nclink`.

## Files
- `manifest.json`, `www/index.html` (library browser, uses `/api/fs/*`), `www/player.html` (EmulatorJS host, one game per iframe).
- `www/emulatorjs/` = the EmulatorJS runtime — **NOT in the repo** (70MB third-party). Deployed to SD2 `/media/MEDIA/nucleos-webos-apps/console/www/emulatorjs/` (plain `-wasm` cores only; no COOP/COEP so no threads). Source: EmulatorJS v4.2.3 release `data/` dir, keep only `*-wasm.data` (drop `-legacy`/`-thread`).

## Serving
The app payload lives on **SD2** (big free card; `/roms` is exFAT+full). `server.py`
`APPS_DIRS` includes `/media/MEDIA/nucleos-webos-apps` so apps can live on SD2.
ROMs served via existing `/api/fs/read` (Range OK). Registered in `registry/apps.json`.

## No server code of our own for emulation
EmulatorJS is embedded, not reimplemented. Library browsing reuses `/api/fs/list`+`/api/fs/read`.
