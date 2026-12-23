/* SPDX-License-Identifier: AGPL-3.0-or-later */
// i18n.js — Present's interface in the OS language. The catalog keys are the English strings themselves
// (www/i18n.en.json), so the source stays readable and a missing translation shows English. The presentation's own
// text is never translated: slides, thumbnails, the title field, speaker notes and anything marked .nw-no-tr are
// skipped. Strings come from PresentHost.t (the shell's merged catalogs through /nucleo-app.js).
//
// Text the app builds at run time goes through TR(key, vars) with {placeholders}; everything else is translated in
// place, after the fact, by a MutationObserver, so a menu or dialog drawn later is translated like the page was.
(function () {
  'use strict';
  const SKIPA = '#sheet,#thumbs,#printroot,.slide,.nw-no-tr';
  const SKIP = SKIPA + ',script,style,textarea';
  const t = (s, v) => window.PresentHost.t(s, v);
  const nodeRec = new WeakMap();
  const attrRec = new WeakMap();

  function tr(s, vars) {
    if (typeof s !== 'string' || !s) return s;
    const v = t(s, vars);
    return v;
  }
  // Leading symbols ("+ ", "- ") and a trailing "▾" or "…" stay as they are around the translated words.
  const CORE = /^([^A-Za-zÀ-ɏ]*)([\s\S]*?)(\s*[▾…]?\s*)$/;

  function translateText(s) {
    const tt = s.trim();
    if (!tt) return null;
    let v = tr(tt);
    if (v !== tt) return s.replace(tt, v);
    const m = CORE.exec(tt);
    if (m && m[2] && m[2] !== tt) {
      const c = tr(m[2]);
      if (c !== m[2]) return s.replace(tt, m[1] + c + m[3]);
    }
    return null;
  }

  function dom(root) {
    root = root || document.body;
    if (!root || root.nodeType === 8) return;
    const start = root.nodeType === 3 ? root.parentElement : root;
    if (start && start.closest && start.closest(SKIP)) return;
    const nodes = [];
    if (root.nodeType === 3) nodes.push(root);
    else {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.parentElement && n.parentElement.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      let n;
      while ((n = w.nextNode())) nodes.push(n);
    }
    for (const node of nodes) {
      const cur = node.nodeValue, rec = nodeRec.get(node);
      const o = rec && cur === rec.out ? rec.o : cur;
      const out = translateText(o);
      if (out !== null) {
        if (out !== cur) node.nodeValue = out;
        nodeRec.set(node, { o, out });
      } else if (rec) {
        if (cur !== o) node.nodeValue = o;
        nodeRec.delete(node);
      }
    }
    if (root.nodeType !== 1) return;
    const els = root.querySelectorAll('[title],[placeholder],[aria-label]');
    const list = [...els];
    if (root.matches('[title],[placeholder],[aria-label]')) list.push(root);
    for (const el of list) {
      if (el.closest(SKIPA)) continue;
      let rec = attrRec.get(el);
      if (!rec) { rec = {}; attrRec.set(el, rec); }
      for (const a of ['title', 'placeholder', 'aria-label']) {
        if (!el.hasAttribute(a)) continue;
        const cur = el.getAttribute(a), r = rec[a];
        const o = r && cur === r.out ? r.o : cur;
        const v = tr(o);
        if (v !== o) { if (v !== cur) el.setAttribute(a, v); rec[a] = { o, out: v }; }
        else if (r) { if (cur !== o) el.setAttribute(a, o); delete rec[a]; }
      }
    }
  }

  let pending = new Set(), queued = false;
  function flush() {
    queued = false;
    const roots = pending;
    pending = new Set();
    for (const r of roots) if (r.isConnected) dom(r);
  }
  function watch() {
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'childList') m.addedNodes.forEach((n) => pending.add(n));
        else if (m.type === 'characterData') pending.add(m.target);
        else if (m.target.nodeType === 1) pending.add(m.target);
      }
      if (!queued) { queued = true; requestAnimationFrame(flush); }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['title', 'placeholder', 'aria-label'] });
  }
  window.PresentI18n = { tr, dom, watch };
})();
