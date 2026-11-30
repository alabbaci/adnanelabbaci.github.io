"""Shared settings for the Dakhla twin pipeline."""
from __future__ import annotations

import math
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE = HERE / ".cache"
DATA = HERE.parent / "data"
REPO = HERE.parent.parent

OVERTURE_RELEASE = "2026-11-18.0"
S3_BUCKET = "overturemaps-us-west-2"

# (lon_min, lat_min, lon_max, lat_max): the tip of the Rio de Oro peninsula,
# from the Lassarga wetland in the south to the northern edge of the city.
BBOX = (-16.03, 23.60, -15.84, 23.80)

# Wider box used only for the coastline, so the horizon shows the mainland
# across the bay instead of a straight cut.
CONTEXT_BBOX = (-16.30, 23.40, -15.60, 24.00)

# Scene origin (a point in the middle of the built-up area). Scene coordinates
# are metres east (x) and north (y) of it on a local tangent plane; over the
# 20 km of the scene the error against UTM 28N stays below a metre.
ORIGIN = (-15.9450, 23.7050)  # lon, lat
_lat = math.radians(ORIGIN[1])
M_PER_DEG_LAT = 111_132.92 - 559.82 * math.cos(2 * _lat) + 1.175 * math.cos(4 * _lat)
M_PER_DEG_LON = 111_412.84 * math.cos(_lat) - 93.5 * math.cos(3 * _lat)

TIMEZONE = "Africa/El_Aaiun"


def to_xy(lon: float, lat: float) -> tuple[float, float]:
    return ((lon - ORIGIN[0]) * M_PER_DEG_LON, (lat - ORIGIN[1]) * M_PER_DEG_LAT)


def to_lonlat(x: float, y: float) -> tuple[float, float]:
    return (ORIGIN[0] + x / M_PER_DEG_LON, ORIGIN[1] + y / M_PER_DEG_LAT)
