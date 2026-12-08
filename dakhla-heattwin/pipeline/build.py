#!/usr/bin/env python3
"""
build.py - HeatTwin3D for Dakhla

Builds the 3D thermal-energy twin of the city of Dakhla from open data and
writes it as OGC 3D Tiles 1.1 (glTF 2.0 + EXT_mesh_features +
EXT_structural_metadata) with the "auditable" metadata profile of the
upstream project: every feature carries `source`, `confidence` and
`data_gap`.

    dakhla-heattwin/data/buildings/   DakhlaBuilding    LoD1 blocks with the thermal model
    dakhla-heattwin/data/solar/       RoofSolarField    collectors and PV rows on each roof
    dakhla-heattwin/data/streets/     StreetSegment     streets with their linear thermal density
    dakhla-heattwin/data/coast/       CoastZone         100 m littoral strip and salt-spray band
    dakhla-heattwin/data/sources/     ThermalSite       power station and industrial zones
    dakhla-heattwin/data/summary.json totals, classes, colour breaks, scenario per year, parameters
    dakhla-heattwin/data/basemap.json land, land use, airport and labels for the drawn basemap
    dakhla-heattwin/schema/dakhla_heattwin.schema.json

The GLB and 3D Tiles writers, the local ENU frame and the prism mesher are the
`heattwin3d` package (Apache-2.0, reza-geospatial/heattwin3d), used here as a
library. What is new is the Dakhla adapter: Overture Maps instead of
CityGML/ALKIS, and a hot-climate thermal model (hot water, cooling, rooftop
solar) instead of space heating, heat networks and borehole fields.

Inputs (all public, anonymous): Overture Maps GeoParquet on AWS S3 and the
ERA5 reanalysis through the Open-Meteo historical weather API.

    pip install -r requirements.txt
    python build.py            # downloads are cached in pipeline/.cache
"""

from __future__ import annotations

import datetime as dt
import json
import math
import os
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import pyarrow.compute as pc
import pyarrow.dataset as ds
import requests
import s3fs
import shapely
from shapely.geometry import LineString, MultiPolygon, Polygon, box
from shapely.ops import substring
from shapely.strtree import STRtree

import heattwin3d
from heattwin3d.geo import LocalFrame, enu_to_gltf
from heattwin3d.glb import accessor_array, build_glb_multi, read_glb, read_property_table
from heattwin3d.heat3d import Mesh
from heattwin3d.mesh import MeshBuilder

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = ROOT / "data"
CACHE = Path(os.environ.get("HEATTWIN_CACHE", HERE / ".cache"))
P = json.loads((HERE / "params.json").read_text(encoding="utf-8"))
RELEASE = os.environ.get("OVERTURE_RELEASE", P["area"]["overture_release"])
S3_ROOT = f"overturemaps-us-west-2/release/{RELEASE}"
UTM = P["area"]["metric_crs"]
WINDOW = tuple(P["area"]["window_lonlat"])
REGION = tuple(P["area"]["region_lonlat"])
OVERTURE_SRC = f"Overture Maps {RELEASE}"
NEVER = 9999  # equip year of a roof that is not reached by 2045

log = lambda *a: print(*a, flush=True)


# ------------------------------------------------------------------ inputs

def _s3():
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    cfg = {"proxies": {"https": proxy, "http": proxy}} if proxy else {}
    return s3fs.S3FileSystem(anon=True, config_kwargs=cfg, client_kwargs={"region_name": "us-west-2"})


def read_overture(theme: str, type_: str, columns: list[str], bbox=WINDOW) -> gpd.GeoDataFrame:
    """Bbox-filtered read of one Overture type, cached as GeoParquet."""
    CACHE.mkdir(parents=True, exist_ok=True)
    key = f"{RELEASE}_{theme}_{type_}_" + "_".join(f"{v:.3f}" for v in bbox)
    path = CACHE / (key + ".parquet")
    if path.exists():
        gdf = gpd.read_parquet(path)
        if set(columns) <= set(gdf.columns):
            return gdf[columns]
    xmin, ymin, xmax, ymax = bbox
    flt = ((pc.field("bbox", "xmin") < xmax) & (pc.field("bbox", "xmax") > xmin)
           & (pc.field("bbox", "ymin") < ymax) & (pc.field("bbox", "ymax") > ymin))
    dataset = ds.dataset(f"{S3_ROOT}/theme={theme}/type={type_}/", filesystem=_s3(), format="parquet")
    df = dataset.to_table(filter=flt, columns=columns).to_pandas()
    gdf = gpd.GeoDataFrame(df, geometry=shapely.from_wkb(df.pop("geometry")), crs="EPSG:4326")
    log(f"  {theme}/{type_}: {len(gdf)} rows")
    gdf.to_parquet(path)
    return gdf[columns]


LATIN = re.compile(r"[A-Za-zÀ-ɏ0-9][A-Za-zÀ-ɏ0-9'’.\-/ ]*")


def primary(names) -> str:
    """Primary name in Latin script (names here often append Arabic)."""
    if not isinstance(names, dict):
        return ""
    common = names.get("common")
    common = dict(list(common)) if common is not None and len(common) else {}
    for cand in (names.get("primary"), common.get("fr"), common.get("en"), common.get("es")):
        parts = [m.strip(" -") for m in LATIN.findall(cand or "")]
        parts = [x for x in parts if len(x) > 1 and re.search(r"[A-Za-zÀ-ɏ]", x)]
        if parts:
            return " ".join(parts)
    return ""


def fetch_climate() -> dict:
    """Ten years of hourly ERA5 temperature and irradiance; degree days and tilted-plane sums."""
    c, sr = P["climate"], P["solar_roof"]
    y0, y1 = c["years"]
    CACHE.mkdir(parents=True, exist_ok=True)

    def get(tilt: float) -> pd.DataFrame:
        path = CACHE / f"era5_{c['model']}_{c['latitude']}_{c['longitude']}_{y0}_{y1}_tilt{tilt:g}.json"
        if not path.exists():
            url = ("https://archive-api.open-meteo.com/v1/archive"
                   f"?latitude={c['latitude']}&longitude={c['longitude']}&start_date={y0}-01-01&end_date={y1}-12-31"
                   f"&timezone=GMT&models={c['model']}&tilt={tilt:g}&azimuth=0"
                   "&hourly=temperature_2m,shortwave_radiation,global_tilted_irradiance")
            r = requests.get(url, timeout=300)
            r.raise_for_status()
            path.write_text(r.text, encoding="utf-8")
        d = json.loads(path.read_text(encoding="utf-8"))
        h = pd.DataFrame(d["hourly"])
        h["time"] = pd.to_datetime(h["time"])
        h.attrs["cell"] = {"lat": d["latitude"], "lon": d["longitude"]}
        return h.set_index("time")

    hc, hp = get(sr["collector_tilt_deg"]), get(sr["pv_tilt_deg"])
    n = y1 - y0 + 1
    t = hc["temperature_2m"]
    day = t.resample("D").agg(["max", "min", "mean"])
    cdd_d = (day["mean"] - c["cooling_base_c"]).clip(lower=0)
    hdd_d = (c["heating_base_c"] - day["mean"]).clip(lower=0)
    m = lambda s, f: [round(float(v), 1) for v in getattr(s.groupby(s.index.month), f)()]
    return {
        "source": c["source"], "model": c["model"], "years": [y0, y1], "cell": hc.attrs["cell"],
        "t_mean_c": round(float(t.mean()), 2),
        "cdd": round(float(cdd_d.sum() / n), 1), "cooling_base_c": c["cooling_base_c"],
        "hdd": round(float(hdd_d.sum() / n), 1), "heating_base_c": c["heating_base_c"],
        "hours_above_26c": round(float((t > 26).sum() / n)),
        "hours_above_30c": round(float((t > 30).sum() / n)),
        "ghi_kwh_m2_a": round(float(hc["shortwave_radiation"].sum() / n / 1000), 0),
        "gti_collector_kwh_m2_a": round(float(hc["global_tilted_irradiance"].sum() / n / 1000), 0),
        "gti_pv_kwh_m2_a": round(float(hp["global_tilted_irradiance"].sum() / n / 1000), 0),
        "monthly": {
            "tmax_c": m(day["max"], "mean"), "tmin_c": m(day["min"], "mean"),
            "cdd": [round(float(v) / n, 1) for v in cdd_d.groupby(cdd_d.index.month).sum()],
            "gti_collector_kwh_m2": [round(float(v) / n / 1000, 1) for v in
                                     hc["global_tilted_irradiance"].groupby(hc.index.month).sum()],
        },
    }


# ------------------------------------------------------------------ schema (Auditable 3D Tiles profile)

def _s(desc, required=True):
    p = {"type": "STRING", "required": required, "description": desc}
    if not required:
        p.update(noData="", default="")
    return p


def _n(ctype, desc, nodata=None):
    p = {"type": "SCALAR", "componentType": ctype, "required": nodata is None, "description": desc}
    if nodata is not None:
        p["noData"] = nodata
    return p


def _e(enum, desc):
    return {"type": "ENUM", "enumType": enum, "required": True, "description": desc}


def _b(desc):
    return {"type": "BOOLEAN", "required": True, "description": desc}


def _enum(names, desc):
    return {"valueType": "UINT8", "description": desc, "values": [{"name": n, "value": i} for i, n in enumerate(names)]}


FUNCTIONS = ["residential", "hotel", "health", "education", "worship", "commercial", "public", "industrial",
             "military", "ancillary", "unknown"]
AUDIT = {
    "source": _s("Where the feature and its numbers come from"),
    "confidence": _e("Confidence", "Confidence of the derived values"),
    "data_gap": _s("Missing inputs, defaults and assumptions, separated by '; '", required=False),
}
SCHEMA = {
    "id": "dakhla_heattwin",
    "name": "HeatTwin3D Dakhla - auditable thermal twin",
    "description": "Auditable 3D Tiles profile of HeatTwin3D (every class carries source, confidence, data_gap), "
                   "with the feature classes of the Dakhla build.",
    "version": "1.0.0",
    "enums": {
        "Confidence": _enum(["high", "medium", "low"], "Confidence of the derived values"),
        "FunctionGroup": _enum(FUNCTIONS, "Use of the building"),
        "FunctionSource": _enum(["osm_tag", "place_poi", "land_use", "assumed"], "Where the use comes from"),
        "HeightSource": _enum(["osm_height", "osm_floors", "assumed"], "Where the height comes from"),
        "SolarFit": _enum(["fits", "fits_partly", "too_small", "no_demand", "not_assessed"],
                          "Does the collector area for the hot-water demand fit on the roof?"),
        "SupplyPath": _enum(["solar_thermal", "central_solar", "solar_partial", "heat_pump_pv", "no_demand",
                             "not_assessed"], "Hot-water supply path of the transition scenario"),
        "CoastClass": _enum(["strip_100m", "marine_500m", "inland"], "Position relative to the coastline"),
        "DensityClass": _enum(["below", "watch", "candidate", "no_buildings"],
                              "Linear thermal density class of a street"),
        "SolarKind": _enum(["collector", "pv"], "Kind of roof field"),
        "SiteKind": _enum(["power_station", "industrial_zone"], "Kind of thermal site"),
    },
    "classes": {
        "DakhlaBuilding": {
            "name": "Building (LoD1)", "description": "Overture footprint extruded to its height, with the thermal model",
            "properties": {
                "building_id": _s("Overture GERS id"),
                "name": _s("Mapped name", required=False),
                "street": _s("Nearest named street", required=False),
                "lon": _n("FLOAT32", "Longitude of a point inside the footprint (degrees, WGS 84)"),
                "lat": _n("FLOAT32", "Latitude of a point inside the footprint (degrees, WGS 84)"),
                "function_group": _e("FunctionGroup", "Use of the building"),
                "function_source": _e("FunctionSource", "Where the use comes from"),
                "height_m": _n("FLOAT32", "Height above ground (m)"),
                "height_source": _e("HeightSource", "Where the height comes from"),
                "storeys": _n("UINT8", "Number of storeys"),
                "footprint_area_m2": _n("FLOAT32", "Footprint area (m2)"),
                "floor_area_m2": _n("FLOAT32", "Gross floor area = footprint x storeys (m2)"),
                "residents": _n("FLOAT32", "Residents, municipal population distributed by floor area (ASSUMPTION)"),
                "dhw_kwh_a": _n("FLOAT32", "Useful hot-water demand (kWh/a, ASSUMPTION model)"),
                "cooling_kwh_a": _n("FLOAT32", "Useful cooling need (kWh/a, ASSUMPTION model)"),
                "heating_kwh_a": _n("FLOAT32", "Useful heating need (kWh/a, ASSUMPTION model)"),
                "thermal_kwh_a": _n("FLOAT32", "Hot water + cooling + heating (kWh/a)"),
                "specific_thermal_kwh_m2a": _n("FLOAT32", "Thermal demand per m2 of floor area (kWh/m2a)"),
                "roof_slots": _n("UINT16", "Panel slots that fit on the roof after the edge setback"),
                "collector_need_m2": _n("FLOAT32", "Collector area for the target solar fraction (m2)"),
                "collector_m2": _n("FLOAT32", "Collector area placed on the roof (m2)"),
                "solar_heat_kwh_a": _n("FLOAT32", "Solar hot water delivered by the placed collectors (kWh/a)"),
                "solar_cover": _n("FLOAT32", "Share of the hot-water demand covered by the placed collectors (0-1)"),
                "solar_fit": _e("SolarFit", "Does the collector area fit on the roof?"),
                "pv_kwp": _n("FLOAT32", "PV placed on the rest of the available roof (kWp)"),
                "pv_kwh_a": _n("FLOAT32", "PV yield (kWh/a, no shading model)"),
                "taller_neighbour": _b("A neighbour at least 3 m taller stands within 15 m (possible shading)"),
                "supply_path": _e("SupplyPath", "Hot-water supply path of the transition scenario"),
                "equip_year": _n("UINT16", "Year the roof is equipped, target path (9999 = not by 2045)"),
                "equip_year_trend": _n("UINT16", "Year the roof is equipped, trend path (9999 = not by 2045)"),
                "coast_class": _e("CoastClass", "Position relative to the coastline"),
                "coast_distance_m": _n("FLOAT32", "Distance to the mapped coastline (m)"),
                **AUDIT,
            },
        },
        "RoofSolarField": {
            "name": "Roof solar field", "description": "Collector or PV rows placed on one roof",
            "properties": {
                "building_id": _s("Overture GERS id of the building"),
                "building_index": _n("UINT32", "Row of the building in the DakhlaBuilding table"),
                "kind": _e("SolarKind", "Solar water heating collectors or photovoltaics"),
                "slots": _n("UINT16", "Panel slots used"),
                "area_m2": _n("FLOAT32", "Collector or module area (m2)"),
                "kwp": _n("FLOAT32", "PV capacity (kWp), 0 for collectors"),
                "yield_kwh_a": _n("FLOAT32", "Solar heat or PV electricity (kWh/a)"),
                "equip_year": _n("UINT16", "Year equipped, target path (9999 = not by 2045)"),
                "equip_year_trend": _n("UINT16", "Year equipped, trend path (9999 = not by 2045)"),
                **AUDIT,
            },
        },
        "StreetSegment": {
            "name": "Street", "description": "Street piece with the thermal demand of the buildings along it",
            "properties": {
                "segment_id": _s("Overture GERS id of the segment and the piece number"),
                "name": _s("Street name", required=False),
                "road_class": _s("Overture road class"),
                "lon": _n("FLOAT32", "Longitude of the midpoint (degrees, WGS 84)"),
                "lat": _n("FLOAT32", "Latitude of the midpoint (degrees, WGS 84)"),
                "length_m": _n("FLOAT32", "Length of the piece (m)"),
                "buildings": _n("UINT16", "Buildings within the connection distance"),
                "thermal_mwh_a": _n("FLOAT32", "Thermal demand of those buildings attributed to the piece (MWh/a)"),
                "line_density_mwh_m_a": _n("FLOAT32", "Linear thermal density (MWh per metre and year)"),
                "density_class": _e("DensityClass", "Linear thermal density class"),
                **AUDIT,
            },
        },
        "CoastZone": {
            "name": "Coastal zone", "description": "Band along the mapped coastline",
            "properties": {
                "zone_id": _s("Zone id"),
                "coast_class": _e("CoastClass", "Band"),
                "area_ha": _n("FLOAT32", "Land area of the band inside the window (ha)"),
                "buildings": _n("UINT16", "Buildings standing in the band"),
                "legal_ref": _s("Legal basis", required=False),
                **AUDIT,
            },
        },
        "ThermalSite": {
            "name": "Thermal site", "description": "Site that rejects or needs heat or cold at scale; quantity unknown",
            "properties": {
                "site_id": _s("Overture GERS id"),
                "name": _s("Mapped name", required=False),
                "kind": _e("SiteKind", "Kind of site"),
                "area_ha": _n("FLOAT32", "Site area (ha)"),
                "heat_mwh_a": _n("FLOAT32", "Reported waste heat or process demand (MWh/a)", nodata=-1.0),
                **AUDIT,
            },
        },
    },
}


# ------------------------------------------------------------------ geometry and tileset helpers

def polys_of(g):
    if g is None or g.is_empty:
        return []
    if isinstance(g, Polygon):
        return [g]
    return [p for part in getattr(g, "geoms", []) for p in polys_of(part)]


def write_tileset(name: str, frame: LocalFrame, mesh, cls: str, records: list[dict], extras: dict,
                  alpha: float = 1.0, double_sided: bool = True) -> dict:
    """One single-leaf 3D Tiles 1.1 tileset: data/<name>/tileset.json + <name>.glb."""
    out = OUT / name
    out.mkdir(parents=True, exist_ok=True)
    enu, nrm, fid, idx = mesh.arrays()
    glb = build_glb_multi(enu_to_gltf(enu), enu_to_gltf(nrm), [(fid, 0, cls, len(records))], idx, SCHEMA,
                          [(cls, records)], base_color=(1.0, 1.0, 1.0, alpha), name=name, compact=True,
                          double_sided=double_sided)
    (out / f"{name}.glb").write_bytes(glb)
    lo, hi = enu.min(0) - 0.5, enu.max(0) + 0.5
    c, hh = (lo + hi) / 2, (hi - lo) / 2
    ts = {
        "asset": {"version": "1.1", "generator": f"HeatTwin3D {heattwin3d.__version__} (Dakhla adapter)",
                  "extras": extras},
        "geometricError": round(float(np.linalg.norm(hi - lo)), 1),
        "root": {"transform": frame.transform_matrix(),
                 "boundingVolume": {"box": [*map(float, c), float(hh[0]), 0, 0, 0, float(hh[1]), 0, 0, 0, float(hh[2])]},
                 "geometricError": 0.0, "refine": "ADD", "content": {"uri": f"{name}.glb"}},
    }
    (out / "tileset.json").write_text(json.dumps(ts, indent=1, ensure_ascii=False), encoding="utf-8")
    info = {"features": len(records), "bytes": len(glb), "vertices": int(len(enu)), "triangles": int(len(idx) // 3)}
    log(f"  {name}: {info['features']} features, {info['triangles']} triangles, {len(glb) / 1e6:.2f} MB")
    return info


def check_tileset(name: str) -> dict:
    """Read the GLB back: vertices inside the root box, property table row count and round trip."""
    ts = json.loads((OUT / name / "tileset.json").read_text(encoding="utf-8"))
    js, binary = read_glb((OUT / name / ts["root"]["content"]["uri"]).read_bytes())
    prim = js["meshes"][0]["primitives"][0]
    pos = accessor_array(js, binary, prim["attributes"]["POSITION"]).astype(float)
    enu = np.column_stack([pos[:, 0], -pos[:, 2], pos[:, 1]])  # glTF Y-up -> ENU
    b = np.array(ts["root"]["boundingVolume"]["box"])
    inside = bool(np.all(np.abs(enu - b[:3]) <= np.array([b[3], b[7], b[11]]) + 1e-3))
    fid = accessor_array(js, binary, prim["attributes"]["_FEATURE_ID_0"])
    table = js["extensions"]["EXT_structural_metadata"]["propertyTables"][0]
    rows = read_property_table(js, binary, 0, ["source"])
    return {"vertices_in_box": inside, "feature_ids_in_range": bool(fid.max() < table["count"]),
            "rows": table["count"], "source_roundtrip": len(rows["source"]) == table["count"]}


def ribbon(mesh: Mesh, frame: LocalFrame, line: LineString, width: float, h: float, fid: int):
    """Flat band along a line at height h (one quad per vertex pair, normals up)."""
    xy = np.asarray(line.coords)[:, :2]
    if len(xy) < 2:
        return
    d = np.diff(xy, axis=0)
    ln = np.hypot(d[:, 0], d[:, 1])
    keep = ln > 0.05
    if not keep.any():
        return
    a, b, d, ln = xy[:-1][keep], xy[1:][keep], d[keep], ln[keep]
    nx, ny = -d[:, 1] / ln * width / 2, d[:, 0] / ln * width / 2
    ext = d / ln[:, None] * min(width / 2, 1.5)  # overlap the joints
    a, b = a - ext, b + ext
    pts = np.stack([np.column_stack([a[:, 0] + nx, a[:, 1] + ny]), np.column_stack([a[:, 0] - nx, a[:, 1] - ny]),
                    np.column_stack([b[:, 0] - nx, b[:, 1] - ny]), np.column_stack([b[:, 0] + nx, b[:, 1] + ny])], axis=1)
    flat = pts.reshape(-1, 2)
    enu = frame.to_enu(flat[:, 0], flat[:, 1], np.full(len(flat), h))
    k = np.arange(len(a)) * 4
    tris = np.column_stack([k, k + 1, k + 2, k, k + 2, k + 3]).reshape(-1)
    mesh.add(enu, np.tile([0.0, 0.0, 1.0], (len(enu), 1)), tris, fid)


def slab(mesh: MeshBuilder, frame: LocalFrame, geom, base: float, top: float, fid: int):
    for p in polys_of(geom):
        if p.area > 1.0:
            mesh.add_prism(p, base, top, frame, fid)


def panel_rows(poly: Polygon, sr: dict, scale: float = 1.0):
    """Panel slots on a flat roof: a grid of slots inside the roof minus the edge setback.

    `scale` 0.5 lays out half-width slots (one collector instead of two) for roofs too narrow for a full slot.

    Returns the slots as (row, column, x, y) from north to south, west to east."""
    inner = poly.buffer(-sr["edge_setback_m"])
    if inner.is_empty:
        return []
    w, d = sr["slot_width_m"] * scale, sr["slot_depth_m"]
    minx, miny, maxx, maxy = inner.bounds
    xs = np.arange(minx + w / 2, maxx - w / 2 + 1e-6, sr["column_pitch_m"] * scale)
    ys = np.arange(maxy - d / 2, miny + d / 2 - 1e-6, -sr["row_pitch_m"])
    if not len(xs) or not len(ys):
        return []
    gx, gy = np.meshgrid(xs, ys)
    boxes = shapely.box(gx.ravel() - w / 2, gy.ravel() - d / 2, gx.ravel() + w / 2, gy.ravel() + d / 2)
    shapely.prepare(inner)
    ok = shapely.contains(inner, boxes).reshape(gx.shape)
    return [(r, c, float(gx[r, c]), float(gy[r, c])) for r in range(gx.shape[0]) for c in range(gx.shape[1]) if ok[r, c]]


def add_panels(mesh: Mesh, frame: LocalFrame, slots, roof_h: float, tilt_deg: float, sr: dict, fid: int,
               scale: float = 1.0):
    """Tilted quads facing south; neighbouring slots of a row are merged into one quad."""
    if not slots:
        return
    w, d = sr["slot_width_m"] * scale, sr["slot_depth_m"]
    rise = d * math.tan(math.radians(tilt_deg))
    nrm = np.array([0.0, -math.sin(math.radians(tilt_deg)), math.cos(math.radians(tilt_deg))])
    runs, cur = [], None
    for r, c, x, y in slots:
        if cur and cur[0] == r and c == cur[1] + 1:
            cur[1], cur[3] = c, x
        else:
            cur = [r, c, x, x, y]
            runs.append(cur)
    xs, ys, hs = [], [], []
    for _, _, x0, x1, y in runs:
        xa, xb = x0 - w / 2, x1 + w / 2
        xs += [xa, xb, xb, xa]
        ys += [y - d / 2, y - d / 2, y + d / 2, y + d / 2]
        hs += [roof_h + 0.35, roof_h + 0.35, roof_h + 0.35 + rise, roof_h + 0.35 + rise]
    enu = frame.to_enu(np.array(xs), np.array(ys), np.array(hs))
    k = np.arange(len(runs)) * 4
    tris = np.column_stack([k, k + 1, k + 2, k, k + 2, k + 3]).reshape(-1)
    mesh.add(enu, np.tile(nrm, (len(enu), 1)), tris, fid)


def stage_year(share: float, stages: list) -> int:
    """First year in which the path's cumulative share reaches `share` (linear between stages)."""
    for (y0, s0), (y1, s1) in zip(stages[:-1], stages[1:]):
        if share <= s1 + 1e-12 and s1 > s0:
            return int(min(y1, math.ceil(y0 + (share - s0) / (s1 - s0) * (y1 - y0) - 1e-9)))
    return NEVER


def interp(table: list, year: int) -> float:
    xs, ys = zip(*table)
    return float(np.interp(year, xs, ys))


def _tf(fn, geom):
    """Apply an (x, y) -> (x, y) function to every coordinate."""
    return shapely.transform(geom, lambda c: np.column_stack(fn(c[:, 0], c[:, 1])))


def rounded(coords, nd=5):
    return [[round(float(x), nd), round(float(y), nd)] for x, y in coords]


def rings_lonlat(geom, to_ll, simplify_m: float, min_area: float = 0.0, nd: int = 5):
    out = []
    for p in polys_of(geom.simplify(simplify_m)):
        if p.area < min_area:
            continue
        ll = _tf(to_ll, p)
        out.append([rounded(ll.exterior.coords, nd)] + [rounded(r.coords, nd) for r in ll.interiors])
    return out


# ------------------------------------------------------------------ build

def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    log(f"HeatTwin3D Dakhla - Overture {RELEASE}, heattwin3d {heattwin3d.__version__}")
    win_ll = box(*WINDOW)
    win = gpd.GeoSeries([win_ll], crs=4326).to_crs(UTM).iloc[0]
    from pyproj import Transformer
    to_ll = Transformer.from_crs(UTM, "EPSG:4326", always_xy=True).transform
    to_utm = Transformer.from_crs("EPSG:4326", UTM, always_xy=True).transform

    log("climate")
    clim = fetch_climate()
    log(f"  mean {clim['t_mean_c']} C, CDD{clim['cooling_base_c']:g} {clim['cdd']}, HDD{clim['heating_base_c']:g} "
        f"{clim['hdd']}, GHI {clim['ghi_kwh_m2_a']:g} kWh/m2a")

    log("overture")
    bld = read_overture("buildings", "building", ["id", "names", "subtype", "class", "height", "num_floors", "sources", "geometry"])
    seg = read_overture("transportation", "segment", ["id", "names", "subtype", "class", "geometry"])
    poi = read_overture("places", "place", ["id", "names", "basic_category", "confidence", "geometry"])
    use = read_overture("base", "land_use", ["id", "names", "subtype", "class", "geometry"])
    infra = read_overture("base", "infrastructure", ["id", "names", "subtype", "class", "geometry"])
    water = read_overture("base", "water", ["id", "names", "subtype", "class", "geometry"], REGION)

    # ---------------------------------------------------------------- land and sea
    sea_ll = shapely.unary_union(water[water["class"].isin(["ocean", "lagoon", "sea", "bay", "strait"])
                                       & water.geom_type.isin(["Polygon", "MultiPolygon"])].geometry.values)
    region = gpd.GeoSeries([box(*REGION)], crs=4326).to_crs(UTM).iloc[0]
    sea = gpd.GeoSeries([sea_ll], crs=4326).to_crs(UTM).iloc[0].buffer(0)
    land = region.difference(sea)
    win_pad = win.buffer(1500)
    sea_city = sea.intersection(win_pad)

    # ---------------------------------------------------------------- buildings
    log("buildings")
    b = bld[bld.geom_type.isin(["Polygon", "MultiPolygon"])].copy()
    b = b[b.geometry.representative_point().within(win_ll)].to_crs(UTM).reset_index(drop=True)
    b["geometry"] = b.geometry.buffer(0)
    b = b[~b.geometry.is_empty & (b.geometry.area > 4)].reset_index(drop=True)
    pb, sr, hw, sc = P["buildings"], P["solar_roof"], P["hot_water"], P["space_conditioning"]
    b["fp"] = b.geometry.area
    b["name"] = b["names"].apply(primary)
    b["dataset"] = b["sources"].apply(lambda s: s[0]["dataset"] if s is not None and len(s) else "unknown")

    floors = pd.to_numeric(b["num_floors"], errors="coerce")
    h_tag = pd.to_numeric(b["height"], errors="coerce")
    b["height_source"] = np.where(h_tag.notna(), "osm_height", np.where(floors.notna(), "osm_floors", "assumed"))
    b["storeys"] = np.where(floors.notna(), floors, np.where(h_tag.notna(), np.maximum(1, np.round(h_tag / pb["storey_height_m"])),
                                                              pb["default_storeys"])).astype(int).clip(1, 60)
    b["h"] = np.where(h_tag.notna(), h_tag, b["storeys"] * pb["storey_height_m"]).astype(float).round(1)

    # use of the building: OSM tag -> place inside the footprint -> land-use polygon -> assumed residential
    tag_map = {"residential": "residential", "hotel": "hotel", "school": "education", "education": "education",
               "hospital": "health", "medical": "health", "mosque": "worship", "church": "worship",
               "religious": "worship", "retail": "commercial", "commercial": "commercial", "industrial": "industrial",
               "public": "public", "civic": "public", "roof": "ancillary", "grandstand": "ancillary",
               "outbuilding": "ancillary", "entertainment": "commercial"}
    poi_map = {"hotel": "hotel", "resort": "hotel", "lodging": "hotel", "bed_and_breakfast": "hotel",
               "hospital": "health", "college_university": "education", "elementary_school": "education",
               "high_school": "education", "muslim_place_of_worship": "worship", "government_office": "public"}
    poi_rank = ["health", "hotel", "education", "worship", "public"]
    use_map = {"school": "education", "hospital": "health", "industrial": "industrial", "military": "military",
               "commercial": "commercial", "retail": "commercial", "religious": "worship", "residential": "residential"}
    fn = [tag_map.get(c) or tag_map.get(s) for c, s in zip(b["class"], b["subtype"])]
    fsrc = ["osm_tag" if f else None for f in fn]
    poi_u = poi[(poi["confidence"] >= pb["poi_min_confidence"]) & poi["basic_category"].isin(poi_map)].to_crs(UTM)
    use_u = use[use["class"].isin(use_map) & use.geom_type.isin(["Polygon", "MultiPolygon"])].to_crs(UTM)
    tree_b = STRtree(b.geometry.values)
    poi_hits = defaultdict(set)
    for pi, bi in zip(*tree_b.query(poi_u.geometry.values, predicate="within")):
        poi_hits[bi].add(poi_map[poi_u["basic_category"].iloc[pi]])
    use_tree = STRtree(use_u.geometry.values)
    cen = b.geometry.representative_point()
    use_hits = {}
    for bi, ui in zip(*use_tree.query(cen.values, predicate="within")):
        # the smallest polygon wins (a school inside a residential area)
        if bi not in use_hits or use_u.geometry.iloc[ui].area < use_u.geometry.iloc[use_hits[bi]].area:
            use_hits[bi] = ui
    for i in range(len(b)):
        if fn[i]:
            continue
        hits = poi_hits.get(i)
        if hits and b["fp"].iloc[i] <= pb["poi_function_max_footprint_m2"]:
            fn[i], fsrc[i] = next(g for g in poi_rank if g in hits), "place_poi"
        elif i in use_hits:
            fn[i], fsrc[i] = use_map[use_u["class"].iloc[use_hits[i]]], "land_use"
        else:
            fn[i], fsrc[i] = "residential", "assumed"
    b["fn"], b["fn_src"] = fn, fsrc
    b.loc[(b["fp"] < pb["ancillary_max_footprint_m2"]) & (b["fn_src"] != "osm_tag"), "fn"] = "ancillary"
    # very large footprints whose use nobody mapped (plants, depots, substations) are not treated as housing
    big = (b["fp"] >= pb["unknown_use_min_footprint_m2"]) & b["fn_src"].isin(["assumed", "land_use"]) & (b["fn"] == "residential")
    b.loc[big, "fn"] = "unknown"
    b["gfa"] = b["fp"] * b["storeys"]

    # thermal model (ASSUMPTION parameters; climate from ERA5)
    res = b["fn"] == "residential"
    pop = P["population"]["value"]
    b["residents"] = np.where(res, b["gfa"] / b.loc[res, "gfa"].sum() * pop, 0.0)
    m2_per_person = b.loc[res, "gfa"].sum() / pop
    dhw_pp = hw["litres_per_person_day"] * 365 * 1.163 * (hw["delivery_temperature_c"] - clim["t_mean_c"]) / 1000
    b["dhw"] = np.where(res, b["residents"] * dhw_pp, b["fn"].map(hw["tertiary_kwh_m2_a"]).fillna(0.0) * b["gfa"])
    loss = b["fn"].map(sc["loss_w_m2k"]).fillna(0.0)
    b["cool"] = clim["cdd"] * 24 / 1000 * loss * b["fn"].map(sc["cooled_share"]).fillna(0.0) * b["gfa"]
    b["heat"] = clim["hdd"] * 24 / 1000 * loss * b["fn"].map(sc["heated_share"]).fillna(0.0) * b["gfa"]
    b["thermal"] = b["dhw"] + b["cool"] + b["heat"]
    b["spec"] = np.where(b["gfa"] > 0, b["thermal"] / b["gfa"], 0.0)

    # coast
    b["coast_d"] = b.geometry.distance(sea_city) if not sea_city.is_empty else 1e6
    co = P["coast"]
    b["coast"] = np.where(b["coast_d"] <= co["strip_m"], "strip_100m",
                          np.where(b["coast_d"] <= co["marine_band_m"], "marine_500m", "inland"))

    # taller neighbour (possible shading, flagged only)
    taller = np.zeros(len(b), bool)
    hv = b["h"].values
    li, ri = tree_b.query(b.geometry.values, predicate="dwithin", distance=sr["taller_neighbour_radius_m"])
    np.logical_or.at(taller, li, hv[ri] - hv[li] >= sr["taller_neighbour_m"])
    b["taller"] = taller

    # ---------------------------------------------------------------- roofs: collectors and PV
    log("roofs")
    coll_yield = clim["gti_collector_kwh_m2_a"] * sr["collector_system_efficiency"]      # kWh per m2 collector
    pv_yield = clim["gti_pv_kwh_m2_a"] * sr["pv_performance_ratio"]                      # kWh per kWp
    slots_all, n_slots, n_coll, n_pv = [], np.zeros(len(b), int), np.zeros(len(b), int), np.zeros(len(b), int)
    scale = np.ones(len(b))  # 0.5 where only half-width slots fit (narrow or rotated roofs)
    need_m2 = np.where(b["dhw"] >= hw["min_demand_kwh_a"], b["dhw"] * sr["solar_fraction_target"] / coll_yield, 0.0)
    assessed = ~b["fn"].isin(["military", "industrial", "unknown"]).values
    for i, geom in enumerate(b.geometry.values):
        slots = [s for p in polys_of(geom) for s in panel_rows(p, sr)] if b["fn"].iloc[i] != "military" else []
        if not slots and b["fn"].iloc[i] != "military":
            slots = [s for p in polys_of(geom) for s in panel_rows(p, sr, 0.5)]
            scale[i] = 0.5
            inner = geom.buffer(-sr["edge_setback_m"])
            if not slots and inner.area >= sr["single_collector_min_roof_m2"]:
                c = inner.representative_point()   # one collector at the middle of a narrow or skewed roof
                slots = [(0, 0, float(c.x), float(c.y))]
        n_slots[i] = len(slots)
        avail = max(1, int(len(slots) * sr["available_share"])) if slots else 0
        want = int(math.ceil(need_m2[i] / (sr["collector_m2_per_slot"] * scale[i]))) if assessed[i] else 0
        n_coll[i] = min(want, avail)
        n_pv[i] = avail - n_coll[i]
        slots_all.append(slots[:avail])
    b["slots"] = n_slots
    b["coll_need"] = need_m2
    b["coll_m2"] = n_coll * sr["collector_m2_per_slot"] * scale
    b["solar_heat"] = np.minimum(b["coll_m2"] * coll_yield, b["dhw"] * 0.95)
    b["cover"] = np.where(b["dhw"] > 0, b["solar_heat"] / b["dhw"], 0.0)
    b["pv_kwp"] = n_pv * sr["pv_kwp_per_slot"] * scale
    b["pv_kwh"] = b["pv_kwp"] * pv_yield
    target_cover = sr["solar_fraction_target"]
    fit = np.where(~assessed, "not_assessed",
          np.where(need_m2 <= 0, "no_demand",
          np.where(b["cover"] >= target_cover - 0.02, "fits",
          np.where(b["cover"] >= target_cover * sr["partial_min_cover"], "fits_partly", "too_small"))))
    b["fit"] = fit
    b["path"] = np.where(fit == "not_assessed", "not_assessed",
                np.where(fit == "no_demand", "no_demand",
                np.where(fit == "too_small", "heat_pump_pv",
                np.where(fit == "fits_partly", "solar_partial",
                np.where((b["dhw"] >= sr["central_plant_min_kwh_a"]) & (b["fn"] != "residential"),
                         "central_solar", "solar_thermal")))))

    # ---------------------------------------------------------------- transition: equip year per 250 m cell
    log("transition")
    tr = P["transition"]
    cx, cy = cen.x.values, cen.y.values
    cell = list(zip(np.floor(cx / tr["grid_cell_m"]).astype(int), np.floor(cy / tr["grid_cell_m"]).astype(int)))
    b["cell"] = cell
    in_prog = (n_coll + n_pv) > 0
    by_cell = b[in_prog].groupby("cell")["solar_heat"].sum().sort_values(ascending=False)
    total_sh = float(by_cell.sum())
    cum = by_cell.cumsum() / total_sh
    # cells without any solar heat (PV-only roofs) come last
    for name in ("target", "trend"):
        stages = tr["paths"][name]["stages"]
        yr = {c: stage_year(float(s), stages) for c, s in cum.items()}
        col = "year" if name == "target" else "year_trend"
        b[col] = [yr.get(c, NEVER) if ok else NEVER for c, ok in zip(cell, in_prog)]

    # ---------------------------------------------------------------- audit fields
    gaps = []
    for r in b.itertuples():
        g = []
        if r.height_source == "assumed":
            g.append(f"height assumed: {pb['default_storeys']} storeys x {pb['storey_height_m']:g} m")
        elif r.height_source == "osm_floors":
            g.append(f"height = mapped storeys x {pb['storey_height_m']:g} m")
        if r.fn == "unknown":
            g.append("large footprint, use not mapped")
        elif r.fn_src == "assumed":
            g.append("use assumed residential (not mapped)")
        elif r.fn_src == "place_poi":
            g.append("use taken from a place mapped inside the footprint")
        elif r.fn_src == "land_use":
            g.append("use taken from the land-use polygon around it")
        if r.dataset != "OpenStreetMap":
            g.append("footprint detected from imagery (may merge a whole block)")
        if r.fn == "residential":
            g.append("residents: municipal population distributed by floor area")
        if r.fn in ("military", "industrial", "unknown"):
            g.append("demand not modelled: process and occupancy unknown")
        elif r.thermal > 0:
            g.append("hot water, cooling and heating are model values (ASSUMPTION)")
        if r.slots:
            g.append("flat roof assumed; half of the panel slots left free; no shading model")
        if r.taller:
            g.append("taller neighbour within 15 m: roof may be shaded")
        if r.coast != "inland":
            g.append("coast distance from the OpenStreetMap coastline, not the legal littoral limit")
        gaps.append("; ".join(g))
    b["gap"] = gaps
    b["conf"] = np.where((b["height_source"] != "assumed") & (b["fn_src"] == "osm_tag"), "high",
                np.where((b["height_source"] != "assumed") | (b["fn_src"].isin(["osm_tag", "place_poi"])), "medium", "low"))
    b["src"] = [f"{OVERTURE_SRC}, buildings ({d})" for d in b["dataset"]]

    # ---------------------------------------------------------------- streets
    log("streets")
    stp = P["streets"]
    s = seg[(seg["subtype"] == "road") & seg["class"].isin(stp["classes"] + stp["basemap_classes"])].to_crs(UTM)
    s = s[s.geometry.intersects(win)].copy()
    s["name"] = s["names"].apply(primary)
    pieces = []
    for r in s.itertuples():
        for ln in (r.geometry.geoms if r.geometry.geom_type == "MultiLineString" else [r.geometry]):
            ln = ln.intersection(win)
            for part in (ln.geoms if hasattr(ln, "geoms") else [ln]):
                if part.geom_type != "LineString" or part.length < 2:
                    continue
                n = max(1, int(math.ceil(part.length / stp["piece_max_length_m"])))
                for k in range(n):
                    sub = substring(part, k / n, (k + 1) / n, normalized=True).simplify(0.4)
                    pieces.append({"id": f"{r.id}#{len(pieces)}", "name": r.name, "cls": r._4, "geom": sub,
                                   "len": sub.length, "screen": r._4 in stp["classes"]})
    pg = np.array([p["geom"] for p in pieces], dtype=object)
    scr = np.array([p["screen"] for p in pieces])
    tree_s = STRtree(pg)
    th = np.zeros(len(pieces))
    nb = np.zeros(len(pieces), int)
    nearest_named = [""] * len(b)
    named_idx = np.array([i for i, p in enumerate(pieces) if p["name"]])
    tree_named = STRtree(pg[named_idx])
    ni = tree_named.nearest(cen.values)
    nd = shapely.distance(cen.values, pg[named_idx][ni])
    for i in range(len(b)):
        if nd[i] <= 80:
            nearest_named[i] = pieces[named_idx[ni[i]]]["name"]
    b["street"] = nearest_named
    for i, (geom, q) in enumerate(zip(b.geometry.values, b["thermal"].values)):
        if q <= 0:
            continue
        buf = geom.buffer(stp["connect_max_distance_m"])
        cand = [j for j in tree_s.query(buf, predicate="intersects") if scr[j]]
        wts = np.array([pg[j].intersection(buf).length for j in cand])
        if not len(cand) or wts.sum() <= 0:
            continue
        for j, w in zip(cand, wts / wts.sum()):
            th[j] += q * w / 1000.0
            nb[j] += 1
    for j, p in enumerate(pieces):
        p["mwh"], p["n"] = float(th[j]), int(nb[j])
        p["dens"] = float(th[j] / p["len"]) if p["len"] > 0 else 0.0
        p["dc"] = ("no_buildings" if not p["n"] or not p["screen"] else
                   "candidate" if p["dens"] >= stp["candidate_mwh_m_a"] else
                   "watch" if p["dens"] >= stp["watch_mwh_m_a"] else "below")

    # ---------------------------------------------------------------- coast zones and thermal sites
    log("coast, sites")
    land_win = win.difference(sea)
    strip = land_win.intersection(sea.intersection(win.buffer(600)).buffer(co["strip_m"])).simplify(1.5)
    band = land_win.intersection(sea.intersection(win.buffer(1200)).buffer(co["marine_band_m"])).difference(
        sea.intersection(win.buffer(600)).buffer(co["strip_m"])).simplify(1.5)
    zones = [
        {"zone_id": "littoral-100m", "coast_class": "strip_100m", "geom": strip, "legal_ref": co["legal_ref"],
         "confidence": "medium",
         "data_gap": "measured from the OpenStreetMap coastline, not the legal landward limit of the littoral; "
                     "existing buildings in the strip are not judged"},
        {"zone_id": "salt-spray-500m", "coast_class": "marine_500m", "geom": band, "legal_ref": "",
         "confidence": "low",
         "data_gap": f"band width {co['marine_band_m']:g} m is an ASSUMPTION; marine-grade collectors and fixings advised"},
    ]
    for z in zones:
        z["area_ha"] = float(z["geom"].area / 1e4)
        z["buildings"] = int((b["coast"] == z["coast_class"]).sum())

    sites = []
    plant = infra[(infra["class"] == "plant") & infra.geom_type.isin(["Polygon", "MultiPolygon"])].to_crs(UTM)
    for r in plant.itertuples():
        sites.append({"site_id": r.id, "name": primary(r.names), "kind": "power_station", "geom": r.geometry,
                      "data_gap": "waste heat not reported publicly; fuel, output and running hours unknown"})
    ind = use[(use["class"] == "industrial") & use.geom_type.isin(["Polygon", "MultiPolygon"])].to_crs(UTM)
    for r in ind.itertuples():
        if any(r.geometry.intersection(x["geom"]).area > 0.5 * r.geometry.area for x in sites):
            continue  # the power station is also mapped as industrial land use
        if r.geometry.area < 5000:
            continue
        sites.append({"site_id": r.id, "name": primary(r.names), "kind": "industrial_zone", "geom": r.geometry.intersection(win_pad),
                      "data_gap": "process heat and cold (fish processing, cold stores) not reported publicly"})

    # ---------------------------------------------------------------- 3D Tiles
    log("3D Tiles")
    x0, y0 = win.centroid.x, win.centroid.y
    frame = LocalFrame(x0, y0, 0.0, src_crs=UTM)
    extras = {"area": P["area"]["name"], "crs_of_inputs": UTM, "overture_release": RELEASE,
              "profile": "HeatTwin3D auditable 3D Tiles (source, confidence, data_gap on every feature)"}
    info = {}

    mb = MeshBuilder()
    recs_b = []
    for i, r in enumerate(b.itertuples()):
        mb.add_prism(r.geometry, 0.0, float(r.h), frame, i)
        pt = r.geometry.representative_point()
        lon, lat = to_ll(pt.x, pt.y)
        recs_b.append({
            "building_id": r.id, "name": r.name, "street": r.street, "lon": lon, "lat": lat, "function_group": r.fn,
            "function_source": r.fn_src, "height_m": r.h, "height_source": r.height_source, "storeys": int(r.storeys),
            "footprint_area_m2": r.fp, "floor_area_m2": r.gfa, "residents": r.residents, "dhw_kwh_a": r.dhw,
            "cooling_kwh_a": r.cool, "heating_kwh_a": r.heat, "thermal_kwh_a": r.thermal,
            "specific_thermal_kwh_m2a": r.spec, "roof_slots": int(min(r.slots, 65535)),
            "collector_need_m2": r.coll_need, "collector_m2": r.coll_m2, "solar_heat_kwh_a": r.solar_heat,
            "solar_cover": r.cover, "solar_fit": r.fit, "pv_kwp": r.pv_kwp, "pv_kwh_a": r.pv_kwh,
            "taller_neighbour": bool(r.taller), "supply_path": r.path, "equip_year": int(r.year),
            "equip_year_trend": int(r.year_trend), "coast_class": r.coast, "coast_distance_m": min(r.coast_d, 99999.0),
            "source": r.src, "confidence": r.conf, "data_gap": r.gap,
        })
    info["buildings"] = write_tileset("buildings", frame, mb, "DakhlaBuilding", recs_b, extras, double_sided=False)

    ms = Mesh()
    recs_s = []
    for i, r in enumerate(b.itertuples()):
        slots = slots_all[i]
        for kind, part, tilt in (("collector", slots[:n_coll[i]], sr["collector_tilt_deg"]),
                                 ("pv", slots[n_coll[i]:], sr["pv_tilt_deg"])):
            if not part:
                continue
            add_panels(ms, frame, part, float(r.h), tilt, sr, len(recs_s), scale[i])
            is_c = kind == "collector"
            recs_s.append({
                "building_id": r.id, "building_index": i, "kind": kind, "slots": len(part),
                "area_m2": len(part) * scale[i] * (sr["collector_m2_per_slot"] if is_c else sr["slot_width_m"] * sr["slot_depth_m"]),
                "kwp": 0.0 if is_c else len(part) * sr["pv_kwp_per_slot"] * scale[i],
                "yield_kwh_a": float(r.solar_heat) if is_c else float(r.pv_kwh),
                "equip_year": int(r.year), "equip_year_trend": int(r.year_trend),
                "source": f"layout rule on the {OVERTURE_SRC} footprint; irradiation from ERA5",
                "confidence": "low" if r.height_source == "assumed" else "medium",
                "data_gap": "flat roof assumed; slots on a regular grid after a 1 m edge setback, half left free; "
                            "no shading model; drawn at slot size, real panels are smaller",
            })
    info["solar"] = write_tileset("solar", frame, ms, "RoofSolarField", recs_s, extras)

    mr = Mesh()
    recs_r = []
    widths = {"primary": 9.0, "secondary": 8.0, "tertiary": 7.0, "service": 3.0}
    for i, p in enumerate(pieces):
        ribbon(mr, frame, p["geom"], widths.get(p["cls"], 5.0), 0.6, i)
        mid = p["geom"].interpolate(0.5, normalized=True)
        lon, lat = to_ll(mid.x, mid.y)
        recs_r.append({
            "segment_id": p["id"], "name": p["name"], "road_class": p["cls"], "lon": lon, "lat": lat, "length_m": p["len"],
            "buildings": min(p["n"], 65535), "thermal_mwh_a": p["mwh"], "line_density_mwh_m_a": p["dens"],
            "density_class": p["dc"], "source": f"{OVERTURE_SRC}, transportation; demand from the building model",
            "confidence": "low",
            "data_gap": ("" if p["screen"] else "service road: drawn for orientation, not screened; ")
                        + f"demand of buildings within {stp['connect_max_distance_m']:g} m shared between the streets "
                          "they touch; a screening value, not a network design",
        })
    info["streets"] = write_tileset("streets", frame, mr, "StreetSegment", recs_r, extras)

    mz = MeshBuilder()
    recs_z = []
    for i, z in enumerate(zones):
        slab(mz, frame, z["geom"], 0.05, 0.15, i)
        recs_z.append({"zone_id": z["zone_id"], "coast_class": z["coast_class"], "area_ha": z["area_ha"],
                       "buildings": z["buildings"], "legal_ref": z["legal_ref"],
                       "source": f"{OVERTURE_SRC}, base/water (OpenStreetMap coastline), buffered",
                       "confidence": z["confidence"], "data_gap": z["data_gap"]})
    info["coast"] = write_tileset("coast", frame, mz, "CoastZone", recs_z, extras, alpha=0.45)

    mt = MeshBuilder()
    recs_t = []
    for i, st in enumerate(sites):
        slab(mt, frame, st["geom"].simplify(1.0), 0.2, 0.4, i)
        c = st["geom"].representative_point()
        mt.add_prism(c.buffer(7, 6), 0.4, 70.0, frame, i)
        recs_t.append({"site_id": st["site_id"], "name": st["name"], "kind": st["kind"],
                       "area_ha": float(st["geom"].area / 1e4), "heat_mwh_a": -1.0,
                       "source": f"{OVERTURE_SRC}, base ({'infrastructure' if st['kind'] == 'power_station' else 'land use'})",
                       "confidence": "low", "data_gap": st["data_gap"]})
    info["sources"] = write_tileset("sources", frame, mt, "ThermalSite", recs_t, extras, alpha=0.6)

    checks = {name: check_tileset(name) for name in info}
    bad = {k: v for k, v in checks.items() if not all(x for x in v.values() if isinstance(x, bool))}
    log("  checks:", "ok" if not bad else bad)

    # ---------------------------------------------------------------- scenario per year
    bl = P["baseline"]
    sb, eb, ee = bl["dhw_butane_share"], bl["butane_heater_efficiency"], bl["electric_heater_efficiency"]
    dhw, coolv, heatv = b["dhw"].values, b["cool"].values, b["heat"].values
    sh, pvk, pvp = b["solar_heat"].values, b["pv_kwh"].values, b["pv_kwp"].values
    cm2 = b["coll_m2"].values
    suitable = int(((n_coll + n_pv) > 0).sum())
    scenario = {}
    for name in ("target", "trend"):
        yr = b["year" if name == "target" else "year_trend"].values
        rows = []
        for y in range(2025, 2046):
            on = yr <= y
            ef = interp(bl["grid_kgco2_per_kwh"], y)
            dhw_rest = dhw - np.where(on, sh, 0.0)
            butane_kwh = dhw_rest.sum() * sb / eb
            dhw_el = dhw_rest.sum() * (1 - sb) / ee
            el = dhw_el + coolv.sum() / bl["cooling_seer"] + heatv.sum() / bl["heating_cop"]
            co2 = (butane_kwh * bl["butane_kgco2_per_kwh"] + el * ef) / 1000
            sh_on = float(sh[on].sum())
            avoided = (sh_on * sb / eb * bl["butane_kgco2_per_kwh"] + sh_on * (1 - sb) / ee * ef
                       + float(pvk[on].sum()) * ef) / 1000
            rows.append({
                "year": y, "roofs": int(on.sum()), "roofs_share": round(float(on.sum() / max(suitable, 1)), 4),
                "collector_m2": round(float(cm2[on].sum())), "solar_heat_gwh": round(sh_on / 1e6, 2),
                "dhw_cover": round(float(sh_on / max(dhw.sum(), 1)), 4),
                "pv_mwp": round(float(pvp[on].sum()) / 1000, 2), "pv_gwh": round(float(pvk[on].sum()) / 1e6, 2),
                "butane_avoided_t": round(sh_on * sb / eb / bl["butane_kwh_per_kg"] / 1000),
                "co2_avoided_t": round(avoided), "thermal_co2_t": round(co2), "grid_kgco2_kwh": round(ef, 3),
            })
        scenario[name] = rows

    # ---------------------------------------------------------------- summary and basemap
    log("summary, basemap")

    def breaks(v, qs=(0.2, 0.4, 0.6, 0.8), nd=0):
        v = np.asarray(v, float)
        v = v[v > 0]
        out = sorted({round(float(q), nd) for q in np.quantile(v, qs)}) if len(v) else []
        return [int(x) if nd == 0 else x for x in out]

    counts = lambda col: {k: int(v) for k, v in Counter(b[col]).most_common()}
    cand = [p for p in pieces if p["dc"] == "candidate"]
    watch = [p for p in pieces if p["dc"] == "watch"]
    screened = [p for p in pieces if p["screen"]]
    lon0, lat0 = to_ll(x0, y0)
    core = b[b["fp"] > 0]
    wx = float(np.average(cx, weights=b["fp"].values))
    wy = float(np.average(cy, weights=b["fp"].values))
    vlon, vlat = to_ll(wx, wy)

    top = b.sort_values("thermal", ascending=False).head(8)
    summary = {
        "dataset": "dakhla_heattwin",
        "title": "HeatTwin3D - Dakhla",
        "generated": dt.date.today().isoformat(),
        "generator": f"heattwin3d {heattwin3d.__version__} + Dakhla adapter",
        "schema": "schema/dakhla_heattwin.schema.json",
        "area": {"name": P["area"]["name"], "window_lonlat": list(WINDOW), "region_lonlat": list(REGION),
                 "centre_lonlat": [round(lon0, 6), round(lat0, 6)], "view_lonlat": [round(vlon, 6), round(vlat, 6)],
                 "metric_crs": UTM},
        "sources": {
            "buildings": f"{OVERTURE_SRC} (OpenStreetMap contributors and Microsoft ML Buildings, ODbL 1.0)",
            "streets_places_landuse": f"{OVERTURE_SRC} (OpenStreetMap contributors, ODbL 1.0; places CDLA-Permissive 2.0)",
            "climate": f"{clim['source']}, {clim['years'][0]}-{clim['years'][1]}",
            "population": P["population"]["source"],
        },
        "climate": clim,
        "tilesets": info,
        "checks": checks,
        "totals": {
            "buildings": int(len(b)), "footprint_km2": round(float(b["fp"].sum() / 1e6), 3),
            "floor_area_km2": round(float(b["gfa"].sum() / 1e6), 3),
            "population": pop, "m2_floor_per_person": round(float(m2_per_person), 1),
            "dhw_kwh_per_person": round(float(dhw_pp)),
            "dhw_gwh": round(float(b["dhw"].sum() / 1e6), 2), "cooling_gwh": round(float(b["cool"].sum() / 1e6), 2),
            "heating_gwh": round(float(b["heat"].sum() / 1e6), 2), "thermal_gwh": round(float(b["thermal"].sum() / 1e6), 2),
            "roof_slots": int(n_slots.sum()), "collector_m2": round(float(b["coll_m2"].sum())),
            "collector_yield_kwh_m2": round(float(coll_yield)), "pv_yield_kwh_kwp": round(float(pv_yield)),
            "solar_heat_gwh": round(float(b["solar_heat"].sum() / 1e6), 2),
            "dhw_cover": round(float(b["solar_heat"].sum() / max(b["dhw"].sum(), 1)), 3),
            "pv_mwp": round(float(b["pv_kwp"].sum() / 1000), 1), "pv_gwh": round(float(b["pv_kwh"].sum() / 1e6), 1),
            "roofs_in_programme": suitable,
            "street_km": round(sum(p["len"] for p in screened) / 1000, 1),
            "street_candidate_km": round(sum(p["len"] for p in cand) / 1000, 2),
            "street_watch_km": round(sum(p["len"] for p in watch) / 1000, 2),
            "street_candidate_gwh": round(sum(p["mwh"] for p in cand) / 1000, 2),
            "street_density_p50": round(float(np.median([p["dens"] for p in screened if p["n"]])), 3),
            "street_density_max": round(max(p["dens"] for p in screened), 2),
        },
        "counts": {
            "function_group": counts("fn"), "function_source": counts("fn_src"), "height_source": counts("height_source"),
            "confidence": counts("conf"), "solar_fit": counts("fit"), "supply_path": counts("path"),
            "coast_class": counts("coast"), "footprint_dataset": counts("dataset"),
            "density_class": {k: int(v) for k, v in Counter(p["dc"] for p in pieces).items()},
            "taller_neighbour": int(b["taller"].sum()),
        },
        "breaks": {
            "thermal_kwh_a": breaks(b["thermal"]), "pv_kwh_a": breaks(b["pv_kwh"]),
            "specific_thermal_kwh_m2a": [15, 25, 35, 50, 70],
            "line_density_mwh_m_a": [stp["watch_mwh_m_a"], stp["candidate_mwh_m_a"]],
        },
        "top_consumers": [{"name": r.name or r.street or r.id[:8], "function_group": r.fn,
                           "thermal_mwh_a": round(r.thermal / 1000, 1),
                           "lonlat": [round(v, 6) for v in to_ll(r.geometry.centroid.x, r.geometry.centroid.y)]}
                          for r in top.itertuples()],
        "sites": [{"name": st["name"], "kind": st["kind"],
                   "lonlat": [round(v, 6) for v in to_ll(st["geom"].representative_point().x, st["geom"].representative_point().y)]}
                  for st in sites],
        "scenario": scenario,
        "params": {k: v for k, v in P.items() if not k.startswith("_")},
    }
    (OUT / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (ROOT / "schema").mkdir(exist_ok=True)
    (ROOT / "schema" / "dakhla_heattwin.schema.json").write_text(json.dumps(SCHEMA, indent=1, ensure_ascii=False), encoding="utf-8")

    # basemap: land (region coarse, city fine), land use, airport, labels
    green = {"park", "garden", "grass", "pitch", "playground", "recreation_ground", "orchard", "meadow", "stadium", "cemetery"}
    lu = use[use.geom_type.isin(["Polygon", "MultiPolygon"])].to_crs(UTM)
    lu_out = []
    for r in lu.itertuples():
        kind = ("green" if r._4 in green else "industrial" if r._4 == "industrial" else "military" if r._4 == "military"
                else "residential" if r._4 == "residential" else "civic" if r._4 in ("school", "hospital", "commercial", "retail", "religious") else None)
        if kind:
            for ring in rings_lonlat(r.geometry, to_ll, 1.5, 200):
                lu_out.append({"k": kind, "r": ring[0]})
    air = infra[infra["class"].isin(["runway", "taxiway", "apron"])].to_crs(UTM)
    air_out = []
    for r in air.itertuples():
        g = r.geometry
        if g.geom_type in ("Polygon", "MultiPolygon"):
            for ring in rings_lonlat(g, to_ll, 1.0):
                air_out.append({"k": r._4, "t": "poly", "c": ring[0]})
        elif g.geom_type == "LineString":
            air_out.append({"k": r._4, "t": "line", "c": rounded(_tf(to_ll, g.simplify(1.0)).coords)})
    pier = infra[infra["class"].isin(["pier", "breakwater"]) & infra.geom_type.isin(["Polygon", "MultiPolygon"])].to_crs(UTM)
    labels = [{"n": "Dakhla", "k": "city", "p": [round(vlon, 5), round(vlat, 5)]}]
    seen = {"Dakhla"}
    for r in lu.itertuples():
        nm = primary(r.names)
        if nm and nm not in seen and r._4 in ("residential", "hospital", "industrial") and len(nm) < 34:
            seen.add(nm)
            p = _tf(to_ll, r.geometry.representative_point())
            labels.append({"n": nm, "k": "district" if r._4 == "residential" else "site", "p": [round(p.x, 5), round(p.y, 5)]})
    for r in infra[infra["class"].isin(["airport", "plant"])].itertuples():
        nm = primary(r.names)
        if nm and nm not in seen:
            seen.add(nm)
            p = r.geometry.representative_point()
            labels.append({"n": nm, "k": "site", "p": [round(p.x, 5), round(p.y, 5)]})
    for r in b[(b["name"] != "") & b["fn"].isin(["worship", "health", "hotel", "public"])].itertuples():
        if r.name not in seen and len(r.name) < 34:
            seen.add(r.name)
            p = _tf(to_ll, r.geometry.representative_point())
            labels.append({"n": r.name, "k": "poi", "p": [round(p.x, 5), round(p.y, 5)], "h": float(r.h)})
    basemap = {
        "region": {"bbox": list(REGION), "land": rings_lonlat(land, to_ll, 25.0, 20000, 4)},
        "city": {"bbox": [round(v, 5) for v in gpd.GeoSeries([win_pad], crs=UTM).to_crs(4326).total_bounds],
                 "land": rings_lonlat(land.intersection(win_pad.buffer(200)), to_ll, 1.5, 50, 5)},
        "landuse": lu_out, "airport": air_out,
        "piers": [ring[0] for r in pier.itertuples() for ring in rings_lonlat(r.geometry, to_ll, 1.0)],
        "labels": labels,
    }
    (OUT / "basemap.json").write_text(json.dumps(basemap, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    t = summary["totals"]
    log(f"\n{t['buildings']} buildings, {t['floor_area_km2']} km2 floor area, {t['m2_floor_per_person']} m2 per person")
    log(f"thermal {t['thermal_gwh']} GWh/a = hot water {t['dhw_gwh']} + cooling {t['cooling_gwh']} + heating {t['heating_gwh']}")
    log(f"collectors {t['collector_m2']} m2 -> {t['solar_heat_gwh']} GWh/a ({t['dhw_cover']:.0%} of hot water); "
        f"PV {t['pv_mwp']} MWp -> {t['pv_gwh']} GWh/a")
    log(f"streets {t['street_km']} km screened: {t['street_candidate_km']} km candidate, {t['street_watch_km']} km watch, "
        f"median {t['street_density_p50']} MWh/(m a), max {t['street_density_max']}")
    log("counts:", json.dumps(summary["counts"]))
    log("2045 target:", scenario["target"][-1])
    log("2045 trend: ", scenario["trend"][-1])
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
