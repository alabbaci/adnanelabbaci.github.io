"""
01_build_terrain.py

Builds the ground the Kenitra flood simulator runs on, from GEM-15.

GEM-15 (Google Research, 2026) is a near-global terrain model at 15 m from
sub-metre stereo satellite images.  It has no data under water, so the Oued
Sebou, the drainage canals of the Gharb and the merjas are holes.  They are
filled with the bank rule in riverfill.py (largest circle, lowest touched
bank, running downhill), using only GEM-15's own banks.

Writes, in kenitra-flood/data/:

    terrain.png    15 m grid.  R,G: elevation (uint16, see meta.encoding)
                   B: channel shape 0..255 (how deep below the filled water
                   surface the bed may be cut, as a share of the chosen depth)
    cover.png      15 m grid.  R: cell kind / land cover class
                   G: buildings whose centre falls in the cell (step 02)
    glo30.png      30 m grid.  R,G: Copernicus GLO-30 elevation, for comparison
    meta.json      grid, encoding, inflow, river long profile, statistics

Sources (all open, anonymous):
    GEM-15 v1.1.0 DTM   gs://climate-and-sustainability/gem-15_v1.1.0   CC BY 4.0
    Copernicus GLO-30   s3://copernicus-dem-30m
    ESA WorldCover 2021 s3://esa-worldcover                             CC BY 4.0

Requirements: numpy, scipy, rasterio, pyproj, pillow
"""

import json
import os
import urllib.request

import numpy as np
import rasterio
from PIL import Image
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.warp import reproject
from rasterio.windows import Window
from scipy import ndimage

import riverfill as rf

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "data")
CACHE = os.environ.get("KENITRA_CACHE", os.path.join(HERE, ".cache"))
os.makedirs(OUT, exist_ok=True)
os.makedirs(CACHE, exist_ok=True)

GEM_URL = ("https://storage.googleapis.com/climate-and-sustainability/"
           "gem-15_v1.1.0/p30_m10/wm7s34/dtm/zall/mosaic.tif")
GLO_URL = ("https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N34_00_W007_00_DEM/"
           "Copernicus_DSM_COG_10_N34_00_W007_00_DEM.tif")
WC_URL = ("https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/"
          "ESA_WorldCover_10m_2021_v200_N33W009_Map.tif")

UTM = "EPSG:32629"
CELL = 15.0
# Model box (lon/lat).  The north edge is where the Sebou crosses it once.
WEST, SOUTH, EAST, NORTH = -6.700, 34.225, -6.425, 34.460
NX, NY = 1680, 1744            # multiples of 16, so 30 m and 60 m grids nest
MARGIN = 120                   # cells read around the box, so circles at the edge see their banks
SEA_HALF_WIDTH_M = 400.0       # water wider than twice this, open to the west, is the sea
SEA_LEVEL = 0.0                # GEM-15 heights are EGM2008: 0 m is close to mean sea level
SEA_BED = -10.0
BRIDGE_GAP_CELLS = 3
INFLOW_ROWS = (12, 30)         # river cells in these rows (from the north edge) receive the inflow
Z_OFFSET, Z_SCALE = 20.0, 100.0   # stored = round((z + 20) * 100): 1 cm, -20 m .. 635 m

# Land cover: ESA WorldCover class -> code stored in cover.png, Manning's n.
# n is MRRpy's land-cover table (MRRpy/data/lulc_lookup.csv) except built-up,
# raised from 0.015 (a paved street) because the bare-earth model has no
# buildings left to stand in the way of the water.
COVER = {
    10: (10, "Trees", 0.15), 20: (20, "Shrubland", 0.10), 30: (30, "Grassland", 0.04),
    40: (40, "Cropland", 0.06), 50: (50, "Built-up", 0.08), 60: (60, "Bare ground", 0.03),
    80: (60, "Bare ground", 0.03), 90: (90, "Wetland", 0.05), 95: (90, "Wetland", 0.05),
    100: (30, "Grassland", 0.04), 70: (60, "Bare ground", 0.03),
}
KIND = {1: ("River", 0.030), 2: ("Canal", 0.035), 3: ("Pond or merja", 0.035), 4: ("Sea", 0.025)}


def fetch(url, name):
    path = os.path.join(CACHE, name)
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        print("downloading", name)
        urllib.request.urlretrieve(url, path + ".part")
        os.replace(path + ".part", path)
    return path


def read_gem():
    """GEM-15 DTM on the model grid plus a margin; returns (z, x0, y0) with the margin."""
    to_utm = Transformer.from_crs(4326, UTM, always_xy=True)
    xw, _ = to_utm.transform(WEST, SOUTH)
    _, yn = to_utm.transform(EAST, NORTH)
    with rasterio.open(fetch(GEM_URL, "gem15_dtm_wm7s34.tif")) as src:
        assert src.crs.to_string() == UTM and src.res == (CELL, CELL)
        col0 = int(round((xw - src.bounds.left) / CELL))
        row0 = int(round((src.bounds.top - yn) / CELL))
        win = Window(col0 - MARGIN, row0 - MARGIN, NX + 2 * MARGIN, NY + 2 * MARGIN)
        z = src.read(1, window=win).astype(np.float64)
        x0 = src.bounds.left + (col0 - MARGIN) * CELL
        y0 = src.bounds.top - (row0 - MARGIN) * CELL
    return z, x0, y0


def warp(path, x0, y0, nx, ny, cell, resampling, dtype, nodata=None):
    out = np.zeros((ny, nx), dtype=dtype)
    with rasterio.open(path) as src:
        reproject(rasterio.band(src, 1), out, dst_transform=from_origin(x0, y0, cell, cell),
                  dst_crs=UTM, resampling=resampling, src_nodata=nodata, dst_nodata=nodata)
    return out


def channel_shape(radius, half, kind):
    """0..1: share of the chosen channel depth cut below the filled surface.

    A parabola across the channel (deepest in the middle, nothing at the
    bank), scaled down in channels narrower than 120 m: a 15 m canal is not
    cut as deep as the Sebou.
    """
    with np.errstate(invalid="ignore", divide="ignore"):
        x = np.clip(radius / np.maximum(half, CELL), 0.0, 1.0)      # 0 at the bank, 1 mid-channel
        shape = (1.0 - (1.0 - x) ** 2) * np.clip(half / 60.0, 0.0, 1.0)
    shape[~np.isin(kind, (1, 2))] = 0.0
    return np.nan_to_num(shape)


def long_profile(fill, glo15, crop):
    """Per river kilometre from the sea: filled level, bank caps, Copernicus level."""
    kind, dist = fill["kind"][crop], fill["dist"][crop]
    main = (kind == 1) & (fill["half"][crop] >= 45.0)     # the Sebou itself, not its side canals
    km = np.floor(dist[main] / 500.0) * 0.5
    rows = []
    for k in np.unique(km):
        m = km == k
        if m.sum() < 20:
            continue
        cap = fill["cap"][crop][main][m]
        cap = cap[np.isfinite(cap)]
        rows.append({"km": float(k),
                     "fill": round(float(np.median(fill["level"][crop][main][m])), 2),
                     "cap50": round(float(np.median(cap)), 2) if cap.size else None,
                     "glo30": round(float(np.median(glo15[crop][main][m])), 2),
                     "width": round(float(2 * np.median(fill["half"][crop][main][m])))})
    return rows


def main():
    z, x0m, y0m = read_gem()
    crop = (slice(MARGIN, MARGIN + NY), slice(MARGIN, MARGIN + NX))
    x0, y0 = x0m + MARGIN * CELL, y0m - MARGIN * CELL
    water = ~np.isfinite(z)
    print(f"GEM-15 window {z.shape}, {water.mean():.1%} without data (water)")

    west = np.zeros(z.shape, bool)
    west[:, 0] = True
    sea = rf.split_sea(water, west, SEA_HALF_WIDTH_M / CELL)
    bridges = rf.bridge_gaps(water & ~sea, BRIDGE_GAP_CELLS)
    z[bridges] = np.nan
    print(f"bridges opened: {int(bridges.sum())} cells in {ndimage.label(bridges, np.ones((3, 3)))[1]} strips")

    fill = rf.fill(z, CELL, sea, sea_level=SEA_LEVEL)
    kind = fill["kind"]
    filled = np.where(np.isfinite(z), z, fill["level"])
    filled[kind == 4] = SEA_BED
    assert np.isfinite(filled).all()
    wet = np.isin(kind, (1, 2, 3))
    # No filled cell stands above its banks.  The one exception is by design:
    # tidal water cannot stand below the sea it drains to, so a cell whose lowest
    # bank pixel is below mean sea level is held at sea level.
    above = fill["level"][wet] - fill["cap"][wet]
    above = above[np.isfinite(above)]
    at_sea_level = int((above > 1e-9).sum())
    assert (fill["level"][wet][np.isfinite(fill["cap"][wet])][above > 1e-9] <= SEA_LEVEL + 1e-9).all(), \
        "a filled cell stands above its banks"
    print(f"filled cells: {int(wet.sum())}; held at sea level over a lower bank pixel: {at_sea_level}")

    # Copernicus GLO-30, for the comparison the MRRpy post makes.
    glo_path = fetch(GLO_URL, "cop30_N34_W007.tif")
    glo15 = warp(glo_path, x0m, y0m, z.shape[1], z.shape[0], CELL, Resampling.bilinear, np.float32)
    glo30 = warp(glo_path, x0, y0, NX // 2, NY // 2, 2 * CELL, Resampling.bilinear, np.float32)

    # Land cover (10 m) to the 15 m grid, nearest.
    wc = warp(fetch(WC_URL, "worldcover_N33W009.tif"), x0, y0, NX, NY, CELL, Resampling.mode, np.uint8)
    cover = np.full((NY, NX), 60, dtype=np.uint8)
    for cls, (code, _, _) in COVER.items():
        cover[wc == cls] = code
    k = kind[crop]
    cover[k > 0] = k[k > 0]

    shape = channel_shape(fill["radius"], fill["half"], kind)[crop]
    zc = filled[crop]
    enc = np.clip(np.round((zc + Z_OFFSET) * Z_SCALE), 0, 65535).astype(np.uint16)
    terrain = np.dstack([enc >> 8, enc & 255, np.round(shape * 255)]).astype(np.uint8)
    Image.fromarray(terrain, "RGB").save(os.path.join(OUT, "terrain.png"), optimize=True)

    cover_path = os.path.join(OUT, "cover.png")
    buildings = np.zeros((NY, NX), np.uint8)
    if os.path.exists(cover_path):                      # keep the buildings step 02 wrote
        old = np.asarray(Image.open(cover_path))
        if old.shape[:2] == (NY, NX):
            buildings = old[..., 1].copy()
    Image.fromarray(np.dstack([cover, buildings, np.zeros_like(cover)]), "RGB").save(cover_path, optimize=True)

    g = np.clip(np.round((glo30 + Z_OFFSET) * Z_SCALE), 0, 65535).astype(np.uint16)
    Image.fromarray(np.dstack([g >> 8, g & 255, np.zeros_like(g)]).astype(np.uint8), "RGB").save(
        os.path.join(OUT, "glo30.png"), optimize=True)

    # Inflow: the Sebou where it enters the box from the north.
    rows = np.arange(NY)[:, None]
    inflow = (k == 1) | (k == 2)
    inflow &= (rows >= INFLOW_ROWS[0]) & (rows < INFLOW_ROWS[1]) & (fill["half"][crop] >= 45.0)
    lab, n = ndimage.label(inflow, np.ones((3, 3)))
    if n > 1:                                           # keep the widest crossing only
        sizes = ndimage.sum(inflow, lab, np.arange(1, n + 1))
        inflow = lab == 1 + int(np.argmax(sizes))
    ir, ic = np.nonzero(inflow)
    assert ir.size, "the Sebou was not found at the north edge"

    to_ll = Transformer.from_crs(UTM, 4326, always_xy=True)
    xe, ys = x0 + NX * CELL, y0 - NY * CELL
    corners = [list(map(lambda v: round(v, 6), to_ll.transform(x, y)))
               for x, y in [(x0, y0), (xe, y0), (xe, ys), (x0, ys)]]   # NW, NE, SE, SW

    sebou = (k == 1) & (fill["half"][crop] >= 45.0)
    prof = long_profile(fill, glo15, crop)
    diff = np.array([p["fill"] - p["glo30"] for p in prof])
    land = k == 0
    meta = {
        "name": "Kenitra flood simulator terrain",
        "crs": UTM, "cell": CELL, "nx": NX, "ny": NY, "x0": x0, "y0": y0,
        "corners": corners,
        "encoding": {"offset": Z_OFFSET, "scale": Z_SCALE},
        "sea_level": SEA_LEVEL, "sea_bed": SEA_BED,
        "kinds": {str(c): {"name": n_, "n": m} for c, (n_, m) in KIND.items()},
        "covers": {str(c): {"name": n_, "n": m} for c, n_, m in sorted(set(COVER.values()))},
        "inflow": {"rows": [int(ir.min()), int(ir.max()) + 1], "cols": [int(ic.min()), int(ic.max()) + 1],
                   "cells": int(ir.size)},
        "profile": prof,
        "stats": {
            "water_cells": int(wet[crop].sum()),
            "river_cells": int((k == 1).sum()), "canal_cells": int((k == 2).sum()),
            "pond_cells": int((k == 3).sum()), "sea_cells": int((k == 4).sum()),
            "bridge_cells": int(bridges[crop].sum()),
            "sebou_km": round(float(np.nanmax(fill["dist"][crop][sebou])) / 1000.0, 1),
            "sebou_width_m": round(float(2 * np.median(fill["half"][crop][sebou]))),
            "fill_level_m": [round(float(np.min(fill["level"][crop][sebou])), 2),
                             round(float(np.max(fill["level"][crop][sebou])), 2)],
            "held_at_sea_level_cells": at_sea_level,
            "fill_minus_glo30_m": {"mean": round(float(diff.mean()), 2),
                                   "min": round(float(diff.min()), 2), "max": round(float(diff.max()), 2)},
            "land_minus_glo30_m": {"median": round(float(np.median(zc[land] - glo15[crop][land])), 2),
                                   "p10": round(float(np.percentile(zc[land] - glo15[crop][land], 10)), 2),
                                   "p90": round(float(np.percentile(zc[land] - glo15[crop][land], 90)), 2)},
        },
        "sources": {
            "gem15": "GEM-15 v1.1.0 DTM, Google Research, CC BY 4.0, doi:10.31223/X55N75",
            "glo30": "Copernicus DEM GLO-30, ESA / Airbus",
            "worldcover": "ESA WorldCover 10 m 2021 v200, CC BY 4.0",
        },
    }
    with open(os.path.join(OUT, "meta.json"), "w") as f:
        json.dump(meta, f, separators=(",", ":"))
    np.savez_compressed(os.path.join(CACHE, "terrain.npz"), z=zc, kind=k, shape=shape,
                        cover=cover, level=fill["level"][crop], dist=fill["dist"][crop],
                        half=fill["half"][crop], glo30=glo30, x0=x0, y0=y0)
    s = meta["stats"]
    print(f"Sebou: {s['sebou_km']} km in the box, {s['sebou_width_m']} m wide (median), "
          f"filled surface {s['fill_level_m'][0]} to {s['fill_level_m'][1]} m")
    print(f"filled surface minus Copernicus river: mean {s['fill_minus_glo30_m']['mean']} m "
          f"({s['fill_minus_glo30_m']['min']} to {s['fill_minus_glo30_m']['max']})")
    print(f"inflow: {ir.size} cells, rows {meta['inflow']['rows']}, cols {meta['inflow']['cols']}")
    for name in ("terrain.png", "cover.png", "glo30.png", "meta.json"):
        print(f"  {name}: {os.path.getsize(os.path.join(OUT, name)) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
