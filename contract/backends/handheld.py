# SPDX-License-Identifier: AGPL-3.0-or-later
# Reference implementation of GET /api/system/caps for the Handheld's nucleos-webos/server.py.
#
# How to apply (NucleoOS-Handheld-Edition, phase 4 — not done from nucleo-webos):
#   1. paste api_system_caps() next to api_status() in server.py;
#   2. in do_GET, BEFORE the pairing gate (the route is public, like /api/auth/status):
#          if p == "/api/system/caps": return self._json(api_system_caps())
#   3. run tests/conformance: `GET /api/system/caps shape` must pass and the shell's source becomes 'device'.
#
# The static list is shell/caps-fallback.json for this edition. What depends on the console it runs on is
# checked here, so a console without the binary or the module never claims the feature.
# apps.install: the store's web apps live in /data/store-apps (STORE_APPS_VPATH), served and listed by server.py.

HANDHELD_CAPS = ["ai.relay", "apps.install", "backup", "cast", "device.display", "device.identity", "device.pad", "device.tts", "device.volume", "diag", "fs.copy", "fs.mounts", "fs.stat", "games.library", "games.roms", "mail.smtp", "ota", "ota.package", "pairing.pin", "pairing.speak", "peers", "power", "pty", "store.native", "time.set", "usbnet", "wallpaper.device", "wifi.manage"]


def api_system_caps():
    caps = set(HANDHELD_CAPS)
    if not TTS_BIN:                 # no espeak on this console: no device speech, no PIN read aloud
        caps -= {"device.tts", "pairing.speak"}
    if not _PTY_OK:                 # no pty module (never on Linux, but be honest)
        caps.discard("pty")
    return {"api": 1, "edition": "handheld", "version": product_version(), "caps": sorted(caps),
            "limits": {"max_inflight": 8}, "paths": {"apps": STORE_APPS_VPATH}}
