// Renders the Speak Lord mark (a closed Bible) into every icon the app ships: web favicon (SVG + ICO), PWA icons,
// apple-touch-icon, Android launcher + adaptive foreground + splash, iOS App Store icon.
//
//   node scripts/brand/generate-icons.mjs            (from mobile/)
//
// Uses an installed Chrome or Edge in headless mode to rasterise, so no npm dependency is needed.
// Set CHROME=<path> to pick a browser explicitly.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { INK, iconSvg } from './mark.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pub = join(root, 'public');
const res = join(root, 'android', 'app', 'src', 'main', 'res');
const iosIcon = join(root, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
const iosSplash = join(root, 'ios', 'App', 'App', 'Assets.xcassets', 'Splash.imageset');

const browser = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p));
if (!browser) throw new Error('No Chrome/Edge found. Set CHROME=<path to chrome>.');

const work = mkdtempSync(join(tmpdir(), 'sl-icons-'));

/** Rasterise an SVG string to a w×h PNG at `out`. */
function render(svg, w, h, out, { background = 'transparent', fit = 'cover', inset = 1 } = {}) {
  const size = fit === 'contain' ? `${Math.round(Math.min(w, h) * inset)}px` : '100%';
  const html = `<!doctype html><html><head><style>
    html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:${background}}
    body{display:grid;place-items:center}
    svg{display:block;width:${fit === 'contain' ? size : '100%'};height:${fit === 'contain' ? size : '100%'}}
  </style></head><body>${svg}</body></html>`;
  const page = join(work, 'page.html');
  writeFileSync(page, html);
  mkdirSync(dirname(out), { recursive: true });
  execFileSync(
    browser,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--default-background-color=00000000',
      `--window-size=${w},${h}`,
      `--screenshot=${out}`,
      `file:///${page.replace(/\\/g, '/')}`,
    ],
    { stdio: 'ignore' },
  );
  if (!existsSync(out)) throw new Error(`render failed: ${out}`);
}

function pngSize(file) {
  const b = readFileSync(file);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

/** ICO container holding PNG frames (supported by every current browser and Windows Vista+). */
function writeIco(out, pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  const bodies = pngs.map(({ size, file }, i) => {
    const data = readFileSync(file);
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e);
    header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bpp
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
    return data;
  });
  writeFileSync(out, Buffer.concat([header, ...bodies]));
}

const rounded = iconSvg({ tile: 'rounded' });
const bleed = iconSvg({ tile: 'bleed' });
const roundedSmall = iconSvg({ tile: 'rounded', small: true });

// ---- Web ----------------------------------------------------------------------------------
// The SVG favicon is drawn at 16-32px in tabs, so it uses the heavy small cut.
writeFileSync(join(pub, 'favicon.svg'), roundedSmall + '\n');
const icoFrames = [16, 32, 48].map((size) => {
  const file = join(work, `fav-${size}.png`);
  render(roundedSmall, size, size, file);
  return { size, file };
});
writeIco(join(pub, 'favicon.ico'), icoFrames);
render(rounded, 192, 192, join(pub, 'icons', 'icon-192.png'));
render(rounded, 512, 512, join(pub, 'icons', 'icon-512.png'));
render(bleed, 512, 512, join(pub, 'icons', 'icon-maskable-512.png'));
render(bleed, 180, 180, join(pub, 'apple-touch-icon.png'));

// ---- Android ------------------------------------------------------------------------------
const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
// Legacy launcher (pre-Android 8): rounded tile, and a circular one.
const round = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><clipPath id="c"><circle cx="256" cy="256" r="256"/></clipPath></defs><g clip-path="url(#c)">${iconSvg(
  { tile: 'bleed' },
)
  .replace(/^<svg[^>]*>|<\/svg>$/g, '')
  .replace(
    /<g transform[\s\S]*$/,
    '',
  )}</g>${iconSvg({ tile: 'none', scale: 0.86 }).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg>`;
// Adaptive foreground: 108dp canvas, glyph kept inside the 66dp safe zone.
const foreground = iconSvg({ tile: 'none', scale: 0.7 });
const skyOnly = iconSvg({ tile: 'bleed' }).replace(/<g transform[\s\S]*?<\/g><\/g>/, '');
for (const [d, k] of Object.entries(densities)) {
  render(rounded, 48 * k, 48 * k, join(res, `mipmap-${d}`, 'ic_launcher.png'));
  render(round, 48 * k, 48 * k, join(res, `mipmap-${d}`, 'ic_launcher_round.png'));
  render(foreground, 108 * k, 108 * k, join(res, `mipmap-${d}`, 'ic_launcher_foreground.png'));
  // Adaptive background: the night sky with the stage glow, no glyph.
  render(skyOnly, 108 * k, 108 * k, join(res, `mipmap-${d}`, 'ic_launcher_background.png'));
}
writeFileSync(
  join(res, 'values', 'ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${INK.toUpperCase()}</color>\n</resources>\n`,
);
// Splash: paper background with the mark centred, at each existing splash file's own size.
const splashMark = iconSvg({ tile: 'rounded' });
for (const dir of [
  'drawable',
  ...['land', 'port'].flatMap((o) => Object.keys(densities).map((d) => `drawable-${o}-${d}`)),
]) {
  const file = join(res, dir, 'splash.png');
  if (!existsSync(file)) continue;
  const { w, h } = pngSize(file);
  render(splashMark, w, h, file, { background: INK, fit: 'contain', inset: 0.22 });
}

// ---- iOS ----------------------------------------------------------------------------------
render(bleed, 1024, 1024, join(iosIcon, 'AppIcon-512@2x.png'), { background: INK });
if (existsSync(iosSplash)) {
  for (const f of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
    const file = join(iosSplash, f);
    if (existsSync(file))
      render(splashMark, 2732, 2732, file, { background: INK, fit: 'contain', inset: 0.12 });
  }
}

rmSync(work, { recursive: true, force: true });
console.log('Icons written with', browser);
