# Users and accounts

Status (29/10/2026), phase A:
- **Done**: capabilities `users.multi`/`users.quota`, routes in `contract/api.yaml`, `contract/roles.json` +
  `tools/contract/check_roles.py`, the backend module `contract/backends/users.py`, the web OS core
  `shell/nucleo-user.js`, sign-in and forced password change in the pairing sheet (`shell/nucleo-pair.js`), the
  shell's gate (`accountGate` in `shell/shell.js`). Tests: `tests/users_test.py`, `tests/nucleo-user.test.mjs`,
  `tests/users-conformance.test.mjs` (the conformance checks against the reference wiring).
  Settings › Accounts (`apps/settings/www/accounts.js`: one's own account, the administrator's users, and the setup
  for a device updated to accounts), the wizard step (`shell/onboarding.js`), per-user device state
  (`users.state_path`, `roles.json` "per_user").
- **Tried in a browser** (29/10/2026) against the reference wiring serving a real build
  (`tests/conformance/users_ref_server.py --static BUILD [--fresh]`): the wizard's accounts step with a wrong and a right
  PIN, Settings › Accounts, creating a user, signing out, signing in as that user (wrong then right password), each
  user's own `/data` and the browser state swapped. Three defects found there and fixed (mkdir on a mount's root,
  mkdir of an existing shared folder, a stray "null" in the users list).
- **Not done**: any edition adopting the module (the Handheld's `server.py`, the cloud server); nothing of this has run
  on hardware.

## What we want

- Up to **5 accounts** on the editions that can afford them (Handheld consoles, the cloud server), each with
  its own documents, settings, AI conversations and app state, and an **administrator** who manages them.
- The **Cardputer and the P4 stay single-user**: they cannot serve two web OS sessions at once. They do not
  implement any of this and keep working exactly as today.
- Set up from the **first-run wizard**, managed from **Settings**.
- **Secure against someone on the same network, another user of the same device, a hostile store app,
  and a stolen browser.** Start simple, grow later without breaking anyone.

## The one idea: the namespace belongs to the session, not to the app

Every app already reaches the disk through `nucleo-fs.js` with **logical** paths (`/data/...`,
`/system/config/...`), and every backend already resolves them inside its own storage root. Multi-user is
done **by the backend, per session**: the same logical path points to a different real folder for each user.

| Logical path | Single-user (today) | Multi-user, for user `u` |
|---|---|---|
| `/data/...` | `<state>/data/...` | `<state>/users/<u>/data/...` |
| `/system/config/...` (settings, ui-state, clipboard, calendar, migrations) | `<state>/system/config/...` | `<state>/users/<u>/config/...` |
| `/system/registry`, `/system/store`, `/system/schemas` | shared | shared, **read-only** for non-admins |
| `paths.apps` (store apps, from `/api/system/caps`) | `/data/store-apps` | `/shared/apps`: one install for everyone, admin installs |
| `/media`, `/roms` (device libraries) | shared | shared, read for everyone, write for admin |
| `/shared` (new, optional) | — | a common folder every user can read and write |

Consequences:

- **The 55 apps do not change.** Notepad saves to `/data/Documents/x.txt`; whose `Documents` that is, the
  backend decides. Store apps' `NucleoApp.kv` lives in `/data/apps/<id>/kv.json`: per user for free.
- **Isolation is enforced in one place**, the backend's path resolver, not in 55 apps. A user can never name
  another user's folder: there is no logical path for it.
- The users' store (`users.json`, sessions, the audit log) lives **outside every mount**, unreachable through
  `/api/fs` even by the admin.

## Each user's own settings

Everything a person configures is theirs; only the hardware is shared.

| Personal (per user) | How |
|---|---|
| Settings, desktop, pins, theme, calendar, clipboard history, migrations (`/system/config/*`) | the user's own folder, through the file API |
| Documents, pictures, app data, store apps' `kv` (`/data/*`) | the user's own folder |
| AI keys, ANIMA's memory, conversations, workspace, permissions (`/data/anima`) | the user's own folder: each person has their own ANIMA |
| Language, onboarding, wallpaper, clipboard, ANIMA and the AI relay on the device | the routes listed under `per_user` in `contract/roles.json`: a backend keeps their state in `users.state_path(user, name)` |
| The encrypted cloud archive (Cloud R2) | one archive per user, with its own key and phrase (`docs/cloud-archive.md`) |
| What this browser remembers (localStorage) | swapped at every change of person (`nucleo-user.js`) |

| Shared (the device) | Who may change it |
|---|---|
| Wi-Fi, time, display, brightness, volume, power | brightness and volume anyone (it is the screen in front of them); the rest the administrator |
| Firmware and web OS updates, store apps installed on the device, ROM library, media library | the administrator |

## Roles

| | admin | user |
|---|---|---|
| Own files, settings, ANIMA, apps | ✓ | ✓ |
| Other users' files | **✗** (deliberate: admin manages the device, not people's documents) | ✗ |
| Create, disable, delete users; reset a password; set a quota | ✓ | ✗ |
| Terminal (`/api/pty`), OTA, reboot, network, time, pairing mode | ✓ | ✗ |
| Install / remove store apps (device-wide) | ✓ | ✗ (asks the admin) |
| Write to `/media`, `/roms`, `/system/registry` | ✓ | ✗ |

There is always at least one enabled admin: the backend refuses to delete, disable or demote the last one.

Enforcement is **server-side and deny-by-default**: `contract/roles.json` gives every route a role (`public`,
`user`, `admin`; `"METHOD /path"` or `"/path"`, a trailing `*` for a prefix, the most specific key wins). A route
not listed is admin-only. `tools/contract/check_roles.py` (CI) fails when a route registered by any backend
(`contract/routes.json`) or described in `api.yaml` has no explicit role, when a key matches nothing, or when a
route under `must_be_admin` (terminal, OTA, accounts, network, backups...) stops being admin; the public set is
pinned by a test. The client hides what the role cannot do, but the client is never the guard.

## Identity, passwords, sessions

- **Passwords**: scrypt (`hashlib.scrypt`, in every Python the consoles run; N=2^15, r=8, p=1, 16-byte salt),
  stored as a self-describing string `scrypt$15$8$1$<salt>$<hash>` so the cloud can move to argon2id and
  rehash at the next login. Minimum 8 characters, checked against a short list of common passwords.
- **Sessions**: a 256-bit random token in the cookie `nucleo_user` (`__Host-nucleo_user` over HTTPS, so the
  browser enforces Secure, Path=/ and no Domain): `HttpOnly; SameSite=Strict; Path=/`. Its own name, not the
  pairing cookie's, so a device can carry both. The server keeps only
  `sha256(token)` → `{user, created, last_seen, ip, ua}`. Idle expiry 12 h (30 days with "remember me"),
  absolute 30 days. "Last seen" reaches the disk at most every 5 minutes: SD cards wear. A new token at every login and every role change; logout and password change revoke.
- **Login throttling**: the same per-IP + global scheme the Handheld already uses for the PIN
  (5 failures/minute per IP, doubling lockouts up to an hour), plus a per-account counter, so neither a
  neighbour nor a botnet can grind passwords, and nobody can lock the owner out from one address.
- **CSRF**: `SameSite=Strict` and an `Origin` check on every POST. Mutations are POST with a JSON body only.
- **Pairing** (the 6-digit PIN) stays for single-user devices. In multi-user mode a valid **user session
  replaces it**: the per-IP pairing table is not used, because two people behind the same router share an
  IP. Physical presence (console loopback, USB cable) remains the rescue path.

### The first administrator (the race to close)

Whoever creates the first admin owns the device, so "first come" on a LAN or the internet is not acceptable.
`/api/auth/setup` accepts the first admin only with a **proof**:

| Edition | Proof |
|---|---|
| Handheld | physical presence (console screen or USB cable) **or** the pairing PIN read on the console |
| Cloud | a one-time setup token printed by the installer / server log, valid 1 h, burnt on use |

### Rescue

- Handheld: the console itself (loopback) acts as the owner, so its own UI can reset any password through
  `/api/users/update`.
- Cloud (or any server, stopped): `python users.py --auth DIR --home DIR reset-password NAME` (the new password
  on stdin), `list`, `setup-token`.

## Compatibility with everything that already exists

Accounts change who may call what; they must not break what works today on any edition or any version.

| What exists | What happens with accounts on |
|---|---|
| Cardputer, P4, the browser edition, every released firmware | no `users.multi`: nothing changes. `nucleo-user.js` answers with the implicit owner (`{id:'owner', role:'admin'}`), the shell never loads the account code (dynamic import) |
| A web OS older than accounts, cached in a browser | `/api/auth/status` also says `required: true, auth: "account"`, so it shows its lock instead of a desktop where every request fails; the static files stay public, so it updates itself to the shell that knows accounts. `/api/pair*` answer `accounts_on` (409) |
| The device's own services on loopback (Core, `gamemode.sh`, native ANIMA) — no cookie | `Request(local=True)`: they act as the owner (`Grant.device`). Never trusted behind a proxy (`local_trust=False`, `Request.behind_proxy` is never local) |
| A TV fetching a cast URL — no cookie | role `signed`: passes the gate, the route keeps checking its own signature |
| Reads the shell and normal apps make for everyone (`/api/diag`, `/api/cpu`, `/api/heap`, ANIMA's state, `/api/pty/caps`) | role `user`; only the writes are admin |
| The cloud behind nginx under `/nucleo/` | `Users(base="/nucleo/")`; client address, scheme and host from `X-Forwarded-*` only from a trusted proxy |
| Routers that normalise paths differently | the gate refuses any non-canonical path (`..`, `.`, `//`, `%2e`, backslash) before deciding |
| Consoles without a clock battery (time jumps years) | throttling on the monotonic clock; sessions are not ended by a clock going back and forth |
| Names and passwords typed on different keyboards | NFKC-normalised (a Mac's decomposed "é" equals a phone's) |
| The browser's own state, written by 55 apps that know nothing of people | `User.switchTo(id)`: the previous person's keys are put aside (`nucleo.u.<id>:<key>`), the new person's brought back, sessionStorage and the image cache emptied, the page reloaded. Keys about the browser itself stay (`KEEP`). Separation, not secrecy: someone with the developer tools reads it all; separate browser profiles are the answer for that |
| Two server processes on the same accounts | refused: a lock on `auth_dir` (POSIX) |
| A damaged `users.json` | the server refuses to start (never "no accounts → offer the setup"); `users.json.bak` holds the previous version |

## Contract additions (the contract only grows)

Capabilities (in `contract/capabilities.json`, absent on every released firmware):

- `users.multi` — accounts and per-user namespaces. Marker: `/api/users`.
- `users.quota` — per-user disk quota (writes over it answer `507`, which `nucleo-fs.js` already maps to
  `no-space`).

Limits in `/api/system/caps`: `users_max` (accounts, 5) and `users_active_max` (distinct users with a live
session; 5 on cloud, 5 on Handheld).

`/api/auth/status` gains optional fields (old clients ignore them):

```json
{ "paired": true, "multi": true, "setup": false,
  "user": { "id": "u3", "name": "Anna", "role": "user" },
  "users": [ { "id": "u1", "name": "Nicola", "avatar": "fox" } ] }
```

`users` (names for login tiles) is sent only where the device setting `login.list_users` is on — default
on for a console in a home, **off in the cloud** (no account enumeration from the internet).

New routes:

| Route | Role | What |
|---|---|---|
| `POST /api/auth/setup` | public + proof | create the first admin, turn multi-user on |
| `POST /api/auth/login` | public | `{user, password, remember}` → cookie (409 `not_set_up` before the first admin) |
| `POST /api/auth/logout` | user | revoke this session |
| `POST /api/auth/password` | user | `{old, new}`; revokes the user's other sessions |
| `GET /api/users` | admin | accounts with role, state, quota and usage |
| `POST /api/users/create` | admin | `{name, password, role, quota}` |
| `POST /api/users/update` | admin | name, role, disabled, quota, password reset (forces change at login) |
| `POST /api/users/delete` | admin | `{id, data: "archive" \| "erase", confirm_password}` — archive by default |
| `GET /api/users/sessions` / `POST /api/users/sessions/revoke` | user (own) / admin (all) | see and close sessions |
| `GET /api/users/audit` | admin | logins, failures, account changes |

Deleting a user **archives** its folder (`<state>/users/.deleted/<u>-<date>`, outside every mount) unless
the admin re-types their password and picks "erase". The data rule of `migrations.md` — never lose data
by accident — holds here too.

## In the web OS (nucleo-webos)

- ✓ **`shell/nucleo-user.js`** (core module, like `nucleo-fs.js`): `current()`, `signIn`, `signOut`,
  `changePassword`, `switchTo`, `onChange` — same answer on every edition (see Compatibility).
- ✓ **Sign-in** before the desktop when `multi` is on and there is no session: the pairing sheet
  (`nucleo-pair.js`) in its account form — name (suggested from the device's list where it gives one),
  password, "remember me", five languages — and the forced password change after an administrator's reset.
  Every place that asked for the PIN (boot, a session lost mid-way, a 401 on the live socket, `pairedFetch`)
  now asks for this instead on a device with accounts.
- ✓ **Switching person** in one browser: `switchTo` (see Compatibility) — no app had to change.
- **Settings › Account** (everyone): name, avatar, password, own sessions.
  **Settings › Users** (admin): list, create, disable, reset, quota, delete, audit.
- **Wizard** (`onboarding.js`), new step right after the language, only when `users.multi` is a capability
  and `setup` is true:
  1. *Who will use this device?* — **Only me** / **Several people**.
  2. Administrator account: name, password twice, strength meter. On the Handheld the proof is implicit
     from the console or asked as the PIN; in the cloud the setup token is asked here.
  3. Several people: optionally add up to 4 more accounts now (or later in Settings).
  "Only me" on the Handheld keeps today's PIN pairing and no lock screen. In the cloud there is no "only
  me without a password": an account is always required.
  The "onboarded" flag becomes per user (`/api/onboard` answers for the session's user), so each new user
  gets the welcome and the AI-key steps once.
- **Sandboxed apps** see nothing of this: no cookie, no user id, only their own `kv` and the files the user
  hands them — already per user through the namespace.

## Migration of a device already in use

Turning multi-user on is a data migration (`docs/migrations.md`) done by the backend, never a copy that can
fail half-way: the existing `<state>/data` and `<state>/system/config` **become the first admin's** by a
rename into `users/<u1>/`, store apps move to `/shared/apps`. The old paths are not deleted until the move
is checked. Turning it off is not offered in phase A (the other users' data would have nowhere to go).

## Editions

| Edition | Phase A | Later |
|---|---|---|
| Cardputer | nothing: no capability, today's behaviour | — |
| P4 | nothing | maybe profiles with one active at a time (`users_active_max: 1`) |
| Handheld (R36…) | **yes**, 5 accounts, `pty` admin-only (its `PTY_MAX=3` stays global) | quota by folder size |
| Cloud (Ampere) | **yes**, through the same Python module | passkeys, TOTP, per-user containers |
| Web (browser only) | local profiles only (separate IndexedDB per profile); not a security boundary, said so in its UI | — |

**Reuse**: the backend part is one Python module, `contract/backends/users.py` (users store, scrypt,
sessions, throttling, namespace resolver, role table, audit), with its own tests. The Handheld's
`server.py` and the cloud server both import it instead of writing their own; a C version for the P4 only if
it ever needs profiles.

## Threats and how each is closed

| Threat | Closed by |
|---|---|
| User B reads user A's files through `/api/fs` | per-session namespace in the resolver; no logical path reaches another user; `realpath` check against the user's root after symlinks |
| B sees A's pictures/state in the same browser | image cache emptied and localStorage swapped at every change of person (`switchTo`), sessionStorage emptied |
| A non-admin opens a shell, flashes firmware, changes the network | role per route, deny-by-default, checked server-side |
| Someone on the LAN/internet claims the first admin | setup needs physical presence, the console PIN, or the cloud setup token |
| Password guessing | scrypt, per-IP + per-account throttling, global cap that does not lock out the owner |
| Stolen cookie | HttpOnly, SameSite=Strict, Secure, idle + absolute expiry, revocable from Settings, new token at login |
| CSRF from another site | SameSite=Strict + Origin check, JSON POST only |
| Hostile store app | already sandboxed, no origin, no cookie; its files are the user's own app folder |
| Admin snooping | no route lets the admin read another user's files; only archive/erase on delete |
| Deleting the last admin, lockout | refused by the backend; physical / CLI rescue |
| Account enumeration from the internet | `login.list_users` off in the cloud, same error for wrong user and wrong password |

## Phases

**A — accounts on Handheld and cloud (now)**
1. ✓ Contract: capabilities, routes, `roles.json` + its check, conformance checks
   (`node tests/conformance/conformance.mjs http://<device> --users-admin name:password`).
2. ✓ `contract/backends/users.py` + tests (Python 3.7+, stdlib only). Wiring example:
   `tests/conformance/users_ref_server.py` (gate first, then the per-user path).
3. Web OS: ✓ `nucleo-user.js`, ✓ sign-in and password change, ✓ browser state per person; to do:
   Settings › Account and › Users, the wizard step (five languages).
4. Handheld `server.py` adopts the module (with the data migration); then the cloud server.

**B — cloud hardening**: passkeys (WebAuthn) as the main login, TOTP, quotas by filesystem, one container per
active user.

**C — more**: per-user store apps, ACLs on `/shared`, guest account, P4 profiles.
