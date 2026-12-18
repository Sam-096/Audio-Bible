// Speak Lord brand mark: a five-bar voice waveform whose centre bar carries a crossbar ("Speak" +
// "Lord"). Swiss cut: square-ended bars, white on ink, no gradients. Drawn on a 512 grid; every
// shape fits inside the 80% maskable safe circle.
export const INK = '#111111';
export const PAPER = '#ffffff';

const BARS = [
  { x: 78, y: 224, h: 64 }, // outer left
  { x: 158, y: 200, h: 112 }, // inner left
  { x: 238, y: 96, h: 320 }, // centre (the cross upright)
  { x: 318, y: 200, h: 112 }, // inner right
  { x: 398, y: 224, h: 64 }, // outer right
];
const ARM = { x: 196, y: 150, w: 120, h: 36 }; // the crossbar

/** Heavier three-stroke cut for 16-32px favicons, where five thin bars turn to mush. */
export function glyphSmall(fill) {
  return (
    `<g fill="${fill}">` +
    '<rect x="224" y="72" width="64" height="368"/>' +
    '<rect x="176" y="140" width="160" height="60"/>' +
    '<rect x="72" y="200" width="64" height="112"/>' +
    '<rect x="376" y="200" width="64" height="112"/>' +
    '</g>'
  );
}

/** Glyph shapes only (no tile), in `fill`, on a 512 grid. */
export function glyph(fill) {
  const bars = BARS.map((b) => `<rect x="${b.x}" y="${b.y}" width="36" height="${b.h}"/>`);
  const arm = `<rect x="${ARM.x}" y="${ARM.y}" width="${ARM.w}" height="${ARM.h}"/>`;
  return `<g fill="${fill}">${bars.join('')}${arm}</g>`;
}

/**
 * Full icon SVG.
 * - tile: 'rounded' (favicon, PWA any), 'bleed' (maskable, iOS, Android legacy), 'none'.
 * - scale: glyph size relative to the 512 tile (Android adaptive foregrounds need ~0.62).
 */
export function iconSvg({ tile = 'rounded', bg = INK, fg = PAPER, scale = 1, small = false } = {}) {
  const t = (1 - scale) * 256;
  const rx = tile === 'rounded' ? (small ? 72 : 88) : 0;
  const rect = tile === 'none' ? '' : `<rect width="512" height="512" rx="${rx}" fill="${bg}"/>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${rect}` +
    `<g transform="translate(${t} ${t}) scale(${scale})">${small ? glyphSmall(fg) : glyph(fg)}</g></svg>`
  );
}
