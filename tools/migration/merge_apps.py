# SPDX-License-Identifier: AGPL-3.0-or-later
"""Three-way merge of the web apps copied across editions (phase 2; the shell used merge3.py).

Same method: start from the Cardputer copy when it has the app (the most evolved), then apply ONLY what
Handheld and P4 changed AFTER copying each file (base = their first committed version, theirs = their
HEAD). Differences from the shell:
  * every version is read from git HEAD, never from the working tree: other sessions may have
    uncommitted work in progress there, which is not ours to publish;
  * P4 keeps apps flat (sd/web/apps/<id>/<file>); its files map to www/<file>, its manifest stays put;
  * large third-party binaries (models, emulator cores, wasm over 1 MiB) are not copied: they are listed
    in the report with size and SHA-256, to be served as external resources.

    python tools/migration/merge_apps.py OUT [ROOT] > report.json
"""
import hashlib, json, os, re, subprocess, sys, tempfile

ROOT = os.path.abspath(sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), "..", "..", ".."))
OUT = sys.argv[1]
SRC = {"CP": ("NucleoOs", "apps"), "HH": ("NucleoOS-Handheld-Edition", "nucleos-webos/apps"), "P4": ("NucleoOS-P4", "sd/web/apps")}
EXTERNAL_RE = re.compile(r"(^|/)(vosk/models|emulatorjs/cores)/", re.I)
EXTERNAL_SIZE = 1024 * 1024


def git(repo, *a):
    return subprocess.run(["git", "-C", os.path.join(ROOT, repo), *a], capture_output=True).stdout


def canonical(ed, rel):
    """Edition path inside apps/<id>/ -> the shared layout (manifest.json + www/...)."""
    if ed != "P4" or rel == "manifest.json":
        return rel
    return "www/" + rel


def listing(ed):
    repo, d = SRC[ed]
    out = {}
    for line in git(repo, "ls-tree", "-r", "-l", "HEAD", "--", d + "/").decode("utf-8", "replace").split("\n"):
        if not line:
            continue
        meta, path = line.split("\t", 1)
        rel = path[len(d) + 1:]
        app, _, f = rel.partition("/")
        if not f or f.endswith(".gz"):
            continue
        out[(app, canonical(ed, f))] = {"path": path, "size": int(meta.split()[3])}
    return out


def blob(ed, path, rev="HEAD"):
    return git(SRC[ed][0], "show", f"{rev}:{path}")


def first_version(ed, path):
    revs = git(SRC[ed][0], "log", "--follow", "--format=%H", "--", path).decode().split()
    return blob(ed, path, revs[-1]) if revs else None


def norm(b):
    return b.replace(b"\r\n", b"\n")


def merge(ours, base, theirs, label):
    with tempfile.TemporaryDirectory() as t:
        p = [os.path.join(t, k) for k in ("o", "b", "t")]
        for f, v in zip(p, (ours, base, theirs)):
            open(f, "wb").write(v)
        r = subprocess.run(["git", "merge-file", "-L", "merged", "-L", "base", "-L", label, "--diff3", "-p", *p], capture_output=True)
        return r.stdout, max(r.returncode, 0)


have = {ed: listing(ed) for ed in SRC}
keys = sorted(set().union(*have.values()))
report = {"files": {}, "external": [], "binary_differs": []}
for app, rel in keys:
    where = [ed for ed in SRC if (app, rel) in have[ed]]
    start = "CP" if "CP" in where else where[0]
    info = have[start][(app, rel)]
    if info["size"] > EXTERNAL_SIZE or EXTERNAL_RE.search(rel):
        data = blob(start, info["path"])
        report["external"].append({"app": app, "path": rel, "size": info["size"], "sha256": hashlib.sha256(data).hexdigest(),
                                   "from": f"{SRC[start][0]}:{info['path']}"})
        continue
    out = blob(start, info["path"])
    entry = {"in": where, "start": start, "merged_from": [], "conflicts": {}}
    if b"\0" in out[:8000]:
        others = [ed for ed in where if ed != start and blob(ed, have[ed][(app, rel)]["path"]) != out]
        if others:
            report["binary_differs"].append({"app": app, "path": rel, "kept": start, "differs_in": others})
    else:
        out = norm(out)
        for ed in ("HH", "P4"):
            if ed == start or ed not in where:
                continue
            p = have[ed][(app, rel)]["path"]
            cur, first = norm(blob(ed, p)), first_version(ed, p)
            first = norm(first) if first is not None else None
            if first is None or cur == first or cur == out:
                continue
            out, n = merge(out, first, cur, ed)
            entry["merged_from"].append(ed)
            if n:
                entry["conflicts"][ed] = n
    dst = os.path.join(OUT, "apps", app, *rel.split("/"))
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    open(dst, "wb").write(out)
    report["files"][f"{app}/{rel}"] = entry
json.dump(report, sys.stdout, indent=1)
