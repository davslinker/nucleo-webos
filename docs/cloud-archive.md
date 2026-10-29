# The encrypted cloud archive (Cloud R2)

A drive in the core file layer, `/r2`, whose files live in a Cloudflare R2 bucket (or any S3-compatible one),
encrypted in the browser. Every app reaches it through `/nucleo-fs.js` like any folder; each user of a device with
accounts has an archive of their own.

Status (29/10/2026): the core client (`shell/nucleo-archive.js`), its drive in `nucleo-fs.js`, the contract
(capability `cloud.archive`, `/api/archive/*`) and its tests are done. No edition serves `/api/archive/*` yet: the
browser edition still runs its own copy of the same design (NucleoOS-Web `porta/archivio.js`, routes `ai/archivio/*`),
in the same wire format, so its archives open with the core unchanged (`tests/nucleo-archive.test.mjs`).

## What each side knows

| | Sees | Never sees |
|---|---|---|
| The browser | everything, once unlocked with the user's phrase | — |
| The device or server | object names (random), sizes, when they change, which user they belong to | contents, file names, folders, the phrase, the key |
| The bucket (R2) | the same opaque objects, under one prefix per user | the same |

## Keys

- A random 256-bit key K per archive, generated in the browser. It is stored only wrapped, twice, with AES-256-GCM
  under a key derived by PBKDF2-SHA-256 (600 000 iterations, 16-byte salt): from the user's phrase (at least 12
  characters, NFKC-normalised) as `chiave`, and from a recovery code (25 characters, shown once) as `recupero`.
- Unlocked, K lives in this browser's IndexedDB as a non-extractable `CryptoKey`: scripts can use it, never read it.
  It is forgotten at sign-out, at every change of person in the browser (`nucleo-user.js`) and by `archive.lock()`.

## Data

- A file is cut into 8 MiB pieces, each stored as `b/<32 random hex>` = `IV(12) | AES-GCM(K, piece, AAD = name)`: a
  piece cannot be swapped for another, nor moved between archives (another K).
- The list `indice` (paths, sizes, times, the pieces of each file and their SHA-256) is encrypted with K too. It
  carries `seq`, which grows at every save: a browser refuses a list older than the last it saw, so a server cannot
  replay an old list to make it delete newer pieces.
- Unchanged pieces are not uploaded again; a copy inside the drive shares them; a piece is deleted only when no file
  uses it any more. Every read checks the piece's SHA-256 after decryption.

## Three ways to reach the bucket

| Mode | Who | How |
|---|---|---|
| `relay` | cloud server, Handheld | the backend stores and fetches the objects (`/api/archive/object/<name>`, `/api/archive/delete`), signing its own requests to the bucket |
| `sign` | Cardputer, P4 | the device keeps the credentials and only signs a URL for ONE object (AWS SigV4 query signature, at most 5 minutes, `/api/archive/sign`); the browser fetches it itself, without cookies. A small device never carries an 8 MiB piece: it computes one HMAC. The bucket's CORS must allow the device's origins for GET, PUT, DELETE |
| `device` | Web edition | the device keeps the archive itself (its service worker encrypts, keeps the key and syncs) and serves `/r2` through its own `/api/fs`; the core mounts no archive of its own (`shell/cloud-drive.js`), so one index never has two writers |

`GET /api/archive/status` says which one (`mode`). The contract is in `contract/api.yaml`; every route is the
signed-in user's (`contract/roles.json`, `per_user`).

## Rules for a backend

- Object names `^(b/[0-9a-f]{32}|indice|chiave|recupero)$` only; bodies of at least 28 bytes (IV + tag) and at most
  8 MiB + 64 KiB.
- **One prefix per user**, decided from the session, never from the request: a user can never name another user's
  objects. The first administrator keeps the prefix of an archive created before accounts existed.
- A cap per user, below the bucket plan; 507 over it.
- The credentials only on the server or device (file mode 0600), scoped to the one bucket, never sent back.
- Writes only from the web OS's origin (the account gate's Origin check).

## Limits

- Forgetting both the phrase and the recovery code makes the archive unreadable: there is no reset.
- The server can delete or withhold objects (availability), not read or forge them.
- Media from `/r2` are read whole through `fs.read` (no streaming URL yet).
- On the browser edition, the core drive takes over only once its service worker declares `cloud.archive`.
