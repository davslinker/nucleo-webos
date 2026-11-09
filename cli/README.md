# nucleo — NucleoOS files from a terminal, a script or an AI assistant

`nucleo` manages the files of a NucleoOS device (Cardputer, P4, Handheld, any backend with accounts) from your
computer: find the device, list, copy both ways, keep folders in sync, move, delete to the Recycle Bin, search, watch
changes live. The same package is an [MCP](https://modelcontextprotocol.io) server, so an AI assistant can work with
the device's files too, inside limits you set.

It runs on the **same core file layer as the web OS** (`shell/nucleo-fs.js`), so it speaks every edition's dialect
of `/api/fs` the way the shell does: atomic replace, space checked before a write, resumable uploads where the
device appends by offset, one meaning of "move" everywhere.

```sh
nucleo discover                       # which devices are on this network?
nucleo connect 192.168.1.40           # pair once, with the PIN on the device screen
nucleo ls -l Pictures
nucleo cp -r ./holiday :Pictures/     # upload a folder (":" marks a device path)
nucleo sync ./music :Music --delete   # make the device's Music match this folder
nucleo rm Pictures/blurry.jpg         # → Recycle Bin (nucleo trash restore brings it back)
nucleo watch Documents                # live changes
nucleo doctor                         # is everything working? (address, access, a write/read test, speed)
```

## Install

Node.js 20.10 or newer (22+ for `nucleo watch` and the event check of `nucleo doctor`). No other dependency.

```sh
npm install -g @nucleoos/cli
nucleo --version
```

Updates: `npm update -g @nucleoos/cli`. Removal: `npm uninstall -g @nucleoos/cli` (the saved devices stay in the
config folder below; delete it too to forget them).

From a checkout of this repository: `cd cli && npm pack` makes the same package as a file (the web OS core is copied
in while packing), or run it in place with `node cli/bin/nucleo.mjs` (in place it needs Node.js 22.7+ or 20.19+, which
read the web OS core's files as modules).

Tab completion — commands, options, saved devices, and **device paths, live** (`nucleo ls Doc<Tab>` →
`Documents/`):

```sh
eval "$(nucleo completion bash)"                          # in ~/.bashrc
eval "$(nucleo completion zsh)"                           # in ~/.zshrc (loads compinit if needed)
nucleo completion fish > ~/.config/fish/completions/nucleo.fish
nucleo completion powershell | Out-String | Invoke-Expression   # in $PROFILE
```

## Devices

| Command | |
|---|---|
| `nucleo discover [--scan]` | devices that announce themselves (mDNS `_nucleoos._tcp`); `--scan` also asks every address of this computer's private networks (up to 1024 per adapter) |
| `nucleo connect <address> [--pin …] [--name …]` | pair (PIN) or sign in (accounts); saved and reused, never paired twice; a `--name` already used by another device is refused |
| `nucleo devices` / `use <alias>` | the devices this computer knows / which one is current; any command takes `-d <alias|address>` (a word that is no saved alias and no address is an error, not a guess) |
| `nucleo status` | version, edition, access, free space, file features |
| `nucleo doctor [--no-write]` | end-to-end check: reach and latency, access, storage, a 300 KiB write/read/compare/delete with upload and download speed, the live event stream |
| `nucleo logout [<alias>]` / `forget <alias>` | drop the session / the whole entry |

The address is what you type in the browser: `192.168.1.40`, `<device-name>.local` (the name
chosen at the device's first start; `nucleo discover` shows it), `http://host:8080`, `https://host/nucleo/`. The PIN is on the device screen (Settings › Connection); without `--pin` you are asked.
Devices with accounts ask for a name and password (`nucleo login <address> --user <name>`, `--password-stdin` in
scripts).

Sessions are stored in `%APPDATA%\nucleo\devices.json` (Windows), `~/Library/Application Support/nucleo/`
(macOS) or `~/.config/nucleo/` (Linux, `$XDG_CONFIG_HOME`), replaced atomically and never printed — not even by
`--verbose`. On macOS and Linux the file is readable by its owner only; on Windows it is in the user's own profile,
protected by that account's permissions.

On a device reached over plain `http://` — the usual case on a home network — the PIN, a password, the session and
the files travel unencrypted, exactly as they do with the browser. Use it on a network you trust, or over `https://`
where the device offers it. A `<name>.local` answer can be faked by anything on the same network, so on a network
you share, connect by the device's IP address. The session gives the same access as the browser that paired:
`nucleo logout` drops it.

## Files

Relative device paths start in `/data` (your files); absolute ones are used as they are; `\` works as a separator.
In Git Bash on Windows, which rewrites `/data/...` into a Windows path before any program sees it, the CLI takes
the rewrite back off; `:/data/...` or a relative path avoids it altogether.
Every file command also works as `nucleo fs <command>`. `nucleo help <command>` shows its options and examples.
Global options (`-d`, `--json`, `-q`, `-v`, `-y`, `--timeout`) go before or after the command.

**Globs on the device**: in `ls`, `stat`, `cat`, `get`, `mv`, `rm` and `du` the last part of a device path may be a
pattern — quote it so the shell leaves it alone: `nucleo rm 'Pictures/IMG_*.jpg'`. `*` does not match names starting
with `.` unless the pattern does; a pattern that matches nothing is an error (exit 5), never a silent no-op.

| Command | |
|---|---|
| `ls [path…] [-l] [-a] [-R] [--sort size\|time]` | list |
| `tree [path] [--depth n]` | folder tree |
| `stat <path…>` | type, size, modification time, protection |
| `cat <path…>` | bytes to stdout |
| `get <device-path…> [local]` | download (`-r` for folders); an interrupted download resumes where it stopped; `-` as `local` = stdout |
| `put <local…> <device-path>` | upload (`-r` for folders); `*.jpg` works even where the shell does not expand it; `put - <file>` uploads stdin |
| `cp <src…> <dst>` | `:path` or `<alias>:path` = on a device; without any `:` it copies on the device (`./x`, `~/x` or `C:\x` without a `:` is refused: mark the device side). Into a folder that exists, `-n`/`-u` decide file by file |
| `sync <src-folder> <dst-folder>` | one-way mirror, either direction (below) |
| `mv <from…> <to>` | move / rename on the device; outside `/data` only with `--system` |
| `rm <path…> [-r]` | to the Recycle Bin; `--permanent` erases (asks; `-y` in scripts); outside `/data` only with `--system`, and never the Recycle Bin's own files |
| `mkdir <path…>` | with parents (`-p` accepted, never needed) |
| `write <path>` | stdin to a file: `echo hi \| nucleo write notes.txt` |
| `find [path] ['*.jpg'] --type f --min-size 1M` | search (globs `* ? [ab] {a,b}`, case-insensitive; `--name` works too) |
| `du [path…]` / `df` | sizes / free space |
| `watch [path]` | changes as they happen (`--json`: one object per line) |
| `trash ls` / `trash restore <n\|path\|name> [--to <path>]` / `trash empty` | the device's Recycle Bin, the same one its apps use; `--to` a folder restores into it |

**Existing files are never replaced silently.** At a terminal you are asked (yes / no / all / none / quit). In a
script the command fails with exit code 6 unless you choose: `--overwrite` (`-f`), `--skip-existing` (`-n`), or
`--update` (`-u`, replace only when the size differs). `--dry-run` lists what would happen, file by file. Names are
compared the way the destination compares them: on a FAT card (most devices) `photo.jpg` IS `Photo.JPG`, and replacing
it keeps the card's spelling; a device whose storage tells the two apart keeps both (the CLI asks the device which it
is). Answering "no" or "quit" ends with exit code 1.

**Filters** for `put`, `get`, `cp` and `sync`: `-x/--exclude <glob>`, repeatable; a pattern without `/` matches a
name at any depth (`-x '*.tmp'`), one with `/` matches a path (`-x 'raw/*.cr2'`), and excluding a folder skips all of
it. Operating-system leftovers (`.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*`, `$RECYCLE.BIN`…) are skipped unless
`--no-default-excludes`.

**Progress**: per file and for the whole batch (`[3/12] ↑ photo.jpg 45% · total 38% of 120 MiB · 1.2 MiB/s · ETA
1m02s`), then a summary with the speed. Transfers have no total time limit: they wait as long as bytes keep moving,
and give up after 60 s of silence.

**Ctrl+C** stops at once; an upload cut halfway leaves nothing behind on the device (the core's hidden temporary
file is removed), and a download keeps its `.nucleo-part` file to resume from — only the same file from the same
device is ever resumed, and the resumed piece must overlap the end of the part file byte for byte, so a file replaced
by another of the same size starts over instead of being glued together. Cut while a file was being replaced (between
the core's two renames), the previous version is put back in place.

### sync

```sh
nucleo sync ./music :Music --dry-run       # the plan: + new, ~ changed, - to remove
nucleo sync ./music :Music --delete -y     # push, and set aside what is gone from ./music
nucleo sync :Documents ./docs-backup       # pull
```

New files are copied, files whose size changed are replaced (atomically on the device), equal ones are left alone.
Without `--delete` nothing in the destination is ever removed. With `--delete`, what is no longer in the source is
**moved** into `<destination>/.nucleo-removed-<time>/`, never erased (check it, then delete it yourself);
`--purge` erases it instead. Either asks first (`-y` in scripts). If any copy failed or any item is in conflict (a
file where a folder is, two names that differ only in case where the destination cannot hold both), nothing at all
is removed. Comparison is by size: see the gaps below.

### The Recycle Bin

The device's bin keeps **20 items**; when a 21st arrives, the oldest is erased for good (that is how the web OS
works). `nucleo rm` checks first: if deleting would push items out, it asks — or, in a script, refuses with exit
code 6 (`trash-full` in `--json`) unless `-y`.

## Scripts

- `--json` prints one JSON document on stdout, errors included: `{"ok": false, "error": {"code", "message", "hint"}}`;
  an interrupted batch adds what it had done.
- Progress, confirmations and messages go to stderr, so stdout stays clean for pipes. `-v/--verbose` adds one line
  per HTTP request. `--dry-run` with `--json` says `"dryRun": true`; `doctor --json` adds the numbers (latency,
  bytes, bytes per second).
- What the device sends is shown, never obeyed: control characters and escape sequences in file names, versions or
  error messages print as `?`. A device that sends more bytes than it announced is cut off there.
- Exit codes: `0` ok · `1` failed (or answered no) · `2` usage · `3` device offline · `4` not paired / refused · `5` not found ·
  `6` exists (or a full Recycle Bin) · `7` no space / too large · `8` some items failed · `130` interrupted.
- Environment: `NUCLEO_DEVICE` (alias or address), `NUCLEO_PIN`, `NUCLEO_USER`, `NUCLEO_PASSWORD`,
  `NUCLEO_SESSION` (a session cookie handed in, e.g. in CI; never saved), `NUCLEO_CONFIG_DIR`, `NO_COLOR`,
  `FORCE_COLOR`, `NUCLEO_DEBUG` (stack traces), `NODE_EXTRA_CA_CERTS` (a device on HTTPS with its own certificate).

## AI assistants (MCP)

```sh
claude mcp add nucleo -- nucleo mcp                           # Claude Code
```

Other clients (Claude Desktop, any MCP host) start the same command over stdio:

```json
{ "mcpServers": { "nucleo": { "command": "nucleo", "args": ["mcp"] } } }
```

The server uses the device and session saved by `nucleo connect` (or `--device <alias>`). The assistant never
sees a PIN or a password.

| Tools | |
|---|---|
| `device_info`, `list_directory`, `directory_tree`, `get_file_info`, `search_files`, `disk_usage`, `list_trash` | read only |
| `read_file` | text, images (shown to the model as images), base64; large files in pages (`offset`) |
| `write_file`, `edit_file` | atomic; `edit_file` replaces exact text and returns the diff (`dry_run` to preview) |
| `create_directory`, `move`, `copy`, `delete`, `restore_from_trash` | `delete` = Recycle Bin |
| `upload_from_computer`, `download_to_computer` | only with `--local-root`; `download_to_computer` never replaces a file of the computer unless `--allow-permanent-delete`, and is absent with `--read-only` |

Files are also readable as resources: `nucleo:///data/Documents/notes.txt`. Long operations send progress
notifications when the client asks for them; a request the client cancels stops at once and leaves no temporary file
behind. Requests run one at a time, in order (batches too): a read always sees the write sent before it.

**Limits, all on by default:**

| Flag | Default |
|---|---|
| `--root <device folder>` | `/data`: the assistant cannot touch the OS, the apps or other folders (`/` lifts it; a relative folder is inside `/data`). `list_trash` and `restore_from_trash` only see, and number, what was deleted from inside it. |
| `--allow-permanent-delete` | off: **nothing can be lost for good.** `delete` moves to the Recycle Bin; a file replaced (`overwrite: true` in `write_file`, `move`, `copy`, `upload_from_computer`, `restore_from_trash`) goes to the Recycle Bin first; and when the bin is full (20 items) deleting and replacing are refused, because the bin would erase its oldest item. `edit_file` changes are not copied to the bin: the diff it returns undoes them. |
| `--read-only` | off; when on, only the tools that change nothing exist (on the device or on the computer) |
| `--local-root <folder>` | off: no access to this computer's files; when set, only inside that folder: checked as text first (a network path such as `\\host\share` is refused before Windows would contact that host), then with links and junctions resolved; names Windows reserves (`CON`, `NUL`, `a.txt:stream`…) are refused |

Every tool carries MCP annotations (read-only, destructive, idempotent), so the client can ask you before a change.

## Compatibility

Works with every released NucleoOS that has the file API (`/api/fs/*`) — all of them. What a device can do is
read from `GET /api/system/caps`; a device that predates it is recognised from `/api/status` and its features
read from the release table bundled with the CLI (`shell/caps-fallback.json`), so old firmware is handled
exactly, not guessed.

Tested against the Cardputer device simulator, the Handheld's real `server.py`, the accounts reference backend, and
fake devices for the Cardputer and P4 dialects, one of them with case-sensitive storage (`tests/cli*.test.mjs`);
the packed package also on Node.js 20.10; on Windows and on Linux. Tab completion was tried in bash, zsh, fish and
PowerShell, and the prompts (PIN, password without echo, replace yes/no/all/quit, confirmations, Ctrl+C) in a real
terminal. Not yet run on hardware, and mDNS discovery has not met a real device yet (its packets are tested).

| Edition | Access | Notes |
|---|---|---|
| Cardputer | PIN | announces itself over mDNS (when it has the memory to spare); big uploads in resumable pieces (`fs.append`); up to 640 MB per file; paths up to ~199 characters |
| P4 | PIN | found by `discover --scan` |
| Handheld | PIN, or open | found by `discover --scan`; the device keeps its own Recycle Bin for its cards |
| any backend with accounts (`users.multi`) | name + password | each user sees their own space; `logout` revokes the session on the device |

Not in scope: the browser-only edition (its files live in the browser's IndexedDB, not on a device).

### Gaps that need device-side support

- **Revoke only this computer's PIN session.** `/api/unpair` revokes the *other* sessions or all of them, never
  just the caller's; `nucleo logout` therefore drops the session locally and the device keeps it until it expires
  (90 idle days). Accounts (`/api/auth/logout`) do not have this gap.
- **Checksums and modification times.** No route returns a file hash, and the Cardputer listing has no mtime, so
  `sync` and `--update` compare sizes: a file edited without changing its size is not seen as changed. A
  `/api/fs/hash` (or `mtime` in listings) would make sync exact.
- **A bigger or configurable Recycle Bin.** 20 items is the web OS's rule; the CLI and the MCP server work around it
  by asking or refusing, which a device-side bin with a size budget would make unnecessary.
- **Server-side copy and recursive delete** on the Cardputer (`fs.copy` is absent): copies stream through the
  computer, and deleting a big folder for good is one request per file.
- **Discovery** on the P4 and the Handheld: they do not announce `_nucleoos._tcp`, so only `--scan` finds them.
- **Events for moves** name only the destination, so `nucleo watch` cannot show where a file came from.

## License

AGPL-3.0-or-later, like the rest of the web OS (commercial licence: see `COMMERCIAL.md` in the repository).
