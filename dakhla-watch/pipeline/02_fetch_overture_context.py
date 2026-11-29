"""
02_fetch_overture_context.py

Pulls the human geography of Dakhla and its bay from Overture Maps
(GeoParquet on AWS S3, anonymous access) and exports:

    dakhla-watch/data/places.geojson      town, villages, districts and named coast features
    dakhla-watch/data/pois.geojson        points of interest inside the watch area
    dakhla-watch/data/roads.geojson       roads and streets
    dakhla-watch/data/buildings.geojson   building footprints with a usable height
    dakhla-watch/data/exposure.geojson    buildings within SHORE_BUFFER_M of the shoreline
    dakhla-watch/data/habitats.geojson    beaches, wetlands and reefs
    dakhla-watch/data/infra.geojson       airport, port works, power and water
    dakhla-watch/data/context.json        counts and a name per sector

Run 01_build_bay.py first: the watch area, sector and shoreline layers it
writes are used here to clip and to measure exposure.

Requirements: pyarrow, s3fs, geopandas, shapely, pandas
"""

import json
import os

import geopandas as gpd
import pandas as pd

from common import OUT, OVERTURE_RELEASE, UTM, primary, read_overture, write

SHORE_BUFFER_M = 100          # "near the shore" = this close to the mapped shoreline
POI_MIN_CONFIDENCE = 0.5
FLOOR_M = 3.2                 # height per floor when only the floor count is mapped
DEFAULT_HEIGHT_M = 4.5        # low-rise default when nothing is mapped
ROAD_CLASSES = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential"}
# Legal population of the municipality of Dakhla, RGPH 2024 (HCP).
POPULATION = {"value": 161723, "year": 2024, "source": "HCP, RGPH 2024"}
HABITAT_CLASSES = {"beach": "beach", "wetland": "wetland", "reef": "reef"}
INFRA = {   # Overture class -> (kind shown on the map, keep as line / point)
    "runway": ("airport", "line"), "taxiway": ("airport", "line"), "apron": ("airport", "point"),
    "airport": ("airport", "point"), "helipad": ("airport", "point"),
    "pier": ("port", "line"), "breakwater": ("port", "line"),
    "power_line": ("power", "line"), "minor_line": ("power", "line"),
    "plant": ("power", "point"), "substation": ("power", "point"), "generator": ("power", "point"),
    "water_tower": ("water", "point"), "storage_tank": ("water", "point"),
    "communication_tower": ("telecom", "point"), "bus_station": ("transport", "point"),
}
# Order in which a sector takes its name from what is mapped inside it.
NAME_RANK = {"town": 0, "village": 1, "hamlet": 2, "island": 3, "cape": 4, "headland": 4,
             "beach": 5, "viewpoint": 6, "bay": 7, "district": 8, "wetland": 9}


def main():
    area = gpd.read_file(os.path.join(OUT, "area.geojson"))
    sectors = gpd.read_file(os.path.join(OUT, "sectors.geojson"))
    shore = gpd.read_file(os.path.join(OUT, "shore.geojson"))
    area_geom = area.geometry.iloc[0]
    inside = lambda g: g[g.geometry.representative_point().within(area_geom)].copy()

    # --- named places -------------------------------------------------------------
    div = read_overture("divisions", "division", ["id", "names", "subtype", "class", "population", "geometry"])
    div["name"] = div["names"].apply(primary)
    div = inside(div[div["name"].notna() & div["subtype"].isin(["locality", "neighborhood"])])
    div["class"] = div["class"].fillna(div["population"].apply(lambda p: "town" if p and p > 20000 else "village"))

    land = read_overture("base", "land", ["id", "names", "subtype", "class", "geometry"])
    land["name"] = land["names"].apply(primary)
    water = read_overture("base", "water", ["id", "names", "subtype", "class", "geometry"])
    water["name"] = water["names"].apply(primary)
    use = read_overture("base", "land_use", ["id", "names", "subtype", "class", "geometry"])
    use["name"] = use["names"].apply(primary)
    infra = read_overture("base", "infrastructure", ["id", "names", "subtype", "class", "geometry"])
    infra["name"] = infra["names"].apply(primary)

    def named(gdf, classes, as_class):
        g = gdf[gdf["name"].notna() & gdf["class"].isin(classes)].copy()
        g["geometry"] = g.geometry.representative_point()
        g["class"] = as_class
        g["population"] = None
        return g[["name", "class", "population", "geometry"]]

    places = pd.concat([
        div[["name", "class", "population", "geometry"]],
        named(land, {"islet", "island"}, "island"),
        named(land, {"peak"}, "headland"),
        named(land, {"beach"}, "beach"),
        named(land, {"wetland"}, "wetland"),
        named(water, {"cape"}, "cape"),
        named(water, {"bay"}, "bay"),
        named(use, {"residential"}, "district"),
        named(infra, {"viewpoint"}, "viewpoint"),
    ], ignore_index=True)
    places = inside(gpd.GeoDataFrame(places, crs=4326)).drop_duplicates(subset=["name", "class"])
    places["population"] = pd.to_numeric(places["population"]).astype("Int64")
    write("places.geojson", places)

    # --- points of interest ---------------------------------------------------------
    poi = read_overture("places", "place", ["id", "names", "basic_category", "confidence", "geometry"])
    poi["name"] = poi["names"].apply(primary)
    poi["category"] = poi["basic_category"]
    poi = inside(poi[poi["name"].notna() & (poi["confidence"] >= POI_MIN_CONFIDENCE)])
    write("pois.geojson", poi[["name", "category", "geometry"]])

    # --- roads ------------------------------------------------------------------------
    seg = read_overture("transportation", "segment", ["id", "names", "subtype", "class", "geometry"])
    seg = seg[(seg["subtype"] == "road") & seg["class"].isin(ROAD_CLASSES)
              & seg.geometry.intersects(area_geom)].copy()
    seg["name"] = seg["names"].apply(primary)
    seg["geometry"] = seg.geometry.simplify(0.00004)
    roads = seg[["name", "class", "geometry"]].dissolve(by=["class", "name"], dropna=False).reset_index()
    roads["geometry"] = roads.geometry.line_merge()
    roads = roads.explode(ignore_index=True)
    write("roads.geojson", roads[["name", "class", "geometry"]])

    # --- buildings + shore exposure ---------------------------------------------------
    bld = read_overture("buildings", "building", ["id", "names", "class", "height", "num_floors", "sources", "geometry"])
    bld = inside(bld[bld.geom_type.isin(["Polygon", "MultiPolygon"])])
    bld["h"] = bld["height"].fillna(bld["num_floors"] * FLOOR_M).fillna(DEFAULT_HEIGHT_M).round(1)
    bld["h_src"] = "default"
    bld.loc[bld["num_floors"].notna(), "h_src"] = "floors"
    bld.loc[bld["height"].notna(), "h_src"] = "height"
    bld["src"] = bld["sources"].apply(lambda s: "osm" if s[0]["dataset"] == "OpenStreetMap" else "ml")
    bld["name"] = bld["names"].apply(primary)
    bld["kind"] = bld["class"]
    bld_utm = bld.to_crs(UTM)
    corridor = shore.to_crs(UTM).buffer(SHORE_BUFFER_M).union_all()
    bld["exposed"] = bld_utm.geometry.centroid.within(corridor).values
    bld["area_m2"] = bld_utm.geometry.area.round().astype(int)
    bld["geometry"] = bld_utm.geometry.simplify(0.4).to_crs(4326)
    write("buildings.geojson", bld[["h", "h_src", "src", "kind", "name", "exposed", "geometry"]])

    pts = bld.copy()
    pts["geometry"] = bld_utm.geometry.centroid.to_crs(4326)
    write("exposure.geojson", pts[pts["exposed"]][["geometry"]])

    # --- beaches, wetlands, reefs -----------------------------------------------------
    hab = land[land["class"].isin(HABITAT_CLASSES) & land.geom_type.isin(["Polygon", "MultiPolygon"])].copy()
    hab = hab[hab.geometry.intersects(area_geom)]
    hab["kind"] = hab["class"].map(HABITAT_CLASSES)
    hab["geometry"] = hab.geometry.intersection(area_geom).simplify(0.00005)
    hab["area_ha"] = (hab.to_crs(UTM).area / 1e4).round(1)
    write("habitats.geojson", hab[["name", "kind", "area_ha", "geometry"]])

    # --- airport, port, power, water ----------------------------------------------------
    inf = inside(infra[infra["class"].isin(INFRA)])
    inf["kind"] = inf["class"].map(lambda c: INFRA[c][0])
    as_line = inf["class"].map(lambda c: INFRA[c][1] == "line")
    poly = inf.geom_type.isin(["Polygon", "MultiPolygon"])
    inf.loc[as_line & poly, "geometry"] = inf[as_line & poly].geometry.boundary
    inf.loc[~as_line, "geometry"] = inf[~as_line].geometry.representative_point()
    inf["geometry"] = inf.geometry.simplify(0.00003)
    write("infra.geojson", inf[["name", "kind", "class", "geometry"]])

    # --- per-sector counts and names -----------------------------------------------------
    sec = sectors[["id", "geometry"]]
    b = gpd.sjoin(pts[["exposed", "area_m2", "geometry"]], sec, predicate="within", how="inner")
    counts = b.groupby("id").agg(buildings=("exposed", "size"), exposed=("exposed", "sum"),
                                 footprint_m2=("area_m2", "sum"))
    pj = gpd.sjoin(places, sec, predicate="within", how="inner")
    pj["rank"] = pj["class"].map(NAME_RANK).fillna(10)
    pj = pj.sort_values(["rank", "population"], ascending=[True, False])
    names = pj.groupby("id")["name"].apply(lambda s: list(dict.fromkeys(n.strip() for n in s)))
    poi_n = gpd.sjoin(poi[["geometry"]], sec, predicate="within", how="inner").groupby("id").size()
    total_fp = max(1, int(b["area_m2"].sum()))
    ctx = {
        "overture_release": OVERTURE_RELEASE,
        "shore_buffer_m": SHORE_BUFFER_M,
        "population": POPULATION,
        "buildings": int(len(bld)), "exposed_buildings": int(bld["exposed"].sum()),
        "buildings_with_height": int((bld["h_src"] != "default").sum()),
        "places": int(len(places)), "pois": int(len(poi)),
        "road_km": round(float(roads.to_crs(UTM).length.sum() / 1000), 1),
        "sectors": {},
    }
    for s in sectors.itertuples():
        c = counts.loc[s.id] if s.id in counts.index else None
        ns = names.get(s.id, [])
        ctx["sectors"][s.id] = {
            "name": ns[0] if ns else None,
            "places": ns,
            "buildings": int(c.buildings) if c is not None else 0,
            "exposed": int(c.exposed) if c is not None else 0,
            # share of the mapped built footprint, a rough guide to where people live
            "built_share": round(float(c.footprint_m2) / total_fp, 4) if c is not None else 0.0,
            "pois": int(poi_n.get(s.id, 0)),
        }
    json.dump(ctx, open(os.path.join(OUT, "context.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    print(json.dumps({k: v for k, v in ctx.items() if k != "sectors"}))
    for k, v in ctx["sectors"].items():
        print(k, v)


if __name__ == "__main__":
    main()
