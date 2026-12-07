"""Radar vessel detection for one pass: ring CFAR tile by tile over the pass grid.

Two-pass trimmed ring statistics, Gamma threshold PFA 1e-6 on calibrated linear sigma0, VV+VH,
region growing, azimuth-ambiguity / side-lobe / wake filters (vessels_cfar). Sea restriction =
land mask (already NaN in the mosaic) plus the 200 m coast buffer.

No AIS is joined: every detection is a "radar vessel (AIS not checked)". Fixed objects (buoys,
fish-farm cages, wrecks, jetties) are flagged afterwards by static_targets.

Adapted from maritime_monitor/v2/vessels_run.py (Masoud Banafsheh, MIT).
"""
from __future__ import annotations

import json
import multiprocessing as mp
import os
import time
import traceback
from collections import Counter

import numpy as np
import rasterio
from affine import Affine
from rasterio.io import MemoryFile
from rasterio.windows import Window

from . import vessels_cfar as V
from .settings import (crs, grid, mode_of, parse_pass_id, paths as _paths, pipeline_cfg, resolution_m, static_path,
                       utc_now_iso)


def _tile(args):
    tif, mask_p, win_full, core, transform_t, tname, pix, min_px, crs_ = args
    try:
        V.configure(pix, min_px)
        r0, c0, h, w = win_full
        win = Window(c0, r0, w, h)
        x0 = transform_t[2] + c0 * pix; y0 = transform_t[5] - r0 * pix
        with rasterio.open(mask_p) as m:
            mc = int(round((x0 - m.transform.c) / pix)); mr = int(round((m.transform.f - y0) / pix))
            excl = m.read(1, window=Window(mc, mr, w, h), boundless=True, fill_value=1)
        if not (excl == 0).any():
            return tname, [], [], {}
        with rasterio.open(tif) as s:
            data = s.read(window=win)
        vv = data[0]
        if not (np.isfinite(vv) & (vv > 0) & (excl == 0)).any() or not np.isfinite(data[1]).any():
            return tname, [], [], {}
        tr = Affine(pix, 0, x0, 0, -pix, y0)
        prof = dict(driver="GTiff", height=h, width=w, crs=crs_, transform=tr)
        stats = Counter()
        with MemoryFile() as mf1, MemoryFile() as mf2:
            with mf1.open(count=2, dtype="float32", **prof) as d:
                d.write(data.astype(np.float32))
            with mf2.open(count=1, dtype="uint8", **prof) as d:
                d.write(excl.astype(np.uint8), 1)
            objs, raw = V.process_tile(mf1.name, mf2.name, tname, stats)
        cr0, cc0, ch, cw = core
        ex0 = x0 + (cc0 - c0) * pix; ex1 = ex0 + cw * pix
        ny1 = y0 - (cr0 - r0) * pix; ny0 = ny1 - ch * pix
        keep = [o for o in objs if ex0 <= o["E"] < ex1 and ny0 <= o["N"] < ny1]
        raw_keep = [r for r in raw if ex0 - 3000 <= r["E"] < ex1 + 3000 and ny0 - 3000 <= r["N"] < ny1 + 3000]
        keep = [{k: (float(v) if isinstance(v, (np.floating,)) else (bool(v) if isinstance(v, np.bool_) else v))
                 for k, v in o.items()} for o in keep]
        return tname, keep, raw_keep, dict(stats)
    except Exception:
        return tname, None, None, {"error": traceback.format_exc()[-800:]}


def default_workers() -> int:
    """About 2 GB per worker at 20 m; leave one core for the parent."""
    return max(1, min(3, (os.cpu_count() or 2) - 1))


def detect(pid: str, heading_deg: float, workers: int | None = None) -> dict:
    """Run the detector over the pass grid. Writes <work>/vessels/<pid>_detections.geojson and returns the report."""
    P_ = _paths().ensure(); vc = pipeline_cfg()["vessels"]
    code = parse_pass_id(pid)["orbit_code"]; mode = mode_of(pid)
    pix = float(resolution_m(pid)); W, H, tr = grid(pix)
    tif = P_.sigma0_tif(pid)
    mask_p = static_path("landmask_buffer", pix)
    min_px = int(vc["min_pixels"][mode]); amb = vc["ambiguity_window_m"][mode]
    core_px, mg = int(vc["tile_core_px"]), int(vc["tile_margin_px"])
    jobs = []
    for r in range(0, H, core_px):
        for c in range(0, W, core_px):
            ch, cw = min(core_px, H - r), min(core_px, W - c)
            r0, c0 = max(0, r - mg), max(0, c - mg); r1, c1 = min(H, r + ch + mg), min(W, c + cw + mg)
            jobs.append((str(tif), str(mask_p), (r0, c0, r1 - r0, c1 - c0), (r, c, ch, cw), tuple(tr)[:6],
                         f"t{r // core_px:02d}_{c // core_px:02d}", pix, min_px, crs()))
    n_workers = workers or int(os.environ.get("DCM_VESSEL_WORKERS") or 0) or int(vc.get("workers") or 0) or default_workers()
    t0 = time.time()
    objs, raw, stats = [], [], Counter(); errs = []
    ctx = mp.get_context("spawn")
    with ctx.Pool(n_workers) as pool:
        for tname, o, rw, st in pool.imap_unordered(_tile, jobs):
            if o is None:
                errs.append((tname, st.get("error"))); continue
            objs += o; raw += rw; stats.update(st)
    if errs:
        raise RuntimeError(f"{pid}: tile errors {errs[:2]}")
    stats["after_tile_filters"] = len(objs)
    V.configure(pix, min_px)
    final, _ghosts = V.scene_filters(objs, raw, heading_deg, amb, stats)
    stats["final"] = len(final)
    final.sort(key=lambda o: (-o["lat"], o["lon"]))
    rows = []
    for k, o in enumerate(final, 1):
        rows.append(dict(id=f"{pid}_det_{k:05d}", pass_id=pid, orbit=code, lon=round(o["lon"], 6), lat=round(o["lat"], 6),
                         x_utm=round(o["E"], 1), y_utm=round(o["N"], 1), peak_vv_db=round(o["peak_db"], 2),
                         peak_vh_db=round(o["peak_vh_db"], 2), bg_vv_db=round(o["bg_db"], 2), cfar_margin_db=round(o["margin"], 2),
                         pixel_count=o["npx"], region_px=o["region_px"], length_m=round(o["length"]), width_m=round(o["width"]),
                         heading_deg=None if o["heading"] is None else round(o["heading"]), detected_in=o["det"],
                         size_reliable=bool(pix <= 20.0)))
    feats = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [r["lon"], r["lat"]]}, "properties": r} for r in rows]
    (P_.vessels / f"{pid}_detections.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
    info = dict(pass_id=pid, orbit=code, mode=mode, pixel_m=pix, heading_deg=round(float(heading_deg), 2), n_detections=len(rows),
                n_tiles=len(jobs), workers=n_workers, elapsed_sec=round(time.time() - t0, 1), finished_utc=utc_now_iso(),
                filters={k: int(v) for k, v in stats.items()})
    (P_.vessels / f"{pid}_detections.done.json").write_text(json.dumps(info, indent=1))
    return info
