# SPDX-License-Identifier: AGPL-3.0-or-later
# Reference implementation of GET /api/system/caps for the Handheld's nucleos-webos/server.py.
#
# Applied (27/10/2026, Handheld a3aac0e): server.py has api_system_caps() and answers the route before the
# pairing gate (it is public, like /api/auth/status). Kept here as the reference: a new capability for the
# Handheld goes in HANDHELD_CAPS there AND here, then `python tools/contract/gen_caps.py`.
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
