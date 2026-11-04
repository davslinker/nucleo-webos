# SPDX-License-Identifier: AGPL-3.0-or-later
"""Build the user manual the Help app shows from docs/user/ (the source, in git).

    python tools/gen_help.py            writes shell/help/<lang>.json
    python tools/gen_help.py --check    fails if they are stale, or a topic is missing in a language

docs/user/topics.json gives the order and when a topic applies (capabilities, app); docs/user/<lang>/<id>.md
the text, a "# Title" line first. docs/user/commands/<id>.json is the page of one Terminal command, five
languages in one file, with the capabilities it needs (the same ones the Terminal checks before calling the
device). The manual travels with the web OS: every edition gets the one written for the version it runs, and
the Help app and the Terminal's `man` show only what applies to the device they run on.
"""
import json, os, re, sys

WEBOS = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
LANGS = ("it", "en", "es", "fr", "de", "zh")
SRC = os.path.join(WEBOS, "docs", "user")
OUT = os.path.join(WEBOS, "shell", "help")
ID = re.compile(r"^[a-z][a-z0-9-]{0,40}$")
CMD_FIELDS = ("title", "synopsis", "description")
# Where the device gives the Terminal a real system shell (pty) the Terminal opens that one, and these built-in
# commands are not there: every command page carries unless: [pty].
CMD_UNLESS = ["pty"]
# What only one board has: the pages are read on every edition (tests/neutral-wording.test.mjs says the same for UI text).
ONE_DEVICE = re.compile(r"cardputer|esp32|esp-?now|esp-?idf|lwip|xtensa|psram|spiffs|littlefs|freertos|\bM5\b"
                        r"|\b\d+\s?mAh\b|\bchips?\b|\bpuces?\b|\b\d+[- ](?:key|tasti|teclas|touches|tasten)\b", re.I)


def terminal_commands():
    """The command names of the Terminal app (apps/terminal/www/index.html, the COMMANDS object)."""
    with open(os.path.join(WEBOS, "apps", "terminal", "www", "index.html"), encoding="utf-8") as f:
        src = f.read()
    start = src.index("const COMMANDS = {")
    depth, end = 0, src.index("{", start)
    for end in range(end, len(src)):
        depth += {"{": 1, "}": -1}.get(src[end], 0)
        if depth == 0:
            break
    return set(re.findall(r"^\s{6}(?:async\s+)?['\"]?([a-z0-9_]+)['\"]?\s*[(:]", src[start:end], re.M))


def commands(caps, problems):
    """{lang: [page]} from docs/user/commands/*.json."""
    known, out = terminal_commands(), {lang: [] for lang in LANGS}
    folder = os.path.join(SRC, "commands")
    for name in sorted(os.listdir(folder)):
        if not name.endswith(".json"):
            continue
        where = "docs/user/commands/" + name
        with open(os.path.join(folder, name), encoding="utf-8") as f:
            page = json.load(f)
        cid = page.get("id")
        if cid != name[:-5] or cid not in known:
            problems.append(f"{where}: id {cid!r} is not the file name or not a Terminal command")
            continue
        for c in page.get("requires", []) + page.get("any", []):
            if c not in caps:
                problems.append(f"{where}: unknown capability {c!r}")
        for lang in LANGS:
            text = page.get(lang) or {}
            if any(not isinstance(text.get(k), str) or not text[k].strip() for k in CMD_FIELDS):
                problems.append(f"{where}: {lang} lacks {', '.join(CMD_FIELDS)}")
                continue
            if ONE_DEVICE.search(json.dumps(text, ensure_ascii=False)):
                problems.append(f"{where}: {lang} names one device or its hardware")
            entry = {"id": cid, "category": page.get("category") or "terminal", "unless": CMD_UNLESS}
            for k in ("requires", "any"):
                if page.get(k):
                    entry[k] = page[k]
            entry.update({k: text[k] for k in CMD_FIELDS + ("details",) if text.get(k)})
            out[lang].append(entry)
    return out


def build():
    with open(os.path.join(SRC, "topics.json"), encoding="utf-8") as f:
        index = json.load(f)["topics"]
    caps = json.load(open(os.path.join(WEBOS, "contract", "capabilities.json"), encoding="utf-8"))["caps"]
    apps = {d for d in os.listdir(os.path.join(WEBOS, "apps")) if os.path.isfile(os.path.join(WEBOS, "apps", d, "manifest.json"))}
    problems, out = [], {}
    seen = set()
    for t in index:
        tid = t.get("id", "")
        if not ID.match(tid) or tid in seen:
            problems.append(f"topics.json: bad or repeated id {tid!r}")
        seen.add(tid)
        for c in t.get("requires", []) + t.get("any", []) + t.get("unless", []):
            if c not in caps:
                problems.append(f"topics.json: {tid} names an unknown capability {c!r}")
        if t.get("app") and t["app"] not in apps:
            problems.append(f"topics.json: {tid} names an unknown app {t['app']!r}")
    pages = commands(caps, problems)
    for lang in LANGS:
        topics = []
        extra = set(n[:-3] for n in os.listdir(os.path.join(SRC, lang)) if n.endswith(".md")) - seen
        problems += [f"docs/user/{lang}/{n}.md: not in topics.json" for n in sorted(extra)]
        for t in index:
            p = os.path.join(SRC, lang, t["id"] + ".md")
            if not os.path.isfile(p):
                problems.append(f"docs/user/{lang}/{t['id']}.md: missing")
                continue
            with open(p, encoding="utf-8") as f:
                text = f.read().replace("\r\n", "\n").strip()
            first, _, body = text.partition("\n")
            if not first.startswith("# "):
                problems.append(f"docs/user/{lang}/{t['id']}.md: the first line must be '# Title'")
                continue
            entry = {"id": t["id"], "title": first[2:].strip(), "md": body.strip() + "\n"}
            for k in ("icon", "app", "requires", "any", "unless"):
                if t.get(k):
                    entry[k] = t[k]
            topics.append(entry)
        out[lang] = json.dumps({"format": 1, "lang": lang, "topics": topics, "commands": pages[lang]},
                               ensure_ascii=False, indent=1) + "\n"
    return problems, out


def main():
    check = "--check" in sys.argv
    problems, out = build()
    if problems:
        print("help: problems", *problems, sep="\n  ")
        sys.exit(1)
    stale = []
    for lang, text in out.items():
        p = os.path.join(OUT, lang + ".json")
        old = open(p, encoding="utf-8").read() if os.path.isfile(p) else None
        if old != text:
            stale.append(p)
            if not check:
                os.makedirs(OUT, exist_ok=True)
                with open(p, "w", encoding="utf-8", newline="\n") as f:
                    f.write(text)
    if check and stale:
        print("help: stale, run python tools/gen_help.py:", *[os.path.relpath(p, WEBOS) for p in stale], sep="\n  ")
        sys.exit(1)
    print(f"help: ok ({len(out)} languages{'' if check else ', ' + str(len(stale)) + ' written'})")


if __name__ == "__main__":
    main()
