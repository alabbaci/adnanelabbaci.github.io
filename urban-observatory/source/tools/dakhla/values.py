# SPDX-License-Identifier: MIT
"""Step 3. District and city values for the 2020–2024 reporting periods.

  population, households   HCP census totals for the municipality (1 September 2014 and 2024), a constant
                           yearly rate in between, split over the districts by dwelling floor area
  land, green space        measured on the district polygons (Overture / OpenStreetMap)
  PM2.5                    SatPM2.5 V6.GL.03 (ACAG) satellite-derived 0.01° grid, mean over the district's land
  water, waste             HCP 2024 census shares × households, for the whole city only
  road deaths              NARSA (CNER) yearbooks, Dakhla agglomeration, for the whole city only

What is unknown is left out, never written as zero. Writes spatial/district_values.csv,
spatial/population_weights.json, spatial/air_quality.json and city_values.csv.
"""
import csv

import geopandas as gpd
import numpy as np
import pandas as pd
from rasterio.features import rasterize
from shapely.geometry import box
from geo import CACHE, PERIODS, SOURCE, SPATIAL, districts, dump, overture
from builtup import GRID, H, W

POP = {2014: 106277, 2024: 165463}      # HCP, legal population
HH = {2014: 25469, 2024: 45401}         # HCP, households
WATER_2024, BIN_2024, TRUCK_2024 = 98.4, 82.5, 14.2   # HCP 2024, % of households (20% sample)
ROAD_DEATHS = {2020: 8, 2021: 13, 2022: 19, 2023: 11, 2024: 13}   # yearbook pages by agglomeration

DENSE = [f"DK{i:02d}" for i in (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12)]   # the continuous town
WELL_MAPPED = ["DK01", "DK02", "DK04", "DK05", "DK06"]                # where OSM has the blocks
NOT_HOMES = ["greenhouse", "school", "industrial", "roof", "mosque", "hotel", "public", "retail", "grandstand",
             "church", "commercial", "hospital", "hangar", "terminal", "warehouse"]
NOT_RESIDENTIAL = ["industrial", "military", "school", "hospital", "commercial", "stadium", "religious", "orchard", "meadow",
                   "greenhouse_horticulture", "park", "garden", "pitch", "recreation_ground", "camp_site", "cemetery", "construction"]
GREEN = ["park", "garden", "playground", "recreation_ground", "grass", "pedestrian"]
MIN_RESIDENTS = 1000
STOREYS = 2.0   # the usual house here: 782 of the 863 buildings with a floor count have two


def between(d, year):
    return d[2014] * (d[2024] / d[2014]) ** ((year - 2014) / 10)


def whole(total, share):
    """integers that add up to the total exactly (largest remainder)"""
    raw = np.asarray(share) * total
    out = np.floor(raw).astype(int)
    out[np.argsort(out - raw)[: int(round(total)) - out.sum()]] += 1
    return out


def weights(g):
    """share of the city's dwelling floor area in each district"""
    use = overture("base", "land_use", ["names", "subtype", "class"])
    use = use[use["class"].isin(NOT_RESIDENTIAL)]
    mask = np.load(CACHE / "builtup.npy") & (rasterize(list(use.geometry), out_shape=(H, W), transform=GRID, fill=0) == 0)
    did = rasterize([(p, i + 1) for i, p in enumerate(g.geometry)], out_shape=(H, W), transform=GRID, fill=0)
    built = np.array([(mask & (did == i + 1)).sum() for i in range(len(g))]) * 100.0

    b = overture("buildings", "building", ["names", "class", "subtype", "height", "num_floors", "sources"]).drop(columns="id")
    b["m2"], b["pt"] = b.area, b.representative_point()
    b = b[~b["class"].isin(NOT_HOMES) & ~b["pt"].within(use.geometry.union_all())]
    j = gpd.sjoin(b.set_geometry("pt"), g[["id", "geometry"]], predicate="within")
    foot = j.groupby("id").m2.sum().reindex(g["id"]).fillna(0).to_numpy()
    small = j[j.m2.between(30, 400)].groupby("id").m2.sum().reindex(g["id"]).fillna(0).to_numpy()
    known = j[j.num_floors.notna()].groupby("id").num_floors.agg(["size", "mean"]).reindex(g["id"])
    floors = np.where(known["size"].fillna(0) >= 30, known["mean"].fillna(STOREYS), STOREYS)

    ref, dense = g["id"].isin(WELL_MAPPED).to_numpy(), g["id"].isin(DENSE).to_numpy()
    cover = foot[ref].sum() / built[ref].sum()          # how much of a built-up hectare is roof, where every roof is mapped
    roof = np.where(dense, np.maximum(foot, built * cover), small)
    w = roof * floors
    other = np.where(dense, foot, small) * floors       # the same split from mapped buildings alone, for comparison
    t = pd.DataFrame({"id": g["id"], "built_up_m2": built.round(), "mapped_roof_m2": foot.round(), "roof_m2": roof.round(),
                      "storeys": floors.round(2), "share": w / w.sum(), "share_mapped_only": other / other.sum()})
    return t, cover


def main():
    g = districts()
    t, cover = weights(g)
    rows, city, people = [], [], {}
    add = lambda y, a, v, val, q, s: rows.append([y, a, v, val, q, s])

    for y in PERIODS:
        measured = y == "2024"
        base = "HCP census (RGPH) 2024" if measured else "HCP censuses 2014 and 2024, constant yearly rate between them"
        for vid, d in (("VAR_POP_TOTAL", POP), ("VAR_HOUSEHOLDS_TOTAL", HH)):
            total = d[2024] if measured else round(between(d, int(y)))
            for a, n in zip(g["id"], whole(total, t.share)):
                people[y, a] = int(n) if vid == "VAR_POP_TOTAL" else people[y, a]
                add(y, a, vid, int(n), "estimated", f"{base}; split over the districts by dwelling floor area (Sentinel-2, Overture/OpenStreetMap)")
            city.append([y, vid, total, "validated" if measured else "estimated", base])
        for a, km2 in zip(g["id"], g.area / 1e6):
            add(y, a, "VAR_URBAN_AREA_SQKM", round(km2, 4), "validated", "Land area of the district polygon (Overture/OpenStreetMap commune boundary)")
        city.append([y, "VAR_TRAFFIC_FATALITIES", ROAD_DEATHS[int(y)], "validated", f"NARSA (CNER): Recueil des statistiques des accidents corporels {y}, agglomeration of Dakhla"])

    use = overture("base", "land_use", ["names", "subtype", "class"])
    green = use[use["class"].isin(GREEN) & use.geom_type.isin(["Polygon", "MultiPolygon"])].geometry.union_all()
    for a, geom in zip(g["id"], g.geometry):
        m2 = geom.intersection(green).area
        # no mapped green is unknown, not zero; and a rate per person says nothing for a few hundred estimated residents
        for y in PERIODS:
            if m2 >= 100 and people[y, a] >= MIN_RESIDENTS:
                add(y, a, "VAR_GREEN_SPACE_SQM", round(m2), "estimated", "Overture/OpenStreetMap: parks, gardens, playgrounds, recreation grounds, lawns and squares mapped in December 2026")

    for y in PERIODS:
        city.append([y, "VAR_GREEN_SPACE_SQM", round(g.geometry.union_all().intersection(green).area), "estimated", "Overture/OpenStreetMap: all green and open public space mapped in the commune in December 2026"])

    air = {}
    ll = g.to_crs(4326)
    for y in PERIODS:
        d = np.load(CACHE / f"pm{y}.npz")
        lat, lon, a = d["lat"], d["lon"], d["a"]
        cells = gpd.GeoDataFrame({"v": a.ravel()}, geometry=[box(x - .005, z - .005, x + .005, z + .005) for z in lat for x in lon], crs=4326).to_crs(g.crs)
        for did, geom in zip(g["id"], g.geometry):
            area = cells.geometry.intersection(geom).area.where(cells.v.notna(), 0)
            v = float((cells.v.fillna(0) * area).sum() / area.sum())
            air.setdefault(y, {})[did] = round(v, 2)
            add(y, did, "VAR_PM25_ANNUAL", round(v, 2), "estimated", f"SatPM2.5 V6.GL.03 (ACAG) {y}: 0.01° grid, area-weighted mean over the district's land")

    hh = HH[2024]
    city.append(["2024", "VAR_WATER_CONNECTED_HH", round(hh * WATER_2024 / 100), "validated", "HCP census 2024: 98.4% of households have running water × 45,401 households"])
    city.append(["2024", "VAR_WASTE_COLLECTED_HH", round(hh * (BIN_2024 + TRUCK_2024) / 100), "validated", "HCP census 2024: 82.5% use a municipal bin and 14.2% a collection truck × 45,401 households"])

    rows.sort(key=lambda r: r[:3])
    with open(SPATIAL / "district_values.csv", "w", newline="", encoding="utf-8") as fh:
        csv.writer(fh, lineterminator="\n").writerows([["period", "area_id", "variable_id", "value", "quality_status", "source"], *rows])
    with open(SPATIAL.parent / "city_values.csv", "w", newline="", encoding="utf-8") as fh:
        csv.writer(fh, lineterminator="\n").writerows([["period", "variable_id", "value", "quality_status", "source"], *sorted(city)])
    dump(SPATIAL / "population_weights.json", {"roof_per_built_up_area": round(float(cover), 3), "districts": t.round(4).to_dict("records")})
    dump(SPATIAL / "air_quality.json", air)
    t["pop"] = whole(POP[2024], t.share); t["pop_mapped_only"] = whole(POP[2024], t.share_mapped_only); t["density"] = (t["pop"] / (g.area / 1e6)).round()
    print(t.round(3).to_string(index=False)); print(pd.DataFrame(air).to_string()); print(*city, sep="\n")


if __name__ == "__main__":
    main()
