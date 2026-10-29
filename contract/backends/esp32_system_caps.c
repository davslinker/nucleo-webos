// SPDX-License-Identifier: AGPL-3.0-or-later
// Reference implementation of GET /api/system/caps for the ESP32 firmwares (Cardputer: nucleo_httpd,
// P4: nv_web). ESP-IDF httpd + cJSON, as both already use.
//
// How to apply (phase 4, in each firmware repo — NOT compiled or tested from nucleo-webos):
//   - Cardputer: register next to /api/status in nucleo_httpd.c, WITHOUT the auth guard (public route);
//     keep the RAM cost in mind: the reply is built on the stack-sized buffer below, no cJSON tree.
//   - P4: add {"/api/system/caps", HTTP_GET, h_system_caps, nullptr} to the route table in nv_web.cpp.
//   - Then run tests/conformance against the board (`--read-only` on a device you care about).
//
// The lists are shell/caps-fallback.json for each edition. A capability that depends on hardware present
// at runtime (the ADV Cardputer's extra parts, a P4 without its mic) must be removed here when absent.

#include <stdio.h>
#include <string.h>
#include "esp_http_server.h"
#include "esp_app_desc.h"

#if defined(NUCLEO_EDITION_CARDPUTER)
static const char *const EDITION = "cardputer";
static const char *const CAPS[] = {
    "ai.relay", "anima.device", "anima.l1", "apps.nap", "device.display", "device.fido", "device.gpio",
    "device.ir", "device.link", "device.mic", "device.tts", "device.voice", "diag", "downloads.companion",
    "fs.append", "games.native-save", "games.play", "mail.smtp", "net.proxy", "ota", "ota.firmware",
    "pairing.sessions", "power", "runtime.service", "seat.single", "settings.boot", "time.set",
    "wifi.manage",
};
static const int MAX_INFLIGHT = 2;
#elif defined(NUCLEO_EDITION_P4)
static const char *const EDITION = "p4";
static const char *const CAPS[] = {
    "ai.relay", "anima.conv", "anima.device", "anima.heartbeat", "anima.memory", "anima.models",
    "anima.net", "anima.telegram", "anima.wake", "apps.p4", "clipboard.device", "diag", "power", "time.set", "vault.sealed", "wifi.manage",
};
static const int MAX_INFLIGHT = 4;
#else
#error "define NUCLEO_EDITION_CARDPUTER or NUCLEO_EDITION_P4"
#endif

esp_err_t system_caps_get(httpd_req_t *req)
{
    char buf[1024];                                   // ~600 bytes today; checked below, never overflows
    const esp_app_desc_t *app = esp_app_get_description();
    int n = snprintf(buf, sizeof buf, "{\"api\":1,\"edition\":\"%s\",\"version\":\"%s\",\"caps\":[",
                     EDITION, app ? app->version : "?");
    for (size_t i = 0; i < sizeof CAPS / sizeof CAPS[0] && n > 0 && n < (int)sizeof buf; i++) {
        n += snprintf(buf + n, sizeof buf - n, "%s\"%s\"", i ? "," : "", CAPS[i]);
    }
    if (n > 0 && n < (int)sizeof buf) n += snprintf(buf + n, sizeof buf - n, "],\"limits\":{\"max_inflight\":%d}}", MAX_INFLIGHT);
    if (n <= 0 || n >= (int)sizeof buf) {
        httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "caps");
        return ESP_FAIL;
    }
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, buf, n);
}
