"""RABAT, step 3 of the skill: read the input into numbers.

The skill's HOMETOWN build asks OpenStreetMap's Overpass server for its box. This build reads the same
box from the Overture Maps release on S3 (GeoParquet, anonymous), as the other pipelines of this
repository do: Overture carries the OpenStreetMap geometry plus machine-detected footprints, which
matters in the medinas of Rabat and Salé, where few houses are mapped by hand.

The output has the shape of an Overpass answer (elements with OSM-style tags and lat/lon geometry),
so prep_a.py reads it the way HOMETOWN's reads Overpass:

    osm/buildings.json   footprints and building parts, heights where the map has them
    osm/roads.json       streets cut at bridges and tunnels
    osm/nature.json      water, parks, woods, sand, piers, trees
    osm/rail.json        tram and rail
    osm/rels.json        polygons with holes, with their member rings
    osm/frame.json       the slab: centre, rotation, size, pin

Run: python fetch_overture.py [--force]
Map data (c) OpenStreetMap contributors, Overture Maps Foundation, Microsoft. ODbL / CDLA.
"""
from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

import numpy as np
import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.parquet as pq
import s3fs
import shapely
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Polygon
from shapely.ops import substring

HERE = Path(__file__).resolve().parent
OUT = HERE / "osm"
CACHE = OUT / "cache"
CACHE.mkdir(parents=True, exist_ok=True)

OVERTURE_RELEASE = "2026-11-18.0"
S3_ROOT = f"overturemaps-us-west-2/release/{OVERTURE_RELEASE}"

# ------------------------------------------------------------------ the slab
# u runs along Avenue Mohammed V, from the ocean towards the Sunna mosque; v is 90 degrees clockwise of it.
FRAME = json.loads((HERE / "frame.json").read_text(encoding="utf-8"))
LAT0, LON0 = FRAME["lat0"], FRAME["lon0"]
ROT = math.radians(FRAME["rot_deg"])
KX = 111.19 * math.cos(math.radians(LAT0)) * 1000.0  # metres per degree of longitude
KY = 111.19 * 1000.0
U0, U1 = (x * 1000.0 for x in FRAME["u"])
V0, V1 = (x * 1000.0 for x in FRAME["v"])
METERS_PER_FLOOR = 3.2


def uv_to_ll(u, v):
    x = u * math.sin(ROT) + v * math.cos(ROT)
    y = u * math.cos(ROT) - v * math.sin(ROT)
    return LAT0 + y / KY, LON0 + x / KX


def slab_polygon(pad):
    c = [uv_to_ll(u, v) for u, v in ((U0 - pad, V0 - pad), (U0 - pad, V1 + pad), (U1 + pad, V1 + pad), (U1 + pad, V0 - pad))]
    return Polygon([(lo, la) for la, lo in c])


SLAB = slab_polygon(60.0)
FAR = slab_polygon(900.0)  # water and green run past the edge so the slab is cut cleanly
BX0, BY0, BX1, BY1 = FAR.bounds


def read(theme, type_):
    """One Overture layer, cut to the box around the slab, cached on disk as parquet."""
    path = CACHE / f"{type_}.parquet"
    if path.exists() and "--force" not in sys.argv:
        return pq.read_table(path).to_pandas()
    flt = ((pc.field("bbox", "xmin") < BX1) & (pc.field("bbox", "xmax") > BX0)
           & (pc.field("bbox", "ymin") < BY1) & (pc.field("bbox", "ymax") > BY0))
    fs = s3fs.S3FileSystem(anon=True)
    data = ds.dataset(f"{S3_ROOT}/theme={theme}/type={type_}/", filesystem=fs, format="parquet")
    table = data.to_table(filter=flt)
    pq.write_table(table, path)
    print(f"{theme}/{type_}: {table.num_rows} rows", flush=True)
    return table.to_pandas()


def num_id(uuid):
    return int(re.sub(r"[^0-9a-f]", "", str(uuid))[:12] or "0", 16)


ARABIC = re.compile(r"[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]")
TIFINAGH = re.compile(r"[ⴰ-⵿]+")


def names_of(names):
    """(latin, arabic) from an Overture names struct. Rabat's map names are often both at once."""
    if names is None or not isinstance(names, dict):
        return None, None
    primary = names.get("primary")
    common = names.get("common")
    common = dict(common) if common is not None and not isinstance(common, dict) else (common or {})
    fr = common.get("fr") or common.get("en")
    ar = common.get("ar")
    if not primary and not fr:
        return None, ar
    text = TIFINAGH.sub(" ", primary or fr)
    latin = " ".join(w for w in text.split() if not ARABIC.search(w)).strip(" -–/")
    arabic = " ".join(w for w in text.split() if ARABIC.search(w)).strip()
    return (fr or latin or None), (ar or arabic or None)


def ring(coords):
    return [{"lat": round(y, 7), "lon": round(x, 7)} for x, y, *_ in coords]


def polygons(geom):
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return list(geom.geoms)
    if hasattr(geom, "geoms"):
        return [p for g in geom.geoms for p in polygons(g)]
    return []


def present(v):
    return v is not None and not (isinstance(v, float) and math.isnan(v))


RELS = []
_next = [1]


def new_id():
    _next[0] += 1
    return _next[0]


def area_elements(poly, tags, holes=True):
    """A polygon as an Overpass way, or as a multipolygon relation (also kept, with its rings, for rels.json)."""
    eid = new_id()
    if not holes or not poly.interiors:
        return [{"type": "way", "id": eid, "tags": tags, "geometry": ring(poly.exterior.coords)}]
    members = [{"type": "way", "role": "outer", "geometry": ring(poly.exterior.coords)}]
    members += [{"type": "way", "role": "inner", "geometry": ring(i.coords)} for i in poly.interiors]
    rel = {"type": "relation", "id": eid, "tags": {**tags, "type": "multipolygon"}, "members": members}
    RELS.append(rel)
    return [{"type": "relation", "id": eid, "tags": rel["tags"]}]


def write(name, elements):
    path = OUT / f"{name}.json"
    path.write_text(json.dumps({"elements": elements}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{name}.json: {len(elements)} elements, {path.stat().st_size / 1e6:.1f} MB", flush=True)


def metres(geom):
    return shapely.transform(geom, lambda c: np.column_stack([(c[:, 0] - LON0) * KX, (c[:, 1] - LAT0) * KY]))


def degrees(geom):
    return shapely.transform(geom, lambda c: np.column_stack([c[:, 0] / KX + LON0, c[:, 1] / KY + LAT0]))


# ------------------------------------------------------------------ buildings
LOW = {"house", "detached", "semidetached_house", "terrace", "bungalow", "hut", "cabin", "shed", "garage", "garages",
       "roof", "kiosk", "service", "carport", "greenhouse", "static_caravan", "farm_auxiliary", "toilets"}
DEFAULT_BY_CLASS = {
    "apartments": 16, "residential": 12, "commercial": 14, "office": 18, "hotel": 20, "retail": 8, "school": 9,
    "university": 12, "college": 10, "hospital": 14, "public": 12, "government": 14, "civic": 12, "mosque": 9,
    "church": 14, "cathedral": 18, "train_station": 12, "industrial": 8, "warehouse": 8, "stadium": 16,
}
EXTRA = (("min_height", "min_height"), ("facade_color", "building:colour"), ("facade_material", "building:material"),
         ("roof_shape", "roof:shape"), ("roof_color", "roof:colour"), ("roof_height", "roof:height"))


def buildings():
    df = read("buildings", "building")
    geoms = shapely.from_wkb(df.geometry.values)
    cent = shapely.centroid(geoms)
    keep = shapely.contains(SLAB, cent)
    df, geoms, cent = df[keep].reset_index(drop=True), geoms[keep], cent[keep]
    cx = (shapely.get_x(cent) - LON0) * KX
    cy = (shapely.get_y(cent) - LAT0) * KY

    # measured: the map carries a height or a floor count. Everything else is an estimate and is marked as one.
    known = np.full(len(df), np.nan)
    for i, (h, f) in enumerate(zip(df.height.values, df.num_floors.values)):
        if present(h) and 2 < h < 400:
            known[i] = float(h)
        elif present(f) and 0 < f < 80:
            known[i] = float(f) * METERS_PER_FLOOR + 1.0
    medinas = [(m["lon"], m["lat"], m["radius"], m["height"]) for m in FRAME.get("low_districts", [])]
    have = np.where(~np.isnan(known) & (known < 60))[0]
    cell = 200.0
    grid = {}
    for i in have:
        grid.setdefault((int(cx[i] // cell), int(cy[i] // cell)), []).append(i)
    est = np.zeros(len(df), dtype=bool)
    height = known.copy()
    area = shapely.area(metres(geoms))
    for i in range(len(df)):
        if not np.isnan(known[i]):
            continue
        est[i] = True
        cls = df["class"].values[i]
        gx, gy = int(cx[i] // cell), int(cy[i] // cell)
        near = [j for dx in (-1, 0, 1) for dy in (-1, 0, 1) for j in grid.get((gx + dx, gy + dy), [])
                if (cx[j] - cx[i]) ** 2 + (cy[j] - cy[i]) ** 2 < 260 ** 2]
        around = float(np.median(known[near])) if len(near) >= 4 else 10.5
        if cls in LOW:
            h = min(around, 7.5)
        elif cls in DEFAULT_BY_CLASS:
            h = 0.5 * around + 0.5 * DEFAULT_BY_CLASS[cls]
        else:
            h = around
        if area[i] < 45:
            h = min(h, 6.5)
        lon, lat = shapely.get_x(cent[i]), shapely.get_y(cent[i])
        for mlon, mlat, radius, mh in medinas:
            if ((lon - mlon) * KX) ** 2 + ((lat - mlat) * KY) ** 2 < radius ** 2:
                h = min(h, mh)
        jitter = ((num_id(df.id.values[i]) * 2654435761) % 1000) / 1000.0  # a storey up or down, the same on every run
        h += (jitter - 0.5) * 2 * METERS_PER_FLOOR
        height[i] = max(3.2, round(h / METERS_PER_FLOOR) * METERS_PER_FLOOR + 0.6)

    for fix in FRAME.get("corrections", []):  # heights the map gets wrong, each with its reason in frame.json
        fx, fy = (fix["near"][1] - LON0) * KX, (fix["near"][0] - LAT0) * KY
        for i in np.where((np.hypot(cx - fx, cy - fy) < 150.0) & (area > fix["min_area"]))[0]:
            height[i], est[i] = fix["height"], True
            print(f"  corrected: {df['class'].values[i]} of {area[i]:.0f} m2 set to {fix['height']} m")

    out = []
    n_osm = 0
    for i, g in enumerate(geoms):
        row = df.iloc[i]
        if row.get("is_underground") is True:
            continue
        latin, arabic = names_of(row["names"])
        src = row["sources"][0]["dataset"] if row["sources"] is not None and len(row["sources"]) else ""
        tags = {"building": row["class"] if present(row["class"]) else "yes"}
        if est[i]:
            tags["est_height"] = round(float(height[i]), 1)
        else:
            tags["height"] = round(float(height[i]), 1)
        if "OpenStreetMap" in src:
            n_osm += 1
        else:
            tags["ml"] = 1
        if latin:
            tags["name"] = latin
        if arabic:
            tags["name:ar"] = arabic
        for key, tag in EXTRA:
            if present(row[key]):
                tags[tag] = row[key] if isinstance(row[key], str) else round(float(row[key]), 1)
        for poly in polygons(g):
            out += area_elements(poly, tags)

    parts = read("buildings", "building_part")
    pg = shapely.from_wkb(parts.geometry.values)
    pkeep = shapely.contains(SLAB, shapely.centroid(pg))
    n_parts = 0
    for i in np.where(pkeep)[0]:
        row = parts.iloc[i]
        tags = {"building:part": "yes"}
        if present(row["height"]):
            tags["height"] = round(float(row["height"]), 1)
        elif present(row["num_floors"]):
            tags["building:levels"] = int(row["num_floors"])
        for key, tag in EXTRA:
            if present(row[key]):
                tags[tag] = row[key] if isinstance(row[key], str) else round(float(row[key]), 1)
        for poly in polygons(pg[i]):
            out += area_elements(poly, tags)
            n_parts += 1
    write("buildings", out)
    print(f"  footprints {len(df)} ({n_osm} mapped by hand in OpenStreetMap, {len(df) - n_osm} machine-detected), parts {n_parts}")
    print(f"  heights: {int((~est).sum())} carry a height or a floor count, {int(est.sum())} estimated")
    return dict(footprints=int(len(df)), osm=int(n_osm), ml=int(len(df) - n_osm), measured=int((~est).sum()))


# ------------------------------------------------------------------ roads and rails
def flag_ranges(rules, wanted):
    out = []
    if rules is None:
        return out
    for rule in rules:
        values = rule.get("values")
        if values is None or wanted not in list(values):
            continue
        between = rule.get("between")
        out.append((0.0, 1.0) if between is None else (float(between[0]), float(between[1])))
    return out


def level_ranges(rules):
    out = []
    if rules is None:
        return out
    for rule in rules:
        between = rule.get("between")
        a, b = (0.0, 1.0) if between is None else (float(between[0]), float(between[1]))
        out.append((a, b, int(rule.get("value") or 0)))
    return out


def one_way(restrictions):
    if restrictions is None:
        return None
    for r in restrictions:
        when = r.get("when") or {}
        if r.get("access_type") != "denied" or r.get("between") is not None:
            continue
        if any(when.get(k) is not None for k in ("mode", "using", "vehicle", "during", "recognized")):
            continue
        if when.get("heading") == "backward":
            return "yes"
        if when.get("heading") == "forward":
            return "-1"
    return None


def roads():
    df = read("transportation", "segment")
    geoms = shapely.from_wkb(df.geometry.values)
    hit = shapely.intersects(SLAB, geoms)
    out, rails = [], []
    for i in np.where(hit)[0]:
        g = geoms[i]
        row = df.iloc[i]
        if g.geom_type != "LineString":
            continue
        latin, arabic = names_of(row["names"])
        if row["subtype"] == "rail":
            kind = "tram" if row["class"] == "tram" else "rail" if row["class"] in ("standard_gauge", "narrow_gauge") else None
            if kind and not flag_ranges(row["rail_flags"], "is_tunnel"):
                tags = {"railway": kind}
                if flag_ranges(row["rail_flags"], "is_bridge"):
                    tags["bridge"] = "yes"
                rails.append({"type": "way", "id": new_id(), "tags": tags, "geometry": ring(g.coords)})
            continue
        if row["subtype"] != "road":
            continue
        cls = row["class"]
        sub = row["subclass"] if present(row["subclass"]) else None
        tags = {"highway": cls}
        if sub == "link" and cls in ("motorway", "trunk", "primary", "secondary", "tertiary"):
            tags["highway"] = cls + "_link"
        if latin:
            tags["name"] = latin
        if arabic:
            tags["name:ar"] = arabic
        ow = one_way(row["access_restrictions"])
        if ow:
            tags["oneway"] = ow
        bridge, tunnel = flag_ranges(row["road_flags"], "is_bridge"), flag_ranges(row["road_flags"], "is_tunnel")
        level = level_ranges(row["level_rules"])
        cuts = sorted({0.0, 1.0, *[v for a, b in bridge + tunnel for v in (a, b)], *[v for a, b, _ in level for v in (a, b)]})
        cuts = [c for k, c in enumerate(cuts) if k == 0 or c - cuts[k - 1] > 1e-4]
        for k in range(len(cuts) - 1):
            a, b = cuts[k], cuts[k + 1]
            mid = (a + b) / 2
            piece = g if len(cuts) == 2 else substring(g, a, b, normalized=True)
            if piece.is_empty or piece.geom_type != "LineString" or len(piece.coords) < 2:
                continue
            t = dict(tags)
            if any(p <= mid <= q for p, q in bridge):
                t["bridge"] = "yes"
            if any(p <= mid <= q for p, q in tunnel):
                t["tunnel"] = "yes"
            lv = [v for p, q, v in level if p <= mid <= q]
            if lv:
                t["layer"] = lv[0]
            out.append({"type": "way", "id": new_id(), "tags": t, "geometry": ring(piece.coords)})
    write("roads", out)
    write("rail", rails)


# ------------------------------------------------------------------ water, green, sand, piers, trees
LAND_USE = {
    "park": {"leisure": "park"}, "garden": {"leisure": "garden"}, "flowerbed": {"leisure": "garden"}, "grass": {"landuse": "grass"},
    "village_green": {"landuse": "grass"}, "pitch": {"leisure": "pitch"}, "playground": {"leisure": "playground"},
    "golf_course": {"leisure": "park"}, "cemetery": {"landuse": "cemetery"}, "recreation_ground": {"landuse": "recreation_ground"},
}
LAND = {
    "forest": {"natural": "wood"}, "wood": {"natural": "wood"}, "scrub": {"natural": "scrub"}, "grassland": {"natural": "grassland"},
    "beach": {"natural": "beach"}, "sand": {"natural": "beach"},
}


def nature():
    out = []
    water = read("base", "water")
    n_w = 0
    for g, cls in zip(shapely.from_wkb(water.geometry.values), water["class"].values):
        if cls in ("swimming_pool", "fountain"):
            continue
        for poly in polygons(shapely.intersection(g, FAR)):
            out += area_elements(poly, {"natural": "water", "water": cls})
            n_w += 1
    land = read("base", "land")
    n_tree = 0
    for g, cls in zip(shapely.from_wkb(land.geometry.values), land["class"].values):
        if cls == "tree" and g.geom_type == "Point":
            if SLAB.contains(g):
                out.append({"type": "node", "id": new_id(), "lat": round(g.y, 7), "lon": round(g.x, 7), "tags": {"natural": "tree"}})
                n_tree += 1
        elif cls in LAND:
            for poly in polygons(shapely.intersection(g, FAR)):
                out += area_elements(poly, dict(LAND[cls]), holes=False)
    use = read("base", "land_use")
    for g, cls in zip(shapely.from_wkb(use.geometry.values), use["class"].values):
        if cls in LAND_USE:
            for poly in polygons(shapely.intersection(g, FAR)):
                out += area_elements(poly, dict(LAND_USE[cls]), holes=False)
    infra = read("base", "infrastructure")
    for g, cls in zip(shapely.from_wkb(infra.geometry.values), infra["class"].values):
        if cls in ("pier", "breakwater", "groyne", "quay"):
            tag = {"man_made": "pier" if cls == "quay" else cls}
            if g.geom_type in ("Polygon", "MultiPolygon"):
                for poly in polygons(g):
                    out.append({"type": "way", "id": new_id(), "tags": tag, "geometry": ring(poly.exterior.coords)})
            elif g.geom_type == "LineString":
                out.append({"type": "way", "id": new_id(), "tags": tag, "geometry": ring(g.coords)})
    write("nature", out)
    print(f"  water polygons {n_w}, mapped trees {n_tree}")
    # the ramparts: the Almohad and Andalusian walls and their towers, as low ochre parts beside the buildings
    walls = []
    n_wall = 0
    for g, cls in zip(shapely.from_wkb(infra.geometry.values), infra["class"].values):
        if cls not in ("city_wall", "defensive") or not g.intersects(SLAB):
            continue
        m = metres(g)
        if cls == "city_wall":
            shape, h = m.buffer(1.5, cap_style="flat", join_style="mitre"), 8.5
        else:
            shape, h = (m if m.geom_type == "Polygon" else m.buffer(4.0, cap_style="square")), 11.0
        for poly in polygons(degrees(shape)):
            if SLAB.contains(poly.centroid):
                walls += area_elements(poly, {"building:part": "yes", "rampart": cls, "height": h, "building:colour": "#b26a3e"})
                n_wall += 1
    write("walls", walls)
    print(f"  rampart pieces {n_wall}")


def main():
    stats = buildings()
    roads()
    nature()
    write("rels", RELS)
    frame = dict(FRAME, kx=KX / 1000.0, ky=KY / 1000.0, release=OVERTURE_RELEASE, counts=stats,
                 attribution="Map data (c) OpenStreetMap contributors, Overture Maps Foundation, Microsoft")
    (OUT / "frame.json").write_text(json.dumps(frame, indent=1, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
