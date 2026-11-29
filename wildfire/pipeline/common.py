"""Grid, download and raster helpers shared by the pipeline steps."""
from __future__ import annotations

import json
import os
import threading
import time
import zipfile
from pathlib import Path

import numpy as np
import requests
from pyproj import Transformer

import config as C

os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("GDAL_HTTP_MAX_RETRY", "4")
os.environ.setdefault("GDAL_HTTP_RETRY_DELAY", "2")
os.environ.setdefault("GDAL_HTTP_TIMEOUT", "60")
os.environ.setdefault("VSI_CACHE", "TRUE")
os.environ.setdefault("GDAL_HTTP_MERGE_CONSECUTIVE_RANGES", "YES")

import rasterio  # noqa: E402
from rasterio.enums import Resampling  # noqa: E402
from rasterio.transform import Affine  # noqa: E402
from rasterio.vrt import WarpedVRT  # noqa: E402
from rasterio.warp import reproject  # noqa: E402

TO_M = Transformer.from_crs("EPSG:4326", C.CRS, always_xy=True)
TO_DEG = Transformer.from_crs(C.CRS, "EPSG:4326", always_xy=True)

SESSION = requests.Session()
SESSION.headers["User-Agent"] = "dailywildfire-mar-pipeline"


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# ---------------------------------------------------------------- grid ------
def tile_of(x, y):
    """Tile column and row of projected coordinates on the fixed national grid."""
    return np.floor(np.asarray(x) / C.TILE_M).astype(int), np.floor(np.asarray(y) / C.TILE_M).astype(int)


def tile_id(col, row):
    return f"t_{int(col)}_{int(row)}"


def parse_tile(tid):
    _, c, r = tid.split("_")
    return int(c), int(r)


def tile_transform(col, row, pixel=C.PIXEL):
    """Affine of a tile: top-left corner, north up."""
    return Affine(pixel, 0, col * C.TILE_M, 0, -pixel, (row + 1) * C.TILE_M)


def tile_bounds_deg(col, row, margin_m=0):
    x0, y0 = col * C.TILE_M - margin_m, row * C.TILE_M - margin_m
    x1, y1 = (col + 1) * C.TILE_M + margin_m, (row + 1) * C.TILE_M + margin_m
    lon, lat = TO_DEG.transform([x0, x0, x1, x1], [y0, y1, y0, y1])
    return min(lon), min(lat), max(lon), max(lat)


def window_transform(x0, y1, pixel=C.PIXEL):
    return Affine(pixel, 0, x0, 0, -pixel, y1)


def snap_window(xmin, ymin, xmax, ymax, pixel=C.PIXEL):
    """Smallest pixel-aligned window containing a box: (x0, y1, width, height)."""
    x0 = np.floor(xmin / pixel) * pixel
    y1 = np.ceil(ymax / pixel) * pixel
    w = int(np.ceil((xmax - x0) / pixel))
    h = int(np.ceil((y1 - ymin) / pixel))
    return float(x0), float(y1), w, h


def bounds_deg(x0, y1, w, h, pixel=C.PIXEL, margin_m=0):
    xs = [x0 - margin_m, x0 + w * pixel + margin_m]
    ys = [y1 - h * pixel - margin_m, y1 + margin_m]
    lon, lat = TO_DEG.transform([xs[0], xs[0], xs[1], xs[1]], [ys[0], ys[1], ys[0], ys[1]])
    return min(lon), min(lat), max(lon), max(lat)


# ------------------------------------------------------------ downloads ------
def fetch(url, dest: Path, tries=5, timeout=120, params=None):
    """Download once into the cache; later calls reuse the file."""
    dest = Path(dest)
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    err = None
    for k in range(tries):
        try:
            r = SESSION.get(url, params=params, timeout=timeout)
            if r.status_code == 404:
                return None
            if r.status_code == 429:
                time.sleep(20 * (k + 1))
                continue
            r.raise_for_status()
            tmp = dest.with_suffix(dest.suffix + ".part")
            tmp.write_bytes(r.content)
            tmp.replace(dest)
            return dest
        except requests.RequestException as e:
            err = e
            time.sleep(3 * (k + 1))
    raise RuntimeError(f"download failed: {url}: {err}")


def get_json(url, params=None, tries=5, timeout=90, method="GET", body=None):
    err = None
    for k in range(tries):
        try:
            if method == "POST":
                r = SESSION.post(url, json=body, timeout=timeout)
            else:
                r = SESSION.get(url, params=params, timeout=timeout)
            if r.status_code == 429:
                time.sleep(20 * (k + 1))
                continue
            r.raise_for_status()
            return r.json()
        except (requests.RequestException, ValueError) as e:
            err = e
            time.sleep(3 * (k + 1))
    raise RuntimeError(f"request failed: {url}: {err}")


# --------------------------------------------------- Planetary Computer ------
PC_STAC = "https://planetarycomputer.microsoft.com/api/stac/v1/search"
PC_SAS = "https://planetarycomputer.microsoft.com/api/sas/v1/token"
_tokens: dict[str, tuple[str, float]] = {}
_token_lock = threading.Lock()


def pc_search(collection, bbox, start, end, limit=200, query=None):
    """All STAC items of a collection intersecting a box and a date range."""
    body = {"collections": [collection], "bbox": [round(float(b), 5) for b in bbox],
            "datetime": f"{start}T00:00:00Z/{end}T23:59:59Z", "limit": limit}
    if query:
        body["query"] = query
    out, url = [], PC_STAC
    while True:
        d = get_json(url, method="POST", body=body)
        out += d.get("features", [])
        nxt = [l for l in d.get("links", []) if l.get("rel") == "next"]
        if not nxt:
            return out
        body = nxt[0].get("body", body)
        url = nxt[0]["href"]


def pc_sign(href):
    """Append a short-lived read token to a Planetary Computer blob URL."""
    host = href.split("/")[2]
    account = host.split(".")[0]
    container = href.split("/")[3]
    key = f"{account}/{container}"
    with _token_lock:
        tok, exp = _tokens.get(key, ("", 0))
        if time.time() > exp - 300:
            d = get_json(f"{PC_SAS}/{key}")
            tok = d["token"]
            exp = time.time() + 40 * 60
            _tokens[key] = (tok, exp)
    return f"{href}?{tok}"


# ---------------------------------------------------------------- rasters ----
def warp(src_path, transform, width, height, resampling=Resampling.bilinear, band=1,
         overview_res=None, dst_nodata=np.nan, dtype="float32", src_nodata=None):
    """Read one band of a (remote) raster onto a target grid in the project CRS.

    overview_res: pick the coarsest overview whose pixel is still no larger than
    this many metres, so that a 90 m read of a 10 m image costs a few kilobytes.
    """
    kw = {}
    if overview_res:
        with rasterio.open(src_path) as s:
            res = abs(s.transform.a) * (111320 if s.crs and s.crs.is_geographic else 1)
            lvl = [k for k, f in enumerate(s.overviews(band)) if res * f <= overview_res * 1.0001]
        if lvl:
            kw["overview_level"] = lvl[-1]
    with rasterio.open(src_path, **kw) as s:
        nod = s.nodata if src_nodata is None else src_nodata
        with WarpedVRT(s, crs=C.CRS, transform=transform, width=width, height=height,
                       resampling=resampling, src_nodata=nod, nodata=dst_nodata, dtype=dtype) as v:
            return v.read(band)


def retry(fn, tries=4, wait=4):
    err = None
    for k in range(tries):
        try:
            return fn()
        except Exception as e:  # GDAL raises several unrelated types on network errors
            err = e
            time.sleep(wait * (k + 1))
    raise err


def reproject_array(arr, src_transform, src_crs, transform, width, height,
                    resampling=Resampling.nearest, dst_nodata=0, dtype=None):
    out = np.full((height, width), dst_nodata, dtype=dtype or arr.dtype)
    reproject(arr, out, src_transform=src_transform, src_crs=src_crs, dst_transform=transform,
              dst_crs=C.CRS, resampling=resampling, dst_nodata=dst_nodata)
    return out


def block_fraction(arr10, value, factor=9):
    """Share of a class inside each factor x factor block of a categorical raster."""
    h, w = arr10.shape[0] // factor, arr10.shape[1] // factor
    m = (arr10[:h * factor, :w * factor] == value).reshape(h, factor, w, factor)
    return m.mean(axis=(1, 3), dtype=np.float32)


# -------------------------------------------------------------- land cover ---
def worldcover_tile_name(lat, lon):
    la, lo = int(np.floor(lat / 3) * 3), int(np.floor(lon / 3) * 3)
    return f"{'N' if la >= 0 else 'S'}{abs(la):02d}{'E' if lo >= 0 else 'W'}{abs(lo):03d}"


def worldcover_url(name):
    return ("https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/"
            f"ESA_WorldCover_10m_2021_v200_{name}_Map.tif")


def worldcover_names(lon0, lat0, lon1, lat1):
    names = set()
    for la in np.arange(np.floor(lat0 / 3) * 3, lat1 + 1e-9, 3):
        for lo in np.arange(np.floor(lon0 / 3) * 3, lon1 + 1e-9, 3):
            names.add(worldcover_tile_name(la + 0.1, lo + 0.1))
    return sorted(names)


def save_json(path, obj, **kw):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{threading.get_ident()}.part")
    tmp.write_text(json.dumps(obj, **kw))
    tmp.replace(path)


def save_npz(path, **arrays):
    """Write a compressed .npz in one step, so a parallel reader never sees half a file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.stem}.{threading.get_ident()}.part.npz")
    np.savez_compressed(tmp, **arrays)
    tmp.replace(path)


def load_npz(path):
    """Arrays of a cached .npz, or None when it is missing or unreadable."""
    try:
        with np.load(path) as z:
            return {k: z[k] for k in z.files}
    except (OSError, ValueError, EOFError, zipfile.BadZipFile):
        return None


def load_json(path):
    return json.loads(Path(path).read_text())
