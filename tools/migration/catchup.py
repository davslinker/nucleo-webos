# SPDX-License-Identifier: AGPL-3.0-or-later
"""Bring into nucleo-webos what an edition committed in its own web OS copy since it was merged.

    python tools/migration/catchup.py EDITION          3-way merge into the working tree, then a report

For every file drift.py lists for that edition:
  base   = the edition's file at the commit already merged (tools/migration/sources.json)
  ours   = nucleo-webos' file now (it carries every other edition's work and the later phases)
  theirs = the edition's file at its ref (HEAD, or the branch named in sources.json)
so only what the edition changed since is applied, and nothing nucleo-webos added is lost. Conflicts are
left as diff3 markers for a person to resolve. Files the edition deleted are reported, never deleted here.
Uncommitted work in the edition is never read. Nothing is committed. When the result is verified:
    python tools/migration/drift.py --record EDITION
"""
import json, os, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import drift  # noqa: E402

TAG = "SPDX-License-Identifier: AGPL-3.0-or-later"
THIRD_PARTY = {"vendor", "emulatorjs", "vosk"}
EXTERNAL_SIZE = 1024 * 1024


def blob(repo, rev, path):
    r = subprocess.run(["git", "-C", os.path.join(drift.ROOT, repo), "show", f"{rev}:{path}"], capture_output=True)
    return r.stdout if r.returncode == 0 else None


def norm(b):
    return b.replace(b"\r\n", b"\n")


def with_header(rel, data):
    """New own-code files get the project header, like every other file here (tools/check_spdx.py)."""
    ext = os.path.splitext(rel)[1].lower()
    if THIRD_PARTY & set(rel.split("/")) or ext not in (".js", ".mjs", ".css", ".html", ".sh"):
        return data
    text = data.decode("utf-8")
    if TAG in "\n".join(text.split("\n")[:5]):
        return data
    lines = text.split("\n")
    first_is_special = lines and (lines[0].lower().startswith("<!doctype") or lines[0].startswith("#!"))
    i = 1 if first_is_special else 0
    lines.insert(i, {".html": f"<!-- {TAG} -->", ".sh": f"# {TAG}"}.get(ext, f"/* {TAG} */"))
    return "\n".join(lines).encode("utf-8")


def merge3(ours, base, theirs, label):
    with tempfile.TemporaryDirectory() as t:
        p = [os.path.join(t, k) for k in ("o", "b", "t")]
        for f, v in zip(p, (ours, base, theirs)):
            open(f, "wb").write(v)
        r = subprocess.run(["git", "merge-file", "-L", "nucleo-webos", "-L", "merged-base", "-L", label, "--diff3", "-p", *p],
                           capture_output=True)
        return r.stdout, max(r.returncode, 0)


def main():
    name = sys.argv[1] if len(sys.argv) > 1 else ""
    src = drift.load()
    if name not in src["editions"]:
        sys.exit("usage: catchup.py " + "|".join(src["editions"]))
    ed = src["editions"][name]
    d = drift.drift(name, ed)
    report = {"edition": name, "from": d["merged"], "to": d["head"], "merged": [], "conflicts": {}, "added": [],
              "deleted_upstream": [], "external": [], "binary_conflicts": [], "missing_here": []}
    for status, path, rel, old in d["committed"]:
        dst = os.path.join(drift.WEBOS, *rel.split("/"))
        theirs = blob(ed["repo"], d["ref"], path)
        if status == "D":
            report["deleted_upstream"].append(rel)
            continue
        if theirs is None:
            continue
        if len(theirs) > EXTERNAL_SIZE:
            report["external"].append({"path": rel, "size": len(theirs)})
            continue
        base = blob(ed["repo"], d["merged"], old or path) if status != "A" else None
        binary = b"\0" in theirs[:8000]
        ours = open(dst, "rb").read() if os.path.isfile(dst) else None
        if ours is None:
            if status == "A" or base is None:
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                open(dst, "wb").write(theirs if binary else with_header(rel, norm(theirs)))
                report["added"].append(rel)
            else:
                report["missing_here"].append(rel)          # merged before but not here (external? removed?)
            continue
        if binary:
            if base is not None and ours == base:
                open(dst, "wb").write(theirs)
                report["merged"].append(rel)
            elif ours != theirs:
                report["binary_conflicts"].append(rel)
            continue
        out, n = merge3(norm(ours), norm(base or b""), norm(theirs), name)
        open(dst, "wb").write(out)
        report["merged"].append(rel)
        if n:
            report["conflicts"][rel] = n
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
