"""Command line of the Dakhla Coast Monitor pipeline.

    python -m dcm.run discover [--days 14]            list catalogue passes and their state
    python -m dcm.run run [--max 2] [--days 14]       process the passes that are due, then publish
    python -m dcm.run run --pass-id 20261204_S1C_R023_DES [...]
    python -m dcm.run refresh                         rebuild fixed objects and index.json only

One pass: read + calibrate + geocode the sea part of the scene, radar vessels, model wind,
slick candidates, possible-source screen, viewer files. The staged pass folder is then copied
into dakhla-coast/data/ and the index is rebuilt. Nothing needs a key or a login.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
import traceback
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from . import attribution, discovery, publish, s1_read, slicks, state as S, static_targets, vessels_run, web, wind_model
from .settings import (FALLBACK_SRC, MODEL_SRC, parse_pass_id, parse_utc, paths, pipeline_cfg, resolution_m, site_data,
                       utc_now_iso)

WIND_NOTES = {
    wind_model.REASON_RATE_LIMIT: "The wind service was over its request limit when this pass was processed.",
    wind_model.REASON_UNAVAILABLE: "The wind service could not be reached when this pass was processed.",
    wind_model.REASON_INCOMPLETE: "The wind service had gaps around the pass time.",
}


def log(msg: str) -> None:
    print(f"[{datetime.now(timezone.utc):%H:%M:%S}] {msg}", flush=True)


def process_pass(d: dict, features: list[dict] | None = None, keep_work: bool = False) -> dict:
    """Process one pass into the stage folder. Returns the pass summary (pass.json)."""
    pid = d["pass_id"]; P = paths().ensure()
    t0 = time.time()
    t_mid = d["t_mid_utc"].rstrip("Z") + "Z"
    dest = P.pass_out(pid)
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    rep = s1_read.read_pass(d, features)
    tif = P.sigma0_tif(pid)
    hd = float(rep.get("heading_deg") if rep.get("heading_deg") is not None else wind_model.heading(pid)) % 360.0
    mode = parse_pass_id(pid)["mode"]
    log(f"{pid}: radar read in {rep['elapsed_sec']:.0f} s, {rep['grid']['sea_area_km2']:.0f} km2 of sea")

    # radar vessels
    vfc = {"type": "FeatureCollection", "features": []}
    vinfo = None
    if mode in pipeline_cfg()["vessels"]["modes"]:
        vinfo = vessels_run.detect(pid, hd)
        vfc = json.loads((P.vessels / f"{pid}_detections.geojson").read_text())
        log(f"{pid}: {vinfo['n_detections']} radar targets in {vinfo['elapsed_sec']:.0f} s")
    targets_p = site_data() / "static_targets.geojson"
    static_targets.flag(vfc, json.loads(targets_p.read_text()) if targets_p.exists() else None)

    # wind + slick candidates
    E, reason, detail = wind_model.fetch_wind(pid, parse_utc(t_mid))
    res = slicks.run_gates(pid, t_mid, E, detail)
    slicks.export_gate_c(pid, P.slicks / pid)
    sfc = json.loads((P.slicks / pid / "slicks_gate_c.geojson").read_text())
    model_wind = res["model_src"] == MODEL_SRC
    log(f"{pid}: {len(sfc['features'])} slick candidates, wind source {res['model_src']}")

    # viewer files
    radar = web.build_radar(pid, tif, dest)
    wind = web.build_wind(pid, P.wind / f"{pid}_wind400.npz", dest, radar["bounds"], detail)
    web.build_chips(tif, vfc, dest)
    sfc, asum = attribution.attribute_pass(sfc, vfc, wind, slicks.low_model_wind)
    (dest / "vessels.geojson").write_text(json.dumps(vfc, separators=(",", ":")))
    (dest / "slicks.geojson").write_text(json.dumps(sfc, ensure_ascii=False, separators=(",", ":")))

    info = parse_pass_id(pid)
    n_static = sum(1 for f in vfc["features"] if f["properties"].get("static"))
    wm = res.get("wind_med") or {}
    rnd = lambda v, n=1: None if v is None or not np.isfinite(v) else round(float(v), n)
    meta = {
        "pass_id": pid, "rev": utc_now_iso().replace("-", "").replace(":", "")[:15],
        "date_utc": t_mid, "t_start_utc": d.get("t_start_utc"), "t_end_utc": d.get("t_end_utc"),
        "platform": info["platform"], "relative_orbit": info["orbit"], "orbit_direction": info["direction"],
        "orbit_code": info["orbit_code"], "mode": mode, "resolution_m": resolution_m(pid),
        "heading_deg": round(hd, 1), "incidence_deg": rep.get("incidence_deg"),
        "sea_km2": round(rep["grid"]["sea_area_km2"]), "bounds": radar["bounds"],
        "counts": {"slicks": len(sfc["features"]), "slicks_with_source": asum["n_with_source"],
                   "vessels": len(vfc["features"]) - n_static, "fixed": n_static},
        "vessels_detected": vinfo is not None,
        "model_src": res["model_src"], "wind_detail": detail, "wind_available": model_wind,
        "wind": {"model_ms": rnd(wm.get("era5")), "model_mean6h_ms": rnd(wm.get("era5_mean6h")),
                 "radar_ms": rnd(wm.get("proxy45") if not model_wind else wm.get("cmod_era5dir"))},
        "assessable_pct": rnd((res.get("assess_pct") or {}).get("C")),
        "slices": [s["product_id"] for s in rep["transfer"]["slices"]],
        "transfer_mb": round((rep["transfer"]["rx_tiff_bytes"] + rep["transfer"]["xml_bytes"]) / 1e6),
        "processed_utc": utc_now_iso(), "process_sec": round(time.time() - t0),
    }
    if not model_wind:
        meta["wind_note"] = (WIND_NOTES.get(reason, WIND_NOTES[wind_model.REASON_UNAVAILABLE])
                             + " Slick candidates use the radar-only wind gate; the pass is processed again later.")
    (dest / "pass.json").write_text(json.dumps(meta, indent=1) + "\n")
    if not keep_work:
        tif.unlink(missing_ok=True)
        shutil.rmtree(P.meta_dir(pid).parent, ignore_errors=True)
        for f in list(P.slicks.glob(f"{pid}_*")) + list(P.wind.glob(f"{pid}_wind400.npz")):
            f.unlink(missing_ok=True)
    return meta


def cmd_discover(a) -> int:
    st = S.load()
    found = discovery.discover(lookback_days=a.days)
    now = datetime.now(timezone.utc)
    for d in found:
        rec = st["passes"].get(d["pass_id"]) or {}
        print(f"{d['pass_id']}  {d['t_mid_utc']}Z  {d['mode']}  slices={len(d['slices'])}  "
              f"state={rec.get('status', 'new')}  due={S.is_due(rec or None, now)}")
    print(f"{len(found)} passes in the last {a.days:g} days")
    return 0


def cmd_run(a) -> int:
    lim = pipeline_cfg()["limits"]
    st = S.load()
    t_job = time.time()
    budget_s = float(a.budget_min or lim["job_budget_minutes"]) * 60
    feats_by: dict[str, list[dict]] = {}
    if a.pass_id:
        todo = []
        for pid in a.pass_id:
            day = datetime.strptime(pid[:8], "%Y%m%d").replace(tzinfo=timezone.utc)
            feats = discovery.search(day - timedelta(hours=1), day + timedelta(days=1, hours=1))
            g = next((g for g in discovery.group_passes(feats) if g["pass_id"] == pid), None)
            if g is None:
                log(f"{pid}: not found in the catalogue"); continue
            by = {f["id"]: f for f in feats}
            feats_by[pid] = [by[i] for i in g["slices"]]
            todo.append(g)
    else:
        now = datetime.now(timezone.utc)
        feats = discovery.search(now - timedelta(days=a.days), now)
        found = discovery.group_passes(feats)
        by = {f["id"]: f for f in feats}
        for g in found:
            feats_by[g["pass_id"]] = [by[i] for i in g["slices"]]
        todo = S.todo(found, st, now)[: int(a.max or lim["max_passes_per_run"])]
        log(f"{len(found)} passes in the catalogue window, {len(todo)} to process now")
        if not todo and (site_data() / "index.json").exists():
            print(json.dumps({"processed": [], "failed": []}))
            return 0
    done, failed = [], []
    for d in todo:
        pid = d["pass_id"]; t_mid = d["t_mid_utc"].rstrip("Z") + "Z"
        if done and time.time() - t_job > budget_s:
            log(f"time budget reached, {pid} is left for the next run"); break
        try:
            if "slices" not in d:                       # a redo that left the catalogue window
                d = dict(d, **(discovery.pass_times([f["id"] for f in discovery.pass_features(pid)]) or {}))
            meta = process_pass(d, feats_by.get(pid), keep_work=a.keep_work)
            publish.install(paths().pass_out(pid))
            S.mark_done(st, pid, t_mid, meta["wind_available"], counts=meta["counts"], model_src=meta["model_src"])
            done.append(pid)
            log(f"{pid}: done in {meta['process_sec']} s {meta['counts']}")
        except s1_read.SkipPass as e:
            S.mark_skipped(st, pid, t_mid, str(e)); log(f"{pid}: skipped ({e})")
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            S.mark_failed(st, pid, t_mid, f"{type(e).__name__}: {e}"); failed.append(pid)
            log(f"{pid}: FAILED ({type(e).__name__}: {str(e)[:200]})")
        S.save(st)
    r = publish.refresh()
    S.save(st)
    log(f"published: {r['passes']} passes on the site, {r['fixed_objects']} fixed objects, pruned {len(r['pruned'])}")
    print(json.dumps({"processed": done, "failed": failed}))
    return 1 if failed and not done else 0


def cmd_refresh(a) -> int:
    print(json.dumps(publish.refresh()))
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="dcm.run", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("discover"); p.add_argument("--days", type=float, default=float(pipeline_cfg()["discovery"]["lookback_days"]))
    p.set_defaults(fn=cmd_discover)
    p = sub.add_parser("run")
    p.add_argument("--pass-id", nargs="*", default=[]); p.add_argument("--max", type=int, default=0)
    p.add_argument("--days", type=float, default=float(pipeline_cfg()["discovery"]["lookback_days"]))
    p.add_argument("--budget-min", type=float, default=0); p.add_argument("--keep-work", action="store_true")
    p.set_defaults(fn=cmd_run)
    p = sub.add_parser("refresh"); p.set_defaults(fn=cmd_refresh)
    a = ap.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())
