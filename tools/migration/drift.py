# SPDX-License-Identifier: AGPL-3.0-or-later
"""What each edition changed in its own copy of the web OS since nucleo-webos merged it.

    python tools/migration/drift.py                  report every edition
    python tools/migration/drift.py --strict         exit 1 if any edition has COMMITTED changes not merged yet
    python tools/migration/drift.py --record EDITION mark that edition's HEAD as merged (after catchup.py)

Until an edition consumes nucleo-webos (phase 4), it keeps a copy that other sessions still edit. Anything
they commit there must come here, or it is lost when the edition switches. This tool says what; catchup.py
brings it in. Uncommitted work is listed but never taken: it is half done, and not ours.
"""
import json, os, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
WEBOS = os.path.normpath(os.path.join(HERE, "..", ".."))
ROOT = os.path.normpath(os.path.join(WEBOS, ".."))
SOURCES = os.path.join(HERE, "sources.json")


def load():
    with open(SOURCES, encoding="utf-8") as f:
        return json.load(f)


def git(repo, *args):
    r = subprocess.run(["git", "-C", os.path.join(ROOT, repo), *args], capture_output=True)
    return r.stdout.decode("utf-8", "replace")


def canonical(ed, path):
    """An edition path -> its nucleo-webos path (None if outside the web OS)."""
    shell, apps = ed["shell"].rstrip("/") + "/", ed["apps"].rstrip("/") + "/"
    if path.startswith(apps):
        rel = path[len(apps):]
        app, _, f = rel.partition("/")
        if not f:
            return None
        if ed["apps_layout"] == "flat" and f != "manifest.json":
            f = "www/" + f
        return f"apps/{app}/{f}"
    if path.startswith(shell):
        return "shell/" + path[len(shell):]
    return None


def scope(ed):
    # P4 keeps its apps inside its shell folder: apps first, so they are not taken for shell files.
    return [ed["apps"], ed["shell"]]


def drift(name, ed):
    head = git(ed["repo"], "rev-parse", "--short=8", "HEAD").strip()
    committed = []
    out = git(ed["repo"], "diff", "--name-status", "-M", ed["merged"], "HEAD", "--", *scope(ed))
    for line in filter(None, out.split("\n")):
        parts = line.split("\t")
        status, path = parts[0][0], parts[-1]
        if path.endswith(".gz"):
            continue
        c = canonical(ed, path)
        if c:
            committed.append((status, path, c, parts[1] if status == "R" else None))
    pending = []
    for line in filter(None, git(ed["repo"], "status", "--porcelain", "--", *scope(ed)).split("\n")):
        path = line[3:].strip().strip('"')
        if not path.endswith(".gz") and canonical(ed, path):
            pending.append((line[:2].strip(), path))
    commits = [l for l in git(ed["repo"], "log", "--oneline", f"{ed['merged']}..HEAD", "--", *scope(ed)).split("\n") if l]
    return {"edition": name, "merged": ed["merged"], "head": head, "commits": commits, "committed": committed, "pending": pending}


def main():
    src = load()
    if "--record" in sys.argv:
        name = sys.argv[sys.argv.index("--record") + 1]
        ed = src["editions"][name]
        ed["merged"] = git(ed["repo"], "rev-parse", "--short=8", "HEAD").strip()
        with open(SOURCES, "w", encoding="utf-8", newline="\n") as f:
            json.dump(src, f, indent=2)
            f.write("\n")
        print(f"{name}: merged = {ed['merged']}")
        return
    behind = False
    for name, ed in src["editions"].items():
        d = drift(name, ed)
        print(f"{name}: merged {d['merged']}, HEAD {d['head']}")
        if d["commits"]:
            behind = True
            print(f"  {len(d['commits'])} commit(s) to bring in:")
            for c in d["commits"]:
                print("    " + c)
            for status, path, c, old in d["committed"]:
                print(f"    {status} {c}" + (f"  (renamed from {old})" if old else ""))
        if d["pending"]:
            print(f"  {len(d['pending'])} uncommitted file(s) in that repository (waiting, not taken):")
            for st, path in d["pending"]:
                print(f"    {st} {path}")
        if not d["commits"] and not d["pending"]:
            print("  nothing to bring in")
    if "--strict" in sys.argv and behind:
        sys.exit(1)


if __name__ == "__main__":
    main()
