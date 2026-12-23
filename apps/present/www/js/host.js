/* SPDX-License-Identifier: AGPL-3.0-or-later */
// host.js — everything Present needs from the OS, in one place: strings, theme, settings, drafts, fonts and the
// Open/Save sheets. In NucleoOS that is the shell, through /nucleo-app.js (the app runs WITHOUT an origin: no browser
// storage, no /api, no downloads of its own). js/runtime-fallback.js stands in on a device whose web OS has no
// /nucleo-app.js; opened on its own, nucleo-app.js uses this browser.
//
// Where things live (docs/files.md):
//   kv               settings, the index of drafts, the font index (small JSON, 64 KB for the whole app)
//   files.app        drafts (deck-<id>.json) and fonts (font-<n>.<ext>) — /data/apps/present/files/ on the device
//   files.open/save  the person's presentations: the OS sheet, device storage or this computer; a handle for "Save"
(function () {
  'use strict';
  const N = window.NucleoApp;
  const FILES = !!(N.files && N.files.app);           // shells before NucleoApp.files: own input, kv-only drafts
  const KV_DRAFT_MAX = 40 * 1024;                      // without the app's folder a draft must fit in kv
  const KEEP = 12;                                     // drafts kept, newest first
  const enc = new TextEncoder(), dec = new TextDecoder();
  const DRAFT_ID = /^d[0-9a-z]{6,24}$/;
  const fileOf = (id) => 'deck-' + id + '.json';

  async function index() {
    const idx = await N.kv.get('decks', []);
    return Array.isArray(idx) ? idx.filter((d) => d && DRAFT_ID.test(d.id)) : [];
  }
  const fullError = () => Object.assign(new Error('full'), { code: 'full' });

  const decks = {
    // [{ id, title, updated, saved, file, bytes }] newest first. `saved`: the draft matches the file the person last saved.
    list: async () => (await index()).sort((a, b) => String(b.updated).localeCompare(String(a.updated))),
    async get(id) {
      if (!DRAFT_ID.test(id)) return null;
      try {
        const raw = FILES ? await readText(fileOf(id)) : JSON.stringify(await N.kv.get('deck.' + id, null));
        const d = raw ? JSON.parse(raw) : null;
        return d && Array.isArray(d.slides) ? d : null;
      } catch (e) { return null; }
    },
    // Throws err.code 'full' when the device has no room or (no app folder) the presentation is too big for kv.
    async put(deck, meta) {
      if (!DRAFT_ID.test(deck.id)) throw new Error('bad id');
      const json = JSON.stringify(deck);
      if (FILES) await writeBytes(fileOf(deck.id), enc.encode(json));
      else {
        if (json.length > KV_DRAFT_MAX) throw fullError();
        await N.kv.set('deck.' + deck.id, deck);
      }
      const idx = (await index()).filter((d) => d.id !== deck.id);
      idx.unshift({ id: deck.id, title: String(deck.title || '').slice(0, 80), updated: new Date().toISOString(),
        saved: !!(meta && meta.saved), file: (meta && meta.file) || '', bytes: json.length });
      const keep = idx.slice(0, KEEP), drop = idx.slice(KEEP);
      await N.kv.set('decks', keep);
      for (const d of drop) await decks.remove(d.id, true);
    },
    async mark(id, meta) {
      const idx = await index();
      const d = idx.find((x) => x.id === id);
      if (!d) return;
      Object.assign(d, meta);
      await N.kv.set('decks', idx);
    },
    async remove(id, indexDone) {
      if (!DRAFT_ID.test(id)) return;
      try { if (FILES) await N.files.app.remove(fileOf(id)); else await N.kv.remove('deck.' + id); } catch (e) { /* already gone */ }
      if (!indexDone) await N.kv.set('decks', (await index()).filter((d) => d.id !== id));
    },
  };

  async function readText(name) {
    const b = await N.files.app.read(name);
    return b == null ? null : dec.decode(b);
  }
  // A full folder drops the oldest drafts one at a time before it gives up.
  async function writeBytes(name, bytes) {
    for (let tries = 0; ; tries++) {
      try { await N.files.app.write(name, bytes); return; }
      catch (e) {
        const full = /space|too-many|too-large/.test(String(e && e.message));
        const idx = await index();
        const old = idx.filter((d) => fileOf(d.id) !== name).sort((a, b) => String(a.updated).localeCompare(String(b.updated)))[0];
        if (!full || !old || tries > 6) throw Object.assign(new Error('full'), { code: full ? 'full' : 'storage' });
        await decks.remove(old.id);
      }
    }
  }

  const FONT_EXT = /\.(ttf|otf|woff2?)$/i;
  const fonts = {
    async list() {
      if (!FILES) return [];
      const idx = await N.kv.get('fonts', []);
      const out = [];
      for (const f of Array.isArray(idx) ? idx : []) {
        try { const b = await N.files.app.read(f.file); if (b) out.push({ name: f.name, data: b }); } catch (e) { /* skipped */ }
      }
      return out;
    },
    async add(name, fileName, bytes) {
      if (!FILES) return false;
      const ext = (FONT_EXT.exec(fileName) || [])[1];
      if (!ext) return false;
      const idx = (await N.kv.get('fonts', [])).filter((f) => f.name !== name);
      let n = 1;
      while (idx.some((f) => f.file === 'font-' + n + '.' + ext.toLowerCase())) n++;
      const file = 'font-' + n + '.' + ext.toLowerCase();
      await N.files.app.write(file, bytes);
      idx.push({ name, file });
      await N.kv.set('fonts', idx);
      return true;
    },
    async remove(name) {
      const idx = await N.kv.get('fonts', []);
      const f = idx.find((x) => x.name === name);
      if (f) { try { await N.files.app.remove(f.file); } catch (e) { /* gone */ } }
      await N.kv.set('fonts', idx.filter((x) => x.name !== name));
    },
  };

  // A file input for shells without NucleoApp.files (they open store apps in a frame that may still use one).
  function pickHere(types) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = types.map((x) => '.' + x).join(',');
      input.style.display = 'none';
      input.addEventListener('change', async () => {
        const f = input.files && input.files[0];
        input.remove();
        resolve(f ? [{ name: f.name, data: await f.arrayBuffer(), where: 'local' }] : null);
      });
      input.addEventListener('cancel', () => { input.remove(); resolve(null); });
      document.body.appendChild(input);
      input.click();
    });
  }
  const unsupported = () => Object.assign(new Error('unsupported'), { code: 'unsupported' });

  const files = {
    // → [{ name, data, where, handle? }] | null (cancelled)
    open: (types) => (N.files ? N.files.open({ types, multiple: false }) : pickHere(types)),
    // → { name, where, handle? } | null. Throws err.code 'unsupported' when this shell cannot save that type.
    async save(name, bytes, handle) {
      if (N.files) {
        try { return await N.files.save(name, bytes, handle ? { handle } : undefined); }
        catch (e) {
          if (/bad name|unsupported|denied/.test(String(e && e.message))) throw unsupported();
          throw e;
        }
      }
      const r = await N.call('file.save', { name, data: bytes });
      if (r && r.ok) return { name, where: r.where || 'download' };
      const err = new Error((r && r.error) || 'unsupported');
      err.code = /bad name|unsupported|denied/.test(err.message) ? 'unsupported' : 'failed';
      throw err;
    },
    launched: () => (N.files && N.files.launched ? N.files.launched().catch(() => null) : Promise.resolve(null)),
    // Files dropped on the window from File Commander (core 5): fn([{ name, data, where, handle }]). false when the
    // OS cannot (older, or opened on its own); files from the computer still arrive as a plain drop event.
    onDrop: (types, fn) => (N.files && N.files.onDrop ? N.files.onDrop(types, fn).catch(() => false) : Promise.resolve(false)),
  };

  window.PresentHost = {
    ready: N.ready,
    t: (k, v) => N.t(k, v),
    onLang: (fn) => N.onLang(fn),
    onTheme: (fn) => N.onTheme(fn),
    get lang() { return N.lang; },
    get theme() { return N.theme || null; },
    hasAppFolder: FILES,
    settings: {
      load: async () => { const s = await N.kv.get('settings', {}); return s && typeof s === 'object' ? s : {}; },
      save: (s) => N.kv.set('settings', s),
    },
    last: {
      get: () => N.kv.get('last', ''),
      set: (id) => N.kv.set('last', id),
    },
    decks, fonts, files,
    newId: () => 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
  };
})();
