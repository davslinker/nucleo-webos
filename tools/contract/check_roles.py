# SPDX-License-Identifier: AGPL-3.0-or-later
"""Check contract/roles.json, the role every /api route needs on a device with accounts (docs/multiuser.md).

    python tools/contract/check_roles.py            report and exit 1 on any problem
    python tools/contract/check_roles.py --list     also print every route with its role and the key that decided it

Fails when:
  - a route some backend registers (contract/routes.json) or contract/api.yaml describes has no explicit role
    (it would fall to the default, admin: a new route must be decided, not inherited by accident);
  - a key matches no known route (a typo, or a route that was renamed: the old key would silently stop working);
  - a route listed under must_be_admin is not admin.
The resolution is the one users.py uses at run time (contract/backends/users.py, class Roles).
"""
import json, os, sys

WEBOS = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
sys.path.insert(0, os.path.join(WEBOS, "contract", "backends"))
from users import Roles  # noqa: E402

METHODS = ("get", "post", "put", "delete", "patch")


def known_routes():
    """{path: set(methods)}, from every backend's registered routes and from api.yaml. 'ANY' = every method."""
    with open(os.path.join(WEBOS, "contract", "routes.json"), encoding="utf-8") as f:
        routes = json.load(f)["backends"]
    out = {}
    for table in routes.values():
        for path, ms in table.items():
            out.setdefault(path, set()).update(m.upper() for m in ms)
    import yaml
    with open(os.path.join(WEBOS, "contract", "api.yaml"), encoding="utf-8") as f:
        api = yaml.safe_load(f)
    for path, ops in (api.get("paths") or {}).items():
        out.setdefault(path, set()).update(m.upper() for m in ops if m in METHODS)
    return out


def check():
    with open(os.path.join(WEBOS, "contract", "roles.json"), encoding="utf-8") as f:
        doc = json.load(f)
    roles = Roles(doc["routes"], doc.get("default", "admin"))
    routes = known_routes()
    problems, rows, used = [], [], set()
    for path in sorted(routes):
        # 'ANY' is how the Web edition's service worker registers a route: it means the methods the other
        # backends use for it, or GET and POST when none of them has it.
        concrete = sorted(routes[path] - {"ANY"})
        for method in (concrete or ["GET", "POST"]):
            role, key = roles.match(method, path)
            rows.append((method, path, role, key))
            if key is None:
                problems.append("no role: %s %s (add it to contract/roles.json)" % (method, path))
            else:
                used.add(key)
    for key in doc["routes"]:
        if key not in used:
            problems.append("stale key, matches no known route: %r" % key)
    for key in doc.get("per_user", {}).get("routes", []):
        method, _, path = key.partition(" ") if " " in key else ("", "", key)
        pre = path[:-1] if path.endswith("*") else None
        if not any((p.startswith(pre) if pre is not None else p == path) and (not method or method in ms or "ANY" in ms)
                   for p, ms in routes.items()):
            problems.append("per_user key matches no known route: %r" % key)
        elif roles.role(method or "GET", path.rstrip("*")) == "admin":
            problems.append("per_user route is admin-only, so not a personal setting: %r" % key)
    for item in doc.get("must_be_admin", []):
        method, _, path = item.partition(" ") if " " in item else ("", "", item)
        for mm in ((method,) if method else ("GET", "POST")):
            if roles.role(mm, path) != "admin":
                problems.append("must be admin: %s %s is %s" % (mm, path, roles.role(mm, path)))
    return problems, rows


def main():
    problems, rows = check()
    if "--list" in sys.argv:
        for method, path, role, key in rows:
            print("%-6s %-8s %-40s %s" % (role, method, path, key or "(default)"))
    for p in problems:
        print(p)
    if problems:
        sys.exit(1)
    count = {}
    for r in rows:
        count[r[2]] = count.get(r[2], 0) + 1
    print("roles: ok (%d route/method pairs: %s)" % (len(rows), ", ".join("%d %s" % (n, k) for k, n in sorted(count.items()))))


if __name__ == "__main__":
    main()
