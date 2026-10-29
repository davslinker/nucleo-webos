# The OS around a system app: `/nucleo-shell.js`

One module for everything a system app (same origin) asks of the OS around it, so no app talks to the shell in
its own words. Store apps without an origin use `NucleoApp` (`/nucleo-app.js`) instead; files are
`/nucleo-fs.js` (`docs/files.md`).

```js
import os from '/nucleo-shell.js';            // classic scripts: const { default: os } = await import('/nucleo-shell.js')
os.theme()                    // { mode: 'dark'|'light', accent, fontSize } — the shell sets data-theme on the page
os.onTheme(fn)                // after every change (the shell already re-themed the page)
await os.status()             // the shell's /api/status snapshot (it polls; no app does)
os.onStatus(fn)               // every new snapshot
os.on('fs.changed', fn)       // the shell's event stream: fs.changed, link.state, settings.tab, status.snapshot
os.args()                     // this window's launch arguments ({ path } for a file, openApp's args)
os.openApp(id, { to: 'x' }, { reload })   // the query is built and encoded here
os.openFile(path, { with })   // with its default app, or that one (docs/files.md, "Opening files")
os.openWith(path)             // the OS "Open with" sheet
await os.handlers(path)       // the apps that open it, default first
os.setTitle(text) / os.close()
os.toast(text, { kind: 'info'|'success'|'warn'|'error', ms })   // the OS toast
await os.confirm(text, { title, ok, cancel, danger })   // true | false — the OS dialog
await os.prompt(text, { title, value, ok })             // string | null
await os.alert(text, { title })
os.copy(text) / await os.paste()   // the OS clipboard history (works on plain-http devices too)
```

Why each piece exists:

| Before | Now |
|---|---|
| 14 apps read `/system/config/settings.json` for the theme; 13 listened for a `set-theme` message the shell never sent; `[data-theme=light]` styles switched only on reload | the shell sets `data-theme`, `--os-accent`, `--os-font-size` in every system app on load and on change, and sends `set-theme` too (old listeners work); `os.onTheme` for apps that redraw |
| 12 apps polled `/api/status` themselves, every 1 to 15 s | the shell polls once and hands out the snapshot: `os.status()`, `os.onStatus()` |
| native `confirm()` / `prompt()` in ~20 apps: the device's keys and a joypad cannot answer them | `os.confirm/prompt/alert`, drawn by the shell (`os-ask` → `osModal`) |
| hand-built `open-app` queries, `set-window-title`, `close-window` in 20 apps | `os.openApp`, `os.openFile`, `os.setTitle`, `os.close` |
| `navigator.clipboard` in 16 apps, which fails on a device served over plain http | `os.copy` / `os.paste` (the shell's clipboard history) |

Opened on its own (outside the shell) every call still works: native dialogs, a console line for a toast, one
`/api/status` read, `prefers-color-scheme` for the theme.

## Context menus: `/nucleo-menu.js`

```js
import menu, { ICONS } from '/nucleo-menu.js';
menu.attach(listEl, (ev) => items);   // right click, long press, the Menu key, Shift+F10
menu.open(x, y, items, { focusFirst: true });
// items: [{ label, icon: 'copy', shortcut: 'Ctrl+C', disabled, danger, checked, sub: [...], fn }, { sep: true }, { header }]
```

One look and one behaviour in every app: submenus, arrows/Home/End/Enter/Esc and type-ahead, long press on touch,
kept on screen, the app's theme variables, ARIA roles, focus returned. `ICONS` is the OS's 16 px line icon set (no
emoji), for menus and toolbars alike.

## Next

- **Toasts inside apps** (18 apps with their own): they stay in the app's window for now — moving them to the OS
  toast changes where the user sees them; a `kind` + action-button design comes first.
- **Back/Escape and focus** (24 apps): one `onBack` stack over `shell/shortcuts.js` and `nucleopad.js`.
- **Per-app settings** (26 apps, localStorage vs device files): `kv` for system apps, on the device.
- **Fetch wrappers** for `/api` routes other than files (8 apps): `nucleo-api.js` with the same request queue and
  error vocabulary as `nucleo-fs.js`.
