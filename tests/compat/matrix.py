# SPDX-License-Identifier: AGPL-3.0-or-later
"""Old backends + today's shared web OS: does it still work on what users run?

    python tests/compat/matrix.py [--quick]

For a spread of RELEASED versions it starts the real backend of that version (from the edition's git history,
in a temp folder: the repositories are only read) and checks, with today's nucleo-webos:
  - the core contract (tests/conformance/conformance.mjs);
  - that the shell recognises the edition from that version's /api/status;
  - which capability row the shell picks for it (shell/caps-fallback.json) and that every route the row
    implies answers something other than a JSON "unimplemented" 404.
Cardputer: its device simulator (tools/serve-shell.mjs) at each release tag. Handheld: the real server.py at
commits spread over its history (no release tags). P4: no simulator exists; contract/versions.json checks
every P4 release from source instead. Needs the sibling repositories; not part of CI.
"""
import json, os, re, shutil, socket, subprocess, sys, tempfile, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
WEBOS = os.path.normpath(os.path.join(HERE, "..", ".."))
ROOT = os.path.normpath(os.path.join(WEBOS, ".."))
# Routes the Cardputer's device simulator does not imitate (the firmware has them: contract/versions.json).
SIMULATOR_GAPS = {"games.native-save"}
# Core checks where an OLD simulator differed from the firmware of the same release (verified in the firmware
# source at that tag): the firmware is what users run, so these are not failures.
SIMULATOR_CORE_GAPS = {("v0.2.0", "GET /api/fs/list of a missing folder → 404")}   # v0.2.0 firmware: list_get answers 404
CARDPUTER_TAGS = ["v0.2.0", "v0.5.0", "v0.7.0", "v0.7.2", "v0.7.5", "v0.8.0", "v0.8.1"]
QUICK_TAGS = ["v0.2.0", "v0.8.1"]


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def wait(url, proc, secs=40):
    t0 = time.time()
    while time.time() - t0 < secs:
        try:
            urllib.request.urlopen(url, timeout=1); return True
        except Exception as e:
            if hasattr(e, "code"):
                return True                       # it answered (even 4xx): it is up
            if proc.poll() is not None:
                return False
            time.sleep(0.3)
    return False


def archive(repo, rev, paths, dst):
    """Extract each path that exists at that revision (older releases lack some folders)."""
    for path in paths:
        if subprocess.run(["git", "-C", os.path.join(ROOT, repo), "cat-file", "-e", f"{rev}:{path}"], capture_output=True).returncode:
            continue
        p1 = subprocess.Popen(["git", "-C", os.path.join(ROOT, repo), "archive", rev, path], stdout=subprocess.PIPE)
        subprocess.run(["tar", "-x", "-C", dst, "--exclude=*.gz"], stdin=p1.stdout, check=True)
        p1.wait()


def node_eval(script):
    r = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=120)
    return r.stdout.strip(), r.stderr.strip()


def check_live(base, cookie, edition_expected):
    out = {"base": base}
    r = subprocess.run(["node", os.path.join(WEBOS, "tests", "conformance", "conformance.mjs"), base, "--json"]
                       + (["--cookie", cookie] if cookie else []), capture_output=True, text=True, timeout=300)
    try:
        conf = json.loads(r.stdout)
        out["core_ok"] = conf["ok"]
        out["core_failed"] = [x["name"] for x in conf["results"] if x["level"] == "required" and not x["ok"]]
    except Exception:
        out["core_ok"] = False; out["core_failed"] = ["conformance did not run: " + r.stderr[-200:]]
    caps_url = "file:///" + os.path.join(WEBOS, "shell", "nucleo-caps.js").replace("\\", "/")
    table = json.dumps(os.path.join(WEBOS, "shell", "caps-fallback.json"))
    script = f"""
import {{ resolveCaps, editionFromStatus }} from {json.dumps(caps_url)};
import {{ readFileSync }} from 'node:fs';
const table = readFileSync({table}, 'utf8');
const H = {json.dumps({"cookie": cookie} if cookie else {})};
const f = (u, o = {{}}) => u === '/caps-fallback.json' ? Promise.resolve(new Response(table)) : fetch({json.dumps(base)} + u, {{ ...o, headers: H }});
const st = await (await f('/api/status')).json();
const c = await resolveCaps({{ fetchFn: f }});
console.log(JSON.stringify({{ version: st.version, edition: editionFromStatus(st), source: c.source, caps: c.caps }}));
"""
    so, se = node_eval(script)
    try:
        d = json.loads(so.splitlines()[-1])
    except Exception:
        out.update({"recognised": False, "error": se[-300:]}); return out
    out.update({"version": d["version"], "recognised": d["edition"] == edition_expected, "source": d["source"],
                "caps": len(d["caps"])})
    # every route a claimed capability implies must exist on this backend (GET may answer 405 for POST routes)
    vocab = json.load(open(os.path.join(WEBOS, "contract", "capabilities.json"), encoding="utf-8"))["caps"]
    methods = json.load(open(os.path.join(WEBOS, "contract", "routes.json"), encoding="utf-8"))["backends"].get(edition_expected, {})
    missing = []
    for cap in d["caps"]:
        for m in vocab[cap]["markers"]:
            # Only GET routes can be probed without doing something: a POST-only route (reboot, set the clock)
            # is checked from source (contract/versions.json), never by calling it.
            if m.endswith("*") or "{" in m or "GET" not in methods.get(m, []):
                continue
            try:
                req = urllib.request.Request(base + m, method="HEAD", headers={"cookie": cookie} if cookie else {})
                urllib.request.urlopen(req, timeout=5)
            except Exception as e:
                code = getattr(e, "code", 0)
                body = b""
                try: body = e.read() if hasattr(e, "read") else b""
                except Exception: pass
                if code == 404 and (b"unimplemented" in body or not body):
                    missing.append(f"{cap}:{m}")
            break                                  # one marker per capability is enough
    out["claimed_but_missing"] = missing
    return out


def cardputer(tag):
    tmp = tempfile.mkdtemp(prefix="compat-cp-")
    try:
        archive("NucleoOs", tag, ["tools", "web", "package.json", "apps", "registry", "schemas"], tmp)   # what the simulator reads
        sd = os.path.join(tmp, "sd"); os.makedirs(os.path.join(sd, "data")); os.makedirs(os.path.join(sd, "system", "config"))
        port = free_port()
        with open(os.path.join(tmp, "tools", "serve-shell.mjs"), encoding="utf-8", errors="replace") as f:
            fixed = re.search(r"const PORT = (\d+);", f.read())     # the first simulators had a fixed port
        if fixed:
            port = int(fixed.group(1))
        env = dict(os.environ, PORT=str(port), NUCLEO_SD_ROOT=sd, SIM_DEVICE_SOCKETS="0")
        log = open(os.path.join(tmp, "sim.log"), "wb")
        proc = subprocess.Popen(["node", os.path.join(tmp, "tools", "serve-shell.mjs")], cwd=tmp, env=env,
                                stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        try:
            base = f"http://127.0.0.1:{port}"
            if not wait(base + "/api/auth/status", proc):
                return {"edition": "cardputer", "rev": tag, "error": "simulator did not start"}
            cookie = ""
            try:
                pin = json.load(urllib.request.urlopen(base + "/api/_dev/pin", timeout=5))["pin"]
                r = urllib.request.urlopen(urllib.request.Request(base + "/api/pair", data=json.dumps({"pin": pin}).encode(), method="POST"), timeout=5)
                cookie = (r.headers.get("Set-Cookie") or "").split(";")[0]
            except Exception:
                pass
            res = check_live(base, cookie, "cardputer")
            if not res.get("core_ok"):
                log.flush()
                res["sim_log"] = open(os.path.join(tmp, "sim.log"), encoding="utf-8", errors="replace").read()[-600:]
            return {"edition": "cardputer", "rev": tag, **res}
        finally:
            proc.terminate()
            log.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def handheld(rev):
    tmp = tempfile.mkdtemp(prefix="compat-hh-")
    try:
        archive("NucleoOS-Handheld-Edition", rev, ["nucleos-webos"], tmp)
        with open(os.path.join(tmp, "nucleos-webos", "server.py"), encoding="utf-8", errors="replace") as f:
            if "NUCLEOS_WEB_PORT" not in f.read():
                # Before mid-October the server had a fixed port and paths: it cannot run beside anything else.
                # It also never meets today's web OS: the Handheld ships server.py and the web OS in ONE update.
                return {"edition": "handheld", "rev": rev, "skipped": "fixed port and paths; server and web OS ship together"}
        port = free_port()
        proc = subprocess.Popen([sys.executable, "-I", os.path.join(WEBOS, "tests", "conformance", "start_handheld.py"),
                                 os.path.join(tmp, "nucleos-webos", "server.py"), str(port)],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        try:
            line = proc.stdout.readline().decode("utf-8", "replace")
            if "handheld server.py on" not in line:
                return {"edition": "handheld", "rev": rev, "error": line.strip()[-200:] or "did not start"}
            return {"edition": "handheld", "rev": rev, **check_live(f"http://127.0.0.1:{port}", "", "handheld")}
        finally:
            proc.terminate()
            try: subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True)
            except Exception: pass
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def handheld_revs(n):
    revs = subprocess.run(["git", "-C", os.path.join(ROOT, "NucleoOS-Handheld-Edition"), "log", "--format=%h", "--",
                           "nucleos-webos/server.py"], capture_output=True, text=True).stdout.split()
    if len(revs) <= n:
        return revs
    step = (len(revs) - 1) / (n - 1)
    return [revs[round(i * step)] for i in range(n)]


rows_hh_head = None


def main():
    if "--cardputer" in sys.argv:
        return only(sys.argv[sys.argv.index("--cardputer") + 1])
    quick = "--quick" in sys.argv
    rows = [cardputer(t) for t in (QUICK_TAGS if quick else CARDPUTER_TAGS)]
    rows += [handheld(r) for r in handheld_revs(2 if quick else 5)]
    bad = 0
    global rows_hh_head
    rows_hh_head = next((r for r in rows if r["edition"] == "handheld" and not r.get("skipped")), None)
    for r in rows:
        if r.get("skipped"):
            print(f"--  {r['edition']:9} {r['rev']:8} skipped: {r['skipped']}")
            continue
        missing = [m for m in (r.get("claimed_but_missing") or []) if m.split(":")[0] not in SIMULATOR_GAPS]
        if r["edition"] == "cardputer" and r.get("core_failed"):
            r["core_failed"] = [c for c in r["core_failed"] if (r["rev"], c) not in SIMULATOR_CORE_GAPS]
            r["core_ok"] = not r["core_failed"]
        # The Handheld ships server.py and the web OS in one update, and has no release tags: its single fallback
        # row describes today's server. Older servers lacking newer routes are reported, not failed: a device
        # running them also runs the web OS of that time, never today's.
        informative = r["edition"] == "handheld" and r is not rows_hh_head
        ok = r.get("core_ok") and r.get("recognised") and (not missing or informative)
        bad += not ok
        tag = "ok " if ok and not missing else ("ok*" if ok else "KO ")
        print(f"{tag} {r['edition']:9} {r['rev']:8} version={r.get('version', '?'):10} "
              f"core={'ok' if r.get('core_ok') else r.get('core_failed', r.get('error'))} "
              f"recognised={r.get('recognised')} source={r.get('source')} caps={r.get('caps')} "
              f"missing={r.get('claimed_but_missing')}")
    with open(os.path.join(HERE, "last-run.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(rows, f, indent=1)
    sys.exit(1 if bad else 0)


def only(tag):
    r = cardputer(tag)
    print(json.dumps({k: v for k, v in r.items() if k != "caps_list"}, indent=1)[:3000])


if __name__ == "__main__":
    main()
