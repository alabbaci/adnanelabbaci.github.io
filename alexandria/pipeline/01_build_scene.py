"""
01_build_scene.py

Builds every static layer of the Alexandria dashboard:

    alexandria/data/buildings.bin  footprints and heights of every building in the window
    alexandria/data/ground.jpg     ground texture: land use, sand, parks, water
    alexandria/data/lines.webp     street network as one grey channel (lit at night)
    alexandria/data/water.png      R open sea, G nearness of the shore, B lakes and canals
    alexandria/data/scene.json     main roads, tramway, railway, the named places the page
                                   reports on, district names and the numbers quoted in the notes

Sources, all read anonymously, no API key:

    Overture Maps GeoParquet (AWS S3)       footprints, roads, rails, water, land, land use
    Open Buildings 2.5D Temporal (Google)   building height raster, 2023 epoch

Overture carries a height or a floor count for about 400 of the buildings here, so
heights come from the Open Buildings raster: the HEIGHT_Q quantile of the cells under
each footprint. The script prints how that compares with the few OSM values, and the
result is kept in scene.json so the page can quote it.

Scene coordinates are kilometres from the centre of the window, x east and y north,
on a local equirectangular projection. The ground is drawn flat: the city lies between
sea level and about 30 m.

Requirements: see requirements.txt
"""

import json
import math
import os
import urllib.request

import geopandas as gpd
import numpy as np
import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyproj
import rasterio
import s3fs
import shapely
from PIL import Image, ImageDraw, ImageFilter
from rasterio.features import rasterize
from rasterio.transform import from_bounds, from_origin
from rasterio.windows import Window
from scipy.ndimage import distance_transform_edt, gaussian_filter
from shapely.geometry import Point, box
from shapely.ops import linemerge, unary_union

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "data")
CACHE = os.environ.get("ALEXANDRIA_CACHE", os.path.join(HERE, ".cache"))
os.makedirs(OUT, exist_ok=True)
os.makedirs(CACHE, exist_ok=True)

OVERTURE_RELEASE = os.environ.get("OVERTURE_RELEASE", "2026-11-18.0")
S3_ROOT = f"overturemaps-us-west-2/release/{OVERTURE_RELEASE}"
UTM = "EPSG:32635"

# Open Buildings 2.5D Temporal: one manifest per S2 level-2 cell, UTM zone and epoch.
OB_ROOT = "https://storage.googleapis.com/open-buildings-temporal-data/v1"
OB_EPOCH = "2023_06_30"
OB_MANIFEST = f"{OB_ROOT}/manifests/15_EPSG_32635_{OB_EPOCH}.json"
OB_STEP = 4                  # read the 2 m overview of the 0.5 m raster
HEIGHT_Q = 0.9               # quantile of the raster cells under a footprint (roof level, not the mean)
FLOOR_M = 3.2                # metres per storey where OSM gives a floor count
DEFAULT_M = 4.0              # footprints the raster does not see as built: mostly small, taken as one storey
MIN_AREA = 20.0              # m2; smaller footprints are sheds and noise
SIMPLIFY_M = 1.0

# Scene window (lon_min, lat_min, lon_max, lat_max): from El Max and the Western
# Harbour to Montaza, with Lake Mariout to the south.
WINDOW = (29.83, 31.14, 30.05, 31.30)
LON0, LAT0 = (WINDOW[0] + WINDOW[2]) / 2, (WINDOW[1] + WINDOW[3]) / 2
KX = 111.320 * math.cos(math.radians(LAT0))   # km per degree of longitude
KY = 110.574                                  # km per degree of latitude
W_KM, H_KM = (WINDOW[2] - WINDOW[0]) * KX, (WINDOW[3] - WINDOW[1]) * KY
GROUND_W, LINES_W, WATER_W = 3072, 4096, 1536

# Named places. `score` marks the places the outdoor comfort index is reported
# for; the others only show the weather model. `callout` draws the large label.
POINTS = [
    # id, name, Arabic name, lon, lat, score, callout
    ("qaitbay", "Citadel of Qaitbay", "قلعة قايتباي", 29.8856, 31.2140, True, True),
    ("raml", "Raml Station", "محطة الرمل", 29.9005, 31.2010, True, False),
    ("library", "Bibliotheca Alexandrina", "مكتبة الإسكندرية", 29.9092, 31.2085, True, True),
    ("stanley", "Stanley Bridge", "كوبري ستانلي", 29.9486, 31.2350, True, True),
    ("sanstefano", "San Stefano", "سان ستيفانو", 29.9668, 31.2456, True, False),
    ("sidibishr", "Sidi Bishr", "سيدي بشر", 29.9860, 31.2630, True, False),
    ("montaza", "Montaza Gardens", "حدائق المنتزه", 30.0165, 31.2870, True, True),
    ("sidigaber", "Sidi Gaber Station", "محطة سيدي جابر", 29.9428, 31.2194, True, False),
    ("smouha", "Smouha", "سموحة", 29.9551, 31.2123, True, True),
    ("misr", "Misr Station", "محطة مصر", 29.9068, 31.1930, True, False),
    ("pillar", "Pompey's Pillar", "عمود السواري", 29.8964, 31.1825, True, False),
    ("mariout", "Lake Mariout, City Centre", "بحيرة مريوط", 29.9325, 31.1675, True, True),
    ("port", "Western Harbour", "الميناء الغربي", 29.8760, 31.1880, False, False),
    ("max", "El Max", "المكس", 29.8420, 31.1510, False, False),
]

# Sea model points (Open-Meteo Marine). The first one feeds the panel and the swell.
MARINE = [
    ("sea", "Open sea off the Corniche", "عرض البحر", 29.9050, 31.2620),
    ("sea_east", "Sea off Sidi Bishr", "قبالة سيدي بشر", 29.9700, 31.2850),
]
AIR = ("air", 29.92, 31.20)   # one CAMS cell covers the whole city

# District names: looked up by their Arabic name among Overture divisions, shown in Latin script.
DISTRICTS = [
    ("رأس التين", "Ras el-Tin"), ("الورديان", "Wardian"), ("القباري", "Qabbari"), ("Karmuz", "Karmouz"),
    ("Muharam Bik", "Moharam Bek"), ("Al Attarin", "Attarin"), ("Al Manshiyya", "Mansheya"),
    ("الشاطبى", "Shatby"), ("إبراهيمية", "Ibrahimia"), ("كامب شيزار", "Camp Caesar"), ("جليم", "Glim"),
    ("باكوس", "Bacos"), ("فلمنج", "Fleming"), ("ميامي", "Miami"), ("المندرة", "Mandara"),
    ("السيوف بحري", "Seyouf"), ("أبيس الاولى", "Abis"), ("خورشيد البحرية", "Khorshid"),
]
WATER_LABELS = [
    ("Mediterranean Sea", "البحر المتوسط", 29.900, 31.275), ("Eastern Harbour", "الميناء الشرقي", 29.8940, 31.2075),
    ("Western Harbour", "الميناء الغربي", 29.8600, 31.1830), ("Lake Mariout", "بحيرة مريوط", 29.9030, 31.1570),
]

ROAD_MAIN = {"motorway", "trunk", "primary"}
ROAD_STREET = {"residential": 96, "unclassified": 110, "living_street": 96, "service": 60, "pedestrian": 80,
               "tertiary": 170, "secondary": 215, "primary": 255, "trunk": 255, "motorway": 255, "unknown": 70}
GREEN = {"park", "garden", "grass", "village_green", "pitch", "meadow", "recreation_ground", "golf_course", "playground"}
FARM = {"farmland", "orchard", "farmyard", "vineyard", "plant_nursery", "allotments"}
GREY = {"industrial", "commercial", "works", "military", "retail", "brownfield", "construction", "landfill"}

COL = {  # ground texture
    "sea": (16, 58, 98), "lake": (30, 88, 124), "land": (92, 94, 98), "built": (108, 108, 108), "green": (62, 120, 86),
    "farm": (86, 114, 78), "grey": (100, 92, 114), "sand": (198, 178, 136), "cemetery": (92, 106, 98), "wet": (52, 98, 106),
}


def to_xy(lon, lat):
    return (lon - LON0) * KX, (lat - LAT0) * KY


def s3():
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    cfg = {"proxies": {"https": proxy, "http": proxy}} if proxy else {}
    return s3fs.S3FileSystem(anon=True, config_kwargs=cfg, client_kwargs={"region_name": "us-west-2"})


def read_overture(theme, type_, columns):
    """One Overture layer, bbox-filtered on S3 and cached locally."""
    cache = os.path.join(CACHE, f"{OVERTURE_RELEASE}_{theme}_{type_}.parquet")
    if os.path.exists(cache):
        return gpd.read_parquet(cache)
    xmin, ymin, xmax, ymax = WINDOW
    flt = ((pc.field("bbox", "xmin") < xmax) & (pc.field("bbox", "xmax") > xmin)
           & (pc.field("bbox", "ymin") < ymax) & (pc.field("bbox", "ymax") > ymin))
    dataset = ds.dataset(f"{S3_ROOT}/theme={theme}/type={type_}/", filesystem=s3(), format="parquet")
    df = dataset.to_table(filter=flt, columns=columns).to_pandas()
    gdf = gpd.GeoDataFrame(df, geometry=shapely.from_wkb(df.pop("geometry")), crs="EPSG:4326")
    gdf.to_parquet(cache)
    print(f"  {theme}/{type_}: {len(gdf)} rows")
    return gdf


def primary(names):
    return names.get("primary") if isinstance(names, dict) else None


# ------------------------------------------------------------------ heights

def height_raster(bounds):
    """Open Buildings 2.5D building height on a 2 m UTM grid covering `bounds` (decimetres, uint16)."""
    x0, y0, x1, y1 = [math.floor(bounds[0]), math.floor(bounds[1]), math.ceil(bounds[2]), math.ceil(bounds[3])]
    res = 0.5 * OB_STEP
    cache = os.path.join(CACHE, f"ob25d_{OB_EPOCH}_{x0}_{y0}_{x1}_{y1}_{OB_STEP}.npy")
    w, h = math.ceil((x1 - x0) / res), math.ceil((y1 - y0) / res)
    transform = from_origin(x0, y0 + h * res, res, res)
    if os.path.exists(cache):
        return np.load(cache), transform
    mpath = os.path.join(CACHE, os.path.basename(OB_MANIFEST))
    if not os.path.exists(mpath):
        urllib.request.urlretrieve(OB_MANIFEST, mpath)
    manifest = json.load(open(mpath))
    prefix = manifest["uriPrefix"].replace("gs://open-buildings-temporal-data/v1", OB_ROOT)
    band = [b["id"] for b in manifest["bands"]].index("building_height") + 1
    out = np.zeros((h, w), "uint16")
    env = {"CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif", "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "GDAL_HTTP_MAX_RETRY": "5"}
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    if proxy:
        env["GDAL_HTTP_PROXY"] = proxy
    with rasterio.Env(**env):
        for src_ in manifest["tilesets"][0]["sources"]:
            a, dim = src_["affineTransform"], src_["dimensions"]
            tx0, ty1 = a["translateX"], a["translateY"]
            tx1, ty0 = tx0 + dim["width"] * a["scaleX"], ty1 + dim["height"] * a["scaleY"]
            ix0, iy0, ix1, iy1 = max(x0, tx0), max(y0, ty0), min(x0 + w * res, tx1), min(y0 + h * res, ty1)
            if ix1 - ix0 < res or iy1 - iy0 < res:
                continue
            # snap the shared rectangle to whole output cells
            c0, c1 = math.ceil((ix0 - x0) / res), math.floor((ix1 - x0) / res)
            r0, r1 = math.ceil((y0 + h * res - iy1) / res), math.floor((y0 + h * res - iy0) / res)
            if c1 <= c0 or r1 <= r0:
                continue
            win = Window((x0 + c0 * res - tx0) / a["scaleX"], (ty1 - (y0 + h * res - r0 * res)) / -a["scaleY"],
                         (c1 - c0) * OB_STEP, (r1 - r0) * OB_STEP)
            with rasterio.open(f"/vsicurl/{prefix}{src_['uris'][0]}") as src:
                tile = src.read(band, window=win, out_shape=(r1 - r0, c1 - c0))
            tile = np.where(np.isfinite(tile) & (tile > 0), tile, 0)
            out[r0:r1, c0:c1] = np.maximum(out[r0:r1, c0:c1], np.clip(np.round(tile * 10), 0, 65535).astype("uint16"))
            print(f"  height tile {src_['uris'][0].split('/')[-1]}: {(c1 - c0)} x {(r1 - r0)} cells")
    np.save(cache, out)
    return out, transform


def zonal_quantile(geoms, raster, transform, q):
    """Quantile q of the raster cells under each geometry; NaN where a footprint covers no cell."""
    shapes = [(g, i + 1) for i, g in enumerate(geoms)]
    lab = rasterize(shapes, out_shape=raster.shape, transform=transform, dtype="int32", all_touched=True)
    inner = rasterize(shapes, out_shape=raster.shape, transform=transform, dtype="int32")
    lab = np.where(inner > 0, inner, lab)
    del inner
    idx = np.flatnonzero(lab)
    labels, vals = lab.ravel()[idx], raster.ravel()[idx]
    order = np.lexsort((vals, labels))
    labels, vals = labels[order], vals[order]
    ids = np.arange(1, len(geoms) + 1)
    start, end = np.searchsorted(labels, ids, "left"), np.searchsorted(labels, ids, "right")
    n = end - start
    pick = start + np.floor(q * np.maximum(n - 1, 0)).astype("int64")
    out = np.full(len(geoms), np.nan)
    ok = n > 0
    out[ok] = vals[pick[ok]] / 10.0
    return out


# ------------------------------------------------------------------ vectors

def lines_of(geom):
    if geom is None or geom.is_empty:
        return []
    if geom.geom_type == "LineString":
        return [geom]
    if geom.geom_type in ("MultiLineString", "GeometryCollection"):
        return [g for g in geom.geoms if g.geom_type == "LineString"]
    return []


def polys_of(geom):
    if geom is None or geom.is_empty:
        return []
    if geom.geom_type == "Polygon":
        return [geom]
    if geom.geom_type in ("MultiPolygon", "GeometryCollection"):
        return [g for g in geom.geoms if g.geom_type == "Polygon"]
    return []


def merged(gdf_utm, clip, simplify_m, min_len):
    geom = unary_union([g for g in gdf_utm.geometry if g is not None]).intersection(clip)
    out = [geom] if geom.geom_type == "LineString" else lines_of(linemerge(geom)) if not geom.is_empty else []
    return [ln.simplify(simplify_m) for ln in out if ln.length >= min_len]


def scene_line(line_utm, to_ll):
    lon, lat = to_ll.transform(*np.array(line_utm.coords).T[:2])
    xs, ys = to_xy(np.asarray(lon), np.asarray(lat))
    return [[round(float(x), 3), round(float(y), 3)] for x, y in zip(xs, ys)]


class Canvas:
    """A raster of the window that Overture geometries (lon, lat) are painted on."""

    def __init__(self, width, mode, fill, scale=1):
        self.w, self.h = width * scale, round(width * H_KM / W_KM) * scale
        self.size = (width, round(width * H_KM / W_KM))
        self.img = Image.new(mode, (self.w, self.h), fill)
        self.d = ImageDraw.Draw(self.img)

    def px(self, coords):
        a = np.asarray(coords)[:, :2]
        return list(zip(((a[:, 0] - WINDOW[0]) / (WINDOW[2] - WINDOW[0]) * self.w).tolist(),
                        ((WINDOW[3] - a[:, 1]) / (WINDOW[3] - WINDOW[1]) * self.h).tolist()))

    def fill(self, geoms, color, hole=None):
        for g in geoms:
            for p in polys_of(g):
                self.d.polygon(self.px(p.exterior.coords), fill=color)
                if hole is not None:
                    for r in p.interiors:
                        self.d.polygon(self.px(r.coords), fill=hole)

    def stroke(self, geoms, color, width):
        for g in geoms:
            for ln in lines_of(g):
                self.d.line(self.px(ln.coords), fill=color, width=width, joint="curve")

    def done(self):
        return self.img.resize(self.size, Image.LANCZOS) if self.img.size != self.size else self.img


def main():
    window = box(*WINDOW)
    to_utm = pyproj.Transformer.from_crs("EPSG:4326", UTM, always_xy=True)
    to_ll = pyproj.Transformer.from_crs(UTM, "EPSG:4326", always_xy=True)
    wutm = shapely.transform(window, lambda c: np.column_stack(to_utm.transform(c[:, 0], c[:, 1])))

    print("overture")
    cols = ["id", "names", "subtype", "class", "geometry"]
    bld = read_overture("buildings", "building", ["id", "names", "subtype", "class", "height", "num_floors", "sources", "geometry"])
    seg = read_overture("transportation", "segment", cols)
    water = read_overture("base", "water", cols)
    land = read_overture("base", "land", cols)
    land_use = read_overture("base", "land_use", cols)
    div = read_overture("divisions", "division", ["id", "names", "subtype", "class", "population", "geometry"])

    # ---------------- buildings
    print("buildings")
    bld = bld[bld.geom_type.isin(["Polygon", "MultiPolygon"]) & bld.intersects(window)].explode(index_parts=False)
    bld = bld[bld.geometry.centroid.within(window)].to_crs(UTM)
    bld = bld[bld.area >= MIN_AREA].reset_index(drop=True)
    bld["source"] = bld["sources"].apply(lambda s: s[0]["dataset"] if s is not None and len(s) else "unknown")
    print(f"  {len(bld)} footprints of {MIN_AREA:.0f} m2 or more: {bld['source'].value_counts().to_dict()}")

    raster, transform = height_raster(wutm.bounds)
    hq = zonal_quantile(list(bld.geometry), raster, transform, HEIGHT_Q)
    osm_h = bld["height"].to_numpy(float)
    osm_f = bld["num_floors"].to_numpy(float) * FLOOR_M
    seen = np.isfinite(hq) & (hq >= 2.0)
    height = np.where(np.isfinite(osm_h), osm_h, np.where(np.isfinite(osm_f), osm_f, np.where(seen, hq, DEFAULT_M)))
    src = np.where(np.isfinite(osm_h), 0, np.where(np.isfinite(osm_f), 1, np.where(seen, 2, 3))).astype("uint8")
    height = np.clip(height, 2.5, 250)
    ref = np.where(np.isfinite(osm_h), osm_h, osm_f)
    both = np.isfinite(ref) & seen
    check = {}
    if both.sum() > 20:
        err = hq[both] - ref[both]
        check = {"n": int(both.sum()), "mae": round(float(np.abs(err).mean()), 1), "bias": round(float(err.mean()), 1),
                 "median_abs": round(float(np.median(np.abs(err))), 1)}
        print(f"  raster against OSM height or floors x {FLOOR_M} m, {check['n']} buildings: "
              f"mean abs error {check['mae']} m, median {check['median_abs']} m, bias {check['bias']} m")
    counts = [int((src == k).sum()) for k in range(4)]
    print(f"  heights: OSM height {counts[0]}, OSM floors {counts[1]}, raster {counts[2]}, default {counts[3]}")
    print(f"  median {np.median(height):.1f} m, 90th percentile {np.percentile(height, 90):.1f} m, tallest {height.max():.1f} m")

    # footprints -> quantised rings, written west to east so the city draws in a sweep
    simp = bld.geometry.simplify(SIMPLIFY_M)
    rings, hs, srcs, floor_area = [], [], [], 0.0
    for g, hgt, s, area in zip(simp, height, src, bld.area):
        ring = np.asarray(shapely.geometry.polygon.orient(g, 1.0).exterior.coords)[:-1] if g.geom_type == "Polygon" else None
        if ring is None or len(ring) < 3 or len(ring) > 255:
            continue
        lon, lat = to_ll.transform(ring[:, 0], ring[:, 1])
        x, y = to_xy(np.asarray(lon), np.asarray(lat))
        q = np.column_stack([np.clip(np.round((x / W_KM + .5) * 65535), 0, 65535),
                             np.clip(np.round((y / H_KM + .5) * 65535), 0, 65535)]).astype("uint16")
        keep = np.ones(len(q), bool)
        keep[1:] = np.any(q[1:] != q[:-1], axis=1)
        q = q[keep]
        if len(q) > 3 and np.all(q[0] == q[-1]):
            q = q[:-1]
        if len(q) < 3:
            continue
        rings.append(q); hs.append(hgt); srcs.append(s)
        floor_area += area * max(1, round(hgt / FLOOR_M))
    order = np.argsort([r[:, 0].mean() for r in rings], kind="stable")
    rings, hs, srcs = [rings[i] for i in order], np.asarray(hs)[order], np.asarray(srcs)[order]
    nv = np.array([len(r) for r in rings], "uint8")
    with open(os.path.join(OUT, "buildings.bin"), "wb") as f:
        f.write(b"ALX1")
        f.write(np.array([len(rings), int(nv.sum())], "<u4").tobytes())
        f.write(np.clip(np.round(hs * 10), 0, 65535).astype("<u2").tobytes())     # decimetres
        f.write(nv.tobytes())
        f.write(srcs.astype("uint8").tobytes())
        f.write(np.concatenate(rings).astype("<u2").tobytes())                     # x, y pairs
    size = os.path.getsize(os.path.join(OUT, "buildings.bin"))
    print(f"  wrote buildings.bin: {len(rings)} buildings, {int(nv.sum())} corners, {size / 1e6:.2f} MB")

    # ---------------- land, water, land use -> textures
    print("textures")
    land_poly = land[(land["class"].isin(["land", "island", "islet"])) & land.geom_type.isin(["Polygon", "MultiPolygon"])]
    land_geom = unary_union([g.intersection(window) for g in land_poly.geometry if g.intersects(window)])
    inland = water[(water["subtype"] != "ocean") & (water["subtype"] != "physical") & (water["class"] != "swimming_pool")
                   & water.intersects(window)]
    inland_poly = [g.intersection(window) for g in inland[inland.geom_type.isin(["Polygon", "MultiPolygon"])].geometry]
    canals = inland[inland.geom_type.isin(["LineString", "MultiLineString"])]
    lu = land_use[land_use.intersects(window) & land_use.geom_type.isin(["Polygon", "MultiPolygon"])]
    sand = land[land["subtype"].isin(["sand"]) & land.geom_type.isin(["Polygon", "MultiPolygon"]) & land.intersects(window)]
    veg = land[land["subtype"].isin(["grass", "shrub", "forest", "wetland"]) & land.geom_type.isin(["Polygon", "MultiPolygon"])
               & land.intersects(window)]

    g = Canvas(GROUND_W, "RGB", COL["sea"], 2)
    g.fill([land_geom], COL["land"], COL["lake"])            # holes in the land are lakes, not sea
    g.fill(lu[lu["class"] == "residential"].geometry, COL["built"])
    g.fill(lu[lu["class"].isin(GREY)].geometry, COL["grey"])
    g.fill(lu[lu["class"].isin(FARM)].geometry, COL["farm"])
    g.fill(lu[lu["class"] == "cemetery"].geometry, COL["cemetery"])
    g.fill(veg.geometry, COL["green"])
    g.fill(lu[lu["class"].isin(GREEN)].geometry, COL["green"])
    g.fill(sand.geometry, COL["sand"])
    g.fill(inland_poly, COL["lake"])
    g.stroke(canals[canals["class"] == "canal"].geometry, COL["lake"], 6)
    g.stroke(canals[canals["class"] != "canal"].geometry, COL["wet"], 2)
    ground = np.asarray(g.done(), "float32")
    blds_ll = bld.geometry.to_crs(4326)
    foot = Canvas(GROUND_W, "L", 0, 2)
    foot.fill(blds_ll, 255)
    built = gaussian_filter(np.asarray(foot.done(), "float32") / 255, 6)[..., None]
    ground = ground * (1 + .12 * built) + np.array([8, 7, 5], "float32") * built       # built-up ground a shade lighter
    rng = np.random.default_rng(7)
    ground += gaussian_filter(rng.normal(0, 1, ground.shape[:2]), 1.2)[..., None] * 2.2
    Image.fromarray(np.clip(ground, 0, 255).astype("uint8"), "RGB").save(os.path.join(OUT, "ground.jpg"), quality=86, optimize=True)

    roads = seg[(seg["subtype"] == "road") & seg.intersects(window)]
    ln = Canvas(LINES_W, "L", 0, 2)
    for cls, level in sorted(ROAD_STREET.items(), key=lambda kv: kv[1]):
        ln.stroke(roads[roads["class"] == cls].geometry, level, 4 if level >= 215 else 3 if level >= 170 else 2)
    lines = ln.done()
    land_mask = Canvas(LINES_W, "L", 0)
    land_mask.fill([land_geom], 255)
    lines = Image.fromarray((np.asarray(lines, "float32") * (.35 + .65 * np.asarray(land_mask.done(), "float32") / 255)).astype("uint8"), "L")
    lines.save(os.path.join(OUT, "lines.webp"), quality=62, method=6)

    sea = Canvas(WATER_W, "L", 255, 2)
    sea.fill([land_geom], 0)
    sea = np.asarray(sea.done(), "float32") / 255
    lake = Canvas(WATER_W, "L", 0, 2)
    lake.fill([shapely.Polygon(r) for p in polys_of(land_geom) for r in p.interiors], 255)
    lake.fill(inland_poly, 255)
    lake.stroke(canals[canals["class"] == "canal"].geometry, 255, 4)
    lake = np.asarray(lake.done(), "float32") / 255
    px_km = WATER_W / W_KM
    shore = np.exp(-distance_transform_edt(sea > .5) / (0.35 * px_km))             # 1 at the shore, fades over ~350 m
    wat = np.stack([sea, np.where(sea > .5, shore, 0), lake], -1)
    Image.fromarray(np.clip(wat * 255, 0, 255).astype("uint8"), "RGB").save(os.path.join(OUT, "water.png"), optimize=True)
    sea_share = float(sea.mean())
    for name in ("ground.jpg", "lines.webp", "water.png"):
        print(f"  wrote {name}: {os.path.getsize(os.path.join(OUT, name)) / 1e3:.0f} kB")

    # ---------------- roads, rails
    print("lines")
    seg_utm = seg[seg.intersects(window)].to_crs(UTM)
    road_utm, rail_utm = seg_utm[seg_utm["subtype"] == "road"], seg_utm[seg_utm["subtype"] == "rail"]
    main = [scene_line(l, to_ll) for l in merged(road_utm[road_utm["class"].isin(ROAD_MAIN)], wutm, 4, 150)]
    second = [scene_line(l, to_ll) for l in merged(road_utm[road_utm["class"] == "secondary"], wutm, 5, 200)]
    tram = [scene_line(l, to_ll) for l in merged(rail_utm[rail_utm["class"] == "tram"], wutm, 3, 150)]
    rail = [scene_line(l, to_ll) for l in merged(rail_utm[rail_utm["class"] == "standard_gauge"], wutm, 4, 300)]
    km = lambda ls: round(sum(math.dist(a, b) for l in ls for a, b in zip(l[:-1], l[1:])), 1)
    print(f"  main roads {len(main)} ({km(main)} km), secondary {len(second)} ({km(second)} km), "
          f"tram {len(tram)} ({km(tram)} km), railway {len(rail)} ({km(rail)} km)")

    # ---------------- places
    land_utm = shapely.transform(land_geom, lambda c: np.column_stack(to_utm.transform(c[:, 0], c[:, 1])))
    centres = np.array([[r[:, 0].mean() / 65535 - .5, r[:, 1].mean() / 65535 - .5] for r in rings]) * [W_KM, H_KM]
    points = []
    for pid, name, ar, lon, lat, score, callout in POINTS:
        x, y = to_xy(lon, lat)
        near = np.hypot(centres[:, 0] - x, centres[:, 1] - y) < 0.4
        ux, uy = to_utm.transform(lon, lat)
        points.append({"id": pid, "name": name, "ar": ar, "lon": lon, "lat": lat, "score": score, "callout": callout,
                       "x": round(x, 3), "y": round(y, 3), "top": round(float(hs[near].max()), 1) if near.any() else 0,
                       "roof": round(float(np.median(hs[near])), 1) if near.any() else 0,
                       "sea_km": round(land_utm.boundary.distance(Point(ux, uy)) / 1000, 2)})
    marine = []
    for mid, name, ar, lon, lat in MARINE:
        x, y = to_xy(lon, lat)
        marine.append({"id": mid, "name": name, "ar": ar, "lon": lon, "lat": lat, "x": round(x, 3), "y": round(y, 3)})
        if land_utm.contains(Point(*to_utm.transform(lon, lat))):
            print(f"  ! {mid} is on land")
    div["name"] = div["names"].apply(primary)
    districts = []
    for key, label in DISTRICTS:
        hit = div[(div["name"] == key) & div.within(window)]
        if not len(hit):
            print(f"  ! district {label} not found")
            continue
        x, y = to_xy(hit.geometry.iloc[0].x, hit.geometry.iloc[0].y)
        districts.append({"name": label, "x": round(x, 3), "y": round(y, 3)})
    waters = [{"name": n, "ar": ar, "x": round(to_xy(lon, lat)[0], 3), "y": round(to_xy(lon, lat)[1], 3)} for n, ar, lon, lat in WATER_LABELS]
    city = div[(div["subtype"] == "locality") & (div["class"] == "city")]
    pop = int(city["population"].max()) if len(city) and np.isfinite(city["population"].max()) else None

    tall = np.argsort(hs)[::-1][:1]
    scene = {
        "window": WINDOW, "center": [LON0, LAT0], "km": [round(W_KM, 3), round(H_KM, 3)], "tz": "Africa/Cairo",
        "overture_release": OVERTURE_RELEASE, "heights_epoch": OB_EPOCH[:4],
        "stats": {"buildings": len(rings), "corners": int(nv.sum()), "by_source": counts, "check": check,
                  "median_m": round(float(np.median(hs)), 1), "p90_m": round(float(np.percentile(hs, 90)), 1),
                  "max_m": round(float(hs.max()), 1), "over_30m": int((hs >= 30).sum()),
                  "footprint_km2": round(float(bld.area.sum() / 1e6), 1), "floor_km2": round(floor_area / 1e6, 1),
                  "land_km2": round(W_KM * H_KM * (1 - sea_share), 1), "population_city": pop,
                  "footprint_sources": bld["source"].value_counts().to_dict(),
                  "tallest_xy": [round(float(centres[tall[0], 0]), 3), round(float(centres[tall[0], 1]), 3)]},
        "roads": {"main": main, "second": second}, "tram": tram, "rail": rail,
        "points": points, "marine": marine, "air": {"lon": AIR[1], "lat": AIR[2]},
        "districts": districts, "waters": waters,
    }
    path = os.path.join(OUT, "scene.json")
    json.dump(scene, open(path, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print(f"  wrote scene.json ({os.path.getsize(path) / 1024:.0f} kB)")


if __name__ == "__main__":
    main()
