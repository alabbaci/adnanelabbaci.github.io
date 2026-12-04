"""
floodrun.py

Runs a flood over the Kenitra model with MRRpy's own compiled flow kernels
(MRRpy.core.inundation.solver2d: fluxes, edges, update), plus the one thing
the simulator adds to them: a sea held at a given level at the river mouth.

The model set-up mirrors sim-core.js (buildGrid, buildModel), so a run here
and a run in the browser start from the same ground, water and boundaries.
"""

import json
import math
import os

import numpy as np
from numba import njit, prange
from MRRpy.core.inundation import solver2d as S

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")
CACHE = os.environ.get("KENITRA_CACHE", os.path.join(HERE, ".cache"))
G = 9.81
OUT_SLOPE = 2e-4
WET, DEEP = 0.1, 0.3


def ramp(x):
    return 0.0 if x <= 0 else 1.0 if x >= 1 else 0.5 - 0.5 * math.cos(math.pi * x)


def inflow_at(s, t):
    a = t / 3600.0 - s["lead"]
    if a <= s["rise"]:
        w = ramp(a / max(s["rise"], 1e-6))
    elif a <= s["rise"] + s["hold"]:
        w = 1.0
    else:
        w = 1.0 - ramp((a - s["rise"] - s["hold"]) / max(s["fall"], 1e-6))
    return s["base"] + (s["peak"] - s["base"]) * w


def sea_at(s, t):
    if not s.get("tideRange"):
        return s.get("sea", 0.0)
    return s.get("sea", 0.0) + 0.5 * s["tideRange"] * math.sin(2 * math.pi * t / (s.get("tidePeriod", 12.42) * 3600.0))


def scenario_end(s):
    return (s["lead"] + s["rise"] + s["hold"] + s["fall"] + s.get("tail", 12)) * 3600.0


def build(res, depth, dem="gem15"):
    """The model at `res` metres: the Python twin of buildGrid + buildModel in sim-core.js."""
    meta = json.load(open(os.path.join(DATA, "meta.json")))
    t = np.load(os.path.join(CACHE, "terrain.npz"))
    from PIL import Image
    bld15 = np.asarray(Image.open(os.path.join(DATA, "cover.png")))[..., 1].astype(np.int64)
    F = int(round(res / meta["cell"]))
    ny, nx = meta["ny"] // F, meta["nx"] // F
    blk = lambda a: a.reshape(ny, F, nx, F).swapaxes(1, 2).reshape(ny, nx, F * F)
    enc = lambda a: np.round((a + meta["encoding"]["offset"]) * meta["encoding"]["scale"]) / meta["encoding"]["scale"] - meta["encoding"]["offset"]
    z15 = enc(t["z"].astype(np.float64)).astype(np.float32)          # as shipped: centimetres
    shape15 = (np.round(t["shape"] * 255) / 255).astype(np.float32)
    cover = t["cover"]
    kind15 = np.where(cover <= 4, cover, 0)
    n_of = np.full(256, 0.05)
    for c, v in meta["covers"].items():
        n_of[int(c)] = v["n"]
    for c, v in meta["kinds"].items():
        n_of[int(c)] = v["n"]
    n15 = n_of[cover]
    k = blk(kind15)
    cnt = [(k == i).sum(-1) for i in range(5)]
    wat = cnt[1] + cnt[2] + cnt[3]
    all_ = F * F
    land, water = k == 0, (k >= 1) & (k <= 3)
    s_top = np.where(water, blk(shape15), 0).max(-1)
    is_sea = (cnt[4] >= all_ / 2) & (cnt[4] >= wat)
    is_wat = ~is_sea & ((wat >= all_ / 4) | (s_top >= 0.5) | ((wat > 0) & (cnt[0] == 0)))
    wkind = np.where((cnt[1] >= cnt[2]) & (cnt[1] >= cnt[3]), 1, np.where(cnt[2] >= cnt[3], 2, 3))
    kind = np.where(is_sea, 4, np.where(is_wat, wkind, 0)).astype(np.uint8)
    f32 = np.float32
    with np.errstate(invalid="ignore", divide="ignore"):
        z_land = (blk(z15) * land).sum(-1, dtype=np.float64) / cnt[0]
        n_land = (blk(n15) * land).sum(-1) / cnt[0]
        z_wat = (blk(z15) * water).sum(-1, dtype=np.float64) / wat
        s_wat = (blk(shape15) * water).sum(-1, dtype=np.float64) / all_
    surf = np.where(is_sea, meta["sea_bed"], np.where(is_wat, z_wat, z_land)).astype(f32)
    shape = np.where(is_wat, np.maximum(s_wat, np.where(s_top >= 0.5, 0.5 * s_top, 0.0)), 0.0).astype(f32)
    nman = np.where(is_sea, meta["kinds"]["4"]["n"], np.where(is_wat, n_of[wkind], n_land)).astype(f32)
    if dem == "glo30":
        f = F // 2
        g = enc(t["glo30"].astype(np.float64)).astype(np.float32)
        g = g.reshape(ny, f, nx, f).swapaxes(1, 2).reshape(ny, nx, f * f).sum(-1, dtype=np.float64) / (f * f)
        surf = np.where(is_sea, surf, g).astype(f32)
    cut = np.where((kind == 1) | (kind == 2), f32(depth) * shape, f32(0)).astype(f32)
    z = (surf - cut).astype(f32)
    h0 = cut.copy()
    # inflow
    inf = meta["inflow"]
    r0, c0 = inf["rows"][0] // F, inf["cols"][0] // F
    r1, c1 = max(r0 + 1, -(-inf["rows"][1] // F)), max(c0 + 1, -(-inf["cols"][1] // F))
    src = np.zeros((ny, nx), bool)
    src[r0:r1, c0:c1] = kind[r0:r1, c0:c1] == 1
    if not src.any():
        sub = z[r0:r1, c0:c1]
        rr, cc = np.unravel_index(np.argmin(sub), sub.shape)
        src[r0 + rr, c0 + cc] = True
    # open edges
    guard, cm = math.ceil(1500 / res), (c0 + c1) >> 1
    out = []
    for c in range(nx):
        if kind[0, c] != 4 and abs(c - cm) > guard:
            out.append((0, c, "N", OUT_SLOPE))
        if kind[ny - 1, c] != 4:
            out.append((ny - 1, c, "S", OUT_SLOPE))
    for r in range(1, ny - 1):
        if kind[r, 0] != 4:
            out.append((r, 0, "W", OUT_SLOPE))
        if kind[r, nx - 1] != 4 and not (r < guard and nx - 1 - cm <= guard):
            out.append((r, nx - 1, "E", OUT_SLOPE))
    return {"meta": meta, "res": float(res), "nx": nx, "ny": ny, "F": F, "z": z, "h0": h0, "n": nman,
            "kind": kind, "src": src, "out": out, "bld": blk(bld15).sum(-1)}


@njit(cache=True, parallel=True)
def _hold_sea(sea, qxn, qyn):
    """No flow between two sea cells: the sea is a water level, not a flow field."""
    ny, nx = sea.shape
    for r in prange(ny):
        for c in range(1, nx):
            if sea[r, c - 1] and sea[r, c]:
                qxn[r, c] = 0.0
    for r in prange(1, ny):
        for c in range(nx):
            if sea[r - 1, c] and sea[r, c]:
                qyn[r, c] = 0.0


@njit(cache=True, parallel=True)
def _set_sea(sea, z, h, level, rowmax):
    """Hold the sea cells at `level`; rowmax = deepest water outside the sea, per row."""
    ny, nx = sea.shape
    for r in prange(ny):
        m = 0.0
        for c in range(nx):
            if sea[r, c]:
                h[r, c] = max(0.0, level - z[r, c])
            elif h[r, c] > m:
                m = h[r, c]
        rowmax[r] = m


class Run:
    def __init__(self, model):
        self.m = model
        m = S.Flood2D(model["z"], model["n"], model["res"], h0=model["h0"])
        m.set_outflow(model["out"])
        self.f = m
        self.sea = np.ascontiguousarray(model["kind"] == 4)
        idx = np.flatnonzero(model["src"].ravel())
        nx = model["nx"]
        self.src_r, self.src_c = idx // nx, idx % nx
        self.t = 0.0
        self.v_in = 0.0
        self.steps = 0
        self.h_top = float(m.h[~self.sea].max())
        m.h_max[:] = m.h

    def _start(self, s):
        """The sea filled to its level, and the river no lower than the sea it joins (as startDepth in sim-core.js)."""
        f, level = self.f, sea_at(s, 0.0)
        wet = self.sea | (self.m["kind"] == 1)
        f.h[wet] = np.maximum(f.h[wet], (level - f.z[wet]).astype(f.h.dtype))
        f.h_max[:] = f.h
        self.h_top = float(f.h[~self.sea].max())

    def advance(self, t_end, s):
        f, dx = self.f, self.m["res"]
        if self.steps == 0:
            self._start(s)
        one_t, q = np.array([0.0]), np.zeros((1, self.src_r.size))
        while self.t < t_end - 1e-9:
            dt = min(f.dt_max, f.alpha * dx / math.sqrt(G * self.h_top)) if self.h_top > f.h_dry else f.dt_max
            dt = min(dt, t_end - self.t)
            tm = self.t + 0.5 * dt
            S._fluxes(f.z, f.h, f.n, f.qx, f.qy, f._qxn, f._qyn, dt, dx, f.h_dry, f.fr_max, f.fr_hmin)
            _hold_sea(self.sea, f._qxn, f._qyn)
            S._edges(f.h, f.n, f._qxn, f._qyn, f.out_r, f.out_c, f.out_side, f.out_slope, f.h_dry)
            S._update(f.h, f._qxn, f._qyn, f._f, f._rowmax, dt, dx, self.t + dt, f.h_wet, f.h_max, f.t_max,
                      f.v_max, f.first_wet, f.wet_time)
            q[0, :] = inflow_at(s, tm) / self.src_r.size
            self.v_in += S._sources(f.h, self.src_r, self.src_c, one_t, q, tm, dt, dx)
            _set_sea(self.sea, f.z, f.h, sea_at(s, tm), f._rowmax)
            self.h_top = float(f._rowmax.max())
            f.qx, f._qxn = f._qxn, f.qx
            f.qy, f._qyn = f._qyn, f.qy
            self.t += dt
            self.steps += 1
        np.maximum(f.h_max, f.h, out=f.h_max)

    def summary(self):
        f, land = self.f, self.m["kind"] == 0
        a = self.m["res"] ** 2
        wet = land & (f.h >= WET)
        return {"area_km2": wet.sum() * a / 1e6, "volume_Mm3": f.h[wet].sum() * a / 1e6,
                "buildings": int(self.m["bld"][land & (f.h >= DEEP)].sum()),
                "ever_km2": (land & (f.h_max >= WET)).sum() * a / 1e6}

    def discharge(self, row15, col15, span_m=450.0):
        """Flow [m3/s] crossing the row of a gauge within span_m of it (positive toward the south)."""
        F, dx = self.m["F"], self.m["res"]
        r, c = row15 // F, col15 // F
        k = int(round(span_m / dx))
        return float(self.f.qy[r, max(c - k, 0):c + k + 1].sum() * dx)

    def stage(self, row15, col15):
        F = self.m["F"]
        r, c = row15 // F, col15 // F
        return float(self.f.z[r, c] + self.f.h[r, c])
