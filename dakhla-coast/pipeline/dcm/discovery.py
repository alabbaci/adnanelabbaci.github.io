"""Find Sentinel-1 GRD passes over the study box on the Planetary Computer STAC catalogue.

Only the orbits listed in config/study_area.json (target_orbits) are kept. Slices of one
datatake are grouped into a pass keyed like 20261204_S1C_R023_DES (UTC date).

Adapted from maritime_monitor/v2/discovery.py (Masoud Banafsheh, MIT).
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

from shapely.geometry import box, shape

from . import pc
from .settings import make_pass_id, pipeline_cfg, study_area

_SLICE_T = re.compile(r"_(\d{8}T\d{6})_(\d{8}T\d{6})_")


def slice_times(product_id: str) -> tuple[datetime, datetime]:
    m = _SLICE_T.search(product_id)
    if not m:
        raise ValueError(f"no start/stop time in {product_id}")
    f = "%Y%m%dT%H%M%S"
    return (datetime.strptime(m.group(1), f).replace(tzinfo=timezone.utc),
            datetime.strptime(m.group(2), f).replace(tzinfo=timezone.utc))


def pass_times(product_ids: list[str]) -> dict:
    """t_start/t_end/t_mid (UTC, seconds) of a group of slices."""
    ts = [slice_times(p) for p in product_ids]
    t0 = min(a for a, _ in ts)
    t1 = max(b for _, b in ts)
    tm = (t0 + (t1 - t0) / 2).replace(microsecond=0)
    f = "%Y-%m-%dT%H:%M:%S"
    return {"t_start_utc": t0.strftime(f), "t_end_utc": t1.strftime(f), "t_mid_utc": tm.strftime(f)}


def group_passes(features: list[dict]) -> list[dict]:
    sa = study_area()
    targets = {(o["mode"], int(o["orbit"]), o["direction"].upper()): o for o in sa["target_orbits"]}
    proc = box(*sa["processing_bbox"])
    out: dict[str, dict] = {}
    for f in features:
        p = f.get("properties") or {}
        fid = str(f.get("id", ""))
        if "_GRD" not in fid:
            continue
        mode = str(p.get("sar:instrument_mode") or "").upper()
        orbit = int(p.get("sat:relative_orbit") or 0)
        direction = str(p.get("sat:orbit_state") or "").upper()
        tgt = targets.get((mode, orbit, direction))
        if tgt is None:
            continue
        pols = {str(x).upper() for x in (p.get("sar:polarizations") or [])}
        if not {"VV", "VH"} <= pols or "vv" not in f.get("assets", {}) or "vh" not in f.get("assets", {}):
            continue
        if not shape(f["geometry"]).intersects(proc):
            continue
        t0 = datetime.fromisoformat((p.get("start_datetime") or p["datetime"]).replace("Z", "+00:00"))
        plat = fid[:3].upper()
        pid = make_pass_id(t0, plat, orbit, direction)
        g = out.setdefault(pid, {"pass_id": pid, "date_utc": t0.astimezone(timezone.utc).strftime("%Y-%m-%d"),
                                 "orbit": orbit, "direction": direction, "platform": plat, "mode": mode,
                                 "orbit_code": tgt["code"], "slices": []})
        if fid not in g["slices"]:
            g["slices"].append(fid)
    for g in out.values():
        g["slices"].sort()
        g.update(pass_times(g["slices"]))
    return sorted(out.values(), key=lambda g: g["t_mid_utc"])


def search(start: datetime, end: datetime) -> list[dict]:
    return pc.search(study_area()["processing_bbox"], start, end)


def discover(now: datetime | None = None, lookback_days: float | None = None) -> list[dict]:
    now = now or datetime.now(timezone.utc)
    days = lookback_days if lookback_days is not None else float(pipeline_cfg()["discovery"]["lookback_days"])
    return group_passes(search(now - timedelta(days=days), now))


def pass_features(pass_id: str) -> list[dict]:
    """STAC features of one pass (all slices that touch the study box)."""
    d = datetime.strptime(pass_id[:8], "%Y%m%d").replace(tzinfo=timezone.utc)
    feats = search(d - timedelta(hours=1), d + timedelta(days=1, hours=1))
    ids = next((g["slices"] for g in group_passes(feats) if g["pass_id"] == pass_id), [])
    by = {f["id"]: f for f in feats}
    return [by[i] for i in ids]
