# SPDX-License-Identifier: AGPL-3.0-or-later
"""A minimal backend with accounts, for the conformance suite: contract/backends/users.py wired to a file API.

    python tests/conformance/users_ref_server.py [PORT] [--static BUILD] [--fresh]

--static BUILD: also serve a web OS build (tools/build.py --out BUILD: BUILD/shell, BUILD/apps/<id>/www) and the few
routes its desktop starts with, to try sign-in and Settings > Accounts in a browser. --fresh: no administrator yet
(the setup takes the PIN printed on start, as a device's pairing PIN).

Serves /api/system/caps, /api/auth/status, the file API (list, read, write, mkdir, delete, move) and every
users.multi route, on a throw-away tree, with an administrator already set up. Prints one JSON line
{"url", "admin", "password"} and serves until killed. It shows how a backend wires the module in
(gate first, then the per-user path) - it is a test fixture, never something to ship.
"""
import json, os, secrets, shutil, socket, sys, tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "contract", "backends"))
import users as U  # noqa: E402

args = sys.argv[1:]
STATIC = os.path.abspath(args[args.index("--static") + 1]) if "--static" in args else None
FRESH = "--fresh" in args
LANGS = ("it", "en", "es", "fr", "de")
port = int(args[0]) if args and args[0].isdigit() else 0
PIN = "%06d" % secrets.randbelow(10 ** 6)
root = tempfile.mkdtemp(prefix="nucleo-users-ref-")
for d in ("system", "shared", "legacy/data", "legacy/config"):
    os.makedirs(os.path.join(root, d))
# Before any account: the device's files are this tree; the first administrator adopts it (users.py setup).
LEGACY = {"data": os.path.join(root, "legacy", "data"), "config": os.path.join(root, "legacy", "config")}
USERS = U.Users(os.path.join(root, "auth"), os.path.join(root, "home"), log2n=10, pin_verifier=lambda p: p == PIN, adopt=LEGACY,
                shared={"/system": U.Mount(os.path.join(root, "system"), write="admin"),
                        "/shared": U.Mount(os.path.join(root, "shared"))})
PASSWORD = "ref-" + secrets.token_urlsafe(12)
if not FRESH:
    USERS.setup("admin", PASSWORD, physical=True, ip="127.0.0.1")
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
         ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json",
         ".wasm": "application/wasm", ".woff2": "font/woff2"}


def static_file(path):
    """A file of the build for a URL path, never outside it."""
    if path in ("", "/"):
        path = "/index.html"
    parts = path.lstrip("/").split("/")
    if parts[0] == "apps" and len(parts) >= 3:
        base, rest = os.path.join(STATIC, "apps", parts[1], "www"), parts[2:] or ["index.html"]
    else:
        base, rest = os.path.join(STATIC, "shell"), parts
    full = os.path.realpath(os.path.join(base, *rest))
    if os.path.isdir(full):
        full = os.path.join(full, "index.html")
    return full if full.startswith(os.path.realpath(base) + os.sep) and os.path.isfile(full) else None


def apps_list():
    out = []
    for a in sorted(os.listdir(os.path.join(STATIC, "apps"))):
        try:
            with open(os.path.join(STATIC, "apps", a, "manifest.json"), encoding="utf-8") as f:
                m = json.load(f)
        except (OSError, ValueError):
            continue
        out.append({"id": a, "name": m.get("name", a), "route": "/apps/%s/" % a, "icon": m.get("icon", ""),
                    "enabled": True, "category": m.get("category", "")})
    return out


def legacy(path, write=False, mkdir=False):
    """The file API of a device that has no account yet (the fixture's stand-in for a backend's own resolver)."""
    segs = [x for x in str(path).split("/") if x not in ("", ".")]
    if ".." in segs or not segs:
        raise U.AuthError("bad_request", field="path")
    if segs[:2] == ["system", "config"]:
        return os.path.join(LEGACY["config"], *segs[2:])
    if segs[0] == "data":
        return os.path.join(LEGACY["data"], *segs[1:])
    if segs[0] == "system":
        return os.path.join(root, "system", *segs[1:])
    raise U.AuthError("not_found", 404)


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send_json(self, status, body, extra=()):
        data = json.dumps(body).encode()
        self.send_response(status)
        for k, v in [("Content-Type", "application/json"), ("Cache-Control", "no-store")] + list(extra):
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def send_bytes(self, data):
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_any(self):
        u = urlsplit(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else b""
        req = U.Request(self.command, u.path, q, body, dict(self.headers.items()), ip=self.client_address[0])
        out = USERS.handle(req)
        if out is not None:
            return self.send_json(out.status, out.body, [h for h in out.headers() if h[0] == "Set-Cookie"])
        if STATIC and not u.path.startswith("/api/"):
            f = static_file(u.path)
            if not f:
                return self.send_json(404, {"ok": False, "error": "not_found"})
            with open(f, "rb") as fh:
                data = fh.read()
            self.send_response(200)
            self.send_header("Content-Type", TYPES.get(os.path.splitext(f)[1], "application/octet-stream"))
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            return self.wfile.write(data)
        if STATIC and u.path == "/api/status":
            return self.send_json(200, {"os": "NucleoOS", "version": "0.0.0-ref"})
        if u.path == "/api/system/caps":
            return self.send_json(200, {"api": 1, "edition": "handheld", "version": "0.0.0-ref",
                                        "caps": ["fs.stat", "users.multi", "users.quota"], "limits": USERS.limits()})
        if u.path == "/api/auth/status":
            st = {"paired": False}
            st.update(USERS.status_fields(req))
            return self.send_json(200, st)
        try:
            grant = USERS.gate(req)
        except U.AuthError as e:
            r = U.refusal(e)
            return self.send_json(r.status, r.body)
        if STATIC and u.path == "/api/lang":
            return self.lang(grant.user if grant else None, body)
        if STATIC and u.path == "/api/apps":
            return self.send_json(200, {"apps": apps_list()})
        if STATIC and u.path == "/api/associations":
            with open(os.path.join(STATIC, "shell", "associations.json"), encoding="utf-8") as f:
                return self.send_json(200, json.load(f))
        if STATIC and u.path == "/api/onboard":
            return self.send_json(200, {"onboarded": True})
        if not u.path.startswith("/api/fs/"):
            return self.send_json(404, {"ok": False, "error": "not_found"})
        try:
            return self.fs(u.path, q, body, grant.user if grant else None)
        except U.AuthError as e:
            r = U.refusal(e)
            return self.send_json(r.status, r.body)

    def lang(self, user, body):
        """The display language, kept like a device keeps it: ui.language of the person's settings.json."""
        logical = "/system/config/settings.json"
        real = USERS.resolve(user, logical, write=self.command == "POST") if user else legacy(logical, self.command == "POST")
        try:
            with open(real, encoding="utf-8") as f:
                settings = json.load(f)
        except (OSError, ValueError):
            settings = {}
        if self.command == "POST":
            try:
                want = json.loads(body or b"{}").get("lang")
            except ValueError:
                want = None
            if want not in LANGS:
                return self.send_json(400, {"ok": False, "error": "bad_lang"})
            settings.setdefault("ui", {})["language"] = want
            os.makedirs(os.path.dirname(real), exist_ok=True)
            with open(real, "w", encoding="utf-8") as f:
                json.dump(settings, f)
        return self.send_json(200, {"lang": settings.get("ui", {}).get("language", "en"), "available": list(LANGS)})

    def fs(self, p, q, body, user):
        write = p in ("/api/fs/write", "/api/fs/mkdir", "/api/fs/delete", "/api/fs/move")
        resolve = (lambda path, w=False, mk=False: USERS.resolve(user, path, write=w, mkdir=mk)) if user else legacy
        if p == "/api/fs/move":
            src = resolve(q.get("from", ""), True)
            dst = resolve(q.get("to", ""), True)
            if not os.path.exists(src):
                return self.send_json(404, {"ok": False, "error": "not_found"})
            if os.path.exists(dst) and q.get("overwrite") != "1":
                return self.send_json(409, {"ok": False, "error": "exists"})
            os.replace(src, dst)
            return self.send_json(200, {"ok": True})
        real = resolve(q.get("path", ""), write, p == "/api/fs/mkdir")
        if p == "/api/fs/list":
            if not os.path.isdir(real):
                return self.send_json(404, {"ok": False, "error": "not_found"})
            ents = []
            for e in sorted(os.scandir(real), key=lambda e: e.name):
                ents.append({"name": e.name, "type": "dir" if e.is_dir() else "file",
                             "size": 0 if e.is_dir() else e.stat().st_size})
            return self.send_json(200, {"entries": ents})
        if p == "/api/fs/stat":
            if not os.path.exists(real):
                return self.send_json(404, {"ok": False, "error": "not_found"})
            return self.send_json(200, {"type": "dir" if os.path.isdir(real) else "file",
                                        "size": 0 if os.path.isdir(real) else os.path.getsize(real)})
        if p == "/api/fs/read":
            if not os.path.isfile(real):
                return self.send_json(404, {"ok": False, "error": "not_found"})
            with open(real, "rb") as f:
                return self.send_bytes(f.read())
        if p == "/api/fs/write":
            old = os.path.getsize(real) if os.path.isfile(real) else 0
            if user:
                USERS.quota_check(user, len(body), replacing=old)
            os.makedirs(os.path.dirname(real), exist_ok=True)
            with open(real, "wb") as f:
                f.write(body)
            return self.send_json(200, {"ok": True})
        if p == "/api/fs/mkdir":
            os.makedirs(real, exist_ok=True)
            return self.send_json(200, {"ok": True})
        if p == "/api/fs/delete":
            if not os.path.exists(real):
                return self.send_json(404, {"ok": False, "error": "not_found"})
            if os.path.isdir(real):
                os.rmdir(real)
            else:
                os.remove(real)
            return self.send_json(200, {"ok": True})
        return self.send_json(404, {"ok": False, "error": "not_found"})

    do_GET = do_POST = handle_any


if not port:
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
srv = ThreadingHTTPServer(("127.0.0.1", port), H)
print(json.dumps({"url": "http://127.0.0.1:%d" % port, "admin": None if FRESH else "admin", "password": None if FRESH else PASSWORD,
                  "pin": PIN}), flush=True)
if "--until-stdin-closes" in args:
    # Started by a test: when the test closes our stdin (or dies, which closes it too) the server stops and its
    # temporary tree goes. A kill would skip the cleanup below and leave a folder in the temp directory every run.
    import threading

    def _watch_stdin():
        try:
            sys.stdin.buffer.read()
        except Exception:
            pass
        srv.shutdown()

    threading.Thread(target=_watch_stdin, daemon=True).start()
try:
    srv.serve_forever()
except KeyboardInterrupt:
    pass
finally:
    srv.server_close()
    USERS.close()                     # its lock file stays open otherwise, and Windows will not delete an open file
    shutil.rmtree(root, ignore_errors=True)
