"""RABAT stage A (plain Python): map json -> parts, rasters, paths, trees.

HOMETOWN's stage A from the MANIFEST skill, moved to Rabat. What changed: the slab comes from frame.json,
water is read from polygons instead of coastlines, unmapped heights are estimates that stay marked as
estimates, the facades are Rabat's, and the flight follows Avenue Mohamed V.

Reads osm/*.json (written by fetch_overture.py). Writes work/*.npz for stage B and render_data/* for the scene.
Run: python prep_a.py
Map data (c) OpenStreetMap contributors, Overture Maps Foundation, Microsoft.
"""
from __future__ import annotations

import colorsys
import json
import math
import re
import sys
import time
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra

HERE = Path(__file__).resolve().parent
OSM = HERE / "osm"
WORK = HERE / "work"
RD = HERE / "render_data"
WORK.mkdir(exist_ok=True)
RD.mkdir(exist_ok=True)

FRAME = json.loads((OSM / "frame.json").read_text(encoding="utf-8"))
LAT0, LON0, ROT = FRAME["lat0"], FRAME["lon0"], math.radians(FRAME["rot_deg"])
KX = 111.19 * math.cos(math.radians(LAT0)) * 1000.0
KY = 111.19 * 1000.0
U0, U1 = (x * 1000.0 for x in FRAME["u"])
V0, V1 = (x * 1000.0 for x in FRAME["v"])
UC, VC = (U0 + U1) / 2, (V0 + V1) / 2
HX, HY = (V1 - V0) / 2, (U1 - U0) / 2  # 1890, 2700
PX = float(FRAME["px"])  # metres per pixel
W, H = int(round(2 * HX / PX)), int(round(2 * HY / PX))
PIN_LL = tuple(FRAME["pin"])
SCALE = int(FRAME["scale"])
AVENUE = FRAME["avenue"]
rng = np.random.default_rng(11)


def ll2xy(lat, lon):
    xe = (np.asarray(lon, float) - LON0) * KX
    yn = (np.asarray(lat, float) - LAT0) * KY
    u = xe * math.sin(ROT) + yn * math.cos(ROT)
    v = xe * math.cos(ROT) - yn * math.sin(ROT)
    return np.stack([v - VC, u - UC], -1)


def geom_xy(g):
    return ll2xy([p["lat"] for p in g], [p["lon"] for p in g])


def to_px(P):
    P = np.asarray(P, float)
    return np.stack([(P[..., 0] + HX) / PX, (HY - P[..., 1]) / PX], -1)


def num(s, default=None):
    if s is None:
        return default
    m = re.match(r"^\s*(-?\d+(?:[.,]\d+)?)\s*(m|meters|metres|ft|feet|')?", str(s).lower())
    if not m:
        return default
    x = float(m.group(1).replace(",", "."))
    if m.group(2) in ("ft", "feet", "'"):
        x *= 0.3048
    return x


def area2(P):
    x, y = P[:, 0], P[:, 1]
    return float(x @ np.roll(y, -1) - y @ np.roll(x, -1))


def clean_ring(P):
    P = np.asarray(P, float)
    if len(P) > 1 and np.allclose(P[0], P[-1], atol=1e-3):
        P = P[:-1]
    keep = np.ones(len(P), bool)
    keep[1:] = np.linalg.norm(P[1:] - P[:-1], axis=1) > 0.05
    P = P[keep]
    return P


def pip(pt, P):
    x, y = pt
    xs, ys = P[:, 0], P[:, 1]
    xj, yj = np.roll(xs, 1), np.roll(ys, 1)
    c = ((ys > y) != (yj > y)) & (x < (xj - xs) * (y - ys) / (yj - ys + 1e-30) + xs)
    return bool(c.sum() & 1)


def centroid(P):
    a = area2(P)
    if abs(a) < 1e-9:
        return P.mean(0)
    x, y = P[:, 0], P[:, 1]
    xn, yn = np.roll(x, -1), np.roll(y, -1)
    cr = x * yn - xn * y
    return np.array([((x + xn) * cr).sum(), ((y + yn) * cr).sum()]) / (3 * a)


def assemble(members):
    """Join member ways of a multipolygon into closed rings per role."""
    out = {"outer": [], "inner": []}
    for role in ("outer", "inner"):
        segs = [geom_xy(m["geometry"]) for m in members if m.get("type") == "way" and m.get("geometry")
                and (m.get("role") or "outer") == role]
        segs = [s for s in segs if len(s) >= 2]
        while segs:
            cur = segs.pop()
            changed = True
            while changed and not np.allclose(cur[0], cur[-1], atol=0.05):
                changed = False
                for i, s in enumerate(segs):
                    if np.allclose(s[0], cur[-1], atol=0.05):
                        cur = np.concatenate([cur, s[1:]])
                    elif np.allclose(s[-1], cur[-1], atol=0.05):
                        cur = np.concatenate([cur, s[::-1][1:]])
                    elif np.allclose(s[-1], cur[0], atol=0.05):
                        cur = np.concatenate([s[:-1], cur])
                    elif np.allclose(s[0], cur[0], atol=0.05):
                        cur = np.concatenate([s[::-1][:-1], cur])
                    else:
                        continue
                    segs.pop(i)
                    changed = True
                    break
            if len(cur) >= 4 and np.allclose(cur[0], cur[-1], atol=0.05):
                out[role].append(clean_ring(cur))
    return out


CSS = {"white": "#f2f2f0", "black": "#1c1c1e", "gray": "#8a8a8a", "grey": "#8a8a8a", "silver": "#c0c0c0", "red": "#9a3b2e",
       "brown": "#6e4a36", "beige": "#d8c9a8", "tan": "#c8a87a", "yellow": "#d9c067", "orange": "#c9783a", "green": "#5a7a5a",
       "blue": "#4a6a8a", "lightgrey": "#c9c9c9", "lightgray": "#c9c9c9", "darkgrey": "#555555", "darkgray": "#555555",
       "maroon": "#6a2a2a", "navy": "#26344f", "cream": "#e9dfc6", "sandstone": "#c8b48c", "ivory": "#ece6d6",
       "lightblue": "#9fb8c9", "darkblue": "#27384f", "pink": "#d9a9a4", "gold": "#b9973f", "bronze": "#7a5a34",
       "copper": "#6f9a86", "khaki": "#bdb07a", "teal": "#3f7a7a", "purple": "#5c4a6a", "lightbrown": "#9a7658",
       "darkbrown": "#4a3324", "darkred": "#6b2a22", "darkgreen": "#35503a", "glass": "#5f7f93", "brick": "#8a4a3a"}


def parse_color(s):
    if not s:
        return None
    s = str(s).strip().lower().replace(" ", "").replace("_", "")
    s = CSS.get(s, s)
    m = re.match(r"^#([0-9a-f]{6})$", s)
    if m:
        h = m.group(1)
        return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    m = re.match(r"^#([0-9a-f]{3})$", s)
    if m:
        return tuple(int(c * 2, 16) / 255 for c in m.group(1))
    return None


def srgb2lin(c):
    c = np.asarray(c, float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


# ------------------------------------------------------------------ load
def load_elements():
    els = {}
    for f in sorted(x for x in OSM.glob("*.json") if x.stem not in ("rels", "relw", "frame")):
        d = json.loads(f.read_text(encoding="utf-8"))
        for e in d["elements"]:
            els[(e["type"], e["id"])] = e
    rel = {}
    if (OSM / "rels.json").exists():
        d = json.loads((OSM / "rels.json").read_text(encoding="utf-8"))
        for e in d["elements"]:
            if e["type"] == "relation":
                rel[e["id"]] = e
    relw = []
    if (OSM / "relw.json").exists():
        relw = [e for e in json.loads((OSM / "relw.json").read_text(encoding="utf-8"))["elements"] if e["type"] == "relation"]
    return els, rel, relw


def inside_slab(P, margin=0.0):
    return bool((np.abs(P[:, 0]) <= HX - margin).all() and (np.abs(P[:, 1]) <= HY - margin).all())


# ------------------------------------------------------------------ buildings
def collect_buildings(els, rels):
    items = []  # dict(outer, holes, tags, is_part, key)
    for (typ, eid), e in els.items():
        t = e.get("tags") or {}
        isb = "building" in t and t.get("building") not in ("no",)
        isp = "building:part" in t and t.get("building:part") not in ("no",)
        if not (isb or isp):
            continue
        if typ == "way":
            g = e.get("geometry")
            if not g or len(g) < 4:
                continue
            P = clean_ring(geom_xy(g))
            if len(P) < 3:
                continue
            items.append(dict(outer=P, holes=[], tags=t, is_part=isp and not isb, key=("w", eid)))
        elif typ == "relation":
            r = rels.get(eid)
            if not r or (r.get("tags") or {}).get("type") != "multipolygon":
                continue
            rings = assemble(r.get("members") or [])
            for o in rings["outer"]:
                if len(o) < 3:
                    continue
                holes = [h for h in rings["inner"] if len(h) >= 3 and pip(centroid(h), o)]
                items.append(dict(outer=o, holes=holes, tags=t, is_part=isp and not isb, key=("r", eid)))
    out = []
    for it in items:
        P = it["outer"]
        a = area2(P)
        if abs(a) < 8.0:
            continue
        if a < 0:
            P = P[::-1].copy()
        if not inside_slab(P, 6.0):
            continue
        it["outer"] = P
        it["holes"] = [h if area2(h) < 0 else h[::-1].copy() for h in it["holes"]]  # holes clockwise
        it["area"] = abs(a) / 2
        it["c"] = centroid(P)
        it["medina"] = any(np.hypot(*(it["c"] - ll2xy(la, lo))) < r for la, lo, r in MEDINAS)
        out.append(it)
    return out


def heights(it):
    t = it["tags"]
    h = num(t.get("height"))
    est = False
    lv = num(t.get("building:levels"))
    if h is None and lv is not None:
        h = lv * 3.3 + 1.5
    if h is None and t.get("est_height") is not None:
        h = float(t["est_height"])  # nobody measured it: the fetch step estimated it from its neighbours
        est = True
    if h is None:
        kind = t.get("building") or t.get("building:part")
        h = {"shed": 3.5, "roof": 4.5, "garage": 3.5, "garages": 3.5, "kiosk": 3.0, "service": 4.0, "hut": 3.0}.get(kind, 14.0)
        est = True
    z0 = num(t.get("min_height"))
    if z0 is None:
        ml = num(t.get("building:min_level"))
        z0 = ml * 3.3 if ml is not None else 0.0
    h = max(h, z0 + 1.0, 2.5)
    return z0, h, est


PAL = {  # facade families: list of sRGB colours. Rabat is lime wash, cream and sand, with ochre rammed earth
    "brick": ["#c98f62", "#bd8458", "#d19a70", "#b87a50", "#c9906a"],  # ochre and rose render
    "brown": ["#b26a3e", "#a86238", "#bb7446"],  # rammed earth
    "pale": ["#efe9dc", "#e9e1d0", "#f3efe6", "#e4dccb", "#ece5d6", "#f5f1e8"],  # lime wash
    "lime": ["#e2d6bd", "#d9cbb0", "#e8dec9", "#d2c4a8", "#dccfb4"],  # cream and sand
    "conc": ["#b9b6ae", "#aeaba3", "#c3c0b8", "#a5a39c"],
    "glass": ["#4d6a7c", "#44627a", "#587587", "#3e596c", "#5f7d8c"],
    "dark": ["#3a3d40", "#44474a", "#34373b"],
}
MEDINAS = [(m["lat"], m["lon"], m["radius"]) for m in FRAME.get("low_districts", [])]


def facade(it, h, rnd):
    t = it["tags"]
    col = parse_color(t.get("building:colour") or t.get("building:color"))
    mat = (t.get("building:material") or "").lower()
    r1, r2 = rnd.random(), rnd.random()
    if mat in ("glass", "mirror"):
        fam = "glass"
    elif mat in ("brick",):
        fam = "brick"
    elif mat in ("concrete", "cement_block"):
        fam = "conc"
    elif mat in ("stone", "limestone", "sandstone", "marble", "granite"):
        fam = "lime"
    elif mat in ("metal", "steel"):
        fam = "dark"
    elif h > 100:
        fam = "glass"  # the Mohammed VI Tower
    elif h > 60:
        fam = "glass" if r1 < 0.8 else "lime"
    elif h > 24:
        fam = "lime" if r1 < 0.4 else ("pale" if r1 < 0.78 else ("glass" if r1 < 0.92 else "conc"))
    elif it.get("medina"):
        fam = "pale" if r1 < 0.86 else ("lime" if r1 < 0.96 else "brick")
    else:
        fam = "pale" if r1 < 0.5 else ("lime" if r1 < 0.8 else ("brick" if r1 < 0.92 else "conc"))
    tagged = col is not None
    if col is None:
        pal = PAL[fam]
        col = parse_color(pal[int(r2 * len(pal)) % len(pal)])
        hh, ll, ss = colorsys.rgb_to_hls(*col)
        col = colorsys.hls_to_rgb(hh, min(max(ll * (0.92 + 0.16 * rnd.random()), 0.0), 1.0), ss * (0.85 + 0.25 * rnd.random()))
    else:
        hh, ll, ss = colorsys.rgb_to_hls(*col)
        if ss < 0.18 and 0.28 < ll < 0.62 and h > 60:
            fam = "glass"
        elif ll < 0.22:
            fam = "dark"
        elif ss > 0.25 and (hh < 0.08 or hh > 0.95):
            fam = "brick"
    if t.get("rampart"):
        fam = "wall"  # rammed earth: no windows, floodlit at night
    fid = ["brick", "brown", "pale", "lime", "conc", "glass", "dark", "wall"].index(fam)
    rc = parse_color(t.get("roof:colour") or t.get("roof:color"))
    return fid, col, rc, tagged


def split_block(o, rnd):
    """A medina block that the map carries as one outline, cut into house-sized pieces in staggered rows.
    The pieces are parts of the same building: the counter still counts the outline once."""
    from shapely import affinity
    from shapely.geometry import Polygon, box

    poly = Polygon(o["outer"], o["holes"])
    if not poly.is_valid:
        poly = poly.buffer(0)
    c = np.array(poly.minimum_rotated_rectangle.exterior.coords)
    e = c[1] - c[0]
    ang = math.degrees(math.atan2(e[1], e[0]))
    rot = affinity.rotate(poly, -ang, origin=(0, 0))
    x0, y0, x1, y1 = rot.bounds

    def cuts(a, b):
        out = [a]
        while out[-1] < b:
            out.append(out[-1] + rnd.uniform(9.0, 17.0))
        return out

    pieces = []
    xs = cuts(x0 - rnd.uniform(0, 6), x1)
    for i in range(len(xs) - 1):
        ys = cuts(y0 - rnd.uniform(0, 9), y1)
        for j in range(len(ys) - 1):
            g = rot.intersection(box(xs[i], ys[j], xs[i + 1], ys[j + 1]))
            for q in (g.geoms if hasattr(g, "geoms") else [g]):
                if q.geom_type != "Polygon" or q.area < 14:
                    continue
                q = affinity.rotate(q, ang, origin=(0, 0))
                P = clean_ring(np.array(q.exterior.coords))
                if len(P) < 3:
                    continue
                if area2(P) < 0:
                    P = P[::-1].copy()
                holes = []
                for hh in q.interiors:
                    Hh = clean_ring(np.array(hh.coords))
                    if len(Hh) >= 3:
                        holes.append(Hh if area2(Hh) < 0 else Hh[::-1].copy())
                pieces.append(dict(outer=P, holes=holes, tags=o["tags"], is_part=True, key=o["key"], area=float(q.area),
                                   c=centroid(P), medina=True))
    return pieces


def build_parts(els, rels):
    items = collect_buildings(els, rels)
    outlines = [i for i in items if not i["is_part"]]
    parts = [i for i in items if i["is_part"]]
    print("outlines", len(outlines), "parts", len(parts), flush=True)
    # grid index of outlines
    cell = 80.0
    grid = defaultdict(list)
    for k, o in enumerate(outlines):
        mn, mx = o["outer"].min(0), o["outer"].max(0)
        for gx in range(int(mn[0] // cell), int(mx[0] // cell) + 1):
            for gy in range(int(mn[1] // cell), int(mx[1] // cell) + 1):
                grid[(gx, gy)].append(k)
        o["parts"] = []
    orphan = 0
    for p in parts:
        c = p["c"]
        hit = None
        for k in grid.get((int(c[0] // cell), int(c[1] // cell)), []):
            if pip(c, outlines[k]["outer"]):
                hit = k
                break
        if hit is None:
            orphan += 1
            p["own"] = -1
        else:
            outlines[hit]["parts"].append(p)
            p["own"] = hit
    out = []
    n_est = 0
    replaced = 0
    n_split = 0
    for k, o in enumerate(outlines):
        rnd = np.random.default_rng(o["key"][1] * 2654435761 % (2 ** 31))  # the same on every run
        z0, h, est = heights(o)
        n_est += est
        fid, col, rc, tagged = facade(o, h, rnd)
        pa = sum(p["area"] for p in o["parts"])
        o["h"] = h
        if o["parts"] and pa >= 0.5 * o["area"]:
            replaced += 1
            for p in o["parts"]:
                pz0, ph, _ = heights(p)
                pf, pc, prc, ptag = facade(p, ph, rnd)
                if not ptag:
                    pf, pc = fid, col
                out.append(dict(it=p, z0=pz0, h=ph, fid=pf, col=pc, rc=prc or rc, bld=k, est=False, lm=True))
        elif o["medina"] and est and o["area"] > 700.0:
            pieces = split_block(o, rnd)
            n_split += 1
            for p in pieces:
                ph = float(np.clip(h + rnd.choice([-3.2, 0.0, 0.0, 3.2]) + rnd.uniform(-0.4, 0.4), 3.6, 13.0))
                pf, pc, prc, _ = facade(p, ph, rnd)
                out.append(dict(it=p, z0=0.0, h=ph, fid=pf, col=pc, rc=prc, bld=k, est=True, lm=False))
        else:
            out.append(dict(it=o, z0=z0, h=h, fid=fid, col=col, rc=rc, bld=k, est=est, lm=False))
            for p in o["parts"]:
                pz0, ph, _ = heights(p)
                if ph <= h + 0.5:
                    continue
                pf, pc, prc, ptag = facade(p, ph, rnd)
                if not ptag:
                    pf, pc = fid, col
                out.append(dict(it=p, z0=max(pz0, h - 0.3), h=ph, fid=pf, col=pc, rc=prc or rc, bld=k, est=False, lm=True))
    for p in parts:
        if p["own"] == -1:
            rnd = np.random.default_rng(p["key"][1] * 2654435761 % (2 ** 31))
            pz0, ph, est = heights(p)
            pf, pc, prc, _ = facade(p, ph, rnd)
            out.append(dict(it=p, z0=pz0, h=ph, fid=pf, col=pc, rc=prc, bld=-1, est=est, lm=True))
    print("medina blocks cut into houses", n_split, flush=True)
    print("render parts", len(out), "outlines replaced by parts", replaced, "orphan parts", orphan,
          "estimated heights", n_est, "of", len(outlines), flush=True)
    return outlines, out, n_est


def save_parts(outlines, parts):
    ring_xy, ring_start, ring_len, ring_part, ring_hole = [], [], [], [], []
    pos = 0
    P = len(parts)
    z0 = np.zeros(P, np.float32)
    z1 = np.zeros(P, np.float32)
    fid = np.zeros(P, np.int32)
    col = np.zeros((P, 3), np.float32)
    rcol = np.full((P, 3), -1.0, np.float32)
    roof = np.zeros(P, np.int32)
    roof_h = np.zeros(P, np.float32)
    bld = np.zeros(P, np.int32)
    lm = np.zeros(P, bool)
    cen = np.zeros((P, 2), np.float32)
    area = np.zeros(P, np.float32)
    ml = np.zeros(P, bool)
    for i, p in enumerate(parts):
        it = p["it"]
        t = it["tags"]
        ml[i] = bool(t.get("ml"))
        for ring, hole in [(it["outer"], False)] + [(h, True) for h in it["holes"]]:
            ring_xy.append(ring.astype(np.float32))
            ring_start.append(pos)
            ring_len.append(len(ring))
            ring_part.append(i)
            ring_hole.append(hole)
            pos += len(ring)
        z0[i], z1[i], fid[i], bld[i], lm[i] = p["z0"], p["h"], p["fid"], p["bld"], p["lm"]
        col[i] = srgb2lin(p["col"])
        if p["rc"] is not None:
            rcol[i] = srgb2lin(p["rc"])
        rs = (t.get("roof:shape") or "flat").lower()
        rh = num(t.get("roof:height"))
        if rs in ("pyramidal", "dome", "onion", "cone", "round") and not it["holes"]:
            roof[i] = 1 if rs in ("pyramidal", "cone") else 2
            roof_h[i] = min(rh if rh is not None else min(6.0, (p["h"] - p["z0"]) * 0.5), (p["h"] - p["z0"]) * 0.98)
        cen[i] = it["c"]
        area[i] = it["area"]
    np.savez_compressed(WORK / "parts.npz", ring_xy=np.concatenate(ring_xy), ring_start=np.array(ring_start, np.int64),
                        ring_len=np.array(ring_len, np.int32), ring_part=np.array(ring_part, np.int32),
                        ring_hole=np.array(ring_hole, bool), z0=z0, z1=z1, fid=fid, col=col, rcol=rcol, roof=roof,
                        roof_h=roof_h, bld=bld, lm=lm, cen=cen, area=area, ml=ml)
    return dict(z1=z1, z0=z0, cen=cen, area=area, fid=fid)


# ------------------------------------------------------------------ roads
ROADW = {"motorway": 13.0, "trunk": 11.0, "primary": 10.5, "secondary": 8.5, "tertiary": 6.5, "residential": 5.0,
         "unclassified": 4.8, "living_street": 3.5, "pedestrian": 4.0, "motorway_link": 4.5, "trunk_link": 4.5,
         "primary_link": 4.5, "secondary_link": 4.0, "tertiary_link": 4.0}
HWQ = np.array([3.5, 4.5, 5.0, 6.5, 8.5, 10.5, 13.0])


def collect_roads(els):
    roads = []
    for (typ, eid), e in els.items():
        t = e.get("tags") or {}
        hw = t.get("highway")
        if typ != "way" or hw not in ROADW or not e.get("geometry"):
            continue
        P = geom_xy(e["geometry"])
        if len(P) < 2:
            continue
        ll = np.array([(round(p["lat"] * 1e7), round(p["lon"] * 1e7)) for p in e["geometry"]], np.int64)
        lanes = num(t.get("lanes"))
        hw_w = ROADW[hw]
        if lanes and hw not in ("motorway", "trunk"):
            hw_w = max(hw_w, min(lanes, 6) * 1.65 + 1.8)
        tunnel = t.get("tunnel") not in (None, "no")
        bridge = t.get("bridge") not in (None, "no")
        ow = t.get("oneway")
        oneway = 1 if ow in ("yes", "1", "true") else (-1 if ow in ("-1", "reverse") else 0)
        if hw == "motorway" and ow is None:
            oneway = 1
        roads.append(dict(P=P, ll=ll, hw=hw, hwid=float(HWQ[np.abs(HWQ - hw_w).argmin()]), tunnel=tunnel, bridge=bridge,
                          oneway=oneway, name=t.get("name") or "", layer=num(t.get("layer"), 0.0), id=eid))
    return roads


def road_graph(roads, pin_xy):
    ids = {}
    xy = []

    def nid(key, p):
        k = (int(key[0]), int(key[1]))
        if k not in ids:
            ids[k] = len(xy)
            xy.append(p)
        return ids[k]

    I, J, L = [], [], []
    for r in roads:
        r["n"] = [nid(k, p) for k, p in zip(r["ll"], r["P"])]
        seg = np.linalg.norm(r["P"][1:] - r["P"][:-1], axis=1)
        r["seg"] = seg
        for a, b, l in zip(r["n"][:-1], r["n"][1:], seg):
            I += [a, b]
            J += [b, a]
            L += [l + 1e-3, l + 1e-3]
    xy = np.array(xy)
    n = len(xy)
    G = coo_matrix((L, (I, J)), shape=(n, n)).tocsr()
    on = np.zeros(n, bool)
    for r in roads:
        if not r["tunnel"] and not r["bridge"]:
            on[r["n"]] = True
    from scipy.sparse.csgraph import connected_components
    ncomp, comp = connected_components(G, directed=False)
    main = np.bincount(comp).argmax()
    cand = np.where(on & (comp == main))[0]
    src = cand[np.linalg.norm(xy[cand] - pin_xy, axis=1).argmin()]
    dist = dijkstra(G, indices=src)
    far = np.isfinite(dist)
    # parts of the network that only connect outside the slab: straight-line distance with the usual detour factor
    eu = np.linalg.norm(xy - pin_xy, axis=1)
    k_det = float(np.median(dist[far & (eu > 500)] / eu[far & (eu > 500)]))
    dist[~far] = eu[~far] * k_det
    dmax = float(dist.max())
    print("components", ncomp, "main share", round(float((comp == main).mean()), 3), "detour factor", round(k_det, 3), flush=True)
    print("graph nodes", n, "reachable", int(far.sum()), "max network distance m", round(float(dmax)), flush=True)
    return xy, dist, float(dmax), src


def chain_routes(roads):
    """Join ways with the same name and class into long polylines (for cars and bridges)."""
    groups = defaultdict(list)
    for r in roads:
        if r["tunnel"]:
            continue
        groups[(r["name"], r["hw"] if not r["bridge"] else "bridge:" + r["hw"], r["oneway"] != 0)].append(r)
    routes = []
    for (name, hw, ow), rs in groups.items():
        rs = list(rs)
        used = [False] * len(rs)
        ends = defaultdict(list)
        for i, r in enumerate(rs):
            ends[r["n"][0]].append(i)
            ends[r["n"][-1]].append(i)
        for i, r in enumerate(rs):
            if used[i]:
                continue
            used[i] = True
            nodes = list(r["n"])
            pts = [r["P"]]
            fwd = r["oneway"] if r["oneway"] != 0 else 1
            # extend forward
            for direction in (1, -1):
                while True:
                    end = nodes[-1] if direction == 1 else nodes[0]
                    nxt = [j for j in ends[end] if not used[j]]
                    if len(nxt) != 1:
                        break
                    j = nxt[0]
                    used[j] = True
                    q = rs[j]
                    qn, qp = list(q["n"]), q["P"]
                    same = (qn[0] == end) if direction == 1 else (qn[-1] == end)
                    if not same:
                        qn, qp = qn[::-1], qp[::-1]
                        if q["oneway"] != 0:
                            pass
                    if direction == 1:
                        nodes += qn[1:]
                        pts.append(qp[1:])
                    else:
                        nodes = qn[:-1] + nodes
                        pts.insert(0, qp[:-1])
            P = np.concatenate(pts)
            if fwd == -1:
                P = P[::-1]
            L = float(np.linalg.norm(P[1:] - P[:-1], axis=1).sum())
            routes.append(dict(P=P, name=name, hw=hw.replace("bridge:", ""), bridge=hw.startswith("bridge:"),
                               oneway=ow, L=L, hwid=rs[i]["hwid"], layer=max(q["layer"] for q in rs)))
    return routes


# ------------------------------------------------------------------ rasters
def enc16(x, lo, hi):
    return np.clip((x - lo) / (hi - lo) * 65535.0, 0, 65535).astype(np.uint16)


def draw_poly(img, rings, val):
    cv2.fillPoly(img, [np.round(to_px(r)).astype(np.int32) for r in rings], val)


def main():
    t0 = time.time()
    els, rels, relw = load_elements()
    print("elements", len(els), "relations with members", len(rels), flush=True)
    pin = ll2xy(*PIN_LL)
    print("pin xy", pin.round(1), flush=True)
    outlines, parts, n_est = build_parts(els, rels)
    pinfo = save_parts(outlines, parts)

    # ---- masks
    bmask = np.zeros((H, W), np.uint8)
    for p in parts:
        if p["z0"] < 2.0:
            draw_poly(bmask, [p["it"]["outer"]], 255)
    roads = collect_roads(els)
    print("road ways", len(roads), flush=True)

    # land mask: the map carries the ocean, the Bouregreg and the ponds as polygons, so water is drawn directly
    wat0 = np.zeros((H, W), np.uint8)
    nwat = 0
    for (typ, eid), e in els.items():
        t = e.get("tags") or {}
        if t.get("natural") != "water":
            continue
        if typ == "way" and e.get("geometry") and len(e["geometry"]) >= 4:
            draw_poly(wat0, [geom_xy(e["geometry"])], 255)
            nwat += 1
        elif typ == "relation" and eid in rels:
            rr = assemble(rels[eid].get("members") or [])
            one = np.zeros((H, W), np.uint8)
            for o in rr["outer"]:
                draw_poly(one, [o], 255)
            for hh in rr["inner"]:
                draw_poly(one, [hh], 0)  # islands and sand bars
            wat0 |= one
            nwat += 1
    land = wat0 == 0
    print("water polygons", nwat, "land share", round(float(land.mean()), 3), flush=True)
    land[bmask > 0] = True
    land = cv2.morphologyEx(land.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)).astype(bool)
    np.save(WORK / "land_mask.npy", land)

    # land contours for stage B
    cnts, hier = cv2.findContours(land.astype(np.uint8), cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    rings, parent = [], []
    for c, hh in zip(cnts, hier[0]):
        if cv2.contourArea(c) < 60:
            rings.append(None)
            parent.append(-2)
            continue
        ap = cv2.approxPolyDP(c, 0.8, True)[:, 0, :].astype(float)
        xy = np.stack([ap[:, 0] * PX - HX, HY - ap[:, 1] * PX], 1)
        rings.append(xy)
        parent.append(int(hh[3]))
    lr_xy, lr_start, lr_len, lr_parent = [], [], [], []
    remap = {}
    pos = 0
    for i, r in enumerate(rings):
        if r is None or len(r) < 3:
            continue
        remap[i] = len(lr_start)
        lr_xy.append(r.astype(np.float32))
        lr_start.append(pos)
        lr_len.append(len(r))
        lr_parent.append(parent[i])
        pos += len(r)
    lr_parent = [remap.get(p, -1) if p >= 0 else -1 for p in lr_parent]
    np.savez_compressed(WORK / "land.npz", xy=np.concatenate(lr_xy), start=np.array(lr_start), len=np.array(lr_len),
                        parent=np.array(lr_parent))
    print("land rings", len(lr_start), "verts", pos, flush=True)

    # ---- road SDF and burn time
    xy, dist, dmax, src = road_graph(roads, pin)
    sdf = np.full((H, W), 1e6, np.float32)
    for hwv in HWQ:
        cl = np.full((H, W), 255, np.uint8)
        any_ = False
        for r in roads:
            if r["tunnel"] or r["bridge"] or r["hwid"] != hwv:
                continue
            cv2.polylines(cl, [np.round(to_px(r["P"]) * 16).astype(np.int32)], False, 0, 1, cv2.LINE_8, 4)
            any_ = True
        if not any_:
            continue
        d = cv2.distanceTransform(cl, cv2.DIST_L2, 5) * PX - hwv
        np.minimum(sdf, d, out=sdf)
    sdf[~land] = np.maximum(sdf[~land], 6.0)  # no asphalt on water
    # burn time field from seeds along the centre lines
    seeds_px, seeds_val = [], []
    total_len = 0.0
    for r in roads:
        if r["tunnel"]:
            continue
        P = r["P"]
        dn = dist[r["n"]]
        inside = (np.abs(P[:, 0]) < HX) & (np.abs(P[:, 1]) < HY)
        for a in range(len(P) - 1):
            l = r["seg"][a]
            if inside[a] or inside[a + 1]:
                total_len += l
            if r["bridge"]:
                continue
            k = max(int(l / 3.0), 1)
            s = np.linspace(0, 1, k + 1)
            pts = P[a][None] * (1 - s[:, None]) + P[a + 1][None] * s[:, None]
            seeds_px.append(to_px(pts))
            seeds_val.append(dn[a] * (1 - s) + dn[a + 1] * s)
    sp = np.round(np.concatenate(seeds_px)).astype(int)
    sv = np.concatenate(seeds_val)
    ok = (sp[:, 0] >= 0) & (sp[:, 0] < W) & (sp[:, 1] >= 0) & (sp[:, 1] < H)
    sp, sv = sp[ok], sv[ok]
    src_img = np.full((H, W), 255, np.uint8)
    src_img[sp[:, 1], sp[:, 0]] = 0
    _, labels = cv2.distanceTransformWithLabels(src_img, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    lut = np.zeros(labels.max() + 1, np.float32)
    lut[labels[sp[:, 1], sp[:, 0]]] = sv
    burn = lut[labels] / dmax
    burn = cv2.GaussianBlur(burn, (0, 0), 1.2)
    print("streets inside slab km", round(total_len / 1000, 1), flush=True)

    # ---- parks
    pk = np.zeros((H, W), np.uint8)
    npark = 0
    for (typ, eid), e in els.items():
        t = e.get("tags") or {}
        isp = t.get("leisure") in ("park", "garden", "dog_park", "playground") or t.get("landuse") in (
            "grass", "cemetery", "recreation_ground", "village_green") or t.get("natural") in ("wood", "scrub", "grassland")
        if not isp:
            continue
        if typ == "way" and e.get("geometry") and len(e["geometry"]) >= 4:
            draw_poly(pk, [geom_xy(e["geometry"])], 255)
            npark += 1
    for eid, r in rels.items():
        if (r.get("tags") or {}).get("leisure") in ("park", "garden"):
            rr = assemble(r.get("members") or [])
            for o in rr["outer"]:
                draw_poly(pk, [o], 255)
                npark += 1
            for hh in rr["inner"]:
                draw_poly(pk, [hh], 0)
    pk[~land] = 0
    pk[bmask > 0] = 0
    pitch = np.zeros((H, W), np.uint8)
    for (typ, eid), e in els.items():
        t = e.get("tags") or {}
        if typ == "way" and t.get("leisure") == "pitch" and e.get("geometry") and len(e["geometry"]) >= 4:
            draw_poly(pitch, [geom_xy(e["geometry"])], 255)
    pk_in = cv2.distanceTransform(pk, cv2.DIST_L2, 5) * PX
    pk_out = cv2.distanceTransform(255 - pk, cv2.DIST_L2, 5) * PX
    sdf_park = pk_out - pk_in
    print("park polygons", npark, "park share of land", round(float((pk > 0).sum() / land.sum()), 3), flush=True)

    # ---- water: shore distance and resin front
    wat = (~land).astype(np.uint8) * 255
    shore = cv2.distanceTransform(wat, cv2.DIST_L2, 5) * PX
    from skimage.graph import MCP_Geometric
    ds = 4
    small = cv2.resize(wat, (W // ds, H // ds), interpolation=cv2.INTER_NEAREST) > 0
    cost = np.where(small, 1.0, np.inf)
    # pour point: the open ocean off the river mouth, so the resin runs up the Bouregreg
    ys2, xs2 = np.nonzero(small)
    k = np.argmin((xs2 - 0.03 * small.shape[1]) ** 2 + (ys2 - 0.42 * small.shape[0]) ** 2)
    mcp = MCP_Geometric(cost, fully_connected=True)
    cum, _ = mcp.find_costs([(int(ys2[k]), int(xs2[k]))])
    fin = np.isfinite(cum)
    cmax = float(cum[fin & small].max())
    cum[~fin] = cmax
    # isolated basins: flood them from their nearest reached neighbour time
    resin = cv2.resize((cum / cmax).astype(np.float32), (W, H), interpolation=cv2.INTER_LINEAR)
    resin = cv2.GaussianBlur(resin, (0, 0), 3.0)
    print("water share", round(float((~land).mean()), 3), "resin path px", round(cmax), flush=True)

    ga = np.dstack([enc16(sdf_park, -32, 32), enc16(burn, 0, 1), enc16(sdf, -16, 48)])  # BGR -> R=road, G=burn, B=park
    gb = np.dstack([enc16(pitch.astype(np.float32), 0, 255), enc16(resin, 0, 1), enc16(shore, 0, 400)])  # R=shore, G=resin, B=pitch
    cv2.imwrite(str(RD / "ground_a.png"), ga, [cv2.IMWRITE_PNG_COMPRESSION, 6])
    cv2.imwrite(str(RD / "ground_b.png"), gb, [cv2.IMWRITE_PNG_COMPRESSION, 6])
    np.save(WORK / "sdf_road.npy", sdf)
    np.save(WORK / "park.npy", pk)
    np.save(WORK / "bmask.npy", bmask)

    # ---- height map (for camera clearance) and the flight line along Avenue Mohamed V
    hmap = np.zeros((H, W), np.float32)
    for p in sorted(parts, key=lambda q: q["h"]):
        cv2.fillPoly(hmap, [np.round(to_px(p["it"]["outer"])).astype(np.int32)], float(p["h"]))
    np.save(WORK / "hmap.npy", hmap.astype(np.float16))
    I, J, Lw = [], [], []
    for r in roads:
        if r["tunnel"]:
            continue
        k = 1.0 if r["name"].startswith(AVENUE) else 8.0
        for a, b, l in zip(r["n"][:-1], r["n"][1:], r["seg"]):
            I += [a, b]
            J += [b, a]
            Lw += [l * k + 1e-3, l * k + 1e-3]
    G2 = coo_matrix((Lw, (I, J)), shape=(len(xy), len(xy))).tocsr()
    from scipy.sparse.csgraph import connected_components
    _, comp2 = connected_components(G2, directed=False)
    main2 = np.where(comp2 == np.bincount(comp2).argmax())[0]
    a_ll = [tuple(FRAME["avenue_from"]), tuple(FRAME["avenue_to"])]
    ends = [int(main2[np.linalg.norm(xy[main2] - ll2xy(*p), axis=1).argmin()]) for p in a_ll]
    dd, pred = dijkstra(G2, indices=ends[0], return_predecessors=True)
    path = [ends[1]]
    while path[-1] != ends[0] and pred[path[-1]] >= 0:
        path.append(int(pred[path[-1]]))
    fl = xy[path[::-1]]
    np.save(WORK / "flight.npy", fl.astype(np.float32))
    print("flight line nodes", len(fl), "length m", round(float(np.linalg.norm(fl[1:] - fl[:-1], axis=1).sum())), flush=True)

    # ---- routes (cars, bridges)
    routes = chain_routes(roads)
    def in_medina(P):
        c = P[len(P) // 2]
        return any(np.hypot(*(c - ll2xy(la, lo))) < r for la, lo, r in MEDINAS)

    car_routes = [r for r in routes if r["hw"] in ("motorway", "trunk", "primary", "secondary", "tertiary", "residential",
                                                   "unclassified") and r["L"] > 60
                  and not (r["hw"] in ("residential", "unclassified") and in_medina(r["P"]))]  # no cars in the medinas' lanes
    bridges = [r for r in routes if r["bridge"] and r["L"] > 25]
    rt_xy, rt_start, rt_len, rt_meta = [], [], [], []
    pos = 0
    for r in car_routes:
        rt_xy.append(r["P"].astype(np.float32))
        rt_start.append(pos)
        rt_len.append(len(r["P"]))
        rt_meta.append([r["hwid"], 1.0 if r["oneway"] else 0.0, 1.0 if r["bridge"] else 0.0, r["L"],
                        ["motorway", "trunk", "primary", "secondary", "tertiary", "residential", "unclassified"].index(r["hw"]),
                        r["layer"]])
        pos += len(r["P"])
    br_xy, br_start, br_len, br_meta, br_names = [], [], [], [], []
    pos = 0
    for r in bridges:
        br_xy.append(r["P"].astype(np.float32))
        br_start.append(pos)
        br_len.append(len(r["P"]))
        br_meta.append([r["hwid"], r["L"], r["layer"]])
        br_names.append(r["name"])
        pos += len(r["P"])
    print("car routes", len(car_routes), "km", round(sum(r["L"] for r in car_routes) / 1000, 1), "bridge chains", len(bridges),
          sorted({n for n in br_names if n})[:30], flush=True)

    # ---- railway on bridges, ferries, piers
    rails, ferries, piers_poly, piers_line = [], [], [], []
    for (typ, eid), e in els.items():
        t = e.get("tags") or {}
        if typ != "way" or not e.get("geometry"):
            continue
        if t.get("railway") in ("rail", "subway", "light_rail") and t.get("bridge") not in (None, "no"):
            rails.append(geom_xy(e["geometry"]).astype(np.float32))
        elif t.get("route") == "ferry":
            ferries.append(geom_xy(e["geometry"]).astype(np.float32))
        elif t.get("man_made") in ("pier", "breakwater", "groyne"):
            P = geom_xy(e["geometry"])
            if len(P) >= 4 and np.allclose(P[0], P[-1], atol=0.05):
                P = clean_ring(P)
                if len(P) >= 3 and abs(area2(P)) > 20:
                    piers_poly.append((P if area2(P) > 0 else P[::-1]).astype(np.float32))
            elif len(P) >= 2:
                piers_line.append(P.astype(np.float32))

    def pack(lst):
        if not lst:
            return np.zeros((0, 2), np.float32), np.zeros(0, np.int64), np.zeros(0, np.int32)
        st = np.cumsum([0] + [len(x) for x in lst[:-1]])
        return np.concatenate(lst), np.array(st, np.int64), np.array([len(x) for x in lst], np.int32)

    # ---- trees: OSM nodes + park scatter + street trees
    tr = []
    for (typ, eid), e in els.items():
        if typ == "node" and (e.get("tags") or {}).get("natural") == "tree":
            tr.append(ll2xy(e["lat"], e["lon"]))
    n_osm = len(tr)
    tr = np.array(tr).reshape(-1, 2)
    free = (pk > 0) & (sdf > 2.5) & (pitch == 0)
    ys3, xs3 = np.nonzero(free)
    n_park = min(int(free.sum() * PX * PX / 110.0), 26000)
    sel = rng.choice(len(ys3), size=n_park, replace=False)
    ptree = np.stack([(xs3[sel] + rng.random(n_park)) * PX - HX, HY - (ys3[sel] + rng.random(n_park)) * PX], 1)
    st = []
    for r in roads:
        if r["tunnel"] or r["bridge"] or r["hw"] not in ("residential", "tertiary", "secondary", "unclassified"):
            continue
        P = r["P"]
        for a in range(len(P) - 1):
            l = r["seg"][a]
            if l < 20:
                continue
            d = (P[a + 1] - P[a]) / l
            nrm = np.array([-d[1], d[0]])
            s = np.arange(10.0, l - 8.0, 17.0)
            for side in (-1, 1):
                keep = rng.random(len(s)) < 0.55
                pts = P[a][None] + d[None] * (s[keep] + rng.uniform(-3, 3, keep.sum()))[:, None] + nrm[None] * side * (r["hwid"] + 2.4)
                st.append(pts)
    st = np.concatenate(st) if st else np.zeros((0, 2))
    for la, lo, r in MEDINAS:  # the medinas' lanes carry no street trees
        st = st[np.linalg.norm(st - ll2xy(la, lo), axis=1) > r]
    q = np.round(to_px(st)).astype(int)
    ok = (q[:, 0] >= 0) & (q[:, 0] < W) & (q[:, 1] >= 0) & (q[:, 1] < H)
    st, q = st[ok], q[ok]
    ok = land[q[:, 1], q[:, 0]] & (bmask[q[:, 1], q[:, 0]] == 0) & (sdf[q[:, 1], q[:, 0]] > 1.0)
    st = st[ok]
    if len(st) > 42000:
        st = st[rng.choice(len(st), 42000, replace=False)]
    allt = np.concatenate([tr, ptree, st]) if len(tr) else np.concatenate([ptree, st])
    kind = np.concatenate([np.zeros(len(tr)), np.ones(len(ptree)), np.full(len(st), 2.0)])
    q = np.round(to_px(allt)).astype(int)
    ok = (q[:, 0] >= 0) & (q[:, 0] < W) & (q[:, 1] >= 0) & (q[:, 1] < H)
    allt, kind, q = allt[ok], kind[ok], q[ok]
    ok = land[q[:, 1], q[:, 0]] & (bmask[q[:, 1], q[:, 0]] == 0)
    allt, kind = allt[ok], kind[ok]
    tsize = np.where(kind == 2, rng.uniform(3.2, 5.0, len(allt)), rng.uniform(4.5, 9.0, len(allt)))
    print("trees: osm", n_osm, "park", len(ptree), "street", len(st), "kept", len(allt), flush=True)

    # ---- rooftop details: water towers and boxes
    wt, rb = [], []
    for i, p in enumerate(parts):
        it = p["it"]
        hgt = p["h"]
        if it["holes"] or p["z0"] > 1.0 and not p["lm"]:
            pass
        A = it["area"]
        if A < 90 or hgt < 6 or it["tags"].get("rampart"):
            continue
        P = it["outer"]
        mn, mx = P.min(0), P.max(0)
        rnd = np.random.default_rng(i * 7 + 3)
        nb = 0 if hgt > 250 else int(min(1 + A / 420.0, 5) * rnd.uniform(0.3, 1.2))
        tries = 0
        while nb > 0 and tries < 40:
            tries += 1
            c = mn + rnd.random(2) * (mx - mn)
            if not pip(c, P):
                continue
            # keep away from the edge: test 4 offsets
            s = rnd.uniform(2.2, min(7.0, math.sqrt(A) * 0.28))
            if not all(pip(c + np.array(o) * s * 0.75, P) for o in ((1, 1), (1, -1), (-1, 1), (-1, -1))):
                continue
            rb.append([c[0], c[1], hgt, s, s * rnd.uniform(0.6, 1.4), rnd.uniform(2.0, 4.2), rnd.uniform(0, math.pi)])
            nb -= 1
        if False:  # HOMETOWN's rooftop water tanks: New York has them, Rabat does not
            for _ in range(20):
                c = mn + rnd.random(2) * (mx - mn)
                if pip(c, P) and all(pip(c + np.array(o) * 3.2, P) for o in ((1, 0), (-1, 0), (0, 1), (0, -1))):
                    wt.append([c[0], c[1], hgt, rnd.uniform(0.85, 1.25), rnd.uniform(0, math.pi)])
                    break
    print("rooftop boxes", len(rb), "water towers", len(wt), flush=True)

    rxy, rst, rln = pack([r for r in rails])
    fxy, fst, fln = pack(ferries)
    ppxy, ppst, ppln = pack(piers_poly)
    plxy, plst, plln = pack(piers_line)
    np.savez_compressed(RD / "cityaux.npz", rt_xy=np.concatenate(rt_xy), rt_start=np.array(rt_start), rt_len=np.array(rt_len),
                        rt_meta=np.array(rt_meta, np.float32), trees=np.c_[allt, tsize, kind].astype(np.float32),
                        wt=np.array(wt, np.float32).reshape(-1, 5), rb=np.array(rb, np.float32).reshape(-1, 7),
                        rail_xy=rxy, rail_start=rst, rail_len=rln, ferry_xy=fxy, ferry_start=fst, ferry_len=fln)
    np.savez_compressed(WORK / "extra.npz", br_xy=np.concatenate(br_xy) if br_xy else np.zeros((0, 2), np.float32),
                        br_start=np.array(br_start), br_len=np.array(br_len), br_meta=np.array(br_meta, np.float32).reshape(-1, 3),
                        pp_xy=ppxy, pp_start=ppst, pp_len=ppln, pl_xy=plxy, pl_start=plst, pl_len=plln)
    (WORK / "bridge_names.json").write_text(json.dumps(br_names, ensure_ascii=False), encoding="utf-8")

    nb_out = len(outlines)
    named = [(o["h"], o["tags"].get("name") or "") for o in outlines if not o["tags"].get("est_height")]
    top = max(named)
    cnt = FRAME.get("counts", {})
    meta = dict(buildings=nb_out, parts=len(parts), heights_measured=round(1 - n_est / max(nb_out, 1), 4),
                mapped_by_hand=int(sum(1 for o in outlines if not o["tags"].get("ml"))),
                machine_detected=int(sum(1 for o in outlines if o["tags"].get("ml"))),
                tallest_name=top[1], release=FRAME.get("release", ""),
                streets_km=round(total_len / 1000, 1), trees=int(len(allt)), trees_osm=int(n_osm), road_ways=len(roads),
                pin=[float(pin[0]), float(pin[1])], hx=HX, hy=HY, px=PX, tex=[W, H], dmax=dmax, water_towers=len(wt),
                roof_boxes=len(rb), tallest=float(pinfo["z1"].max()), scale=SCALE, rot_deg=FRAME["rot_deg"],
                pin_name=FRAME.get("pin_name", ""), avenue=AVENUE,
                attribution="Map data (c) OpenStreetMap contributors, Overture Maps Foundation, Microsoft")
    (RD / "meta_a.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
    print(json.dumps(meta), flush=True)
    print("stage A done in", round(time.time() - t0), "s", flush=True)


if __name__ == "__main__":
    main()
