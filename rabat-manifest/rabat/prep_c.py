"""RABAT stage C: flight line for the camera. Resamples the path along Avenue Mohamed V, smooths it and measures
roof heights in the corridor so the camera never enters a building.

Run: python prep_c.py  -> render_data/flight.npz
"""
import json
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
WORK = HERE / "work"
RD = HERE / "render_data"
meta = json.loads((RD / "meta_a.json").read_text(encoding="utf-8"))
HX, HY, PX = meta["hx"], meta["hy"], meta["px"]
hmap = np.load(WORK / "hmap.npy").astype(np.float32)
H, W = hmap.shape
fl = np.load(WORK / "flight.npy").astype(float)

seg = np.linalg.norm(fl[1:] - fl[:-1], axis=1)
s = np.concatenate([[0], np.cumsum(seg)])
step = 5.0
ss = np.arange(0, s[-1], step)
P = np.stack([np.interp(ss, s, fl[:, 0]), np.interp(ss, s, fl[:, 1])], 1)
# gaussian smoothing, sigma 75 m: the avenue steps sideways where it leaves the medina, and the camera should not
k = np.arange(-45, 46)
g = np.exp(-0.5 * (k * step / 75.0) ** 2)
g /= g.sum()
pad = np.concatenate([np.repeat(P[:1], 45, 0), P, np.repeat(P[-1:], 45, 0)])
Ps = np.stack([np.convolve(pad[:, 0], g, mode="valid"), np.convolve(pad[:, 1], g, mode="valid")], 1)
d = np.gradient(Ps, axis=0)
d /= np.maximum(np.linalg.norm(d, axis=1)[:, None], 1e-9)
n = np.stack([-d[:, 1], d[:, 0]], 1)


def sample(Q):
    c = np.clip(np.round((Q[:, 0] + HX) / PX).astype(int), 0, W - 1)
    r = np.clip(np.round((HY - Q[:, 1]) / PX).astype(int), 0, H - 1)
    return hmap[r, c]


cor = np.zeros(len(Ps))
for off in np.arange(-10.5, 10.6, 1.5):
    cor = np.maximum(cor, sample(Ps + n * off))
wall_l = np.zeros(len(Ps))
wall_r = np.zeros(len(Ps))
for off in np.arange(12.0, 60.0, 3.0):
    wall_l = np.maximum(wall_l, sample(Ps + n * off))
    wall_r = np.maximum(wall_r, sample(Ps - n * off))
# running max of the corridor over +-40 m
w = 8
corm = np.array([cor[max(0, i - w):i + w + 1].max() for i in range(len(cor))])
np.savez(RD / "flight.npz", xy=Ps.astype(np.float32), s=ss.astype(np.float32), cor=corm.astype(np.float32),
         wall_l=wall_l.astype(np.float32), wall_r=wall_r.astype(np.float32))
print("flight samples", len(Ps), "length", round(float(ss[-1])), "m")
for a in range(0, len(Ps), max(len(Ps) // 24, 1)):
    print(f"s={ss[a]:6.0f}  xy=({Ps[a, 0]:7.0f},{Ps[a, 1]:7.0f})  corridor max {corm[a]:5.1f}  walls L {wall_l[a]:5.0f} R {wall_r[a]:5.0f}")
