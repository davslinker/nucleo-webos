/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Reference implementation of GET /api/system/caps for NucleoOS Web (porta/sw.js, the service worker).
//
// Applied: porta/sw.js of NucleoOS-Web answers this route (its /api switch). Kept here as the reference: a new
// capability of the browser edition goes there AND here.
//
// The browser edition has no device hardware: only what the service worker really does itself.

const WEB_CAPS = ['fs.copy', 'fs.mounts', 'fs.stat', 'games.library', 'games.roms'];

//    case '/api/system/caps': {
//      const s = await stato();
//      return json({ api: 1, edition: 'web', version: s.version, caps: WEB_CAPS, limits: { max_inflight: 16 } });
//    }

export { WEB_CAPS };
