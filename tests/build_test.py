# SPDX-License-Identifier: AGPL-3.0-or-later
"""tools/build.py: one build per profile (externals skipped), checked from the outside.

The builds read a snapshot of the tracked files (taken once), so edits made while the tests run do not
make two builds of "the same commit" differ.

    python -m unittest discover -s tests -p "*_test.py"
"""
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import build  # noqa: E402

EDITIONS = ["cardputer", "handheld", "p4", "web"]


def quiet(*_):
    pass


def tree(out):
    """{relative path: sha256} of every file under out."""
    res = {}
    for d, _, names in os.walk(out):
        for n in names:
            full = os.path.join(d, n)
            with open(full, "rb") as f:
                res[os.path.relpath(full, out).replace(os.sep, "/")] = hashlib.sha256(f.read()).hexdigest()
    return res


def snapshot(dest):
    """The tracked shell/ and apps/ files, the profiles and the external-resources list, copied to dest."""
    for rel in build.source_files(ROOT):
        os.makedirs(os.path.dirname(os.path.join(dest, rel)), exist_ok=True)
        shutil.copyfile(os.path.join(ROOT, rel), os.path.join(dest, rel))
    shutil.copytree(os.path.join(ROOT, "profiles"), os.path.join(dest, "profiles"))
    os.makedirs(os.path.join(dest, "docs", "migration"))
    shutil.copy(os.path.join(ROOT, "docs", "migration", "external-resources.json"),
                os.path.join(dest, "docs", "migration"))
    return dest


def expected_apps(src, edition):
    """Independent of build.py: the apps whose requires are in the edition's last fallback row, minus the
    apps the profile leaves out whole (an `apps/<id>/**` exclude)."""
    with open(os.path.join(src, "shell", "caps-fallback.json"), encoding="utf-8") as f:
        caps = set(json.load(f)["editions"][edition][-1]["caps"])
    with open(os.path.join(src, "profiles", edition + ".json"), encoding="utf-8") as f:
        whole = {m.group(1) for e in json.load(f).get("exclude", [])
                 for m in [re.fullmatch(r"apps/([^/*]+)/\*\*", e["glob"])] if m}
    inn = set()
    for app in os.listdir(os.path.join(src, "apps")):
        cj = os.path.join(src, "apps", app, "caps.json")
        if not os.path.isfile(os.path.join(src, "apps", app, "manifest.json")):
            continue
        req = set()
        if os.path.isfile(cj):
            with open(cj, encoding="utf-8") as f:
                req = set(json.load(f).get("requires", []))
        if req <= caps and app not in whole:
            inn.add(app)
    return inn


class Builds(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="webos-build-")
        cls.src = snapshot(os.path.join(cls.tmp, "src"))
        cls.out, cls.info, cls.prof, cls.files = {}, {}, {}, {}
        for ed in EDITIONS:
            cls.out[ed] = os.path.join(cls.tmp, ed)
            cls.prof[ed] = build.load_profile(ed, cls.src)
            cls.info[ed] = build.build(ed, cls.out[ed], "skip", src=cls.src, log=quiet)
            cls.files[ed] = tree(cls.out[ed])

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def apps_dir(self, ed):
        p = self.prof[ed]
        return os.path.join(self.out[ed], p["apps_dir"])

    def test_apps_in_and_out(self):
        for ed in EDITIONS:
            with self.subTest(ed):
                shipped = set(os.listdir(self.apps_dir(ed)))
                self.assertEqual(shipped, expected_apps(self.src, ed))
                self.assertEqual({a["id"] for a in self.info[ed]["apps"]}, shipped)
                left = {a["id"] for a in self.info[ed]["left_out"]}
                self.assertFalse(left & shipped)
                self.assertIn("calculator", shipped)
        # anchors that only change when an edition gains the capability. The Store is core since 27/10/2026:
        # every edition ships it, and it shows only the sources and apps that edition can use.
        for ed in EDITIONS:
            self.assertIn("store", set(os.listdir(self.apps_dir(ed))), ed)
        self.assertNotIn("updates", set(os.listdir(self.apps_dir("p4"))))
        self.assertNotIn("nearby", set(os.listdir(self.apps_dir("web"))))

    def test_layouts(self):
        f = self.files
        self.assertIn("www/shell/index.html", f["cardputer"])
        self.assertIn("apps/calculator/www/index.html", f["cardputer"])
        self.assertIn("apps/calculator/manifest.json", f["cardputer"])
        self.assertIn("shell/index.html", f["handheld"])
        self.assertIn("shell/index.html", f["web"])
        # P4: the shell at the web root, apps flat, manifest.json at the app root
        self.assertIn("index.html", f["p4"])
        self.assertIn("build.json", f["p4"])
        self.assertIn("apps/calculator/index.html", f["p4"])
        self.assertIn("apps/calculator/manifest.json", f["p4"])
        self.assertFalse([p for p in f["p4"] if p.startswith("apps/") and p.split("/")[2] == "www"])
        self.assertIn("apps/video-player/mpeg1.wasm", f["p4"])
        for ed in EDITIONS:
            self.assertIn("/".join(x for x in (self.prof[ed]["shell_dir"], "build.json") if x), f[ed])

    def test_gz_twins(self):
        for ed in EDITIONS:
            with self.subTest(ed):
                twins = [p for p in self.files[ed] if p.endswith(".gz")]
                if not self.prof[ed].get("gzip"):
                    self.assertEqual(twins, [])
                    continue
                self.assertGreater(len(twins), 100)
                for t in twins:
                    full = os.path.join(self.out[ed], t)
                    with open(full, "rb") as fz, open(full[:-3], "rb") as fr:
                        packed, raw = fz.read(), fr.read()
                    self.assertEqual(gzip.decompress(packed), raw, t)
                    self.assertLess(len(packed), len(raw), t)
                    self.assertEqual(packed[4:8], b"\0\0\0\0", f"{t}: gzip mtime must be 0")
                    self.assertEqual(packed[3] & 0x08, 0, f"{t}: no file name in the gzip header")
                # build.json is written last, and gets its twin too
                bj = "/".join(x for x in (self.prof[ed]["shell_dir"], "build.json") if x)
                if ".json" in self.prof[ed]["gzip"]["ext"]:
                    self.assertIn(bj + ".gz", self.files[ed])
                # the big shell files have their twin
                sw = "/".join(x for x in (self.prof[ed]["shell_dir"], "shell.js") if x)
                self.assertIn(sw + ".gz", self.files[ed])

    def test_core_modules_ship_on_every_edition(self):
        # The layers every app builds on (docs/core.md): an edition without one of them has apps that cannot
        # load. Where the device serves compressed twins (Cardputer, P4) each has its .gz too.
        core = ["nucleo-fs.js", "nucleo-shell.js", "filedialog.js", "nucleo-app.js", "nucleo-caps.js", "nucleo-i18n.js", "appbroker.js"]
        for ed in EDITIONS:
            with self.subTest(ed):
                for m in core:
                    path = "/".join(x for x in (self.prof[ed]["shell_dir"], m) if x)
                    self.assertIn(path, self.files[ed], m)
                    if self.prof[ed].get("gzip") and ".js" in self.prof[ed]["gzip"]["ext"]:
                        self.assertIn(path + ".gz", self.files[ed], m + " twin")

    def test_store_only_apps_are_never_built_in(self):
        # A Store app (store.json, published to the web channel) is installed from the Store; built in, it would cost
        # every device its size (the PDF Editor is ~2 MB) and pin a version the Store could no longer update.
        for ed in EDITIONS:
            with self.subTest(ed):
                self.assertNotIn("pdf-editor", set(os.listdir(self.apps_dir(ed))))

    def test_repository_catalog_never_trusts_a_store_app(self):
        # shell/app-catalog.json in the repository is the catalog a shell without a build reads: an app listed there gets
        # the shell's origin, and a Store app must always run isolated
        with open(os.path.join(ROOT, "shell", "app-catalog.json"), encoding="utf-8") as f:
            listed = set(json.load(f)["apps"])
        store = {a for a in os.listdir(os.path.join(ROOT, "apps")) if os.path.isfile(os.path.join(ROOT, "apps", a, "store.json"))}
        self.assertEqual(listed & store, set())

    def test_app_catalog_lists_exactly_the_shipped_apps(self):
        # the shell trusts only the apps in this catalog: a shipped app missing from it runs sandboxed and broken
        for ed in EDITIONS:
            with self.subTest(ed):
                p = self.prof[ed]
                cat_path = os.path.join(self.out[ed], *[x for x in (p["shell_dir"], "app-catalog.json") if x])
                with open(cat_path, encoding="utf-8") as f:
                    listed = set(json.load(f)["apps"])
                self.assertEqual(listed, {a["id"] for a in self.info[ed]["apps"]})

    def test_icon_bundle_holds_the_shipped_apps_icons(self):
        # one fetch paints every launcher icon (shell.js IconBundle): only the apps this build ships, SVG only
        for ed in EDITIONS:
            with self.subTest(ed):
                p = self.prof[ed]
                with open(os.path.join(self.out[ed], *[x for x in (p["shell_dir"], "icons.json") if x]), encoding="utf-8") as f:
                    bundle = json.load(f)
                v = bundle.pop("_v")
                self.assertRegex(v, r"^[0-9a-f]{12}$")
                shipped = {a["id"] for a in self.info[ed]["apps"]}
                self.assertTrue(set(bundle) <= shipped, set(bundle) - shipped)
                self.assertIn("store", bundle)
                self.assertTrue(all(s.lstrip().startswith("<") and "\r" not in s for s in bundle.values()))
        self.assertNotIn("console", json.load(open(os.path.join(self.out["cardputer"], "www", "shell", "icons.json"), encoding="utf-8")))

    def test_i18n_coverage_counts_the_shipped_catalogs(self):
        # Settings > Language & Region reads it: one namespace per shell catalog and per shipped app with i18n
        for ed in EDITIONS:
            with self.subTest(ed):
                p = self.prof[ed]
                with open(os.path.join(self.out[ed], *[x for x in (p["shell_dir"], "i18n", "coverage.json") if x]), encoding="utf-8") as f:
                    cov = json.load(f)
                shipped = {a["id"] for a in self.info[ed]["apps"]}
                self.assertTrue(set(cov["namespaces"]) - {"core", "shell"} <= shipped)
                self.assertIn("shell", cov["namespaces"])
                self.assertEqual(cov["totalKeys"], sum(cov["namespaces"].values()))
                self.assertEqual(set(cov["extraCoverage"]), {"es", "fr", "de", "zh"})
                self.assertEqual(cov["generated"], "tools/build.py")

    def test_text_files_have_lf(self):
        # a Windows checkout (CRLF) must build the same bytes as git holds, or the .gz twins and the
        # shell hash differ between machines
        for ed in EDITIONS:
            with self.subTest(ed):
                for p in self.files[ed]:
                    if p.lower().endswith(build.TEXT_EXT):
                        with open(os.path.join(self.out[ed], p), "rb") as f:
                            data = f.read()
                        if b"\0" not in data[:8000]:
                            self.assertNotIn(b"\r\n", data, p)

    def test_deterministic(self):
        again = os.path.join(self.tmp, "again")
        for ed in ("cardputer", "p4"):
            with self.subTest(ed):
                build.build(ed, again, "skip", src=self.src, log=quiet)
                self.assertEqual(tree(again), self.files[ed])

    def test_never_shipped(self):
        for ed in EDITIONS:
            with self.subTest(ed):
                for p in self.files[ed]:
                    name = p.rsplit("/", 1)[-1]
                    self.assertNotIn(name, ("caps.json", "store.json"), p)
                    self.assertFalse(name.startswith("."), p)
                    self.assertFalse(name.endswith((".test.mjs", ".test.js", ".ps1", ".sh", ".c", ".h")), p)
                    self.assertNotIn("/wasm/", "/" + p, p)
                    self.assertNotIn("/test/", "/" + p, p)
                    self.assertFalse(name.startswith("libunrar"), p)
                    if not name.endswith(".gz"):
                        continue
                    self.assertIn(p[:-3], self.files[ed], f"{p}: a twin without its file")

    def test_cardputer_profile(self):
        f = self.files["cardputer"]
        self.assertFalse([p for p in f if "/forge/vendor/" in p or "/vendor/onnxruntime-web/" in p])
        b = self.info["cardputer"]["budget"]
        self.assertTrue(b["ok"])
        self.assertLessEqual(b["used"], b["bytes"])

    def test_build_json(self):
        for ed in EDITIONS:
            with self.subTest(ed):
                info = self.info[ed]
                self.assertEqual(info["edition"], ed)
                self.assertEqual(info["base"], "/nucleo/" if ed == "web" else "/")
                self.assertTrue(info["shell"]["cache"].startswith("nucleo-shell-v"))
                for a in info["apps"]:
                    self.assertIn("version_code", a)
                self.assertTrue(all(e["status"] in ("skipped", "excluded", "app not in this build")
                                    for e in info["externals"]))
                own = 1 + any(p.endswith("build.json.gz") for p in self.files[ed])
                self.assertEqual(info["files"], len(self.files[ed]) - own)   # build.json (and its twin) not counted
        # one shell version everywhere; the hash after it follows each edition's shell content (its app catalog
        # lists the apps that edition ships, so editions differ there)
        bases = {self.info[ed]["shell"]["cache"].rsplit("-", 1)[0] for ed in EDITIONS}
        self.assertEqual(len(bases), 1, "every edition builds the same shell version")

    def test_spdx_and_secrets_on_output(self):
        for ed in EDITIONS:
            with self.subTest(ed):
                for tool in ("check_spdx.py", "check_secrets.py"):
                    r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", tool), "--dir", self.out[ed]],
                                       capture_output=True, text=True)
                    self.assertEqual(r.returncode, 0, f"{tool}: {r.stdout}{r.stderr}")

    def test_refuses_to_wipe_a_foreign_folder(self):
        foreign = os.path.join(self.tmp, "foreign")
        os.makedirs(foreign)
        with open(os.path.join(foreign, "keep.txt"), "w") as f:
            f.write("mine")
        with self.assertRaises(build.BuildError):
            build.build("web", foreign, "skip", src=self.src, log=quiet)
        self.assertTrue(os.path.isfile(os.path.join(foreign, "keep.txt")))


class CacheName(unittest.TestCase):
    """The service-worker cache rolls when the shell's content changes, and only then."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="webos-cache-")
        self.src = os.path.join(self.tmp, "src")
        for d in ("shell", "profiles", "apps/calculator", "apps/scoreboard"):
            shutil.copytree(os.path.join(ROOT, d), os.path.join(self.src, d))
        os.makedirs(os.path.join(self.src, "docs", "migration"))
        shutil.copy(os.path.join(ROOT, "docs", "migration", "external-resources.json"),
                    os.path.join(self.src, "docs", "migration"))
        self.n = 0

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_build(self):
        self.n += 1
        out = os.path.join(self.tmp, f"out{self.n}")
        info = build.build("handheld", out, "skip", src=self.src, log=quiet)
        with open(os.path.join(out, "shell", "sw.js"), encoding="utf-8") as f:
            self.assertIn(f"const CACHE = '{info['shell']['cache']}';", f.read())
        return info

    def edit(self, rel, extra):
        with open(os.path.join(self.src, rel), "a", encoding="utf-8", newline="\n") as f:
            f.write(extra)

    def test_rolls_only_with_shell_content(self):
        a = self.run_build()
        self.assertRegex(a["shell"]["cache"], r"^nucleo-shell-v\d+-[0-9a-f]{12}$")
        b = self.run_build()
        self.assertEqual(a["shell"]["cache"], b["shell"]["cache"])
        self.assertEqual(a["hash"], b["hash"])
        self.edit("apps/calculator/www/index.html", "\n<!-- app change -->\n")
        c = self.run_build()
        self.assertEqual(a["shell"]["cache"], c["shell"]["cache"], "an app change must not roll the shell cache")
        self.assertNotEqual(a["hash"], c["hash"])
        self.edit("shell/style.css", "\n/* shell change */\n")
        d = self.run_build()
        self.assertNotEqual(c["shell"]["cache"], d["shell"]["cache"])
        self.assertTrue(d["shell"]["cache"].startswith(a["shell"]["cache"].rsplit("-", 1)[0] + "-"))


if __name__ == "__main__":
    unittest.main()
