/**
 * Book motion: the page that curls over when the reader changes chapter, and the cover that opens
 * once per launch. The shapes come from page-geometry.ts (crease, mirrored flap, spine constraint,
 * spring); this file only turns them into DOM, one frame at a time.
 *
 * The turning page is a static copy of what was on screen. It lies over the reading area while the
 * next chapter loads and renders underneath, then curls away to reveal it. The live page never
 * waits on the animation: if anything here fails, navigation still happens.
 */

import {
  Fold,
  Spring,
  Vec,
  bentCover,
  boardBrightness,
  constrain,
  cornerPath,
  creaseShadow,
  fold,
} from './page-geometry';

export type TurnDirection = 'next' | 'prev';

/** How far into the turn a tap lifts the corner, as instant acknowledgement. */
const LIFT = { x: 0.14, y: 0.035 };
/** Thin Bible paper: the text of the front shows faintly, mirrored, on the back of the leaf. */
const SHOW_THROUGH = 0.1;
/** Perspective for the cover board, in px (CSS perspective()). */
const PERSPECTIVE = 1800;
const COVER_OPEN_DEG = 100;
/** Strips the leather cover is built from: enough for a smooth bow on a phone. */
const COVER_STRIPS = 14;

let motionPreference: 'system' | 'on' | 'off' = 'system';

/** The reader's own choice (Settings → Animations), which overrides the phone's Reduce Motion. */
export function setMotionPreference(preference: 'system' | 'on' | 'off'): void {
  motionPreference = preference;
}

export function prefersReducedMotion(): boolean {
  if (motionPreference === 'on') return false;
  if (motionPreference === 'off') return true;
  return (
    typeof window !== 'undefined' &&
    !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}

/** Where `inner` sits inside `stage`, in stage coordinates. */
function rectIn(stage: HTMLElement, inner: HTMLElement) {
  const s = stage.getBoundingClientRect();
  const r = inner.getBoundingClientRect();
  return { top: r.top - s.top, left: r.left - s.left, width: r.width, height: r.height };
}

/**
 * A copy that can sit next to the original: no ids or focus stops. Verses entirely outside the
 * visible area keep their space but are not painted, which keeps each animation frame cheap.
 */
function inertClone(source: HTMLElement, viewport: DOMRect): HTMLElement {
  const copy = source.cloneNode(true) as HTMLElement;
  for (const el of [copy, ...Array.from(copy.querySelectorAll<HTMLElement>('*'))]) {
    el.removeAttribute('id');
    el.removeAttribute('tabindex');
    el.removeAttribute('aria-describedby');
    el.removeAttribute('role');
  }
  const live = source.querySelectorAll<HTMLElement>('.verse');
  const copies = copy.querySelectorAll<HTMLElement>('.verse');
  live.forEach((verse, i) => {
    const r = verse.getBoundingClientRect();
    if (r.bottom < viewport.top || r.top > viewport.bottom) copies[i].style.visibility = 'hidden';
  });
  return copy;
}

const polygon = (points: Vec[]) =>
  points.length < 3
    ? 'polygon(0 0, 0 0, 0 0)'
    : `polygon(${points.map((p) => `${p.x.toFixed(2)}px ${p.y.toFixed(2)}px`).join(',')})`;

/** Runs ``frame(dt)`` on every animation frame until it returns false or ``stop()`` is called. */
class FrameLoop {
  private id = 0;
  private last = 0;
  private done: (() => void) | null = null;

  run(frame: (dtSeconds: number) => boolean): Promise<void> {
    this.stop();
    return new Promise((resolve) => {
      this.done = resolve;
      this.last = performance.now();
      const tick = (now: number) => {
        const dt = (now - this.last) / 1000;
        this.last = now;
        if (frame(dt)) this.id = requestAnimationFrame(tick);
        else this.finish();
      };
      this.id = requestAnimationFrame(tick);
    });
  }

  stop(): void {
    cancelAnimationFrame(this.id);
    this.finish();
  }

  private finish(): void {
    const done = this.done;
    this.done = null;
    done?.();
  }
}

/** The page being turned. */
export class Leaf {
  private readonly root: HTMLElement;
  private readonly front: HTMLElement;
  private readonly frontLight: HTMLElement;
  private readonly flapWrap: HTMLElement;
  private readonly flap: HTMLElement;
  private readonly flapLight: HTMLElement;
  private readonly under: HTMLElement;
  private readonly underLight: HTMLElement;
  private readonly w: number;
  private readonly h: number;
  private readonly diag: number;
  /** The grabbed corner and the spine it is bound to. */
  private readonly corner: Vec;
  private readonly spineX: number;
  private point: Vec;
  private grabbedAt: Vec | null = null;
  private readonly loop = new FrameLoop();
  private gone = false;

  constructor(
    stage: HTMLElement,
    viewport: HTMLElement,
    sources: HTMLElement[],
    readonly direction: TurnDirection,
    /** Where the finger first touched, in viewport coordinates; a tap turns from the bottom. */
    grab?: Vec,
  ) {
    const box = rectIn(stage, viewport);
    this.w = box.width;
    this.h = box.height;
    this.diag = Math.hypot(this.w, this.h);
    // Next: the right edge is free and the spine is on the left. Back: mirrored.
    this.spineX = direction === 'next' ? 0 : this.w;
    const freeX = direction === 'next' ? this.w : 0;
    this.corner = { x: freeX, y: grab && grab.y < this.h / 2 ? 0 : this.h };
    this.point = { ...this.corner };

    const el = (cls: string) => {
      const e = document.createElement('div');
      e.className = cls;
      return e;
    };
    this.root = el('sl-leaf-stage');
    this.root.setAttribute('aria-hidden', 'true');
    this.root.inert = true;
    Object.assign(this.root.style, {
      top: `${box.top}px`,
      left: `${box.left}px`,
      width: `${this.w}px`,
      height: `${this.h}px`,
    });

    const visible = viewport.getBoundingClientRect();
    const copyPage = (opacity = 1) => {
      const page = el('sl-leaf-page');
      if (sources[0]) page.style.top = `${rectIn(viewport, sources[0]).top}px`;
      if (opacity < 1) page.style.opacity = String(opacity);
      for (const source of sources) page.appendChild(inertClone(source, visible));
      return page;
    };
    const light = (side: string) => {
      const e = el(`sl-crease-light ${side}`);
      Object.assign(e.style, { width: `${2 * this.diag}px`, height: `${2 * this.diag}px` });
      return e;
    };

    // Beneath: the shadow the curl throws onto the next page, inside the uncovered region.
    this.under = el('sl-leaf-under');
    this.underLight = light('under');
    this.under.appendChild(this.underLight);

    // The part of the page still lying flat, darkening where it bends up into the curl.
    this.front = el('sl-leaf sl-paper');
    this.frontLight = light('front');
    this.front.append(copyPage(), this.frontLight);

    // The curled-over part: the back of the paper, mirrored across the crease.
    this.flapWrap = el('sl-flap-wrap');
    this.flap = el('sl-flap sl-paper');
    this.flapLight = light('flap');
    this.flap.append(copyPage(SHOW_THROUGH), this.flapLight);
    this.flapWrap.appendChild(this.flap);

    this.root.append(this.under, this.front, this.flapWrap);
    stage.appendChild(this.root);
    this.render();
  }

  /** Follow a finger (viewport coordinates). The corner moves with it, held by the binding. */
  drag(finger: Vec): void {
    this.loop.stop();
    this.grabbedAt ??= finger;
    const p = {
      x: this.corner.x + finger.x - this.grabbedAt.x,
      y: this.corner.y + finger.y - this.grabbedAt.y,
    };
    this.point = constrain(p, this.corner, this.spineX, this.h);
    this.render();
  }

  /** Immediate acknowledgement of a tap: the corner lifts a little. */
  lift(): Promise<void> {
    if (this.grabbedAt) return Promise.resolve(); // held: it stays where the finger left it
    const sx = this.direction === 'next' ? -1 : 1;
    const sy = this.corner.y > 0 ? -1 : 1;
    const target = constrain(
      {
        x: this.corner.x + sx * LIFT.x * this.w,
        y: this.corner.y + sy * LIFT.y * this.h,
      },
      this.corner,
      this.spineX,
      this.h,
    );
    const from = { ...this.point };
    const spring = new Spring(0, 0, 420);
    return this.loop.run((dt) => {
      const moving = spring.step(1, dt);
      const t = Math.min(spring.value, 1);
      this.point = { x: from.x + (target.x - from.x) * t, y: from.y + (target.y - from.y) * t };
      this.render();
      return moving;
    });
  }

  /**
   * Complete the turn from wherever the corner is, then remove the leaf. ``velocity`` is the
   * finger's speed toward the spine in px/s, so a flick carries through.
   */
  async turn(velocity = 0): Promise<void> {
    const from = { ...this.point };
    const end = { x: 2 * this.spineX - this.corner.x, y: this.corner.y };
    const distance = Math.max(Math.hypot(end.x - from.x, end.y - from.y), 1);
    const spring = new Spring(0, Math.max(0, velocity) / distance, 120);
    await this.loop.run((dt) => {
      const moving = spring.step(1, dt);
      this.point = cornerPath(from, this.corner, this.spineX, this.w, this.h, spring.value);
      this.render();
      // Done once the page is past the spine; no need to wait for the spring's last fractions.
      return moving && spring.value < 0.995;
    });
    this.destroy();
  }

  /** Lay the page back down (a swipe let go too early), then remove the leaf. */
  async settle(): Promise<void> {
    const from = { ...this.point };
    const spring = new Spring(0, 0, 260);
    await this.loop.run((dt) => {
      const moving = spring.step(1, dt);
      const t = spring.value;
      this.point = {
        x: from.x + (this.corner.x - from.x) * t,
        y: from.y + (this.corner.y - from.y) * t,
      };
      this.render();
      return moving;
    });
    this.destroy();
  }

  /** Reduced motion: the old page dissolves into the new one, with no movement. */
  async dissolve(): Promise<void> {
    this.loop.stop();
    const a = this.root.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 180,
      easing: 'ease',
      fill: 'forwards',
    });
    await a.finished.catch(() => undefined);
    this.destroy();
  }

  destroy(): void {
    if (this.gone) return;
    this.gone = true;
    this.loop.stop();
    this.root.remove();
  }

  private render(): void {
    const f: Fold | null = fold(this.w, this.h, this.corner, this.point);
    if (!f) {
      this.front.style.clipPath = 'none';
      this.flapWrap.style.visibility = 'hidden';
      this.under.style.visibility = 'hidden';
      return;
    }
    this.flapWrap.style.visibility = 'visible';
    this.under.style.visibility = 'visible';

    this.front.style.clipPath = polygon(f.flat);
    this.under.style.clipPath = polygon(f.turned);
    this.flap.style.clipPath = polygon(f.turned);
    this.flapWrap.style.transform = `matrix(${f.mirror.map((v) => v.toFixed(5)).join(',')})`;

    // Every shading layer is centred on the crease and rotated to its normal, so its gradient
    // runs straight across the fold; its width follows how far the page has lifted.
    const shadow = creaseShadow(f.lift, this.w);
    const place = `translate(${(f.m.x - this.diag).toFixed(2)}px, ${(f.m.y - this.diag).toFixed(2)}px) rotate(${f.angle.toFixed(5)}rad)`;
    for (const layer of [this.frontLight, this.flapLight, this.underLight]) {
      layer.style.transform = place;
      layer.style.setProperty('--crease', `${shadow.toFixed(1)}px`);
    }
  }
}

/**
 * The closed Bible, shown while the first chapter of a launch loads; then it opens about the spine.
 * The cover is limp leather: it is built from thin strips chained in 3D, and while it swings its
 * free end lags behind (page-geometry.bentCover), so it bows and then lies straight. Each strip is
 * lit by its own angle (Lambert), and the cover's shadow falls just past its projected free edge.
 * Tapping it opens it at once.
 */
export class Cover {
  private readonly root: HTMLElement;
  private readonly strips: HTMLElement[] = [];
  private readonly shades: HTMLElement[] = [];
  private readonly cast: HTMLElement;
  private readonly width: number;
  private readonly loop = new FrameLoop();
  private opening: Promise<void> | null = null;
  private gone = false;

  constructor(stage: HTMLElement, title: string, subtitle: string) {
    const el = (cls: string) => {
      const e = document.createElement('div');
      e.className = cls;
      return e;
    };
    this.root = el('sl-cover-stage');
    this.root.setAttribute('aria-hidden', 'true');
    // The reader looks at the middle of the screen.
    this.root.style.perspective = `${PERSPECTIVE}px`;
    this.root.style.perspectiveOrigin = '50% 50%';
    stage.appendChild(this.root);
    this.width = Math.max(this.root.clientWidth, 1);
    const stripWidth = this.width / COVER_STRIPS;

    // The face of the cover, drawn once per strip and shifted so the strips join seamlessly.
    const face = () => {
      const art = el('sl-cover-art');
      art.style.width = `${this.width}px`;
      const frame = el('sl-cover-frame');
      const heading = document.createElement('span');
      heading.className = 'sl-cover-title';
      heading.lang = 'te';
      heading.textContent = title;
      const sub = document.createElement('span');
      sub.className = 'sl-cover-sub';
      sub.textContent = subtitle;
      frame.append(heading, sub);
      art.appendChild(frame);
      return art;
    };

    this.cast = el('sl-cover-cast');
    this.root.appendChild(this.cast);
    let parent: HTMLElement = this.root;
    for (let i = 0; i < COVER_STRIPS; i++) {
      const strip = el('sl-cover-strip');
      strip.style.width = `${stripWidth}px`;
      strip.style.left = i === 0 ? '0' : `${stripWidth}px`; // each hangs off the previous one's edge
      const pane = el('sl-cover-pane');
      pane.style.width = `${stripWidth + 1}px`; // 1px overlap: no hairline seams
      const art = face();
      art.style.left = `${-i * stripWidth}px`;
      const shade = el('sl-cover-shade');
      pane.append(art, shade);
      strip.appendChild(pane);
      parent.appendChild(strip);
      parent = strip;
      this.strips.push(strip);
      this.shades.push(shade);
    }
    this.root.addEventListener('pointerdown', () => this.skip(), { once: true });
    this.render(0, 0);
  }

  open(): Promise<void> {
    if (this.opening) return this.opening;
    const spring = new Spring(0, 0, 60); // heavier than a page
    const target = (COVER_OPEN_DEG * Math.PI) / 180;
    this.opening = this.loop
      .run((dt) => {
        const moving = spring.step(target, dt);
        this.render(spring.value, spring.velocity);
        return moving && spring.value < target * 0.995;
      })
      .then(() => this.destroy());
    return this.opening;
  }

  skip(): void {
    this.destroy();
  }

  destroy(): void {
    if (this.gone) return;
    this.gone = true;
    this.loop.stop();
    this.root.remove();
  }

  private render(theta: number, omega: number): void {
    const bent = bentCover(theta, omega, COVER_STRIPS, this.width, PERSPECTIVE, this.width / 2);
    for (let i = 0; i < COVER_STRIPS; i++) {
      this.strips[i].style.transform = `rotateY(${(-bent.relative[i]).toFixed(5)}rad)`;
      this.shades[i].style.opacity = (1 - boardBrightness(bent.absolute[i])).toFixed(3);
    }
    // The page beyond the cover's edge lies in its shadow, strongest while the cover is close.
    const near = Math.max(0, Math.cos(theta)) * Math.min(1, theta * 4);
    this.cast.style.transform = `translateX(${bent.edgeX.toFixed(1)}px)`;
    this.cast.style.opacity = near.toFixed(3);
  }
}
