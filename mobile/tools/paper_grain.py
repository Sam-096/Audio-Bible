# Usage: python tools/paper_grain.py public/textures   (needs numpy and pillow)
"""Seamless Bible-paper grain tiles. Filtering white noise in the frequency domain makes the result
periodic, so the tile repeats with no seam. Fine tooth + faint long fibres + very soft mottling."""
import sys
import numpy as np
from PIL import Image

N = 384
rng = np.random.default_rng(1611)  # fixed seed: the asset is reproducible
fy = np.fft.fftfreq(N)[:, None]
fx = np.fft.fftfreq(N)[None, :]
r = np.hypot(fx, fy) + 1e-9

def band(noise_filter):
    w = rng.standard_normal((N, N))
    out = np.real(np.fft.ifft2(np.fft.fft2(w) * noise_filter))
    return (out - out.mean()) / out.std()

tooth = band(np.exp(-((r - 0.36) ** 2) / 0.03))                    # paper tooth
theta = 0.35                                                       # fibres run slightly off-axis
u = fx * np.cos(theta) + fy * np.sin(theta)
v = -fx * np.sin(theta) + fy * np.cos(theta)
fibres = band(np.exp(-(u ** 2) / 0.004 - (v ** 2) / 0.03) * (r > 0.01))
mottle = band(np.exp(-(r ** 2) / 0.00025) * (r > 0.002))

field = 0.75 * tooth + 0.22 * fibres + 0.30 * mottle
field = (field - field.mean()) / field.std()

def save(path, centre, spread):
    img = np.clip(centre + spread * field, 0, 255).astype(np.uint8)
    Image.fromarray(img, "L").save(path, quality=72, method=6)

out = sys.argv[1]
save(f"{out}/paper-grain-day.webp", 244, 7)    # multiplied over ivory: fibres darken a touch
save(f"{out}/paper-grain-night.webp", 10, 6)   # screened over dark paper: fibres lift a touch
