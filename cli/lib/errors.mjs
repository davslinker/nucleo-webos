/* SPDX-License-Identifier: AGPL-3.0-or-later */
// One error type for the whole tool, with a stable code (for --json and MCP), an exit status (for scripts) and a
// hint that says what to do next.

export const EXIT = Object.freeze({
  OK: 0,
  FAILED: 1,       // anything not listed below
  USAGE: 2,        // bad command line
  OFFLINE: 3,      // the device did not answer
  AUTH: 4,         // not paired / signed in, wrong PIN, refused (protected file)
  NOT_FOUND: 5,
  EXISTS: 6,       // the target exists and no overwrite policy allows replacing it
  NO_SPACE: 7,     // full card, or a file over the device's limit
  PARTIAL: 8,      // a batch where some items failed and others succeeded
  INTERRUPTED: 130,
});

const EXIT_OF = {
  usage: EXIT.USAGE, 'bad-path': EXIT.USAGE,
  offline: EXIT.OFFLINE,
  auth: EXIT.AUTH, denied: EXIT.AUTH, locked: EXIT.AUTH,
  'not-found': EXIT.NOT_FOUND,
  exists: EXIT.EXISTS, 'trash-full': EXIT.EXISTS,
  'no-space': EXIT.NO_SPACE, 'too-large': EXIT.NO_SPACE,
  partial: EXIT.PARTIAL,
  cancelled: EXIT.INTERRUPTED,
  declined: EXIT.FAILED,      // the person answered no: nothing happened, not an interruption
};

export class CliError extends Error {
  constructor(code, message, { hint = '', status = 0, path = '', reason = '', cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.code = code;
    this.hint = hint;
    this.status = status;
    this.path = path;
    this.reason = reason;
  }
  get exit() { return EXIT_OF[this.code] ?? EXIT.FAILED; }
  toJSON() {
    const o = { code: this.code, message: this.message };
    if (this.hint) o.hint = this.hint;
    if (this.status) o.status = this.status;
    if (this.path) o.path = this.path;
    if (this.reason) o.reason = this.reason;
    return o;
  }
}

export const usage = (message, hint = '') => new CliError('usage', message, { hint });

const PAIR_HINT = 'connect again (PIN or sign-in) with: nucleo connect <address>';

// Reasons the devices give in their error bodies, in words (the path in front is the one the device named).
const REASON_WORDS = {
  not_a_directory: ['failed', 'a file is in the way: a folder was expected'],
  not_dir: ['failed', 'a file is in the way: a folder was expected'],
  is_a_directory: ['failed', 'that is a folder, a file was expected'],
  is_dir: ['failed', 'that is a folder, a file was expected'],
  not_empty: ['failed', 'the folder is not empty'],
  read_only: ['denied', 'read-only'],
  name_too_long: ['bad-path', 'name too long for the device'],
};

// FsError (nucleo-fs.js) or anything thrown → CliError, worded for a person at a terminal.
export function toCliError(e, path = '') {
  if (e instanceof CliError) return e;
  if (e && e.name === 'TimeoutError') return new CliError('offline', 'the device did not answer in time', { hint: 'check that it is on and on the same network (or raise --timeout)' });
  if (e && e.name === 'AbortError') return new CliError('cancelled', 'interrupted');
  const cause = (e && e.cause && (e.cause.code || e.cause.name)) || '';
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL/i.test(cause)) {
    return new CliError('failed', `the device's HTTPS certificate is not trusted by this computer (${cause})`, { hint: 'trust its CA with NODE_EXTRA_CA_CERTS=<ca.pem>, or use its http:// address on a network you trust' });
  }
  if (e && typeof e.code === 'string' && 'status' in e && 'detail' in e) {     // FsError
    const p = path || e.detail || '';
    const at = p ? `${p}: ` : '';
    const why = e.reason ? ` (${e.reason})` : '';
    switch (e.code) {
      case 'not-found': return new CliError('not-found', `${at}no such file or folder`, { path: p, status: e.status });
      case 'exists': return new CliError('exists', `${at}already exists`, { path: p, status: e.status, hint: 'use --overwrite to replace it' });
      case 'no-space': return new CliError('no-space', `${at}not enough free space on the device`, { path: p, status: e.status });
      case 'too-large': return new CliError('too-large', `${at}file too large for the device${why}`, { path: p, status: e.status });
      case 'bad-path': return new CliError('bad-path', `${at}not a valid device path`, { path: p });
      case 'offline': return new CliError('offline', `the device did not answer${e.status ? ` (HTTP ${e.status})` : ''}`, { status: e.status, hint: 'check that it is on and on the same network' });
      case 'unsupported': return new CliError('unsupported', `${at}not supported by this device${why}`, { path: p, status: e.status });
      case 'denied':
        if (e.status === 401) return new CliError('auth', 'this computer is not paired with (or signed in to) the device', { status: 401, hint: PAIR_HINT });
        return new CliError('denied', `${at}refused by the device${why || ' (protected)'}`, { path: p, status: e.status, reason: e.reason });
      default: {
        const words = REASON_WORDS[String(e.reason || '').toLowerCase()];
        if (words) return new CliError(words[0], `${at}${words[1]}`, { path: p, status: e.status, reason: e.reason });
        return new CliError('failed', `${at}failed${e.status ? ` (HTTP ${e.status})` : ''}${why}`, { path: p, status: e.status, reason: e.reason });
      }
    }
  }
  const msg = String((e && e.message) || e);
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|ECONNRESET|fetch failed|socket hang up|stopped answering/i.test(msg + ' ' + ((e && e.cause && e.cause.code) || ''))) {
    return new CliError('offline', 'the device did not answer', { hint: 'check that it is on and on the same network', cause: e });
  }
  return new CliError('failed', msg, { cause: e });
}

// An HTTP answer that was not OK → CliError (for the few routes the CLI calls outside nucleo-fs.js).
export async function httpError(r, what) {
  let reason = '';
  try {
    const t = (await r.text()).trim();
    try { const j = JSON.parse(t); if (j && typeof j.error === 'string') reason = j.error; } catch { if (t.length < 120) reason = t; }
  } catch {}
  if (r.status === 401) return new CliError('auth', 'this computer is not paired with (or signed in to) the device', { status: 401, hint: PAIR_HINT, reason });
  if (r.status === 403) return new CliError('denied', `${what}: refused by the device${reason ? ` (${reason})` : ''}`, { status: 403, reason });
  if (r.status === 404) return new CliError('not-found', `${what}: not found`, { status: 404, reason });
  if (r.status === 507) return new CliError('no-space', `${what}: not enough free space on the device`, { status: 507 });
  if (r.status >= 502 && r.status <= 504) return new CliError('offline', `${what}: the device is busy (HTTP ${r.status})`, { status: r.status, hint: 'try again in a moment' });
  return new CliError('failed', `${what}: HTTP ${r.status}${reason ? ` (${reason})` : ''}`, { status: r.status, reason });
}
