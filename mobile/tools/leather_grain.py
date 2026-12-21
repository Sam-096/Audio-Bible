# Usage: python tools/leather_grain.py public/textures   (needs numpy and pillow)
"""Seamless pebble-grain leather tile. A periodic Voronoi field (distances wrap around the tile, so
it repeats with no seam): each cell is a raised pebble, the F2 - F1 ridge between cells is the
crease, plus a fine tooth and soft mottling. Multiplied over the cover colour."""
import sys

import numpy as np
from PIL import Image

N = 320
rng = np.random.default_rng(1885)  # fixed seed: the asset is reproducible
G = 32  # jittered grid: pebbles of fairly even size, about 10 px
gx, gy = np.meshgrid(np.arange(G), np.arange(G))
pts = (np.stack([gx.ravel(), gy.ravel()], 1) + 0.05 + rng.random((G * G, 2)) * 0.9) * (N / G)
yy, xx = np.mgrid[0:N, 0:N].astype(float)
f1 = np.full((N, N), np.inf)
f2 = np.full((N, N), np.inf)
for px, py in pts:
    dx = np.abs(xx - px)
    dy = np.abs(yy - py)
    dx = np.minimum(dx, N - dx)  # wrap: periodic
    dy = np.minimum(dy, N - dy)
    d = np.hypot(dx, dy)
    f2 = np.where(d < f1, f1, np.minimum(f2, d))
    f1 = np.minimum(f1, d)

ridge = np.clip((f2 - f1) / 2.6, 0, 1) ** 0.7  # 0 on the crease between pebbles
dome = 1 - np.clip(f1 / 7.5, 0, 1) ** 2       # pebbles are slightly domed
fy = np.fft.fftfreq(N)[:, None]
fx = np.fft.fftfreq(N)[None, :]
r = np.hypot(fx, fy) + 1e-9
def band(filt):
    w = rng.standard_normal((N, N))
    o = np.real(np.fft.ifft2(np.fft.fft2(w) * filt))
    return (o - o.mean()) / o.std()
tooth = band(np.exp(-((r - 0.4) ** 2) / 0.02))
mottle = band(np.exp(-(r ** 2) / 0.0004) * (r > 0.003))

shade = 0.66 + 0.2 * ridge + 0.13 * dome + 0.02 * tooth + 0.035 * mottle
img = np.clip(shade * 255, 0, 255).astype(np.uint8)
Image.fromarray(img, "L").save(f"{sys.argv[1]}/leather-grain.webp", quality=74, method=6)
