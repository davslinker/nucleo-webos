/* SPDX-License-Identifier: AGPL-3.0-or-later */
// paginate.js — where the pages of a document fall, as numbers only (no DOM), so it can be tested on its own.
//
// The editor is one continuous column. The sheet around it is a stack of whole pages of the paper size chosen in
// Page setup: the column is cut into pages, and a block that would straddle the bottom margin is moved to the top
// of the next page by an extra top margin (the app writes these as screen-only CSS rules, so the document itself
// never changes). A block taller than a page is left to run on. The sheet is always a whole number of pages.
//
// All numbers are CSS pixels from the top of the editor's content box.
//   blocks  [{ top, bottom, pb? }] the editor's children laid out WITHOUT any push, in document order.
//           pb: a page-break marker (the next block starts a new page). The last block's bottom margin is not
//           counted: the app takes it off on screen, so the text may reach the bottom margin of the last page.
//   o       { pageH, inner, border? }  pageH: the paper's height; inner: pageH minus the top and bottom margins;
//           border: the sheet's own border, top and bottom together.
// Returns { pushes: [{ i, mt }], pages }  pushes: block i gets margin-top mt (px); pages: how many pages the sheet has.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WriterPaginate = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const EPS = 0.5;                                        // layout rounds to fractions of a pixel

  function plan(blocks, o) {
    const P = o.pageH, I = o.inner, pad = P - I + (o.border || 0);     // what the sheet adds around the editor
    const pushes = [];
    let shift = 0, prevBottom = 0, breakPage = -1;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (!(b.bottom > b.top)) continue;                 // hidden or empty: takes no room
      const top = b.top + shift, bottom = b.bottom + shift, h = bottom - top;
      const k = Math.floor((top + EPS) / P), start = k * P;
      let to = top;
      if (breakPage >= 0 && top < (breakPage + 1) * P - EPS) to = (breakPage + 1) * P;      // after a page break
      else if (top - start > I - EPS) to = (k + 1) * P;                                      // starts in the bottom margin
      else if (bottom - start > I + EPS && h <= I && top - start > EPS) to = (k + 1) * P;    // would straddle the margin
      breakPage = -1;
      if (to > top + EPS) { pushes.push({ i, mt: to - prevBottom }); shift += to - top; }
      prevBottom = b.bottom + shift;
      if (b.pb) breakPage = Math.floor((b.top + shift + EPS) / P);
    }
    const pages = prevBottom > 0 ? Math.max(1, Math.ceil((prevBottom + pad - EPS) / P)) : 1;
    return { pushes, pages };
  }

  return { plan };
});
