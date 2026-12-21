/**
 * The book in real 3D (WebGL, three.js): a paper page that rolls over a cylinder as it turns, and
 * a limp leather cover with thickness that bows as it opens. One directional light casts real
 * shadows: the curl onto the page beneath and onto itself, the cover onto the first page.
 *
 * Loaded on demand (dynamic import) so three.js never weighs on the first paint. If WebGL is not
 * available the reader keeps the 2D page (book-motion.ts).
 *
 * Units are CSS pixels. The camera sits at distance D in front of the screen with a field of view
 * that maps the z = 0 plane 1:1 onto the screen, so a flat page lines up exactly with the live DOM
 * under it. Page coordinates (y down) map to world as (x − W/2, H/2 − y, z).
 */

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

import type { TurnDirection } from './book-motion';
import {
  Spring,
  Vec,
  constrain,
  cornerPath,
  curlAxis,
  curlPoint,
  flexedLeaf,
  FlexedLeaf,
} from './page-geometry';
import type { PageSnapshot } from './page-snapshot';

const D = 1800; // camera distance, px (matches the 2D perspective)
const PAGE_SEGMENTS = { x: 44, y: 64 };
const SHOW_THROUGH = 0.1;
const LIFT = { x: 0.14, y: 0.035 };
/** Key light: above, to the left and in front of the reader, like a reading lamp. */
const LIGHT_DIR = new THREE.Vector3(-0.45, 0.4, 1).normalize();
/** Ambient share of a flat page's light; the key light makes up the rest so flat = exactly 1. */
const AMBIENT = 0.62;

let webglChecked: boolean | null = null;
export function webglAvailable(): boolean {
  if (webglChecked !== null) return webglChecked;
  try {
    const c = document.createElement('canvas');
    webglChecked = !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    webglChecked = false;
  }
  return webglChecked;
}

function cssColor(name: string, fallback: string): THREE.Color {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return new THREE.Color(v || fallback);
}

/** A renderer, camera and lights over ``box`` (stage coordinates), with a shadow-catching floor. */
class Scene3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly light: THREE.DirectionalLight;
  readonly floor: THREE.Mesh;
  readonly canvas: HTMLCanvasElement;

  constructor(
    stage: HTMLElement,
    readonly w: number,
    readonly h: number,
    box: { top: number; left: number },
    zIndex: number,
    floorShadow: number,
  ) {
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.VSMShadowMap;

    this.canvas = this.renderer.domElement;
    this.canvas.className = 'sl-book-3d';
    this.canvas.setAttribute('aria-hidden', 'true');
    Object.assign(this.canvas.style, {
      top: `${box.top}px`,
      left: `${box.left}px`,
      width: `${w}px`,
      height: `${h}px`,
      zIndex: String(zIndex),
    });
    stage.appendChild(this.canvas);

    const fov = (2 * Math.atan(h / 2 / D) * 180) / Math.PI;
    this.camera = new THREE.PerspectiveCamera(fov, w / h, 10, D * 3);
    this.camera.position.set(0, 0, D);

    // Physically based lights: an intensity of π gives an albedo of 1 at normal incidence, so a
    // flat page facing the reader receives AMBIENT + (1 − AMBIENT) = 1 and matches the DOM.
    const keyShare = (1 - AMBIENT) / LIGHT_DIR.z;
    this.scene.add(new THREE.AmbientLight(0xffffff, AMBIENT * Math.PI));
    this.light = new THREE.DirectionalLight(0xffffff, keyShare * Math.PI);
    this.light.position.copy(LIGHT_DIR).multiplyScalar(D);
    this.light.castShadow = true;
    const cam = this.light.shadow.camera;
    const half = Math.max(w, h);
    Object.assign(cam, {
      left: -half,
      right: half,
      top: half,
      bottom: -half,
      near: 10,
      far: D * 3,
    });
    this.light.shadow.mapSize.set(1024, 1024);
    this.light.shadow.radius = 6;
    this.light.shadow.bias = -0.0006;
    this.light.shadow.normalBias = 1.5;
    this.scene.add(this.light);

    // The page underneath: invisible except where something casts a shadow on it.
    this.floor = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 3, h * 3),
      new THREE.ShadowMaterial({ opacity: floorShadow }),
    );
    this.floor.position.z = -0.6;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      mesh.geometry?.dispose();
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : mesh.material
          ? [mesh.material]
          : [];
      for (const m of mats) {
        for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
        m.dispose();
      }
    });
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}

/** rAF loop with dt; ``frame`` returns false to stop. */
function animate(frame: (dt: number) => boolean, token: { stopped: boolean }): Promise<void> {
  return new Promise((resolve) => {
    let last = performance.now();
    const tick = (now: number) => {
      if (token.stopped) return resolve();
      const dt = (now - last) / 1000;
      last = now;
      if (frame(dt)) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
}

/** The turning page, in 3D. Same interface as the 2D Leaf. */
export class Page3D {
  private readonly s: Scene3D;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly base: Float32Array;
  private readonly corner: Vec;
  private readonly spineX: number;
  private readonly radius: number;
  private point: Vec;
  private grabbedAt: Vec | null = null;
  private run = { stopped: false };
  private gone = false;

  constructor(
    stage: HTMLElement,
    box: { top: number; left: number; width: number; height: number },
    snapshot: PageSnapshot,
    readonly direction: TurnDirection,
    grab?: Vec,
  ) {
    const w = box.width;
    const h = box.height;
    this.s = new Scene3D(stage, w, h, box, 20, 0.3);
    this.spineX = direction === 'next' ? 0 : w;
    this.corner = { x: direction === 'next' ? w : 0, y: grab && grab.y < h / 2 ? 0 : h };
    this.point = { ...this.corner };
    this.radius = Math.min(Math.max(w * 0.1, 18), 52);

    const front = new THREE.CanvasTexture(snapshot.canvas);
    front.colorSpace = THREE.SRGBColorSpace;
    front.anisotropy = 4;
    // The back of thin Bible paper: its own colour with the front's text faintly showing through.
    // Seen from behind, the texture reads mirrored, exactly as real show-through does.
    const backCanvas = document.createElement('canvas');
    backCanvas.width = snapshot.canvas.width;
    backCanvas.height = snapshot.canvas.height;
    const ctx = backCanvas.getContext('2d')!;
    ctx.fillStyle = `#${cssColor('--sl-paper', '#f7f2e7').getHexString()}`;
    ctx.fillRect(0, 0, backCanvas.width, backCanvas.height);
    ctx.globalAlpha = SHOW_THROUGH;
    ctx.drawImage(snapshot.canvas, 0, 0);
    const back = new THREE.CanvasTexture(backCanvas);
    back.colorSpace = THREE.SRGBColorSpace;

    this.geometry = new THREE.PlaneGeometry(w, h, PAGE_SEGMENTS.x, PAGE_SEGMENTS.y);
    this.base = Float32Array.from(this.geometry.attributes['position'].array as Float32Array);
    // Paper is matte: purely diffuse (Lambert). Any specular sheen greys out the night paper.
    const frontMesh = new THREE.Mesh(
      this.geometry,
      new THREE.MeshLambertMaterial({
        map: front,
        side: THREE.FrontSide,
        shadowSide: THREE.DoubleSide,
      }),
    );
    frontMesh.castShadow = true;
    frontMesh.receiveShadow = true;
    const backMesh = new THREE.Mesh(
      this.geometry,
      new THREE.MeshLambertMaterial({ map: back, side: THREE.BackSide }),
    );
    // The back lies on the front of the same sheet: receiving shadows there is only self-shadow.
    backMesh.receiveShadow = false;
    this.s.scene.add(frontMesh, backMesh);
    this.update();
  }

  drag(finger: Vec): void {
    this.run.stopped = true;
    this.grabbedAt ??= finger;
    this.point = constrain(
      {
        x: this.corner.x + finger.x - this.grabbedAt.x,
        y: this.corner.y + finger.y - this.grabbedAt.y,
      },
      this.corner,
      this.spineX,
      this.s.h,
    );
    this.update();
  }

  lift(): Promise<void> {
    if (this.grabbedAt) return Promise.resolve(); // held: it stays where the finger left it
    const sx = this.direction === 'next' ? -1 : 1;
    const sy = this.corner.y > 0 ? -1 : 1;
    const target = constrain(
      { x: this.corner.x + sx * LIFT.x * this.s.w, y: this.corner.y + sy * LIFT.y * this.s.h },
      this.corner,
      this.spineX,
      this.s.h,
    );
    const from = { ...this.point };
    const spring = new Spring(0, 0, 420);
    return this.play((dt) => {
      const moving = spring.step(1, dt);
      const t = Math.min(spring.value, 1);
      this.point = { x: from.x + (target.x - from.x) * t, y: from.y + (target.y - from.y) * t };
      this.update();
      return moving;
    });
  }

  async turn(velocity = 0): Promise<void> {
    const from = { ...this.point };
    const end = { x: 2 * this.spineX - this.corner.x, y: this.corner.y };
    const distance = Math.max(Math.hypot(end.x - from.x, end.y - from.y), 1);
    const spring = new Spring(0, Math.max(0, velocity) / distance, 120);
    await this.play((dt) => {
      const moving = spring.step(1, dt);
      this.point = cornerPath(from, this.corner, this.spineX, this.s.w, this.s.h, spring.value);
      this.update();
      return moving && spring.value < 0.995;
    });
    this.destroy();
  }

  async settle(): Promise<void> {
    const from = { ...this.point };
    const spring = new Spring(0, 0, 260);
    await this.play((dt) => {
      const moving = spring.step(1, dt);
      const t = spring.value;
      this.point = {
        x: from.x + (this.corner.x - from.x) * t,
        y: from.y + (this.corner.y - from.y) * t,
      };
      this.update();
      return moving;
    });
    this.destroy();
  }

  async dissolve(): Promise<void> {
    this.run.stopped = true;
    const a = this.s.canvas.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 180,
      fill: 'forwards',
    });
    await a.finished.catch(() => undefined);
    this.destroy();
  }

  destroy(): void {
    if (this.gone) return;
    this.gone = true;
    this.run.stopped = true;
    this.s.dispose();
  }

  private play(frame: (dt: number) => boolean): Promise<void> {
    this.run.stopped = true;
    this.run = { stopped: false };
    return animate(frame, this.run);
  }

  /** Deform the page mesh for the current corner position and draw a frame. */
  private update(): void {
    if (this.gone) return;
    const { w, h } = this.s;
    const curl = curlAxis(this.corner, this.point, this.radius);
    const pos = this.geometry.attributes['position'] as THREE.BufferAttribute;
    const out = pos.array as Float32Array;
    for (let i = 0; i < out.length; i += 3) {
      // Plane vertices are centred; page coordinates have y down from the top-left corner.
      const px = this.base[i] + w / 2;
      const py = h / 2 - this.base[i + 1];
      if (!curl) {
        out[i] = this.base[i];
        out[i + 1] = this.base[i + 1];
        out[i + 2] = 0;
        continue;
      }
      const q = curlPoint(px, py, curl);
      out[i] = q.x - w / 2;
      out[i + 1] = h / 2 - q.y;
      out[i + 2] = q.z;
    }
    pos.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.s.render();
  }
}

/** Draws the cover's face: leather, a spine shadow, a blind-stamped frame and the foil title. */
function coverArt(
  w: number,
  h: number,
  scale: number,
  title: string,
  subtitle: string,
  grain: HTMLImageElement,
): { color: HTMLCanvasElement; foil: HTMLCanvasElement } {
  const cw = Math.round(w * scale);
  const ch = Math.round(h * scale);
  const color = document.createElement('canvas');
  color.width = cw;
  color.height = ch;
  const c = color.getContext('2d')!;
  c.fillStyle = `#${cssColor('--sl-cover', '#5c2a20').getHexString()}`;
  c.fillRect(0, 0, cw, ch);
  c.globalCompositeOperation = 'multiply';
  const pattern = c.createPattern(grain, 'repeat');
  if (pattern) {
    pattern.setTransform(new DOMMatrix().scale((200 / grain.width) * scale));
    c.fillStyle = pattern;
    c.fillRect(0, 0, cw, ch);
  }
  const spine = c.createLinearGradient(0, 0, cw * 0.12, 0);
  spine.addColorStop(0, 'rgba(0,0,0,0.45)');
  spine.addColorStop(0.4, 'rgba(0,0,0,0.12)');
  spine.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = spine;
  c.fillRect(0, 0, cw, ch);
  c.globalCompositeOperation = 'source-over';

  // Blind-stamped double rule: pressed in, so a dark line with a faint light edge below it.
  const inset = (px: number) => px * scale;
  const rule = (x: number, y: number, rw: number, rh: number) => {
    c.strokeStyle = 'rgba(0,0,0,0.5)';
    c.lineWidth = inset(1.2);
    c.strokeRect(x, y, rw, rh);
    c.strokeStyle = 'rgba(255,255,255,0.07)';
    c.strokeRect(x, y + inset(1), rw, rh);
  };
  rule(inset(34), inset(30), cw - inset(60), ch - inset(60));
  rule(inset(41), inset(37), cw - inset(74), ch - inset(74));

  // The title is stamped in gold foil; the foil mask marks it metallic and smooth for the light.
  const foil = document.createElement('canvas');
  foil.width = cw;
  foil.height = ch;
  const f = foil.getContext('2d')!;
  f.fillStyle = '#000';
  f.fillRect(0, 0, cw, ch);
  const gold = `#${cssColor('--sl-cover-ink', '#dcb86c').getHexString()}`;
  const centre = cw / 2 + inset(4);
  for (const [ctx, fill] of [
    [c, gold],
    [f, '#fff'],
  ] as const) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = fill;
    ctx.font = `700 ${inset(34)}px 'Noto Sans Telugu', sans-serif`;
    ctx.fillText(title, centre, ch / 2 - inset(12));
    ctx.font = `400 ${inset(14)}px 'Noto Sans Telugu', sans-serif`;
    ctx.fillText(subtitle, centre, ch / 2 + inset(34));
  }
  return { color, foil };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** Book proportions, px: page block, board thickness, board overhang, spine width. */
const BOOK = { block: 44, board: 6, overhang: 7, spine: 9 };
const LEAVES = 3; // two blank flyleaves, then the title page
const LEAF_SEGMENTS = 32;
const COVER_SEGMENTS = 48;
/** Timeline of the opening, seconds from the moment the book is opened. */
const INTRO = {
  leafDelays: [0.34, 0.52, 0.74],
  cameraStart: 0.3,
  cameraDuration: 2.0,
  fadeFrom: 0.88, // of the camera move: hand over to the real page underneath
};
/** First shot: the closed Bible on a desk, seen from the reader's chair. */
const SHOT = { pitch: (50 * Math.PI) / 180, yaw: (22 * Math.PI) / 180, distance: 2.05 };

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function canvasOf(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return [c, c.getContext('2d')!];
}

/** Plain paper, the colour of the theme's page. */
function paper(w: number, h: number, scale: number): HTMLCanvasElement {
  const [c, ctx] = canvasOf(w * scale, h * scale);
  ctx.fillStyle = `#${cssColor('--sl-paper', '#f7f2e7').getHexString()}`;
  ctx.fillRect(0, 0, c.width, c.height);
  return c;
}

/** The title page: the name of the book, a short rule and the imprint, in the page's ink. */
function titlePage(
  w: number,
  h: number,
  scale: number,
  title: string,
  subtitle: string,
  showThrough = 1,
): HTMLCanvasElement {
  const c = paper(w, h, scale);
  const ctx = c.getContext('2d')!;
  ctx.globalAlpha = showThrough;
  ctx.fillStyle = `#${cssColor('--sl-ink', '#1c1814').getHexString()}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const x = c.width / 2;
  const y = c.height * 0.36;
  ctx.font = `700 ${30 * scale}px 'Noto Sans Telugu', sans-serif`;
  ctx.fillText(title, x, y);
  ctx.fillRect(x - 18 * scale, y + 34 * scale, 36 * scale, Math.max(1, scale));
  ctx.font = `400 ${13 * scale}px 'Noto Sans Telugu', sans-serif`;
  ctx.fillText(subtitle, x, y + 62 * scale);
  return c;
}

/**
 * Gilded page edges: many thin sheets, each catching the light a little differently. ``across``
 * says which texture axis crosses the sheets (u on the fore edge, v on the head and tail).
 */
function gilt(across: 'u' | 'v'): THREE.CanvasTexture {
  const n = 256;
  const [c, ctx] = across === 'u' ? canvasOf(n, 4) : canvasOf(4, n);
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < n; i++) {
    const k = 0.78 + rand() * 0.3;
    ctx.fillStyle = `rgb(${Math.round(206 * k)},${Math.round(164 * k)},${Math.round(86 * k)})`;
    if (across === 'u') ctx.fillRect(i, 0, 1, 4);
    else ctx.fillRect(0, i, 4, 1);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Where a sheet's vertex goes: hinge-relative centreline point k, offset ``thick`` along its normal. */
function placeSheet(
  geometry: THREE.BufferGeometry,
  base: Float32Array,
  width: number,
  segments: number,
  leaf: FlexedLeaf,
  hingeX: number,
  hingeZ: number,
  thickness = 0,
): void {
  const pos = geometry.attributes['position'] as THREE.BufferAttribute;
  const out = pos.array as Float32Array;
  for (let i = 0; i < out.length; i += 3) {
    const k = Math.round(((base[i] + width / 2) / width) * segments);
    const a = leaf.angle[k];
    const thick = thickness ? base[i + 2] + thickness / 2 : 0;
    out[i] = hingeX + leaf.x[k] - Math.sin(a) * thick;
    out[i + 1] = base[i + 1];
    out[i + 2] = hingeZ + leaf.z[k] + Math.cos(a) * thick;
  }
  pos.needsUpdate = true;
  geometry.computeVertexNormals();
}

interface Leaf3D {
  geometry: THREE.PlaneGeometry;
  base: Float32Array;
  spring: Spring;
}

/**
 * Opening the Bible, in 3D. The closed book lies on a desk, seen from the reader's chair: leather
 * boards, a spine, a gilded page block. On ``open`` the cover swings up through the vertical and
 * over, two flyleaves and the title page follow it (each bending as it turns, paper more than
 * board), and the camera comes down over the book until its first page fills the screen exactly
 * where the real page is. Then the scene hands over to the page underneath.
 */
export class BookIntro {
  private s!: Scene3D;
  private w = 0;
  private h = 0;
  private cover!: { geometry: THREE.BoxGeometry; base: Float32Array; spring: Spring };
  private leaves: Leaf3D[] = [];
  private pageTop!: THREE.MeshLambertMaterial;
  private run = { stopped: false };
  private opening: Promise<void> | null = null;
  private gone = false;

  private constructor() {}

  /** Builds the closed book over ``stage``; resolves once it is drawn (textures and font ready). */
  static async create(stage: HTMLElement, title: string, subtitle: string): Promise<BookIntro> {
    const intro = new BookIntro();
    const w = (intro.w = stage.clientWidth);
    const h = (intro.h = stage.clientHeight);
    const [grain] = await Promise.all([
      loadImage('/textures/leather-grain.webp'),
      document.fonts?.load(`700 34px 'Noto Sans Telugu'`, title).catch(() => undefined),
    ]);
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const { block: T, board: B, overhang: O, spine: S } = BOOK;
    const cw = w + O;
    const ch = h + 2 * O;

    const s = (intro.s = new Scene3D(stage, w, h, { top: 0, left: 0 }, 30, 0.4));
    s.canvas.style.pointerEvents = 'auto';
    s.canvas.style.background = document.documentElement.classList.contains('ion-palette-dark')
      ? 'radial-gradient(120% 85% at 55% 45%, #221c17 0%, #110e0b 60%, #060504 100%)'
      : 'radial-gradient(120% 85% at 55% 45%, #ebe3d4 0%, #cdc1ab 62%, #a8997f 100%)';
    s.canvas.addEventListener('pointerdown', () => intro.destroy(), { once: true });
    s.floor.position.z = -T - B - 0.5;
    const sc = s.light.shadow.camera;
    Object.assign(sc, { left: -2.2 * w, right: 1.6 * w, top: 1.4 * h, bottom: -1.4 * h });
    sc.updateProjectionMatrix();
    const pmrem = new THREE.PMREMGenerator(s.renderer);
    // The room's soft light, reflected only by what shines (foil, gilt, leather sheen): paper stays
    // purely diffuse so the open page lands on exactly the colour of the real one.
    const room = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    const shine = (m: THREE.MeshStandardMaterial) => {
      m.envMap = room;
      m.envMapIntensity = 0.35;
      return m;
    };

    const tex = (canvas: HTMLCanvasElement, srgb = true) => {
      const t = new THREE.CanvasTexture(canvas);
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      return t;
    };
    const bump = new THREE.Texture(grain);
    bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
    bump.repeat.set(cw / 200, ch / 200);
    bump.needsUpdate = true;
    const leather = (art: { color: HTMLCanvasElement; foil: HTMLCanvasElement }) => {
      const foil = tex(art.foil, false);
      const m = new THREE.MeshStandardMaterial({
        map: tex(art.color),
        bumpMap: bump,
        bumpScale: 1.4,
        roughness: 0.62,
        roughnessMap: foil,
        metalnessMap: foil, // gold foil is metal; leather is not
        metalness: 1,
      });
      m.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <roughnessmap_fragment>',
          `float roughnessFactor = roughness;
           #ifdef USE_ROUGHNESSMAP
             roughnessFactor = mix(0.62, 0.28, texture2D(roughnessMap, vRoughnessMapUv).g);
           #endif`,
        );
      };
      return shine(m);
    };
    const front = leather(coverArt(cw, ch, scale, title, subtitle, grain));
    const plain = leather(coverArt(cw, ch, scale, '', '', grain));
    const edge = shine(
      new THREE.MeshStandardMaterial({
        color: cssColor('--sl-cover', '#5c2a20').multiplyScalar(0.7),
        roughness: 0.7,
      }),
    );
    const endpaper = new THREE.MeshLambertMaterial({ map: tex(paper(64, 64, 1)) });
    const giltU = new THREE.MeshStandardMaterial({
      map: gilt('u'),
      metalness: 0.55,
      roughness: 0.42,
    });
    const giltV = new THREE.MeshStandardMaterial({
      map: gilt('v'),
      metalness: 0.55,
      roughness: 0.42,
    });
    intro.pageTop = new THREE.MeshLambertMaterial({ map: tex(paper(w, h, 1)) });

    const add = (mesh: THREE.Mesh, x: number, z: number) => {
      mesh.position.set(x, 0, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      s.scene.add(mesh);
      return mesh;
    };
    // Box faces: +x, −x, +y, −y, +z (up, toward the reader), −z.
    add(
      new THREE.Mesh(new THREE.BoxGeometry(w, h, T), [
        giltU,
        giltU,
        giltV,
        giltV,
        intro.pageTop,
        endpaper,
      ]),
      0,
      -T / 2,
    );
    add(
      new THREE.Mesh(new THREE.BoxGeometry(cw, ch, B), [edge, edge, edge, edge, endpaper, plain]),
      -w / 2 + cw / 2,
      -T - B / 2,
    );
    add(new THREE.Mesh(new THREE.BoxGeometry(S, ch, T + 2 * B), edge), -w / 2 - S / 2, -T / 2);

    const coverGeometry = new THREE.BoxGeometry(cw, ch, B, COVER_SEGMENTS, 1, 1);
    intro.cover = {
      geometry: coverGeometry,
      base: Float32Array.from(coverGeometry.attributes['position'].array as Float32Array),
      spring: new Spring(0, 0, 46), // a board: heavy, slow to start
    };
    add(new THREE.Mesh(coverGeometry, [edge, edge, edge, edge, front, endpaper]), 0, 0);

    const lw = w - 3;
    const lh = h - 4;
    for (let i = 0; i < LEAVES; i++) {
      const geometry = new THREE.PlaneGeometry(lw, lh, LEAF_SEGMENTS, 1);
      const isTitle = i === LEAVES - 1;
      const faceUp = isTitle ? titlePage(lw, lh, scale, title, subtitle) : paper(lw, lh, 1);
      const faceDown = isTitle
        ? titlePage(lw, lh, scale, title, subtitle, SHOW_THROUGH)
        : paper(lw, lh, 1);
      const up = new THREE.Mesh(
        geometry,
        new THREE.MeshLambertMaterial({ map: tex(faceUp), side: THREE.FrontSide }),
      );
      const down = new THREE.Mesh(
        geometry,
        new THREE.MeshLambertMaterial({ map: tex(faceDown), side: THREE.BackSide }),
      );
      up.castShadow = true;
      up.receiveShadow = true;
      down.receiveShadow = false;
      s.scene.add(up, down);
      intro.leaves.push({
        geometry,
        base: Float32Array.from(geometry.attributes['position'].array as Float32Array),
        spring: new Spring(0, 0, 72), // paper: light and quick, but it bends
      });
    }

    intro.render(0);
    s.canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' });
    return intro;
  }

  /** Opens the book onto ``page`` (a picture of the screen it lands on), then removes itself. */
  /** The picture of the screen the book lands on; may arrive while the book is already opening. */
  setPage(page: HTMLCanvasElement): void {
    if (this.gone) return;
    const map = new THREE.CanvasTexture(page);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    this.pageTop.map?.dispose();
    this.pageTop.map = map;
    this.pageTop.needsUpdate = true;
  }

  /** Opens the book (onto ``page``, if given), then removes itself. */
  open(page?: HTMLCanvasElement): Promise<void> {
    if (this.opening) return this.opening;
    if (page) this.setPage(page);
    let t = 0;
    this.run = { stopped: false };
    this.opening = animate((dt) => {
      // Real time, so a slow phone drops frames instead of playing in slow motion. A long gap
      // (the tab was hidden) is clamped so the book doesn't jump straight to the end.
      t += Math.min(dt, 0.1);
      this.cover.spring.step(Math.PI, dt);
      this.leaves.forEach((leaf, i) => {
        if (t > INTRO.leafDelays[i]) leaf.spring.step(Math.PI, dt);
      });
      const c = Math.min(1, Math.max(0, (t - INTRO.cameraStart) / INTRO.cameraDuration));
      this.render(easeInOutCubic(c));
      if (c > INTRO.fadeFrom) {
        this.s.canvas.style.opacity = String(1 - (c - INTRO.fadeFrom) / (1 - INTRO.fadeFrom));
      }
      return c < 1;
    }, this.run).then(() => this.destroy());
    return this.opening;
  }

  destroy(): void {
    if (this.gone) return;
    this.gone = true;
    this.run.stopped = true;
    this.s?.dispose();
  }

  /** Bends and places the cover and leaves for their springs' current angles. */
  private pose(): void {
    const { board: B, overhang: O } = BOOK;
    const hingeX = -this.w / 2;
    const c = this.cover;
    const board = flexedLeaf(
      c.spring.value,
      c.spring.velocity,
      0.02,
      COVER_SEGMENTS,
      this.w + O,
      0.25,
    );
    placeSheet(c.geometry, c.base, this.w + O, COVER_SEGMENTS, board, hingeX, 0, B);
    const n = this.leaves.length;
    this.leaves.forEach((leaf, i) => {
      const theta = leaf.spring.value;
      // Stacked on the right, top leaf first; on the left, the first turned lies lowest.
      const z = lerp(0.6 * (n - i), 0.6 * (i + 1), Math.min(1, Math.max(0, theta / Math.PI)));
      const shape = flexedLeaf(theta, leaf.spring.velocity, 0.12, LEAF_SEGMENTS, this.w - 3);
      placeSheet(leaf.geometry, leaf.base, this.w - 3, LEAF_SEGMENTS, shape, hingeX + 1, z);
    });
  }

  /** Camera at progress ``e`` (0: the first shot, 1: straight over the first page, 1:1). */
  private render(e: number): void {
    if (this.gone) return;
    this.pose();
    const pitch = lerp(SHOT.pitch, 0, e);
    const yaw = lerp(SHOT.yaw, 0, e);
    const dist = lerp(SHOT.distance * D, D, e);
    const target = new THREE.Vector3(
      lerp(-0.04 * this.w, 0, e),
      lerp(0.05 * this.h, 0, e),
      lerp(-BOOK.block / 2, 0, e),
    );
    const cam = this.s.camera;
    cam.up.set(0, 1, 0);
    cam.position.set(
      target.x + dist * Math.sin(pitch) * Math.sin(yaw),
      target.y - dist * Math.sin(pitch) * Math.cos(yaw),
      target.z + dist * Math.cos(pitch),
    );
    cam.lookAt(target);
    this.s.render();
  }
}
