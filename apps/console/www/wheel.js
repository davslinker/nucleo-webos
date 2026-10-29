/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Arcade-frontend arc wheel for the browser - the twin of Core's ui/wheel.c.
//
// Same geometry constants (arc radius/step, 0.26 easing), same shared asset store
// (/roms/_wheel), same display font and sfx files as the device's own Giochi
// screen. That is the whole point: the web library and the native wheel are one
// product seen from two places, not two apps that happen to list the same ROMs.
//
// DOM + transforms, never canvas and never a full list: only 2*radius+1 nodes
// exist and each frame moves them with translate/scale (compositor work, no
// layout, no repaint). The grid this replaces put all ~2100 cards in the DOM at
// once - that, not the images, is what made the phone crawl.
'use strict';

// ---- shared asset store ----------------------------------------------------
// Everything the native wheel draws already lives on the device's SD and is
// already served by the existing fs API: logos, themed backdrops, console
// renders, mascots, game snaps, the display font, the UI sfx. No new endpoint,
// no second copy of any art. Percent-encode each SEGMENT and keep the literal
// "/" - same rule (and same reason) as index.html's fs().
// `v` is the file's own mtime, handed over by /api/library. With it the server
// answers `immutable, max-age=1y`, because a changed file gets a different URL -
// so artwork is fetched once and re-scraped artwork still appears at once. Without
// it the answer is no-cache, and the browser revalidates every time.
function fsPath(p, v) {
  const u = '/api/fs/read?path=' + p.split('/').map(encodeURIComponent).join('/');   // nucleo-fs: allow (a synchronous classic script: the same encoding as fs.url)
  return v ? u + '&v=' + v : u;
}
function wAsset(sub, v) { return fsPath('roms/_wheel/' + sub, v); }
// Reads, listings and writes go through the core file layer (/nucleo-fs.js), loaded once for the page and
// shared with index.html. It wants absolute paths; the device reads 'roms/…' and '/roms/…' alike.
// (fsPath above stays a URL builder: the literal "/" it keeps is what EmulatorJS needs, see index.html.)
let nfsP = null;
function nfs() { return nfsP || (nfsP = import('/nucleo-fs.js').then(m => m.default)); }
async function fsDir(p) {
  try { return await (await nfs()).list('/' + p); }
  catch (e) { return []; }
}

// ---- sfx -------------------------------------------------------------------
// The device's own wheel sounds, played from the device's own files. WebAudio
// because a wheel spun fast fires a tick every ~90ms and <audio> elements cannot
// overlap themselves; decoded buffers can. Every browser blocks audio until a
// real gesture, so nothing is loaded until the first input actually happens -
// that also keeps 1.2MB of wav off the wire for anyone who never presses a key.
const Sfx = (() => {
  const FILE = { tick: 'tick.wav', enter: 'enter.wav', select: 'select.wav',
                 launch: 'launch.wav', back: 'swoosh.wav', toggle: 'confirm.wav' };
  const VOL  = { tick: 0.35, enter: 0.6, select: 0.5, launch: 0.8, back: 0.4, toggle: 0.5 };
  let ctx = null, buf = {}, on = localStorage.getItem('console.sfx') !== 'off';
  let music = null, musicKey = '';

  function ctxOn() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  async function fetchBuf(k) {
    if (buf[k] !== undefined) return buf[k];
    buf[k] = null;                                   // in-flight marker: never fetch twice
    try {
      const u8 = await (await nfs()).read('/roms/_wheel/sfx/' + FILE[k]);
      if (!u8) throw new Error('absent');
      const b = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
      buf[k] = await new Promise((res, rej) => ctx.decodeAudioData(b, res, rej));
    } catch (e) { buf[k] = null; }
    return buf[k];
  }
  return {
    get on() { return on; },
    // Called from the first real input of any kind. Before that a browser would
    // just refuse, so warming the cache earlier buys nothing.
    unlock() { if (!on) return; if (!ctxOn()) return; for (const k in FILE) fetchBuf(k); },
    play(k, vol) {
      if (!on || !FILE[k] || !ctxOn()) return;
      const b = buf[k];
      if (!b) { fetchBuf(k); return; }              // first use of this sound - it'll be there next time
      const s = ctx.createBufferSource(), g = ctx.createGain();
      s.buffer = b; g.gain.value = (vol === undefined ? VOL[k] : vol) || 0.5;
      s.connect(g); g.connect(ctx.destination); s.start(0);
    },
    // The system's own jingle when the wheel settles on it - the arcade-frontend theme
    // music. An <audio> element, not a buffer: it's an mp3 of unbounded length
    // that must be interruptible mid-play, which is exactly what <audio> is for.
    // `url` comes from the asset manifest, so a system without a jingle is never
    // asked for one (that was a 404 per settle). Passing nothing means silence.
    theme(sys, url) {
      if (!on || !sys || musicKey === sys) return;
      this.stopTheme(true);                          // hard: we are replacing it
      musicKey = sys;                                // AFTER the stop - stopTheme clears it
      if (!url) return;
      const a = new Audio(url);
      a.volume = 0;
      a.play().then(() => {
        // play() resolves late on a slow link: if the wheel moved on meanwhile,
        // stopTheme(true) ran before `music = a` and had nothing to kill - this
        // jingle would then play OVER the new system's one. It arrived dead: bury it.
        if (musicKey !== sys) { try { a.pause(); a.removeAttribute('src'); a.load(); } catch (e) {} return; }
        music = a;
        let v = 0;
        const t = setInterval(() => { v = Math.min(0.4, v + 0.04); a.volume = v; if (v >= 0.4) clearInterval(t); }, 40);
      }).catch(() => { try { a.removeAttribute('src'); a.load(); } catch (e) {} });
    },
    // Pausing an <audio> stops the SOUND, not the TRANSFER. These jingles run to
    // 6.5MB on a link that gives ~250KB/s, so a paused one kept eating the
    // bandwidth the artwork needed - dropping the src and calling load() is what
    // actually cancels it.
    stopTheme(hard) {
      // Clearing the key is what lets the SAME system's jingle start again later:
      // an outside stop (leaving for a game list, tab hidden) used to leave it
      // set, and coming back to that system then played nothing forever.
      musicKey = '';
      if (!music) return;
      const a = music; music = null;
      const kill = () => { try { a.pause(); a.removeAttribute('src'); a.load(); } catch (e) {} };
      if (hard) return kill();
      let v = a.volume;
      const t = setInterval(() => {
        v -= 0.08;
        if (v <= 0) { clearInterval(t); kill(); return; }
        a.volume = v;
      }, 30);
    },
    toggle() {
      on = !on;
      localStorage.setItem('console.sfx', on ? 'on' : 'off');
      if (!on) { musicKey = ''; this.stopTheme(); } else this.unlock();
      return on;
    }
  };
})();

// ---- snap window -----------------------------------------------------------
// The native wheel's snap: real footage of real games from the system you're on,
// because a running game says more about a console than its plastic does. On the
// device it's a folder of frames (f000.jpg...); here the same folder becomes a
// preloaded image sequence at 12fps.
//
// Lazy on purpose: it only starts once the wheel has SETTLED for a beat, so
// spinning past ten systems never pulls ten clips (1.2MB each) over the wifi.
// `gen` invalidates any load whose system is no longer the selected one - the
// listing is two awaits deep and the user is faster than that.
const Snap = (() => {
  const FPS = 12;
  let frames = [], i = 0, timer = null, gen = 0, el = null;
  // Directory listings cached for the page's life, keyed by the manifest's snap
  // version: re-settling on a system then costs ZERO round-trips before the
  // first frame (it used to pay two listings every single time). A new v from
  // the device (clips rebuilt) is a new key, so nothing can go stale.
  const lists = new Map();
  async function cachedDir(path, v) {
    const key = path + '|' + (v || 0);
    if (lists.has(key)) return lists.get(key);
    const es = await fsDir(path);
    if (es.length) lists.set(key, es);   // never cache a miss: a hiccup would stick
    return es;
  }

  // Stopping the animation is not stopping the download. A clip is ~1.2MB of
  // jpg and the browser keeps fetching every frame it was told to, so leaving a
  // system used to leave its clip still eating the link the next system needed.
  // Dropping the src is what cancels an in-flight <img>.
  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
    gen++;                                  // invalidate any listing still in flight
    for (const im of frames) { try { if (!im.complete) im.src = ''; } catch (e) {} }
    frames = [];
  }

  // stop() first, THEN take the generation: stop() bumps `gen` to invalidate
  // older loads, so reading it before the bump handed every call a stale token
  // and the first `my !== gen` check killed its own load - the snap never showed.
  async function show(imgEl, sys, v) {
    stop(); el = imgEl;
    const my = gen;
    if (!sys) return false;
    const clips = (await cachedDir('roms/_wheel/snap/' + sys, v)).filter(e => e.type === 'dir');
    if (my !== gen) return false;
    if (!clips.length) return false;
    const clip = clips[Math.floor(Math.random() * clips.length)].name;   // a different game each visit
    const dir  = 'roms/_wheel/snap/' + sys + '/' + clip;
    const list = (await cachedDir(dir, v)).filter(e => /\.jpe?g$/i.test(e.name))
                                          .sort((a, b) => a.name.localeCompare(b.name));
    if (my !== gen || !list.length) return false;
    // Decode ahead of the playhead rather than per-frame: an SD read mid-loop
    // shows up as a visible stutter, and the whole clip is ~1.2MB.
    // Each frame carries its own mtime as `v=`: the server then answers
    // `immutable` and a re-visit of this system costs ZERO requests instead of
    // 72 revalidations (no-cache meant one round-trip per frame, every time).
    frames = list.map(f => { const im = new Image(); im.decoding = 'async';
                             im.src = fsPath(dir + '/' + f.name, f.mtime); return im; });
    await new Promise(r => { const f0 = frames[0]; f0.complete ? r() : (f0.onload = r, f0.onerror = r); });
    if (my !== gen) return false;
    if (!frames[0].naturalWidth) return false;   // first frame failed to decode: no empty box
    i = 0; el.src = frames[0].src;
    timer = setInterval(() => {
      if (document.hidden || frames.length < 2) return;   // a background tab animates nothing
      // Advance only onto a frame that has ARRIVED: on the first (network) play
      // the 72 downloads trail the clock, and stepping onto a frame still in
      // flight blanked the <img> - the clip flickered instead of playing. Held
      // frames simply wait; a frame that arrived broken is skipped, not shown.
      const nx = (i + 1) % frames.length, f = frames[nx];
      if (!f.complete) return;
      i = nx;
      if (f.naturalWidth) el.src = f.src;
    }, 1000 / FPS);
    return true;
  }
  return { show, stop };
})();

// ---- the wheel -------------------------------------------------------------
// wheel_ease(), ported verbatim: eased approach to `sel` that takes the short way
// round a wrapping list.
function wheelEase(pos, sel, n) {
  if (n <= 0) return 0;
  let d = sel - pos, half = n / 2;
  if (d >  half) d -= n;
  if (d < -half) d += n;
  if (Math.abs(d) < 0.01) return sel;
  pos += d * 0.26;
  if (pos < 0)  pos += n;
  if (pos >= n) pos -= n;
  return pos;
}

class Wheel {
  // items: [{key, label, logo}]  logo = url or '' (text fallback, like Core)
  constructor(el, cb) {
    this.el = el; this.cb = cb || {};
    this.items = []; this.sel = 0; this.pos = 0;
    this.slots = []; this.radius = 3;
    this.dth = 0.34;                                  // DTHETA in wheel.c
    this._raf = null; this._settleT = null; this._settledOn = -1;
    this.layout();
    addEventListener('resize', () => { this.layout(); this.render(); });
    this._bindDrag();
  }

  // Geometry. The device panel is a fixed 640x480 landscape, a browser is not:
  // the same arc has to work on a phone held upright. Portrait pushes the hub
  // further right and shrinks the radius so the visible arc stays a near-vertical
  // list instead of a wide bow that runs off both edges.
  layout() {
    // Measured here and kept: render() runs at 60fps during a spin, and reading a
    // rect there forced a synchronous layout on every one of those frames. The
    // wheel fills the stage, so this only ever changes on resize - which is the
    // one thing that calls layout().
    const r = this.rect = this.el.getBoundingClientRect();
    const portrait = r.width < r.height * 1.15;
    this.hub      = portrait ? 0.70 : 0.66;           // x of the selected (front) logo
    this.selHalf  = Math.min(r.width * (portrait ? 0.34 : 0.20), 150,
                             r.width * (1 - this.hub) - 8);   // the front box itself must fit
    // WHEEL_RADIUS is 3 on the device: 7 rows, and the outermost is still scale
    // 0.64 / alpha 0.46 - dimmer, but readable. Fitting a 4th row each way (which
    // this did) buys one more title and pays for it across ALL of them: the same
    // 42% band split into 9 rows makes every row - and so every name - smaller,
    // and the new outer row lands at scale 0.52 / alpha 0.28, which is where
    // "small and hard to read" comes from. Landscape keeps the device's 3. Upright,
    // where the rows are stacked in a tall thin strip and seeing more of the list
    // is worth more than the edge row, 4 stays.
    this.radius   = portrait ? 4 : 3;
    this._pool(this.radius * 2 + 1);

    // Rows away from the front swing back toward the hub by R*(1-cos(angle)) and
    // down by R*sin(angle). The device can hard-code R=210/0.34 per row because
    // its panel is a known 640x480; a browser is anything, and on a phone held
    // upright that same curve throws the outer logos clean off the right edge.
    //
    // So solve for the two things that actually matter and let R fall out:
    //   the visible rows should fill ~42% of the height (the wheel's own band),
    //   and the outermost row must not swing past the right edge.
    // With A = the total arc angle across `radius` rows, both are one condition:
    //   spread*(1-cos A)/sin A <= room   <=>   tan(A/2) <= room/spread
    // The device's own 0.34/row stays the CEILING: we never curve more than it
    // does, we only straighten when the width can't take the curve. On a 16:9
    // desktop the cap wins and the geometry is the device's, exactly.
    const outerHalf = this.selHalf * Math.max(0.5, 1 - 0.12 * this.radius);
    const room   = Math.max(24, r.width * (1 - this.hub) - outerHalf - 8);
    const spread = r.height * 0.42;
    const A = Math.min(this.radius * 0.34, 2 * Math.atan(room / spread));
    this.dth = A / this.radius;
    this.R   = spread / Math.max(0.05, Math.sin(A));

    // Row height, and with it the type size, comes from the gap the geometry
    // actually leaves between rows - never a fixed px. The device sets 66px rows
    // with 28/46px type on a 480px-tall panel; a fixed 24/38 in a 720px browser is
    // half that in proportion, which is exactly why the titles read small. Same
    // ratios as wheel.c (28/66, 46/66), applied to whatever row this screen has.
    this.rowH = Math.max(44, this.R * Math.sin(this.dth) * 0.82);
    // On the root, not on the wheel: the selected row's size is the app's display
    // size (wheel.c draws the big bottom-left name in that same 46px face), and a
    // var set here would only reach the wheel's own children. One wheel per page.
    const root = document.documentElement.style;
    root.setProperty('--wf',  Math.round(this.rowH * 0.42) + 'px');
    root.setProperty('--wfc', Math.round(this.rowH * 0.70) + 'px');
    // Slot box geometry lives in CSS variables, not per-slot inline styles:
    // render() used to write width/height on every slot on every FRAME, and for
    // text slots the width followed the easing's x - a forced reflow per slot
    // per frame, all spin long. One shared width also matches wheel.c, which
    // clips a long name at the screen edge rather than re-measuring it per row.
    root.setProperty('--wrowh', Math.round(this.rowH) + 'px');
    root.setProperty('--wtxtw',
      Math.round(Math.max(140, r.width - (r.width * this.hub - this.selHalf) - 10)) + 'px');
    for (const s of this.slots) s.key = '';   // geometry changed: repaint contents once
  }

  _pool(n) {
    while (this.slots.length > n) this.el.removeChild(this.slots.pop().el);
    while (this.slots.length < n) {
      const d = document.createElement('div');
      d.className = 'wslot';
      d.innerHTML = '<img alt="" decoding="async"><span></span>';
      const s = { el: d, img: d.firstChild, txt: d.lastChild, key: '', idx: -1 };
      // Tap the front row to open it, tap any other to bring it to the front.
      // Same contract as the native wheel's A button, reachable by thumb.
      d.addEventListener('click', () => {
        if (s.idx < 0) return;
        if (s.idx === this.sel) this.cb.onActivate && this.cb.onActivate(this.sel);
        else this.select(s.idx);
      });
      this.el.appendChild(d);
      this.slots.push(s);
    }
  }

  setItems(items, keepSel) {
    this.items = items || [];
    if (!keepSel) { this.sel = 0; this.pos = 0; }
    else if (this.sel >= this.items.length) { this.sel = Math.max(0, this.items.length - 1); this.pos = this.sel; }
    for (const s of this.slots) s.key = '';           // force a repaint: same slot, different list
    this._base = undefined;                           // new list: the rotation baseline is meaningless
    this.render();
    this._armSettle(0);
  }

  select(i, quiet) {
    const n = this.items.length; if (!n) return;
    i = ((i % n) + n) % n;
    if (i === this.sel) return;
    this.sel = i;
    if (!quiet) Sfx.play('tick');
    this._changed();
  }
  step(d, quiet) { if (this.items.length) this.select(this.sel + d, quiet); }

  // Distance still to travel, wrapped. 0 = settled on sel.
  _delta() {
    const n = this.items.length; if (!n) return 0;
    let d = this.pos - this.sel, half = n / 2;
    if (d >  half) d -= n;
    if (d < -half) d += n;
    return d;
  }
  // 1 when the wheel has come to rest, 0 mid-spin. Drives the backdrop fade-in,
  // exactly as `settle` does in wheel_draw().
  settle() { return Math.max(0, 1 - Math.min(1, Math.abs(this._delta()))); }

  _changed() {
    this.cb.onChange && this.cb.onChange(this.sel, this.items[this.sel]);
    this._spin();
    this._armSettle();
  }
  _spin() {
    if (this._raf) return;
    const tick = () => {
      this.pos = wheelEase(this.pos, this.sel, this.items.length);
      this.render();
      if (Math.abs(this._delta()) > 0.004) { this._raf = requestAnimationFrame(tick); }
      else { this.pos = this.sel; this.render(); this._raf = null; }
    };
    this._raf = requestAnimationFrame(tick);
  }
  // The expensive reactions (theme art, jingle, snap clip, the device's second
  // screen) fire only on what you SETTLE on. Holding a direction crosses ten
  // items a second and none of them is a choice.
  _armSettle(ms) {
    clearTimeout(this._settleT);
    this._settleT = setTimeout(() => {
      if (this.sel === this._settledOn) return;
      this._settledOn = this.sel;
      this.cb.onSettle && this.cb.onSettle(this.sel, this.items[this.sel]);
    }, ms === undefined ? 340 : ms);
  }
  resettle() { this._settledOn = -1; this._armSettle(0); }

  render() {
    const rc = this.rect, n = this.items.length;
    const hubX = rc.width * this.hub, cy = rc.height / 2;
    this.el.style.setProperty('--front-x', hubX + 'px');
    this.el.style.setProperty('--front-half', this.selHalf + 'px');
    // The visible window rides `pos` (where the wheel IS), not `sel` (where it's
    // going). Centred on sel, a long jump - L/R's ±10, a letter jump, a tap on a
    // far row - emptied the band completely until the easing caught up, because
    // every slot was further than the radius from pos and got culled. Riding pos
    // means those jumps look like a wheel spinning past its items, which is the
    // whole idea, and short moves are identical either way.
    const base = Math.round(this.pos);
    // Rotate the pool so each DOM node KEEPS its item while the window slides:
    // one step then repaints ONE slot (the row that enters) instead of shifting
    // image, text and classes across all 2R+1 of them - which is what made the
    // per-slot key check worthless exactly while the wheel was moving.
    if (n && this._base !== undefined && base !== this._base) {
      let d = base - this._base;
      if (d > n / 2) d -= n; else if (d < -n / 2) d += n;
      if (d && Math.abs(d) < this.slots.length) {
        if (d > 0) this.slots.push(...this.slots.splice(0, d));
        else       this.slots.unshift(...this.slots.splice(d));
      }
    }
    this._base = base;
    for (let k = 0; k < this.slots.length; k++) {
      const s = this.slots[k], off = k - this.radius;
      if (!n) { s.el.style.display = 'none'; s.idx = -1; continue; }
      const idx = ((base + off) % n + n) % n;
      let diff = idx - this.pos, half = n / 2;
      if (diff >  half) diff -= n;
      if (diff < -half) diff += n;
      const ad = Math.abs(diff);
      if (ad > this.radius + 0.55) { s.el.style.display = 'none'; s.idx = -1; continue; }

      // The arc: items ride a circle whose hub sits off to the right, so the
      // selected one is at its leftmost point (biggest, centred) and neighbours
      // swing up/down AND back toward the hub. wheel.c, section 6.
      const ang = diff * this.dth;
      const x = hubX + this.R * (1 - Math.cos(ang));
      const y = cy + this.R * Math.sin(ang);
      const sc = Math.max(0.50, 1 - 0.12 * ad);
      const al = Math.max(0.27, 1 - 0.18 * ad);       // 255-46*ad, normalised

      const it = this.items[idx];
      if (s.key !== it.key) {                         // repaint only on a real change: never re-fetch a logo per frame
        s.key = it.key;
        s.txt.textContent = it.label;
        if (it.logo) {
          s.img.style.display = ''; s.txt.style.display = 'none';
          s.img.onerror = () => { s.img.style.display = 'none'; s.txt.style.display = ''; };
          s.img.src = it.logo;
        } else {
          s.img.removeAttribute('src'); s.img.style.display = 'none'; s.txt.style.display = '';
        }
      }
      s.idx = idx;
      s.el.style.display = '';
      // A logo is a picture: it sits centred in a box 2*selHalf wide and is fitted
      // inside it. A NAME is not - wheel.c starts it at the box's left edge and
      // clips it to the SCREEN's right edge, so a long title has the whole right
      // side to run into. Box width, height and origin are CSS (set once in
      // layout): writing them here per frame forced a reflow per slot per frame.
      const isText = !it.logo;
      s.el.classList.toggle('txt', isText);
      if (isText) {
        const xL = x - this.selHalf;
        s.el.style.transform = 'translate(0,-50%) translate(' + xL + 'px,' + y + 'px) scale(' + sc + ')';
      } else {
        s.el.style.transform = 'translate(-50%,-50%) translate(' + x + 'px,' + y + 'px) scale(' + sc + ')';
      }
      s.el.style.opacity = al;
      s.el.style.zIndex = String(100 - Math.round(ad * 10));
      s.el.classList.toggle('cen', ad < 0.5);
    }
  }

  // Touch/wheel scrolling. A wheel is a physical object: it must follow the
  // finger while it's down and keep going when flicked. Native scroll can't do
  // this (there's no scrollable box), so it's a drag with a velocity handoff.
  _bindDrag() {
    const STEP_PX = 46;                    // finger travel that equals one item
    let y0 = 0, acc = 0, t0 = 0, last = 0, vel = 0, down = false, glide = null;

    const stopGlide = () => { if (glide) { clearInterval(glide); glide = null; } };
    this.el.addEventListener('touchstart', e => {
      stopGlide(); down = true; acc = 0; vel = 0;
      y0 = last = e.touches[0].clientY; t0 = performance.now();
    }, { passive: true });
    this.el.addEventListener('touchmove', e => {
      if (!down) return;
      const y = e.touches[0].clientY, now = performance.now();
      const dy = y - last;
      if (now > t0) vel = dy / (now - t0);            // px per ms, sign = direction
      last = y; t0 = now;
      acc += y0 - y; y0 = y;
      while (acc >=  STEP_PX) { acc -= STEP_PX; this.step(+1); }
      while (acc <= -STEP_PX) { acc += STEP_PX; this.step(-1); }
    }, { passive: true });
    const end = () => {
      if (!down) return;
      down = false;
      // Flick: convert the release velocity into a decaying run of steps, so a
      // hard swipe crosses a long list the way a spun wheel would.
      let n = Math.round(-vel * 90);
      if (Math.abs(n) < 2) return;
      n = Math.max(-40, Math.min(40, n));
      let left = Math.abs(n), dir = n > 0 ? 1 : -1, ms = 40;
      glide = setInterval(() => {
        this.step(dir);
        if (--left <= 0) { stopGlide(); return; }
        // ease out: the last items crawl in rather than snapping to a halt
        if (left < 6) { clearInterval(glide); glide = setInterval(() => { this.step(dir); if (--left <= 0) stopGlide(); }, 130); }
      }, ms);
    };
    this.el.addEventListener('touchend', end, { passive: true });
    this.el.addEventListener('touchcancel', end, { passive: true });

    // One mouse NOTCH = one item. Chrome/Edge report a notch as deltaY=100px,
    // so the old fixed 50px threshold fired twice per click of the wheel. Count
    // notches instead: normalise by deltaMode (Firefox reports lines), and a
    // trackpad's small continuous deltas still accumulate into single steps.
    // The remainder dies between gestures, so odd per-OS scroll sizes can never
    // carry a fraction into the NEXT flick and turn it into a double step.
    let wacc = 0, wlast = 0;
    this.el.addEventListener('wheel', e => {
      const now = performance.now();
      if (now - wlast > 180) wacc = 0;               // new gesture: no leftover fractions
      wlast = now;
      const unit = e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 100;
      wacc += e.deltaY / unit;
      while (wacc >=  1) { wacc -= 1; this.step(+1); }
      while (wacc <= -1) { wacc += 1; this.step(-1); }
    }, { passive: true });
  }
}
