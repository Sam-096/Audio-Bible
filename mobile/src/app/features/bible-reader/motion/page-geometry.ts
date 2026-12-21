/**
 * Geometry of a paper page being turned, and the physics that moves it.
 *
 * Model (all in page pixels, origin top-left, page W × H):
 *
 * - The reader grabs a corner C on the free edge and drags it to P. Paper does not stretch, so the
 *   crease is the set of points equidistant from C and P: the perpendicular bisector of CP. With
 *   M = (C + P) / 2 and unit normal n = (C − P) / |C − P|, a page point X lies on the turned-over
 *   part when (X − M) · n > 0.
 * - The turned-over part (the flap) is that region mirrored across the crease:
 *   X' = X − 2((X − M) · n) n, i.e. the affine map (I − 2nnᵀ) X + 2(M · n) n.
 * - The page is bound at the spine, so the distance from the corner to each end of the spine never
 *   changes while it folds: |P − S_top| ≤ |C − S_top| and |P − S_bottom| ≤ |C − S_bottom|. A drag
 *   beyond that is projected back onto the circle (the page pulls taut against the binding).
 * - Turned completely, P is C mirrored across the spine and the crease lies on the spine.
 *
 * A release is a damped spring on the turn's progress, so the page keeps the speed of the flick
 * and settles without a visible overshoot (damping ratio just under 1).
 */

export interface Vec {
  x: number;
  y: number;
}

export interface Fold {
  /** Crease midpoint and unit normal (pointing toward the turned-over side). */
  m: Vec;
  n: Vec;
  /** |C − P|: how far the corner has travelled. 0 = flat. */
  lift: number;
  /** The part of the page still lying flat, as a polygon in page coordinates. */
  flat: Vec[];
  /** The part that has turned over, before mirroring (also where the page beneath shows). */
  turned: Vec[];
  /** CSS matrix(a, b, c, d, e, f) that mirrors page coordinates across the crease. */
  mirror: [number, number, number, number, number, number];
  /** Crease angle (radians) of the normal n, for orienting shading across the crease. */
  angle: number;
}

const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y;
const len = (a: Vec): number => Math.hypot(a.x, a.y);

/** Sutherland–Hodgman: the part of a convex polygon where side(X) ≤ 0. */
export function clipHalfPlane(poly: Vec[], side: (p: Vec) => number): Vec[] {
  const out: Vec[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const sa = side(a);
    const sb = side(b);
    if (sa <= 0) out.push(a);
    if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) {
      const t = sa / (sa - sb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

/** Mirror of point p across the line through m with unit normal n. */
export function reflect(p: Vec, m: Vec, n: Vec): Vec {
  const d = 2 * dot(sub(p, m), n);
  return { x: p.x - d * n.x, y: p.y - d * n.y };
}

/**
 * The fold for corner C dragged to P on a W × H page. Returns null while the page lies flat
 * (the corner has not moved).
 */
export function fold(w: number, h: number, c: Vec, p: Vec): Fold | null {
  const d = sub(c, p);
  const lift = len(d);
  if (lift < 0.5) return null;
  const n = { x: d.x / lift, y: d.y / lift };
  const m = { x: (c.x + p.x) / 2, y: (c.y + p.y) / 2 };
  const page: Vec[] = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
  const side = (x: Vec) => dot(sub(x, m), n);
  const k = 2 * dot(m, n);
  return {
    m,
    n,
    lift,
    flat: clipHalfPlane(page, side),
    turned: clipHalfPlane(page, (x) => -side(x)),
    mirror: [
      1 - 2 * n.x * n.x,
      -2 * n.x * n.y,
      -2 * n.x * n.y,
      1 - 2 * n.y * n.y,
      k * n.x,
      k * n.y,
    ],
    angle: Math.atan2(n.y, n.x),
  };
}

/**
 * Keep the dragged corner where a page bound at the spine can actually reach: within its original
 * distance of both spine ends. ``spineX`` is 0 when the spine is on the left, W when on the right.
 */
export function constrain(p: Vec, c: Vec, spineX: number, h: number): Vec {
  let q = p;
  for (const s of [
    { x: spineX, y: 0 },
    { x: spineX, y: h },
  ]) {
    const r = len(sub(c, s));
    const v = sub(q, s);
    const dist = len(v);
    if (dist > r) q = { x: s.x + (v.x / dist) * r, y: s.y + (v.y / dist) * r };
  }
  return q;
}

/**
 * Where the corner travels during a turn, for progress t from 0 (at ``from``) to 1 (turned: the
 * corner mirrored across the spine). The corner rises on a sine arc, as a page lifted by its edge
 * does under its own stiffness, and is kept on the reachable side of the binding.
 */
export function cornerPath(
  from: Vec,
  c: Vec,
  spineX: number,
  w: number,
  h: number,
  t: number,
): Vec {
  const end = { x: 2 * spineX - c.x, y: c.y };
  const towardTop = c.y > h / 2 ? -1 : 1; // a bottom corner rises, a top corner dips
  const arc = Math.sin(Math.PI * Math.min(Math.max(t, 0), 1)) * Math.min(h, w) * 0.16;
  const p = {
    x: from.x + (end.x - from.x) * t,
    y: from.y + (end.y - from.y) * t + towardTop * arc,
  };
  return constrain(p, c, spineX, h);
}

/** Width of the soft shadows along the crease: grows as the page lifts, like a real curl. */
export function creaseShadow(lift: number, w: number): number {
  return Math.min(Math.max(lift * 0.22, 4), w * 0.18);
}

/**
 * A damped spring advancing a scalar toward ``target``. Semi-implicit Euler at a fixed 1/240 s
 * step, stable for any frame rate. Returns false once it has come to rest.
 */
export class Spring {
  value: number;
  velocity: number;
  constructor(
    value: number,
    velocity = 0,
    private readonly stiffness = 170,
    private readonly damping = 2 * Math.sqrt(170) * 0.92, // ζ = 0.92: no visible overshoot
  ) {
    this.value = value;
    this.velocity = velocity;
  }

  step(target: number, dtSeconds: number): boolean {
    const h = 1 / 240;
    let left = Math.min(dtSeconds, 0.064); // a stalled frame never teleports the page
    while (left > 0) {
      const dt = Math.min(h, left);
      const accel = -this.stiffness * (this.value - target) - this.damping * this.velocity;
      this.velocity += accel * dt;
      this.value += this.velocity * dt;
      left -= dt;
    }
    const resting = Math.abs(this.value - target) < 0.001 && Math.abs(this.velocity) < 0.01;
    if (resting) {
      this.value = target;
      this.velocity = 0;
    }
    return !resting;
  }
}

/**
 * Light on a rigid board (the cover) at rotation θ about a vertical hinge, lit from the front:
 * Lambert's cosine law with some ambient light, so it darkens as it turns edge-on to the reader.
 */
export function boardBrightness(thetaRad: number, ambient = 0.55): number {
  return ambient + (1 - ambient) * Math.max(0, Math.cos(thetaRad));
}

export interface BentCover {
  /** Rotation of each segment relative to the one before it (radians); the first is from flat. */
  relative: number[];
  /** Absolute rotation of each segment from flat (radians), for its lighting. */
  absolute: number[];
  /** Projected x of the free edge (px from the spine) under the given perspective. */
  edgeX: number;
}

/**
 * A limp leather cover opening about the spine, as ``segments`` rigid strips of a ``width`` board.
 *
 * At rest the cover is straight. While it swings, the leaf's inertia and the air hold the free end
 * back, so the cover bows: the angle along the cover at s ∈ [0, 1] from the spine is
 * α(s) = θ − λ·s^1.5, where the lag λ grows with angular speed ω (clamped, so it never folds).
 * The free edge is the sum of the strips' vectors (cos α, sin α)·width/n, projected toward the
 * viewer's eye at ``originX``: x' = o + (x − o) · p / (p − z).
 */
export function bentCover(
  theta: number,
  omega: number,
  segments: number,
  width: number,
  perspective: number,
  originX = 0,
): BentCover {
  const lag = Math.max(-0.5, Math.min(0.5, omega * 0.1));
  const step = width / segments;
  const absolute: number[] = [];
  const relative: number[] = [];
  let x = 0;
  let z = 0;
  for (let i = 0; i < segments; i++) {
    const s = (i + 0.5) / segments;
    const a = Math.max(0, theta - lag * Math.pow(s, 1.5));
    relative.push(a - (absolute[i - 1] ?? 0));
    absolute.push(a);
    x += step * Math.cos(a);
    z += step * Math.sin(a);
  }
  return {
    relative,
    absolute,
    edgeX: originX + ((x - originX) * perspective) / Math.max(perspective - z, 1),
  };
}

export interface CurlAxis {
  /** Unit direction across the curl, from the bound side toward the free edge. */
  u: Vec;
  /** Distance along u (from the page origin) where the paper leaves the table. */
  a: number;
  radius: number;
}

/**
 * The 3D curl that carries corner C to the finger at P. Paper is wrapped around a cylinder of
 * radius R lying on the page; points with s = X·u < a stay flat, the rest roll up and over. A
 * point rolled more than half a turn lies flat again, face down, at s' = a − (l − πR) where
 * l = s − a. Requiring the corner to land at P (projected) gives a = (P·u + C·u − πR) / 2.
 * Returns null while the page lies flat.
 */
export function curlAxis(c: Vec, p: Vec, radius: number): CurlAxis | null {
  const d = sub(c, p);
  const lift = len(d);
  if (lift < 0.5) return null;
  const u = { x: d.x / lift, y: d.y / lift };
  const r = Math.min(radius, lift / Math.PI); // a short lift makes a tighter roll
  return { u, a: (dot(p, u) + dot(c, u) - Math.PI * r) / 2, radius: r };
}

/**
 * Where page point (x, y) is under ``curl``: position (x, y, z), z toward the reader, and the
 * surface normal of the front face.
 */
export function curlPoint(
  x: number,
  y: number,
  curl: CurlAxis,
): { x: number; y: number; z: number; nx: number; ny: number; nz: number } {
  const { u, a, radius: r } = curl;
  const s = x * u.x + y * u.y;
  if (s <= a) return { x, y, z: 0, nx: 0, ny: 0, nz: 1 };
  const l = s - a;
  const theta = l / r;
  let sp: number;
  let z: number;
  let ns: number;
  let nz: number;
  if (theta <= Math.PI) {
    sp = a + r * Math.sin(theta);
    z = r * (1 - Math.cos(theta));
    ns = -Math.sin(theta);
    nz = Math.cos(theta);
  } else {
    sp = a - (l - Math.PI * r);
    z = 2 * r;
    ns = 0;
    nz = -1;
  }
  const shift = sp - s;
  return { x: x + shift * u.x, y: y + shift * u.y, z, nx: ns * u.x, ny: ns * u.y, nz };
}

export interface FlexedLeaf {
  /** Centreline points from the hinge (index 0) to the free edge, hinge-relative (x across, z up). */
  x: Float64Array;
  z: Float64Array;
  /** Angle of the sheet at each point, radians from lying closed (0) to lying open (π). */
  angle: Float64Array;
}

/**
 * A sheet (cover board or page) hinged at one edge, turning about that hinge at angle θ with
 * angular velocity ω. Air and inertia make the free part trail the hinge: the angle at fraction
 * s of the width is α(s) = θ − clamp(flex·ω, ±maxLag)·s^1.5, held inside [0, π] because a sheet can
 * pass neither through the page block nor through the table. A stiff board takes a small ``flex``,
 * paper a large one. Points are integrated along the arc, so the sheet keeps its width.
 */
export function flexedLeaf(
  theta: number,
  omega: number,
  flex: number,
  segments: number,
  width: number,
  maxLag = 1.1,
): FlexedLeaf {
  const lag = Math.max(-maxLag, Math.min(maxLag, omega * flex));
  const step = width / segments;
  const x = new Float64Array(segments + 1);
  const z = new Float64Array(segments + 1);
  const angle = new Float64Array(segments + 1);
  const at = (s: number) => Math.min(Math.PI, Math.max(0, theta - lag * Math.pow(s, 1.5)));
  angle[0] = at(0);
  for (let i = 0; i < segments; i++) {
    const a = at((i + 0.5) / segments); // midpoint rule along the arc
    x[i + 1] = x[i] + step * Math.cos(a);
    z[i + 1] = z[i] + step * Math.sin(a);
    angle[i + 1] = at((i + 1) / segments);
  }
  return { x, z, angle };
}
