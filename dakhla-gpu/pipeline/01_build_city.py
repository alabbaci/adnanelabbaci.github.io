"""
01_build_city.py

Builds the one data file both Dakhla GPU pages read, from Overture Maps
(GeoParquet on AWS S3, anonymous access):

    dakhla-gpu/data/dakhla.json

    buildings   footprints, triangulated, with a height and where it came from
    links       road segments cut at their connectors, so the network is a graph
    nodes       the connectors, with the number of drivable links meeting there
    pois        named places
    land        the land inside the window, for the coastline

Coordinates are metres east and north of the south-west corner of the window,
in UTM 28N, stored as whole decimetres. The file also carries a polynomial
that turns them back into longitude and latitude, checked here against pyproj.

Requirements: see requirements.txt
"""

import datetime
import json
import os
from collections import Counter

import geopandas as gpd
import mapbox_earcut as earcut
import numpy as np
import pyarrow.compute as pc
import pyarrow.dataset as ds
import s3fs
import shapely
from pyproj import Transformer
from shapely.geometry import LineString, MultiPolygon, Polygon, box

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "data")
CACHE = os.environ.get("DAKHLA_CACHE", os.path.join(HERE, ".cache"))
OVERTURE_RELEASE = os.environ.get("OVERTURE_RELEASE", "2026-11-18.0")
S3_ROOT = f"overturemaps-us-west-2/release/{OVERTURE_RELEASE}"
UTM = "EPSG:32628"

# The window, in UTM 28N metres: the town, the airport, the port and the
# northern districts. Everything is cut to it.
E0, N0, WIDTH, HEIGHT = 400000, 2616500, 8000, 13000
WINDOW = box(E0, N0, E0 + WIDTH, N0 + HEIGHT)
FETCH = (-16.02, 23.63, -15.86, 23.80)       # lon/lat box that covers the window

FLOOR_M = 3.2            # height of one floor when only the floor count is mapped
DEFAULT_FLOORS = 2       # 782 of the 838 floor counts mapped in Dakhla say 2
DRIVABLE = {"motorway", "trunk", "primary", "secondary", "tertiary", "residential",
            "unclassified", "service", "living_street", "unknown"}
LAND_SIMPLIFY_M = 3

os.makedirs(OUT, exist_ok=True)
os.makedirs(CACHE, exist_ok=True)


def s3():
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    cfg = {"proxies": {"https": proxy, "http": proxy}} if proxy else {}
    return s3fs.S3FileSystem(anon=True, config_kwargs=cfg, client_kwargs={"region_name": "us-west-2"})


def read_overture(theme, type_, columns):
    """Bbox-filtered read of one Overture type, cached as GeoParquet."""
    path = os.path.join(CACHE, f"{OVERTURE_RELEASE}_{theme}_{type_}.parquet")
    if os.path.exists(path):
        gdf = gpd.read_parquet(path)
        if set(columns) <= set(gdf.columns):
            return gdf[columns]
    xmin, ymin, xmax, ymax = FETCH
    flt = ((pc.field("bbox", "xmin") < xmax) & (pc.field("bbox", "xmax") > xmin)
           & (pc.field("bbox", "ymin") < ymax) & (pc.field("bbox", "ymax") > ymin))
    dataset = ds.dataset(f"{S3_ROOT}/theme={theme}/type={type_}/", filesystem=s3(), format="parquet")
    df = dataset.to_table(filter=flt, columns=columns).to_pandas()
    gdf = gpd.GeoDataFrame(df, geometry=shapely.from_wkb(df.pop("geometry")), crs="EPSG:4326")
    print(f"  {theme}/{type_}: {len(gdf)} rows")
    gdf.to_parquet(path)
    return gdf[columns]


def dm(coords):
    """UTM metres -> whole decimetres from the window corner."""
    a = np.asarray(coords, dtype="float64")[:, :2]
    return np.round((a - (E0, N0)) * 10).astype(int)


def primary(names):
    if isinstance(names, dict) and names.get("primary"):
        return str(names["primary"]).strip()
    return None


class Table:
    """Small string -> index table."""
    def __init__(self):
        self.items, self.index = [], {}

    def __call__(self, value):
        if value is None or (isinstance(value, float) and np.isnan(value)):
            return -1
        if value not in self.index:
            self.index[value] = len(self.items)
            self.items.append(value)
        return self.index[value]


def rings_of(poly):
    """Rings of a polygon as decimetre arrays, without the closing point or repeats."""
    out = []
    for ring in [poly.exterior, *poly.interiors]:
        pts = dm(ring.coords)[:-1]
        keep = np.ones(len(pts), bool)
        keep[1:] = np.any(pts[1:] != pts[:-1], axis=1)
        pts = pts[keep]
        if len(pts) > 1 and np.all(pts[0] == pts[-1]):
            pts = pts[:-1]
        if len(pts) < 3:
            if not out:
                return []          # the outer ring collapsed: no polygon left
            continue
        out.append(pts)
    return out


def triangulate(rings):
    verts = np.vstack(rings).astype("float64")
    ends = np.cumsum([len(r) for r in rings]).astype("uint32")
    return earcut.triangulate_float64(verts, ends).astype(int)


def build_buildings():
    bld = read_overture("buildings", "building",
                        ["id", "names", "class", "subtype", "height", "num_floors", "sources", "geometry"])
    bld = bld[bld.geom_type.isin(["Polygon", "MultiPolygon"])].to_crs(UTM)
    bld = bld[bld.geometry.representative_point().within(WINDOW)]
    classes = Table()
    out = {k: [] for k in ("xy", "rn", "rs", "tri", "tn", "h", "hs", "fl", "cls", "src", "area", "id")}
    names, nvert = {}, 0
    for row in bld.itertuples():
        polys = list(row.geometry.geoms) if isinstance(row.geometry, MultiPolygon) else [row.geometry]
        for poly in polys:
            rings = rings_of(poly)
            if not rings:
                continue
            tri = triangulate(rings)
            if len(tri) == 0:
                continue
            i = len(out["h"])
            floors = int(row.num_floors) if row.num_floors == row.num_floors and row.num_floors else 0
            if row.height == row.height and row.height:
                h, hs = float(row.height), 0
            elif floors:
                h, hs = floors * FLOOR_M, 1
            else:
                h, hs = DEFAULT_FLOORS * FLOOR_M, 2
            out["xy"] += np.vstack(rings).ravel().tolist()
            out["rn"].append(len(rings))
            out["rs"] += [len(r) for r in rings]
            out["tri"] += (tri + nvert).tolist()
            out["tn"].append(len(tri) // 3)
            nvert += sum(len(r) for r in rings)
            out["h"].append(round(h * 10))
            out["hs"].append(hs)
            out["fl"].append(floors)
            out["cls"].append(classes(row._3 if isinstance(row._3, str) else None))
            dataset = row.sources[0]["dataset"] if row.sources is not None and len(row.sources) else ""
            out["src"].append(0 if dataset == "OpenStreetMap" else 1)
            out["area"].append(round(poly.area))
            out["id"].append(row.id)
            name = primary(row.names)
            if name:
                names[i] = name
    out.update(n=len(out["h"]), classes=classes.items, names=names)
    return out


def build_network():
    seg = read_overture("transportation", "segment",
                        ["id", "names", "subtype", "class", "connectors", "road_surface", "speed_limits", "geometry"])
    con = read_overture("transportation", "connector", ["id", "geometry"])
    seg = seg[(seg["subtype"] == "road") & seg.geom_type.isin(["LineString"])].to_crs(UTM)
    seg = seg[seg.intersects(WINDOW)]
    con = con.to_crs(UTM)
    con_xy = {i: (g.x, g.y) for i, g in zip(con["id"], con.geometry)}

    classes, names, surfaces = Table(), Table(), Table()
    node_index, node_xy = {}, []
    links = {k: [] for k in ("xy", "len", "a", "b", "cls", "name", "surf", "kmh", "drive", "seg")}
    seg_ids = []

    def node(key, xy):
        if key not in node_index:
            node_index[key] = len(node_xy)
            node_xy.append(xy)
        return node_index[key]

    def speed(limits):
        if limits is None or not len(limits):
            return 0
        ms = limits[0].get("max_speed")
        if not ms or ms.get("value") is None:
            return 0
        return round(ms["value"] * (1.609344 if ms.get("unit") == "mph" else 1))

    def surface(s):
        return s[0].get("value") if s is not None and len(s) else None

    for row in seg.itertuples():
        pts = np.asarray(row.geometry.coords)[:, :2]
        cuts = {0, len(pts) - 1}
        at_vertex = {}
        for c in (row.connectors if row.connectors is not None else []):
            xy = con_xy.get(c["connector_id"])
            if xy is None:
                continue
            k = int(np.argmin(np.hypot(pts[:, 0] - xy[0], pts[:, 1] - xy[1])))
            cuts.add(k)
            at_vertex[k] = c["connector_id"]
        cuts = sorted(cuts)
        si = len(seg_ids)
        used = False
        for k0, k1 in zip(cuts[:-1], cuts[1:]):
            part = pts[k0:k1 + 1]
            inside = (part[:, 0] >= E0) & (part[:, 0] <= E0 + WIDTH) & (part[:, 1] >= N0) & (part[:, 1] <= N0 + HEIGHT)
            ends = [at_vertex.get(k0), at_vertex.get(k1)]
            pieces = [(part, ends)]
            if not inside.all():
                if not inside.any() and not LineString(part).intersects(WINDOW):
                    continue
                clipped = LineString(part).intersection(WINDOW)
                geoms = [clipped] if clipped.geom_type == "LineString" else list(getattr(clipped, "geoms", []))
                pieces = []
                for g in geoms:
                    if g.geom_type != "LineString" or g.length < 0.5:
                        continue
                    p = np.asarray(g.coords)[:, :2]
                    e = [ends[0] if np.allclose(p[0], part[0]) else None,
                         ends[1] if np.allclose(p[-1], part[-1]) else None]
                    pieces.append((p, e))
            for p, e in pieces:
                d = dm(p)
                keep = np.ones(len(d), bool)
                keep[1:] = np.any(d[1:] != d[:-1], axis=1)
                d = d[keep]
                if len(d) < 2:
                    continue
                a = node(e[0] or ("cut", tuple(d[0])), tuple(d[0]))
                b = node(e[1] or ("cut", tuple(d[-1])), tuple(d[-1]))
                d[0], d[-1] = node_xy[a], node_xy[b]       # ends sit exactly on their nodes
                links["xy"] += d.ravel().tolist()
                links["len"].append(len(d))
                links["a"].append(a)
                links["b"].append(b)
                cls = row._4 if isinstance(row._4, str) else "unknown"
                links["cls"].append(classes(cls))
                links["name"].append(names(primary(row.names)))
                links["surf"].append(surfaces(surface(row.road_surface)))
                links["kmh"].append(speed(row.speed_limits))
                links["drive"].append(1 if cls in DRIVABLE else 0)
                links["seg"].append(si)
                used = True
        if used:
            seg_ids.append(row.id)
    deg = Counter()
    for a, b, d in zip(links["a"], links["b"], links["drive"]):
        if d:
            deg[a] += 1
            deg[b] += 1
    links.update(n=len(links["a"]), classes=classes.items, names=names.items, surfaces=surfaces.items, ids=seg_ids)
    nodes = {"n": len(node_xy), "xy": [int(v) for xy in node_xy for v in xy],
             "deg": [deg.get(i, 0) for i in range(len(node_xy))]}
    return links, nodes


def build_pois():
    poi = read_overture("places", "place", ["id", "names", "basic_category", "confidence", "geometry"]).to_crs(UTM)
    poi = poi[poi.within(WINDOW)]
    cats = Table()
    out = {"xy": [], "name": [], "cat": [], "conf": [], "id": []}
    for row in poi.itertuples():
        name = primary(row.names)
        if not name:
            continue
        out["xy"] += dm([(row.geometry.x, row.geometry.y)])[0].tolist()
        out["name"].append(name)
        out["cat"].append(cats(row.basic_category if isinstance(row.basic_category, str) else "other"))
        out["conf"].append(round(float(row.confidence), 2))
        out["id"].append(row.id)
    out.update(n=len(out["name"]), cats=cats.items)
    return out


def build_land():
    water = read_overture("base", "water", ["id", "subtype", "class", "geometry"])
    ocean = water[(water["class"] == "ocean") & water.geom_type.isin(["Polygon", "MultiPolygon"])].to_crs(UTM)
    land = WINDOW.difference(ocean.union_all().buffer(0)).simplify(LAND_SIMPLIFY_M)
    polys = [p for p in (land.geoms if isinstance(land, MultiPolygon) else [land]) if isinstance(p, Polygon) and p.area > 200]
    out = {"xy": [], "rs": [], "tri": []}
    nvert = 0
    for poly in polys:
        rings = rings_of(poly)
        if not rings:
            continue
        out["tri"] += (triangulate(rings) + nvert).tolist()
        out["xy"] += np.vstack(rings).ravel().tolist()
        out["rs"] += [len(r) for r in rings]
        nvert += sum(len(r) for r in rings)
    out["km2"] = round(sum(p.area for p in polys) / 1e6, 2)
    return out


def lonlat_fit():
    """Cubic polynomial from window metres to lon/lat, and its worst error in metres."""
    inv = Transformer.from_crs(UTM, "EPSG:4326", always_xy=True)
    gx, gy = np.meshgrid(np.linspace(0, WIDTH, 41), np.linspace(0, HEIGHT, 66))
    x, y = gx.ravel(), gy.ravel()
    lon, lat = inv.transform(x + E0, y + N0)
    u, v = x / 1000, y / 1000
    terms = [(i, j) for i in range(4) for j in range(4 - i)]
    A = np.stack([u ** i * v ** j for i, j in terms], axis=1)
    lon0, lat0 = lon.mean(), lat.mean()
    cx = np.linalg.lstsq(A, lon - lon0, rcond=None)[0]
    cy = np.linalg.lstsq(A, lat - lat0, rcond=None)[0]
    fwd = Transformer.from_crs("EPSG:4326", UTM, always_xy=True)
    rx, ry = np.random.default_rng(1).uniform(0, WIDTH, 4000), np.random.default_rng(2).uniform(0, HEIGHT, 4000)
    B = np.stack([(rx / 1000) ** i * (ry / 1000) ** j for i, j in terms], axis=1)
    ex, ey = fwd.transform(B @ cx + lon0, B @ cy + lat0)
    err = float(np.max(np.hypot(ex - rx - E0, ey - ry - N0)))
    return {"terms": terms, "lon0": lon0, "lat0": lat0, "lon": cx.tolist(), "lat": cy.tolist(),
            "max_error_m": round(err, 4)}


def main():
    print("buildings")
    buildings = build_buildings()
    print("network")
    links, nodes = build_network()
    print("places")
    pois = build_pois()
    print("land")
    land = build_land()
    fit = lonlat_fit()

    hs = Counter(buildings["hs"])
    drive_deg = Counter(d for d in nodes["deg"])
    meta = {
        "name": "Dakhla",
        "generated": datetime.date.today().isoformat(),
        "overture_release": OVERTURE_RELEASE,
        "crs": UTM, "origin": [E0, N0], "size": [WIDTH, HEIGHT], "unit": "dm",
        "lonlat": fit,
        "floor_m": FLOOR_M, "default_floors": DEFAULT_FLOORS,
        "stats": {
            "buildings": buildings["n"],
            "height_mapped": hs[0], "height_from_floors": hs[1], "height_assumed": hs[2],
            "footprint_km2": round(sum(buildings["area"]) / 1e6, 2),
            "footprints_osm": buildings["src"].count(0), "footprints_ml": buildings["src"].count(1),
            "links": links["n"], "segments": len(links["ids"]),
            "road_km": round(sum(float(np.hypot(*np.diff(np.asarray(links["xy"][s:s + 2 * n]).reshape(-1, 2), axis=0).T).sum())
                                 for s, n in zip(np.cumsum([0] + [2 * l for l in links["len"][:-1]]), links["len"])) / 1e4, 1),
            "nodes": nodes["n"],
            "intersections": sum(v for k, v in drive_deg.items() if k >= 3),
            "pois": pois["n"], "land_km2": land["km2"],
        },
    }
    path = os.path.join(OUT, "dakhla.json")
    with open(path, "w") as f:
        json.dump({"meta": meta, "buildings": buildings, "links": links, "nodes": nodes, "pois": pois, "land": land},
                  f, ensure_ascii=False, separators=(",", ":"))
    print(json.dumps(meta["stats"], indent=1))
    print(f"lon/lat fit: worst error {fit['max_error_m']} m")
    print(f"wrote dakhla.json ({os.path.getsize(path) / 1024:.0f} kB)")


if __name__ == "__main__":
    main()
