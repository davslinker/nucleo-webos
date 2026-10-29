# SPDX-License-Identifier: AGPL-3.0-or-later
"""Accounts for NucleoOS backends: users, passwords, sessions, roles and a file space per user.

Design: docs/multiuser.md. Routes: contract/api.yaml (capability users.multi). Who may call what:
contract/roles.json. One module for every backend that has accounts (the Handheld's server.py, the cloud
server), so the rules are written once. Stdlib only, Python 3.7+, thread-safe, one process per `auth_dir`
(a lock file says so loudly). It writes only inside `auth_dir` (accounts, sessions, audit) and `home_dir`
(one folder per user); both must be outside every folder the file API can reach.

    users = Users(auth_dir, home_dir, shared={"/system": Mount(SYS_DIR, write="admin"),
                                              "/shared": Mount(SHARED_DIR)})
    # first thing in the request handler, for every /api route and /ws:
    req = Request(method, path, query, body, headers, ip=client_ip,
                  local=ip_is_loopback, physical=ip_is_loopback_or_usb_cable)
    #   behind nginx (the cloud): Request.behind_proxy(method, path, query, body, headers, remote=peer_ip)
    out = users.handle(req)      # the account routes: a Response, else None
    who = users.gate(req)        # None: accounts are off, the old pairing applies. Else a Grant; raises AuthError
    real = users.resolve(who.user, "/data/Documents/a.txt", write=True)   # the file API, inside who's space

A refusal is an AuthError; `refusal(e)` turns it into the contract's JSON answer. Rescue without a browser:
`python users.py --auth DIR --home DIR reset-password NAME` (server stopped), or from the device itself
(loopback is the device's owner, see gate()).
"""
import base64, hashlib, hmac, json, os, re, secrets, shutil, threading, time, unicodedata
from urllib.parse import unquote

__all__ = ["Users", "Mount", "Roles", "Request", "Response", "Grant", "AuthError", "refusal",
           "hash_password", "verify_password", "COOKIE", "COOKIE_SECURE"]

COOKIE = "nucleo_user"
COOKIE_SECURE = "__Host-nucleo_user"      # over HTTPS: the browser refuses it without Secure, Path=/, no Domain
# signed: passes the gate without a session; the route checks its own signature (a TV fetching a cast URL).
RANK = {"public": 0, "signed": 0, "user": 1, "admin": 2}
OPEN_ROLES = ("public", "signed")
IDLE = 12 * 3600                          # a session unused this long ends...
IDLE_REMEMBER = 30 * 86400                # ...or this long with "remember me"
ABSOLUTE = 30 * 86400                     # and none lives longer than this
SEEN_WRITE = 300                          # "last seen" reaches the disk at most every 5 minutes (SD cards wear)
BODY_MAX = 16 * 1024
AUDIT_MAX = 256 * 1024
# Throttling, the same shape as the Handheld's PIN: per address, doubling lockouts; a global and a per-account
# ceiling that only stop addresses which already failed, so a neighbour cannot lock the owner out. Measured on
# the monotonic clock: a console without a clock battery jumps years when it finds the network.
IP_FAILS, IP_WINDOW, IP_LOCK_MAX = 5, 60, 3600
GLOBAL_FAILS = 30
ACCOUNT_FAILS, ACCOUNT_WINDOW = 10, 900
SUSPECT = 86400                           # an address that failed in the last day is "suspect"
HASHING = 2                               # passwords hashed at once: 32 MiB each, on a 1 GB console
COMMON = {"password", "password1", "12345678", "123456789", "1234567890", "qwertyui", "qwerty123", "11111111",
          "00000000", "iloveyou", "admin123", "administrator", "nucleoos", "nucleo123", "letmein1", "welcome1",
          "abcdefgh", "abc12345", "passw0rd", "87654321", "password123", "12341234", "qwertyuiop", "asdfghjk"}
NAME_BAD = re.compile(r"[\x00-\x1f\x7f/\\]")
AVATAR_RX = re.compile(r"^[a-z0-9-]{1,24}$")
# The old per-device pairing: with accounts on it would prove nothing, so these answer accounts_on.
PAIR_ROUTES = ("/api/pair", "/api/pair/mode", "/api/pair/speak", "/api/unpair")
ACCOUNT_ROUTES = ("/api/auth/setup", "/api/auth/login", "/api/auth/logout", "/api/auth/password")


class AuthError(Exception):
    """A refusal: `code` is the contract's error word, `status` the HTTP status."""

    def __init__(self, code, status=400, **extra):
        super().__init__(code)
        self.code, self.status, self.extra = code, status, extra


def refusal(e):
    body = {"ok": False, "error": e.code}
    body.update(e.extra)
    return Response(e.status, body)


def _nfkc(s):
    # The same name or password typed on a Mac (decomposed accents) and on a phone (composed) is the same.
    return unicodedata.normalize("NFKC", s)


# ── passwords ────────────────────────────────────────────────────────────────────────────────────────────────
# Self-describing strings, so the cost can rise (or the cloud move to argon2id) and old hashes still verify and
# are redone at the next sign-in.
SCRYPT_LOG2N, SCRYPT_R, SCRYPT_P = 15, 8, 1        # 32 MiB, ~0.1 s on a PC, well under a second on the consoles
PBKDF2_ITER = 600000                               # only where Python was built without scrypt


def _b64(b):
    return base64.urlsafe_b64encode(b).decode("ascii").rstrip("=")


def _unb64(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def hash_password(password, log2n=SCRYPT_LOG2N):
    pw, salt = _nfkc(password).encode("utf-8"), secrets.token_bytes(16)
    if hasattr(hashlib, "scrypt"):
        d = hashlib.scrypt(pw, salt=salt, n=2 ** log2n, r=SCRYPT_R, p=SCRYPT_P, maxmem=128 * 2 ** log2n * SCRYPT_R * 2, dklen=32)
        return "scrypt$%d$%d$%d$%s$%s" % (log2n, SCRYPT_R, SCRYPT_P, _b64(salt), _b64(d))
    d = hashlib.pbkdf2_hmac("sha256", pw, salt, PBKDF2_ITER, 32)
    return "pbkdf2_sha256$%d$%s$%s" % (PBKDF2_ITER, _b64(salt), _b64(d))


def verify_password(password, stored, log2n=SCRYPT_LOG2N):
    """(matches, should_rehash). Never raises on a malformed or foreign string: it just does not match."""
    try:
        parts = stored.split("$")
        pw = _nfkc(password).encode("utf-8")
        if parts[0] == "scrypt" and len(parts) == 6:
            n, r, p = int(parts[1]), int(parts[2]), int(parts[3])
            if not (1 <= n <= 20 and 1 <= r <= 32 and 1 <= p <= 16):
                return False, False
            want = _unb64(parts[5])
            got = hashlib.scrypt(pw, salt=_unb64(parts[4]), n=2 ** n, r=r, p=p, maxmem=128 * 2 ** n * r * 2, dklen=len(want))
            ok = hmac.compare_digest(got, want)
            return ok, ok and n < log2n
        if parts[0] == "pbkdf2_sha256" and len(parts) == 4:
            it = int(parts[1])
            if not (1 <= it <= 10 ** 7):
                return False, False
            want = _unb64(parts[3])
            ok = hmac.compare_digest(hashlib.pbkdf2_hmac("sha256", pw, _unb64(parts[2]), it, len(want)), want)
            return ok, ok and hasattr(hashlib, "scrypt")
    except (ValueError, TypeError, IndexError, AttributeError, MemoryError):
        pass
    return False, False


# ── roles ────────────────────────────────────────────────────────────────────────────────────────────────────
class Roles:
    """contract/roles.json: "METHOD /path" or "/path", a trailing * is a prefix; the most specific key wins."""

    def __init__(self, table, default="admin"):
        self.default = default
        self.exact, self.prefix = {}, []
        for key, role in table.items():
            if role not in RANK:
                raise ValueError("unknown role %r for %r" % (role, key))
            method, _, path = key.partition(" ") if " " in key else ("", "", key)
            method = method.upper()
            if path.endswith("*"):
                self.prefix.append((path[:-1], method, role, key))
            else:
                self.exact[(method, path)] = (role, key)
        # longest prefix first; at equal length the method-specific one first
        self.prefix.sort(key=lambda t: (-len(t[0]), t[1] == ""))

    @classmethod
    def load(cls, path=None):
        if path is None:
            here = os.path.dirname(os.path.abspath(__file__))
            path = next((p for p in (os.path.join(here, "..", "roles.json"), os.path.join(here, "roles.json"))
                         if os.path.isfile(p)), None)
            if path is None:
                raise FileNotFoundError("roles.json next to users.py or in its parent folder")
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
        return cls(doc["routes"], doc.get("default", "admin"))

    def match(self, method, path):
        """(role, key that decided it); key is None when the default decided."""
        method = (method or "GET").upper()
        if method == "HEAD":
            method = "GET"
        for k in ((method, path), ("", path)):
            if k in self.exact:
                return self.exact[k]
        for pre, m, role, key in self.prefix:
            if path.startswith(pre) and (m == "" or m == method):
                return role, key
        return self.default, None

    def role(self, method, path):
        return self.match(method, path)[0]


# ── requests ────────────────────────────────────────────────────────────────────────────────────────────────
class Request:
    """What the module needs from an HTTP request, as the backend established it - never from a header alone.

    local: code running ON the device called (loopback): the console's own services, which carry no cookie.
    physical: someone holds the device - loopback or its USB cable; enough to create the first administrator."""

    def __init__(self, method, path, query=None, body=b"", headers=None, ip="", https=False, physical=False,
                 local=False):
        self.method, self.path = (method or "GET").upper(), path or "/"
        self.query = query or {}
        self.body = body or b""
        self.headers = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
        self.ip, self.https, self.physical, self.local = str(ip or ""), bool(https), bool(physical), bool(local)

    @classmethod
    def behind_proxy(cls, method, path, query=None, body=b"", headers=None, remote="", trusted=("127.0.0.1", "::1")):
        """A request relayed by a reverse proxy (nginx in front of the cloud server). The client's address, scheme
        and host come from X-Forwarded-* - believed only when the connection itself comes from a trusted proxy,
        so nobody can forge them from outside. Never local, never physical: a request from the internet that
        reaches the server through 127.0.0.1 must not pass for the device itself."""
        h = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
        ip, https = remote, False
        if remote in trusted:
            hops = [a.strip() for a in h.get("x-forwarded-for", "").split(",") if a.strip()]
            for a in reversed(hops):            # the rightmost hop that is not one of ours is the client
                if a not in trusted:
                    ip = a
                    break
            https = h.get("x-forwarded-proto", "").split(",")[0].strip().lower() == "https"
            fh = h.get("x-forwarded-host", "").split(",")[0].strip()
            if fh:
                h["host"] = fh
        return cls(method, path, query, body, h, ip=ip, https=https)

    def cookie(self):
        raw = self.headers.get("cookie", "")
        found = {}
        for part in raw.split(";"):
            k, _, v = part.strip().partition("=")
            if k in (COOKIE, COOKIE_SECURE) and k not in found:
                found[k] = v
        return found.get(COOKIE_SECURE) or found.get(COOKIE) or ""

    def json(self):
        if len(self.body) > BODY_MAX:
            raise AuthError("bad_request", 413)
        try:
            d = json.loads(self.body.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError):
            raise AuthError("bad_request")
        if not isinstance(d, dict):
            raise AuthError("bad_request")
        return d


class Response:
    def __init__(self, status, body, cookies=None):
        self.status, self.body, self.cookies = status, body, cookies or []

    def headers(self):
        return [("Content-Type", "application/json"), ("Cache-Control", "no-store")] + \
               [("Set-Cookie", c) for c in self.cookies]

    def bytes(self):
        return json.dumps(self.body).encode("utf-8")


class Grant:
    """The caller of an allowed route. `user` ({id, name, role}) is None on a public route without a session;
    `device` is True for the device's own services (loopback), which act as its owner."""

    def __init__(self, user, session, role, device=False):
        self.user, self.session, self.role, self.device = user, session, role, device


class Mount:
    """A folder the file API shows at a logical path, with the role needed to read and to write it."""

    def __init__(self, root, read="user", write="user"):
        if read not in RANK or write not in RANK:
            raise ValueError("unknown role")
        self.root, self.read, self.write = os.path.abspath(root), read, write


def _inside(path, root):
    return path == root or path.startswith(root.rstrip(os.sep) + os.sep)


def _atomic_json(path, doc):
    tmp = "%s.%s.tmp" % (path, secrets.token_hex(4))
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(doc, f, indent=1)
            f.flush()
            os.fsync(f.fileno())
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):          # a full card: no half file left behind, the old one stays
            try:
                os.remove(tmp)
            except OSError:
                pass


def _tree_size(root):
    total, stack = 0, [root]
    while stack:
        d = stack.pop()
        try:
            with os.scandir(d) as it:
                for e in it:
                    try:
                        if e.is_dir(follow_symlinks=False):
                            stack.append(e.path)
                        elif e.is_file(follow_symlinks=False):
                            total += e.stat(follow_symlinks=False).st_size
                    except OSError:
                        pass
        except OSError:
            pass
    return total


# ── accounts ─────────────────────────────────────────────────────────────────────────────────────────────────
class Users:
    """base: where the web OS is served ("/" on a device, "/nucleo/" in the cloud): /api routes are matched
    after it. local_trust: loopback is the device itself; set it False wherever a proxy runs on the same
    machine. exclusive: hold a lock on auth_dir (two processes would overwrite each other's accounts)."""

    def __init__(self, auth_dir, home_dir, shared=None, roles=None, max_users=5, max_active=5, list_users=True,
                 pin_verifier=None, adopt=None, base="/", local_trust=True, exclusive=True,
                 clock=time.time, mono=time.monotonic, log2n=SCRYPT_LOG2N):
        self.auth_dir, self.home_dir = os.path.abspath(auth_dir), os.path.abspath(home_dir)
        self.roles = roles if roles is not None else Roles.load()
        self.max_users, self.max_active, self.list_users = max_users, max_active, list_users
        self.pin_verifier, self.adopt, self.local_trust = pin_verifier, adopt, local_trust
        self.clock, self.mono, self.log2n = clock, mono, log2n
        self.base = "/" + "/".join(s for s in str(base or "/").split("/") if s) + "/"
        self.base = "/" if self.base == "//" else self.base
        self.shared = {}
        guard = [os.path.realpath(self.auth_dir), os.path.realpath(self.home_dir)]
        for logical, m in (shared or {}).items():
            segs = tuple(s for s in logical.split("/") if s)
            if not segs or segs[0] == "data" or segs[:2] == ("system", "config"):
                raise ValueError("%s is a per-user path" % logical)
            r = os.path.realpath(m.root)
            for g in guard:   # a shared folder that holds (or sits in) the accounts would hand them to everyone
                if _inside(g, r) or _inside(r, g):
                    raise ValueError("shared mount %s overlaps %s" % (logical, g))
            self.shared[segs] = m
        os.makedirs(self.auth_dir, exist_ok=True)
        os.makedirs(self.home_dir, exist_ok=True)
        self._lockf = None
        if exclusive:
            self._lockf = open(os.path.join(self.auth_dir, ".lock"), "a+")
            try:
                import fcntl
                fcntl.flock(self._lockf.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except ImportError:
                pass                     # no flock (Windows, a developer's PC): one server per folder, by rule
            except OSError:
                self._lockf.close()
                raise RuntimeError("another process already serves the accounts in %s: one process per folder"
                                   % self.auth_dir)
        self._lock = threading.RLock()
        self._hashing = threading.BoundedSemaphore(HASHING)
        self._users_file = os.path.join(self.auth_dir, "users.json")
        self._sessions_file = os.path.join(self.auth_dir, "sessions.json")
        self._audit_file = os.path.join(self.auth_dir, "audit.log")
        self._setup_file = os.path.join(self.auth_dir, "setup-token.json")
        self._db = self._read(self._users_file, {"version": 1, "next": 1, "users": []})
        self._sessions = self._read(self._sessions_file, {})
        self._ip = {}            # ip -> {fails, until, strikes, last_fail}   (monotonic times)
        self._fails = []         # times of every failure (global ceiling)
        self._acct = {}          # uid -> [failure times]
        self._usage = {}         # uid -> (bytes, measured at)
        self._dummy = None

    def close(self):
        if self._lockf:
            self._lockf.close()
            self._lockf = None

    # ── storage ──
    def _read(self, path, empty):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except FileNotFoundError:
            return empty
        except ValueError:
            # Never start with an empty list instead: that would offer the first-administrator setup to whoever
            # asks. The previous version is next to it.
            raise RuntimeError("%s is damaged; the previous version is %s.bak - check it and put it back" % (path, path))

    def _save_users(self):
        if os.path.exists(self._users_file):
            shutil.copyfile(self._users_file, self._users_file + ".bak")
        _atomic_json(self._users_file, self._db)

    def _save_sessions(self):
        _atomic_json(self._sessions_file, self._sessions)

    def _audit(self, ev, actor=None, target=None, ip="", ok=True, **more):
        line = {"t": int(self.clock()), "ev": ev, "actor": actor, "target": target, "ip": ip, "ok": ok}
        line.update(more)
        try:
            if os.path.exists(self._audit_file) and os.path.getsize(self._audit_file) > AUDIT_MAX:
                os.replace(self._audit_file, self._audit_file + ".1")
            with open(self._audit_file, "a", encoding="utf-8") as f:
                f.write(json.dumps(line) + "\n")
        except OSError:
            pass

    # ── passwords, at most HASHING at a time ──
    def _hash(self, pw):
        with self._hashing:
            return hash_password(pw, self.log2n)

    def _check(self, pw, stored):
        with self._hashing:
            return verify_password(pw, stored, self.log2n)

    # ── lookups ──
    @property
    def multi(self):
        return bool(self._db["users"])

    @property
    def needs_setup(self):
        return not self._db["users"]

    def _user(self, uid):
        return next((u for u in self._db["users"] if u["id"] == uid), None)

    def _by_login(self, name):
        key = _nfkc(str(name or "")).strip().casefold()
        return next((u for u in self._db["users"] if u["id"] == key or _nfkc(u["name"]).casefold() == key), None)

    def _admins(self, exclude=None):
        return [u for u in self._db["users"] if u["role"] == "admin" and not u.get("disabled") and u["id"] != exclude]

    def owner(self):
        """The device's owner: the first enabled administrator. The device's own services act as them."""
        with self._lock:
            a = self._admins()
            return self._self(a[0]) if a else None

    def user_dir(self, uid):
        return os.path.join(self.home_dir, uid)

    def state_path(self, user, name):
        """Where a backend keeps one piece of a user's own device state (roles.json "per_user": the language, the
        wallpaper, the clipboard, ANIMA's conversations...): <home>/<id>/config/<name>, the folder the user's
        /system/config is. Not a path the client chooses: `name` is the backend's own constant."""
        if not re.match(r"^[a-z0-9][a-z0-9._-]{0,63}$", str(name)) or ".." in name:
            raise ValueError("state name %r" % (name,))
        if not self._user(user["id"]):
            raise AuthError("signin_required", 401)
        d = os.path.join(self.user_dir(user["id"]), "config")
        os.makedirs(d, exist_ok=True)
        return os.path.join(d, name)

    @staticmethod
    def _public(u):
        out = {"id": u["id"], "name": u["name"]}
        if u.get("avatar"):
            out["avatar"] = u["avatar"]
        return out

    def _self(self, u):
        out = self._public(u)
        out["role"] = u["role"]
        if u.get("must_change"):
            out["must_change"] = True
        return out

    def _admin_view(self, u, live):
        used = self._usage.get(u["id"], (None, 0))[0]
        return {"id": u["id"], "name": u["name"], "role": u["role"], "avatar": u.get("avatar", ""),
                "disabled": bool(u.get("disabled")), "quota": u.get("quota"), "used": used,
                "created": u.get("created", 0), "active": u["id"] in live}

    # ── validation ──
    def _check_name(self, name, exclude=None):
        name = _nfkc(str(name or "")).strip()
        if not 1 <= len(name) <= 32 or NAME_BAD.search(name):
            raise AuthError("bad_request", field="name")
        clash = self._by_login(name)
        if clash and clash["id"] != exclude:
            raise AuthError("name_taken", 409)
        if re.fullmatch(r"u[0-9]+", name.casefold()):
            raise AuthError("bad_request", field="name")       # would be read as an id at sign-in
        return name

    @staticmethod
    def _check_password(pw, name=""):
        if not isinstance(pw, str) or len(pw) > 256:
            raise AuthError("bad_request", field="password")
        n = _nfkc(pw)
        if len(n) < 8 or n.casefold() in COMMON or n.casefold() == _nfkc(str(name)).casefold() or len(set(n)) < 4:
            raise AuthError("weak_password")
        return pw

    @staticmethod
    def _check_quota(q):
        if q is None:
            return None
        if isinstance(q, bool) or not isinstance(q, int) or q < 0:
            raise AuthError("bad_request", field="quota")
        return q

    @staticmethod
    def _check_avatar(a):
        if a in (None, ""):
            return ""
        if not isinstance(a, str) or not AVATAR_RX.match(a):
            raise AuthError("bad_request", field="avatar")
        return a

    # ── sessions (wall clock: they survive a restart) ──
    def _live(self, s, now):
        seen_age, age = now - s["seen"], now - s["created"]
        if seen_age < 0 or age < 0:
            # The clock went back (a console without a clock battery boots in the past): nothing can be measured
            # until it is right again, and "seen" is not moved back meanwhile (session()), so finding the network
            # does not end every session at once.
            return True
        return seen_age < (IDLE_REMEMBER if s.get("remember") else IDLE) and age < ABSOLUTE

    def _purge(self, now):
        dead = [k for k, s in self._sessions.items() if not self._live(s, now)]
        for k in dead:
            del self._sessions[k]
        return bool(dead)

    def _new_session(self, uid, ip, ua, remember):
        token = secrets.token_urlsafe(32)
        now = int(self.clock())
        self._purge(now)
        self._sessions[hashlib.sha256(token.encode()).hexdigest()] = {
            "id": secrets.token_hex(6), "user": uid, "created": now, "seen": now, "saved": now,
            "remember": bool(remember), "ip": str(ip)[:64], "ua": str(ua)[:160]}
        self._save_sessions()
        return token

    def session(self, token):
        """The live session of a cookie value, or None."""
        if not token or len(token) > 128:
            return None
        key = hashlib.sha256(token.encode("utf-8", "replace")).hexdigest()
        with self._lock:
            s = self._sessions.get(key)
            now = int(self.clock())
            if not s:
                return None
            if not self._live(s, now):
                del self._sessions[key]
                self._save_sessions()
                return None
            if now >= s["seen"]:
                s["seen"] = now
            if abs(now - s.get("saved", 0)) >= SEEN_WRITE:
                s["saved"] = now
                self._save_sessions()
            return dict(s, key=key)

    def _revoke_user(self, uid, keep=None):
        gone = [k for k, s in self._sessions.items() if s["user"] == uid and k != keep]
        for k in gone:
            del self._sessions[k]
        if gone:
            self._save_sessions()

    def _live_users(self):
        now = int(self.clock())
        return {s["user"] for s in self._sessions.values() if self._live(s, now)}

    def cookie(self, token, https, remember=False):
        name = COOKIE_SECURE if https else COOKIE
        c = "%s=%s; Path=/; HttpOnly; SameSite=Strict" % (name, token)
        if remember:
            c += "; Max-Age=%d" % ABSOLUTE
        return c + ("; Secure" if https else "")

    @staticmethod
    def clear_cookies(https):
        out = ["%s=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" % COOKIE]
        if https:
            out.append("%s=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure" % COOKIE_SECURE)
        return out

    # ── throttling (monotonic clock) ──
    def _blocked(self, ip, uid):
        now = self.mono()
        rec = self._ip.get(ip)
        if rec and rec["until"] > now:
            return int(rec["until"] - now) + 1
        suspect = rec is not None and now - rec["last_fail"] < SUSPECT
        if suspect and len([t for t in self._fails if now - t < IP_WINDOW]) >= GLOBAL_FAILS:
            return IP_WINDOW
        if suspect and uid and len([t for t in self._acct.get(uid, []) if now - t < ACCOUNT_WINDOW]) >= ACCOUNT_FAILS:
            return ACCOUNT_WINDOW
        return 0

    def _failed(self, ip, uid):
        now = self.mono()
        self._fails = [t for t in self._fails if now - t < IP_WINDOW] + [now]
        if uid:
            self._acct[uid] = [t for t in self._acct.get(uid, []) if now - t < ACCOUNT_WINDOW] + [now]
        rec = self._ip.setdefault(ip, {"fails": [], "until": 0, "strikes": 0, "last_fail": now})
        rec["fails"] = [t for t in rec["fails"] if now - t < IP_WINDOW] + [now]
        rec["last_fail"] = now
        if len(rec["fails"]) >= IP_FAILS:
            rec["strikes"] = min(rec["strikes"] + 1, 16)
            rec["until"] = now + min(IP_WINDOW * 2 ** (rec["strikes"] - 1), IP_LOCK_MAX)
            rec["fails"] = []
        if len(self._ip) > 4096:           # bounded memory against address-spraying
            for k in sorted(self._ip, key=lambda k: self._ip[k]["last_fail"])[:1024]:
                del self._ip[k]

    def _verify(self, u, password):
        if u is None:   # same work for an unknown name: the time taken must not say whether it exists
            if self._dummy is None:
                self._dummy = self._hash("not a password")
            self._check(password, self._dummy)
            return False, False
        return self._check(password, u["hash"])

    # ── setup ──
    def issue_setup_token(self, ttl=3600):
        """For a server without a console (the cloud): the installer prints this; /api/auth/setup takes it once."""
        token = secrets.token_urlsafe(24)
        with self._lock:
            if not self.needs_setup:
                raise AuthError("already_set_up", 409)
            _atomic_json(self._setup_file, {"hash": hashlib.sha256(token.encode()).hexdigest(),
                                            "expires": int(self.clock()) + ttl})
        return token

    def _setup_token_ok(self, token):
        if not token or not isinstance(token, str):
            return False
        doc = self._read(self._setup_file, None)
        if not doc or doc.get("expires", 0) < self.clock():
            return False
        return hmac.compare_digest(hashlib.sha256(token.encode("utf-8", "replace")).hexdigest(), doc.get("hash", ""))

    def setup(self, name, password, physical=False, pin=None, token=None, adopt=None, ip="", ua=""):
        """The first administrator. `adopt`: {"data": dir, "config": dir} of a device used until now without
        accounts (default: the constructor's); they are MOVED (renamed, never copied and deleted) to become
        this user's."""
        adopt = self.adopt if adopt is None else adopt
        now = int(self.clock())
        with self._lock:
            if not self.needs_setup:
                raise AuthError("already_set_up", 409)
            wait = self._blocked(ip, None)
            if wait:
                raise AuthError("locked", 429, retry_after=wait)
            proof = physical or self._setup_token_ok(token) or \
                bool(pin and self.pin_verifier and self.pin_verifier(str(pin)))
            if not proof:
                if pin or token:
                    self._failed(ip, None)
                self._audit("setup", ip=ip, ok=False)
                raise AuthError("proof_required", 403)
            name = self._check_name(name)
        self._check_password(password, name)
        h = self._hash(password)
        with self._lock:
            if not self.needs_setup:
                raise AuthError("already_set_up", 409)
            uid = "u%d" % self._db["next"]
            home = self.user_dir(uid)
            if os.path.exists(home):
                raise AuthError("bad_request", 409, field="home")
            os.makedirs(home)
            moved = []
            try:
                for part in ("data", "config"):
                    src = (adopt or {}).get(part)
                    dst = os.path.join(home, part)
                    if src and os.path.isdir(src):
                        os.rename(src, dst)          # same file system, atomic; a failure raises before any record
                        moved.append((dst, src))
                    else:
                        os.makedirs(dst)
            except OSError:
                for dst, src in reversed(moved):
                    os.rename(dst, src)
                shutil.rmtree(home, ignore_errors=True)
                raise
            u = {"id": uid, "name": name, "role": "admin", "hash": h, "created": now, "avatar": ""}
            self._db["users"].append(u)
            self._db["next"] += 1
            self._save_users()
            try:
                os.remove(self._setup_file)
            except OSError:
                pass
            self._audit("setup", actor=uid, target=uid, ip=ip, adopted=bool(moved))
            return self._new_session(uid, ip, ua, False), self._self(u)

    # ── sign in / out ──
    def login(self, name, password, ip="", ua="", remember=False):
        if not isinstance(name, str) or not isinstance(password, str) or len(password) > 256:
            raise AuthError("bad_request")
        with self._lock:
            if self.needs_setup:
                raise AuthError("not_set_up", 409)
            u = self._by_login(name)
            uid = u["id"] if u else None
            wait = self._blocked(ip, uid)
            if wait:
                self._audit("login", target=uid, ip=ip, ok=False, why="locked")
                raise AuthError("locked", 429, retry_after=wait)
            u = dict(u) if u else None
        ok, rehash = self._verify(u, password)   # outside the lock: a slow hash must not stall every request
        with self._lock:
            if not ok:
                self._failed(ip, uid)
                self._audit("login", target=uid, ip=ip, ok=False)
                raise AuthError("bad_credentials", 401)
            u = self._user(uid)
            if u is None or u.get("disabled"):
                self._audit("login", target=uid, ip=ip, ok=False, why="disabled")
                raise AuthError("disabled", 403)
            others = self._live_users() - {uid}
            if len(others) >= self.max_active:
                self._audit("login", target=uid, ip=ip, ok=False, why="active_limit")
                raise AuthError("active_limit", 409)
            rec = self._ip.get(ip)
            if rec:
                rec["fails"] = []
        if rehash:
            h = self._hash(password)
            with self._lock:
                cur = self._user(uid)
                if cur:
                    cur["hash"] = h
                    self._save_users()
        with self._lock:
            u = self._user(uid)
            self._audit("login", actor=uid, target=uid, ip=ip)
            return self._new_session(uid, ip, ua, remember), self._self(u)

    def logout(self, token):
        s = self.session(token)
        if s:
            with self._lock:
                self._sessions.pop(s["key"], None)
                self._save_sessions()
                self._audit("logout", actor=s["user"], target=s["user"], ip=s.get("ip", ""))

    def change_password(self, token, old, new, ip=""):
        s = self.session(token)
        if not s:
            raise AuthError("signin_required", 401)
        with self._lock:
            u = self._user(s["user"])
            if not u:
                raise AuthError("signin_required", 401)
            u = dict(u)
        if not isinstance(old, str):
            raise AuthError("bad_request")
        self._check_password(new, u["name"])
        with self._lock:
            wait = self._blocked(ip, u["id"])
        if wait:
            raise AuthError("locked", 429, retry_after=wait)
        ok, _ = self._check(old, u["hash"])
        if not ok:
            with self._lock:
                self._failed(ip, u["id"])
                self._audit("password", actor=u["id"], target=u["id"], ip=ip, ok=False)
            raise AuthError("bad_credentials", 401)
        h = self._hash(new)
        with self._lock:
            cur = self._user(u["id"])
            cur["hash"] = h
            cur.pop("must_change", None)
            self._save_users()
            self._revoke_user(u["id"])               # every session of this user, this one too...
            self._audit("password", actor=u["id"], target=u["id"], ip=ip)
            return self._new_session(u["id"], ip, s.get("ua", ""), s.get("remember"))   # ...and a fresh one

    def rescue(self, name, password):
        """From the device's shell or the server's (no browser, no session): set an account's password, enable
        it, close its sessions. For an administrator locked out of their own device."""
        with self._lock:
            u = self._by_login(name)
            if not u:
                raise AuthError("not_found", 404)
            uname = u["name"]
        self._check_password(password, uname)
        h = self._hash(password)
        with self._lock:
            u = self._by_login(name)
            u["hash"] = h
            u.pop("must_change", None)
            u.pop("disabled", None)
            self._save_users()
            self._revoke_user(u["id"])
            self._audit("rescue", target=u["id"])
            return self._self(u)

    # ── administration ──
    def accounts(self):
        with self._lock:
            ids = [u["id"] for u in self._db["users"]]
        for uid in ids:                       # outside the lock: walking a big folder must not stall every request
            self._measure(uid, max_age=60)
        with self._lock:
            live = self._live_users()
            return [self._admin_view(u, live) for u in self._db["users"]]

    def create(self, actor, name, password, role="user", quota=None, avatar="", ip=""):
        if role not in ("admin", "user"):
            raise AuthError("bad_request", field="role")
        with self._lock:
            if len(self._db["users"]) >= self.max_users:
                raise AuthError("users_max", 409)
            name = self._check_name(name)
        self._check_password(password, name)
        quota, avatar = self._check_quota(quota), self._check_avatar(avatar)
        h = self._hash(password)
        with self._lock:
            if len(self._db["users"]) >= self.max_users:
                raise AuthError("users_max", 409)
            name = self._check_name(name)
            uid = "u%d" % self._db["next"]
            home = self.user_dir(uid)
            if os.path.exists(home):          # an id is never reused; a leftover folder is not someone's to inherit
                raise AuthError("bad_request", 409, field="home")
            os.makedirs(os.path.join(home, "data"))
            os.makedirs(os.path.join(home, "config"))
            u = {"id": uid, "name": name, "role": role, "hash": h, "created": int(self.clock()), "avatar": avatar,
                 "quota": quota}
            self._db["users"].append(u)
            self._db["next"] += 1
            self._save_users()
            self._audit("create", actor=actor, target=uid, ip=ip, role=role)
            return self._admin_view(u, set())

    def update(self, actor, uid, ip="", **fields):
        with self._lock:
            u = self._user(uid)
            if not u:
                raise AuthError("not_found", 404)
        pw = fields.get("password")
        if pw is not None:
            self._check_password(pw, fields.get("name", u["name"]))
            h = self._hash(pw)
        with self._lock:
            u = self._user(uid)
            if not u:
                raise AuthError("not_found", 404)
            new = dict(u)
            if "name" in fields:
                new["name"] = self._check_name(fields["name"], exclude=uid)
            if "role" in fields:
                if fields["role"] not in ("admin", "user"):
                    raise AuthError("bad_request", field="role")
                new["role"] = fields["role"]
            if "disabled" in fields:
                if not isinstance(fields["disabled"], bool):
                    raise AuthError("bad_request", field="disabled")
                new["disabled"] = fields["disabled"]
            if "quota" in fields:
                new["quota"] = self._check_quota(fields["quota"])
            if "avatar" in fields:
                new["avatar"] = self._check_avatar(fields["avatar"])
            if u["role"] == "admin" and not u.get("disabled") and \
                    (new["role"] != "admin" or new.get("disabled")) and not self._admins(exclude=uid):
                raise AuthError("last_admin", 409)
            if pw is not None:
                new["hash"], new["must_change"] = h, True
            revoke = pw is not None or new["role"] != u["role"] or (new.get("disabled") and not u.get("disabled"))
            u.clear()
            u.update(new)
            self._save_users()
            if revoke:
                self._revoke_user(uid)
            self._audit("update", actor=actor, target=uid, ip=ip,
                        fields=sorted(k for k in fields if k != "password") + (["password"] if pw is not None else []))
            return self._admin_view(u, self._live_users())

    def delete(self, actor, uid, data="archive", confirm_password=None, ip=""):
        if data not in ("archive", "erase"):
            raise AuthError("bad_request", field="data")
        with self._lock:
            u = self._user(uid)
            if not u:
                raise AuthError("not_found", 404)
            if u["role"] == "admin" and not u.get("disabled") and not self._admins(exclude=uid):
                raise AuthError("last_admin", 409)
            me = dict(self._user(actor) or {})
        if data == "erase":
            with self._lock:
                wait = self._blocked(ip, actor)
            if wait:
                raise AuthError("locked", 429, retry_after=wait)
            ok = bool(me) and isinstance(confirm_password, str) and self._check(confirm_password, me["hash"])[0]
            if not ok:
                with self._lock:
                    self._failed(ip, actor)
                raise AuthError("bad_credentials", 401)
        with self._lock:
            u = self._user(uid)
            if not u:
                raise AuthError("not_found", 404)
            home = self.user_dir(uid)
            if os.path.isdir(home):
                if data == "erase":
                    shutil.rmtree(home)
                else:
                    attic = os.path.join(self.home_dir, ".deleted")
                    os.makedirs(attic, exist_ok=True)
                    os.rename(home, os.path.join(attic, "%s-%s" % (uid, time.strftime("%Y%m%d-%H%M%S", time.gmtime(self.clock())))))
            self._db["users"] = [x for x in self._db["users"] if x["id"] != uid]
            self._save_users()
            self._revoke_user(uid)
            self._usage.pop(uid, None)
            self._audit("delete", actor=actor, target=uid, ip=ip, data=data)

    def sessions_of(self, grant):
        with self._lock:
            now = int(self.clock())
            mine = grant.session["key"] if grant.session else None
            out = []
            for k, s in self._sessions.items():
                if not self._live(s, now) or (grant.role != "admin" and s["user"] != grant.user["id"]):
                    continue
                out.append({"id": s["id"], "user": s["user"], "created": s["created"], "seen": s["seen"],
                            "ip": s.get("ip", ""), "ua": s.get("ua", ""), "current": k == mine})
            return out

    def revoke(self, grant, sid, ip=""):
        with self._lock:
            for k, s in list(self._sessions.items()):
                if s["id"] == sid and (grant.role == "admin" or s["user"] == grant.user["id"]):
                    del self._sessions[k]
                    self._save_sessions()
                    self._audit("revoke", actor=grant.user["id"], target=s["user"], ip=ip)
                    return
            raise AuthError("not_found", 404)

    def audit_tail(self, limit=100):
        limit = max(1, min(int(limit), 500))
        lines = []
        for p in (self._audit_file + ".1", self._audit_file):
            try:
                with open(p, encoding="utf-8") as f:
                    lines += f.read().splitlines()
            except OSError:
                pass
        out = []
        for ln in lines[-limit:]:
            try:
                out.append(json.loads(ln))
            except ValueError:
                pass
        return out

    # ── the gate ──
    def route(self, req):
        """The request's path as the routes are written (/api/...), without the base path. A path that is not
        canonical is refused: if the gate read '/api/fs/../users/create' as a file route while the router
        resolved it to the accounts route, the gate would have decided a different route than the one run."""
        p = req.path.split("?", 1)[0]
        if "%" in p:
            p = unquote(p)
        if self.base != "/" and p.startswith(self.base):
            p = "/" + p[len(self.base):]
        if "\x00" in p or "\\" in p or "//" in p or any(s in (".", "..") for s in p.split("/")):
            raise AuthError("bad_request", field="path")
        return p

    def gate(self, req):
        """Decide a request on a device with accounts. None: accounts are not on (use the old pairing).
        Otherwise a Grant, or an AuthError to answer with refusal()."""
        if not self.multi:
            return None
        path = self.route(req)
        # Origin first, also for loopback: the device's own services send none, but a web page open in a browser ON
        # the device reaches loopback too, and must not pass for the device.
        origin = req.headers.get("origin")
        if origin is not None and req.method not in ("GET", "HEAD", "OPTIONS") and                 not self._same_origin(origin, req.headers.get("host", "")):
            raise AuthError("bad_origin", 403)
        if req.local and self.local_trust and origin is None:
            owner = self.owner()
            if owner:
                return Grant(owner, None, "admin", device=True)
        role = self.roles.role(req.method, path)
        s = self.session(req.cookie())
        u = None
        if s:
            with self._lock:
                rec = self._user(s["user"])
                u = self._self(rec) if rec and not rec.get("disabled") else None
            if u is None:
                s = None
        if role in OPEN_ROLES:
            return Grant(u, s, u["role"] if u else role)
        if not u:
            raise AuthError("signin_required", 401)
        if u.get("must_change") and path not in ("/api/auth/password", "/api/auth/logout", "/api/auth/status"):
            raise AuthError("must_change", 403)
        if RANK[u["role"]] < RANK[role]:
            raise AuthError("forbidden", 403)
        return Grant(u, s, u["role"])

    @staticmethod
    def _same_origin(origin, host):
        if not host or origin == "null":
            return False
        m = re.match(r"^https?://([^/]+)$", origin.strip())
        return bool(m) and m.group(1).lower() == host.strip().lower()

    # ── the file space ──
    def _mounts(self, user):
        own = {("data",): Mount(os.path.join(self.user_dir(user["id"]), "data")),
               ("system", "config"): Mount(os.path.join(self.user_dir(user["id"]), "config"))}
        both = dict(self.shared)
        both.update(own)
        return both

    def mounts_for(self, user):
        """Logical roots this user can at least read (for /api/fs/mounts)."""
        return sorted("/" + "/".join(k) for k, m in self._mounts(user).items() if RANK[user["role"]] >= RANK[m.read])

    def resolve(self, user, logical, write=False, mkdir=False):
        """A logical path of the file API → the real path inside this user's space.

        Never another user's folder: per-user roots come from the session, and the real path (symlinks
        followed) must land inside a folder the user may read — or write, for a write. Writing to a mount's
        own root (deleting /data) is refused. The returned path is the joined one; it has been checked as
        resolved, so the caller may still treat a symlink as the link itself.
        mkdir=True: creating a folder that already is a mount's root (every app's mkdirp starts with /data) is
        "it exists", as on every device without accounts; the root still cannot be written to otherwise.
        """
        if not isinstance(logical, str) or not logical.startswith("/") or "\x00" in logical or "\\" in logical:
            raise AuthError("bad_request", field="path")
        segs = [s for s in logical.split("/") if s not in ("", ".")]
        if ".." in segs:
            raise AuthError("bad_request", field="path")
        mounts = self._mounts(user)
        best = None
        for pre in mounts:
            if tuple(segs[:len(pre)]) == pre and (best is None or len(pre) > len(best)):
                best = pre
        if best is None:
            raise AuthError("not_found", 404)
        rank = RANK[user["role"]]
        m = mounts[best]
        if mkdir and rank >= RANK[m.read]:
            # A folder that already exists is "made" for anyone who may read it: every mkdirp walks /system on its way
            # to the user's own /system/config, and creating what is there changes nothing.
            there = os.path.join(m.root, *segs[len(best):])
            if os.path.isdir(there) and self._readable(user, mounts, os.path.realpath(there)):
                return there
        need = "write" if write else "read"
        if rank < RANK[getattr(m, need)]:
            raise AuthError("forbidden", 403)
        rest = segs[len(best):]
        if write and not rest and not mkdir:
            raise AuthError("forbidden", 403)             # a mount's own root: never deleted, moved or overwritten
        joined = os.path.join(m.root, *rest)
        real = os.path.realpath(joined)
        owner = None
        for mm in mounts.values():
            r = os.path.realpath(mm.root)
            if _inside(real, r) and (owner is None or len(r) > len(owner[0])):
                owner = (r, mm)
        if owner is None or rank < RANK[getattr(owner[1], need)]:
            raise AuthError("forbidden", 403)
        if write and real == owner[0] and not mkdir:
            raise AuthError("forbidden", 403)
        return joined

    @staticmethod
    def _readable(user, mounts, real):
        best = None
        for mm in mounts.values():
            r = os.path.realpath(mm.root)
            if _inside(real, r) and (best is None or len(r) > len(best[0])):
                best = (r, mm)
        return best is not None and RANK[user["role"]] >= RANK[best[1].read]

    # ── quota ──
    def _measure(self, uid, max_age=30):
        now = self.mono()
        got = self._usage.get(uid)
        if got is None or now - got[1] > max_age:
            got = (_tree_size(self.user_dir(uid)), now)
            self._usage[uid] = got
        return got[0]

    def quota_check(self, user, incoming, replacing=0):
        """Before a write of `incoming` bytes (replacing a file of `replacing` bytes): AuthError no_space (507)
        if it would take the user over their quota. Counted as written straight away (a burst of writes cannot
        slip past the same stale measure)."""
        with self._lock:
            u = self._user(user["id"])
            q = u.get("quota") if u else None
        if q is None:
            return
        self._measure(user["id"])
        with self._lock:
            used = self._usage[user["id"]][0]
            after = used + max(0, int(incoming)) - max(0, int(replacing))
            if after > q:
                raise AuthError("no_space", 507, quota=q, used=used)
            self._usage[user["id"]] = (after, self._usage[user["id"]][1])

    # ── /api/auth/status, /api/system/caps ──
    def status_fields(self, req):
        """Fields to merge into /api/auth/status, AFTER the backend's own (users.multi). With accounts on,
        `paired` means signed in, and `required`/`auth` tell a web OS older than accounts that something is
        needed (it shows its lock; the shell it then loads from the device knows accounts)."""
        out = {"multi": self.multi, "setup": self.needs_setup}
        if not self.multi:
            return out
        out.update(required=True, auth="account")
        s = self.session(req.cookie())
        with self._lock:
            u = self._user(s["user"]) if s else None
            if u and not u.get("disabled"):
                out["user"] = self._self(u)
            out["paired"] = "user" in out
            if self.list_users:
                out["users"] = [self._public(x) for x in self._db["users"] if not x.get("disabled")]
        return out

    def limits(self):
        return {"users_max": self.max_users, "users_active_max": self.max_active}

    # ── the routes ──
    def handle(self, req):
        """Answer the account routes (/api/auth/setup|login|logout|password, /api/users*) and, with accounts on,
        refuse the old pairing routes (accounts_on). None for every other route."""
        try:
            p = self.route(req)
        except AuthError as e:
            return refusal(e)
        if p in PAIR_ROUTES:
            return refusal(AuthError("accounts_on", 409)) if self.multi else None
        if not (p == "/api/users" or p.startswith("/api/users/") or p in ACCOUNT_ROUTES):
            return None
        try:
            return self._handle(req, p)
        except AuthError as e:
            return refusal(e)

    def _handle(self, req, p):
        m, ip = req.method, req.ip
        ua = req.headers.get("user-agent", "")
        if p == "/api/auth/setup":
            if m != "POST":
                raise AuthError("not_found", 404)
            if req.headers.get("origin") is not None and not self._same_origin(req.headers["origin"], req.headers.get("host", "")):
                raise AuthError("bad_origin", 403)
            b = req.json()
            token, user = self.setup(b.get("name"), b.get("password"), physical=req.physical, pin=b.get("pin"),
                                     token=b.get("token"), ip=ip, ua=ua)
            return Response(200, {"ok": True, "user": user}, [self.cookie(token, req.https)])
        if self.needs_setup:
            raise AuthError("not_set_up", 409)
        grant = self.gate(req)
        if p == "/api/auth/login" and m == "POST":
            b = req.json()
            remember = bool(b.get("remember"))
            token, user = self.login(b.get("user"), b.get("password"), ip=ip, ua=ua, remember=remember)
            return Response(200, {"ok": True, "user": user}, [self.cookie(token, req.https, remember)])
        if p == "/api/auth/logout" and m == "POST":
            self.logout(req.cookie())
            return Response(200, {"ok": True}, self.clear_cookies(req.https))
        if p == "/api/auth/password" and m == "POST":
            if not grant.session:
                raise AuthError("signin_required", 401)
            b = req.json()
            token = self.change_password(req.cookie(), b.get("old"), b.get("new"), ip=ip)
            return Response(200, {"ok": True}, [self.cookie(token, req.https, grant.session.get("remember"))])
        actor = "device" if grant.device else grant.user["id"]
        if p == "/api/users" and m in ("GET", "HEAD"):
            return Response(200, {"users": self.accounts(), "max": self.max_users, "active_max": self.max_active})
        if p == "/api/users/create" and m == "POST":
            b = req.json()
            u = self.create(actor, b.get("name"), b.get("password"), role=b.get("role", "user"),
                            quota=b.get("quota"), avatar=b.get("avatar", ""), ip=ip)
            return Response(200, {"ok": True, "user": u})
        if p == "/api/users/update" and m == "POST":
            b = req.json()
            fields = {k: b[k] for k in ("name", "role", "disabled", "quota", "avatar", "password") if k in b}
            u = self.update(actor, str(b.get("id", "")), ip=ip, **fields)
            return Response(200, {"ok": True, "user": u})
        if p == "/api/users/delete" and m == "POST":
            b = req.json()
            self.delete(grant.user["id"], str(b.get("id", "")), data=b.get("data", "archive"),
                        confirm_password=b.get("confirm_password"), ip=ip)
            return Response(200, {"ok": True})
        if p == "/api/users/sessions" and m in ("GET", "HEAD"):
            return Response(200, {"sessions": self.sessions_of(grant)})
        if p == "/api/users/sessions/revoke" and m == "POST":
            self.revoke(grant, str(req.json().get("id", "")), ip=ip)
            return Response(200, {"ok": True})
        if p == "/api/users/audit" and m in ("GET", "HEAD"):
            v = req.query.get("limit", "100")
            try:
                limit = int(v[0] if isinstance(v, list) else v)
            except (ValueError, IndexError):
                raise AuthError("bad_request", field="limit")
            return Response(200, {"events": self.audit_tail(limit)})
        raise AuthError("not_found", 404)


# ── rescue and installer, without a browser ──────────────────────────────────────────────────────────────────
def main(argv=None):
    import argparse, getpass, sys
    ap = argparse.ArgumentParser(description="NucleoOS accounts, from the server's shell (stop the server first).")
    ap.add_argument("--auth", required=True, help="the accounts folder (auth_dir)")
    ap.add_argument("--home", required=True, help="the users' folders (home_dir)")
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("list", help="accounts and their roles")
    rp = sub.add_parser("reset-password", help="set a password, enable the account, close its sessions")
    rp.add_argument("name")
    tp = sub.add_parser("setup-token", help="a one-time token for the first administrator (no console)")
    tp.add_argument("--ttl", type=int, default=3600)
    a = ap.parse_args(argv)
    try:
        u = Users(a.auth, a.home, roles=Roles({}))
    except RuntimeError as e:
        print(e, file=sys.stderr)
        return 2
    try:
        if a.cmd == "list":
            for x in u.accounts():
                print("%-6s %-6s %-9s %s" % (x["id"], x["role"], "disabled" if x["disabled"] else "", x["name"]))
        elif a.cmd == "reset-password":
            pw = sys.stdin.readline().rstrip("\n") if not sys.stdin.isatty() else getpass.getpass("New password: ")
            print("ok:", u.rescue(a.name, pw)["name"])
        elif a.cmd == "setup-token":
            print(u.issue_setup_token(a.ttl))
        else:
            ap.print_help()
            return 1
    except AuthError as e:
        print("refused:", e.code, file=sys.stderr)
        return 1
    finally:
        u.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
