import { describe, expect, it } from 'vitest';

import {
  Spring,
  Vec,
  bentCover,
  boardBrightness,
  clipHalfPlane,
  constrain,
  cornerPath,
  curlAxis,
  curlPoint,
  flexedLeaf,
  fold,
  reflect,
} from './page-geometry';

const W = 390;
const H = 700;
const area = (poly: Vec[]) =>
  Math.abs(
    poly.reduce((sum, p, i) => {
      const q = poly[(i + 1) % poly.length];
      return sum + p.x * q.y - q.x * p.y;
    }, 0) / 2,
  );
const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
const applyMatrix = ([a, b, c, d, e, f]: number[], p: Vec): Vec => ({
  x: a * p.x + c * p.y + e,
  y: b * p.x + d * p.y + f,
});

describe('page fold', () => {
  const corner = { x: W, y: H };

  it('lies flat until the corner moves', () => {
    expect(fold(W, H, corner, corner)).toBeNull();
  });

  it('creases along the perpendicular bisector, carrying the corner onto the finger', () => {
    const p = { x: 210, y: 560 };
    const f = fold(W, H, corner, p)!;
    expect(dist(f.m, corner)).toBeCloseTo(dist(f.m, p), 6);
    const mirrored = reflect(corner, f.m, f.n);
    expect(mirrored.x).toBeCloseTo(p.x, 6);
    expect(mirrored.y).toBeCloseTo(p.y, 6);
    // The CSS matrix is the same mirror.
    const viaMatrix = applyMatrix(f.mirror, corner);
    expect(viaMatrix.x).toBeCloseTo(p.x, 6);
    expect(viaMatrix.y).toBeCloseTo(p.y, 6);
  });

  it('splits the page into a flat part and a turned part with no paper lost', () => {
    for (const p of [
      { x: 300, y: 650 },
      { x: 120, y: 520 },
      { x: -100, y: 640 },
    ]) {
      const f = fold(W, H, corner, p)!;
      expect(area(f.flat) + area(f.turned)).toBeCloseTo(W * H, 3);
    }
  });

  it('keeps the crease fixed under the mirror (the flap stays attached)', () => {
    const f = fold(W, H, corner, { x: 150, y: 600 })!;
    const onCrease = { x: f.m.x - f.n.y * 80, y: f.m.y + f.n.x * 80 };
    const image = reflect(onCrease, f.m, f.n);
    expect(image.x).toBeCloseTo(onCrease.x, 6);
    expect(image.y).toBeCloseTo(onCrease.y, 6);
  });

  it('clips a convex polygon to a half-plane', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    expect(area(clipHalfPlane(square, (p) => p.x - 4))).toBeCloseTo(40, 6);
  });
});

describe('binding', () => {
  const corner = { x: W, y: H };

  it('never lets the corner stretch away from either end of the spine', () => {
    const q = constrain({ x: W + 300, y: H + 300 }, corner, 0, H);
    expect(dist(q, { x: 0, y: H })).toBeLessThanOrEqual(W + 1e-6);
    expect(dist(q, { x: 0, y: 0 })).toBeLessThanOrEqual(Math.hypot(W, H) + 1e-6);
  });

  it('leaves reachable points alone', () => {
    const p = { x: 200, y: 600 };
    expect(constrain(p, corner, 0, H)).toEqual(p);
  });

  it('turns along an arc that ends with the corner mirrored across the spine', () => {
    const start = cornerPath(corner, corner, 0, W, H, 0);
    const end = cornerPath(corner, corner, 0, W, H, 1);
    expect(start.x).toBeCloseTo(W, 6);
    expect(end.x).toBeCloseTo(-W, 6);
    expect(end.y).toBeCloseTo(H, 6);
    const middle = cornerPath(corner, corner, 0, W, H, 0.5);
    expect(middle.y).toBeLessThan(H); // a bottom corner rises as it turns
    for (let t = 0; t <= 1; t += 0.05) {
      const p = cornerPath(corner, corner, 0, W, H, t);
      expect(dist(p, { x: 0, y: H })).toBeLessThanOrEqual(W + 1e-6);
    }
  });

  it('mirrors for turning back, with the spine on the right', () => {
    const left = { x: 0, y: H };
    expect(cornerPath(left, left, W, W, H, 1).x).toBeCloseTo(2 * W, 6);
  });
});

describe('spring', () => {
  it('settles on its target without visible overshoot', () => {
    const s = new Spring(0, 0, 120);
    let peak = 0;
    let frames = 0;
    while (s.step(1, 1 / 60) && frames < 600) {
      peak = Math.max(peak, s.value);
      frames++;
    }
    expect(s.value).toBe(1);
    expect(peak).toBeLessThan(1.01);
    expect(frames).toBeLessThan(90); // under 1.5 s at 60 fps
  });

  it('stays stable when a frame stalls', () => {
    const s = new Spring(0, 0, 120);
    s.step(1, 2); // a two-second hitch is treated as one short step
    expect(s.value).toBeGreaterThan(0);
    expect(s.value).toBeLessThan(1.2);
  });

  it('carries the velocity of a flick', () => {
    const still = new Spring(0, 0, 120);
    const flicked = new Spring(0, 4, 120);
    still.step(1, 0.05);
    flicked.step(1, 0.05);
    expect(flicked.value).toBeGreaterThan(still.value);
  });
});

describe('leather cover', () => {
  it('is lit fully face-on and dims to the ambient light edge-on (Lambert)', () => {
    expect(boardBrightness(0)).toBeCloseTo(1, 6);
    expect(boardBrightness(Math.PI / 2, 0.55)).toBeCloseTo(0.55, 6);
  });

  it('lies straight at rest: every strip at the same angle', () => {
    const b = bentCover(0.8, 0, 14, W, 1800);
    for (const a of b.absolute) expect(a).toBeCloseTo(0.8, 6);
    expect(b.relative[0]).toBeCloseTo(0.8, 6);
    for (const r of b.relative.slice(1)) expect(r).toBeCloseTo(0, 6);
  });

  it('bows while swinging: the free end trails the spine', () => {
    const b = bentCover(0.8, 5, 14, W, 1800);
    for (let i = 1; i < b.absolute.length; i++) {
      expect(b.absolute[i]).toBeLessThan(b.absolute[i - 1]);
    }
  });

  it('projects its free edge: the full width when closed, nearer the spine as it opens', () => {
    expect(bentCover(0, 0, 14, W, 1800).edgeX).toBeCloseTo(W, 6);
    expect(bentCover(1.2, 0, 14, W, 1800).edgeX).toBeLessThan(W);
  });
});

describe('3D curl', () => {
  const corner = { x: W, y: H };

  it('lands the corner under the finger (projected), face down and lifted', () => {
    const finger = { x: 120, y: 560 };
    const curl = curlAxis(corner, finger, 40)!;
    const p = curlPoint(corner.x, corner.y, curl);
    expect(p.x).toBeCloseTo(finger.x, 4);
    expect(p.y).toBeCloseTo(finger.y, 4);
    expect(p.z).toBeCloseTo(2 * curl.radius, 6);
    expect(p.nz).toBe(-1);
  });

  it('keeps paper length: arc length along the curl is preserved', () => {
    const curl = curlAxis(corner, { x: 200, y: 640 }, 40)!;
    // Walk along u through the roll and sum the 3D segment lengths.
    const start = { x: W * 0.3, y: H * 0.7 };
    const steps = 400;
    const span = 300;
    let length = 0;
    let prev = curlPoint(start.x, start.y, curl);
    for (let i = 1; i <= steps; i++) {
      const s = (span * i) / steps;
      const q = curlPoint(start.x + curl.u.x * s, start.y + curl.u.y * s, curl);
      length += Math.hypot(q.x - prev.x, q.y - prev.y, q.z - prev.z);
      prev = q;
    }
    expect(length).toBeCloseTo(span, 0);
  });

  it('leaves the bound side flat and untouched', () => {
    const curl = curlAxis(corner, { x: 250, y: 650 }, 40)!;
    expect(curlPoint(5, 5, curl)).toEqual({ x: 5, y: 5, z: 0, nx: 0, ny: 0, nz: 1 });
  });

  it('has unit normals on the roll', () => {
    const curl = curlAxis(corner, { x: 200, y: 600 }, 40)!;
    const s = curl.a + curl.radius * 1.2; // inside the roll
    const q = curlPoint(curl.u.x * s, curl.u.y * s, curl);
    expect(Math.hypot(q.nx, q.ny, q.nz)).toBeCloseTo(1, 6);
  });
});

describe('flexed leaf', () => {
  it('is flat and closed at θ = 0, flat and open at θ = π when at rest', () => {
    const closed = flexedLeaf(0, 0, 0.3, 20, 300);
    expect(closed.x[20]).toBeCloseTo(300, 6);
    expect(closed.z[20]).toBeCloseTo(0, 6);
    const open = flexedLeaf(Math.PI, 0, 0.3, 20, 300);
    expect(open.x[20]).toBeCloseTo(-300, 4);
    expect(Math.abs(open.z[20])).toBeLessThan(1e-3);
  });

  it('keeps its width while it bends', () => {
    const leaf = flexedLeaf(1.2, 6, 0.25, 64, 300);
    let length = 0;
    for (let i = 0; i < 64; i++)
      length += Math.hypot(leaf.x[i + 1] - leaf.x[i], leaf.z[i + 1] - leaf.z[i]);
    expect(length).toBeCloseTo(300, 6);
  });

  it('trails the hinge while swinging, more toward the free edge', () => {
    const leaf = flexedLeaf(1.2, 6, 0.25, 32, 300);
    expect(leaf.angle[0]).toBeCloseTo(1.2, 6);
    expect(leaf.angle[32]).toBeLessThan(leaf.angle[16]);
    expect(leaf.angle[16]).toBeLessThan(leaf.angle[0]);
  });

  it('never passes through the page block or the table', () => {
    for (const [theta, omega] of [
      [0.05, 9],
      [3.1, -9],
    ] as const) {
      const leaf = flexedLeaf(theta, omega, 0.4, 32, 300);
      for (const a of leaf.angle) {
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThanOrEqual(Math.PI);
      }
    }
  });
});
