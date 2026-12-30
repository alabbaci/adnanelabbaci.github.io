# SPDX-License-Identifier: MIT
"""Step 4. What the 3D model and the simulation draw: buildings, parks, roads, water, green, ground image.

Same compact format as the original app's Amsterdam layers (integer 1e-5° steps from an origin "o").
Nothing is filled in: a neighbourhood missing from the open building maps stays empty.
There are no transit layers, because no city bus network was running when this was built.
"""
import json
import time

import geopandas as gpd
import numpy as np
import rasterio
import requests
from PIL import Image
from rasterio.transform import from_bounds
from rasterio.vrt import WarpedVRT
from shapely import make_valid
from shapely.geometry import MultiPolygon, Polygon, box, mapping
from shapely.ops import linemerge, unary_union
from geo import SPATIAL, UTM, districts, dump, overture
from values import GREEN, STOREYS
from builtup import API, GDAL, call

OUT = SPATIAL / "layers"
ROAD_CLASS = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 2, "tertiary": 3,
              "residential": 4, "unclassified": 4, "living_street": 4, "service": 4, "track": 4}
FLOOR_M = 3.2
GROUND = (-16.03, 23.555, -15.745, 23.955)     # what the simulation's camera can see
# the Sentinel-2 images behind the ground picture: one pass, 9 December 2026, no cloud over the city
SCENE_DAY = "2026-12-09"


def parts(g):
    if g.is_empty:
        return []
    return [p for p in (g.geoms if hasattr(g, "geoms") else [g]) if isinstance(p, Polygon) and not p.is_empty]


def main():
    d = districts()
    city = d.geometry.union_all()
    ll = lambda g: gpd.GeoSeries([g], crs=UTM).to_crs(4326).iloc[0]
    rnd = lambda g: json.loads(json.dumps(mapping(g)), parse_float=lambda s: round(float(s), 5))

    # buildings: every mapped footprint inside the commune; floors where mapped, else the usual two
    b = overture("buildings", "building", ["names", "class", "subtype", "height", "num_floors", "sources"])
    b["pt"] = b.representative_point()
    j = gpd.sjoin(b.set_geometry("pt").drop(columns="id"), d[["id", "geometry"]], predicate="within")
    b = b.loc[j.index].assign(did=j["id"]).to_crs(4326)
    count, floors = 0, 0
    for did, grp in b.groupby("did"):
        o = [round(float(v), 6) for v in grp.total_bounds[:2]]
        q = lambda r: [v for x, y in r.coords[:-1] for v in (round((x - o[0]) * 1e5), round((y - o[1]) * 1e5))]
        rows = []
        for r in grp.itertuples():
            h = r.height if np.isfinite(r.height or np.nan) else (r.num_floors if np.isfinite(r.num_floors or np.nan) else STOREYS) * FLOOR_M
            floors += bool(np.isfinite(r.num_floors or np.nan) or np.isfinite(r.height or np.nan))
            for p in parts(r.geometry.simplify(0.000008)):
                if len(p.exterior.coords) >= 4:
                    rows.append([round(float(h), 1), q(p.exterior), *[q(i) for i in p.interiors]])
        dump(OUT / "buildings" / f"{did}.json", {"o": o, "b": rows})
        count += len(rows)
    for did in set(d["id"]) - set(b.did):
        dump(OUT / "buildings" / f"{did}.json", {"o": [0, 0], "b": []})

    use = overture("base", "land_use", ["names", "subtype", "class"])
    use = use[use.geom_type.isin(["Polygon", "MultiPolygon"])]
    green = use[use["class"].isin(GREEN)].geometry.union_all().intersection(city)
    dump(OUT / "parks.geojson", {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {}, "geometry": rnd(ll(p.simplify(0.5)))} for p in parts(green) if p.area > 60]})

    o = [round(GROUND[0], 5), round(GROUND[1], 5)]
    q = lambda c: [v for x, y in c for v in (round((x - o[0]) * 1e5), round((y - o[1]) * 1e5))]
    frame = gpd.GeoSeries([box(*GROUND)], crs=4326).to_crs(UTM).iloc[0]

    seg = overture("transportation", "segment", ["names", "subtype", "class", "road_flags"])
    seg = seg[(seg["subtype"] == "road") & seg["class"].isin(ROAD_CLASS)]
    near = city.buffer(1500)
    rows = []
    for cls in range(5):
        s = seg[seg["class"].map(ROAD_CLASS) == cls].geometry
        m = unary_union(list(s)).intersection(near if cls > 3 else frame)
        m = linemerge(m) if m.geom_type == "MultiLineString" else m
        for ln in getattr(m, "geoms", [m]):
            if ln.geom_type == "LineString" and ln.length > 5:
                rows.append([cls, 0, q(ll(ln.simplify(0.8)).coords)])
    dump(OUT / "twin" / "roads.json", {"o": o, "r": rows})

    # water: everything in the frame that is not land (the ocean and the bay), and mapped inland water
    land = unary_union([make_valid(g) for g in overture("base", "land", ["names", "subtype", "class"]).query("subtype == 'land'").geometry if g.geom_type in ("Polygon", "MultiPolygon")])
    w = overture("base", "water", ["names", "subtype", "class"])
    inland = w[w.geom_type.isin(["Polygon", "MultiPolygon"]) & ~w["subtype"].isin(["ocean"])]
    sea = unary_union([frame.difference(land.union(city)), *[make_valid(g).intersection(frame) for g in inland.geometry]])
    wp = [ll(p.simplify(2)) for p in parts(sea) if p.area > 400]
    dump(OUT / "twin" / "water.json", {"o": o, "p": [[q(p.exterior.coords[:-1]), *[q(r.coords[:-1]) for r in p.interiors]] for p in wp]})
    dump(OUT / "twin" / "green.json", {"o": o, "p": [[0, q(ll(p).exterior.coords[:-1]), *[q(r.coords[:-1]) for r in ll(p).interiors]] for p in parts(green.simplify(0.5)) if p.area > 60]})

    ground()
    print(f"buildings {count} ({floors} with a mapped height or floor count), roads {len(rows)}, water {len(wp)}, parks {len(parts(green))}")


# past the picture the ground is sea west of this line and desert east of it: the straight line between
# the two points where the Atlantic coast leaves the picture, south and north (lon, lat, lon, lat)
COAST = [-15.924, 23.555, -15.754, 23.955]


def ground():
    """the ground picture: true-colour Sentinel-2, drawn in Web Mercator"""
    items = call("POST", API + "stac/v1/search", json={"collections": ["sentinel-2-l2a"], "bbox": list(GROUND), "limit": 50,
                 "datetime": f"{SCENE_DAY}T00:00:00Z/{SCENE_DAY}T23:59:59Z"})["features"]
    token = call("GET", API + "sas/v1/token/sentinel-2-l2a")["token"]
    m = gpd.GeoSeries([box(*GROUND)], crs=4326).to_crs(3857).total_bounds
    width = 2400
    height = round(width * (m[3] - m[1]) / (m[2] - m[0]))
    out = np.zeros((3, height, width), "f4")
    for f in sorted(items, key=lambda f: f["properties"]["s2:nodata_pixel_percentage"]):
        for i, band in enumerate(("B04", "B03", "B02")):
            with rasterio.Env(**GDAL), rasterio.open(f"/vsicurl/{f['assets'][band]['href']}?{token}") as s, \
                    WarpedVRT(s, crs="EPSG:3857", transform=from_bounds(*m, width, height), width=width, height=height,
                              nodata=0, resampling=rasterio.enums.Resampling.bilinear) as v:
                a = v.read(1).astype("f4")
            out[i] = np.where(out[i] > 0, out[i], np.where(a > 0, (a - 1000) / 10000, 0))
    img = (np.clip(out / 0.42, 0, 1) ** 0.8 * 255).astype("u1").transpose(1, 2, 0)
    p = OUT / "twin"
    p.mkdir(parents=True, exist_ok=True)
    Image.fromarray(img).save(p / "basemap.jpg", quality=82, optimize=True, progressive=True)
    dump(p / "basemap.json", {"bounds": list(GROUND), "projection": "mercator", "width": width, "height": height,
                              "coast": COAST,
                              "attribution": f"Contains modified Copernicus Sentinel data {SCENE_DAY[:4]}"})
    print("ground picture:", [f["id"] for f in items], (out == 0).any(0).mean())


if __name__ == "__main__":
    main()
