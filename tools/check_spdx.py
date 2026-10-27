# SPDX-License-Identifier: AGPL-3.0-or-later
"""Fail if a source file lacks the project's SPDX license header.

The identifier must appear in the first five lines, so a shebang or an HTML doctype may come first.
JSON, images, fonts and other data files are exempt: they cannot carry comments.

    python tools/check_spdx.py              this repository
    python tools/check_spdx.py --dir DIR    any tree, e.g. a build output (tools/build.py)
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
TAG = "SPDX-License-Identifier: AGPL-3.0-or-later"
CHECKED = {".js", ".mjs", ".css", ".html", ".htm", ".py", ".sh"}
SKIPPED_DIRS = {".git", "node_modules", "dist", "build", "__pycache__",
                "vendor", "emulatorjs", "vosk"}   # third-party code keeps its own license (THIRD_PARTY.md)


def needs_header(path: pathlib.Path, root: pathlib.Path = ROOT) -> bool:
    if path.suffix.lower() not in CHECKED:
        return False
    return not any(part in SKIPPED_DIRS for part in path.relative_to(root).parts)


def has_header(path: pathlib.Path) -> bool:
    with path.open(encoding="utf-8", errors="replace") as f:
        head = [next(f, "") for _ in range(5)]
    return any(TAG in line for line in head)


def main() -> int:
    root = pathlib.Path(sys.argv[sys.argv.index("--dir") + 1]).resolve() if "--dir" in sys.argv else ROOT
    missing = [p for p in sorted(root.rglob("*")) if p.is_file() and needs_header(p, root) and not has_header(p)]
    for p in missing:
        print(f"missing SPDX header: {p.relative_to(root).as_posix()}")
    if missing:
        print(f"{len(missing)} file(s) without '{TAG}'")
        return 1
    print("SPDX headers: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
