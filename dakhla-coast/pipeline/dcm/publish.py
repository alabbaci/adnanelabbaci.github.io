"""Site data: per-pass summary, fixed-object list, index.json, pruning.

Layout of dakhla-coast/data/:
  index.json                 list of passes (newest last), orbits and their repeat cycles
  coast.geojson              coastline of the land mask (written by build_masks.py)
  static_targets.geojson     fixed objects learnt from all published passes
  <pass_id>/pass.json        summary of the pass
  <pass_id>/radar.webp, radar.json, footprint.geojson, wind.json, vessels.geojson,
            chips.webp, slicks.geojson

Loosely after maritime_monitor/v2/index_build.py (Masoud Banafsheh, MIT).
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

from shapely.geometry import shape

from . import attribution, slicks, static_targets
from .settings import PRODUCT, pipeline_cfg, site_data, study_area, utc_now_iso

FILES = ("pass.json", "radar.webp", "radar.json", "footprint.geojson", "wind.json", "vessels.geojson", "chips.webp",
         "slicks.geojson")


def _read(p: Path):
    return json.loads(p.read_text())


def _write(p: Path, obj, compact: bool = True) -> None:
    p.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) if compact else json.dumps(obj, indent=1) + "\n")


def _write_if_changed(p: Path, obj: dict, stamp: str = "generated_utc") -> bool:
    """Write obj unless the file already holds the same content apart from its time stamp."""
    if p.exists():
        try:
            old = _read(p)
            if {k: v for k, v in old.items() if k != stamp} == {k: v for k, v in obj.items() if k != stamp}:
                return False
        except ValueError:
            pass
    _write(p, obj, compact=False)
    return True


def pass_ids(data: Path) -> list[str]:
    return sorted(d.name for d in data.iterdir() if d.is_dir() and (d / "pass.json").exists()) if data.exists() else []


def install(stage_dir: Path, data: Path | None = None) -> Path:
    """Copy one staged pass folder into the site data (replacing an older version of the pass)."""
    data = data or site_data()
    dest = data / stage_dir.name
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    for name in FILES:
        if (stage_dir / name).exists():
            shutil.copy2(stage_dir / name, dest / name)
    return dest


def prune(data: Path, keep: int) -> list[str]:
    ids = sorted(pass_ids(data), key=lambda pid: _read(data / pid / "pass.json").get("date_utc", pid))
    gone = ids[:-keep] if keep and len(ids) > keep else []
    for pid in gone:
        shutil.rmtree(data / pid)
    return gone


def flag_recurring(slick_fcs: dict[str, dict], cfg: dict | None = None) -> int:
    """Set recurring / recurring_passes on every slick candidate (in place). Returns how many are recurring."""
    cfg = cfg or study_area()["recurring_dark"]
    need, frac = int(cfg["min_passes"]), float(cfg["min_overlap"])
    geoms = {pid: [shape(f["geometry"]).buffer(0) for f in fc.get("features") or []] for pid, fc in slick_fcs.items()}
    n_rec = 0
    for pid, fc in slick_fcs.items():
        for f, g in zip(fc.get("features") or [], geoms[pid]):
            n = 1
            for other, gs in geoms.items():
                if other[:8] == pid[:8]:
                    continue                                   # same day: not an independent look
                if any(g.intersects(h) and g.intersection(h).area >= frac * min(g.area, h.area) for h in gs):
                    n += 1
            f["properties"]["recurring"] = n >= need
            f["properties"]["recurring_passes"] = n
            n_rec += n >= need
    return n_rec


def refresh(data: Path | None = None) -> dict:
    """Rebuild the fixed-object list from all passes, flag every pass again, redo the possible-source
    screen, prune old passes and write index.json. Idempotent."""
    data = data or site_data()
    data.mkdir(parents=True, exist_ok=True)
    gone = prune(data, int(pipeline_cfg()["web"]["keep_passes"]))
    ids = pass_ids(data)
    targets = static_targets.build(static_targets.collect(data, ids))
    _write(data / "static_targets.geojson", targets)
    slick_fcs = {pid: _read(data / pid / "slicks.geojson") for pid in ids if (data / pid / "slicks.geojson").exists()}
    n_recurring = flag_recurring(slick_fcs)
    calm_limit = float(pipeline_cfg()["slicks"]["calm_radar_wind_ms"])
    entries = []
    for pid in ids:
        d = data / pid
        meta = _read(d / "pass.json")
        counts = dict(meta.get("counts") or {})
        vfc = {"type": "FeatureCollection", "features": []}
        if (d / "vessels.geojson").exists():
            vfc = _read(d / "vessels.geojson")
            c = static_targets.flag(vfc, targets)
            _write(d / "vessels.geojson", vfc)
            counts.update(vessels=c["n_moving"], fixed=c["n_static"])
        if pid in slick_fcs:
            sfc = slick_fcs[pid]
            wind = _read(d / "wind.json") if (d / "wind.json").exists() else None
            sfc, s = attribution.attribute_pass(sfc, vfc, wind, slicks.low_model_wind)
            kinds = {"candidate": 0, "recurring": 0, "calm": 0}
            with_src = 0
            for f in sfc["features"]:
                q = f["properties"]
                q["kind"] = ("recurring" if q.get("recurring") else
                             "calm" if attribution.is_calm_patch(q, calm_limit) else "candidate")
                kinds[q["kind"]] += 1
                with_src += q["kind"] == "candidate" and (q.get("likely_source") or {}).get("level", "none") != "none"
            _write(d / "slicks.geojson", sfc)
            counts.update(slicks=kinds["candidate"], slicks_recurring=kinds["recurring"], slicks_calm=kinds["calm"],
                          slicks_with_source=with_src)
        if counts != meta.get("counts"):
            meta["counts"] = counts
            _write(d / "pass.json", meta, compact=False)
        entries.append(meta)
    entries.sort(key=lambda e: (e.get("date_utc") or "", e["pass_id"]))
    sa = study_area()
    orbits = []
    for o in sa["target_orbits"]:
        mine = [e for e in entries if e.get("orbit_code") == o["code"]]
        orbits.append({"code": o["code"], "mode": o["mode"], "direction": o["direction"], "repeat_days": o["repeat_days"],
                       "resolution_m": sa["modes"][o["mode"]]["resolution_m"], "note": o.get("note"),
                       "last_utc": mine[-1]["date_utc"] if mine else o["ref_utc"], "n_passes": len(mine)})
    index = {"product": PRODUCT, "generated_utc": utc_now_iso(), "study": {"name": sa["zone"]["name"], "bbox": sa["processing_bbox"],
             "places": sa.get("places", []), "live_point": sa.get("live_point")}, "default_pass": entries[-1]["pass_id"] if entries else None,
             "orbits": orbits, "passes": entries,
             "fixed_objects": {"file": "static_targets.geojson", "n": len(targets["features"]), **targets["properties"]},
             "recurring_dark": {k: v for k, v in sa["recurring_dark"].items() if not k.startswith("_")},
             "wording": {"slick": "slick candidate (low-backscatter feature); not confirmed oil",
                         "recurring": "recurring dark area (dark in several passes: shoal, tidal flat or sheltered water)",
                         "calm": "calm-water patch (dark because the wind around it was light)",
                         "vessel": "radar vessel (AIS not checked)", "fixed": "fixed object (seen at the same place in several passes)"},
             "credits": ["Contains modified Copernicus Sentinel data (Sentinel-1), read from the Microsoft Planetary Computer",
                         "Wind: Open-Meteo (ECMWF IFS, ERA5)", "Coastline: Overture Maps",
                         "Method adapted from maritime-monitor by Masoud Banafsheh (MIT)"]}
    _write_if_changed(data / "index.json", index)
    return {"passes": len(entries), "pruned": gone, "fixed_objects": len(targets["features"]), "recurring_slicks": n_recurring}
