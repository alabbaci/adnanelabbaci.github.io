"""Sentinel-2 L2A access through the Microsoft Planetary Computer."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import numpy as np
from rasterio.enums import Resampling

import common as K
import config as C

BAD_SCL = (0, 1, 8, 9, 10)     # no data, saturated, cloud (medium, high), cirrus
POOL = ThreadPoolExecutor(32)


def search(bbox, start, end):
    """Sentinel-2 scenes over a box, as light dictionaries."""
    cache = C.CACHE / "s2_search" / f"{'_'.join(f'{b:.3f}' for b in bbox)}_{start}_{end}.json"
    if cache.exists():
        return K.load_json(cache)
    items = []
    for it in K.pc_search("sentinel-2-l2a", bbox, start, end):
        p = it["properties"]
        a = it["assets"]
        if any(b not in a for b in C.S2_BANDS + ["SCL"]):
            continue
        items.append({
            "id": it["id"], "date": p["datetime"][:10], "time": p["datetime"][:16],
            "cloud": p.get("eo:cloud_cover", 100.0), "mgrs": p.get("s2:mgrs_tile", ""),
            "offset": 1000 if float(p.get("s2:processing_baseline", "0") or 0) >= 4.0 else 0,
            "href": {b: a[b]["href"] for b in C.S2_BANDS + ["SCL"]},
        })
    items.sort(key=lambda i: (i["time"], i["id"]))
    K.save_json(cache, items)
    return items


def read_item(item, win, bands):
    """Reflectance (x 10000, int16, 0 = missing) and scene classification of one scene on a window.

    win = (x0, y1, width, height) on the 90 m project grid.
    """
    x0, y1, w, h = win
    key = f"{item['id']}_{int(x0)}_{int(y1)}_{w}x{h}"
    cache = C.CACHE / "s2" / item["date"][:4] / f"{key}.npz"
    old = K.load_npz(cache) or {}
    if all(b in old for b in bands + ["SCL"]):
        return {b: old[b] for b in bands + ["SCL"]}
    tr = K.window_transform(x0, y1)

    def one(b):
        res = Resampling.nearest if b == "SCL" else Resampling.bilinear
        return K.retry(lambda: K.warp(K.pc_sign(item["href"][b]), tr, w, h, resampling=res,
                                      overview_res=C.PIXEL, dst_nodata=0, dtype="uint16", src_nodata=0))

    arrs = list(POOL.map(one, bands + ["SCL"]))
    out = {}
    for b, a in zip(bands + ["SCL"], arrs):
        if b == "SCL":
            out[b] = a.astype(np.uint8)
        else:
            v = a.astype(np.int32)
            v = np.where(v > 0, np.maximum(v - item["offset"], 1), 0)   # harmonise the 2022 offset
            out[b] = np.clip(v, 0, 32767).astype(np.int16)
    K.save_npz(cache, **{**old, **out})
    return out


def composite(items, win, bands, newest_first=True, enough=0.995, max_dates=6):
    """Fill a window scene by scene until almost every pixel has a clear value.

    Returns (stack[band, h, w] int16, age_date[h, w] index into `dates`, dates, filled share).
    """
    x0, y1, w, h = win
    stack = np.zeros((len(bands), h, w), dtype=np.int16)
    which = np.full((h, w), -1, dtype=np.int16)
    days = sorted({i["date"] for i in items}, reverse=newest_first)
    used = []
    for d in days[:max_dates * 3]:
        if len(used) >= max_dates:
            break
        todo = which < 0
        if todo.mean() <= 1 - enough:
            break
        added = False
        for it in [i for i in items if i["date"] == d]:
            scl = read_item(it, win, [])["SCL"]            # one cheap band decides whether the scene helps
            if (~np.isin(scl, BAD_SCL) & (which < 0)).mean() < 0.002:
                continue
            r = read_item(it, win, bands)
            ok = ~np.isin(r["SCL"], BAD_SCL)
            for b in bands:
                ok &= r[b] > 0
            take = ok & (which < 0)
            if take.any():
                for k, b in enumerate(bands):
                    stack[k][take] = r[b][take]
                which[take] = len(used)
                added = True
        if added:
            used.append(d)
    return stack, which, used, float((which >= 0).mean())


def day_range(center: str, before: int, after: int):
    d = date.fromisoformat(center)
    return (d - timedelta(days=before)).isoformat(), (d + timedelta(days=after)).isoformat()
