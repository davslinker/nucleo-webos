# SPDX-License-Identifier: AGPL-3.0-or-later
"""Extract the /api routes every NucleoOS backend registers, and the ones the shared web OS calls.

Reads the source of the four backends (Cardputer firmware, Handheld server.py, P4 nv_web, Web service
worker) from their repositories next to this one - their COMMITTED state (HEAD), never another session's
uncommitted work - and nucleo-webos' shell/ and apps/ as they are on disk. Writes the inventory that
contract/roles.json, the capability tables and the conformance suite are checked against.

    python tools/contract/extract_routes.py            writes contract/routes.json
    python tools/contract/extract_routes.py --check    fails if contract/routes.json is out of date
    python tools/contract/extract_routes.py --worktree read the editions' files on disk instead of HEAD
    [--root DIR]                                       where the edition repositories are (default: next to this one)

Needs the edition repositories, so it runs on a developer's machine, not in CI. After a change: run
check_roles.py (a new route needs a role), then versions.py and gen_caps.py.
"""
import io, json, os, re, shutil, subprocess, sys, tarfile, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
WEBOS = os.path.normpath(os.path.join(HERE, "..", ".."))
_args = sys.argv[1:]
ROOT = os.path.abspath(_args[_args.index("--root") + 1] if "--root" in _args else os.path.join(WEBOS, ".."))
WORKTREE = "--worktree" in _args
_TMP = []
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


def committed(repo, sub):
    """`sub` of the repository as committed at HEAD, in a temporary folder (the working tree may hold another
    session's unfinished work)."""
    r = os.path.join(ROOT, repo)
    if WORKTREE:
        return os.path.join(r, sub)
    out = subprocess.run(["git", "-C", r, "archive", "--format=tar", "HEAD", sub], capture_output=True)
    if out.returncode != 0:
        sys.exit("cannot read %s:%s at HEAD: %s" % (repo, sub, out.stderr.decode(errors="replace").strip()))
    tmp = tempfile.mkdtemp(prefix="nucleo-routes-")
    _TMP.append(tmp)
    with tarfile.open(fileobj=io.BytesIO(out.stdout)) as tar:
        for m in tar.getmembers():          # plain files and folders only, inside the temporary folder
            if (m.isfile() or m.isdir()) and not m.name.startswith(("/", "..")) and ".." not in m.name.split("/"):
                tar.extract(m, tmp)
    return os.path.join(tmp, sub)


def build():
    try:
        backends = {
            "cardputer": esp_idf(committed("NucleoOs", "firmware/components")),
            "handheld": handheld(committed("NucleoOS-Handheld-Edition", "nucleos-webos/server.py")),
            "p4": esp_idf(committed("NucleoOS-P4", "components")),
            "web": service_worker(committed("NucleoOS-Web", "porta/sw.js")),
        }
    finally:
        for t in _TMP:
            shutil.rmtree(t, ignore_errors=True)
    used = client()
    return json.dumps({
        "backends": {b: {p: sorted(m) for p, m in sorted(r.items())} for b, r in backends.items()},
        "used_by": {p: sorted(s) for p, s in sorted(used.items())},
    }, indent=1) + "\n"


if __name__ == "__main__":
    text = build()
    path = os.path.join(WEBOS, "contract", "routes.json")
    if "--check" in _args:
        with open(path, encoding="utf-8") as f:
            if f.read() != text:
                sys.exit("contract/routes.json is out of date: run tools/contract/extract_routes.py, then check_roles.py, "
                         "versions.py and gen_caps.py")
        print("routes: ok")
    else:
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        print("contract/routes.json written")
