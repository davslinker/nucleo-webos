/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The PDF Editor (apps/pdf-editor) in a node:vm context: its real index.html parsed into a small DOM, its
// real host.js and app.js, and fakes for what a browser and the OS give it: pdf.js (documents described by
// name, with real viewport rotation maths), the PDF writer, the image tools, a Worker, IntersectionObserver,
// timers that only move when the test says so, and NucleoApp (strings from the app's own catalogs, kv in
// memory, the Open/Save sheets answered by the test). Enough DOM for this app, nothing more.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const APP = path.join(REPO, 'apps', 'pdf-editor', 'www');
export const LANGS = ['it', 'en', 'es', 'fr', 'de', 'zh'];
export const catalog = (lang) => JSON.parse(fs.readFileSync(path.join(APP, `i18n.${lang}.json`), 'utf8'));
const tick0 = () => new Promise((r) => setImmediate(r));

// ── a small DOM ──────────────────────────────────────────────────────────────────────────────────────
const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr', 'source', 'use', 'path', 'rect', 'circle']);

class Text { constructor(data) { this.nodeType = 3; this.data = String(data); this.parentNode = null; } get textContent() { return this.data; } remove() { if (this.parentNode) this.parentNode.removeChild(this); } }

class ClassList {
  constructor(el) { this.el = el; }
  _get() { return (this.el.getAttribute('class') || '').split(/\s+/).filter(Boolean); }
  _set(a) { this.el.setAttribute('class', a.join(' ')); }
  add(...c) { const a = this._get(); for (const x of c) if (!a.includes(x)) a.push(x); this._set(a); }
  remove(...c) { this._set(this._get().filter((x) => !c.includes(x))); }
  contains(c) { return this._get().includes(c); }
  toggle(c, force) { const on = force === undefined ? !this.contains(c) : !!force; if (on) this.add(c); else this.remove(c); return on; }
}

function parseSelector(sel) {
  return sel.split(',').map((g) => g.trim().split(/\s+/).map((part) => {
    const c = { tag: null, id: null, cls: [], attrs: [] };
    const re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
    let m;
    while ((m = re.exec(part))) {
      if (m[1]) c.tag = m[1].toLowerCase();
      else if (m[2]) c.id = m[2];
      else if (m[3]) c.cls.push(m[3]);
      else c.attrs.push([m[4], m[5] ?? m[6] ?? m[7] ?? null]);
    }
    return c;
  }));
}
function matchCompound(el, c) {
  if (!(el instanceof El)) return false;
  if (c.tag && el.localName !== c.tag) return false;
  if (c.id && el.getAttribute('id') !== c.id) return false;
  for (const k of c.cls) if (!el.classList.contains(k)) return false;
  for (const [a, v] of c.attrs) { if (!el.hasAttribute(a)) return false; if (v !== null && el.getAttribute(a) !== v) return false; }
  return true;
}
function matches(el, sel) {
  return parseSelector(sel).some((chain) => {
    if (!matchCompound(el, chain[chain.length - 1])) return false;
    let k = chain.length - 2, p = el.parentNode;
    while (k >= 0 && p) { if (matchCompound(p, chain[k])) k--; p = p.parentNode; }
    return k < 0;
  });
}

export class El {
  constructor(doc, tag) {
    this.ownerDocument = doc; this.localName = tag.toLowerCase(); this.tagName = tag.toUpperCase(); this.nodeType = 1;
    this.childNodes = []; this.parentNode = null; this.attrs = new Map(); this.style = {}; this.listeners = {};
    this.classList = new ClassList(this); this.scrollTop = 0; this.scrollLeft = 0; this.tabIndex = -1;
    const self = this;
    const camel = (s) => s.replace(/-([a-z])/g, (_, x) => x.toUpperCase());
    const dash = (s) => 'data-' + s.replace(/[A-Z]/g, (x) => '-' + x.toLowerCase());
    this.dataset = new Proxy({}, {
      get: (_, k) => (typeof k === 'string' ? self.getAttribute(dash(k)) ?? undefined : undefined),
      set: (_, k, v) => { self.setAttribute(dash(k), String(v)); return true; },
      ownKeys: () => [...self.attrs.keys()].filter((a) => a.startsWith('data-')).map((a) => camel(a.slice(5))),
      getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
    });
    if (this.localName === 'canvas') { this.width = 300; this.height = 150; }
  }
  // attributes
  getAttribute(a) { return this.attrs.has(a) ? this.attrs.get(a) : null; }
  setAttribute(a, v) { this.attrs.set(a, String(v)); if (a === 'value' && this._value === undefined) { /* the property follows until set */ } }
  removeAttribute(a) { this.attrs.delete(a); }
  hasAttribute(a) { return this.attrs.has(a); }
  toggleAttribute(a, f) { const on = f === undefined ? !this.hasAttribute(a) : !!f; if (on) this.setAttribute(a, ''); else this.removeAttribute(a); return on; }
  get id() { return this.getAttribute('id') || ''; } set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') || ''; } set className(v) { this.setAttribute('class', v); }
  get hidden() { return this.hasAttribute('hidden'); } set hidden(v) { this.toggleAttribute('hidden', !!v); }
  get disabled() { return this.hasAttribute('disabled'); } set disabled(v) { this.toggleAttribute('disabled', !!v); }
  get open() { return this.hasAttribute('open'); }
  get title() { return this.getAttribute('title') || ''; } set title(v) { this.setAttribute('title', v); }
  get alt() { return this.getAttribute('alt') || ''; } set alt(v) { this.setAttribute('alt', v); }
  get src() { return this.getAttribute('src') || ''; } set src(v) { this.setAttribute('src', v); }
  get href() { return this.getAttribute('href') || ''; } set href(v) { this.setAttribute('href', v); }
  get type() { return this.getAttribute('type') || (this.localName === 'button' ? 'submit' : this.localName === 'input' ? 'text' : ''); } set type(v) { this.setAttribute('type', v); }
  get draggable() { return this.getAttribute('draggable') === 'true'; } set draggable(v) { this.setAttribute('draggable', String(!!v)); }
  get checked() { return this._checked ?? this.hasAttribute('checked'); } set checked(v) { this._checked = !!v; }
  get value() {
    if (this.localName === 'select') {
      const opts = this.querySelectorAll('option');
      const sel = opts.find((o) => o.value === this._value) || opts[0];
      return sel ? sel.value : '';
    }
    if (this.localName === 'option') return this.getAttribute('value') ?? this.textContent;
    return this._value ?? this.getAttribute('value') ?? '';
  }
  set value(v) { this._value = String(v); }
  get files() { return this._files || []; }
  // tree
  get children() { return this.childNodes.filter((n) => n instanceof El); }
  get firstChild() { return this.childNodes[0] || null; }
  get nextElementSibling() { const s = this.parentNode ? this.parentNode.children : []; return s[s.indexOf(this) + 1] || null; }
  get previousElementSibling() { const s = this.parentNode ? this.parentNode.children : []; const i = s.indexOf(this); return i > 0 ? s[i - 1] : null; }
  get isConnected() { let p = this; while (p.parentNode) p = p.parentNode; return p === this.ownerDocument.documentElement; }
  _adopt(n) { if (typeof n === 'string') n = new Text(n); if (n.parentNode) n.parentNode.removeChild(n); n.parentNode = this; return n; }
  appendChild(n) { n = this._adopt(n); this.childNodes.push(n); return n; }
  append(...ns) { for (const n of ns) this.appendChild(n); }
  prepend(...ns) { for (const n of ns.reverse()) { const x = this._adopt(n); this.childNodes.unshift(x); } }
  insertBefore(n, ref) { n = this._adopt(n); const i = ref ? this.childNodes.indexOf(ref) : -1; if (i < 0) this.childNodes.push(n); else this.childNodes.splice(i, 0, n); return n; }
  removeChild(n) { const i = this.childNodes.indexOf(n); if (i >= 0) this.childNodes.splice(i, 1); n.parentNode = null; return n; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceWith(n) { const p = this.parentNode; if (!p) return; p.insertBefore(n, this); p.removeChild(this); }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) { for (const n of this.childNodes) n.parentNode = null; this.childNodes = []; if (v !== '' && v != null) this.appendChild(new Text(v)); }
  get innerHTML() { return this._html || ''; } set innerHTML(v) { this.textContent = ''; this._html = String(v); }
  // selectors
  _all() { const out = []; const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } }; walk(this); return out; }
  querySelectorAll(sel) { return this._all().filter((e) => matches(e, sel)); }
  querySelector(sel) { return this._all().find((e) => matches(e, sel)) || null; }
  matches(sel) { return matches(this, sel); }
  closest(sel) { let p = this; while (p instanceof El) { if (matches(p, sel)) return p; p = p.parentNode; } return null; }
  // layout: pages stack vertically, 12 px apart; sizes come from style.width/height
  get offsetTop() { const s = this.parentNode ? this.parentNode.children : []; let y = 0; for (const x of s) { if (x === this) break; y += (parseFloat(x.style.height) || 0) + 12; } return y; }
  get offsetWidth() { return parseFloat(this.style.width) || this._w || 100; }
  get clientWidth() { return this._cw ?? 1000; }
  get clientHeight() { return this._ch ?? 800; }
  get scrollWidth() { return 1000; }
  get scrollHeight() { return this.children.reduce((t, c) => t + (parseFloat(c.style.height) || 0) + 12, 0) || 800; }
  getBoundingClientRect() { return this._rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  setPointerCapture() {} releasePointerCapture() {} scrollIntoView() {} select() {}
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  // events
  addEventListener(type, fn, opts) { (this.listeners[type] = this.listeners[type] || []).push({ fn, once: !!(opts && opts.once) }); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((l) => l.fn !== fn); }
  dispatchEvent(ev) { return this.ownerDocument._dispatch(this, ev); }
  click() { this.dispatchEvent(makeEvent('click', { button: 0 })); }
  // element kinds
  getContext() { return fakeContext(this); }
  toBlob(cb, type) { this.ownerDocument._win.__blobs++; setImmediate(() => cb(new Blob(['png'], { type: type || 'image/png' }))); }
  toDataURL() { return 'data:image/png;base64,AAAA'; }
  decode() { return Promise.resolve(); }
  get naturalWidth() { return 100; } get naturalHeight() { return 40; }
  showModal() { if (this.open) throw new Error('InvalidStateError: already open'); this.returnValue = ''; this.setAttribute('open', ''); }
  close(v) { if (!this.open) return; if (v !== undefined) this.returnValue = String(v); this.removeAttribute('open'); if (this.onclose) this.onclose(); this.dispatchEvent(makeEvent('close', { bubbles: false })); }
  requestSubmit(submitter) {
    const ev = makeEvent('submit', { submitter: submitter || null });
    this.dispatchEvent(ev);
    if (ev.defaultPrevented || this.getAttribute('method') !== 'dialog') return;
    const dlg = this.closest('dialog');
    if (dlg) dlg.close(submitter ? submitter.value : '');
  }
}

export function makeEvent(type, o = {}) {
  const ev = { type, bubbles: o.bubbles !== false, defaultPrevented: false, _stop: false, target: null, currentTarget: null,
    key: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, button: 0, pointerType: 'mouse', pointerId: 1, clientX: 0, clientY: 0,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this._stop = true; }, ...o };
  return ev;
}

function fakeContext(cv) {
  const calls = [];
  return new Proxy({ canvas: cv, calls, measureText: (s) => ({ width: String(s).length * 10 }), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }) },
    { get: (o, k) => (k in o ? o[k] : (...a) => { calls.push([k, ...a]); }), set: (o, k, v) => { o[k] = v; return true; } });
}

class Doc {
  constructor(win) {
    this._win = win;
    this.documentElement = new El(this, 'html');
    this.head = new El(this, 'head'); this.body = new El(this, 'body');
    this.documentElement.append(this.head, this.body);
    this.listeners = {}; this.activeElement = this.body; this._title = ''; this.readyState = 'complete';
  }
  get title() { return this._title; } set title(v) { this._title = String(v); }
  createElement(tag) { return new El(this, tag); }
  getElementById(id) { return this.documentElement.querySelector('#' + id); }
  querySelector(s) { return this.documentElement.querySelector(s); }
  querySelectorAll(s) { return this.documentElement.querySelectorAll(s); }
  addEventListener(type, fn, opts) { (this.listeners[type] = this.listeners[type] || []).push({ fn, once: !!(opts && opts.once) }); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((l) => l.fn !== fn); }
  _fire(holder, ev) {
    const ls = (holder.listeners[ev.type] || []).slice();
    for (const l of ls) { if (l.once) holder.removeEventListener(ev.type, l.fn); ev.currentTarget = holder; l.fn.call(holder, ev); }
    if (ev.type === 'click' && typeof holder.onclick === 'function') { ev.currentTarget = holder; holder.onclick(ev); }
  }
  _dispatch(target, ev) {
    ev.target = target;
    const path = [];
    for (let p = target; p instanceof El; p = p.parentNode) path.push(p);
    if (target.isConnected) path.push(this, this._win);
    for (const node of ev.bubbles ? path : [target]) { this._fire(node, ev); if (ev._stop) break; }
    // the browser's default actions this app meets
    if (!ev.defaultPrevented) {
      if (ev.type === 'click' && target.localName === 'button' && target.type === 'submit' && !target.disabled) {
        const form = target.closest('form'); if (form) form.requestSubmit(target);
      }
      // implicit submission: Enter in a text field presses the form's FIRST submit button
      if (ev.type === 'keydown' && ev.key === 'Enter' && target.localName === 'input' && /^(text|password|search)$/.test(target.type)) {
        const form = target.closest('form');
        const first = form && form.querySelectorAll('button').find((b) => b.type === 'submit');
        if (first && !first.disabled) form.requestSubmit(first);
      }
    }
    return !ev.defaultPrevented;
  }
}

function parseHTML(html, doc, into) {
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  const stack = [into];
  let m;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) { top.appendChild(new Text(m[5].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))); continue; }
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) { for (let i = stack.length - 1; i > 0; i--) if (stack[i].localName === tag) { stack.length = i; break; } continue; }
    if (tag === 'script') { const end = html.indexOf('</script>', re.lastIndex); re.lastIndex = end < 0 ? html.length : end + 9; continue; }
    const el = new El(doc, tag);
    for (const a of (m[3] || '').matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) el.setAttribute(a[1], (a[2] ?? a[3] ?? a[4] ?? '').replace(/&amp;/g, '&'));
    top.appendChild(el);
    if (!(m[4] || VOID.has(tag))) stack.push(el);
  }
}

// The app's page as written: the text of its body, for the "no hard-coded strings" check.
export function parsePage() {
  const doc = new Doc({});
  parseHTML(bodyOf(fs.readFileSync(path.join(APP, 'index.html'), 'utf8')), doc, doc.body);
  return doc;
}
function bodyOf(html) { return html.slice(html.indexOf('<body>') + 6, html.lastIndexOf('</body>')); }

// ── fake pdf.js ──────────────────────────────────────────────────────────────────────────────────────
// pdf.js PageViewport, as it is: the page's viewBox turned by `rotation` and scaled.
function viewport(view, scale, rotation) {
  const cx = (view[2] + view[0]) / 2, cy = (view[3] + view[1]) / 2;
  let r = ((rotation % 360) + 360) % 360, a, b, c, d;
  if (r === 90) { a = 0; b = 1; c = 1; d = 0; } else if (r === 180) { a = -1; b = 0; c = 0; d = 1; } else if (r === 270) { a = 0; b = -1; c = -1; d = 0; } else { a = 1; b = 0; c = 0; d = -1; }
  let ox, oy, w, h;
  if (a === 0) { ox = Math.abs(cy - view[1]) * scale; oy = Math.abs(cx - view[0]) * scale; w = (view[3] - view[1]) * scale; h = (view[2] - view[0]) * scale; }
  else { ox = Math.abs(cx - view[0]) * scale; oy = Math.abs(cy - view[1]) * scale; w = (view[2] - view[0]) * scale; h = (view[3] - view[1]) * scale; }
  const tf = [a * scale, b * scale, c * scale, d * scale, ox - a * scale * cx - c * scale * cy, oy - b * scale * cx - d * scale * cy];
  return {
    width: w, height: h, scale, rotation: r, transform: tf,
    convertToPdfPoint(x, y) { const det = tf[0] * tf[3] - tf[1] * tf[2]; return [((x - tf[4]) * tf[3] - (y - tf[5]) * tf[2]) / det, (-(x - tf[4]) * tf[1] + (y - tf[5]) * tf[0]) / det]; },
  };
}
const transform = (m1, m2) => [m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1], m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3], m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5]];

function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

// A PDF for the fakes is "%PDF-1.7 <name>": its behaviour is DOCS[name].
export const pdfBytes = (name) => new TextEncoder().encode('%PDF-1.7 ' + name + '\n%%EOF\n');
const nameOf = (bytes) => /%PDF-\S+ (\S+)/.exec(String.fromCharCode(...bytes.subarray(0, 80)))[1];

// ── the editor ───────────────────────────────────────────────────────────────────────────────────────
export async function loadEditor({ lang = 'en', docs = {}, hostFiles = true, workerReady = true } = {}) {
  const h = {
    docs, tasks: [], destroyed: [], workers: [], observers: [], timers: [], now: 0, rafs: [],
    created: [], revoked: [], printed: 0, opens: [], saves: [], saveAnswers: [], openAnswers: [], puts: [],
    writer: [], toasts: [], logs: [], held: [], textHolds: [],
  };
  const win = { __blobs: 0 };
  const doc = new Doc(win);
  win.listeners = {};
  win.addEventListener = (t, fn, o) => doc.addEventListener.call(win, t, fn, o);
  win.removeEventListener = (t, fn) => doc.removeEventListener.call(win, t, fn);
  parseHTML(bodyOf(fs.readFileSync(path.join(APP, 'index.html'), 'utf8')), doc, doc.body);
  const $ = (id) => doc.getElementById(id);
  $('viewer')._cw = 1000; $('viewer')._ch = 800;

  // strings: the app's catalogs, English under the language (what app.i18n merges)
  const strings = Object.assign({}, catalog('en'), lang === 'en' ? {} : catalog(lang));
  const LOC = { it: 'it-IT', en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', zh: 'zh-CN' };
  const t = (k, vars) => {
    let v = Object.prototype.hasOwnProperty.call(strings, k) ? strings[k] : k;
    if (v && typeof v === 'object') { const n = vars && (vars.count ?? vars.n); const c = new Intl.PluralRules(LOC[lang]).select(Number(n)); v = v[c] ?? v.other; }
    return vars ? String(v).replace(/\{(\w+)\}/g, (m, x) => (x in vars ? String(vars[x]) : m)) : String(v);
  };
  const apply = (root) => {
    for (const el of (root || doc.documentElement).querySelectorAll('[data-i18n],[data-i18n-attr]')) {
      const k = el.getAttribute('data-i18n');
      if (k) el.textContent = t(k);
      const at = el.getAttribute('data-i18n-attr');
      if (at) for (const pair of at.split(';')) { const [n, kk] = pair.split(':').map((s) => s.trim()); if (n && kk) el.setAttribute(n, t(kk)); }
    }
    doc.documentElement.setAttribute('lang', lang);
  };
  const kv = new Map();
  const appFiles = new Map();
  const NucleoApp = {
    ready: Promise.resolve().then(() => { apply(); return { lang }; }),
    t, apply, lang, onLang() {}, onTheme() {},
    kv: {
      get: async (k, fb) => (kv.has(k) ? JSON.parse(kv.get(k)) : fb === undefined ? null : fb),
      set: async (k, v) => { kv.set(k, JSON.stringify(v)); },
      remove: async (k) => { kv.delete(k); },
      all: async () => Object.fromEntries([...kv].map(([k, v]) => [k, JSON.parse(v)])),
    },
    caps: { has: async () => false },
    call: async () => ({ ok: false, error: 'unknown' }),
  };
  if (hostFiles) NucleoApp.files = {
    // the test queues what the Open sheet answers: an array of {name, data}, null (cancelled) or an Error
    async open(opts) { h.opens.push(opts); const a = h.openAnswers.length ? h.openAnswers.shift() : null; if (a instanceof Error) throw a; if (a && a.then) return a; return a; },
    async save(name, data, opts) { h.saves.push({ name, data, handle: opts && opts.handle }); const a = h.saveAnswers.length ? h.saveAnswers.shift() : { name, where: 'device', handle: 'h1' }; if (a instanceof Error) throw a; return a && a.then ? a : a; },
    async launched() { return null; },
    app: {
      read: async (n) => appFiles.get(n) || null,
      write: async (n, d) => { appFiles.set(n, d); h.puts.push(n); },
      list: async () => [...appFiles].map(([name, d]) => ({ name, size: d.length })),
      remove: async (n) => { appFiles.delete(n); },
    },
  };

  const pdfjsLib = {
    AnnotationMode: { ENABLE_FORMS: 2, ENABLE_STORAGE: 3 },
    Util: { transform },
    PDFWorker: { create: ({ port }) => ({ port }) },
    getDocument(params) {
      const name = nameOf(params.data);
      const spec = docs[name] || {};
      const d = deferred();
      const task = { name, params, promise: d.promise, onPassword: null, done: false,
        destroy() { if (task.done) return; task.done = true; d.reject(Object.assign(new Error('Worker was destroyed during onPassword callback'), { name: 'AbortException' })); } };
      d.promise.catch(() => {});
      h.tasks.push(task);
      const finish = () => {
        if (task.done) return;
        task.done = true;
        if (spec.broken) { d.reject(Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' })); return; }
        d.resolve(makePdf(name, spec));
      };
      const start = () => {
        if (spec.password) {
          const askPw = (reason) => task.onPassword((pw) => setImmediate(() => (pw === spec.password ? finish() : askPw(2))), reason);
          askPw(1);
        } else finish();
      };
      // `holdFirst`: the first load of this file waits for the test (a slow parse); later ones do not
      if (spec.holdFirst && !h.tasks.some((x) => x !== task && x.name === name)) h.held.push(start);
      else setImmediate(start);
      return task;
    },
  };
  function makePdf(name, spec) {
    const pages = (spec.pages || [[612, 792]]).map(([w, hh, rot], i) => ({
      rotate: rot || 0, ref: spec.noRefs ? null : { num: 10 + i, gen: 0 }, view: [0, 0, w, hh], n: i + 1,
      getViewport: ({ scale, rotation }) => viewport([0, 0, w, hh], scale, rotation),
      render(o) {
        const r = deferred(); r.promise.catch(() => {});
        const job = { cancelled: false, promise: r.promise, cancel() { job.cancelled = true; r.reject(Object.assign(new Error('cancelled'), { name: 'RenderingCancelledException' })); } };
        setImmediate(() => { if (job.cancelled) return; if (o.intent === 'print' && spec.printFail === i + 1) r.reject(new Error('print render failed')); else r.resolve(); });
        return job;
      },
      getTextContent() {
        const items = (spec.text && spec.text[i]) || [];
        const out = { items: items.map((str, k) => ({ str, transform: [12, 0, 0, 12, 72, 700 - k * 20], width: str.length * 6 })) };
        if (spec.slowText) { const g = deferred(); h.textHolds.push(() => g.resolve(out)); return g.promise; }
        return Promise.resolve(out);
      },
    }));
    const pdf = { name, numPages: pages.length, destroyed: false,
      async getPage(n) { if (spec.badPage === n) throw new Error('Bad page ' + n); return pages[n - 1]; },
      destroy() { pdf.destroyed = true; h.destroyed.push(name); } };
    return pdf;
  }
  const PdfWriter = {
    async inspect(bytes) { const s = docs[nameOf(bytes)] || {}; return s.encrypted ? { ok: false, code: 'encrypted' } : { ok: true }; },
    async pages(bytes) { const s = docs[nameOf(bytes)] || {}; if (s.writerBlind) throw new Error('no page tree'); return (s.pages || [[612, 792]]).map((_, i) => ({ num: 10 + i, gen: 0 })); },
    async stamp(bytes, spec) { h.writer.push({ op: 'stamp', file: nameOf(bytes), spec }); return new Uint8Array([1, 2, 3]); },
    async build(srcs, spec) {
      for (const b of srcs) if ((docs[nameOf(b)] || {}).encrypted) throw Object.assign(new Error('encrypted'), { code: 'encrypted' });
      h.writer.push({ op: 'build', files: srcs.map(nameOf), spec }); return new Uint8Array([4, 5, 6]);
    },
  };
  class Pad {
    constructor() { this.strokes = []; this.onchange = null; }
    resize() {} draw() {} clear() { this.strokes = []; if (this.onchange) this.onchange(); }
    empty() { return !this.strokes.length; } export() { const c = doc.createElement('canvas'); c.width = 200; c.height = 80; return c; }
  }
  const ImageTools = {
    Pad, FONTS: {},
    text: (s) => { const c = doc.createElement('canvas'); c.width = 20 * s.length; c.height = 40; return c; },
    encode: (c) => ({ url: 'data:image/png;base64,AAAA', width: c.width, height: c.height }),
    trim: (c) => c, pixels: async () => ({ width: 2, height: 2, rgba: new Uint8ClampedArray(16) }),
    load: async () => doc.createElement('canvas'), hasTransparency: () => false, sample: () => [255, 255, 255],
    removeBackground: (c) => c, recolor: (c) => c, erase: (c) => c, despeckle() {}, rotate90: (c) => c,
  };
  class Worker {
    constructor(url) { this.url = url; this.ls = {}; h.workers.push(this); }
    addEventListener(t, fn, o) { (this.ls[t] = this.ls[t] || []).push({ fn, once: o && o.once }); }
    removeEventListener() {} postMessage() {} terminate() {}
    emit(t, data) { const ls = this.ls[t] || []; this.ls[t] = ls.filter((l) => !l.once); for (const l of ls) l.fn({ data }); }
  }
  class IntersectionObserver {
    constructor(cb, opts) { this.cb = cb; this.opts = opts; this.els = new Set(); this.live = true; h.observers.push(this); }
    observe(el) { this.els.add(el); } unobserve(el) { this.els.delete(el); } disconnect() { this.live = false; this.els.clear(); }
  }
  const URLx = { createObjectURL: (b) => { const u = 'blob:fake/' + (h.created.length + 1); h.created.push(u); return u; }, revokeObjectURL: (u) => { h.revoked.push(u); } };

  Object.assign(win, {
    document: doc, navigator: { language: lang, userAgent: 'node' }, devicePixelRatio: 1, innerWidth: 1280, innerHeight: 900,
    parent: { postMessage() {} }, NucleoApp, pdfjsLib, PdfWriter, ImageTools, Worker, IntersectionObserver, URL: URLx,
    PDFJS_WORKER_SRC: '/* worker */', Element: El, Blob, File, TextEncoder, Intl,
    Image: function Image() { return doc.createElement('img'); },
    setTimeout: (fn, ms) => { const id = h.timers.length + 1; h.timers.push({ id, fn, at: h.now + (ms || 0), done: false }); return id; },
    clearTimeout: (id) => { const x = h.timers.find((y) => y.id === id); if (x) x.done = true; },
    requestAnimationFrame: (fn) => { h.rafs.push(fn); return h.rafs.length; }, cancelAnimationFrame() {},
    print: () => { h.printed++; },
    console: { log() {}, info: (...a) => h.logs.push(a.join(' ')), warn() {}, error: (...a) => h.logs.push('error: ' + a.map(String).join(' ')) },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'), btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    queueMicrotask, structuredClone,
  });
  win.window = win; win.self = win; win.globalThis = win;
  win.__harness = h;
  vm.createContext(win);
  for (const f of ['js/host.js', 'js/app.js']) vm.runInContext(fs.readFileSync(path.join(APP, f), 'utf8'), win, { filename: f });

  // ── driving it ──
  const toastText = () => ($('toast').hidden ? '' : $('toastText').textContent);
  const ed = {
    h, win, doc, $, t, strings,
    async settle(n = 12) {
      for (let i = 0; i < n; i++) {
        await tick0();
        const r = h.rafs.splice(0); for (const fn of r) fn(0);
        // 0 ms timers (none of the app's are 0 ms, but be exact) run as time 0 passes
      }
    },
    // move time forward: due timers run
    async tick(ms) {
      h.now += ms;
      for (;;) {
        const due = h.timers.filter((x) => !x.done && x.at <= h.now).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        due.done = true; due.fn();
        await ed.settle(2);
      }
      await ed.settle();
    },
    key(key, o = {}, target) {
      const el = target || doc.activeElement || doc.body;
      const ev = makeEvent('keydown', { key, ctrlKey: !!o.ctrl, metaKey: !!o.meta, shiftKey: !!o.shift, altKey: !!o.alt });
      el.dispatchEvent(ev);
      return ev;
    },
    click(id) { const el = typeof id === 'string' ? $(id) : id; el.click(); },
    // what the observers see: every page element (or the given ones) entering or leaving the viewer
    intersect(els, on = true) {
      for (const io of h.observers.filter((o) => o.live)) {
        const list = [...io.els].filter((el) => !els || els.includes(el));
        if (list.length) io.cb(list.map((target) => ({ target, isIntersecting: on })));
      }
    },
    pages: () => $('pages').children,
    toast: toastText,
    async open(name, { via = 'sheet' } = {}) {
      const file = new File([pdfBytes(name)], name + '.pdf', { type: 'application/pdf' });
      if (via === 'sheet') { h.openAnswers.push([{ name: file.name, data: await file.arrayBuffer() }]); $('btnOpen').click(); }
      else if (via === 'drop') { $('viewer').dispatchEvent(makeEvent('drop', { dataTransfer: { files: [file], types: ['Files'] } })); }
      await ed.settle(20);
    },
    async insert(...names) {
      h.openAnswers.push(await Promise.all(names.map(async (n) => ({ name: n + '.pdf', data: await new File([pdfBytes(n)], n + '.pdf').arrayBuffer() }))));
      $('pgInsert').click();
      await ed.settle(20);
    },
  };
  await ed.settle(20);
  if (workerReady) h.workers[0].emit('message', { targetName: 'main', action: 'ready' });   // what pdf.js's worker posts first
  await ed.settle();
  return ed;
}
