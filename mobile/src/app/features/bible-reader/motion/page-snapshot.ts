/**
 * A picture of the reading area as it is now, used as the printed face of the 3D page.
 *
 * Taken while the reader is idle (after a chapter renders, after scrolling stops), so a turn can
 * start the instant it is asked for. A snapshot is only used if it still matches the screen
 * (same chapter, scroll position, size and text scale); otherwise the turn falls back to the 2D
 * page, which never needs one.
 */

/** A capture that takes longer than this is abandoned: the turn falls back to the 2D page. */
const CAPTURE_TIMEOUT_MS = 4000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`page capture timed out after ${ms} ms`)), ms);
    promise.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (err) => (clearTimeout(timer), reject(err)),
    );
  });
}

export interface PageSnapshot {
  canvas: HTMLCanvasElement;
  key: string;
  width: number;
  height: number;
}

/** What has to be unchanged for a snapshot to still show the screen. */
export function snapshotKey(
  chapterKey: string,
  scrollTop: number,
  width: number,
  height: number,
  extra: string,
): string {
  return [chapterKey, Math.round(scrollTop), Math.round(width), Math.round(height), extra].join(
    '|',
  );
}

/**
 * Renders ``sources`` (the article and chapter navigation) at their current on-screen position
 * inside a ``viewport``-sized frame of paper. The copy is built inside ``stage`` (the reader's host)
 * so component styles apply, invisible, and removed afterwards.
 */
export async function capturePage(
  stage: HTMLElement,
  viewport: HTMLElement,
  sources: HTMLElement[],
  key: string,
): Promise<PageSnapshot> {
  const { domToCanvas } = await import('modern-screenshot');
  const vp = viewport.getBoundingClientRect();
  const width = Math.round(vp.width);
  const height = Math.round(vp.height);

  const frame = document.createElement('div');
  frame.className = 'sl-snapshot-frame sl-paper';
  // On screen but invisible and behind everything: a frame moved off screen captures as blank.
  Object.assign(frame.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: `${width}px`,
    height: `${height}px`,
    overflow: 'hidden',
    opacity: '0',
    zIndex: '-1',
    pointerEvents: 'none',
  });
  const page = document.createElement('div');
  Object.assign(page.style, { position: 'absolute', left: '0', right: '0' });
  if (sources[0]) page.style.top = `${sources[0].getBoundingClientRect().top - vp.top}px`;
  for (const source of sources) {
    const copy = source.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    copy.removeAttribute('id');
    // Verses off screen keep their space but are emptied: copying their text is most of the cost.
    const live = source.querySelectorAll<HTMLElement>('.verse');
    copy.querySelectorAll<HTMLElement>('.verse').forEach((verse, i) => {
      const r = live[i]?.getBoundingClientRect();
      if (r && (r.bottom < vp.top || r.top > vp.bottom)) {
        verse.replaceChildren();
        verse.style.height = `${r.height}px`;
        verse.style.boxSizing = 'border-box';
        verse.style.visibility = 'hidden';
      }
    });
    page.appendChild(copy);
  }
  frame.appendChild(page);
  stage.appendChild(frame);
  try {
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = await withTimeout(
      domToCanvas(frame, {
        width,
        height,
        scale,
        backgroundColor: getComputedStyle(document.documentElement)
          .getPropertyValue('--sl-paper')
          .trim(),
        // Grain is laid on below with the theme's own blend; the capture would ignore the blend.
        style: { opacity: '1', position: 'relative', zIndex: 'auto', backgroundImage: 'none' },
      }),
      CAPTURE_TIMEOUT_MS,
    );
    await addGrain(canvas, scale);
    return { canvas, key, width, height };
  } finally {
    frame.remove();
  }
}

/** Paper grain, as the live page shows it: the theme's texture in its blend mode, 384 px tiles. */
export async function addGrain(canvas: HTMLCanvasElement, scale: number): Promise<void> {
  const root = getComputedStyle(document.documentElement);
  const url = /url\(["']?([^"')]+)["']?\)/.exec(root.getPropertyValue('--sl-grain'))?.[1];
  if (!url) return;
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    return;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const blend = root.getPropertyValue('--sl-grain-blend').trim();
  ctx.save();
  ctx.globalCompositeOperation = blend === 'screen' ? 'screen' : 'multiply';
  const pattern = ctx.createPattern(img, 'repeat');
  if (pattern) {
    pattern.setTransform(new DOMMatrix().scale((384 / img.width) * scale));
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.restore();
}
