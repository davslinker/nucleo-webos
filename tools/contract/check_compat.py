# SPDX-License-Identifier: AGPL-3.0-or-later
"""Refuse contract changes that would break devices already in users' hands.

    python tools/contract/check_compat.py [--base REF]      (default: the previous commit, HEAD~1)

Compares contract/api.yaml and contract/capabilities.json with their version at REF. Allowed: new paths, new
methods, new OPTIONAL parameters, new optional response fields, new capabilities, more markers. Refused:
  - a path or a method removed (an old shell still calls it);
  - a parameter removed, or a new REQUIRED parameter on an existing operation (old shells do not send it);
  - a response schema whose `required` list grows, or a property removed (old backends do not send it,
    old shells read it);
  - a capability removed or renamed: its name is a promise that every shell and app reads. Retire one with
    "deprecated": true and keep it in the file; remove it only after every supported version is past it
    (docs/compatibility.md).
A change that must break anyway needs a new contract version (`api` in /api/system/caps) and a migration
plan, decided by the owner — then run with --allow-breaking and say why in the commit.
"""
import json, os, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
WEBOS = os.path.normpath(os.path.join(HERE, "..", ".."))
METHODS = ("get", "post", "put", "delete", "patch", "head", "options")


def at(ref, rel):
    r = subprocess.run(["git", "-C", WEBOS, "show", f"{ref}:{rel}"], capture_output=True)
    return r.stdout.decode("utf-8") if r.returncode == 0 else None


def load_yaml(text):
    import yaml
    return yaml.safe_load(text)


def params(op):
    return {(p.get("name"), p.get("in")): bool(p.get("required")) for p in (op or {}).get("parameters", []) or []}


def check_api(old, new):
    problems = []
    for path, ops in (old.get("paths") or {}).items():
        if path not in (new.get("paths") or {}):
            problems.append(f"path removed: {path}")
            continue
        for m in METHODS:
            if m in ops and m not in new["paths"][path]:
                problems.append(f"method removed: {m.upper()} {path}")
            elif m in ops:
                po, pn = params(ops[m]), params(new["paths"][path][m])
                for k in po:
                    if k not in pn:
                        problems.append(f"parameter removed: {m.upper()} {path} {k[0]}")
                for k, req in pn.items():
                    if req and k not in po:
                        problems.append(f"new required parameter: {m.upper()} {path} {k[0]}")
                    if req and k in po and not po[k]:
                        problems.append(f"parameter became required: {m.upper()} {path} {k[0]}")
    so = (old.get("components") or {}).get("schemas") or {}
    sn = (new.get("components") or {}).get("schemas") or {}
    for name, s in so.items():
        if name not in sn:
            problems.append(f"schema removed: {name}")
            continue
        grown = set(sn[name].get("required", [])) - set(s.get("required", []))
        if grown:
            problems.append(f"schema {name}: newly required {sorted(grown)}")
        for prop in (s.get("properties") or {}):
            if prop not in (sn[name].get("properties") or {}):
                problems.append(f"schema {name}: property removed: {prop}")
    return problems


def check_caps(old, new):
    problems = []
    for name in old["caps"]:
        if name not in new["caps"]:
            problems.append(f"capability removed or renamed: {name} (mark it \"deprecated\": true instead)")
    return problems


def main():
    base = sys.argv[sys.argv.index("--base") + 1] if "--base" in sys.argv else "HEAD~1"
    problems = []
    old_api, old_caps = at(base, "contract/api.yaml"), at(base, "contract/capabilities.json")
    with open(os.path.join(WEBOS, "contract", "api.yaml"), encoding="utf-8") as f:
        new_api = load_yaml(f.read())
    with open(os.path.join(WEBOS, "contract", "capabilities.json"), encoding="utf-8") as f:
        new_caps = json.load(f)
    if old_api:
        problems += check_api(load_yaml(old_api), new_api)
    if old_caps:
        problems += check_caps(json.loads(old_caps), new_caps)
    if not old_api and not old_caps:
        print(f"compat: nothing to compare at {base}")
        return
    if problems and "--allow-breaking" not in sys.argv:
        print(f"Breaking contract changes against {base}:", *problems, sep="\n  ")
        print("Old devices and shells depend on these. See docs/compatibility.md.")
        sys.exit(1)
    print(f"compat: ok against {base}" + (f" ({len(problems)} breaking change(s) ALLOWED)" if problems else ""))


if __name__ == "__main__":
    main()
