"""Shared helpers for the Dakhla Watch pipeline: Overture reads and output paths."""

import json
import os
import re

import geopandas as gpd
import pyarrow.compute as pc
import pyarrow.dataset as ds
import s3fs
import shapely

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "data")
CACHE = os.environ.get("DAKHLA_CACHE", os.path.join(HERE, ".cache"))
OVERTURE_RELEASE = os.environ.get("OVERTURE_RELEASE", "2026-11-18.0")
S3_ROOT = f"overturemaps-us-west-2/release/{OVERTURE_RELEASE}"
UTM = "EPSG:32628"            # UTM 28N covers the Atlantic coast at Dakhla
# Working window (lon_min, lat_min, lon_max, lat_max): the peninsula, the bay
# and the mainland shore facing it, with room for the buffer.
WINDOW = (-16.15, 23.48, -15.55, 24.10)

os.makedirs(OUT, exist_ok=True)
os.makedirs(CACHE, exist_ok=True)


def s3():
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    cfg = {"proxies": {"https": proxy, "http": proxy}} if proxy else {}
    return s3fs.S3FileSystem(anon=True, config_kwargs=cfg,
                             client_kwargs={"region_name": "us-west-2"})


def read_overture(theme, type_, columns, bbox=WINDOW):
    """Bbox-filtered read of one Overture type, cached as GeoParquet."""
    key = f"{OVERTURE_RELEASE}_{theme}_{type_}_" + "_".join(f"{v:.3f}" for v in bbox)
    path = os.path.join(CACHE, key + ".parquet")
    if os.path.exists(path):
        gdf = gpd.read_parquet(path)
        if set(columns) <= set(gdf.columns):
            return gdf[columns]
    xmin, ymin, xmax, ymax = bbox
    flt = ((pc.field("bbox", "xmin") < xmax) & (pc.field("bbox", "xmax") > xmin)
           & (pc.field("bbox", "ymin") < ymax) & (pc.field("bbox", "ymax") > ymin))
    dataset = ds.dataset(f"{S3_ROOT}/theme={theme}/type={type_}/", filesystem=s3(),
                         format="parquet")
    df = dataset.to_table(filter=flt, columns=columns).to_pandas()
    geom = shapely.from_wkb(df.pop("geometry"))
    gdf = gpd.GeoDataFrame(df, geometry=geom, crs="EPSG:4326")
    print(f"  {theme}/{type_}: {len(gdf)} rows")
    gdf.to_parquet(path)
    return gdf[columns]


LATIN = re.compile(r"[A-Za-zÀ-ɏ0-9][A-Za-zÀ-ɏ0-9'’.\- ]*")


def primary(names):
    """Primary name in Latin script (OSM names here often append Arabic / Tifinagh)."""
    if not isinstance(names, dict):
        return None
    common = names.get("common")
    common = dict(list(common)) if common is not None and len(common) else {}
    for cand in (names.get("primary"), common.get("fr"), common.get("en"), common.get("es")):
        parts = [m.strip(" -") for m in LATIN.findall(cand or "")]
        parts = [x for x in parts if len(x) > 1 and re.search(r"[A-Za-zÀ-ɏ]", x)]
        if parts:
            return " ".join(parts)
    return None


def write(name, gdf, precision=5):
    """Compact GeoJSON: rounded coordinates, no empty properties."""
    def rounded(c):
        return [round(c[0], precision), round(c[1], precision)] if isinstance(c[0], (int, float)) else [rounded(x) for x in c]

    features = []
    for row in json.loads(gdf.to_json(drop_id=True))["features"]:
        geom = row["geometry"]
        geom["coordinates"] = rounded(geom["coordinates"])
        props = {k: v for k, v in row["properties"].items() if v is not None and v is not False}
        features.append({"type": "Feature", "properties": props, "geometry": geom})
    path = os.path.join(OUT, name)
    with open(path, "w") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  wrote {name} ({len(features)} features, {os.path.getsize(path) / 1024:.0f} kB)")
