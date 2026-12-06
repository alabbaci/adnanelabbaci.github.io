"""RABAT stage B (runs inside Blender for its polygon tessellator): rings -> mesh arrays.
HOMETOWN's stage B from the MANIFEST skill; the bridges over the Bouregreg are low viaducts, not suspension bridges.

blender -b --factory-startup --python-exit-code 1 -P prep_b.py
Reads work/parts.npz, work/land.npz, work/extra.npz, work/land_mask.npy. Writes render_data/city.npz.
All coordinates stay in real metres (the scene scales to 1:3500).
"""
import json
import math
import os
import sys
import time

import numpy as np
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

HERE = os.path.dirname(os.path.abspath(__file__))
WORK = os.path.join(HERE, "work")
RD = os.path.join(HERE, "render_data")
t0 = time.time()


def tess(rings, z=0.0):
    """rings: [outer CCW, holes...] as (n,2). Returns (xy (m,2), tris (k,3)) with +Z winding."""
    loops = [[Vector((float(x), float(y), 0.0)) for x, y in r] for r in rings]
    tris = np.array(tessellate_polygon(loops), np.int32).reshape(-1, 3)
    xy = np.concatenate(rings)
    if len(tris):
        a, b, c = xy[tris[:, 0]], xy[tris[:, 1]], xy[tris[:, 2]]
        cr = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
        flip = cr < 0
        tris[flip] = tris[flip][:, ::-1]
        tris = tris[np.abs(cr) > 1e-4]
    return xy, tris


class Acc:
    def __init__(self):
        self.V, self.Q, self.T, self.vp, self.wuv = [], [], [], [], []
        self.n = 0

    def add(self, V, quads=None, tris=None, part=0, wuv=None):
        V = np.asarray(V, np.float32)
        self.V.append(V)
        if quads is not None and len(quads):
            self.Q.append(np.asarray(quads, np.int32) + self.n)
        if tris is not None and len(tris):
            self.T.append(np.asarray(tris, np.int32) + self.n)
        self.vp.append(np.full(len(V), part, np.int32))
        self.wuv.append(np.asarray(wuv, np.float32) if wuv is not None else np.zeros((len(V), 3), np.float32))
        self.n += len(V)

    def out(self, prefix):
        e3 = np.zeros((0, 3), np.int32)
        e4 = np.zeros((0, 4), np.int32)
        return {prefix + "V": np.concatenate(self.V), prefix + "Q": np.concatenate(self.Q) if self.Q else e4,
                prefix + "T": np.concatenate(self.T) if self.T else e3, prefix + "vp": np.concatenate(self.vp),
                prefix + "wuv": np.concatenate(self.wuv)}


def walls(acc, ring, z0, z1, part, s0=0.0):
    """One quad per edge with its own vertices. wuv = (distance along the wall, height, 0)."""
    n = len(ring)
    nxt = np.roll(ring, -1, 0)
    seg = np.linalg.norm(nxt - ring, axis=1)
    s = s0 + np.concatenate([[0.0], np.cumsum(seg)[:-1]])
    V = np.concatenate([np.c_[ring, np.full(n, z0)], np.c_[nxt, np.full(n, z0)], np.c_[nxt, np.full(n, z1)], np.c_[ring, np.full(n, z1)]])
    i = np.arange(n)
    q = np.stack([i, i + n, i + 2 * n, i + 3 * n], 1)
    h0, h1 = np.zeros(n), np.full(n, z1 - z0)
    wuv = np.concatenate([np.c_[s, h0, np.zeros(n)], np.c_[s + seg, h0, np.zeros(n)], np.c_[s + seg, h1, np.zeros(n)], np.c_[s, h1, np.zeros(n)]])
    acc.add(V, quads=q, part=part, wuv=wuv)
    return float(s0 + seg.sum())


def buildings():
    d = np.load(os.path.join(WORK, "parts.npz"))
    xy, st, ln, rp, rh = d["ring_xy"], d["ring_start"], d["ring_len"], d["ring_part"], d["ring_hole"]
    z0, z1, roof, roof_h, cen = d["z0"], d["z1"], d["roof"], d["roof_h"], d["cen"]
    P = len(z0)
    by_part = [[] for _ in range(P)]
    for k in range(len(st)):
        by_part[rp[k]].append(k)
    acc = Acc()
    bad = 0
    for p in range(P):
        ks = by_part[p]
        if not ks:
            continue
        outer = xy[st[ks[0]]:st[ks[0]] + ln[ks[0]]].astype(np.float64)
        holes = [xy[st[k]:st[k] + ln[k]].astype(np.float64) for k in ks[1:]]
        a, b = float(z0[p]), float(z1[p])
        rk = int(roof[p])
        wall_top = b - float(roof_h[p]) if rk else b
        s = walls(acc, outer, a, wall_top, p)
        for h in holes:
            s = walls(acc, h, a, wall_top, p, s + 3.0)
        if rk == 0 or holes:
            try:
                pts, tris = tess([outer] + holes)
            except Exception:
                bad += 1
                continue
            if not len(tris):
                bad += 1
                continue
            acc.add(np.c_[pts, np.full(len(pts), b)], tris=tris, part=p, wuv=np.c_[pts, np.ones(len(pts))])
        else:
            c = cen[p].astype(np.float64)
            n = len(outer)
            steps = 1 if rk == 1 else 4
            prev = outer
            pz = wall_top
            for k in range(1, steps + 1):
                if k == steps:
                    apex = np.array([[c[0], c[1], b]])
                    i = np.arange(n)
                    j = (i + 1) % n
                    V = np.concatenate([np.c_[prev[i], np.full(n, pz)], np.c_[prev[j], np.full(n, pz)], np.repeat(apex, n, 0)])
                    acc.add(V, tris=np.stack([i, i + n, i + 2 * n], 1), part=p, wuv=np.c_[V[:, :2], np.ones(len(V))])
                else:
                    th = (math.pi / 2) * k / steps
                    cur = c + (outer - c) * math.cos(th)
                    cz = wall_top + float(roof_h[p]) * math.sin(th)
                    i = np.arange(n)
                    j = (i + 1) % n
                    V = np.concatenate([np.c_[prev[i], np.full(n, pz)], np.c_[prev[j], np.full(n, pz)], np.c_[cur[j], np.full(n, cz)], np.c_[cur[i], np.full(n, cz)]])
                    acc.add(V, quads=np.stack([i, i + n, i + 2 * n, i + 3 * n], 1), part=p, wuv=np.c_[V[:, :2], np.ones(len(V))])
                    prev, pz = cur, cz
        if a > 0.5:
            try:
                pts, tris = tess([outer] + holes)
                acc.add(np.c_[pts, np.full(len(pts), a)], tris=tris[:, ::-1], part=p, wuv=np.c_[pts, np.ones(len(pts))])
            except Exception:
                pass
        if p % 8000 == 0:
            print("parts", p, "/", P, round(time.time() - t0), "s", flush=True)
    print("buildings: verts", acc.n, "bad polygons", bad, flush=True)
    out = acc.out("b_")
    for k in ("z0", "z1", "fid", "col", "rcol", "bld", "lm", "cen", "area", "ml"):
        out["p_" + k] = d[k]
    return out


def land():
    d = np.load(os.path.join(WORK, "land.npz"))
    xy, st, ln, par = d["xy"], d["start"], d["len"], d["parent"]
    acc = Acc()
    kids = {}
    for i, p in enumerate(par):
        if p >= 0:
            kids.setdefault(int(p), []).append(i)
    nt = 0
    for i, p in enumerate(par):
        if p >= 0:
            continue
        outer = xy[st[i]:st[i] + ln[i]].astype(np.float64)
        if (outer[:, 0] @ np.roll(outer[:, 1], -1) - outer[:, 1] @ np.roll(outer[:, 0], -1)) < 0:
            outer = outer[::-1]
        holes = []
        for k in kids.get(i, []):
            h = xy[st[k]:st[k] + ln[k]].astype(np.float64)
            if (h[:, 0] @ np.roll(h[:, 1], -1) - h[:, 1] @ np.roll(h[:, 0], -1)) > 0:
                h = h[::-1]
            holes.append(h)
        pts, tris = tess([outer] + holes)
        acc.add(np.c_[pts, np.zeros(len(pts))], tris=tris, part=0, wuv=np.c_[pts, np.ones(len(pts))])
        nt += len(tris)
        walls(acc, outer[::-1], -15.0, 0.0, 0)  # reversed: tess wants CCW, walls() expects outward on the right
        for h in holes:
            walls(acc, h[::-1], -15.0, 0.0, 0)
    print("land: verts", acc.n, "top tris", nt, flush=True)
    return acc.out("l_")


def ribbon(P, hw, z):
    """Offset polyline to both sides. Returns left, right (n,3)."""
    d = np.zeros_like(P)
    d[1:-1] = P[2:] - P[:-2]
    d[0] = P[1] - P[0]
    d[-1] = P[-1] - P[-2]
    d /= np.maximum(np.linalg.norm(d, axis=1)[:, None], 1e-9)
    nrm = np.stack([-d[:, 1], d[:, 0]], 1)
    return np.c_[P + nrm * hw, z], np.c_[P - nrm * hw, z]


def extras():
    d = np.load(os.path.join(WORK, "extra.npz"))
    names = json.load(open(os.path.join(WORK, "bridge_names.json"), encoding="utf-8"))
    land_mask = np.load(os.path.join(WORK, "land_mask.npy"))
    meta = json.load(open(os.path.join(RD, "meta_a.json"), encoding="utf-8"))
    HX, HY, PX = meta["hx"], meta["hy"], meta["px"]
    Hh, Ww = land_mask.shape

    def on_land(P):
        c = np.clip(np.round((P[:, 0] + HX) / PX).astype(int), 0, Ww - 1)
        r = np.clip(np.round((HY - P[:, 1]) / PX).astype(int), 0, Hh - 1)
        return land_mask[r, c]

    def profile(P, layer):
        """Deck height along a bridge chain, resampled every 12 m: tall over water, low viaduct over land."""
        seg = np.linalg.norm(P[1:] - P[:-1], axis=1)
        s = np.concatenate([[0], np.cumsum(seg)])
        n = max(int(s[-1] / 12.0), 2)
        ss = np.linspace(0, s[-1], n + 1)
        R = np.stack([np.interp(ss, s, P[:, 0]), np.interp(ss, s, P[:, 1])], 1)
        lm = on_land(R)
        wet = 1.0 - lm.mean()
        big = wet > 0.25 and s[-1] > 250
        if big:
            ramp = min(360.0, s[-1] * 0.3)
            u = np.clip(np.minimum(ss, s[-1] - ss) / ramp, 0, 1)
            z = 13.0 * (3 * u ** 2 - 2 * u ** 3)
        else:
            ramp = min(45.0, s[-1] * 0.4)
            hh = 7.0 * max(float(layer), 1.0)
            u = np.clip(np.minimum(ss, s[-1] - ss) / max(ramp, 1e-3), 0, 1)
            z = hh * (3 * u ** 2 - 2 * u ** 3)
        return s, ss, R, z + 1.2, lm, big

    deck = Acc()
    towers = []  # x, y, dirx, diry, height, half width, kind
    cables = []
    BIG = {}  # no towers or cables: Pont Hassan II and Pont Moulay Youssef are beam bridges
    best = {}
    car_z = {}
    for k in range(len(d["br_start"])):
        P = d["br_xy"][d["br_start"][k]:d["br_start"][k] + d["br_len"][k]].astype(np.float64)
        hw, L, layer = d["br_meta"][k]
        if len(P) < 2:
            continue
        s, ss, R, z, lm, big = profile(P, layer)
        Lf, Rt = ribbon(R, hw, z)
        m = len(R)
        V = np.concatenate([Lf, Rt, Lf - [0, 0, 2.2], Rt - [0, 0, 2.2]])
        i = np.arange(m - 1)
        q = np.concatenate([np.stack([i + m, i + 1 + m, i + 1, i], 1),  # top (right -> left)
                            np.stack([i + 2 * m, i + 1 + 2 * m, i + 1 + 3 * m, i + 3 * m], 1),  # bottom
                            np.stack([i, i + 1, i + 1 + 2 * m, i + 2 * m], 1),  # left side
                            np.stack([i + 3 * m, i + 1 + 3 * m, i + 1 + m, i + m], 1)])  # right side
        deck.add(V, quads=q, part=1 if big else 0, wuv=np.c_[np.tile(ss, 4), np.zeros(4 * m), np.zeros(4 * m)])
        car_z[k] = (ss, z)
        nm = names[k]
        if big and nm in BIG and (nm not in best or s[-1] > best[nm][0]):
            best[nm] = (s[-1], R, ss, z, lm, hw)
    for nm, (L, R, ss, z, lm, hw) in best.items():
        th, kind = BIG[nm]
        # shoreline crossings
        cr = np.nonzero(lm[1:] != lm[:-1])[0]
        tw = []
        for c in cr:
            to_water = bool(lm[c] and not lm[c + 1])
            k2 = int(np.clip(c + (5 if to_water else -4), 1, len(R) - 2))
            dvec = R[k2 + 1] - R[k2 - 1]
            dvec /= np.linalg.norm(dvec)
            tw.append((k2, dvec))
            towers.append([R[k2, 0], R[k2, 1], dvec[0], dvec[1], th, 20.0 if kind != 0 else 17.0, kind, z[k2]])
        tw.sort(key=lambda a: a[0])
        nrm_all = None
        for a, b in zip(tw[:-1], tw[1:]):
            ka, kb = a[0], b[0]
            if not (~lm[ka:kb]).mean() > 0.6:
                continue
            for side in (-1, 1):
                pts = []
                for j in range(ka, kb + 1):
                    u = (j - ka) / max(kb - ka, 1)
                    dv = R[min(j + 1, len(R) - 1)] - R[max(j - 1, 0)]
                    dv /= np.linalg.norm(dv)
                    nr = np.array([-dv[1], dv[0]])
                    zc = (th - 2) + ((z[j] + 5) - (th - 2)) * (1 - (2 * u - 1) ** 2)
                    pts.append([R[j, 0] + nr[0] * side * 14, R[j, 1] + nr[1] * side * 14, zc])
                cables.append(np.array(pts, np.float32))
        # back-stays from the outer towers down to the deck
        for (k2, dv), sign in ((tw[0], -1), (tw[-1], 1)) if len(tw) >= 2 else ():
            k3 = int(np.clip(k2 + sign * 22, 0, len(R) - 1))
            for side in (-1, 1):
                nr = np.array([-dv[1], dv[0]])
                a_ = np.array([R[k2, 0] + nr[0] * side * 14, R[k2, 1] + nr[1] * side * 14, th - 2])
                b_ = np.array([R[k3, 0] + nr[0] * side * 14, R[k3, 1] + nr[1] * side * 14, z[k3] + 1.0])
                u = np.linspace(0, 1, 12)[:, None]
                pts = a_ * (1 - u) + b_ * u
                pts[:, 2] -= 6 * np.sin(np.pi * u[:, 0])
                cables.append(pts.astype(np.float32))
    print("bridge decks verts", deck.n, "towers", len(towers), "cables", len(cables), "named", list(best.keys()), flush=True)

    pier = Acc()
    for k in range(len(d["pp_start"])):
        P = d["pp_xy"][d["pp_start"][k]:d["pp_start"][k] + d["pp_len"][k]].astype(np.float64)
        try:
            pts, tris = tess([P])
        except Exception:
            continue
        if not len(tris):
            continue
        pier.add(np.c_[pts, np.full(len(pts), 0.9)], tris=tris, part=0, wuv=np.c_[pts, np.ones(len(pts))])
        walls(pier, P, -15.0, 0.9, 0)
    for k in range(len(d["pl_start"])):
        P = d["pl_xy"][d["pl_start"][k]:d["pl_start"][k] + d["pl_len"][k]].astype(np.float64)
        if len(P) < 2:
            continue
        Lf, Rt = ribbon(P, 3.0, np.full(len(P), 0.9))
        m = len(P)
        i = np.arange(m - 1)
        V = np.concatenate([Lf, Rt, Lf - [0, 0, 15.9], Rt - [0, 0, 15.9]])
        q = np.concatenate([np.stack([i + m, i + 1 + m, i + 1, i], 1), np.stack([i, i + 1, i + 1 + 2 * m, i + 2 * m], 1),
                            np.stack([i + 3 * m, i + 1 + 3 * m, i + 1 + m, i + m], 1)])
        pier.add(V, quads=q, part=0, wuv=np.c_[V[:, :2], np.ones(len(V))])
    print("piers verts", pier.n, flush=True)
    out = {}
    out.update(deck.out("d_"))
    if pier.n:
        out.update(pier.out("pr_"))
    out["towers"] = np.array(towers, np.float32).reshape(-1, 8)
    # heights for the car routes that run on bridges (same profile as the decks)
    aux = np.load(os.path.join(RD, "cityaux.npz"))
    rt_z = np.zeros(len(aux["rt_xy"]), np.float32)
    nbr = 0
    for k in range(len(aux["rt_start"])):
        if aux["rt_meta"][k, 2] < 0.5:
            continue
        a, n = int(aux["rt_start"][k]), int(aux["rt_len"][k])
        P = aux["rt_xy"][a:a + n].astype(np.float64)
        if len(P) < 2:
            continue
        s, ss, R, z, lm, big = profile(P, aux["rt_meta"][k, 5])
        rt_z[a:a + n] = np.interp(s, ss, z) + 0.4
        nbr += 1
    out["rt_z"] = rt_z
    print("car routes on bridges", nbr, flush=True)
    if cables:
        out["cab_xy"] = np.concatenate(cables)
        out["cab_len"] = np.array([len(c) for c in cables], np.int32)
    return out


out = {}
out.update(buildings())
out.update(land())
out.update(extras())
np.savez_compressed(os.path.join(RD, "city.npz"), **out)
print("city.npz MB", round(os.path.getsize(os.path.join(RD, "city.npz")) / 1e6, 1), "in", round(time.time() - t0), "s", flush=True)
