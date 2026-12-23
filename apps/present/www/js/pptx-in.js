/* SPDX-License-Identifier: AGPL-3.0-or-later */
// pptx-in.js — reads a .pptx into a Present presentation.
//
// Present's own format IS a .pptx. Next to the PowerPoint parts it keeps "nucleo/present.json": the presentation
// exactly as the editor holds it (animations, actions, layouts...) plus the CRC-32 of the slide parts it was written
// with. Opened again in Present, a file whose slides still have that CRC comes back exactly as saved. A file that
// PowerPoint or LibreOffice changed since, or that came from anywhere else, is read from its PowerPoint parts:
// text, simple shapes, pictures, tables, notes, backgrounds and hidden slides. Animations, transitions, charts,
// SmartArt and master slides are not imported (the caller says so).
'use strict';
const PPTX_EMBED = 'nucleo/present.json';
const PPTX_EMBED_REL = 'urn:nucleoos:present:deck';
const PPTX_MEDIA_REF = 'present-media:';

const pxKids = (n, name) => Array.from(n ? n.childNodes : []).filter((c) => c.nodeType === 1 && (!name || c.localName === name));
const pxKid = (n, name) => pxKids(n, name)[0] || null;
const pxDeep = (n, name) => (n ? Array.from(n.getElementsByTagNameNS('*', name)) : []);
const pxAtt = (n, a) => (n ? n.getAttribute(a) || '' : '');
const pxText = async (u, ents, name) => { const e = ents.get(name); return e ? decoder.decode(await zipRead(u, e)) : null; };
function pxParse(text) {
  const d = new DOMParser().parseFromString(text, 'application/xml');
  if (d.getElementsByTagName('parsererror').length) throw zipErr('corrupt');
  return d;
}
const pxB64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
const PX_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const PX_SHAPES = Object.fromEntries(Object.entries({ rect: 'rect', round: 'roundRect', ellipse: 'ellipse', triangle: 'triangle', rtri: 'rtTriangle', diamond: 'diamond', pentagon: 'pentagon', hexagon: 'hexagon', star: 'star5', arrowR: 'rightArrow', arrowL: 'leftArrow', chevron: 'chevron', callout: 'wedgeRectCallout', plus: 'plus', heart: 'heart' }).map(([k, v]) => [v, k]));
const pxHex = (n) => { const c = pxKid(n, 'srgbClr'); return c ? '#' + pxAtt(c, 'val').toLowerCase() : null; };
// "ppt/slides/_rels/slide1.xml.rels" targets are relative to the part that owns the rels.
const pxResolve = (base, target) => {
  if (target[0] === '/') return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const p of target.split('/')) { if (p === '..') parts.pop(); else if (p !== '.') parts.push(p); }
  return parts.join('/');
};
async function pxRels(u, ents, part) {
  const rp = part.replace(/([^/]+)$/, '_rels/$1.rels'), t = await pxText(u, ents, rp), out = new Map();
  if (t) for (const r of pxDeep(pxParse(t), 'Relationship')) out.set(pxAtt(r, 'Id'), { type: pxAtt(r, 'Type'), target: pxAtt(r, 'TargetMode') === 'External' ? '' : pxResolve(part, pxAtt(r, 'Target')) });
  return out;
}
const slideKey = (name) => +(/slide(\d+)\.xml$/.exec(name) || [0, 0])[1];
const slideNames = (ents) => [...ents.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => slideKey(a) - slideKey(b));
async function slidesCrc(u, ents) {
  const parts = [];
  for (const n of slideNames(ents)) parts.push(await zipRead(u, ents.get(n)));
  const all = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
  let p = 0;
  for (const x of parts) { all.set(x, p); p += x.length; }
  return crc32(all);
}

// u8 → { deck, exact }. Throws 'not-zip', 'not-pptx', 'encrypted', 'too-large', 'corrupt', 'unsupported'.
async function readPptx(buf) {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf), ents = zipEntries(u);
  if (!ents.has('ppt/presentation.xml')) throw zipErr('not-pptx');
  const own = ents.get(PPTX_EMBED);
  if (own) {
    try {
      const c = JSON.parse(decoder.decode(await zipRead(u, own)));
      if (c && c.app === 'present' && c.deck && c.crc === await slidesCrc(u, ents)) {
        const d = c.deck;
        for (const [k, v] of Object.entries(d.assets || {})) {
          if (typeof v === 'string' && v.startsWith(PPTX_MEDIA_REF)) {
            const name = v.slice(PPTX_MEDIA_REF.length), e = ents.get(name), ext = (/\.(\w+)$/.exec(name) || [])[1] || 'png';
            if (e) d.assets[k] = 'data:' + (PX_MIME[ext.toLowerCase()] || 'image/png') + ';base64,' + pxB64(await zipRead(u, e));
            else delete d.assets[k];
          }
        }
        return { deck: d, exact: true };
      }
    } catch (e) { /* damaged copy: read the PowerPoint parts */ }
  }
  return { deck: await pxImport(u, ents), exact: false };
}

async function pxImport(u, ents) {
  const pres = pxParse(await pxText(u, ents, 'ppt/presentation.xml')), sz = pxDeep(pres, 'sldSz')[0];
  const cx = +pxAtt(sz, 'cx') || 12192000, cy = +pxAtt(sz, 'cy') || 6858000, W = 1280, H = Math.round(W * cy / cx), k = W / cx;
  const d = { v: 1, id: PresentHost.newId(), title: 'Untitled presentation', w: W, h: H, theme: Object.assign({ key: 'nucleo' }, THEMES.nucleo), foot: { num: 0, text: '', on: 0 }, assets: {}, slides: [] };
  const presRels = await pxRels(u, ents, 'ppt/presentation.xml'), order = [];
  for (const s of pxDeep(pres, 'sldId')) { const r = presRels.get(s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')); if (r && ents.has(r.target)) order.push(r.target); }
  if (!order.length) order.push(...slideNames(ents));
  const px = (v) => Math.round(+v * k);
  const mediaFor = async (rels, rid) => {
    const r = rels.get(rid), e = r && ents.get(r.target), ext = r && (/\.(\w+)$/.exec(r.target) || [])[1];
    if (!e || !PX_MIME[(ext || '').toLowerCase()] || e.size > 16 * 1024 * 1024) return null;
    const id = 'a' + uid();
    d.assets[id] = 'data:' + PX_MIME[ext.toLowerCase()] + ';base64,' + pxB64(await zipRead(u, e));
    return id;
  };
  const frame = (sp) => {
    const x = pxDeep(sp, 'xfrm')[0], off = pxKid(x, 'off'), ext = pxKid(x, 'ext');
    if (!x || !off || !ext) return null;
    return { x: px(pxAtt(off, 'x')), y: px(pxAtt(off, 'y')), w: Math.max(8, px(pxAtt(ext, 'cx'))), h: Math.max(8, px(pxAtt(ext, 'cy'))), r: Math.round((+pxAtt(x, 'rot') || 0) / 60000) % 360 };
  };
  // One text body → { html, fs, col, al, va }.
  const body = (tb) => {
    const ps = pxKids(tb, 'p'), out = [];
    let fs = 0, col = null, al = '', list = false;
    for (const p of ps) {
      const ppr = pxKid(p, 'pPr'), bullet = !!ppr && !!pxKid(ppr, 'buChar') || !!ppr && !!pxKid(ppr, 'buAutoNum');
      if (!al && ppr) al = { l: 'left', ctr: 'center', r: 'right', just: 'left' }[pxAtt(ppr, 'algn')] || '';
      let html = '';
      for (const r of pxKids(p).filter((c) => c.localName === 'r' || c.localName === 'br')) {
        if (r.localName === 'br') { html += '<br>'; continue; }
        const rpr = pxKid(r, 'rPr'), t = (pxKid(r, 't') || {}).textContent || '';
        if (!t) continue;
        let s = esc(t);
        if (rpr) {
          if (!fs && pxAtt(rpr, 'sz')) fs = Math.round(+pxAtt(rpr, 'sz') / 100 * 12700 * k);
          const fill = pxKid(rpr, 'solidFill');
          if (!col && fill) col = pxHex(fill);
          if (pxAtt(rpr, 'u') && pxAtt(rpr, 'u') !== 'none') s = '<u>' + s + '</u>';
          if (pxAtt(rpr, 'i') === '1') s = '<i>' + s + '</i>';
          if (pxAtt(rpr, 'b') === '1') s = '<b>' + s + '</b>';
        }
        html += s;
      }
      out.push({ html: html || '<br>', bullet });
    }
    let html = '';
    for (let i = 0; i < out.length;) {
      if (out[i].bullet) { let j = i, li = ''; while (j < out.length && out[j].bullet) li += '<li>' + out[j++].html + '</li>'; html += '<ul>' + li + '</ul>'; i = j; list = true; }
      else html += '<div>' + out[i++].html + '</div>';
    }
    return { html, fs: fs || Math.round(18 * 12700 * k), col, al: al || 'left', list };
  };
  const walk = async (tree, rels, objs) => {
    for (const n of pxKids(tree)) {
      const ln = n.localName;
      if (ln === 'grpSp') { await walk(n, rels, objs); continue; }
      const f = frame(n);
      if (!f) continue;
      if (ln === 'pic') {
        const blip = pxDeep(n, 'blip')[0], id = blip && await mediaFor(rels, blip.getAttribute('r:embed') || blip.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed'));
        if (id) objs.push(mkObj('image', Object.assign({ a: id, imfit: 'fill', rad: 0, stroke: 'none', sw: 2 }, f)));
      } else if (ln === 'graphicFrame') {
        const tbl = pxDeep(n, 'tbl')[0];
        if (!tbl) continue;
        const rows = pxKids(tbl, 'tr').map((tr) => pxKids(tr, 'tc').map((tc) => esc(pxDeep(tc, 't').map((t) => t.textContent).join(' '))));
        if (rows.length && rows[0].length) objs.push(mkObj('table', Object.assign({ rows, fs: 22, col: 'fg', font: '@body', stroke: 'muted' }, f)));
      } else if (ln === 'sp') {
        const tb = pxKid(n, 'txBody'), sppr = pxKid(n, 'spPr'), geom = pxKid(sppr, 'prstGeom'), prst = geom ? pxAtt(geom, 'prst') : 'rect';
        const fill = pxKid(sppr, 'solidFill'), fillHex = fill ? pxHex(fill) : null, t = tb ? body(tb) : null;
        const hasText = !!t && pxDeep(tb, 't').some((x) => x.textContent.trim());
        const va = { ctr: 'mid', b: 'bottom', t: 'top' }[pxAtt(pxKid(tb, 'bodyPr'), 'anchor')] || 'top';
        const shaped = (!!fillHex || (prst !== 'rect' && PX_SHAPES[prst])) && prst !== 'line';
        if (shaped && PX_SHAPES[prst || 'rect']) {
          objs.push(mkShape(PX_SHAPES[prst || 'rect'], Object.assign({ id: uid(), fill: fillHex || 'none', html: hasText ? t.html : '', fs: t ? t.fs : 26, col: (t && t.col) || 'bg', al: t ? t.al : 'center', va: hasText ? va : 'mid' }, f)));
        } else if (hasText) {
          objs.push(mkText(Object.assign({ html: t.html, fs: t.fs, col: t.col || 'fg', al: t.al, va }, f)));
        }
      }
    }
  };
  for (const name of order.slice(0, 300)) {
    const doc = pxParse(await pxText(u, ents, name)), rels = await pxRels(u, ents, name), objs = [];
    const sl = { id: uid(), layout: 'blank', bg: '', notes: '', skip: doc.documentElement.getAttribute('show') === '0' ? 1 : 0, tr: { type: 'none', dir: 'left', dur: 500 }, objs, anims: [] };
    const bg = pxDeep(doc, 'bgPr')[0], bgFill = bg && pxKid(bg, 'solidFill');
    if (bgFill && pxHex(bgFill)) sl.bg = pxHex(bgFill);
    const tree = pxDeep(doc, 'spTree')[0];
    if (tree) await walk(tree, rels, objs);
    for (const r of rels.values()) {
      if (!/notesSlide$/.test(r.type) || !ents.has(r.target)) continue;
      const nd = pxParse(await pxText(u, ents, r.target));
      for (const sp of pxDeep(nd, 'sp')) {
        const ph = pxDeep(sp, 'ph')[0];
        if (ph && pxAtt(ph, 'type') === 'body') sl.notes = pxKids(pxKid(sp, 'txBody'), 'p').map((p) => pxDeep(p, 't').map((t) => t.textContent).join('')).join('\n').trim();
      }
    }
    d.slides.push(sl);
  }
  if (!d.slides.length) throw zipErr('not-pptx');
  return d;
}
