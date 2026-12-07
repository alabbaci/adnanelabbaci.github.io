"""Possible-source screen: link each slick candidate to a nearby radar vessel or fixed object.

Rule (unchanged from maritime_monitor/v2/attribution.py, Masoud Banafsheh, MIT)
-------------------------------------------------------------------------------
Wind direction is the meteorological 'from' bearing of the model wind. A film drifts roughly
downwind, so a possible source lies upwind of the slick (along that 'from' bearing).

Vessel sources are restricted to strong, ship-sized radar targets: length 50-400 m, aspect < 5
(drops elongated wave- or wake-like detections), CFAR margin >= 10 dB and at least 5 pixels.
Vessels inside the slick, or within one slick pixel (40 m) of it, are not used. Fixed objects
(static targets) are kept as sources without that size filter.

For each slick:
  1. objects that touch the slick or lie within 1 km of it (any direction): level = high;
  2. then objects within 10 km whose bearing from the slick is within +-40 deg of the upwind
     direction: level = medium.
The first hit becomes likely_source, the second alternate_source. Nothing in range: level none.

This is a screen, not evidence. Wording: "radar vessel (AIS not checked)", "fixed object".
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import shapely
from pyproj import Transformer
from shapely.geometry import shape
from shapely.ops import transform as stransform

from .settings import epsg

TO_UTM = Transformer.from_crs(4326, epsg(), always_xy=True).transform
TO_WGS = Transformer.from_crs(epsg(), 4326, always_xy=True).transform

NEAR_M = 1000.0
CONE_M = 10000.0
CONE_DEG = 40.0
SLICK_PIXEL_M = 40.0
VESSEL_IN_SLICK_BUFFER_M = SLICK_PIXEL_M
VESSEL_MIN_LENGTH_M = 50.0
VESSEL_MAX_LENGTH_M = 400.0
VESSEL_MAX_ASPECT = 5.0
VESSEL_MIN_MARGIN_DB = 10.0
VESSEL_MIN_PIXELS = 5

KIND_VESSEL = "radar_vessel"
KIND_FIXED = "fixed_object"
VESSEL_LABEL = "radar vessel (AIS not checked)"
FIXED_LABEL = "fixed object"


def bearing_deg(x0, y0, x1, y1) -> float:
    """Azimuth from point 0 to point 1, degrees clockwise from north, projected metres."""
    return float((math.degrees(math.atan2(x1 - x0, y1 - y0)) + 360.0) % 360.0)


def angle_diff(a, b) -> float:
    return abs((a - b + 180.0) % 360.0 - 180.0)


def vessel_is_ship_sized(props: dict) -> tuple[bool, str]:
    """Keep only strong, ship-sized targets for attribution. Returns (ok, reason)."""
    if not props:
        return False, "no_props"
    try:
        length = float(props["length_m"]) if props.get("length_m") is not None else None
        width = float(props.get("width_m") or 0.0)
        margin = float(props["cfar_margin_db"]) if props.get("cfar_margin_db") is not None else None
        npx = float(props["pixel_count"]) if props.get("pixel_count") is not None else None
    except (TypeError, ValueError):
        return False, "bad_fields"
    if length is None or not (VESSEL_MIN_LENGTH_M <= length <= VESSEL_MAX_LENGTH_M):
        return False, "size"
    if length / max(width, 1.0) >= VESSEL_MAX_ASPECT:
        return False, "wave_like_aspect"
    if margin is None or margin < VESSEL_MIN_MARGIN_DB:
        return False, "low_contrast"
    if npx is None or npx < VESSEL_MIN_PIXELS:
        return False, "speckle_pixels"
    return True, "ok"


def load_objects(vessels_fc: dict) -> tuple[list[dict], dict]:
    """Radar detections of the pass: static ones become fixed objects, the rest ship-sized vessels."""
    objs, drops = [], {}
    for f in vessels_fc.get("features") or []:
        p = f.get("properties") or {}
        gu = stransform(TO_UTM, shape(f["geometry"]))
        if p.get("static"):
            objs.append({"kind": KIND_FIXED, "id": str(p.get("static_id") or p.get("id")), "geom": gu, "pt": gu.centroid})
            continue
        ok, reason = vessel_is_ship_sized(p)
        if not ok:
            drops[reason] = drops.get(reason, 0) + 1
            continue
        objs.append({"kind": KIND_VESSEL, "id": str(p.get("id") or "vessel"), "geom": gu, "pt": gu.centroid})
    return objs, drops


def score_object(slick_utm, wind_from, obj) -> dict | None:
    dist = float(slick_utm.distance(obj["geom"]))
    if obj["kind"] == KIND_VESSEL and dist <= VESSEL_IN_SLICK_BUFFER_M:
        return None                       # a vessel on the dark feature itself is not a separate source
    c = slick_utm.centroid
    brg = bearing_deg(c.x, c.y, obj["pt"].x, obj["pt"].y)
    intersects = bool(slick_utm.intersects(obj["geom"])) or dist <= 1.0
    near = intersects or dist <= NEAR_M
    in_cone = wind_from is not None and dist <= CONE_M and angle_diff(brg, wind_from) <= CONE_DEG
    if not near and not in_cone:
        return None
    level, rank = ("high", (0 if intersects else 1, dist)) if near else ("medium", (2, dist))
    kind_label = VESSEL_LABEL if obj["kind"] == KIND_VESSEL else FIXED_LABEL
    upwind = "upwind" if (wind_from is not None and angle_diff(brg, wind_from) <= CONE_DEG) else "nearby"
    slon, slat = TO_WGS(obj["pt"].x, obj["pt"].y)
    return {"kind": obj["kind"], "id": obj["id"], "distance_km": round(dist / 1000.0, 2), "bearing_deg": round(brg, 1),
            "level": level, "lon": round(float(slon), 5), "lat": round(float(slat), 5),
            "label": f"{kind_label}, {dist / 1000.0:.1f} km {upwind}", "_rank": rank}


def none_source() -> dict:
    return {"kind": None, "id": None, "distance_km": None, "bearing_deg": None, "level": "none",
            "label": "No nearby source found"}


def attribute_fc(fc: dict, objects: list[dict]) -> dict:
    for f in fc.get("features") or []:
        p = f.setdefault("properties", {})
        try:
            g = stransform(TO_UTM, shape(f["geometry"]).buffer(0))
        except Exception:  # noqa: BLE001
            p["likely_source"] = none_source(); p["alternate_source"] = None
            continue
        hits = [h for h in (score_object(g, p.get("wind_from_deg"), o) for o in objects) if h]
        hits.sort(key=lambda h: h["_rank"])
        strip = lambda h: {k: v for k, v in h.items() if k != "_rank"}
        p["likely_source"] = strip(hits[0]) if hits else none_source()
        p["alternate_source"] = strip(hits[1]) if len(hits) > 1 else None
    return fc


def _patch_cells(grid: dict, geom) -> list[tuple[int, int]]:
    """Cells of the wind.json grid whose centres lie on the patch or within 3/4 of a cell of it."""
    west, south, east, north, nx, ny = (grid.get(k) for k in ("west", "south", "east", "north", "nx", "ny"))
    if None in (west, south, east, north, nx, ny) or nx <= 1 or ny <= 1:
        return []
    dx, dy = (east - west) / nx, (north - south) / ny
    cell = max(dx, dy)
    near = geom.simplify(0.1 * cell).buffer(0.75 * cell)
    x0, y0, x1, y1 = near.bounds
    c0, c1 = max(0, int((x0 - west) / dx)), min(nx - 1, int((x1 - west) / dx))
    r0, r1 = max(0, int((north - y1) / dy)), min(ny - 1, int((north - y0) / dy))
    if c1 < c0 or r1 < r0:
        return []
    rr, cc = np.meshgrid(np.arange(r0, r1 + 1), np.arange(c0, c1 + 1), indexing="ij")
    inside = shapely.contains_xy(near, west + (cc + 0.5) * dx, north - (rr + 0.5) * dy)
    return list(zip(rr[inside].tolist(), cc[inside].tolist()))


def _median_at(vals, cells) -> float | None:
    got = [float(vals[r][c]) for r, c in cells if vals[r][c] is not None and vals[r][c] == vals[r][c]]
    return float(np.median(got)) if got else None


def enrich_wind(fc: dict, wind: dict) -> None:
    """Add the 6 h mean model wind and the radar-derived wind speed around each slick candidate
    (medians over the wind.json cells on and next to the patch)."""
    grid = wind.get("grid") or {}
    for f in fc.get("features") or []:
        p = f.setdefault("properties", {})
        cells = _patch_cells(grid, shape(f["geometry"]).buffer(0))
        for key, name in (("mean6h", "wind_mean6h_ms"), ("radar_speed", "radar_wind_ms")):
            v = _median_at(grid[key], cells) if grid.get(key) and cells else None
            if v is not None:
                p[name] = round(v, 2)
        if p.get("wind_ms") is not None:
            p["wind_ms"] = round(p["wind_ms"], 2)
        if p.get("wind_from_deg") is not None:
            p["wind_from_deg"] = round(p["wind_from_deg"], 1)


def is_calm_patch(props: dict, radar_limit_ms: float, model_limit_ms: float = 3.0) -> bool:
    """A dark patch in light wind is most likely just calm water: the radar-derived wind around it is
    under radar_limit_ms, or the model wind (now or its 6 h mean) is under model_limit_ms."""
    rad, w, m6 = props.get("radar_wind_ms"), props.get("wind_ms"), props.get("wind_mean6h_ms")
    return bool((rad is not None and rad < radar_limit_ms) or (w is not None and w < model_limit_ms)
                or (m6 is not None and m6 < model_limit_ms))


def summarise(fc: dict) -> dict:
    feats = fc.get("features") or []
    by, levels = {KIND_VESSEL: 0, KIND_FIXED: 0, "none": 0}, {"high": 0, "medium": 0, "none": 0}
    for f in feats:
        ls = (f.get("properties") or {}).get("likely_source") or {}
        by[ls.get("kind") or "none"] += 1
        levels[ls.get("level") or "none"] += 1
    return {"n_candidates": len(feats), "n_with_source": len(feats) - by["none"], "by_kind": by, "by_level": levels}


def attribute_pass(slicks_fc: dict, vessels_fc: dict, wind: dict | None, low_model_wind_fn=None) -> tuple[dict, dict]:
    """Attribute the slick candidates of one pass. Returns (slicks_fc, summary)."""
    objs, dropped = load_objects(vessels_fc)
    fc = attribute_fc(slicks_fc, objs)
    if wind:
        enrich_wind(fc, wind)
    if low_model_wind_fn is not None:
        for f in fc.get("features") or []:
            f["properties"]["low_model_wind"] = low_model_wind_fn(f["properties"])
    s = summarise(fc)
    s["vessel_filter"] = {"n_sources": len(objs), "dropped": dropped}
    return fc, s
