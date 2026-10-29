# SPDX-License-Identifier: AGPL-3.0-or-later
"""Refuse secrets and personal data before they reach a public repository.

    python tools/check_secrets.py            every tracked file (CI)
    python tools/check_secrets.py --staged   what is about to be committed (the pre-commit hook)
    python tools/check_secrets.py --dir DIR  every file of a tree, e.g. a build output (tools/build.py)

What it refuses:
  - private keys and access tokens (GitHub, AWS, Anthropic, OpenAI, Groq, Google, xAI, Slack, Telegram bots);
  - absolute paths of a user's home folder (C:\\Users\\<name>, /Users/<name>, /c/Users/<name>);
  - e-mail addresses, except the public contact and documentation placeholders;
  - every word listed, one per line, in ~/.nucleo/sensitive-words.txt (or $NUCLEO_SENSITIVE_WORDS): the
    owner's own list - home network name, home IP, private addresses. That file lives OUTSIDE every
    repository on purpose: the words it protects must never be written into one, not even here.

Third-party folders (vendor/, emulatorjs/, vosk/) are checked for keys and tokens but not for e-mail
addresses: their license files name their authors, publicly and by requirement.
"""
import os, re, subprocess, sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
PUBLIC_EMAILS = {"niki070585@gmail.com"}            # the public contact for commercial licenses (COMMERCIAL.md)
PLACEHOLDER_DOMAINS = re.compile(r"@(example\.(com|org|net)|[a-z0-9.-]*\.(example|test|invalid|localhost)|localhost|x\.y|y)$", re.I)
THIRD_PARTY = {"vendor", "emulatorjs", "vosk"}
MAX_BYTES = 8 * 1024 * 1024

SECRETS = [
    ("private key", re.compile(rb"-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----\s*(?:\n)?[A-Za-z0-9+/]{40}")),   # a header alone is a placeholder
    ("GitHub token", re.compile(rb"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})")),
    # AKIAIOSFODNN7EXAMPLE is the key of AWS's own documentation, used by signature test vectors: it opens nothing
    ("AWS key", re.compile(rb"\bAKIA(?!IOSFODNN7EXAMPLE\b)[0-9A-Z]{16}\b")),
    ("Anthropic key", re.compile(rb"\bsk-ant-[A-Za-z0-9_-]{20,}")),
    ("OpenAI key", re.compile(rb"\bsk-(?:proj-)?[A-Za-z0-9]{32,}")),
    ("Groq key", re.compile(rb"\bgsk_[A-Za-z0-9]{20,}")),
    ("Google API key", re.compile(rb"\bAIza[0-9A-Za-z_-]{35}\b")),
    ("xAI key", re.compile(rb"\bxai-[A-Za-z0-9]{30,}")),
    ("Slack token", re.compile(rb"\bxox[abprs]-[A-Za-z0-9-]{10,}")),
    ("Telegram bot token", re.compile(rb"\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b")),
    # not glued to a word before it: a route such as /api/users/create is not a home folder
    ("home folder path", re.compile(rb"(?<![A-Za-z0-9_.-])(?:[A-Za-z]:\\\\?Users\\\\?|/c/Users/|/Users/)(?!Public\b|Default\b|<|\$|%|\{|\.)[A-Za-z0-9._-]{2,}", re.I)),
]
EMAIL = re.compile(rb"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")


def sensitive_words():
    path = os.environ.get("NUCLEO_SENSITIVE_WORDS") or os.path.join(os.path.expanduser("~"), ".nucleo", "sensitive-words.txt")
    if not os.path.isfile(path):
        return []
    with open(path, encoding="utf-8") as f:
        return [w.strip() for w in f if w.strip() and not w.startswith("#")]


def files(staged, tree=None):
    if tree:
        return sorted(os.path.relpath(os.path.join(d, n), tree).replace(os.sep, "/")
                      for d, _, names in os.walk(tree) for n in names)
    args = ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"] if staged else ["ls-files", "-z"]
    out = subprocess.run(["git", "-C", ROOT, *args], capture_output=True).stdout.decode("utf-8", "replace")
    return [f for f in out.split("\0") if f]


def content(path, staged, tree=None):
    if staged:
        return subprocess.run(["git", "-C", ROOT, "show", ":" + path], capture_output=True).stdout
    full = os.path.join(tree or ROOT, path)
    if not os.path.isfile(full) or os.path.getsize(full) > MAX_BYTES:
        return b""
    with open(full, "rb") as f:
        return f.read()


def main():
    staged = "--staged" in sys.argv
    tree = os.path.abspath(sys.argv[sys.argv.index("--dir") + 1]) if "--dir" in sys.argv else None
    words = [(w, re.compile(re.escape(w.encode("utf-8")), re.I)) for w in sensitive_words()]
    problems = []
    for path in files(staged, tree):
        data = content(path, staged, tree)[:MAX_BYTES]
        if not data:
            continue
        third_party = bool(THIRD_PARTY & set(path.split("/")))
        for name, rx in SECRETS:
            # Upstream binaries carry their builders' paths (a compiler's debug info): not our data, already
            # public. Keys and tokens are refused everywhere.
            if name == "home folder path" and third_party:
                continue
            m = rx.search(data)
            if m:
                problems.append(f"{path}: {name}")
        # Binary files (fonts, images) carry their makers' public contacts in their metadata: keys only.
        if not THIRD_PARTY & set(path.split("/")) and b"\0" not in data[:8000]:
            for m in EMAIL.finditer(data):
                addr = m.group(0).decode("utf-8", "replace")
                if addr.lower() not in PUBLIC_EMAILS and not PLACEHOLDER_DOMAINS.search(addr):
                    problems.append(f"{path}: e-mail address")
                    break
        for _, rx in words:
            if rx.search(data):
                problems.append(f"{path}: a word from your sensitive-words list")   # never print the word itself
                break
    if problems:
        print("Refused: secrets or personal data", *sorted(set(problems)), sep="\n  ")
        print("Remove them (or, for a false positive, change the pattern in tools/check_secrets.py).")
        sys.exit(1)
    print(f"secrets: ok ({len(words)} personal word(s) checked)")


if __name__ == "__main__":
    main()
