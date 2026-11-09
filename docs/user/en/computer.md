# From a computer: nucleo

**nucleo** is a command line for your computer (Windows, macOS, Linux) that works with the files of the device over the network: list, copy both ways, keep a folder in sync, move, delete to the Recycle Bin, search, watch changes. It also lets an AI assistant on the computer work with the device's files, within limits you set.

## What you need

- Node.js 20.10 or newer on the computer, then the nucleo package: `npm install -g nucleoos-cli-<version>.tgz`.
- The computer and the device on the same network.

## Connect once

- `nucleo discover` lists the devices it finds on the network (`--scan` looks harder).
- `nucleo connect <address>` pairs the computer, with the same 6-digit PIN a new browser asks for. On a device with accounts it asks for your name and password instead. The device is remembered: the next commands need no address.
- `nucleo doctor` checks everything: the connection, the access, the space, a test file written and read back, the speed.
- Use it on a network you trust: over `http://` the PIN, the password and the files travel unencrypted, as they do with the browser. `nucleo logout` ends the session on this computer.

## Everyday commands

- `nucleo ls Pictures` lists a folder; paths without `/` at the start begin in your files (`/data`).
- `nucleo put report.pdf Documents/` copies to the device, `nucleo get Documents/report.pdf` copies to the computer; `-r` for whole folders. An interrupted download continues where it stopped.
- `nucleo sync ./music :Music` makes the device's folder match the computer's (the other way round too). With `--delete` what is gone from the source is moved aside into a `.nucleo-removed-…` folder, never erased.
- `nucleo rm Pictures/old.jpg` moves to the Recycle Bin; `nucleo trash ls` and `nucleo trash restore 1` bring it back.
- `nucleo find '*.jpg'`, `nucleo du`, `nucleo df`, `nucleo watch Documents`.
- `nucleo help` lists every command, `nucleo help <command>` its options and examples.

A file already there is never replaced without asking. The Recycle Bin keeps 20 items: when a deletion would push the oldest out for good, nucleo asks first. The system's own files (outside `/data`) are left alone unless you add `--system`.

## AI assistants

`nucleo mcp` makes the device's files available to an AI assistant that supports the Model Context Protocol (for example `claude mcp add nucleo -- nucleo mcp`). By default the assistant:

- works only inside your files (`/data`), or inside the folder you give with `--root`;
- cannot lose anything for good: what it deletes or replaces goes to the Recycle Bin, and when the bin is full it is refused;
- never sees the PIN or a password, and cannot touch the computer's own files unless you name one folder with `--local-root`.

`--read-only` leaves it only reading and searching.
