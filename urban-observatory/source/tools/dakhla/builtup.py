# SPDX-License-Identifier: MIT
"""Step 2. Built-up land seen by Sentinel-2, one late-autumn image a year, 2020–2024.

Open building maps miss whole neighbourhoods here (Ennahda above all), so the population split
cannot rest on them alone. A 10 m pixel is built up when it stands darker than the sand round it,
is not vegetation, varies like rooftops and streets do, and most of its 90 m surroundings pass too.
The images share one season, so the sun is equally low in each. A pixel counts when it passes in at
least three of the five years: the yearly totals move by a few percent with no trend, which is the
noise of the method, so no yearly growth is read from them.

Writes .cache/s2_<year>.npy, .cache/builtup.npy and spatial/builtup.json (image ids, totals).
"""
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import rasterio
import requests
from rasterio.features import rasterize
from rasterio.transform import from_origin
from rasterio.vrt import WarpedVRT
from scipy import ndimage as nd
from geo import CACHE, PERIODS, SPATIAL, districts, dump

API = "https://planetarycomputer.microsoft.com/api/"
X0, X1, Y0, Y1 = 396000, 412000, 2612000, 2637000
W, H = (X1 - X0) // 10, (Y1 - Y0) // 10
GRID = from_origin(X0, Y1, 10, 10)
GDAL = dict(GDAL_HTTP_MAX_RETRY=4, GDAL_HTTP_RETRY_DELAY=2, GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR")


def call(method, url, **kw):
    for i in range(5):
        r = requests.request(method, url, timeout=60, **kw)
        if r.ok:
            return r.json()
        time.sleep(2)
    r.raise_for_status()


def fetch(year, token):
    """the clearest image of the season: tile 28QDM holds the city, 28QCM the southern tip"""
    items = call("POST", API + "stac/v1/search", json={
        "collections": ["sentinel-2-l2a"], "bbox": [-15.99, 23.64, -15.90, 23.75], "limit": 100,
        "datetime": f"{year}-11-25/{year}-12-31", "query": {"eo:cloud_cover": {"lt": 25}}})["features"]
    p = lambda f: f["properties"]
    main = min((f for f in items if p(f)["s2:mgrs_tile"] == "28QDM" and p(f)["s2:nodata_pixel_percentage"] < 5),
               key=lambda f: p(f)["eo:cloud_cover"])
    side = [f for f in items if p(f)["s2:mgrs_tile"] == "28QCM" and p(f)["datetime"][:10] == p(main)["datetime"][:10]][:1]

    def band(href, off):
        with rasterio.Env(**GDAL), rasterio.open(f"/vsicurl/{href}?{token}") as d, \
                WarpedVRT(d, crs="EPSG:32628", transform=GRID, width=W, height=H, nodata=0) as v:
            q = v.read(1).astype("f4")
        return np.where(q > 0, (q - off) / 10000, np.nan)

    out = None
    for f in [main, *side]:
        off = 1000 if float(p(f)["s2:processing_baseline"]) >= 4 else 0   # the 2022 change of the product's zero
        with ThreadPoolExecutor(4) as ex:
            a = np.stack(list(ex.map(lambda b: band(f["assets"][b]["href"], off), ("B04", "B03", "B02", "B08"))))
        out = a if out is None else np.where(np.isnan(out), a, out)
    np.save(CACHE / f"s2_{year}.npy", out.astype("f4"))
    return [f["id"] for f in [main, *side]]


def built(img, land):
    bright = np.nan_to_num(img[:3].mean(0))
    with np.errstate(all="ignore"):
        ndvi = np.nan_to_num((img[3] - img[0]) / (img[3] + img[0]))
    coarse = np.where(land, bright, -1)[::4, ::4]
    sand = nd.generic_filter(coarse, lambda v: np.percentile(v[v > 0], 75) if (v > 0).any() else 0.3, size=21)   # 840 m round
    sand = np.kron(sand, np.ones((4, 4)))[:H, :W]
    dark = (bright / sand < 0.8) & (ndvi < 0.22) & land
    rough = np.sqrt(np.maximum(nd.uniform_filter(bright ** 2, 5) - nd.uniform_filter(bright, 5) ** 2, 0)) / sand
    return (nd.uniform_filter(dark.astype("f4"), 9) > 0.42) & (rough > 0.035) & land


def main():
    g = districts()
    land = rasterize([(g.geometry.union_all().buffer(-40), 1)], out_shape=(H, W), transform=GRID, fill=0) > 0
    todo = [y for y in PERIODS if not (CACHE / f"s2_{y}.npy").exists()]
    meta = SPATIAL / "builtup.json"
    ids = {}
    if todo:
        token = call("GET", API + "sas/v1/token/sentinel-2-l2a")["token"]
        with ThreadPoolExecutor(5) as ex:
            ids = dict(zip(todo, ex.map(lambda y: fetch(y, token), todo)))
    elif meta.exists():
        import json
        ids = json.loads(meta.read_text())["images"]
    masks = {y: built(np.load(CACHE / f"s2_{y}.npy"), land) for y in PERIODS}
    stable = sum(m.astype("u1") for m in masks.values()) >= 3
    np.save(CACHE / "builtup.npy", stable)
    did = rasterize([(p, i + 1) for i, p in enumerate(g.geometry)], out_shape=(H, W), transform=GRID, fill=0)
    ha = lambda m: {k: round(float((m & (did == i + 1)).sum()) / 100, 1) for i, k in enumerate(g["id"])}
    dump(meta, {"images": ids, "hectares": {**{y: ha(m) for y, m in masks.items()}, "stable": ha(stable)}})
    print(ids, ha(stable))


if __name__ == "__main__":
    main()
