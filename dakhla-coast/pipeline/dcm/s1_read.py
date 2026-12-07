"""Partial, sea-only Sentinel-1 GRD reader, calibrator and geocoder (IW GRDH and EW GRDM).

Reads only the image blocks that hold sea inside the study box, with HTTP range requests on
the cloud-optimised GeoTIFFs of the Planetary Computer archive (no full product download,
no account). Each slice is calibrated to sigma0 with the annotation look-up tables, thermal
noise is removed, and the result is warped onto the common UTM grid through the product's
tie points, corrected to mean sea level with the EGM96 geoid.

Adapted from maritime_monitor/v2/s1_cog_read.py (Masoud Banafsheh, MIT). The calibration,
noise removal, block selection and warp are unchanged. What changed: the data source
(Planetary Computer blobs with a SAS token instead of CDSE with a login), the geoid source
(a small EGM96 lattice shipped in static/ instead of a PROJ network grid), the grid (one
study grid, at 20 m for IW and 40 m for EW) and the entry point (read_pass).
"""
from __future__ import annotations

import concurrent.futures
import gc
import json
import math
import os
import shutil
import threading
import time
import warnings
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

import lxml.etree as ET
import numpy as np
import rasterio
import requests
import shapely
from affine import Affine
from pyproj import Transformer
from rasterio.control import GroundControlPoint
from rasterio.enums import Resampling
from rasterio.errors import NotGeoreferencedWarning
from rasterio.features import rasterize
from rasterio.io import MemoryFile
from rasterio.warp import reproject
from rasterio.windows import Window
from scipy.interpolate import RegularGridInterpolator
from shapely.geometry import box, shape

warnings.filterwarnings("ignore", category=NotGeoreferencedWarning)

from . import discovery, net, pc
from .settings import PRODUCT, grid, paths as _paths, resolution_m, static_path, study_area, utc_now_iso

LOWMEM_DIR: str | None = None  # set by read_pass() unless DCM_LOWMEM=0


def transform_geom(geom, transformer: Transformer):
    if geom is None or geom.is_empty:
        return geom
    return shapely.transform(geom, lambda coords: np.column_stack(transformer.transform(coords[:, 0], coords[:, 1])))


class RangeCountingProxy:
    """Localhost HTTP Range proxy: signs each upstream request with the SAS token, retries, counts bytes."""

    def __init__(self, tok_mgr: pc.TokenManager) -> None:
        self.tok_mgr = tok_mgr
        self._local = threading.local()
        self.lock = threading.Lock()
        self.bytes_by_key: dict[str, int] = {}
        self.reqs_by_key: dict[str, int] = {}
        self.url_map: dict[str, str] = {}
        self.size_cache: dict[str, int] = {}
        proxy = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format, *args):
                return

            def _key(self):
                return unquote(self.path.lstrip("/").split("?")[0])

            def do_HEAD(self):
                key = self._key()
                target = proxy.url_map.get(key)
                if not target:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                total = proxy.size_cache.get(target)
                if total is None:
                    r = proxy._upstream_get(key, target, "bytes=0-0")
                    cr = r.headers.get("Content-Range", "")
                    if "/" in cr:
                        total = int(cr.split("/")[-1])
                        proxy.size_cache[target] = total
                    r.close()
                self.send_response(200)
                self.send_header("Accept-Ranges", "bytes")
                if total is not None:
                    self.send_header("Content-Length", str(total))
                self.send_header("Content-Type", "image/tiff")
                self.end_headers()

            def do_GET(self):
                key = self._key()
                target = proxy.url_map.get(key)
                if not target:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                rng = self.headers.get("Range")
                r = proxy._upstream_get(key, target, rng)
                data = r.content
                status = r.status_code
                cr = r.headers.get("Content-Range")
                ct = r.headers.get("Content-Type", "application/octet-stream")
                r.close()
                self.send_response(status)
                if cr:
                    self.send_header("Content-Range", cr)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Content-Type", ct)
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def _session(self) -> requests.Session:
        sess = getattr(self._local, "sess", None)
        if sess is None:
            sess = requests.Session()
            self._local.sess = sess
        return sess

    def _upstream_get(self, key: str, url: str, rng: str | None) -> requests.Response:
        sess = self._session()
        headers = {"Range": rng} if rng else {}
        r = None
        for attempt in range(3):
            try:
                r = net.request("GET", self.tok_mgr.sign(url, force=(attempt > 0)), session=sess, headers=headers,
                                timeout=90, max_wait=180)
                break
            except requests.HTTPError as e:
                # 403 = the SAS token ran out mid-read: ask for a new one and try again
                if getattr(e.response, "status_code", None) != 403 or attempt == 2:
                    raise
        with self.lock:
            self.bytes_by_key[key] = self.bytes_by_key.get(key, 0) + len(r.content)
            self.reqs_by_key[key] = self.reqs_by_key.get(key, 0) + 1
        return r

    def register(self, key: str, upstream_url: str) -> str:
        self.url_map[key] = upstream_url
        self.bytes_by_key.setdefault(key, 0)
        self.reqs_by_key.setdefault(key, 0)
        return f"http://127.0.0.1:{self.port}/{key}"

    def start(self):
        self.thread.start()

    def stop(self):
        self.server.shutdown()
        self.server.server_close()


def parse_geolocation_grid(prod_xml_path: Path):
    tree = ET.parse(str(prod_xml_path))
    n_lines = int(tree.findtext(".//imageAnnotation/imageInformation/numberOfLines"))
    n_samples = int(tree.findtext(".//imageAnnotation/imageInformation/numberOfSamples"))
    pts = []
    for pt in tree.findall(".//geolocationGrid/geolocationGridPointList/geolocationGridPoint"):
        pts.append((
            int(pt.findtext("line")),
            int(pt.findtext("pixel")),
            float(pt.findtext("longitude")),
            float(pt.findtext("latitude")),
            float(pt.findtext("height")),
            float(pt.findtext("incidenceAngle")),
        ))
    lines = np.array(sorted({p[0] for p in pts}), dtype=np.float64)
    pixels = np.array(sorted({p[1] for p in pts}), dtype=np.float64)
    lidx = {int(v): i for i, v in enumerate(lines)}
    pidx = {int(v): i for i, v in enumerate(pixels)}
    nl, npix = len(lines), len(pixels)
    lon_grid = np.zeros((nl, npix), dtype=np.float64)
    lat_grid = np.zeros((nl, npix), dtype=np.float64)
    h_grid = np.zeros((nl, npix), dtype=np.float64)
    inc_grid = np.zeros((nl, npix), dtype=np.float64)
    for ln, px, lon, lat, h, inc in pts:
        i, j = lidx[ln], pidx[px]
        lon_grid[i, j] = lon
        lat_grid[i, j] = lat
        h_grid[i, j] = h
        inc_grid[i, j] = inc
    return n_lines, n_samples, lines, pixels, lon_grid, lat_grid, h_grid, inc_grid


def build_sigma0_lut_interp(cal_xml_path: Path) -> RegularGridInterpolator:
    tree = ET.parse(str(cal_xml_path))
    vecs = tree.findall(".//calibrationVectorList/calibrationVector")
    lines = []
    pixels_ref = None
    vals = []
    for v in vecs:
        ln = float(v.findtext("line"))
        px = np.fromstring(v.findtext("pixel"), sep=" ", dtype=np.float64)
        s0 = np.fromstring(v.findtext("sigmaNought"), sep=" ", dtype=np.float64)
        if pixels_ref is None:
            pixels_ref = px
        elif len(px) != len(pixels_ref) or not np.allclose(px, pixels_ref):
            s0 = np.interp(pixels_ref, px, s0)
        lines.append(ln)
        vals.append(s0)
    return RegularGridInterpolator(
        (np.array(lines, dtype=np.float64), pixels_ref),
        np.vstack(vals),
        bounds_error=False,
        fill_value=None,
    )


def build_noise_interps(noise_xml_path: Path):
    tree = ET.parse(str(noise_xml_path))
    r_vecs = tree.findall(".//noiseRangeVectorList/noiseRangeVector")
    r_lines, r_vals = [], []
    r_px_ref = None
    for v in r_vecs:
        ln = float(v.findtext("line"))
        px = np.fromstring(v.findtext("pixel"), sep=" ", dtype=np.float64)
        nr = np.fromstring(v.findtext("noiseRangeLut"), sep=" ", dtype=np.float64)
        if r_px_ref is None:
            r_px_ref = px
        elif len(px) != len(r_px_ref) or not np.allclose(px, r_px_ref):
            nr = np.interp(r_px_ref, px, nr)
        r_lines.append(ln)
        r_vals.append(nr)
    range_interp = RegularGridInterpolator(
        (np.array(r_lines, dtype=np.float64), r_px_ref),
        np.vstack(r_vals),
        bounds_error=False,
        fill_value=None,
    )
    az_strips = []
    for av in tree.findall(".//noiseAzimuthVectorList/noiseAzimuthVector"):
        r0 = int(av.findtext("firstRangeSample"))
        r1 = int(av.findtext("lastRangeSample"))
        l0 = int(av.findtext("firstAzimuthLine"))
        l1 = int(av.findtext("lastAzimuthLine"))
        lns = np.fromstring(av.findtext("line"), sep=" ", dtype=np.float64)
        naz = np.fromstring(av.findtext("noiseAzimuthLut"), sep=" ", dtype=np.float64)
        az_strips.append((l0, l1, r0, r1, lns, naz))
    return range_interp, az_strips


def eval_lut_chunk(interp: RegularGridInterpolator, r0: int, r1: int, c0: int, c1: int, step: int = 8) -> np.ndarray:
    h = r1 - r0
    w = c1 - c0
    rs = np.unique(np.append(np.arange(r0, r1, step, dtype=np.float64), r1 - 1))
    cs = np.unique(np.append(np.arange(c0, c1, step, dtype=np.float64), c1 - 1))
    rr, cc = np.meshgrid(rs, cs, indexing="ij")
    coarse = interp(np.column_stack([rr.ravel(), cc.ravel()])).reshape(len(rs), len(cs))
    r_full = np.arange(r0, r1, dtype=np.float64)
    c_full = np.arange(c0, c1, dtype=np.float64)
    tmp = np.empty((h, len(cs)), dtype=np.float32)
    for j in range(len(cs)):
        tmp[:, j] = np.interp(r_full, rs, coarse[:, j])
    out = np.empty((h, w), dtype=np.float32)
    idx = np.clip(np.searchsorted(cs, c_full, side="right") - 1, 0, len(cs) - 2)
    denom = np.maximum(cs[idx + 1] - cs[idx], 1e-9)
    alpha = ((c_full - cs[idx]) / denom).astype(np.float32)[None, :]
    out[:] = tmp[:, idx] * (1.0 - alpha) + tmp[:, idx + 1] * alpha
    return out


def eval_noise_az(az_strips, r0: int, r1: int, c0: int, c1: int) -> np.ndarray:
    h = r1 - r0
    w = c1 - c0
    out = np.ones((h, w), dtype=np.float32)
    r_full = np.arange(r0, r1, dtype=np.float64)
    for l0, l1, s0, s1, lns, naz in az_strips:
        oc0 = max(c0, s0)
        oc1 = min(c1, s1 + 1)
        if oc0 >= oc1:
            continue
        or0 = max(r0, l0)
        or1 = min(r1, l1 + 1)
        if or0 >= or1:
            continue
        az_vec = np.interp(r_full[or0 - r0 : or1 - r0], lns, naz).astype(np.float32)[:, None]
        out[or0 - r0 : or1 - r0, oc0 - c0 : oc1 - c0] = az_vec
    return out


def build_sea_grid_200m(core_tif: Path, proc_bbox: tuple[float, float, float, float], grid_epsg: str):
    to_utm = Transformer.from_crs("EPSG:4326", grid_epsg, always_xy=True)
    with rasterio.open(core_tif) as src:
        f_agg = max(1, int(round(200.0 / abs(src.transform.a))))   # aggregate to ~200 m cells
        ch = src.height // f_agg
        cw = src.width // f_agg
        full = src.read(1)
        coarse = full[: ch * f_agg, : cw * f_agg].reshape(ch, f_agg, cw, f_agg).min(axis=(1, 3))
        del full
        tr = Affine(src.transform.a * f_agg, 0.0, src.transform.c, 0.0, src.transform.e * f_agg, src.transform.f)
    proc_utm = transform_geom(shapely.segmentize(box(*proc_bbox), 0.02), to_utm)
    in_proc = rasterize([(proc_utm, 1)], out_shape=(ch, cw), transform=tr, fill=0, dtype=np.uint8, all_touched=True)
    sea_200m = (coarse == 0) & (in_proc == 1)
    return sea_200m, tr, ch, cw


def compute_sea_blocks_fast(
    width: int,
    height: int,
    bh: int,
    bw: int,
    grid_lines: np.ndarray,
    grid_pix: np.ndarray,
    lon_grid: np.ndarray,
    lat_grid: np.ndarray,
    sea_200m: np.ndarray,
    sea_tr: Affine,
    to_utm: Transformer,
) -> np.ndarray:
    ilon = RegularGridInterpolator((grid_lines, grid_pix), lon_grid, bounds_error=False, fill_value=None)
    ilat = RegularGridInterpolator((grid_lines, grid_pix), lat_grid, bounds_error=False, fill_value=None)
    n_by = (height + bh - 1) // bh
    n_bx = (width + bw - 1) // bw
    ch, cw = sea_200m.shape

    pts_rc = []
    for by in range(n_by):
        r0 = by * bh
        r1 = min(height - 1, (by + 1) * bh - 1)
        rm = 0.5 * (r0 + r1)
        for bx in range(n_bx):
            c0 = bx * bw
            c1 = min(width - 1, (bx + 1) * bw - 1)
            cm = 0.5 * (c0 + c1)
            pts_rc.extend([(r0, c0), (r0, c1), (r1, c1), (r1, c0), (rm, cm)])
    arr_rc = np.array(pts_rc, dtype=np.float64)
    xs, ys = to_utm.transform(ilon(arr_rc), ilat(arr_rc))
    xs = xs.reshape(n_by, n_bx, 5)
    ys = ys.reshape(n_by, n_bx, 5)

    mask = np.zeros((n_by, n_bx), dtype=bool)
    for by in range(n_by):
        for bx in range(n_bx):
            x0, x1 = float(xs[by, bx].min()), float(xs[by, bx].max())
            y0, y1 = float(ys[by, bx].min()), float(ys[by, bx].max())
            col0 = int(math.floor((x0 - sea_tr.c) / sea_tr.a)) - 1
            col1 = int(math.ceil((x1 - sea_tr.c) / sea_tr.a)) + 1
            row0 = int(math.floor((y1 - sea_tr.f) / sea_tr.e)) - 1
            row1 = int(math.ceil((y0 - sea_tr.f) / sea_tr.e)) + 1
            if col1 <= 0 or col0 >= cw or row1 <= 0 or row0 >= ch:
                continue
            if np.any(sea_200m[max(0, row0):min(ch, row1), max(0, col0):min(cw, col1)]):
                mask[by, bx] = True
    return mask


def read_and_calibrate_sea_crop(
    vurl: str,
    block_mask: np.ndarray,
    bh: int,
    bw: int,
    cal_interp: RegularGridInterpolator,
    noise_range_interp: RegularGridInterpolator,
    noise_az_strips,
):
    by_idx, bx_idx = np.where(block_mask)
    min_by, max_by = int(by_idx.min()), int(by_idx.max())
    min_bx, max_bx = int(bx_idx.min()), int(bx_idx.max())

    runs = []
    with rasterio.Env(
        CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tiff,.tif",
        GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
        GDAL_HTTP_MERGE_CONSECUTIVE_RANGES="YES",
        VSI_CACHE="TRUE",
        VSI_CACHE_SIZE="40000000",
    ):
        with rasterio.open(vurl) as src:
            img_w, img_h = src.width, src.height
            c_off = min_bx * bw
            r_off = min_by * bh
            c_end = min(img_w, (max_bx + 1) * bw)
            r_end = min(img_h, (max_by + 1) * bh)
            crop_h = r_end - r_off
            crop_w = c_end - c_off

            for by in range(min_by, max_by + 1):
                bx = min_bx
                while bx <= max_bx:
                    if not block_mask[by, bx]:
                        bx += 1
                        continue
                    bx0 = bx
                    while bx <= max_bx and block_mask[by, bx]:
                        bx += 1
                    runs.append((by, bx0, bx - 1))

    out = np.full((crop_h, crop_w), np.nan, dtype=np.float32)

    def _worker(run_slice):
        with rasterio.Env(
            CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tiff,.tif",
            GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
            GDAL_HTTP_MERGE_CONSECUTIVE_RANGES="YES",
            VSI_CACHE="FALSE",
        ):
            with rasterio.open(vurl) as src:
                for by, bx0, bx1 in run_slice:
                    wr0 = by * bh
                    wr1 = min(src.height, (by + 1) * bh)
                    wc0 = bx0 * bw
                    wc1 = min(src.width, (bx1 + 1) * bw)
                    win = Window(wc0, wr0, wc1 - wc0, wr1 - wr0)
                    dn = src.read(1, window=win).astype(np.float32)
                    valid = dn > 0
                    if not np.any(valid):
                        continue
                    lut = eval_lut_chunk(cal_interp, wr0, wr1, wc0, wc1, step=8)
                    nr = eval_lut_chunk(noise_range_interp, wr0, wr1, wc0, wc1, step=8)
                    na = eval_noise_az(noise_az_strips, wr0, wr1, wc0, wc1)
                    lut2 = np.maximum(lut * lut, 1e-12)
                    s0_raw = (dn * dn) / lut2
                    noise_s0 = (nr * na) / lut2
                    s0 = np.where(valid, np.maximum(s0_raw - noise_s0, 1e-6), np.nan).astype(np.float32)
                    out[wr0 - r_off : wr1 - r_off, wc0 - c_off : wc1 - c_off] = s0

    n_workers = min(int(os.environ.get("DCM_READ_WORKERS", "4") or 4), max(1, len(runs)))  # 2 on 7 GB runners
    buckets = [runs[i::n_workers] for i in range(n_workers)]
    with concurrent.futures.ThreadPoolExecutor(max_workers=n_workers) as pool:
        for fut in [pool.submit(_worker, b) for b in buckets if b]:
            fut.result()

    return out, r_off, c_off, len(runs)


def geoid_height(lon, lat) -> np.ndarray:
    """EGM96 geoid undulation (m above the WGS84 ellipsoid), bilinear in the lattice of static/geoid_egm96.json."""
    g = json.loads(static_path("geoid").read_text())
    v = np.asarray(g["undulation_m"], dtype=np.float64)
    fi = np.clip((np.asarray(lat, float) - g["lat0"]) / g["step"], 0, g["nlat"] - 1.000001)
    fj = np.clip((np.asarray(lon, float) - g["lon0"]) / g["step"], 0, g["nlon"] - 1.000001)
    i0 = np.floor(fi).astype(int); j0 = np.floor(fj).astype(int); di = fi - i0; dj = fj - j0
    return (v[i0, j0] * (1 - di) * (1 - dj) + v[i0, j0 + 1] * (1 - di) * dj
            + v[i0 + 1, j0] * di * (1 - dj) + v[i0 + 1, j0 + 1] * di * dj)


def build_geoid_corrected_gcps(
    r_off: int,
    c_off: int,
    grid_lines: np.ndarray,
    grid_pix: np.ndarray,
    lon_grid: np.ndarray,
    lat_grid: np.ndarray,
    h_grid: np.ndarray,
    inc_grid: np.ndarray,
    dst_crs: str,
) -> list[GroundControlPoint]:
    """Tie points moved to where a sea-level scatterer of that image cell lies.

    The annotation gives each tie point at its terrain height (0 m on the ellipsoid over open
    sea, tens of metres on land). The sea surface sits on the geoid, about 35 m above the
    ellipsoid off Dakhla, so each point is shifted along ground range by
    (geoid - tie-point height) / tan(incidence).
    """
    to_utm = Transformer.from_crs("EPSG:4326", dst_crs, always_xy=True)
    es, ns = to_utm.transform(lon_grid, lat_grid)
    geoid_h = geoid_height(lon_grid, lat_grid)
    gcps = []
    for i, ln in enumerate(grid_lines):
        de_row = es[i, -1] - es[i, 0]
        dn_row = ns[i, -1] - ns[i, 0]
        norm = math.hypot(de_row, dn_row)
        ur_e, ur_n = de_row / norm, dn_row / norm
        for j, px in enumerate(grid_pix):
            dh = float(geoid_h[i, j] - h_grid[i, j])
            tan_inc = math.tan(math.radians(float(inc_grid[i, j])))
            dr = dh / max(tan_inc, 1e-6)
            e = float(es[i, j]) + dr * ur_e
            n = float(ns[i, j]) + dr * ur_n
            gcps.append(GroundControlPoint(row=float(ln - r_off), col=float(px - c_off), x=e, y=n, z=0.0))
    return gcps


def geocode_single_band_into(
    crop: np.ndarray,
    gcps: list[GroundControlPoint],
    dst_buf: np.ndarray,
    dst_transform: Affine,
    dst_crs: str,
) -> None:
    h, w = crop.shape
    dst_buf.fill(np.nan)
    if LOWMEM_DIR is not None:
        # Low-memory mode (GitHub runners): stage the crop on disk instead of an in-RAM GTiff copy.
        # Same GDAL warp (GCP_TPS, average), so the result is identical.
        tmp = Path(LOWMEM_DIR) / "_geocode_src.tif"
        with rasterio.open(tmp, "w", driver="GTiff", height=h, width=w, count=1, dtype="float32", nodata=np.nan,
                           tiled=True, blockxsize=512, blockysize=512) as ds:
            ds.write(crop, 1)
            ds.gcps = (gcps, dst_crs)
        with rasterio.open(tmp) as ds:
            reproject(source=rasterio.band(ds, 1), destination=dst_buf, dst_transform=dst_transform, dst_crs=dst_crs,
                      src_nodata=np.nan, dst_nodata=np.nan, resampling=Resampling.average,
                      SRC_METHOD="GCP_TPS", NUM_THREADS="ALL_CPUS")
        tmp.unlink(missing_ok=True)
        return
    with MemoryFile() as mem:
        with mem.open(driver="GTiff", height=h, width=w, count=1, dtype="float32", nodata=np.nan) as ds:
            ds.write(crop, 1)
            ds.gcps = (gcps, dst_crs)
            reproject(
                source=rasterio.band(ds, 1),
                destination=dst_buf,
                dst_transform=dst_transform,
                dst_crs=dst_crs,
                src_nodata=np.nan,
                dst_nodata=np.nan,
                resampling=Resampling.average,
                SRC_METHOD="GCP_TPS",
                NUM_THREADS="ALL_CPUS",
            )


def merge_into_mosaic(mosaic: np.ndarray, dst_buf: np.ndarray, rows: int = 1024) -> None:
    """Average where both are valid, else take the new value (row chunks keep temporaries small)."""
    for r0 in range(0, mosaic.shape[0], rows):
        _merge_chunk(mosaic[r0:r0 + rows], dst_buf[r0:r0 + rows])


def _merge_chunk(mosaic: np.ndarray, dst_buf: np.ndarray) -> None:
    fin_new = np.isfinite(dst_buf)
    if not np.any(fin_new):
        return
    fin_old = np.isfinite(mosaic)
    both = fin_old & fin_new
    only_new = (~fin_old) & fin_new
    mosaic[both] = 0.5 * (mosaic[both] + dst_buf[both])
    mosaic[only_new] = dst_buf[only_new]


ANNOTATION_KEYS = (("product", "vv"), ("calibration", "vv"), ("noise", "vv"),
                   ("product", "vh"), ("calibration", "vh"), ("noise", "vh"))


class SkipPass(RuntimeError):
    """The pass holds too little sea inside the study box to be worth processing."""


def _fetch_annotations(feat: dict, meta_dir: Path, tok: pc.TokenManager) -> int:
    """Download the six annotation XMLs of one slice (kept on disk for the slick stage). Returns bytes."""
    pid = feat["id"]
    total = 0
    for pol in ("vv", "vh"):
        urls = pc.annotation_urls(feat, pol)
        for kind in ("product", "calibration", "noise"):
            out_xml = meta_dir / f"{pid}__schema-{kind}-{pol}.xml"
            if not out_xml.exists() or out_xml.stat().st_size < 500:
                resp = None
                for attempt in range(3):
                    try:
                        resp = net.request("GET", tok.sign(urls[kind], force=(attempt > 0)), timeout=60, max_wait=180)
                        break
                    except requests.HTTPError as e:
                        if getattr(e.response, "status_code", None) != 403 or attempt == 2:
                            raise
                out_xml.write_bytes(resp.content)
            total += out_xml.stat().st_size
    return total


def platform_heading(meta_dir: Path) -> float | None:
    """Mean platform heading (degrees clockwise from north) from the product annotations."""
    hs = []
    for f in sorted(meta_dir.glob("*__schema-product-vv.xml")):
        v = ET.parse(str(f)).findtext(".//platformHeading")
        if v is not None:
            hs.append(float(v))
    if not hs:
        return None
    return float(np.degrees(np.angle(np.mean(np.exp(1j * np.radians(hs))))) % 360.0)


def read_pass(d: dict, features: list[dict] | None = None) -> dict:
    """Read, calibrate and geocode one pass. Writes <work>/processed/<pid>_sea_sigma0.tif and returns the report."""
    global LOWMEM_DIR
    pass_id = d["pass_id"]
    P = _paths().ensure()
    cfg = study_area()
    proc_bbox = tuple(cfg["processing_bbox"])
    dst_crs = cfg["crs"]
    res_m = resolution_m(pass_id)
    core_tif = static_path("landmask_core", res_m)
    t_start = time.time()
    print(f"[read] {pass_id}: {res_m:.0f} m grid, box={proc_bbox}", flush=True)

    to_utm = Transformer.from_crs("EPSG:4326", dst_crs, always_xy=True)
    sea_200m, sea_tr, sea_h, sea_w = build_sea_grid_200m(core_tif, proc_bbox, dst_crs)
    cell_km2 = (abs(sea_tr.a) / 1000.0) ** 2
    min_cells = max(1, int(round(float(cfg.get("min_sea_km2_per_slice", 5.0)) / cell_km2)))

    cand = features if features is not None else discovery.pass_features(pass_id)
    if not cand:
        raise RuntimeError(f"no catalogue slices found for {pass_id}")
    proc_geom_4326 = box(*proc_bbox)
    feats = []
    covered = np.zeros((sea_h, sea_w), dtype=bool)
    for f in sorted({f["id"]: f for f in cand}.values(), key=lambda f: f["id"]):
        g_utm = transform_geom(shape(f["geometry"]).intersection(proc_geom_4326), to_utm)
        if g_utm.is_empty:
            continue
        sl_r = rasterize([(g_utm, 1)], out_shape=(sea_h, sea_w), transform=sea_tr, fill=0, dtype=np.uint8, all_touched=True) == 1
        new_cells = int((sl_r & sea_200m & (~covered)).sum())
        if new_cells >= min_cells:
            feats.append(f)
            covered |= (sl_r & sea_200m)
            print(f"  keeping slice {f['id']} (adds ~{new_cells * cell_km2:.0f} km2 of sea)", flush=True)
        else:
            print(f"  skipping slice {f['id']} (no additional sea inside the box)", flush=True)
    if not feats:
        raise SkipPass(f"no sea-contributing slices for {pass_id}")
    footprint_sea_km2 = float(covered.sum()) * cell_km2
    if footprint_sea_km2 < float(cfg.get("min_sea_km2_per_pass", 0.0)):
        raise SkipPass(f"{pass_id} covers only {footprint_sea_km2:.0f} km2 of sea in the box")

    dst_w, dst_h, dst_transform = grid(res_m)
    tok = pc.TokenManager()
    meta_dir = P.meta_dir(pass_id)
    meta_dir.mkdir(parents=True, exist_ok=True)
    proxy = RangeCountingProxy(tok)
    proxy.start()

    if os.environ.get("DCM_LOWMEM", "1") != "0":
        # Disk-backed working grids keep the float32 mosaics in the page cache instead of anonymous RAM.
        LOWMEM_DIR = str(P.processed / f"_tmp_{pass_id}")
        Path(LOWMEM_DIR).mkdir(parents=True, exist_ok=True)

        def _grid(name):
            a = np.memmap(Path(LOWMEM_DIR) / f"{name}.f32", dtype=np.float32, mode="w+", shape=(dst_h, dst_w))
            for r0 in range(0, dst_h, 2048):
                a[r0:r0 + 2048] = np.nan
            return a
        mosaic_vv, mosaic_vh, dst_buf = _grid("vv"), _grid("vh"), _grid("buf")
    else:
        LOWMEM_DIR = None
        mosaic_vv = np.full((dst_h, dst_w), np.nan, dtype=np.float32)
        mosaic_vh = np.full((dst_h, dst_w), np.nan, dtype=np.float32)
        dst_buf = np.full((dst_h, dst_w), np.nan, dtype=np.float32)

    slice_reports = []
    xml_bytes_total = 0
    full_tiff_bytes_total = 0
    inc_min, inc_max = 90.0, 0.0
    try:
        for feat in feats:
            pid = feat["id"]
            t_sl = time.time()
            sl_xml_bytes = _fetch_annotations(feat, meta_dir, tok)
            xml_bytes_total += sl_xml_bytes
            n_lines, n_samples, grid_lines, grid_pix, lon_grid, lat_grid, h_grid, inc_grid = parse_geolocation_grid(
                meta_dir / f"{pid}__schema-product-vv.xml")
            inc_min = min(inc_min, float(inc_grid.min())); inc_max = max(inc_max, float(inc_grid.max()))
            cal_vv = build_sigma0_lut_interp(meta_dir / f"{pid}__schema-calibration-vv.xml")
            cal_vh = build_sigma0_lut_interp(meta_dir / f"{pid}__schema-calibration-vh.xml")
            nr_vv, na_vv = build_noise_interps(meta_dir / f"{pid}__schema-noise-vv.xml")
            nr_vh, na_vh = build_noise_interps(meta_dir / f"{pid}__schema-noise-vh.xml")

            vv_href, vh_href = feat["assets"]["vv"]["href"], feat["assets"]["vh"]["href"]
            vv_url = proxy.register(f"{pid}_vv.tiff", vv_href)
            vh_url = proxy.register(f"{pid}_vh.tiff", vh_href)
            with rasterio.Env(CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tiff,.tif", GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"):
                with rasterio.open(vv_url) as s_vv:
                    bh, bw = s_vv.block_shapes[0]
                    w, h = s_vv.width, s_vv.height
                with rasterio.open(vh_url) as s_vh:
                    assert s_vh.width == w and s_vh.height == h
            full_vv = proxy.size_cache.get(vv_href, 0)
            full_vh = proxy.size_cache.get(vh_href, 0)
            full_tiff_bytes_total += full_vv + full_vh

            block_mask = compute_sea_blocks_fast(w, h, bh, bw, grid_lines, grid_pix, lon_grid, lat_grid, sea_200m, sea_tr, to_utm)
            n_sea, n_tot = int(block_mask.sum()), int(block_mask.size)
            print(f"  slice {pid}: {n_sea}/{n_tot} blocks ({100 * n_sea / n_tot:.1f}%) hold sea in the box", flush=True)
            if n_sea == 0:
                continue

            t_rd = time.time()
            vv_crop, r_off, c_off, n_runs = read_and_calibrate_sea_crop(vv_url, block_mask, bh, bw, cal_vv, nr_vv, na_vv)
            dt_rd = time.time() - t_rd
            # Geocode VV before reading VH, so only one polarisation crop is in memory at a time.
            t_geo = time.time()
            gcps = build_geoid_corrected_gcps(r_off, c_off, grid_lines, grid_pix, lon_grid, lat_grid, h_grid, inc_grid, dst_crs)
            geocode_single_band_into(vv_crop, gcps, dst_buf, dst_transform, dst_crs)
            del vv_crop
            merge_into_mosaic(mosaic_vv, dst_buf)
            gc.collect()
            dt_geo = time.time() - t_geo
            t_rd = time.time()
            vh_crop, r_off2, c_off2, _ = read_and_calibrate_sea_crop(vh_url, block_mask, bh, bw, cal_vh, nr_vh, na_vh)
            assert r_off == r_off2 and c_off == c_off2
            dt_rd += time.time() - t_rd
            t_geo = time.time()
            geocode_single_band_into(vh_crop, gcps, dst_buf, dst_transform, dst_crs)
            del vh_crop
            merge_into_mosaic(mosaic_vh, dst_buf)
            gc.collect()
            dt_geo += time.time() - t_geo
            rx_vv = proxy.bytes_by_key[f"{pid}_vv.tiff"]
            rx_vh = proxy.bytes_by_key[f"{pid}_vh.tiff"]
            print(f"    read+calibrate {dt_rd:.0f}s ({n_runs} runs, VV {rx_vv / 1e6:.0f}/{full_vv / 1e6:.0f} MB, "
                  f"VH {rx_vh / 1e6:.0f}/{full_vh / 1e6:.0f} MB), geocode {dt_geo:.0f}s", flush=True)
            slice_reports.append({
                "product_id": pid, "blocks_sea": n_sea, "blocks_total": n_tot, "runs": n_runs,
                "full_vv_bytes": full_vv, "full_vh_bytes": full_vh, "rx_vv_bytes": rx_vv, "rx_vh_bytes": rx_vh,
                "xml_bytes": sl_xml_bytes, "read_cal_sec": round(dt_rd, 1), "geocode_sec": round(dt_geo, 1),
                "total_slice_sec": round(time.time() - t_sl, 1),
            })
    finally:
        proxy.stop()
    del dst_buf
    gc.collect()
    if not slice_reports:
        raise RuntimeError(f"{pass_id}: no slice had sea blocks inside the box")

    with rasterio.open(core_tif) as msrc:
        assert (msrc.width, msrc.height) == (dst_w, dst_h), "land mask and study grid differ"
        land_core_mask = msrc.read(1) == 1
    proc_utm = transform_geom(shapely.segmentize(proc_geom_4326, 0.02), to_utm)
    outside_proc = ~rasterize([(proc_utm, 1)], out_shape=(dst_h, dst_w), transform=dst_transform, fill=0,
                              dtype=np.uint8, all_touched=True).astype(bool)
    for r0 in range(0, dst_h, 1024):
        bad = land_core_mask[r0:r0 + 1024] | outside_proc[r0:r0 + 1024]
        mosaic_vv[r0:r0 + 1024][bad] = np.nan
        mosaic_vh[r0:r0 + 1024][bad] = np.nan
    del land_core_mask, outside_proc

    out_cog = P.sigma0_tif(pass_id)
    tmp_cog = out_cog.with_suffix(".tif.part")
    tmp_cog.unlink(missing_ok=True)
    profile = {"driver": "GTiff", "height": dst_h, "width": dst_w, "count": 2, "dtype": "float32", "crs": dst_crs,
               "transform": dst_transform, "nodata": np.nan, "tiled": True, "blockxsize": 512, "blockysize": 512,
               "compress": "ZSTD", "predictor": 2, "BIGTIFF": "IF_SAFER"}
    with rasterio.open(tmp_cog, "w", **profile) as dst:
        dst.write(mosaic_vv, 1)
        dst.write(mosaic_vh, 2)
        dst.set_band_description(1, "VV_sigma0_linear")
        dst.set_band_description(2, "VH_sigma0_linear")
        dst.update_tags(PRODUCT=PRODUCT, PASS_ID=pass_id, STUDY_NAME=cfg["study_name"],
                        CALIBRATION="sigma0-ellipsoid_noise-removed_geoid-EGM96", CREATED_UTC=utc_now_iso())
    tmp_cog.replace(out_cog)

    # statistics on a subsample of the valid sea pixels
    sv, n_pos = [], 0
    for r0 in range(0, dst_h, 1024):
        blk = np.asarray(mosaic_vv[r0:r0 + 1024])
        pos = blk[np.isfinite(blk) & (blk > 0)]
        sv.append(pos[::16]); n_pos += pos.size
    if n_pos == 0:
        raise RuntimeError(f"{pass_id}: the mosaic holds no valid sea pixel")
    sea_db = 10.0 * np.log10(np.concatenate(sv))
    p2, p50, p99 = [round(float(x), 2) for x in np.percentile(sea_db, [2, 50, 99])]
    rx_tiff_total = sum(s["rx_vv_bytes"] + s["rx_vh_bytes"] for s in slice_reports)
    report = {
        "pass_id": pass_id, "study_name": cfg["study_name"], "mode": d.get("mode"), "platform": d.get("platform"),
        "relative_orbit": d.get("orbit"), "orbit_direction": d.get("direction"),
        "finished_utc": utc_now_iso(), "elapsed_sec": round(time.time() - t_start, 1),
        "output": out_cog.name, "output_bytes": out_cog.stat().st_size,
        "heading_deg": platform_heading(meta_dir),
        "incidence_deg": [round(inc_min, 2), round(inc_max, 2)],
        "grid": {"crs": dst_crs, "resolution_m": res_m, "width": dst_w, "height": dst_h,
                 "transform": list(dst_transform)[:6], "sea_valid_px": int(n_pos),
                 "sea_area_km2": round(n_pos * (res_m * res_m) / 1e6, 1), "sea_vv_db_p2_p50_p99": [p2, p50, p99]},
        "transfer": {"full_tiff_bytes": full_tiff_bytes_total, "rx_tiff_bytes": rx_tiff_total, "xml_bytes": xml_bytes_total,
                     "saved_pct": round(100.0 * (1.0 - (rx_tiff_total + xml_bytes_total) / max(full_tiff_bytes_total, 1)), 1),
                     "slices": slice_reports},
        "geoid": "EGM96 lattice",
    }
    if LOWMEM_DIR is not None:
        del mosaic_vv, mosaic_vh
        shutil.rmtree(LOWMEM_DIR, ignore_errors=True)
        LOWMEM_DIR = None
    (P.logs / f"read_report_{pass_id}.json").write_text(json.dumps(report, indent=1), encoding="utf-8")
    print(f"[read] {pass_id}: {report['grid']['sea_area_km2']} km2 of sea, VV p2/p50/p99 = {p2}/{p50}/{p99} dB, "
          f"{(rx_tiff_total + xml_bytes_total) / 1e6:.0f} MB transferred, {report['elapsed_sec']:.0f}s", flush=True)
    return report
