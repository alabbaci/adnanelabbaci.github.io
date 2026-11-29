"""Step 2. Burn scar and day of burn for every event.

The Canadian Fire Spread Dataset interpolates the day of burn from satellite
detections inside the mapped fire perimeter. The same recipe is applied here:

1. the perimeter is the Sentinel-2 burn scar (drop in Normalized Burn Ratio
   between the last clear image before the fire and the first one after it),
   grown from the pixels next to a detection;
2. each burned pixel takes the day of the earliest VIIRS detection whose
   footprint covers it, or else an inverse-distance average of the nearest
   detections.

Output: .cache/progression/<event>.npz with `dob` (day offset, -1 = unburned).
"""
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import numpy as np
import pandas as pd
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

import common as K
import config as C
import s2

OUT = C.CACHE / "progression"


def nbr(stack, bands):
    nir = stack[bands.index("B08")].astype(np.float32)
    swir = stack[bands.index("B12")].astype(np.float32)
    with np.errstate(divide="ignore", invalid="ignore"):
        v = (nir - swir) / (nir + swir)
    v[(nir <= 0) | (swir <= 0)] = np.nan
    return v


def burn_scar(ev, hs, win):
    """dNBR scar grown from the detections; returns (mask, info) or (None, info)."""
    bbox = K.bounds_deg(*win, margin_m=200)
    first, last = ev["start"][:10], ev["end"][:10]
    pre_from = (date.fromisoformat(first) - timedelta(days=C.S2_PRE_DAYS)).isoformat()
    pre_to = (date.fromisoformat(first) - timedelta(days=1)).isoformat()
    post_from = (date.fromisoformat(last) + timedelta(days=1)).isoformat()
    post_to = (date.fromisoformat(last) + timedelta(days=C.S2_POST_DAYS)).isoformat()
    bands = ["B08", "B12"]
    pre_items = [i for i in s2.search(bbox, pre_from, pre_to) if i["cloud"] < 80]
    post_items = [i for i in s2.search(bbox, post_from, post_to) if i["cloud"] < 80]
    info = {"pre_dates": [], "post_dates": []}
    if not pre_items or not post_items:
        return None, info
    pre, _, info["pre_dates"], pre_fill = s2.composite(pre_items, win, bands, newest_first=True, max_dates=4)
    post, _, info["post_dates"], post_fill = s2.composite(post_items, win, bands, newest_first=False, max_dates=4)
    dnbr = nbr(pre, bands) - nbr(post, bands)
    valid = np.isfinite(dnbr)
    info["s2_valid"] = round(float(valid.mean()), 3)
    if valid.mean() < 0.6:
        return None, info

    x0, y1, w, h = win
    px = ((hs.x.values - x0) / C.PIXEL).astype(int).clip(0, w - 1)
    py = ((y1 - hs.y.values) / C.PIXEL).astype(int).clip(0, h - 1)
    near = np.ones((h, w), dtype=bool)
    near[py, px] = False
    dist = ndi.distance_transform_edt(near) * C.PIXEL
    seeds = valid & (dnbr >= C.DNBR_SEED) & (dist <= C.SEED_DIST_M)
    grow = valid & (dnbr >= C.DNBR_GROW) & (dist <= C.GROW_DIST_M)
    lab, _ = ndi.label(grow, structure=np.ones((3, 3)))
    keep = np.unique(lab[seeds])
    scar = np.isin(lab, keep[keep > 0])
    scar = ndi.binary_fill_holes(ndi.binary_closing(scar, structure=np.ones((3, 3))))
    info["dnbr_median"] = round(float(np.nanmedian(dnbr[scar])), 3) if scar.any() else 0.0
    return scar, info


def footprints(hs, win):
    """Union of the detection footprints: the fallback perimeter."""
    x0, y1, w, h = win
    yy, xx = np.mgrid[0:h, 0:w]
    cx = x0 + (xx + 0.5) * C.PIXEL
    cy = y1 - (yy + 0.5) * C.PIXEL
    m = np.zeros((h, w), dtype=bool)
    for x, y, r in zip(hs.x.values, hs.y.values, hs.radius.values):
        m |= (cx - x) ** 2 + (cy - y) ** 2 <= r * r
    return m


def day_of_burn(hs, burned, win, t0):
    """Burn time (days since t0) for every burned pixel."""
    x0, y1, w, h = win
    yy, xx = np.nonzero(burned)
    cx = x0 + (xx + 0.5) * C.PIXEL
    cy = y1 - (yy + 0.5) * C.PIXEL
    t = (hs.time - t0).dt.total_seconds().values / 86400
    xy = np.c_[hs.x.values, hs.y.values]
    tree = cKDTree(xy)
    # earliest detection whose footprint covers the pixel
    out = np.full(len(cx), np.nan)
    for i in np.argsort(-t):            # paint late detections first so the earliest wins
        r = hs.radius.values[i]
        hit = (cx - xy[i, 0]) ** 2 + (cy - xy[i, 1]) ** 2 <= r * r
        out[hit] = t[i]
    miss = np.isnan(out)
    if miss.any():
        k = min(6, len(xy))
        d, j = tree.query(np.c_[cx[miss], cy[miss]], k=k)
        d, j = d.reshape(-1, k), j.reshape(-1, k)
        wgt = 1.0 / np.maximum(d, 1.0) ** 2
        out[miss] = (wgt * t[j]).sum(1) / wgt.sum(1)
    grid = np.full((h, w), np.nan, dtype=np.float32)
    grid[yy, xx] = out
    return grid


def process(ev, hs):
    hs = hs.copy()
    hs["radius"] = C.FOOTPRINT_FACTOR * 1000 * np.maximum(hs.scan.values, hs.track.values)
    m = C.EVENT_MARGIN_M
    win = K.snap_window(hs.x.min() - m, hs.y.min() - m, hs.x.max() + m, hs.y.max() + m)
    foot = footprints(hs, win)
    try:
        scar, info = burn_scar(ev, hs, win)
    except Exception as e:
        K.log(ev["id"], "Sentinel-2 failed:", type(e).__name__, str(e)[:120])
        scar, info = None, {"pre_dates": [], "post_dates": []}
    if scar is not None and scar.sum() >= 0.25 * foot.sum():
        burned, source = scar, "sentinel2_dnbr"
    else:
        burned, source = foot, "viirs_footprints"
    t0 = pd.Timestamp(ev["start"][:10])
    tb = day_of_burn(hs, burned, win, t0)
    dob = np.where(np.isfinite(tb), np.floor(tb), -1).astype(np.int16)
    area = burned.sum() * C.PIXEL ** 2 / 1e4
    days, counts = np.unique(dob[dob >= 0], return_counts=True)
    meta = {**ev, **info, "perimeter": source, "area_ha": round(float(area), 1),
            "window": list(win), "day0": ev["start"][:10],
            "daily_ha": {int(d): round(float(c) * C.PIXEL ** 2 / 1e4, 1) for d, c in zip(days, counts)}}
    K.save_npz(OUT / f"{ev['id']}.npz", dob=dob, burn_time=tb.astype(np.float32))
    K.save_json(OUT / f"{ev['id']}.json", meta)
    return meta


def main(only=None):
    events = K.load_json(C.CACHE / "events.json")
    hs = {k: v for k, v in pd.read_csv(C.CACHE / "hotspots.csv", parse_dates=["time"]).groupby("event")}

    def one(ev):
        f = OUT / f"{ev['id']}.json"
        if f.exists() and not only:
            return {**K.load_json(f), **ev}          # cached raster, current event fields
        meta = process(ev, hs[ev["id"]])
        K.log(f"{ev['id']} {meta['perimeter']:17s} {meta['area_ha']:8.0f} ha days={len(meta['daily_ha'])} "
              f"pre={meta['pre_dates'][:1]} post={meta['post_dates'][:1]}")
        return meta

    todo = [ev for ev in events if not only or ev["id"] in only]
    with ThreadPoolExecutor(4) as ex:
        metas = list(ex.map(one, todo))
    if only:
        return
    kept = [m for m in metas if m["area_ha"] >= C.MIN_AREA_HA and len(m["daily_ha"]) >= 2]
    K.save_json(C.CACHE / "fires.json", kept, indent=1)
    df = pd.DataFrame(kept)
    K.log(f"{len(kept)} of {len(metas)} events kept (>= {C.MIN_AREA_HA} ha, >= 2 burn days); "
          f"{df.area_ha.sum():.0f} ha; perimeter sources: {df.perimeter.value_counts().to_dict()}")
    print(df.groupby(["country", "year"]).agg(fires=("id", "size"), area_ha=("area_ha", "sum")).round(0).unstack(0).to_string())


if __name__ == "__main__":
    main(only=sys.argv[1:] or None)
