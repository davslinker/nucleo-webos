# SPDX-License-Identifier: AGPL-3.0-or-later
"""App versions across every edition and channel that ever shipped an app, so devices can always update.

    python tools/app_versions.py report     the table: our version, the highest shipped, where
    python tools/app_versions.py check      exit 1 if an app needs a higher version_code
    python tools/app_versions.py bump       raise version_code (and the version's patch) where needed

A device only installs an app whose version_code is HIGHER than the one it has. So every app here must have
a version_code above every version_code any edition or channel ever shipped with different content; the
same content may keep the same number. Shipped = the app's manifest in each source at HEAD and at every
release tag (editions), or at every commit of the published tree (channels). Content = the app's shipped
files (tools/build.py rules: www/ minus what is never shipped, minus external resources) plus its manifest
without the version fields, compared by git blob id.

Needs the sibling repositories (tools/migration/sources.json): not run in CI (docs/build.md).
"""
import argparse
import gzip
import hashlib
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
WEBOS = os.path.normpath(os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
import build  # noqa: E402  (never-shipped rules and the tracked-file list)

# Release tags per edition (same patterns as tools/contract/versions.py). An edition not listed: HEAD only.
RELEASE_TAGS = {"cardputer": r"^v\d+\.\d+\.\d+(\.\d+)?$", "p4": r"^v\d+\.\d+\.\d+$"}
# Signed app channels: public/apps/<id>/<version_code>/{manifest.json, www/...}, every commit counts.
CHANNELS = [
    {"name": "cardputer-store", "repo": "nucleoos-cardputer-store", "apps": "public/apps", "layout": "www",
     "versioned": True, "refs": "commits"},
    # the same store since it split into a native and a web channel (2026-10-27): web apps moved here
    {"name": "cardputer-store-web", "repo": "nucleoos-cardputer-store", "apps": "public/web/apps", "layout": "www",
     "versioned": True, "refs": "commits"},
    {"name": "webapps-store", "repo": "nucleoos-webapps-store", "apps": "public/apps", "layout": "www",
     "versioned": True, "refs": "commits"},
]


def default_sources(webos=WEBOS):
    cfg = build.read_json(os.path.join(webos, "tools", "migration", "sources.json"))["editions"]
    out = []
    for ed, c in cfg.items():
        if c.get("switched"):          # its copy is now a build of this repository: what it shipped on its own
            out.append({"name": ed, "repo": c["repo"], "apps": c["apps"], "layout": c["apps_layout"],
                        "versioned": False, "ref": c["merged"], "refs": "head"})   # is its last own copy
            continue
        # an edition's own copy is read at its `ref` (sources.json: "main" while its switch waits on a branch,
        # whose copy is a build of THIS repository and not something else it shipped)
        out.append({"name": ed, "repo": c["repo"], "apps": c["apps"], "layout": c["apps_layout"],
                    "versioned": False, "ref": c.get("ref", "HEAD"),
                    "refs": ("tags:" + RELEASE_TAGS[ed]) if ed in RELEASE_TAGS else "head"})
    return out + CHANNELS


def git(repo, *args, binary=False):
    r = subprocess.run(["git", "-C", repo, *args], capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} in {repo}: {r.stderr.decode('utf-8', 'replace').strip()}")
    return r.stdout if binary else r.stdout.decode("utf-8", "replace")


def blob_id(data):
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def vtuple(v):
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)", str(v or ""))
    return tuple(int(x) for x in m.groups()) if m else None


def manifest_key(data):
    """The manifest without its version fields (what must match for 'same content')."""
    try:
        m = json.loads(data.decode("utf-8-sig"))
    except (ValueError, UnicodeDecodeError):
        return "raw:" + blob_id(data)
    m.pop("version", None)
    m.pop("version_code", None)
    return json.dumps(m, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def externals(webos):
    doc = os.path.join(webos, "docs", "migration", "external-resources.json")
    if not os.path.isfile(doc):
        return set()
    return {f"apps/{r['app']}/{r['path']}" for r in build.read_json(doc)["resources"]}


def counted(app, key, ext):
    """Does www/<key> of `app` count as content? Same rules as the build, minus external resources."""
    path = f"apps/{app}/www/{key}"
    return path not in ext and build.never_shipped(path) is None


def digest(manifest_data, files):
    """files: {key: blob id}."""
    h = hashlib.sha256(manifest_key(manifest_data).encode("utf-8"))
    for k in sorted(files):
        h.update(f"\n{k}\0{files[k]}".encode("utf-8"))
    return h.hexdigest()


class Blobs:
    """git cat-file --batch over one repository, cached."""

    def __init__(self, repo):
        self.p = subprocess.Popen(["git", "-C", repo, "cat-file", "--batch"], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE)
        self.cache = {}

    def get(self, sha):
        if sha not in self.cache:
            self.p.stdin.write(sha.encode() + b"\n"); self.p.stdin.flush()
            head = self.p.stdout.readline().split()
            if len(head) < 3 or head[1] != b"blob":
                raise RuntimeError(f"not a blob: {sha}")
            data = self.p.stdout.read(int(head[2])); self.p.stdout.read(1)
            self.cache[sha] = data
        return self.cache[sha]

    def close(self):
        self.p.stdin.close(); self.p.wait()


# ---------------------------------------------------------------- what was shipped
def refs_of(repo, spec):
    head = spec.get("ref", "HEAD")
    if spec["refs"] == "head":
        return [(head, head)]
    if spec["refs"] == "commits":
        out = git(repo, "rev-list", "HEAD", "--", spec["apps"]).split()
        return [(c[:8], c) for c in out]
    rx = re.compile(spec["refs"][len("tags:"):])
    tags = sorted((t for t in git(repo, "tag").split() if rx.match(t)), key=build.vkey)
    return [(t, t) for t in tags] + [(head, head)]


def scan(repo, spec, ext, apps=None):
    """Every app instance the source shipped: [{source, ref, id, version, version_code, files, manifest}]."""
    prefix = spec["apps"].rstrip("/") + "/"
    depth = 2 if spec.get("versioned") else 1
    blobs = Blobs(repo)
    found = []
    try:
        for label, rev in refs_of(repo, spec):
            out = git(repo, "ls-tree", "-r", "-z", "--full-tree", rev, "--", prefix)
            groups = {}
            for rec in out.split("\0"):
                if not rec or "\t" not in rec:
                    continue
                meta, path = rec.split("\t", 1)
                if not path.startswith(prefix) or meta.split()[1] != "blob":
                    continue
                parts = path[len(prefix):].split("/")
                if len(parts) <= depth or (apps is not None and parts[0] not in apps):
                    continue
                groups.setdefault(tuple(parts[:depth]), {})["/".join(parts[depth:])] = meta.split()[2]
            for root, entries in sorted(groups.items()):
                app = root[0]
                msha = entries.get("manifest.json")
                mdata = blobs.get(msha) if msha else (gzip.decompress(blobs.get(entries["manifest.json.gz"]))
                                                       if "manifest.json.gz" in entries else None)
                if mdata is None:
                    continue
                try:
                    man = json.loads(mdata.decode("utf-8-sig"))
                except (ValueError, UnicodeDecodeError):
                    continue
                files = {}
                for rel, sha in entries.items():
                    if spec["layout"] == "www":
                        if not rel.startswith("www/"):
                            continue
                        key = rel[4:]
                    else:
                        if rel in ("manifest.json", "manifest.json.gz"):
                            continue
                        key = rel
                    if key.endswith(".gz"):
                        plain = key[:-3]
                        if (("www/" if spec["layout"] == "www" else "") + plain) in entries:
                            continue                      # the twin of a file that is there
                        key, sha = plain, ("gz", sha)
                    if counted(app, key, ext):
                        files[key] = sha
                found.append({"source": spec["name"], "ref": label, "id": app, "version": man.get("version"),
                              "version_code": int(man.get("version_code") or 0), "files": files,
                              "manifest": mdata, "_blobs": blobs})
        # gz-only files (a twin without its plain file): their content is the decompressed bytes
        for r in found:
            for k, sha in list(r["files"].items()):
                if isinstance(sha, tuple):
                    r["files"][k] = blob_id(gzip.decompress(blobs.get(sha[1])))
            r["digest"] = digest(r.pop("manifest"), r.pop("files"))
            r.pop("_blobs")
    finally:
        blobs.close()
    return found


def ours(webos=WEBOS):
    """{id: {version, version_code, digest, manifest_path}} for nucleo-webos' apps (working tree)."""
    ext = externals(webos)
    files = build.source_files(webos)
    out = {}
    apps_dir = os.path.join(webos, "apps")
    for app in sorted(os.listdir(apps_dir)):
        mp = os.path.join(apps_dir, app, "manifest.json")
        if not os.path.isfile(mp):
            continue
        with open(mp, "rb") as f:
            mdata = f.read()
        man = json.loads(mdata.decode("utf-8-sig"))
        pre = f"apps/{app}/www/"
        blobs = {}
        for p in files:
            if p.startswith(pre) and counted(app, p[len(pre):], ext):
                with open(os.path.join(webos, p), "rb") as f:
                    blobs[p[len(pre):]] = blob_id(f.read())
        out[app] = {"version": man.get("version"), "version_code": int(man.get("version_code") or 0),
                    "digest": digest(mdata, blobs), "manifest_path": mp}
    return out


def shipped(sources, root, webos=WEBOS, apps=None):
    ext = externals(webos)
    rows, missing = [], []
    for spec in sources:
        repo = os.path.join(root, spec["repo"])
        if not os.path.isdir(repo):
            missing.append(spec["name"])
            continue
        rows += scan(repo, spec, ext, apps)
    return rows, missing


# ---------------------------------------------------------------- the rule
def evaluate(mine, rows):
    """Per app: status ok | new | bump, the highest shipped, the conflicting instances, the bump target."""
    by = {}
    for r in rows:
        by.setdefault(r["id"], []).append(r)
    res = {}
    for app, me in sorted(mine.items()):
        got = by.get(app, [])
        # the highest version_code; among equals, the newest (sources list tags oldest first, HEAD last)
        top = max(reversed(got), key=lambda r: r["version_code"], default=None)
        conflicts = [r for r in got if r["version_code"] >= me["version_code"] and r["digest"] != me["digest"]]
        status = "new" if not got else ("bump" if conflicts else "ok")
        item = {"id": app, "status": status, "version": me["version"], "version_code": me["version_code"],
                "max_shipped": top and {k: top[k] for k in ("source", "ref", "version", "version_code")},
                "conflicts": sorted({(r["source"], r["ref"], r["version_code"]) for r in conflicts},
                                    key=lambda c: (-c[2], c[0], c[1]))}
        if status == "bump":
            vc = max([r["version_code"] for r in got] + [me["version_code"]]) + 1
            vs = [t for t in (vtuple(r["version"]) for r in got + [me]) if t]
            hi = max(vs) if vs else (0, 1, 0)
            item["target"] = {"version_code": vc, "version": f"{hi[0]}.{hi[1]}.{hi[2] + 1}"}
        res[app] = item
    return res


def apply_bump(res, mine):
    """Write the targets into manifest.json (and store.json, when the app has one). Returns the changed ids."""
    done = []
    for app, item in res.items():
        t = item.get("target")
        if not t:
            continue
        mp = mine[app]["manifest_path"]
        for path in (mp, os.path.join(os.path.dirname(mp), "store.json")):
            if not os.path.isfile(path):
                continue
            with open(path, encoding="utf-8", newline="") as f:
                text = f.read()
            text, n = re.subn(r'("version"\s*:\s*)"[^"]*"', lambda m: f'{m.group(1)}"{t["version"]}"', text, count=1)
            if re.search(r'"version_code"\s*:\s*\d+', text):
                text = re.sub(r'("version_code"\s*:\s*)\d+', lambda m: f"{m.group(1)}{t['version_code']}", text, count=1)
            elif n:
                text = re.sub(r'("version"\s*:\s*"[^"]*")(,?)(\r?\n?)(\s*)',
                              lambda m: f'{m.group(1)},{m.group(3)}{m.group(4)}"version_code": {t["version_code"]}'
                                        f'{m.group(2)}{m.group(3)}{m.group(4)}', text, count=1)
            with open(path, "w", encoding="utf-8", newline="") as f:
                f.write(text)
        done.append(app)
    return done


def report(res, missing, log=print):
    log(f"{'app':<20} {'ours':>14}  {'highest shipped':<38} status")
    for app, it in res.items():
        top = it["max_shipped"]
        where = f"{top['version']} ({top['version_code']}) {top['source']}@{top['ref']}" if top else "-"
        st = it["status"]
        if st == "bump":
            st = f"BUMP -> {it['target']['version']} ({it['target']['version_code']})"
        log(f"{app:<20} {str(it['version']) + ' (' + str(it['version_code']) + ')':>14}  {where:<38} {st}")
    n = sum(1 for it in res.values() if it["status"] == "bump")
    log(f"{len(res)} apps: {n} need a bump, "
        f"{sum(1 for it in res.values() if it['status'] == 'ok')} ok, "
        f"{sum(1 for it in res.values() if it['status'] == 'new')} never shipped")
    if missing:
        log("sources not found (result incomplete): " + ", ".join(missing))
    return n


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("cmd", choices=["report", "check", "bump"])
    p.add_argument("--json", help="also write the result to this file")
    a = p.parse_args()
    mine = ours()
    rows, missing = shipped(default_sources(), os.path.dirname(WEBOS), apps=set(mine))
    res = evaluate(mine, rows)
    n = report(res, missing)
    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump({"apps": res, "missing_sources": missing}, f, indent=1, sort_keys=True)
    if a.cmd == "bump":
        done = apply_bump(res, mine)
        print(f"bumped {len(done)} app(s): {', '.join(done) or '-'}")
        return 0
    if a.cmd == "check":
        if missing:
            print("check: some sources are missing, cannot decide")
            return 2
        return 1 if n else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
