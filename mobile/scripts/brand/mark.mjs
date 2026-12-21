// Speak Lord brand mark: a closed Bible. Spine, front board with a cross cut through it, and the
// page block beneath. Swiss cut: square ends, one colour on ink, no gradients. Drawn on a 512 grid;
// every corner sits inside the 80% maskable safe circle (radius 204.8 about the centre).
export const INK = '#111111';
export const PAPER = '#ffffff';

/** Outline of a cross as one polygon, for cutting through the board with fill-rule evenodd. */
function cross({ v1, v2, top, bottom, h1, h2, a1, a2 }) {
  const pts = [
    [v1, top],
    [v2, top],
    [v2, a1],
    [h2, a1],
    [h2, a2],
    [v2, a2],
    [v2, bottom],
    [v1, bottom],
    [v1, a2],
    [h1, a2],
    [h1, a1],
    [v1, a1],
  ];
  return 'M' + pts.map(([x, y]) => `${x} ${y}`).join('L') + 'Z';
}

const rect = (x, y, w, h) => `M${x} ${y}h${w}v${h}h${-w}Z`;

/** Book shapes in `fill`: spine, board (with the cross as a hole) and the page block. */
function book(fill, { spine, board, pages, cut }) {
  return (
    `<g fill="${fill}">` +
    (spine ? `<path d="${rect(...spine)}"/>` : '') +
    `<path fill-rule="evenodd" d="${rect(...board)}${cross(cut)}"/>` +
    `<path d="${rect(...pages)}"/>` +
    '</g>'
  );
}

/** Heavier cut for 16-32px favicons: no separate spine, a thicker cross. */
export function glyphSmall(fill) {
  return book(fill, {
    board: [128, 72, 256, 316],
    pages: [148, 408, 236, 36],
    cut: { v1: 228, v2: 284, top: 128, bottom: 336, h1: 172, h2: 340, a1: 180, a2: 236 },
  });
}

/** Glyph shapes only (no tile), in `fill`, on a 512 grid. */
export function glyph(fill) {
  return book(fill, {
    spine: [144, 92, 34, 288],
    board: [190, 92, 178, 288],
    pages: [160, 392, 208, 28],
    cut: { v1: 261, v2: 297, top: 148, bottom: 328, h1: 225, h2: 333, a1: 190, a2: 226 },
  });
}

export function iconSvg({ tile = 'rounded', bg = INK, fg = PAPER, scale = 1, small = false } = {}) {
  const t = (1 - scale) * 256;
  const rx = tile === 'rounded' ? (small ? 72 : 88) : 0;
  const rect = tile === 'none' ? '' : `<rect width="512" height="512" rx="${rx}" fill="${bg}"/>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${rect}` +
    `<g transform="translate(${t} ${t}) scale(${scale})">${small ? glyphSmall(fg) : glyph(fg)}</g></svg>`
  );
}
