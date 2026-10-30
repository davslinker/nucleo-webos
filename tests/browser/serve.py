# SPDX-License-Identifier: AGPL-3.0-or-later
"""A tiny device for browser tests: serves the shell, apps and the test pages, plus /api/fs/* on a temp SD.

    python tests/browser/serve.py            then open http://127.0.0.1:8791/harness.html

Layout, like a device: /<file> -> shell/<file>, /apps/<id>/<f> -> apps/<id>/www/<f> (manifest.json from
apps/<id>/), /harness.html, /probe.html, /smoke.html, /pack.html, /myapps.html -> tests/browser/,
/fixtures/archives/* -> tests/fixtures/archives/. The file API keeps every path under /data in
a temp folder and listens on 127.0.0.1 only. No CORS headers on purpose: a real device sends none.
"""
import http.server
import json
import os
import pathlib
import tempfile
import urllib.parse

REPO = pathlib.Path(__file__).resolve().parents[2]
HERE = pathlib.Path(__file__).resolve().parent
SD = pathlib.Path(os.environ.get("NUCLEO_TEST_SD") or tempfile.mkdtemp(prefix="nucleo-browser-sd-"))
PORT = int(os.environ.get("PORT", "8791"))
TYPES = {".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
         ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".wasm": "application/wasm"}


def sd_path(logical):
    p = pathlib.PurePosixPath("/" + (logical or "").lstrip("/"))
    parts = [x for x in p.parts if x not in ("/", ".", "")]
    if ".." in parts or not parts or parts[0] != "data":
        return None
    return SD.joinpath(*parts)


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send(self, code, body=b"", ctype="text/plain"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def static(self, path):
        if path in ("/harness.html", "/probe.html", "/smoke.html", "/pack.html", "/myapps.html"):
            f = HERE / path[1:]
        elif path.startswith("/fixtures/archives/") and ".." not in path:
            f = REPO / "tests" / path[1:]
        elif path.startswith("/apps/"):
            parts = path.split("/")[2:]
            if len(parts) < 2 or ".." in parts:
                return self.send(404)
            app, rest = parts[0], "/".join(parts[1:]) or "index.html"
            f = REPO / "apps" / app / (rest if rest == "manifest.json" else "www/" + rest)
        else:
            rest = path.lstrip("/") or "index.html"
            if ".." in rest.split("/"):
                return self.send(404)
            f = REPO / "shell" / rest
        if not f.is_file():
            return self.send(404, b"not found")
        self.send(200, f.read_bytes(), TYPES.get(f.suffix, "application/octet-stream"))

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if u.path == "/api/fs/read":
            f = sd_path(q.get("path", [""])[0])
            if not f or not f.is_file():
                return self.send(404, b"not found")
            data = f.read_bytes()
            rng = self.headers.get("Range", "")
            if rng.startswith("bytes="):                    # like the devices: Range reads (video players use them)
                a, _, b = rng[6:].partition("-")
                a = int(a or 0); b = min(int(b) if b else len(data) - 1, len(data) - 1)
                if a > b or a >= len(data):
                    return self.send(416, b"")
                self.send_response(206)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Range", f"bytes {a}-{b}/{len(data)}")
                self.send_header("Content-Length", str(b - a + 1))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data[a:b + 1])
                return
            return self.send(200, data)
        if u.path == "/api/fs/list":
            f = sd_path(q.get("path", [""])[0])
            if not f or not f.is_dir():
                return self.send(404, b"not found")
            entries = [{"name": c.name, "type": "dir" if c.is_dir() else "file", "size": c.stat().st_size if c.is_file() else 0}
                       for c in sorted(f.iterdir())]
            return self.send(200, json.dumps({"entries": entries}).encode(), "application/json")
        if u.path == "/api/test/sd":                       # for the harness: what is on the "SD" now (binary: its size)
            def show(p):
                b = p.read_bytes()
                try:
                    return b.decode("utf-8") if not b.startswith(b"%PDF") else {"bytes": len(b)}
                except UnicodeDecodeError:
                    return {"bytes": len(b)}
            out = {str(p.relative_to(SD)).replace(os.sep, "/"): show(p) for p in SD.rglob("*") if p.is_file()}
            return self.send(200, json.dumps(out).encode(), "application/json")
        self.static(u.path)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        f = sd_path(q.get("path", [""])[0])
        if u.path == "/api/fs/write" and f:
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(body)
            return self.send(200, b"ok")
        if u.path == "/api/fs/delete" and f:
            if f.is_file():
                f.unlink()
            elif f.is_dir() and not any(f.iterdir()):     # like the devices: a file or an EMPTY folder
                f.rmdir()
            else:
                return self.send(404 if not f.exists() else 409, b"not found" if not f.exists() else b"not empty")
            return self.send(200, b"ok")
        if u.path == "/api/fs/move":
            a, b = sd_path(q.get("from", [""])[0]), sd_path(q.get("to", [""])[0])
            if not a or not b or not a.is_file():
                return self.send(404, b"not found")
            if b.exists():                                 # like the Handheld: no silent replace
                return self.send(400, b"destination exists")
            b.parent.mkdir(parents=True, exist_ok=True)
            a.rename(b)
            return self.send(200, b"ok")
        if u.path == "/api/fs/mkdir" and f:
            f.mkdir(parents=True, exist_ok=True)
            return self.send(200, b"ok")
        self.send(404, b"not found")


if __name__ == "__main__":
    print(f"test device on http://127.0.0.1:{PORT}/harness.html  (SD: {SD})", flush=True)
    http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
