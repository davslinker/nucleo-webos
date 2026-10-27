# SPDX-License-Identifier: AGPL-3.0-or-later
"""Start the Handheld's REAL server.py on a throw-away tree, for the conformance suite.

    python tests/conformance/start_handheld.py PATH/TO/nucleos-webos/server.py [PORT]

Same fake tree as the Handheld's own tests (tests/test_security.py there): web root, ROMs and media folders,
storage manifest, pairing switched OFF so the suite needs no PIN. Prints the URL, then serves until killed.
Runs on Windows too (no symlinks, no device paths).
"""
import json, os, socket, subprocess, sys, tempfile, time, urllib.request

server = os.path.abspath(sys.argv[1])
port = int(sys.argv[2]) if len(sys.argv) > 2 else 0
if not port:
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
tls = port + 1
root = tempfile.mkdtemp(prefix="nucleo-conf-hh-")
j = lambda *p: os.path.join(root, *p)
web, roms, media, run = j("web"), j("roms"), j("media"), j("run")
for d in (run, j("rt"), os.path.join(web, "system", "config"), os.path.join(web, "data"),
          os.path.join(roms, "nes"), os.path.join(media, "Music")):
    os.makedirs(d, exist_ok=True)
with open(os.path.join(run, "storage.env"), "w") as f:
    f.write("NUC_ROMS=%s\nNUC_MEDIA=%s\nNUC_SLOTS=1\n" % (roms, media))
with open(os.path.join(web, "system", "pair.json"), "w") as f:
    json.dump({"enabled": False, "pin": "", "allowed": {}}, f)
# server.py runs on Linux. On Windows (a developer PC) os.statvfs does not exist and /api/status would drop
# the connection: give the TEST process a stand-in built on shutil.disk_usage. Never shipped anywhere.
shim = j("shim")
os.makedirs(shim, exist_ok=True)
if not hasattr(os, "statvfs"):
    with open(os.path.join(shim, "sitecustomize.py"), "w") as f:
        f.write("\n".join([
            "import os, shutil, collections",
            "_R = collections.namedtuple('statvfs_result', 'f_bsize f_frsize f_blocks f_bfree f_bavail f_files f_ffree f_favail f_flag f_namemax')",
            "def _statvfs(p):",
            "    u = shutil.disk_usage(p)",
            "    return _R(4096, 4096, u.total // 4096, u.free // 4096, u.free // 4096, 0, 0, 0, 0, 255)",
            "os.statvfs = _statvfs",
            "if not hasattr(os, 'uname'):",
            "    import platform",
            "    _U = collections.namedtuple('uname_result', 'sysname nodename release version machine')",
            "    _V = _U(*tuple(platform.uname())[:5])   # read BEFORE patching: platform.uname calls os.uname when it exists",
            "    os.uname = lambda: _V",
            ""]))
env = dict(os.environ, NUCLEOS_WEB_ROOT=web, NUCLEOS_RUN_DIR=run, NUCLEOS_WEB_PORT=str(port),
           NUCLEOS_WEB_PORT_TLS=str(tls), RUNTIME_DIRECTORY=j("rt"), PYTHONDONTWRITEBYTECODE="1",
           PYTHONPATH=shim + os.pathsep + os.environ.get("PYTHONPATH", ""))
log = open(j("server.out"), "wb")
proc = subprocess.Popen([sys.executable, server], env=env, stdout=log, stderr=subprocess.STDOUT, cwd=os.path.dirname(server))
for _ in range(100):
    try:
        if urllib.request.urlopen("http://127.0.0.1:%d/api/auth/status" % port, timeout=1).status == 200:
            break
    except Exception:
        time.sleep(0.2)
    if proc.poll() is not None:
        log.close(); print(open(j("server.out"), encoding="utf-8", errors="replace").read()[-2000:]); sys.exit(1)
print("handheld server.py on http://127.0.0.1:%d  (tree: %s)" % (port, root), flush=True)
try:
    proc.wait()
except KeyboardInterrupt:
    proc.terminate()
