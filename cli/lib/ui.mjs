/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Terminal output: results on stdout (plain text or --json), everything else (progress, warnings, prompts) on
// stderr, so `nucleo fs cat x > file` and `nucleo fs ls --json | jq` stay clean. Colour only on a TTY and never
// with NO_COLOR.
import { createInterface } from 'node:readline';

// Text from the device (file names, versions, error reasons) is printed, never obeyed: control characters, escape
// sequences other than our own colours, and bidirectional overrides become a visible "?", so a file named to clear
// the screen, retitle the window or fake a prompt shows as what it is.
const UNSAFE = /\x1b\[(?:0|1|2|3[1-46])m|[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
export const clean = (s) => String(s).replace(UNSAFE, (m) => (m.length > 1 ? m : '?'));

export function createUi({ json = false, quiet = false, color, stdout = process.stdout, stderr = process.stderr, stdin = process.stdin } = {}) {
  const force = process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0';
  const useColor = color ?? (!process.env.NO_COLOR && (force || (!!stderr.isTTY && !!stdout.isTTY && process.env.TERM !== 'dumb')));
  const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  const c = { bold: paint('1'), dim: paint('2'), red: paint('31'), green: paint('32'), yellow: paint('33'), blue: paint('34'), cyan: paint('36') };
  const interactive = !!stdin.isTTY && !!stderr.isTTY;
  let progressShown = false;

  const clearProgress = () => { if (progressShown) { stderr.write('\r\x1b[2K'); progressShown = false; } };

  return {
    json, quiet, c, interactive,
    out(line = '') { clearProgress(); stdout.write(clean(line) + '\n'); },
    data(value) { clearProgress(); stdout.write(JSON.stringify(value, null, 2) + '\n'); },
    info(line) { if (!quiet && !json) { clearProgress(); stderr.write(clean(line) + '\n'); } },
    warn(line) { clearProgress(); stderr.write(c.yellow('warning: ') + clean(line) + '\n'); },
    // --verbose: one line per HTTP request, on stderr, whatever --json/--quiet say
    trace(line) { clearProgress(); stderr.write(c.dim('· ' + clean(line)) + '\n'); },
    error(err) {
      clearProgress();
      stderr.write(c.red('error: ') + clean(err.message) + '\n');
      if (err.hint) stderr.write(c.dim('  hint: ' + clean(err.hint)) + '\n');
    },
    // One self-overwriting status line; only on a terminal, never in --json or --quiet.
    progress(line) {
      if (quiet || json || !stderr.isTTY) return;
      const width = Math.max(20, (stderr.columns || 80) - 1);
      line = clean(line);
      stderr.write('\r\x1b[2K' + (line.length > width ? line.slice(0, width - 1) + '…' : line));
      progressShown = true;
    },
    clearProgress,
    async ask(question) {
      if (!interactive) return null;
      clearProgress();
      const rl = createInterface({ input: stdin, output: stderr, terminal: true });
      try { return await new Promise((res) => rl.question(clean(question), res)); } finally { rl.close(); }
    },
    async confirm(question, def = false) {
      const a = await this.ask(`${question} ${def ? '[Y/n]' : '[y/N]'} `);
      if (a == null) return null;
      const t = a.trim().toLowerCase();
      return t ? t === 'y' || t === 'yes' : def;
    },
    // A secret typed without echo (passwords).
    async secret(question) {
      if (!interactive) return null;
      clearProgress();
      return new Promise((resolve) => {
        stderr.write(question);
        let buf = '';
        const wasRaw = stdin.isRaw;
        stdin.setRawMode(true);
        stdin.resume();
        stdin.setEncoding('utf8');
        const onData = (ch) => {
          for (const k of ch) {
            if (k === '\r' || k === '\n' || k === '\u0004') { finish(buf); return; }
            if (k === '\u0003') { finish(null); process.kill(process.pid, 'SIGINT'); return; }
            if (k === '\u007f' || k === '\b') buf = buf.slice(0, -1);
            else buf += k;
          }
        };
        const finish = (v) => { stdin.removeListener('data', onData); stdin.setRawMode(wasRaw); stdin.pause(); stderr.write('\n'); resolve(v); };
        stdin.on('data', onData);
      });
    },
  };
}

export function human(n) {
  if (n == null || !Number.isFinite(n)) return '?';
  if (n < 1024) return `${n} B`;
  const u = ['KiB', 'MiB', 'GiB', 'TiB'];
  let v = n, i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < u.length - 1);
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}

export function duration(s) {
  if (!Number.isFinite(s) || s < 0) return '?';
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}
