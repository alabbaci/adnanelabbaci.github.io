"""Turn the cached Overture layers into the files the twin loads.

    data/scene.json   geometry in local metres: coast, land use, roads as a
                      routable graph, buildings, places, a 200 m indicator grid
    data/shore.png    distance to the shore (red) and Atlantic exposure (green),
                      used only to shade the water
    data/census.json  RGPH 2024 figures for the commune, with their source

Everything here is deterministic and offline: run 01_fetch_overture.py first.
"""
from __future__ import annotations

import json
import math
from collections import defaultdict
from datetime import datetime, timezone

import numpy as np
import pyarrow.parquet as pq
import shapely
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import substring, unary_union

from common import (BBOX, CACHE, CONTEXT_BBOX, DATA, M_PER_DEG_LAT, M_PER_DEG_LON, ORIGIN,
                    OVERTURE_RELEASE, to_xy)

# ---------------------------------------------------------------------------
# Assumptions. Each one is repeated in the viewer next to the figure it shapes.
# ---------------------------------------------------------------------------
STOREY_M = 3.2
DEFAULT_HEIGHT_M = 6.0          # two storeys: 94% of the height labels in Dakhla
LOW_HEIGHT_M = 3.2              # huts, roofs, greenhouses, bungalows
GRID_M = 200
MUNICIPAL_POPULATION = 161_723  # RGPH 2024, population municipale
NON_RESIDENTIAL = {"industrial", "school", "roof", "mosque", "greenhouse", "hotel", "public",
                   "retail", "grandstand", "church", "hut", "bungalow", "stilt_house"}
SPEED_KMH = {"primary": 60, "secondary": 50, "tertiary": 40, "unclassified": 40,
             "residential": 30, "living_street": 15, "service": 20, "track": 20, "unknown": 20}
DRIVABLE = set(SPEED_KMH)
ROAD_CLASSES = ["primary", "secondary", "tertiary", "unclassified", "residential",
                "living_street", "service", "track", "unknown", "pedestrian", "footway", "path"]
GREEN = {"park", "garden", "grass", "meadow", "orchard", "village_green", "flowerbed", "forest"}
# Overture places that were geocoded to the town centroid rather than a real address.
CENTROID_DUMP = (-15.9333, 23.7)

FLAT_KINDS = {  # (layer, class) -> kind drawn on the ground
    ("land", "beach"): "beach", ("land", "wetland"): "wetland", ("land", "reef"): "reef",
    ("water", "lagoon"): "water", ("water", "lake"): "water", ("water", "pond"): "water",
    ("water", "water"): "water", ("water", "swimming_pool"): "water",
    ("land_use", "residential"): "residential", ("land_use", "industrial"): "industrial",
    ("land_use", "commercial"): "commercial", ("land_use", "retail"): "commercial",
    ("land_use", "military"): "military", ("land_use", "school"): "school",
    ("land_use", "hospital"): "hospital", ("land_use", "cemetery"): "cemetery",
    ("land_use", "pitch"): "pitch", ("land_use", "stadium"): "pitch",
    ("land_use", "recreation_ground"): "pitch", ("land_use", "playground"): "green",
    ("land_use", "construction"): "construction", ("land_use", "pedestrian"): "plaza",
    ("land_use", "religious"): "religious", ("land_use", "camp_site"): "camp",
    ("land_use", "farmyard"): "farm",
    ("infrastructure", "airport"): "airport", ("infrastructure", "apron"): "apron",
    ("infrastructure", "parking"): "parking", ("infrastructure", "pier"): "pier",
    ("infrastructure", "breakwater"): "pier", ("infrastructure", "plant"): "industrial",
    ("infrastructure", "substation"): "industrial", ("infrastructure", "bus_station"): "parking",
    ("infrastructure", "helipad"): "apron",
}
for _c in GREEN:
    FLAT_KINDS[("land_use", _c)] = "green"


def rows(name: str) -> list[dict]:
    return pq.read_table(CACHE / f"{name}.parquet").to_pylist()


def project(geom):
    """WGS84 -> local metres (x east, y north)."""
    return shapely.transform(geom, lambda c: np.column_stack((
        (c[:, 0] - ORIGIN[0]) * M_PER_DEG_LON, (c[:, 1] - ORIGIN[1]) * M_PER_DEG_LAT)))


def name_of(row: dict) -> str | None:
    n = (row.get("names") or {}).get("primary")
    return n.strip() if n else None


def flat(coords, nd: int = 1) -> list[float]:
    out: list[float] = []
    for x, y in coords:
        out.append(round(x, nd))
        out.append(round(y, nd))
    return out


def ring(r, nd: int = 1) -> list[float]:
    return flat(list(r.coords)[:-1], nd)


def polygons(geom):
    if geom.is_empty:
        return []
    if geom.geom_type == "Polygon":
        return [geom]
    if geom.geom_type in ("MultiPolygon", "GeometryCollection"):
        return [g for g in geom.geoms if g.geom_type == "Polygon" and not g.is_empty]
    return []


def poly_json(p: Polygon, nd: int = 1) -> list[list[float]]:
    return [ring(p.exterior, nd)] + [ring(i, nd) for i in p.interiors if i.length > 8]


# ---------------------------------------------------------------------------
def build_land():
    ctx = project(box(*CONTEXT_BBOX))
    ocean = unary_union([shapely.make_valid(project(shapely.from_wkb(r["geometry"])))
                         for r in rows("water_context")])
    land = ctx.difference(ocean.buffer(0.5))
    detail = project(box(*BBOX)).buffer(1500)
    near = land.intersection(detail).simplify(2.5)
    far = land.difference(detail).simplify(40)
    parts = [p for p in polygons(near) if p.area > 200] + [p for p in polygons(far) if p.area > 20_000]
    return land, [poly_json(p) for p in parts]


def build_shore(land) -> dict:
    """Raster used by the water shader: R = distance to shore, G = open-ocean side."""
    size, half = 1024, 13_000.0
    px = 2 * half / size
    img = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(img)

    def to_px(coords):
        return [((x + half) / px, (half - y) / px) for x, y in coords]

    window = box(-half - 500, -half - 500, half + 500, half + 500)
    for p in polygons(land.intersection(window)):
        draw.polygon(to_px(p.exterior.coords), fill=255)
        for hole in p.interiors:
            draw.polygon(to_px(hole.coords), fill=0)
    mask = np.asarray(img) > 0
    dist = ndimage.distance_transform_edt(~mask) * px          # metres of water to the shore
    red = np.clip(dist / 1500.0, 0, 1)
    # The peninsula is the westernmost land in every row: water to its west is the
    # Atlantic (swell and surf), water to its east is the sheltered bay.
    exposed = np.ones_like(red)
    for r_i in range(size):
        cols = np.flatnonzero(mask[r_i])
        if cols.size:
            exposed[r_i, cols[0]:] = 0.0
    exposed = ndimage.gaussian_filter(exposed, 22)
    rgb = np.dstack([red, exposed, np.zeros_like(red)])
    out = Image.fromarray((rgb * 255).astype("uint8"), "RGB").filter(ImageFilter.GaussianBlur(0.8))
    out.save(DATA / "shore.png", optimize=True)
    return {"half": half, "range": 1500}


def build_flats() -> list[dict]:
    clip = project(box(*BBOX)).buffer(200)
    out = []
    for layer in ("land", "water", "land_use", "infrastructure"):
        for r in rows(layer):
            kind = FLAT_KINDS.get((layer, r["class"]))
            if not kind:
                continue
            geom = shapely.from_wkb(r["geometry"])
            if geom.geom_type not in ("Polygon", "MultiPolygon"):
                continue
            geom = shapely.make_valid(project(geom)).intersection(clip)
            for p in polygons(geom.simplify(0.8)):
                if p.area < 30:
                    continue
                item = {"k": kind, "p": poly_json(p)}
                if name_of(r):
                    item["n"] = name_of(r)
                out.append(item)
    return out


def build_airlines() -> list[dict]:
    out = []
    for r in rows("infrastructure"):
        if r["class"] in ("runway", "taxiway"):
            g = project(shapely.from_wkb(r["geometry"])).simplify(0.8)
            out.append({"k": r["class"], "p": flat(g.coords)})
    return out


def build_roads():
    """Split every segment at its connectors: the result is a routable graph."""
    node_id: dict[str, int] = {}
    node_xy: list[tuple[float, float]] = []
    names: list[str] = []
    name_idx: dict[str, int] = {}
    edges = []
    area = project(box(*BBOX)).buffer(200)
    for r in rows("segment"):
        if r["subtype"] != "road" or r["class"] not in ROAD_CLASSES:
            continue
        line = project(shapely.from_wkb(r["geometry"]))
        if line.geom_type != "LineString" or line.length < 1:
            continue
        if not line.intersects(area):
            continue  # a long track whose bounding box merely crosses the area
        cons = sorted(r["connectors"] or [], key=lambda c: c["at"])
        if len(cons) < 2:
            continue
        speed = SPEED_KMH.get(r["class"], 0)
        for lim in r.get("speed_limits") or []:
            ms = (lim or {}).get("max_speed")
            if ms and ms.get("value"):
                speed = ms["value"] * (1.609 if ms.get("unit") == "mph" else 1)
                break
        nm = name_of(r)
        ni = -1
        if nm:
            ni = name_idx.setdefault(nm, len(names))
            if ni == len(names):
                names.append(nm)
        for a, b in zip(cons, cons[1:]):
            if b["at"] - a["at"] <= 0:
                continue
            part = substring(line, a["at"], b["at"], normalized=True)
            if part.geom_type != "LineString" or part.length < 0.5:
                continue
            part = part.simplify(0.4)
            if not part.intersects(area):
                continue
            ends = []
            for con, pt in ((a, part.coords[0]), (b, part.coords[-1])):
                if con["connector_id"] not in node_id:
                    node_id[con["connector_id"]] = len(node_xy)
                    node_xy.append(pt)
                ends.append(node_id[con["connector_id"]])
            edges.append({"c": ROAD_CLASSES.index(r["class"]), "n": ni, "a": ends[0], "b": ends[1],
                          "s": round(speed), "l": round(part.length, 1), "p": flat(part.coords),
                          "d": 1 if r["class"] in DRIVABLE else 0})
    # Largest connected component of the drivable graph: where simulated traffic may go.
    adj = defaultdict(list)
    for e in edges:
        if e["d"]:
            adj[e["a"]].append(e["b"])
            adj[e["b"]].append(e["a"])
    seen: dict[int, int] = {}
    sizes = []
    for start in adj:
        if start in seen:
            continue
        stack, comp = [start], len(sizes)
        seen[start] = comp
        n = 0
        while stack:
            u = stack.pop()
            n += 1
            for v in adj[u]:
                if v not in seen:
                    seen[v] = comp
                    stack.append(v)
        sizes.append(n)
    main = int(np.argmax(sizes))
    for e in edges:
        e["d"] = 1 if e["d"] and seen.get(e["a"]) == main else 0
    return edges, names, node_xy


def building_height(r: dict) -> tuple[float, int]:
    """Height in metres and how it is known: 0 measured, 1 from floors, 2 assumed."""
    if r["height"]:
        return float(r["height"]), 0
    if r["num_floors"]:
        return float(r["num_floors"]) * STOREY_M, 1
    if r["class"] in ("hut", "roof", "greenhouse", "bungalow", "stilt_house", "grandstand"):
        return LOW_HEIGHT_M, 2
    return DEFAULT_HEIGHT_M, 2


BUILDING_STYLES = ["home", "commerce", "industry", "civic", "worship", "light"]


def building_style(r: dict) -> int:
    c, s = r["class"], r["subtype"]
    if c in ("mosque", "church") or s == "religious":
        return 4
    if c in ("school", "public") or s in ("education", "civic"):
        return 3
    if c == "industrial" or s == "industrial":
        return 2
    if c in ("hotel", "retail") or s in ("commercial", "entertainment"):
        return 1
    if c in ("hut", "roof", "greenhouse", "bungalow", "stilt_house") or s in ("outbuilding", "agricultural"):
        return 5
    return 0


def build_buildings():
    out, meta = [], []
    for r in rows("building"):
        geom = shapely.make_valid(project(shapely.from_wkb(r["geometry"])))
        h, how = building_height(r)
        for p in polygons(geom):
            p = p.simplify(0.3)
            if p.area < 6 or p.geom_type != "Polygon":
                continue
            item = {"p": ring(p.exterior), "h": round(h, 1), "f": how, "t": building_style(r),
                    "s": 0 if r["sources"][0]["dataset"] == "OpenStreetMap" else 1}
            if r["class"]:
                item["c"] = r["class"]
            if name_of(r):
                item["n"] = name_of(r)
            out.append(item)
            meta.append((p, h, r["class"]))
    return out, meta


def build_facilities(flats: list[dict]) -> dict[str, list[tuple[float, float, str | None]]]:
    fac: dict[str, list] = {"school": [], "health": [], "green": [], "worship": []}

    def add(kind, x, y, nm):
        for fx, fy, _ in fac[kind]:
            if math.hypot(fx - x, fy - y) < 80:
                return
        fac[kind].append((round(x, 1), round(y, 1), nm))

    for f in flats:
        kind = {"school": "school", "hospital": "health", "green": "green", "religious": "worship"}.get(f["k"])
        if kind:
            c = Polygon(np.array(f["p"][0]).reshape(-1, 2)).centroid
            add(kind, c.x, c.y, f.get("n"))
    for r in rows("building"):
        kind = {"school": "school", "mosque": "worship"}.get(r["class"])
        nm = name_of(r) or ""
        if not kind and ("ôpital" in nm or "ospital" in nm):
            kind = "health"
        if kind:
            c = project(shapely.from_wkb(r["geometry"])).centroid
            add(kind, c.x, c.y, name_of(r))
    place_kind = {"elementary_school": "school", "high_school": "school", "place_of_learning": "school",
                  "hospital": "health", "health_care": "health",
                  "primary_care_or_general_clinic": "health", "muslim_place_of_worship": "worship"}
    for r in rows("place"):
        kind = place_kind.get(r.get("basic_category"))
        g = shapely.from_wkb(r["geometry"])
        nm = name_of(r) or ""
        if (not kind or (r.get("confidence") or 0) < 0.5 or "kite" in nm.lower()
                or (abs(g.x - CENTROID_DUMP[0]) < 1e-4 and abs(g.y - CENTROID_DUMP[1]) < 1e-4)):
            continue
        x, y = to_xy(g.x, g.y)
        add(kind, x, y, name_of(r))
    return fac


def build_places() -> list[dict]:
    out = []
    for r in rows("place"):
        g = shapely.from_wkb(r["geometry"])
        if abs(g.x - CENTROID_DUMP[0]) < 1e-4 and abs(g.y - CENTROID_DUMP[1]) < 1e-4:
            continue
        if not name_of(r) or (r.get("confidence") or 0) < 0.5:
            continue
        x, y = to_xy(g.x, g.y)
        out.append({"x": round(x, 1), "y": round(y, 1), "n": name_of(r),
                    "c": r.get("basic_category") or "place", "q": round(r["confidence"], 2)})
    return out


def build_grid(bmeta, fac) -> tuple[list[dict], dict]:
    cells: dict[tuple[int, int], dict] = {}
    for p, h, cls in bmeta:
        c = p.centroid
        key = (math.floor(c.x / GRID_M), math.floor(c.y / GRID_M))
        cell = cells.setdefault(key, {"area": 0.0, "vol": 0.0, "res": 0.0, "n": 0})
        cell["area"] += p.area
        cell["vol"] += p.area * h
        cell["n"] += 1
        if cls not in NON_RESIDENTIAL:
            cell["res"] += p.area * h
    total_res = sum(c["res"] for c in cells.values())
    fac_xy = {k: np.array([(x, y) for x, y, _ in v]) for k, v in fac.items()}
    out = []
    for (i, j), c in sorted(cells.items()):
        cx, cy = (i + 0.5) * GRID_M, (j + 0.5) * GRID_M
        item = {"x": i * GRID_M, "y": j * GRID_M,
                "pop": round(c["res"] / total_res * MUNICIPAL_POPULATION),
                "bu": round(min(1.0, c["area"] / GRID_M ** 2) * 100),
                "h": round(c["vol"] / c["area"], 1), "nb": c["n"]}
        for k, xy in fac_xy.items():
            item["d_" + k] = int(round(float(np.min(np.hypot(xy[:, 0] - cx, xy[:, 1] - cy)))))
        out.append(item)
    pop = np.array([c["pop"] for c in out], float)
    summary = {"cells": len(out), "population": int(pop.sum())}
    for k in fac_xy:
        d = np.array([c["d_" + k] for c in out], float)
        summary[k] = {"n": len(fac[k]),
                      "within_500": round(float(pop[d <= 500].sum() / pop.sum() * 100), 1),
                      "within_1000": round(float(pop[d <= 1000].sum() / pop.sum() * 100), 1),
                      "median_m": int(np.median(np.repeat(d, np.maximum(pop.astype(int) // 50, 0))))}
    return out, summary


def build_labels(flats, buildings, places) -> list[dict]:
    """A short list of landmarks to name in the scene, most useful first."""
    want = [("Aéroport de Dakhla", "airport"), ("Hôpital Hassan II", "health"),
            ("Hôtel de ville de Dakhla", "civic"), ("La Grande Mosquée", "worship"),
            ("Centrale thermique de Dakhla", "energy"), ("Gare routière de Dakhla", "transit"),
            ("Tribunal de première instance", "civic"), ("Lassarga protected wetland", "nature"),
            ("Ècole Nationale de Commerce et de Gestion", "school"), ("Piscine municipale", "civic"),
            ("Jardin Public", "nature"), ("Complexe d'artisanat", "civic")]
    pool = []
    for f in flats:
        if f.get("n"):
            c = Polygon(np.array(f["p"][0]).reshape(-1, 2)).centroid
            pool.append((f["n"], c.x, c.y))
    for b in buildings:
        if b.get("n"):
            a = np.array(b["p"]).reshape(-1, 2)
            pool.append((b["n"], float(a[:, 0].mean()), float(a[:, 1].mean())))
    for p in places:
        pool.append((p["n"], p["x"], p["y"]))
    for r in rows("infrastructure"):
        if name_of(r):
            c = project(shapely.from_wkb(r["geometry"])).centroid
            pool.append((name_of(r), c.x, c.y))
    out, used = [], set()
    for needle, kind in want:
        for nm, x, y in pool:
            if needle.lower() in nm.lower() and needle not in used:
                used.add(needle)
                out.append({"n": nm.split(" مطار")[0].split(" مستشفى")[0], "k": kind,
                            "x": round(x), "y": round(y)})
    for f in flats:  # neighbourhood names carried by residential land use
        if f["k"] == "residential" and f.get("n"):
            c = Polygon(np.array(f["p"][0]).reshape(-1, 2)).centroid
            out.append({"n": f["n"], "k": "district", "x": round(c.x), "y": round(c.y)})
    for nm, lon, lat, kind in [("Port de Dakhla", -15.9258, 23.6822, "port"),
                               ("Atlantic Ocean", -15.995, 23.715, "sea"),
                               ("Dakhla Bay", -15.885, 23.700, "sea")]:
        x, y = to_xy(lon, lat)
        out.append({"n": nm, "k": kind, "x": round(x), "y": round(y)})
    return out


CENSUS = {
    "source": "Haut-Commissariat au Plan, RGPH 2024, commune de Dakhla (code 12.391.01.01)",
    "via": "morocco-communes dataset v1.10.0 (communes.pages.dev); legal population checked "
           "against HCP, Direction régionale de Dakhla-Oued Ed-Dahab",
    "url": "https://www.hcp.ma/region-eddakhla/",
    "reference_date": "2024-09-01",
    "population_legal": 165463, "population_municipal": 161723, "population_2014": 106277,
    "households": 45401, "household_size": 3.6, "area_km2": 57.91, "foreign_residents": 5371,
    "male_pct": 54.8, "female_pct": 45.2,
    "age": {"0-14": 28.4, "15-24": 16.2, "25-44": 36.1, "45-64": 16.6, "65+": 2.8},
    "illiteracy_10plus": 14.5, "illiteracy_10plus_women": 19.5, "schooling_6_11": 93.8,
    "activity_rate": 56.2, "unemployment": 12.8, "unemployment_women": 23.6, "employed": 56668,
    "commute": {"walking": 33.0, "taxi": 21.6, "employer_transport": 15.7, "private_car": 14.7,
                "bike_or_motorcycle": 9.2, "no_travel": 3.4, "bus": 1.0, "other": 1.4},
    "running_water": 98.4, "electricity": 98.8, "public_sewer": 98.3,
    "tenant": 61.1, "owner": 30.2, "dwelling_under_20y": 87.6,
}


def main() -> None:
    DATA.mkdir(exist_ok=True)
    land, land_json = build_land()
    shore = build_shore(land)
    flats = build_flats()
    edges, road_names, nodes = build_roads()
    buildings, bmeta = build_buildings()
    places = build_places()
    fac = build_facilities(flats)
    grid, access = build_grid(bmeta, fac)
    labels = build_labels(flats, buildings, places)

    src = defaultdict(int)
    for b in buildings:
        src[("osm" if b["s"] == 0 else "ml")] += 1
    known = sum(1 for b in buildings if b["f"] < 2)
    drivable_km = sum(e["l"] for e in edges if e["d"]) / 1000
    scene = {
        "meta": {
            "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
            "overture_release": OVERTURE_RELEASE,
            "origin": {"lon": ORIGIN[0], "lat": ORIGIN[1]},
            "m_per_deg": {"lon": round(M_PER_DEG_LON, 3), "lat": round(M_PER_DEG_LAT, 3)},
            "bbox": BBOX, "shore": shore, "grid_m": GRID_M,
            "counts": {"buildings": len(buildings), "buildings_osm": src["osm"], "buildings_ml": src["ml"],
                       "heights_known": known, "road_edges": len(edges),
                       "road_km": round(sum(e["l"] for e in edges) / 1000, 1),
                       "drivable_km": round(drivable_km, 1), "nodes": len(nodes),
                       "places": len(places)},
            "assumptions": {"storey_m": STOREY_M, "default_height_m": DEFAULT_HEIGHT_M,
                            "low_height_m": LOW_HEIGHT_M, "speed_kmh": SPEED_KMH},
            "access": access,
        },
        "land": land_json, "flats": flats, "air": build_airlines(),
        "roads": {"classes": ROAD_CLASSES, "names": road_names, "nodes": flat(nodes), "edges": edges},
        "buildings": {"styles": BUILDING_STYLES, "items": buildings},
        "facilities": {k: [{"x": x, "y": y, **({"n": n} if n else {})} for x, y, n in v]
                       for k, v in fac.items()},
        "places": places, "grid": grid, "labels": labels,
    }
    (DATA / "scene.json").write_text(json.dumps(scene, ensure_ascii=False, separators=(",", ":")))
    (DATA / "census.json").write_text(json.dumps(CENSUS, ensure_ascii=False, indent=1))
    kb = (DATA / "scene.json").stat().st_size / 1024
    print(f"scene.json {kb:.0f} kB | land rings {sum(len(p) for p in land_json)}"
          f" | flats {len(flats)} | edges {len(edges)} ({drivable_km:.0f} km drivable)"
          f" | buildings {len(buildings)} (heights known {known}) | places {len(places)}"
          f" | grid {len(grid)} cells, pop {access['population']}")
    print("access:", json.dumps({k: v for k, v in access.items() if isinstance(v, dict)}))
    print("labels:", [l["n"] for l in labels][:30])


if __name__ == "__main__":
    main()
