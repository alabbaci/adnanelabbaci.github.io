"""Hourly reanalysis read straight from Open-Meteo's public archive on AWS.

s3://openmeteo holds ERA5-Land (0.1 degree: temperature, dew point) and ERA5
(0.25 degree: wind, precipitation) as .om files that can be read by byte range,
so a tile-day costs a few kilobytes and needs neither an API key nor the CDS.
Open-Meteo does not carry ERA5-Land wind or precipitation; those two come from ERA5.
"""
from __future__ import annotations

import re
import threading
from datetime import datetime, timedelta

import numpy as np
from omfiles import OmFileReader
from scipy.spatial import cKDTree

import common as K
import config as C

BASE = "https://openmeteo.s3.amazonaws.com/"
CHUNK_HOURS = 504
EPOCH = datetime(1970, 1, 1)
SOURCES = {                       # variable -> (model folder, grid step in degrees)
    "temperature_2m": ("copernicus_era5_land", 0.1),
    "dew_point_2m": ("copernicus_era5_land", 0.1),
    "wind_u_component_10m": ("copernicus_era5", 0.25),
    "wind_v_component_10m": ("copernicus_era5", 0.25),
    "precipitation": ("copernicus_era5", 0.25),
}


class RangeFS:
    """Just enough of a file system for omfiles: ranged reads over HTTPS."""

    def size(self, path):
        r = K.SESSION.head(BASE + path, timeout=60)
        r.raise_for_status()
        return int(r.headers["Content-Length"])

    def cat_file(self, path, start=None, end=None, **kw):
        def get():
            r = K.SESSION.get(BASE + path, headers={"Range": f"bytes={start}-{end - 1}"}, timeout=120)
            r.raise_for_status()
            return r.content
        return K.retry(get)


_fs = RangeFS()
_lock = threading.Lock()
_readers: dict[str, OmFileReader] = {}
_read_locks: dict[str, threading.Lock] = {}
_years: dict[str, set] = {}


def year_files(folder):
    """Years stored as one file each; later data sits in 504-hour chunk files."""
    with _lock:
        if folder not in _years:
            r = K.SESSION.get(BASE, params={"list-type": "2", "prefix": f"data/{folder}/", "max-keys": "1000"}, timeout=60)
            r.raise_for_status()
            _years[folder] = {int(y) for y in re.findall(r"year_(\d{4})\.om", r.text)}
        return _years[folder]


def reader(path):
    with _lock:
        lock = _read_locks.setdefault(path, threading.Lock())
    with lock:                                   # one reader per file, one read at a time on it
        if path not in _readers:
            _readers[path] = K.retry(lambda: OmFileReader.from_fsspec(_fs, path))
        return _readers[path], lock


def read_hours(var, lat0, lat1, lon0, lon1, start: datetime, hours: int):
    """Values on [lat0..lat1] x [lon0..lon1] (grid indices) for `hours` hours from `start`."""
    folder, _ = SOURCES[var]
    out = np.full((lat1 - lat0 + 1, lon1 - lon0 + 1, hours), np.nan, dtype=np.float32)
    k = 0
    while k < hours:
        t = start + timedelta(hours=k)
        if t.year in year_files(f"{folder}/{var}"):
            path = f"data/{folder}/{var}/year_{t.year}.om"
            first = datetime(t.year, 1, 1)
            length = int((datetime(t.year + 1, 1, 1) - first).total_seconds() // 3600)
        else:
            n = int((t - EPOCH).total_seconds() // 3600) // CHUNK_HOURS
            path = f"data/{folder}/{var}/chunk_{n}.om"
            first, length = EPOCH + timedelta(hours=n * CHUNK_HOURS), CHUNK_HOURS
        i = int((t - first).total_seconds() // 3600)
        m = min(hours - k, length - i)
        r, lock = reader(path)
        with lock:
            out[:, :, k:k + m] = r[lat0:lat1 + 1, lon0:lon1 + 1, i:i + m]
        k += m
    return out


def nodes(step, lon_min, lat_min, lon_max, lat_max):
    la0, la1 = int(np.floor((lat_min + 90) / step)), int(np.ceil((lat_max + 90) / step))
    lo0, lo1 = int(np.floor((lon_min + 180) / step)), int(np.ceil((lon_max + 180) / step))
    lats = np.arange(la0, la1 + 1) * step - 90
    lons = np.arange(lo0, lo1 + 1) * step - 180
    return la0, la1, lo0, lo1, lats, lons


def to_pixels(values, lats, lons, lon, lat):
    """Nearest node with a value for every pixel (as DailyWildfireCAN does with ERA5-Land)."""
    glon, glat = np.meshgrid(lons, lats)
    ok = np.isfinite(values)
    if not ok.any():
        return np.full(lon.shape, np.nan, dtype=np.float32)
    k = np.cos(np.radians(lat.mean()))
    _, j = cKDTree(np.c_[glon[ok] * k, glat[ok]]).query(np.c_[lon.ravel() * k, lat.ravel()])
    return values[ok][j].reshape(lon.shape).astype(np.float32)


def fields(col, row, day: str):
    """The six weather grids of a tile-day.

    tmax   maximum 2 m temperature of the UTC day (deg C)
    rh     relative humidity at 12:00 UTC (%), from temperature and dew point
    ws     10 m wind speed at 12:00 UTC (km/h);  u10, v10 its parts along grid east and grid north
    prec   precipitation over the 24 hours ending 12:00 UTC (mm)
    """
    yy, xx = np.mgrid[0:C.GRID, 0:C.GRID]
    lon, lat = K.TO_DEG.transform(col * C.TILE_M + (xx + 0.5) * C.PIXEL, (row + 1) * C.TILE_M - (yy + 0.5) * C.PIXEL)
    box = (lon.min(), lat.min(), lon.max(), lat.max())
    d0 = datetime.fromisoformat(day)
    start = d0 - timedelta(days=1)                 # 48 hours: the day before and the day itself
    noon = 24 + C.NOON_UTC
    raw, grid = {}, {}
    for var, (_, step) in SOURCES.items():
        la0, la1, lo0, lo1, lats, lons = nodes(step, *box)
        raw[var] = read_hours(var, la0, la1, lo0, lo1, start, 48)
        grid[var] = (lats, lons)
    t, td = raw["temperature_2m"], raw["dew_point_2m"]
    tn, tdn = t[:, :, noon], td[:, :, noon]
    rh = 100 * ((112 - 0.1 * tn + tdn) / (112 + 0.9 * tn)) ** 8
    u, v = raw["wind_u_component_10m"][:, :, noon] * 3.6, raw["wind_v_component_10m"][:, :, noon] * 3.6
    rain = np.nansum(raw["precipitation"][:, :, noon - 23:noon + 1], axis=2)
    # express the wind along the grid axes: grid north is not true north away from the central meridian
    xc, yc = (col + 0.5) * C.TILE_M, (row + 0.5) * C.TILE_M
    lo, la = K.TO_DEG.transform(xc, yc)
    ex, ey = np.subtract(K.TO_M.transform(lo + 0.01, la), (xc, yc))
    nx, ny = np.subtract(K.TO_M.transform(lo, la + 0.01), (xc, yc))
    ex, ey, nx, ny = ex / np.hypot(ex, ey), ey / np.hypot(ex, ey), nx / np.hypot(nx, ny), ny / np.hypot(nx, ny)
    u, v = u * ex + v * nx, u * ey + v * ny
    px = lambda a, var: to_pixels(a, *grid[var], lon, lat)
    return {"tmax": px(np.nanmax(t[:, :, 24:48], axis=2), "temperature_2m"),
            "rh": np.clip(px(rh, "temperature_2m"), 0, 100),
            "ws": px(np.hypot(u, v), "wind_u_component_10m"),
            "prec": px(rain, "precipitation"),
            "u10": px(u, "wind_u_component_10m"), "v10": px(v, "wind_v_component_10m")}
