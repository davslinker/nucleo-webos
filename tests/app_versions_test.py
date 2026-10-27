# SPDX-License-Identifier: AGPL-3.0-or-later
"""tools/app_versions.py on a fake history: throw-away git repositories for two editions and a channel.

    python -m unittest discover -s tests -p "*_test.py"
"""
import gzip
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import app_versions as AV  # noqa: E402


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data if isinstance(data, bytes) else data.encode("utf-8"))


def manifest(app, version, vc=None):
    m = {"id": app, "name": app, "version": version}
    if vc is not None:
        m["version_code"] = vc
    m["runtime"] = "web"
    return json.dumps(m, indent=2) + "\n"


class FakeHistory(unittest.TestCase):

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="webos-versions-")
        # hermetic git: no user/system config, a fixed identity
        cfg = os.path.join(self.tmp, "gitconfig")
        open(cfg, "w").close()
        self.env = dict(os.environ)
        os.environ.update(GIT_CONFIG_GLOBAL=cfg, GIT_CONFIG_NOSYSTEM="1", GIT_AUTHOR_NAME="test",
                          GIT_AUTHOR_EMAIL="test@example.com", GIT_COMMITTER_NAME="test",
                          GIT_COMMITTER_EMAIL="test@example.com")
        self.root = os.path.join(self.tmp, "repos")
        self.webos = os.path.join(self.tmp, "webos")

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.env)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def repo(self, name):
        d = os.path.join(self.root, name)
        os.makedirs(d, exist_ok=True)
        if not os.path.isdir(os.path.join(d, ".git")):
            self.git(d, "init", "-q")
        return d

    def git(self, d, *args):
        subprocess.run(["git", "-C", d, *args], check=True, capture_output=True)

    def commit(self, d, tag=None):
        self.git(d, "add", "-A")
        self.git(d, "commit", "-q", "-m", "x")
        if tag:
            self.git(d, "tag", tag)

    def ours(self, app, version, vc, files):
        write(os.path.join(self.webos, "apps", app, "manifest.json"), manifest(app, version, vc))
        write(os.path.join(self.webos, "apps", app, "caps.json"), '{"requires": []}\n')
        for k, v in files.items():
            write(os.path.join(self.webos, "apps", app, "www", k), v)

    def test_rule_and_bump(self):
        # Edition A, www layout, release tags.
        a = self.repo("EdA")
        write(f"{a}/apps/foo/manifest.json", manifest("foo", "1.2.0", 3))
        write(f"{a}/apps/foo/www/index.html", "A")
        write(f"{a}/apps/bar/manifest.json", manifest("bar", "1.0.0", 1))
        write(f"{a}/apps/bar/www/index.html", "B")
        write(f"{a}/apps/qux/manifest.json", manifest("qux", "0.1.0"))
        write(f"{a}/apps/qux/www/index.html", "Q-old")
        self.commit(a, "v1.0.0")
        write(f"{a}/apps/foo/manifest.json", manifest("foo", "9.0.0", 9))       # an experiment, never released
        write(f"{a}/apps/foo/www/index.html", "X")
        self.commit(a, "experiment-1")
        write(f"{a}/apps/foo/manifest.json", manifest("foo", "1.3.0", 4))
        write(f"{a}/apps/foo/www/index.html", "A2")
        self.commit(a)                                                          # HEAD, not tagged
        # Edition B, flat layout with .gz twins, HEAD only.
        b = self.repo("EdB")
        write(f"{b}/sd/web/apps/foo/manifest.json", manifest("foo", "2.0.0", 6))
        write(f"{b}/sd/web/apps/foo/index.html", "F")
        write(f"{b}/sd/web/apps/same/manifest.json", manifest("same", "0.3.0", 2))
        write(f"{b}/sd/web/apps/same/index.html", "S")
        write(f"{b}/sd/web/apps/same/index.html.gz", gzip.compress(b"S"))
        write(f"{b}/sd/web/apps/same/extra.json.gz", gzip.compress(b'{"x": 1}\n'))   # a twin without its file
        write(f"{b}/sd/web/apps/same/wasm/decoder.c", "int main;")                  # never shipped: not content
        self.commit(b)
        # A channel: every commit counts, even a version pruned later.
        c = self.repo("Store")
        write(f"{c}/public/apps/chan/4/manifest.json", manifest("chan", "1.0.0", 4))
        write(f"{c}/public/apps/chan/4/www/index.html", "D")
        self.commit(c)
        self.git(c, "rm", "-q", "-r", "public/apps/chan/4")
        write(f"{c}/public/apps/other/1/manifest.json", manifest("other", "1.0.0", 1))
        write(f"{c}/public/apps/other/1/www/index.html", "O")
        self.commit(c)

        self.ours("foo", "1.3.0", 4, {"index.html": "A2"})            # = EdA HEAD, but EdB shipped 6 with other content
        self.ours("bar", "1.0.0", 1, {"index.html": "B"})              # same content, same number: fine
        self.ours("same", "0.3.0", 2, {"index.html": "S", "extra.json": '{"x": 1}\n'})
        write(os.path.join(self.webos, "apps", "same", "www", "wasm", "build.sh"), "echo")  # not content either
        self.ours("qux", "0.1.0", None, {"index.html": "Q-new"})      # no version_code: 0, shipped 0 with other content
        self.ours("chan", "1.0.0", 4, {"index.html": "C"})             # only the channel's history knows vc 4 = "D"
        self.ours("baz", "0.1.0", 1, {"index.html": "Z"})              # never shipped

        sources = [
            {"name": "eda", "repo": "EdA", "apps": "apps", "layout": "www", "versioned": False,
             "refs": "tags:" + r"^v\d+\.\d+\.\d+$"},
            {"name": "edb", "repo": "EdB", "apps": "sd/web/apps", "layout": "flat", "versioned": False,
             "refs": "head"},
            {"name": "store", "repo": "Store", "apps": "public/apps", "layout": "www", "versioned": True,
             "refs": "commits"},
            {"name": "gone", "repo": "Missing", "apps": "apps", "layout": "www", "versioned": False, "refs": "head"},
        ]
        mine = AV.ours(self.webos)
        rows, missing = AV.shipped(sources, self.root, self.webos)
        self.assertEqual(missing, ["gone"])
        self.assertFalse([r for r in rows if r["version_code"] == 9], "a non-release tag is not shipped")
        res = AV.evaluate(mine, rows)
        status = {k: v["status"] for k, v in res.items()}
        self.assertEqual(status, {"foo": "bump", "bar": "ok", "same": "ok", "qux": "bump", "chan": "bump",
                                  "baz": "new"})
        self.assertEqual(res["foo"]["target"], {"version_code": 7, "version": "2.0.1"})
        self.assertEqual(res["foo"]["max_shipped"]["source"], "edb")
        self.assertEqual(res["qux"]["target"], {"version_code": 1, "version": "0.1.1"})
        self.assertEqual(res["chan"]["target"], {"version_code": 5, "version": "1.0.1"})
        self.assertEqual(AV.report(res, missing, log=lambda *_: None), 3)

        done = AV.apply_bump(res, mine)
        self.assertEqual(sorted(done), ["chan", "foo", "qux"])
        with open(os.path.join(self.webos, "apps", "qux", "manifest.json"), encoding="utf-8") as f:
            q = json.load(f)
        self.assertEqual((q["version"], q["version_code"]), ("0.1.1", 1))
        again = AV.evaluate(AV.ours(self.webos), rows)
        self.assertEqual({k for k, v in again.items() if v["status"] == "bump"}, set())

    def test_same_content_higher_elsewhere_is_ok(self):
        a = self.repo("EdA")
        write(f"{a}/apps/foo/manifest.json", manifest("foo", "1.0.0", 8))
        write(f"{a}/apps/foo/www/index.html", "A")
        self.commit(a, "v1.0.0")
        self.ours("foo", "1.0.0", 8, {"index.html": "A"})
        spec = [{"name": "eda", "repo": "EdA", "apps": "apps", "layout": "www", "versioned": False, "refs": "head"}]
        rows, _ = AV.shipped(spec, self.root, self.webos)
        self.assertEqual(AV.evaluate(AV.ours(self.webos), rows)["foo"]["status"], "ok")
        # a manifest change (not only the version) is a content change
        write(os.path.join(self.webos, "apps", "foo", "manifest.json"),
              manifest("foo", "1.0.0", 8).replace('"web"', '"web", "icon": "icon.svg"'))
        self.assertEqual(AV.evaluate(AV.ours(self.webos), rows)["foo"]["status"], "bump")


if __name__ == "__main__":
    unittest.main()
