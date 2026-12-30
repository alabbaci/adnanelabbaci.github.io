# SPDX-License-Identifier: MIT
"""Shared paths and readers for the Dakhla data scripts.

Overture layers are read with dakhla-watch/pipeline/common.py (same repository). Downloads are
kept in urban-observatory/source/.cache, which is not committed.
Needs: geopandas, shapely, rasterio, numpy, scipy, h5py, s3fs, requests, pillow
"""
import json, os, sys
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[2]
CACHE = SOURCE / ".cache"
CACHE.mkdir(exist_ok=True)
os.environ.setdefault("DAKHLA_CACHE", str(CACHE / "overture"))
os.environ.setdefault("OVERTURE_RELEASE", "2026-12-16.0")
sys.path.insert(0, str(SOURCE.parents[1] / "dakhla-watch" / "pipeline"))
from common import read_overture  # noqa: E402

SPATIAL = SOURCE / "city_workspaces" / "dakhla" / "spatial"
BBOX = (-16.06, 23.56, -15.74, 23.97)
UTM = 32628
PERIODS = ["2020", "2021", "2022", "2023", "2024"]


def overture(theme, kind, cols):
    return read_overture(theme, kind, ["id", *cols, "geometry"], BBOX).to_crs(UTM)


def commune():
    """The municipality of Dakhla: Overture's land polygon of the locality (from OpenStreetMap)."""
    a = overture("divisions", "division_area", ["names", "subtype", "class"])
    a = a[a["subtype"] == "locality"]
    a = a.assign(km2=a.area / 1e6).sort_values("km2")
    hit = a[(a.km2 > 50) & (a.km2 < 65)]
    if len(hit) != 1:
        raise SystemExit(f"expected one commune polygon of about 57.6 km², found {len(hit)}")
    return hit.geometry.iloc[0]


def districts():
    import geopandas as gpd
    return gpd.read_file(SPATIAL / "boundaries" / "districts.geojson").to_crs(UTM)


def dump(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
