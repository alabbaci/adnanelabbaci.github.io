"""Viewer files of one pass: radar overlay, footprint outline, wind grid, vessel chips.

  radar.webp        VV backscatter in dB, stretched to 8 bit, EPSG:3857, land transparent
  radar.json        bounds and stretch of the overlay
  footprint.geojson outline of the sea area the radar covered in this pass
  wind.json         model wind (u, v, speed, 6 h mean) and radar-derived speed on a 0.05 deg grid
  chips.webp        one small full-resolution radar crop per vessel detection (sprite sheet)

Adapted from maritime_monitor/v2/web_radar.py (Masoud Banafsheh, MIT). The land cut uses the
NaN land of the mosaic instead of mask polygons, and the vessel chips are new.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine
from PIL import Image
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import shapes
from rasterio.warp import reproject
from rasterio.windows import Window
from shapely.geometry import mapping, shape
from shapely.ops import transform as shp_transform, unary_union

from .settings import FALLBACK_SRC, crs, mode_of, pipeline_cfg

WIND_CELL_DEG = 0.05
TO_3857 = Transformer.from_crs(4326, 3857, always_xy=True)
TO_WGS = Transformer.from_crs(crs(), 4326, always_xy=True)
TO_UTM = Transformer.from_crs(4326, crs(), always_xy=True)
FROM_3857 = Transformer.from_crs(3857, 4326, always_xy=True)
CREDIT = "Contains modified Copernicus Sentinel data"


def valid_window(tif: Path, coarse: int = 16) -> tuple[Window, tuple[float, float, float, float]]:
    """Window of the valid sea pixels (padded) and its WGS84 bounds (west, south, east, north)."""
    with rasterio.open(tif) as ds:
        w, h = ds.width, ds.height
        arr = ds.read(1, out_shape=(h // coarse, w // coarse), resampling=Resampling.average)
        m = np.isfinite(arr) & (arr > 0)
        rows, cols = np.where(m)
        if len(rows) == 0:
            raise RuntimeError(f"no valid sea pixels in {tif.name}")
        c0, c1 = max(0, (cols.min() - 1) * coarse), min(w, (cols.max() + 2) * coarse)
        r0, r1 = max(0, (rows.min() - 1) * coarse), min(h, (rows.max() + 2) * coarse)
        win = Window(c0, r0, c1 - c0, r1 - r0)
        tr = ds.transform
        xs = np.linspace(tr.c + c0 * tr.a, tr.c + c1 * tr.a, 25); ys = np.linspace(tr.f + r0 * tr.e, tr.f + r1 * tr.e, 25)
        ex = np.concatenate([xs, xs, np.full(25, xs[0]), np.full(25, xs[-1])])
        ey = np.concatenate([np.full(25, ys[0]), np.full(25, ys[-1]), ys, ys])
        lon, lat = TO_WGS.transform(ex, ey)
        return win, (float(lon.min()), float(lat.min()), float(lon.max()), float(lat.max()))


def dest_3857(west, south, east, north, max_px):
    x0, y0 = TO_3857.transform(west, south)
    x1, y1 = TO_3857.transform(east, north)
    wm, hm = x1 - x0, y1 - y0
    w, h = (max_px, max(1, int(round(max_px * hm / wm)))) if wm >= hm else (max(1, int(round(max_px * wm / hm))), max_px)
    return Affine(wm / w, 0, x0, 0, -hm / h, y1), w, h, (x0, y0, x1, y1)


def outline_from_alpha(alpha, tr):
    """Simplified WGS84 outline of the opaque radar pixels."""
    f = max(1, alpha.shape[1] // 512)
    small = alpha[::f, ::f] > 0
    trs = tr * Affine.scale(f)
    polys = [shape(g) for g, v in shapes(small.astype(np.uint8), mask=small, transform=trs) if v == 1]
    polys = [p for p in polys if p.area > (4 * trs.a) ** 2]
    if not polys:
        return None
    u = unary_union(polys).simplify(2 * trs.a, preserve_topology=True)
    return shp_transform(lambda x, y, z=None: FROM_3857.transform(x, y), u)


def build_radar(pid: str, tif: Path, dest: Path) -> dict:
    cfg = pipeline_cfg()["web"]
    dest.mkdir(parents=True, exist_ok=True)
    win, (west, south, east, north) = valid_window(tif)
    dst_tr, dw, dh, b3857 = dest_3857(west, south, east, north, int(cfg["radar_max_px"][mode_of(pid)]))
    with rasterio.open(tif) as ds:
        src_res = abs(ds.transform.a)
        # read at about half the overlay pixel size (block average, which also calms speckle)
        factor = max(1, int(dst_tr.a * np.cos(np.radians((south + north) / 2)) / src_res / 2))
        oh, ow = max(1, int(win.height) // factor), max(1, int(win.width) // factor)
        vv = ds.read(1, window=win, out_shape=(oh, ow), resampling=Resampling.average)
        src_tr = rasterio.windows.transform(win, ds.transform) * Affine.scale(win.width / ow, win.height / oh)
        src_crs = ds.crs
    vv = np.where(np.isfinite(vv) & (vv > 0), vv, np.nan).astype(np.float32)
    dst = np.full((dh, dw), np.nan, np.float32)
    reproject(source=vv, destination=dst, src_transform=src_tr, src_crs=src_crs, dst_transform=dst_tr, dst_crs="EPSG:3857",
              resampling=Resampling.average, src_nodata=np.nan, dst_nodata=np.nan)
    del vv
    sea = np.isfinite(dst) & (dst > 0)
    if not sea.any():
        raise RuntimeError(f"{pid}: no sea pixels in overlay window")
    db = np.full(dst.shape, np.nan, np.float32)
    db[sea] = 10.0 * np.log10(np.maximum(dst[sea], 1e-12))
    p2, p998 = (float(x) for x in np.nanpercentile(db[sea], [2, 99.8]))
    lo, hi = p2, max(p998, p2 + 1.0)
    gray = np.zeros(dst.shape, np.uint8); alpha = np.zeros(dst.shape, np.uint8)
    gray[sea] = np.round(255 * np.clip((db[sea] - lo) / (hi - lo), 0, 1)).astype(np.uint8)
    alpha[sea] = 255
    webp = dest / "radar.webp"
    Image.fromarray(np.dstack([gray, gray, gray, alpha]), "RGBA").save(webp, format="WEBP", quality=int(cfg["radar_webp_quality"]),
                                                                    method=6, exact=False)
    outline = outline_from_alpha(alpha, dst_tr)
    if outline is not None and not outline.is_empty:
        (dest / "footprint.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": [
            {"type": "Feature", "properties": {"pass_id": pid, "kind": "radar_footprint"},
             "geometry": mapping(shapely_round(outline))}]}, separators=(",", ":")))
    meta = {"pass_id": pid, "crs": "EPSG:3857", "width": dw, "height": dh,
            "bounds": {"west": round(west, 5), "south": round(south, 5), "east": round(east, 5), "north": round(north, 5)},
            "pixel_m": round(dst_tr.a * float(np.cos(np.radians((south + north) / 2))), 1),
            "stretch_db": [round(lo, 2), round(hi, 2)], "source": "Sentinel-1 VV sigma0", "bytes": webp.stat().st_size,
            "sea_fraction": round(float((alpha > 0).mean()), 4), "credit": CREDIT}
    (dest / "radar.json").write_text(json.dumps(meta, indent=1))
    return meta


def shapely_round(g, nd: int = 4):
    return shp_transform(lambda x, y, z=None: (round(x, nd), round(y, nd)), g)


def build_wind(pid: str, npz_path: Path, dest: Path, bounds: dict, wind_detail: str | None = None) -> dict:
    """Compact WGS84 wind grid over the overlay bounds, sampled from the 400 m layers."""
    dest.mkdir(parents=True, exist_ok=True)
    west, south, east, north = bounds["west"], bounds["south"], bounds["east"], bounds["north"]
    nx = max(8, int(round((east - west) / WIND_CELL_DEG))); ny = max(8, int(round((north - south) / WIND_CELL_DEG)))
    z = np.load(npz_path)
    T = np.asarray(z["T400"]).astype(float).ravel()[:6]
    a, c, e, f = T[0], T[2], T[4], T[5]
    model_src = str(np.asarray(z["model_src"]).item())
    radar_only = model_src.startswith(FALLBACK_SRC)
    lon = west + (np.arange(nx) + 0.5) * (east - west) / nx
    lat = north - (np.arange(ny) + 0.5) * (north - south) / ny
    LON, LAT = np.meshgrid(lon, lat)
    X, Y = TO_UTM.transform(LON, LAT)
    ic = np.floor((X - c) / a).astype(int); ir = np.floor((Y - f) / e).astype(int)
    H, W = z["proxy45"].shape
    inside = (ir >= 0) & (ir < H) & (ic >= 0) & (ic < W)
    irc, icc = np.clip(ir, 0, H - 1), np.clip(ic, 0, W - 1)
    valid = z["valid400"][irc, icc] & inside

    def grid(arr, nd=2):
        v = np.where(valid, arr[irc, icc], np.nan)
        return [[None if not np.isfinite(x) else round(float(x), nd) for x in row] for row in v]

    radar = z["proxy45"] if radar_only else z["cmod_era5dir"]
    out = {"pass_id": pid, "t_mid_utc": str(np.asarray(z["t_mid_utc"]).item()), "model_src": model_src, "wind_detail": wind_detail,
           "units": "m/s",
           "convention": "u eastward, v northward; the meteorological from-direction is atan2(-u, -v) clockwise from north",
           "grid": {"west": west, "south": south, "east": east, "north": north, "nx": nx, "ny": ny,
                    "u": None if radar_only else grid(z["era5_u"]), "v": None if radar_only else grid(z["era5_v"]),
                    "speed": None if radar_only else grid(z["era5_speed"]),
                    "mean6h": None if radar_only else grid(z["era5_mean6h"]),
                    "radar_speed": grid(radar, 1)},
           "credit": "Model wind: Open-Meteo (ECMWF IFS / ERA5). Radar wind: CMOD5.n on Sentinel-1 VV."}
    if radar_only:
        out["note"] = "No model wind could be fetched for this pass yet. Only the radar-derived wind speed is shown; the pass is processed again later."
    (dest / "wind.json").write_text(json.dumps(out, separators=(",", ":")))
    return out


def build_chips(tif: Path, vessels_fc: dict, dest: Path) -> dict | None:
    """Sprite sheet of full-resolution VV crops around each detection; sets properties.chip (index)."""
    cfg = pipeline_cfg()["web"]
    feats = vessels_fc.get("features") or []
    px = int(cfg["chip_px"]); half = px // 2
    feats_c = feats[: int(cfg["max_chips"])]
    if not feats_c:
        return None
    cols = min(16, len(feats_c)); rows = int(np.ceil(len(feats_c) / cols))
    sheet = np.zeros((rows * px, cols * px), np.uint8)
    with rasterio.open(tif) as ds:
        res = abs(ds.transform.a)
        for k, f in enumerate(feats_c):
            p = f["properties"]
            col = int((p["x_utm"] - ds.transform.c) / res); row = int((ds.transform.f - p["y_utm"]) / res)
            a = ds.read(1, window=Window(col - half, row - half, px, px), boundless=True, fill_value=np.nan)
            db = 10 * np.log10(np.where(np.isfinite(a) & (a > 0), a, np.nan))
            lo = float(p["bg_vv_db"]) - 5.0; hi = max(lo + 12.0, min(float(p["peak_vv_db"]), lo + 32.0))
            g = np.where(np.isfinite(db), 16 + 239 * np.clip((db - lo) / (hi - lo), 0, 1), 0)
            r, c = divmod(k, cols)
            sheet[r * px:(r + 1) * px, c * px:(c + 1) * px] = np.round(g).astype(np.uint8)
            p["chip"] = k
    Image.fromarray(sheet, "L").save(dest / "chips.webp", format="WEBP", quality=80, method=6)
    meta = {"file": "chips.webp", "px": px, "cols": cols, "rows": rows, "m_per_px": res, "n": len(feats_c)}
    vessels_fc.setdefault("properties", {})["chips"] = meta
    return meta
