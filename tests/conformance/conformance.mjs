/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Conformance: does a backend serve the core of contract/api.yaml the way the shared web OS needs it?
//
//   node tests/conformance/conformance.mjs http://127.0.0.1:8080 [--cookie "name=value"] [--read-only] [--json]
//                                          [--users-admin name:password]   (users.multi: creates and erases 2 accounts)
//
// Works against any backend: the Cardputer simulator or a real board, the Handheld's server.py, a P4 board,
// or anything else that claims to be NucleoOS. File checks run inside /data/.conformance-<random>/ and remove it
// at the end; --read-only skips them (use it on a device you do not want written to).
// The same checks run inside a browser page for NucleoOS Web (whose backend is a service worker):
// import { runConformance } from this file and pass that page's fetch.
//
// Exit code: 0 = every REQUIRED check passed. Warnings (e.g. no /api/system/caps yet) never fail the run.

const VOCAB_URL = new URL('../../contract/capabilities.json', import.meta.url);

// coreUrl: where this page loads the core file layer from (a browser page of a build: '<base>/nucleo-fs.js').
export async function runConformance({ base = '', fetchFn = fetch, cookie = '', readOnly = false, vocab = null, coreUrl = '' } = {}) {
  const results = [];
  const rec = (level, name, ok, detail = '') => results.push({ level, name, ok: !!ok, detail: String(detail || '') });
  const headers = cookie ? { cookie } : {};
  const call = async (method, path, body) => {
    const r = await fetchFn(base + path, { method, headers, body, cache: 'no-store', redirect: 'manual' });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, type: r.headers.get('content-type') || '', text, json };
  };
  const safe = async (name, fn) => { try { await fn(); } catch (e) { rec('required', name, false, 'threw: ' + (e && e.message || e)); } };

  // 1. capabilities
  let caps = null;
  await safe('GET /api/system/caps', async () => {
    const r = await call('GET', '/api/system/caps');
    if (r.status === 404) { rec('warning', 'GET /api/system/caps', false, 'not implemented yet: clients use caps-fallback.json'); return; }
    const j = r.json;
    const shape = j && Number.isInteger(j.api) && j.api >= 1 && typeof j.version === 'string'
      && ['cardputer', 'handheld', 'p4', 'web'].includes(j.edition) && Array.isArray(j.caps);
    rec('required', 'GET /api/system/caps shape', r.status === 200 && shape, r.status + ' ' + r.text.slice(0, 120));
    if (shape) {
      caps = j;
      const unknown = vocab ? j.caps.filter((c) => !(c in vocab)) : [];
      rec('required', '/api/system/caps names come from the vocabulary', unknown.length === 0, unknown.join(', '));
      rec('required', '/api/system/caps has no duplicates', new Set(j.caps).size === j.caps.length);
    }
  });

  // 2. status and pairing (public)
  await safe('GET /api/status', async () => {
    const r = await call('GET', '/api/status');
    rec('required', 'GET /api/status', r.status === 200 && r.json && r.json.os === 'NucleoOS' && typeof r.json.version === 'string', r.status + ' ' + r.text.slice(0, 120));
  });
  let paired = false;
  await safe('GET /api/auth/status', async () => {
    const r = await call('GET', '/api/auth/status');
    const ok = r.status === 200 && r.json && typeof r.json.paired === 'boolean';
    rec('required', 'GET /api/auth/status', ok, r.status + ' ' + r.text.slice(0, 120));
    paired = !!(r.json && r.json.paired);
    if (!paired) rec('warning', 'paired', false, 'this client is not paired: protected checks may answer 401 (pass --cookie)');
  });

  // 3. apps and associations
  await safe('GET /api/apps', async () => {
    const r = await call('GET', '/api/apps');
    if (r.status === 401 || r.status === 403) { rec(paired ? 'required' : 'warning', 'GET /api/apps', false, 'needs pairing'); return; }
    const apps = r.json && r.json.apps;
    const okShape = r.status === 200 && Array.isArray(apps) && apps.every((a) => a && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(a.id) && typeof a.route === 'string');
    rec('required', 'GET /api/apps', okShape, r.status + ' ' + (Array.isArray(apps) ? apps.length + ' apps' : r.text.slice(0, 120)));
  });
  await safe('GET /api/associations', async () => {
    const r = await call('GET', '/api/associations');
    rec('required', 'GET /api/associations', r.status === 200 && r.json && typeof r.json === 'object', r.status);
  });

  // 4. unknown routes are honest
  await safe('unknown /api route', async () => {
    const r = await call('GET', '/api/__conformance_no_such_route__');
    rec('required', 'unknown /api route → 404', r.status === 404, r.status);
    rec('warning', 'unknown /api route answers JSON, not a page', !!r.json, r.type);
  });

  // 5. the device's own ANIMA endpoint answers (none:true is a valid answer)
  await safe('GET /api/anima', async () => {
    const r = await call('GET', '/api/anima?q=ciao&lang=it&mode=off');
    rec('required', 'GET /api/anima', r.status === 200 && r.json && typeof r.json === 'object', r.status);
  });
  await safe('GET /api/anima/caps', async () => {
    const r = await call('GET', '/api/anima/caps');
    rec('required', 'GET /api/anima/caps', r.status === 200 && !!r.json, r.status);
  });

  // 5b. the device clock zone (capability time.zone): GET /api/time, POST /api/time/zone. A device without it
  // answers 404 (older firmware): that is a valid answer, the web OS then hides the picker.
  await safe('time zone', async () => {
    const has = caps ? caps.caps.includes('time.zone') : null;
    const r = await call('GET', '/api/time');
    if (r.status === 404 || has === false) { rec('warning', 'time.zone', false, 'not on this device (' + r.status + ')'); return; }
    if (r.status === 401 || r.status === 403) { rec(paired ? 'required' : 'warning', 'GET /api/time', false, 'needs pairing'); return; }
    const j = r.json || {};
    const zones = Array.isArray(j.zones) ? j.zones : [];
    const shape = r.status === 200 && Number.isFinite(j.time) && typeof j.synced === 'boolean' && typeof j.tz === 'string'
      && typeof j.tz_user === 'boolean' && Number.isInteger(j.tz_offset) && zones.length > 0
      && zones.every((z) => z && typeof z.id === 'string' && typeof z.label === 'string');
    rec('required', 'GET /api/time shape', shape, r.status + ' ' + r.text.slice(0, 120));
    rec('required', 'the current zone is one of the listed zones', zones.some((z) => z.id === j.tz), j.tz);
    if (readOnly) { rec('warning', 'POST /api/time/zone', false, 'skipped (--read-only)'); return; }
    const bad = await call('POST', '/api/time/zone', JSON.stringify({ tz: 'Mars/Olympus' }));
    rec('required', 'an unknown zone is refused (400), not guessed', bad.status === 400, bad.status);
    const other = zones.find((z) => z.id !== j.tz);
    if (!other) return;
    // Setting a zone marks it as the user's choice: the original zone is put back, the choice flag stays set.
    const set = await call('POST', '/api/time/zone', JSON.stringify({ tz: other.id }));
    const now = (await call('GET', '/api/time')).json || {};
    rec('required', 'POST /api/time/zone applies the zone', set.status === 200 && set.json && set.json.ok === true && now.tz === other.id && now.tz_user === true,
      set.status + ' ' + (now.tz || ''));
    rec('required', 'the instant does not move with the zone', Math.abs((now.time || 0) - j.time) < 120, (now.time || 0) - j.time);
    await call('POST', '/api/time/zone', JSON.stringify({ tz: j.tz }));
  });

  // 6. the file API, inside a throw-away folder
  if (readOnly) rec('warning', 'file API', false, 'skipped (--read-only)');
  else await safe('file API', async () => {
    const dir = '/data/.conformance-' + Math.random().toString(36).slice(2, 8);
    const q = (p) => encodeURIComponent(p);
    const body = 'nucleo ✓ conformance ' + Date.now();
    const mk = await call('POST', '/api/fs/mkdir?path=' + q(dir));
    rec('required', 'POST /api/fs/mkdir', mk.status === 200, mk.status);
    const again = await call('POST', '/api/fs/mkdir?path=' + q(dir));
    rec('required', 'POST /api/fs/mkdir on an existing folder is success', again.status === 200, again.status);
    const w = await call('POST', '/api/fs/write?path=' + q(dir + '/a.txt'), body);
    rec('required', 'POST /api/fs/write', w.status === 200, w.status);
    const rd = await call('GET', '/api/fs/read?path=' + q(dir + '/a.txt'));
    rec('required', 'GET /api/fs/read returns the bytes written (UTF-8 intact)', rd.status === 200 && rd.text === body, rd.status + ' ' + rd.text.slice(0, 60));
    const ls = await call('GET', '/api/fs/list?path=' + q(dir));
    const e = ls.json && Array.isArray(ls.json.entries) && ls.json.entries.find((x) => x.name === 'a.txt');
    rec('required', 'GET /api/fs/list', ls.status === 200 && !!e && e.type === 'file', ls.status + ' ' + ls.text.slice(0, 120));
    const mv = await call('POST', '/api/fs/move?from=' + q(dir + '/a.txt') + '&to=' + q(dir + '/b.txt'));
    rec('required', 'POST /api/fs/move', mv.status === 200, mv.status);
    const gone = await call('GET', '/api/fs/read?path=' + q(dir + '/a.txt'));
    rec('required', 'a moved file is gone from its old path', gone.status === 404, gone.status);
    const missing = await call('GET', '/api/fs/list?path=' + q(dir + '/nope'));
    rec('required', 'GET /api/fs/list of a missing folder → 404', missing.status === 404, missing.status);
    const esc = await call('GET', '/api/fs/read?path=' + q('/data/../../etc/passwd'));
    rec('required', 'a path cannot climb out of the storage root', esc.status !== 200 || !/root:/.test(esc.text), esc.status);
    const del1 = await call('POST', '/api/fs/delete?path=' + q(dir + '/b.txt'));
    rec('required', 'POST /api/fs/delete (file)', del1.status === 200, del1.status);
    const del2 = await call('POST', '/api/fs/delete?path=' + q(dir));
    rec('required', 'POST /api/fs/delete (empty folder)', del2.status === 200, del2.status);
  });

  // The core file layer (shell/nucleo-fs.js) on THIS backend: what every app relies on — the atomic replace, the
  // same move rule on every edition, big writes, no temporary file left behind. The routes above can each be fine
  // while their combination is not (a move that refuses an existing target, a listing without sizes).
  if (!readOnly) await safe('core file layer', async () => {
    const { createFs } = await import(coreUrl || '../../shell/nucleo-fs.js');
    // A build served under a base path (the Web edition's /nucleo/) already has it in the core's routes.
    const at = (u) => (base && u.startsWith(base + '/') ? u : base + u);
    const fs = createFs({ fetchFn: (u, o = {}) => fetchFn(at(u), { ...o, headers: { ...headers, ...(o.headers || {}) } }),
      caps: async () => ({ caps: (caps && caps.caps) || [], limits: (caps && caps.limits) || {} }) });
    const dir = '/data/.conformance-fs-' + Math.random().toString(36).slice(2, 8);
    const raw = async () => { const r = await call('GET', '/api/fs/list?path=' + encodeURIComponent(dir)); return (r.json && r.json.entries) || []; };
    try {
      await fs.write(dir + '/sub/doc.txt', 'one');
      rec('required', 'core: write makes the folders', (await fs.readText(dir + '/sub/doc.txt')) === 'one');
      await fs.write(dir + '/sub/doc.txt', 'two ✓ longer');
      rec('required', 'core: atomic replace of an existing file', (await fs.readText(dir + '/sub/doc.txt')) === 'two ✓ longer');
      const left = (await (async () => { const r = await call('GET', '/api/fs/list?path=' + encodeURIComponent(dir + '/sub')); return (r.json && r.json.entries) || []; })()).map((e) => e.name);
      rec('required', 'core: no temporary file left after a replace', left.length === 1 && left[0] === 'doc.txt', left.join(','));
      await Promise.all([fs.write(dir + '/q.txt', 'a'), fs.write(dir + '/q.txt', 'b'), fs.write(dir + '/q.txt', 'c')]);
      rec('required', 'core: saves of one file at once land in order', (await fs.readText(dir + '/q.txt')) === 'c');
      await fs.write(dir + '/x.txt', 'X');
      let refused = false;
      try { await fs.move(dir + '/x.txt', dir + '/q.txt'); } catch (e) { refused = e.code === 'exists'; }
      rec('required', 'core: move onto an existing file is refused without overwrite', refused);
      await fs.move(dir + '/x.txt', dir + '/q.txt', { overwrite: true });
      rec('required', 'core: move with overwrite replaces it', (await fs.readText(dir + '/q.txt')) === 'X' && !(await fs.exists(dir + '/x.txt')));
      const big = new Uint8Array(300 * 1024).map((_, i) => (i * 31) & 255);
      await fs.write(dir + '/big.bin', big);
      const back = await fs.read(dir + '/big.bin');
      rec('required', 'core: a 300 KB write reads back identical' + ((caps && caps.caps || []).includes('fs.append') ? ' (resumable appends)' : ''),
        !!back && back.byteLength === big.byteLength && back.every((v, i) => v === big[i]), back ? back.byteLength : 'null');
      const st = await fs.stat(dir + '/big.bin');
      rec('required', 'core: stat gives type and size', !!st && st.type === 'file' && st.size === big.byteLength, JSON.stringify(st));
      rec('required', 'core: uniquePath counts up', (await fs.uniquePath(dir, 'q.txt')) === dir + '/q (2).txt');
      rec('required', 'core: a missing file reads as null, a missing folder lists as []',
        (await fs.read(dir + '/nope')) === null && (await fs.list(dir + '/nope')).length === 0);
    } finally {
      for (const p of [dir + '/sub/doc.txt', dir + '/sub', dir + '/q.txt', dir + '/x.txt', dir + '/big.bin']) await fs.remove(p).catch(() => {});
      for (const e of await raw().catch(() => [])) await call('POST', '/api/fs/delete?path=' + encodeURIComponent(dir + '/' + e.name)).catch(() => {});
      await call('POST', '/api/fs/delete?path=' + encodeURIComponent(dir)).catch(() => {});
    }
  });

  const failed = results.filter((r) => r.level === 'required' && !r.ok);
  return { ok: failed.length === 0, caps, results };
}

// Accounts (capability users.multi, docs/multiuser.md): two throw-away users must not see each other's files, a
// user must not reach an administrator's routes, signing out must end the session. Needs an administrator's name
// and password; creates and ERASES two accounts named conf-*. Node only (a page cannot read Set-Cookie).
export async function runUsersConformance({ base = '', fetchFn = fetch, admin = '', password = '' } = {}) {
  const results = [];
  const rec = (level, name, ok, detail = '') => results.push({ level, name, ok: !!ok, detail: String(detail || '') });
  const call = async (method, path, { body, cookie, headers = {} } = {}) => {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (body !== undefined && typeof body !== 'string') { h['content-type'] = 'application/json'; body = JSON.stringify(body); }
    const r = await fetchFn(base + path, { method, headers: h, body, cache: 'no-store', redirect: 'manual' });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    const set = (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map((c) => c.split(';')[0]).find((c) => /^(__Host-)?nucleo_user=./.test(c));
    return { status: r.status, text, json, cookie: set || '' };
  };
  const q = encodeURIComponent;
  const tag = Math.random().toString(36).slice(2, 7);
  const made = [];
  let adminCookie = '';
  try {
    const caps = (await call('GET', '/api/system/caps')).json;
    if (!caps || !(caps.caps || []).includes('users.multi')) { rec('warning', 'accounts', false, 'no users.multi on this device: skipped'); return { ok: true, results }; }
    const st = (await call('GET', '/api/auth/status')).json || {};
    rec('required', 'auth/status says accounts are on', st.multi === true && st.setup === false, JSON.stringify(st).slice(0, 120));
    const bad = await call('POST', '/api/auth/login', { body: { user: admin, password: password + '-wrong' } });
    rec('required', 'a wrong password is refused (401 bad_credentials)', bad.status === 401 && bad.json && bad.json.error === 'bad_credentials', bad.status + ' ' + bad.text.slice(0, 80));
    const ghost = await call('POST', '/api/auth/login', { body: { user: 'conf-nobody-' + tag, password: 'whatever 123' } });
    rec('required', 'an unknown name gets the same answer as a wrong password', ghost.status === bad.status && ghost.json && ghost.json.error === 'bad_credentials', ghost.status);
    const li = await call('POST', '/api/auth/login', { body: { user: admin, password } });
    adminCookie = li.cookie;
    rec('required', 'the administrator signs in (cookie set)', li.status === 200 && !!adminCookie, li.status + ' ' + li.text.slice(0, 80));
    if (!adminCookie) return { ok: false, results };
    const list = (await call('GET', '/api/users', { cookie: adminCookie })).json || {};
    if ((list.users || []).length + 2 > (list.max || 5)) { rec('warning', 'accounts', false, 'no room for two test accounts: isolation checks skipped'); return finish(); }
    const pw = 'Conf ' + tag + ' pass!';
    for (const who of ['a', 'b']) {
      const c = await call('POST', '/api/users/create', { cookie: adminCookie, body: { name: 'conf-' + who + '-' + tag, password: pw } });
      if (c.json && c.json.user) made.push(c.json.user.id);
      rec('required', 'the administrator creates an account', c.status === 200 && c.json && c.json.user && c.json.user.role === 'user', c.status + ' ' + c.text.slice(0, 80));
    }
    if (made.length < 2) return finish();
    const A = (await call('POST', '/api/auth/login', { body: { user: 'conf-a-' + tag, password: pw } })).cookie;
    const B = (await call('POST', '/api/auth/login', { body: { user: 'conf-b-' + tag, password: pw } })).cookie;
    rec('required', 'both accounts sign in', !!A && !!B);
    const me = (await call('GET', '/api/auth/status', { cookie: A })).json || {};
    rec('required', 'auth/status names the signed-in user', me.paired === true && me.user && me.user.id === made[0] && me.user.role === 'user', JSON.stringify(me.user || null));
    const dir = '/data/.conformance-users-' + tag;
    const file = dir + '/secret.txt';
    await call('POST', '/api/fs/mkdir?path=' + q(dir), { cookie: A });
    const w = await call('POST', '/api/fs/write?path=' + q(file), { cookie: A, body: 'only for A ' + tag });
    rec('required', 'a user writes in their own /data', w.status === 200, w.status);
    const ra = await call('GET', '/api/fs/read?path=' + q(file), { cookie: A });
    rec('required', 'and reads it back', ra.status === 200 && ra.text === 'only for A ' + tag, ra.status);
    const rb = await call('GET', '/api/fs/read?path=' + q(file), { cookie: B });
    rec('required', 'another user does not see it at the same path', rb.status === 404 && !rb.text.includes(tag), rb.status);
    const lb = await call('GET', '/api/fs/list?path=' + q('/data'), { cookie: B });
    rec('required', "another user's /data does not list it", !lb.text.includes('.conformance-users-' + tag), lb.status);
    const rad = await call('GET', '/api/fs/read?path=' + q(file), { cookie: adminCookie });
    rec('required', "the administrator does not see a user's files either", rad.status === 404 && !rad.text.includes(tag), rad.status);
    const anon = await call('GET', '/api/fs/list?path=' + q('/data'));
    rec('required', 'no session: the file API answers 401', anon.status === 401, anon.status);
    const forb = await call('GET', '/api/users', { cookie: A });
    rec('required', "a user cannot reach the administrator's routes (403)", forb.status === 403, forb.status);
    const cs = await call('POST', '/api/fs/mkdir?path=' + q(dir + '/x'), { cookie: A, headers: { origin: 'https://evil.example' } });
    rec('required', 'a POST from another site is refused (403 bad_origin)', cs.status === 403 && cs.json && cs.json.error === 'bad_origin', cs.status);
    await call('POST', '/api/fs/delete?path=' + q(file), { cookie: A });
    await call('POST', '/api/fs/delete?path=' + q(dir), { cookie: A });
    const out = await call('POST', '/api/auth/logout', { cookie: A });
    const after = await call('GET', '/api/fs/list?path=' + q('/data'), { cookie: A });
    rec('required', 'after sign-out the old cookie is refused', out.status === 200 && after.status === 401, out.status + ' / ' + after.status);
  } catch (e) {
    rec('required', 'accounts', false, 'threw: ' + (e && e.message || e));
  }
  return finish();

  async function finish() {
    for (const id of made) {
      const d = await call('POST', '/api/users/delete', { cookie: adminCookie, body: { id, data: 'erase', confirm_password: password } }).catch(() => null);
      rec('required', 'the test account is erased', d && d.status === 200, d ? d.status + ' ' + d.text.slice(0, 80) : 'no answer');
    }
    if (adminCookie) await call('POST', '/api/auth/logout', { cookie: adminCookie }).catch(() => {});
    return { ok: results.every((r) => r.level !== 'required' || r.ok), results };
  }
}

// ── command line ──
const isMain = typeof process !== 'undefined' && process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const args = process.argv.slice(2);
  const base = (args.find((a) => /^https?:\/\//.test(a)) || '').replace(/\/+$/, '');
  if (!base) { console.error('usage: node tests/conformance/conformance.mjs http://host:port [--cookie c] [--read-only] [--json]'); process.exit(2); }
  const ci = args.indexOf('--cookie');
  const { readFile } = await import('node:fs/promises');
  const vocab = JSON.parse(await readFile(VOCAB_URL, 'utf8')).caps;
  const out = await runConformance({ base, cookie: ci >= 0 ? args[ci + 1] : '', readOnly: args.includes('--read-only'), vocab });
  const ui = args.indexOf('--users-admin');
  if (ui >= 0) {
    const [admin, ...rest] = String(args[ui + 1] || '').split(':');
    const u = await runUsersConformance({ base, admin, password: rest.join(':') });
    out.results.push(...u.results);
    out.ok = out.ok && u.ok;
  }
  if (args.includes('--json')) console.log(JSON.stringify(out, null, 1));
  else {
    for (const r of out.results) console.log(`${r.ok ? 'ok  ' : r.level === 'required' ? 'FAIL' : 'warn'}  ${r.name}${r.detail && !r.ok ? '  — ' + r.detail : ''}`);
    console.log(out.ok ? '\nconformance: every required check passed' : '\nconformance: FAILED');
  }
  process.exit(out.ok ? 0 : 1);
}
