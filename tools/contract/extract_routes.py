# SPDX-License-Identifier: AGPL-3.0-or-later
"""Extract the /api routes every NucleoOS backend registers, and the ones the shared web OS calls.

Reads the source of the four backends (Cardputer firmware, Handheld server.py, P4 nv_web, Web service
worker) from their repositories next to this one, and nucleo-webos' shell/ and apps/. Writes a JSON
inventory that contract/api.yaml and the conformance suite are checked against.

    python tools/contract/extract_routes.py [ROOT] > contract/routes.json
"""
import json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
WEBOS = os.path.normpath(os.path.join(HERE, "..", ".."))
ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(WEBOS, ".."))
SKIP_DIRS = {"managed_components", "build", ".git", "node_modules", "vendor", "emulatorjs", "vosk"}


def files(base, exts):
    for dp, dn, fn in os.walk(base):
        dn[:] = [d for d in dn if d not in SKIP_DIRS and not d.startswith("build")]
        for f in fn:
            if f.endswith(exts):
                yield os.path.join(dp, f)


def read(p):
    with open(p, encoding="utf-8", errors="replace") as f:
        return f.read()


def add(out, path, method):
    path = path.rstrip("/") if path != "/api/" else path
    out.setdefault(path, set()).add(method)


def esp_idf(base):
    out = {}
    rx = [re.compile(r'\.uri\s*=\s*"(/api/[^"]*)"\s*,\s*\.method\s*=\s*HTTP_(\w+)'),
          re.compile(r'\{\s*"(/api/[^"]*)"\s*,\s*HTTP_(\w+)'),
          re.compile(r'\.method\s*=\s*HTTP_(\w+)\s*,\s*\.uri\s*=\s*"(/api/[^"]*)"')]
    for p in files(base, (".c", ".cpp", ".h")):
        t = read(p)
        for r in rx[:2]:
            for m in r.finditer(t):
                add(out, m.group(1), m.group(2))
        for m in rx[2].finditer(t):
            add(out, m.group(2), m.group(1))
    return out


def handheld(server):
    out = {}
    t = read(server).split("\n")
    method = None
    for line in t:
        s = line.strip()
        if s.startswith("def do_GET") or s.startswith("def do_HEAD"):
            method = "GET"
        elif s.startswith("def do_POST"):
            method = "POST"
        elif s.startswith("def do_PUT"):
            method = "PUT"
        elif s.startswith("def do_DELETE"):
            method = "DELETE"
        elif re.match(r"def \w", s) and not line.startswith("        "):
            method = method if line.startswith("    def do_") else method
        if not method:
            continue
        for m in re.finditer(r'p\s*==\s*"(/api/[^"]*)"', line):
            add(out, m.group(1), method)
        for m in re.finditer(r'p\.startswith\(\s*"(/api/[^"]*)"', line):
            if m.group(1) != "/api/":          # the catch-all is the JSON 404 for unknown routes, not a route
                add(out, m.group(1) + "*", method)
        for m in re.finditer(r'p\s+in\s*\(([^)]*)\)', line):
            for q in re.findall(r'"(/api/[^"]*)"', m.group(1)):
                add(out, q, method)
    return out


def service_worker(sw):
    out = {}
    for m in re.finditer(r"case\s+'(/api/[^']*)'", read(sw)):
        add(out, m.group(1), "ANY")
    for m in re.finditer(r"startsWith\('(/api/[^']*)'\)", read(sw)):
        add(out, m.group(1) + "*", "ANY")
    return out


def client():
    out = {}
    rx = re.compile(r"/api/[a-zA-Z0-9_/-]+")
    for sub in ("shell", "apps"):
        for p in files(os.path.join(WEBOS, sub), (".js", ".mjs", ".html")):
            if p.endswith(".test.mjs"):
                continue
            rel = os.path.relpath(p, WEBOS).replace(os.sep, "/")
            for m in rx.finditer(read(p)):
                out.setdefault(m.group(0).rstrip("/"), set()).add(rel.split("/")[1] if rel.startswith("apps/") else "shell")
    return out


backends = {
    "cardputer": esp_idf(os.path.join(ROOT, "NucleoOs", "firmware", "components")),
    "handheld": handheld(os.path.join(ROOT, "NucleoOS-Handheld-Edition", "nucleos-webos", "server.py")),
    "p4": esp_idf(os.path.join(ROOT, "NucleoOS-P4", "components")),
    "web": service_worker(os.path.join(ROOT, "NucleoOS-Web", "porta", "sw.js")),
}
used = client()
json.dump({
    "backends": {b: {p: sorted(m) for p, m in sorted(r.items())} for b, r in backends.items()},
    "used_by": {p: sorted(s) for p, s in sorted(used.items())},
}, sys.stdout, indent=1)
