"""
02_fetch_context.py

Adds the human geography to the Kenitra flood model, from Overture Maps
(GeoParquet on AWS S3, anonymous access):

    data/cover.png      G channel: buildings whose centre falls in each 15 m cell
    data/places.geojson towns, villages and neighbourhoods in the model box
    data/context.json   building count, river crossings (bridges) by river km

Run 01_build_terrain.py first.

Requirements: pyarrow, s3fs, shapely, numpy, pillow, pyproj
"""

import json
import os
import re

import numpy as np
import pyarrow.compute as pc
import pyarrow.dataset as ds
import s3fs
import shapely
from PIL import Image
from pyproj import Transformer

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "data")
CACHE = os.environ.get("KENITRA_CACHE", os.path.join(HERE, ".cache"))
OVERTURE_RELEASE = os.environ.get("OVERTURE_RELEASE", "2026-11-18.0")
S3_ROOT = f"overturemaps-us-west-2/release/{OVERTURE_RELEASE}"
PLACE_TYPES = {"locality", "neighborhood", "macrohood", "microhood", "localadmin", "county"}
LATIN = re.compile(r"[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ'’\- ]*")


def s3():
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    cfg = {"proxies": {"https": proxy, "http": proxy}} if proxy else {}
    return s3fs.S3FileSystem(anon=True, config_kwargs=cfg, client_kwargs={"region_name": "us-west-2"})


def read_overture(theme, type_, columns, bbox):
    xmin, ymin, xmax, ymax = bbox
    flt = ((pc.field("bbox", "xmin") < xmax) & (pc.field("bbox", "xmax") > xmin)
           & (pc.field("bbox", "ymin") < ymax) & (pc.field("bbox", "ymax") > ymin))
    dataset = ds.dataset(f"{S3_ROOT}/theme={theme}/type={type_}/", filesystem=s3(), format="parquet")
    df = dataset.to_table(filter=flt, columns=columns).to_pandas()
    print(f"  {theme}/{type_}: {len(df)} rows")
    return df


def latin(names):
    """Primary name in Latin script (names here often append Arabic)."""
    if not isinstance(names, dict):
        return None
    common = names.get("common")
    common = dict(common) if common is not None and len(common) else {}
    for cand in (common.get("fr"), names.get("primary"), common.get("en")):
        parts = [m.strip(" -") for m in LATIN.findall(cand or "")]
        parts = [x for x in parts if len(x) > 1]
        if parts:
            return " ".join(parts)
    return None


def main():
    meta = json.load(open(os.path.join(OUT, "meta.json")))
    nx, ny, cell, x0, y0 = meta["nx"], meta["ny"], meta["cell"], meta["x0"], meta["y0"]
    lons, lats = zip(*meta["corners"])
    bbox = (min(lons), min(lats), max(lons), max(lats))
    to_utm = Transformer.from_crs(4326, meta["crs"], always_xy=True)
    to_ll = Transformer.from_crs(meta["crs"], 4326, always_xy=True)
    t = np.load(os.path.join(CACHE, "terrain.npz"))

    def cell_of(lon, lat):
        x, y = to_utm.transform(lon, lat)
        return np.floor((y0 - np.asarray(y)) / cell).astype(int), np.floor((np.asarray(x) - x0) / cell).astype(int)

    # Buildings: one count per cell.
    b = read_overture("buildings", "building", ["geometry"], bbox)
    pts = shapely.centroid(shapely.from_wkb(b["geometry"].values))
    r, c = cell_of(shapely.get_x(pts), shapely.get_y(pts))
    ok = (r >= 0) & (r < ny) & (c >= 0) & (c < nx)
    count = np.zeros((ny, nx), dtype=np.int32)
    np.add.at(count, (r[ok], c[ok]), 1)
    on_land = count * (t["kind"] == 0)
    cover_path = os.path.join(OUT, "cover.png")
    cover = np.asarray(Image.open(cover_path)).copy()
    cover[..., 1] = np.minimum(on_land, 255)
    Image.fromarray(cover, "RGB").save(cover_path, optimize=True)
    print(f"  buildings in the box: {int(ok.sum())}, on land cells: {int(on_land.sum())}, "
          f"most in one cell: {int(count.max())}")

    # Places.
    d = read_overture("divisions", "division", ["names", "subtype", "class", "population", "geometry"], bbox)
    feats, seen = [], set()
    for names, sub, pop, geom in zip(d["names"], d["subtype"], d["population"], shapely.from_wkb(d["geometry"].values)):
        name = latin(names)
        if not name or sub not in PLACE_TYPES or geom is None or geom.geom_type != "Point":
            continue
        rr, cc = cell_of(geom.x, geom.y)
        if not (0 <= rr < ny and 0 <= cc < nx) or name.lower() in seen:
            continue
        seen.add(name.lower())
        feats.append({"type": "Feature",
                      "geometry": {"type": "Point", "coordinates": [round(geom.x, 5), round(geom.y, 5)]},
                      "properties": {"name": name, "kind": sub,
                                     "population": None if pop is None or np.isnan(pop) else int(pop),
                                     "ground_m": round(float(t["z"][rr, cc]), 1)}})
    with open(os.path.join(OUT, "places.geojson"), "w") as f:
        json.dump({"type": "FeatureCollection", "features": feats}, f, separators=(",", ":"), ensure_ascii=False)
    print(f"  places: {len(feats)}")

    # Bridges over the Sebou, by river kilometre.
    s = read_overture("transportation", "segment", ["names", "class", "subtype", "road_flags", "rail_flags", "geometry"], bbox)
    sebou = (t["kind"] == 1) & (t["half"] >= 45.0)
    crossings = []
    for names, cls, sub, rf_, lf_, geom in zip(s["names"], s["class"], s["subtype"], s["road_flags"], s["rail_flags"],
                                             shapely.from_wkb(s["geometry"].values)):
        flags = rf_ if sub == "road" else lf_
        is_bridge = flags is not None and any("is_bridge" in list(fl.get("values", [])) for fl in flags)
        if not is_bridge or geom is None or (sub == "road" and cls not in ("motorway", "trunk", "primary", "secondary", "tertiary")):
            continue
        line = shapely.segmentize(geom, 0.0001)
        xy = shapely.get_coordinates(line)
        rr, cc = cell_of(xy[:, 0], xy[:, 1])
        ok = (rr >= 0) & (rr < ny) & (cc >= 0) & (cc < nx)
        hit = ok.copy()
        hit[ok] = sebou[rr[ok], cc[ok]]
        if hit.sum() < 3:
            continue
        km = float(np.median(t["dist"][rr[hit], cc[hit]])) / 1000.0
        mid = xy[hit][hit.sum() // 2]
        crossings.append({"km": round(km, 1), "name": latin(names), "class": cls if sub == "road" else "rail",
                          "lon": round(float(mid[0]), 5), "lat": round(float(mid[1]), 5)})
    crossings.sort(key=lambda k: k["km"])
    merged = []
    for cr in crossings:                                  # one entry per bridge (carriageways merge)
        if merged and abs(cr["km"] - merged[-1]["km"]) < 0.3 and cr["class"] == merged[-1]["class"]:
            merged[-1]["name"] = merged[-1]["name"] or cr["name"]
            continue
        merged.append(cr)
    for cr in merged:
        print(f"    km {cr['km']:5.1f}  {cr['class']:10s} {cr['name']}")

    # Gauges: points on the Sebou where the simulator reports the water level.
    dist, radius_ok = t["dist"], sebou

    def on_river(km):
        """Mid-channel cell of the Sebou at this river kilometre."""
        band = radius_ok & (np.abs(dist - km * 1000.0) < 60.0)
        rr, cc = np.nonzero(band)
        k = int(np.argmax(t["shape"][rr, cc]))
        return int(rr[k]), int(cc[k])

    def km_near(lon, lat):
        rr, cc = cell_of(lon, lat)
        ys, xs = np.nonzero(sebou)
        k = int(np.argmin((ys - rr) ** 2 + (xs - cc) ** 2))
        return float(dist[ys[k], xs[k]]) / 1000.0

    town = next(f for f in feats if f["properties"]["name"] == "Kénitra")["geometry"]["coordinates"]
    bridge = next((cr for cr in merged if cr["class"] != "motorway" and cr["class"] != "rail"), None)
    motorway = next((cr for cr in merged if cr["class"] == "motorway"), None)
    spots = [("mehdia", "Mehdia, river mouth", 1.0), ("port", "Kénitra, port reach", km_near(*town))]
    if bridge:
        spots.append(("bridge", "Oulad Berjal bridge", bridge["km"]))
    if motorway:
        spots.append(("motorway", "Motorway bridge (Rabat – Tanger Med)", motorway["km"]))
    spots.append(("upstream", "Upstream, Gharb plain", float(np.nanmax(dist[sebou])) / 1000.0 - 6.0))
    gauges = []
    for gid, name, km in spots:
        rr, cc = on_river(km)
        lon, lat = to_ll.transform(x0 + (cc + 0.5) * cell, y0 - (rr + 0.5) * cell)
        gauges.append({"id": gid, "name": name, "km": round(km, 1), "row": rr, "col": cc,
                       "lon": round(lon, 5), "lat": round(lat, 5), "low_water_m": round(float(t["level"][rr, cc]), 2)})
        print(f"    gauge {gid:9s} km {km:5.1f}  low water {gauges[-1]['low_water_m']:.2f} m")

    with open(os.path.join(OUT, "context.json"), "w") as f:
        json.dump({"overture_release": OVERTURE_RELEASE, "buildings": int(on_land.sum()),
                   "crossings": merged, "gauges": gauges}, f, separators=(",", ":"), ensure_ascii=False)


if __name__ == "__main__":
    main()
