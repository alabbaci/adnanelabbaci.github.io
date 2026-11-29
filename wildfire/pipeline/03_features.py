"""Step 3. Inputs for every tile and day that carries a sample.

A sample is a 23 km tile on a day when a fire is burning in it and burns again
the next day (the DailyWildfireCAN rule). For each one this step gathers:

  weather      ERA5-Land (temperature, humidity) and ERA5 (wind, rain): daily maximum
               temperature; relative humidity, wind speed and wind components at
               midday; rain over the 24 hours to midday
  greenness    MODIS 16-day NDVI and EVI (500 m), last composite before the day
  Sentinel-2   six bands, most recent clear pixels within 30 days
  terrain      Copernicus DEM GLO-30: elevation, slope, aspect
  land cover   ESA WorldCover 2021: majority class, tree-cover share, built-up density
  fire history years since the last MODIS-mapped burn (MCD64A1)

Output: .cache/index.json, .cache/static/<tile>.npz, .cache/dynamic/<tile>_<date>.npz
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import numpy as np
import rasterio
from rasterio.enums import Resampling
from scipy import ndimage as ndi

import common as K
import config as C
import s2
import weather

STATIC = C.CACHE / "static"
DYNAMIC = C.CACHE / "dynamic"


# ------------------------------------------------------------- index --------
def fire_in_tile(fire, col, row, dob=None):
    """Day-of-burn grid of one fire cut to a tile (-1 = not burned by this fire)."""
    if dob is None:
        dob = np.load(C.CACHE / "progression" / f"{fire['id']}.npz")["dob"]
    x0, y1, w, h = fire["window"]
    ox = int(round((x0 - col * C.TILE_M) / C.PIXEL))          # window origin in tile pixels
    oy = int(round(((row + 1) * C.TILE_M - y1) / C.PIXEL))
    out = np.full((C.GRID, C.GRID), -1, dtype=np.int16)
    tx0, ty0 = max(ox, 0), max(oy, 0)
    tx1, ty1 = min(ox + w, C.GRID), min(oy + h, C.GRID)
    if tx1 > tx0 and ty1 > ty0:
        out[ty0:ty1, tx0:tx1] = dob[ty0 - oy:ty1 - oy, tx0 - ox:tx1 - ox]
    return out


def build_index():
    """Which fires burn in which tile on which date, and the resulting sample list."""
    fires = K.load_json(C.CACHE / "fires.json")
    burns = {}                                  # (tile, date) -> [(fire id, day offset)]
    for f in fires:
        dob = np.load(C.CACHE / "progression" / f"{f['id']}.npz")["dob"]
        x0, y1, w, h = f["window"]
        yy, xx = np.nonzero(dob >= 0)
        cols, rows = K.tile_of(x0 + (xx + 0.5) * C.PIXEL, y1 - (yy + 0.5) * C.PIXEL)
        d0 = date.fromisoformat(f["day0"])
        for c, r, d in {(int(c), int(r), int(d)) for c, r, d in zip(cols, rows, dob[yy, xx])}:
            key = f"{K.tile_id(c, r)}|{(d0 + timedelta(days=d)).isoformat()}"
            burns.setdefault(key, []).append([f["id"], d])
    samples = []
    for key in sorted(burns):
        tid, day = key.split("|")
        nxt = f"{tid}|{(date.fromisoformat(day) + timedelta(days=1)).isoformat()}"
        if nxt in burns:
            samples.append({"tile": tid, "date": day, "fires": burns[key], "next_fires": burns[nxt]})
    idx = {"burns": burns, "samples": samples}
    K.save_json(C.CACHE / "index.json", idx)
    K.log(f"{len(burns)} tile-days with fire, {len(samples)} samples, "
          f"{len({s['tile'] for s in samples})} tiles")
    return idx


# ------------------------------------------------------------ static --------
def dem_url(lat, lon):
    n = f"Copernicus_DSM_COG_10_{'N' if lat >= 0 else 'S'}{abs(lat):02d}_00_{'E' if lon >= 0 else 'W'}{abs(lon):03d}_00_DEM"
    return f"https://copernicus-dem-30m.s3.amazonaws.com/{n}/{n}.tif"


def terrain(col, row):
    """Elevation (m), slope (deg) and aspect (deg clockwise from north) on the tile."""
    pad = 1
    tr = K.tile_transform(col, row) * rasterio.Affine.translation(-pad, -pad)
    n = C.GRID + 2 * pad
    lon0, lat0, lon1, lat1 = K.tile_bounds_deg(col, row, margin_m=200)
    dem = np.full((n, n), np.nan, dtype=np.float32)
    for la in range(int(np.floor(lat0)), int(np.floor(lat1)) + 1):
        for lo in range(int(np.floor(lon0)), int(np.floor(lon1)) + 1):
            try:
                a = K.retry(lambda: K.warp(dem_url(la, lo), tr, n, n, resampling=Resampling.average), tries=2)
            except Exception:
                continue                        # no DEM tile over open sea
            dem = np.where(np.isnan(dem), a, dem)
    dem = np.nan_to_num(dem, nan=0.0)
    dz_dy, dz_dx = np.gradient(dem, C.PIXEL)    # rows grow southwards
    dz_dn = -dz_dy
    slope = np.degrees(np.arctan(np.hypot(dz_dx, dz_dn)))
    aspect = np.degrees(np.arctan2(-dz_dx, -dz_dn)) % 360
    s = slice(pad, -pad)
    return dem[s, s], slope[s, s].astype(np.float32), aspect[s, s].astype(np.float32)


def landcover(col, row):
    """WorldCover at 10 m, summarised per 90 m pixel."""
    f = C.PIXEL // 10
    tr = K.tile_transform(col, row, pixel=10)
    n = C.GRID * f
    lon0, lat0, lon1, lat1 = K.tile_bounds_deg(col, row, margin_m=100)
    wc = np.zeros((n, n), dtype=np.uint8)
    for name in K.worldcover_names(lon0, lat0, lon1, lat1):
        try:
            a = K.retry(lambda: K.warp(K.worldcover_url(name), tr, n, n, resampling=Resampling.nearest,
                                       dst_nodata=0, dtype="uint8", src_nodata=0), tries=3)
        except Exception:
            continue
        wc = np.where(wc == 0, a, wc)
    wc[wc == 0] = 80                             # nothing mapped: open sea
    codes = list(C.LANDCOVER_CLASSES)
    frac = np.stack([K.block_fraction(wc, c, f) for c in codes])
    major = np.array(codes, dtype=np.uint8)[frac.argmax(0)]
    major[frac.max(0) == 0] = 0                  # snow, mangrove, moss: no class of ours
    built = frac[codes.index(50)]
    density = ndi.gaussian_filter(built, sigma=500 / C.PIXEL, mode="nearest")   # built-up share within ~1 km
    return major, frac[codes.index(10)], density.astype(np.float32)


MODIS_TILES = {"h17v05": (-9, 31, -4, 35),     # Morocco north of 30 N (a box inside each MODIS tile)
               "h17v06": (-9, 28, -4, 29),     # Morocco south of 30 N
               "h18v05": (3, 33, 8, 36)}       # northern Algeria and Tunisia


def burn_history():
    """Bit k of each 500 m pixel is set when MCD64A1 mapped a burn in year 2001 + k."""
    out = {}
    for hv, box in MODIS_TILES.items():
        f = C.CACHE / "mcd64" / f"{hv}.npz"
        if not f.exists():
            last = C.TARGET_YEARS[-1]
            items = [i for i in K.pc_search("modis-64A1-061", box, "2001-01-01", f"{last}-12-31") if f".{hv}." in i["id"]]
            K.log(f"MCD64A1 {hv}: {len(items)} monthly files")
            with rasterio.open(K.pc_sign(items[0]["assets"]["Burn_Date"]["href"])) as s:
                tr, crs, shape = s.transform, s.crs.to_wkt(), s.shape
            bits = np.zeros(shape, dtype=np.uint32)

            def one(it):
                def rd():
                    with rasterio.open(K.pc_sign(it["assets"]["Burn_Date"]["href"])) as s:
                        return s.read(1)
                return int(it["properties"]["start_datetime"][:4]), K.retry(rd)

            with ThreadPoolExecutor(12) as ex:
                for year, a in ex.map(one, items):
                    bits |= np.where(a > 0, np.uint32(1 << (year - 2001)), np.uint32(0))
            f.parent.mkdir(parents=True, exist_ok=True)
            np.savez_compressed(f, bits=bits, transform=np.array(tr)[:6], crs=crs)
        z = np.load(f, allow_pickle=False)
        out[hv] = (z["bits"], rasterio.Affine(*z["transform"]), str(z["crs"]))
    return out


def static_tile(tid, history):
    f = STATIC / f"{tid}.npz"
    if f.exists():
        return
    col, row = K.parse_tile(tid)
    dem, slope, aspect = terrain(col, row)
    major, tree, human = landcover(col, row)
    tr = K.tile_transform(col, row)
    bits = np.zeros((C.GRID, C.GRID), dtype=np.uint32)
    for arr, mtr, crs in history.values():
        bits |= K.reproject_array(arr, mtr, crs, tr, C.GRID, C.GRID, dst_nodata=0)
    K.save_npz(f, dem=dem, slope=slope, aspect=aspect, landcover=major,
                        closure=(tree * 100).astype(np.float32), human=human, burn_bits=bits)


# ---------------------------------------------------------- greenness -------
def greenness(tid, day):
    """NDVI and EVI from the last MODIS 16-day composite that ended before the day."""
    col, row = K.parse_tile(tid)
    d = date.fromisoformat(day)
    start, end = (d - timedelta(days=C.VI_LOOKBACK_DAYS)).isoformat(), (d - timedelta(days=16)).isoformat()
    bbox = K.tile_bounds_deg(col, row)
    cache = C.CACHE / "vi_search" / f"{tid}_{start}_{end}.json"
    if cache.exists():
        items = K.load_json(cache)
    else:
        items = [{"id": i["id"], "start": i["properties"]["start_datetime"][:10],
                  "ndvi": i["assets"]["500m_16_days_NDVI"]["href"], "evi": i["assets"]["500m_16_days_EVI"]["href"]}
                 for i in K.pc_search("modis-13A1-061", bbox, start, end)]
        K.save_json(cache, items)
    tr = K.tile_transform(col, row)
    out = {"ndvi": np.full((C.GRID, C.GRID), np.nan, np.float32), "evi": np.full((C.GRID, C.GRID), np.nan, np.float32)}
    for it in sorted(items, key=lambda i: i["start"], reverse=True):       # newest first, older ones fill gaps
        f = C.CACHE / "vi" / f"{it['id']}_{tid}.npz"
        z = K.load_npz(f)
        if z is None:
            z = {k: K.retry(lambda k=k: K.warp(K.pc_sign(it[k]), tr, C.GRID, C.GRID, resampling=Resampling.bilinear,
                                               src_nodata=-3000)) for k in ("ndvi", "evi")}
            K.save_npz(f, **z)
        for k in out:
            out[k] = np.where(np.isnan(out[k]), z[k] * 1e-4, out[k])
        if not np.isnan(out["ndvi"]).any():
            break
    return out


# ----------------------------------------------------------- Sentinel-2 -----
def sentinel(tid, day):
    col, row = K.parse_tile(tid)
    win = (col * C.TILE_M, (row + 1) * C.TILE_M, C.GRID, C.GRID)
    d = date.fromisoformat(day)
    # search by month-aligned windows so that neighbouring days share one cached query
    start = (d - timedelta(days=C.S2_LOOKBACK_DAYS))
    q0 = start.replace(day=1).isoformat()
    q1 = (d.replace(day=28) + timedelta(days=4)).replace(day=1).isoformat()
    items = [i for i in s2.search(K.tile_bounds_deg(col, row), q0, q1)
             if start.isoformat() <= i["date"] <= day and i["cloud"] < 90]
    stack, which, used, filled = s2.composite(items, win, C.S2_BANDS, newest_first=True, max_dates=5)
    age = (d - date.fromisoformat(used[0])).days if used else -1
    return stack, age, filled


def dynamic_sample(tid, day):
    f = DYNAMIC / f"{tid}_{day}.npz"
    if f.exists():
        return
    out = weather.fields(*K.parse_tile(tid), day)
    out.update(greenness(tid, day))
    stack, age, filled = sentinel(tid, day)
    for k, b in enumerate(C.S2_BANDS):
        out[f"s2_{b.lower()}"] = stack[k]
    K.save_npz(f, s2_age=age, s2_filled=filled, **out)


def main():
    idx = build_index()
    samples = idx["samples"]
    tiles = sorted({s["tile"] for s in samples})
    history = burn_history()
    for n, tid in enumerate(tiles):
        static_tile(tid, history)
        if (n + 1) % 10 == 0 or n + 1 == len(tiles):
            K.log(f"static layers {n + 1}/{len(tiles)}")

    def one(s):
        dynamic_sample(s["tile"], s["date"])
        return s

    with ThreadPoolExecutor(6) as ex:
        for n, s in enumerate(ex.map(one, samples)):
            if (n + 1) % 20 == 0 or n + 1 == len(samples):
                K.log(f"dynamic inputs {n + 1}/{len(samples)}")


if __name__ == "__main__":
    main()
