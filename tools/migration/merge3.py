# SPDX-License-Identifier: AGPL-3.0-or-later
"""Three-way merge of a web OS tree copied across editions (used for the shell, reused for the apps).

Starts from the Cardputer copy (the most evolved) and applies ONLY what Handheld and P4 changed AFTER
copying each file: base = their first committed version, theirs = their current version.
Writes the result to OUT and prints a JSON report. Never writes to the source repositories.

    python tools/migration/merge3.py OUT [ROOT]     ROOT = folder holding the three repos (default: ..)
"""
import json, os, subprocess, sys, tempfile

ROOT = os.path.abspath(sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), "..", "..", ".."))
SRC = {"CP": (f"{ROOT}/NucleoOs", "web/shell"),
       "HH": (f"{ROOT}/NucleoOS-Handheld-Edition", "nucleos-webos/shell"),
       "P4": (f"{ROOT}/NucleoOS-P4", "sd/web")}
OUT = sys.argv[1]
SKIP_DIRS = {"apps"}  # P4 keeps its apps under sd/web/apps: merged separately


def git(repo, *a):
    return subprocess.run(["git", "-C", repo, *a], capture_output=True).stdout


def norm(b):
    return b.replace(b"\r\n", b"\n")


def files_of(name):
    repo, d = SRC[name]
    base = f"{repo}/{d}"
    out = set()
    for dp, dn, fn in os.walk(base):
        rel_dir = os.path.relpath(dp, base).replace("\\", "/")
        if rel_dir.split("/")[0] in SKIP_DIRS:
            dn[:] = []
            continue
        for f in fn:
            if not f.endswith(".gz"):
                out.add(os.path.normpath(os.path.join(rel_dir, f)).replace("\\", "/"))
    return out


def first_version(name, rel):
    repo, d = SRC[name]
    revs = git(repo, "log", "--follow", "--format=%H", "--", f"{d}/{rel}").decode().split()
    return norm(git(repo, "show", f"{revs[-1]}:{d}/{rel}")) if revs else None


def current(name, rel):
    repo, d = SRC[name]
    with open(f"{repo}/{d}/{rel}", "rb") as f:
        return f.read()


def is_text(b):
    return b"\0" not in b[:8000]


def merge(ours, base, theirs, label):
    with tempfile.TemporaryDirectory() as t:
        p = {k: os.path.join(t, k) for k in ("o", "b", "t")}
        for k, v in (("o", ours), ("b", base), ("t", theirs)):
            open(p[k], "wb").write(v)
        r = subprocess.run(["git", "merge-file", "-L", "merged", "-L", "base", "-L", label,
                            "--diff3", "-p", p["o"], p["b"], p["t"]], capture_output=True)
        return r.stdout, max(r.returncode, 0)


have = {n: files_of(n) for n in SRC}
report = {}
for rel in sorted(set().union(*have.values())):
    where = [n for n in SRC if rel in have[n]]
    entry = {"in": where, "merged_from": [], "conflicts": {}}
    if "CP" in where:
        out = current("CP", rel)
        start = "CP"
    else:
        start = where[0]
        out = current(start, rel)
    binary = not is_text(out)
    if not binary:
        out = norm(out)
        for n in ("HH", "P4"):
            if n == start or n not in where:
                continue
            cur, first = norm(current(n, rel)), first_version(n, rel)
            if first is None or cur == first:
                continue  # not changed after the copy
            if cur == out:
                continue
            out, nconf = merge(out, first, cur, n)
            entry["merged_from"].append(n)
            if nconf:
                entry["conflicts"][n] = nconf
    entry["start"] = start
    entry["binary"] = binary
    dst = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    open(dst, "wb").write(out)
    report[rel] = entry
print(json.dumps(report, indent=1))
