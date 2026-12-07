"""Fixed objects: radar targets that come back at the same place pass after pass.

The upstream monitor removes detections near a hand-curated list of offshore platforms. No
such list exists for this coast, so the list is learnt from the detections themselves:
detections from different passes that fall within match_m of each other are grouped, and a
group seen in at least min_passes passes spanning at least min_span_days days becomes a
fixed object (buoy, fish-farm cage, wreck, jetty head, a vessel moored for weeks). Every
detection within distance_m of a fixed object is flagged `static` in the published file and
drawn differently in the viewer; nothing is deleted.

The list is rebuilt from all published passes each time one is added, and every published
pass is flagged again, so the result does not depend on processing order.
"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

import numpy as np
from pyproj import Transformer
from scipy.spatial import cKDTree

from .settings import crs, study_area

_TO_UTM = Transformer.from_crs("EPSG:4326", crs(), always_xy=True)
_TO_WGS = Transformer.from_crs(crs(), "EPSG:4326", always_xy=True)


def _date(pid: str) -> datetime:
    return datetime.strptime(pid[:8], "%Y%m%d")


def build(detections: list[dict], cfg: dict | None = None) -> dict:
    """detections: [{pass_id, lon, lat}] -> fixed-object FeatureCollection."""
    cfg = cfg or study_area()["static_filter"]
    match_m, min_passes, min_span = float(cfg["match_m"]), int(cfg["min_passes"]), float(cfg["min_span_days"])
    feats = []
    if detections:
        x, y = _TO_UTM.transform([d["lon"] for d in detections], [d["lat"] for d in detections])
        xy = np.column_stack([x, y])
        # single-linkage groups: detections chained by links shorter than match_m
        pairs = cKDTree(xy).query_pairs(match_m, output_type="ndarray")
        parent = np.arange(len(xy))

        def find(i):
            while parent[i] != i:
                parent[i] = parent[parent[i]]; i = parent[i]
            return i

        for a, b in pairs:
            ra, rb = find(int(a)), find(int(b))
            if ra != rb:
                parent[rb] = ra
        groups: dict[int, list[int]] = {}
        for i in range(len(xy)):
            groups.setdefault(find(i), []).append(i)
        for idx in groups.values():
            pids = sorted({detections[i]["pass_id"] for i in idx})
            if len(pids) < min_passes:
                continue
            days = [_date(p) for p in pids]
            span = (max(days) - min(days)).days
            if span < min_span:
                continue
            cx, cy = xy[idx].mean(0)
            spread = float(np.hypot(*(xy[idx] - [cx, cy]).T).max())
            lon, lat = _TO_WGS.transform(cx, cy)
            feats.append({"lon": round(float(lon), 6), "lat": round(float(lat), 6), "x_utm": round(float(cx), 1),
                          "y_utm": round(float(cy), 1), "n_passes": len(pids), "first_seen": f"{min(days):%Y-%m-%d}",
                          "last_seen": f"{max(days):%Y-%m-%d}", "span_days": span, "spread_m": round(spread, 1)})
    feats.sort(key=lambda p: (-p["lat"], p["lon"]))
    out = []
    for k, p in enumerate(feats, 1):
        p = {"static_id": f"F{k:04d}", **p}
        out.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [p["lon"], p["lat"]]}, "properties": p})
    return {"type": "FeatureCollection", "features": out,
            "properties": {"rule": cfg["version"], "match_m": match_m, "min_passes": min_passes, "min_span_days": min_span,
                           "filter_distance_m": float(cfg["distance_m"]),
                           "note": "Radar targets seen at the same place in several passes; learnt from the detections, not surveyed."}}


def flag(vessels_fc: dict, targets_fc: dict | None, cfg: dict | None = None) -> dict:
    """Set static / static_id on every detection (in place). Returns counts."""
    cfg = cfg or study_area()["static_filter"]
    feats = vessels_fc.get("features") or []
    tg = (targets_fc or {}).get("features") or []
    tree = cKDTree(np.array([[t["properties"]["x_utm"], t["properties"]["y_utm"]] for t in tg])) if tg else None
    n = 0
    for f in feats:
        p = f["properties"]
        p["static"] = False; p.pop("static_id", None)
        if tree is None:
            continue
        x, y = (p["x_utm"], p["y_utm"]) if p.get("x_utm") is not None else _TO_UTM.transform(p["lon"], p["lat"])
        d, j = tree.query([x, y])
        if d <= float(cfg["distance_m"]):
            p["static"] = True; p["static_id"] = tg[int(j)]["properties"]["static_id"]; n += 1
    return {"n": len(feats), "n_static": n, "n_moving": len(feats) - n}


def collect(site_data: Path, pass_ids: list[str]) -> list[dict]:
    out = []
    for pid in pass_ids:
        p = site_data / pid / "vessels.geojson"
        if not p.exists():
            continue
        for f in json.loads(p.read_text()).get("features") or []:
            q = f["properties"]
            out.append({"pass_id": pid, "lon": q["lon"], "lat": q["lat"]})
    return out
