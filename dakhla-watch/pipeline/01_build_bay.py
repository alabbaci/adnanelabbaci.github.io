"""
01_build_bay.py

Draws the Dakhla peninsula and its bay (the Río de Oro lagoon) from the
Overture Maps coastline and the Copernicus GLO-30 elevation model (both on
public AWS S3, anonymous access) and exports everything the live dashboard
needs:

    dakhla-watch/data/area.geojson      watch area: peninsula + bay + a 3 km margin
    dakhla-watch/data/sectors.geojson   12 sectors with their forecast and sea points
    dakhla-watch/data/shore.geojson     shoreline, split into lagoon / Atlantic / island
    dakhla-watch/data/bay.json          stats, hypsometry, crest profile of the peninsula

Method: the bay is the part of the ocean polygon behind a closing line drawn
from the tip of the peninsula to the El Argoub cape. The peninsula is the
land cut off by a line from the head of the bay to the nearest Atlantic
shore. Sectors are bands across the long axis of the two, each split into a
peninsula side (land and Atlantic face) and a lagoon side (bay water and the
mainland shore).

Requirements: rasterio, numpy, scipy, shapely, geopandas, pyarrow, s3fs
"""

import json
import math
import os
import sys
import urllib.error
import urllib.request

import geopandas as gpd
import numpy as np
import rasterio
import shapely
from rasterio.features import rasterize, shapes
from rasterio.merge import merge
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject
from scipy.ndimage import distance_transform_edt
from shapely.geometry import LineString, Point, box, shape
from shapely.ops import linemerge, nearest_points, unary_union

from common import CACHE, OUT, UTM, WINDOW, read_overture, write

DEM_TILES = ["N23_00_W016_00", "N23_00_W017_00", "N24_00_W016_00", "N24_00_W017_00"]
DEM_S3 = "https://copernicus-dem-30m.s3.amazonaws.com"
# Bay mouth, first guesses snapped to the coastline: the tip of the peninsula
# (Punta Durnford, by Lassarga) and the El Argoub cape on the mainland.
MOUTH_WEST = (-15.995, 23.615)
MOUTH_EAST = (-15.876, 23.628)
BAY_SEED = (-15.819, 23.745)      # a point in open bay water
CITY = (-15.9405, 23.6935)        # Dakhla, used to pick the peninsula polygon
MARGIN_M = 3000                   # watch area = peninsula + bay + this margin
N_BANDS = 6                       # bands along the axis; two sectors each
CELL_M = 30                       # working raster, UTM 28N
HYPS_BAND_M = 5
PROFILE_STEP_M = 500
SEA_POINT_OFFSHORE_M = 6000       # wave point for a peninsula sector, off its Atlantic shore


def utm(geom):
    return gpd.GeoSeries([geom], crs=4326).to_crs(UTM).iloc[0]


def ll(geom):
    return gpd.GeoSeries([geom], crs=UTM).to_crs(4326).iloc[0]


def parts(geom):
    return list(getattr(geom, "geoms", [geom]))


def fill(poly):
    return unary_union([shapely.Polygon(p.exterior) for p in parts(poly) if p.geom_type == "Polygon"])


def fetch_dem():
    paths = []
    for t in DEM_TILES:
        name = f"Copernicus_DSM_COG_10_{t}_DEM"
        p = os.path.join(CACHE, name + ".tif")
        if not os.path.exists(p):
            try:
                print(f"  downloading {name}")
                urllib.request.urlretrieve(f"{DEM_S3}/{name}/{name}.tif", p)
            except urllib.error.HTTPError as e:      # all-ocean tiles do not exist
                print(f"  {name}: HTTP {e.code}, treated as sea")
                continue
        paths.append(p)
    srcs = [rasterio.open(p) for p in paths]
    mosaic, tf = merge(srcs, bounds=WINDOW, nodata=0)
    return mosaic[0].astype("float32"), tf


def main():
    plot = "--plot" in sys.argv
    window = box(*WINDOW)

    # --- coastline: land = window minus Overture ocean polygons ---------------
    water = read_overture("base", "water", ["id", "names", "subtype", "class", "geometry"])
    ocean_ll = shapely.intersection(water[water["class"] == "ocean"].union_all(), window)
    ocean = utm(ocean_ll).buffer(0)
    win = utm(window)
    land = win.difference(ocean)

    # --- bay: ocean behind the closing line -----------------------------------
    coast = land.boundary
    snap = lambda xy: nearest_points(coast, utm(Point(xy)))[0]
    mw, me = snap(MOUTH_WEST), snap(MOUTH_EAST)
    closing = LineString([mw, me])
    seed = utm(Point(BAY_SEED))
    bay = next(p for p in parts(ocean.difference(closing.buffer(1))) if p.contains(seed))
    bay_filled = fill(bay)                  # islands count as part of the bay
    open_sea = ocean.difference(bay_filled.buffer(2))

    # --- peninsula: land cut at the neck --------------------------------------
    mouth_mid = closing.interpolate(0.5, normalized=True)
    head = max((Point(c) for c in bay.exterior.coords), key=mouth_mid.distance)
    atl = nearest_points(open_sea, head)[0]
    neck = LineString([head, atl])
    # push both ends a little past the shore so the cut is clean
    dx, dy = (atl.x - head.x) / neck.length, (atl.y - head.y) / neck.length
    cut = LineString([(head.x - 60 * dx, head.y - 60 * dy), (atl.x + 60 * dx, atl.y + 60 * dy)])
    city = utm(Point(CITY))
    mainland_and_pen = land.difference(bay_filled)
    peninsula = next(p for p in parts(mainland_and_pen.difference(cut.buffer(1))) if p.contains(city))
    islands = unary_union([p for p in parts(land) if p.within(bay_filled)])

    core = unary_union([peninsula, bay_filled])
    area = core.buffer(MARGIN_M).simplify(40)
    area = shapely.Polygon(area.exterior)

    # --- axis and bands --------------------------------------------------------
    rect = core.minimum_rotated_rectangle
    c = list(rect.exterior.coords)
    e1, e2 = LineString(c[0:2]), LineString(c[1:3])
    long_edge = e1 if e1.length > e2.length else e2
    (x0, y0), (x1, y1) = long_edge.coords
    ux, uy = (x1 - x0) / long_edge.length, (y1 - y0) / long_edge.length
    if (mouth_mid.x - head.x) * ux + (mouth_mid.y - head.y) * uy > 0:   # t grows from mouth to head
        ux, uy = -ux, -uy
    vx, vy = -uy, ux                                    # across the axis
    if (bay_filled.centroid.x - peninsula.centroid.x) * vx + (bay_filled.centroid.y - peninsula.centroid.y) * vy > 0:
        vx, vy = -vx, -vy                               # v points to the Atlantic
    o = area.centroid
    T = lambda x, y: (x - o.x) * ux + (y - o.y) * uy
    ax, ay = np.array(area.exterior.coords).T
    ts = T(ax, ay)
    t0, t1 = ts.min(), ts.max()
    vs = (ax - o.x) * vx + (ay - o.y) * vy
    big = 2 * max(abs(vs.min()), abs(vs.max())) + 1000

    def strip(ta, tb):
        pts = [(ta, -big), (tb, -big), (tb, big), (ta, big)]
        return shapely.Polygon([(o.x + t * ux + v * vx, o.y + t * uy + v * vy) for t, v in pts])

    # --- which side: nearer the peninsula or nearer the bay ---------------------
    minx, miny, maxx, maxy = area.bounds
    W, H = int(math.ceil((maxx - minx) / CELL_M)), int(math.ceil((maxy - miny) / CELL_M))
    tf = from_origin(minx, maxy, CELL_M, CELL_M)
    r = lambda g: rasterize([(g, 1)], out_shape=(H, W), transform=tf, fill=0, dtype="uint8").astype(bool)
    m_pen, m_bay, m_area = r(peninsula), r(bay_filled), r(area)
    d_pen = distance_transform_edt(~m_pen)
    d_bay = distance_transform_edt(~m_bay)
    ring_lagoon = m_area & ~m_pen & ~m_bay & (d_bay < d_pen)
    ring = unary_union([shape(g) for g, v in shapes(ring_lagoon.astype("uint8"), mask=ring_lagoon, transform=tf) if v])
    lagoon_side = unary_union([bay_filled, ring.buffer(CELL_M * 1.5).simplify(CELL_M)]).difference(peninsula)
    lagoon_side = lagoon_side.intersection(area).buffer(0)
    pen_side = area.difference(lagoon_side).buffer(0)
    # keep only the main body of each side; hand crumbs to the other one
    for _ in range(2):
        crumbs = [p for p in parts(pen_side) if p.area < 0.2e6]
        pen_side = unary_union([p for p in parts(pen_side) if p.area >= 0.2e6])
        lagoon_side = unary_union([lagoon_side, *crumbs]).buffer(0)
        crumbs = [p for p in parts(lagoon_side) if p.area < 0.2e6]
        lagoon_side = unary_union([p for p in parts(lagoon_side) if p.area >= 0.2e6])
        pen_side = unary_union([pen_side, *crumbs]).buffer(0)

    # --- elevation ---------------------------------------------------------------
    dem_ll, dem_tf = fetch_dem()
    dem = np.zeros((H, W), "float32")
    reproject(dem_ll, dem, src_transform=dem_tf, src_crs="EPSG:4326", dst_transform=tf,
              dst_crs=UTM, resampling=Resampling.bilinear)
    m_land = r(land)
    cell_km2 = CELL_M * CELL_M / 1e6
    rows, cols = np.indices((H, W))
    X = minx + (cols + 0.5) * CELL_M
    Y = maxy - (rows + 0.5) * CELL_M
    Tgrid = T(X, Y)

    pen_elev = dem[m_pen]
    top = np.unravel_index(np.argmax(np.where(m_pen, dem, -1)), dem.shape)
    summit = ll(Point(X[top], Y[top]))
    edges = np.arange(0, math.ceil(pen_elev.max() / HYPS_BAND_M) * HYPS_BAND_M + HYPS_BAND_M, HYPS_BAND_M)
    hist, _ = np.histogram(pen_elev, bins=edges)

    tp = Tgrid[m_pen]
    pt0, pt1 = tp.min(), tp.max()
    profile = []
    for a in np.arange(pt0, pt1, PROFILE_STEP_M):
        sel = m_pen & (Tgrid >= a) & (Tgrid < a + PROFILE_STEP_M)
        if sel.sum() < 4:
            continue
        profile.append([round(float(a - pt0 + PROFILE_STEP_M / 2) / 1000, 2),
                        round(float(np.percentile(dem[sel], 98)), 1),
                        round(float(sel.sum() * CELL_M * CELL_M / PROFILE_STEP_M) / 1000, 2)])

    # --- shoreline ---------------------------------------------------------------
    shore_all = land.boundary.intersection(area.buffer(-1))
    near_bay = bay_filled.buffer(5)
    isl = islands.buffer(5) if not islands.is_empty else None
    shore = {}
    shore["island"] = shore_all.intersection(isl) if isl is not None else LineString()
    rest = shore_all.difference(isl) if isl is not None else shore_all
    shore["lagoon"] = rest.intersection(near_bay)
    shore["atlantic"] = rest.difference(near_bay)
    shore_rows = []
    for side, g in shore.items():
        lines = [p for p in parts(g) if p.geom_type in ("LineString", "MultiLineString") and p.length > 0]
        if not lines:
            continue
        merged = unary_union(lines)
        merged = linemerge(merged) if merged.geom_type == "MultiLineString" else merged
        for p in parts(merged):
            if p.length < 150:
                continue
            shore_rows.append({"side": side, "length_km": round(p.length / 1000, 2), "geometry": p.simplify(8)})
    shore_gdf = gpd.GeoDataFrame(shore_rows, crs=UTM)
    shore_km = shore_gdf.groupby("side")["length_km"].sum().round(1).to_dict()

    # --- sectors -------------------------------------------------------------------
    step = (t1 - t0) / N_BANDS
    sector_rows = []
    for i in range(N_BANDS):
        band = strip(t0 + i * step, t0 + (i + 1) * step)
        for side, body in (("peninsula", pen_side), ("lagoon", lagoon_side)):
            g = body.intersection(band).buffer(0)
            if g.is_empty or g.area < 1e5:
                continue
            g = max(parts(g), key=lambda p: p.area) if side == "lagoon" else g
            m = r(g)
            lm = m & m_land
            sid = f"{'P' if side == 'peninsula' else 'L'}{i + 1}"
            land_g = g.intersection(peninsula if side == "peninsula" else land)
            water_g = g.intersection(bay if side == "lagoon" else open_sea)
            target = land_g if side == "peninsula" else water_g
            if target.is_empty or target.area < 1e5:
                target = g
            pt = max(parts(target), key=lambda p: p.area).representative_point()
            row = {
                "id": sid, "side": side, "band": i + 1,
                "km_from": round(i * step / 1000, 1), "km_to": round((i + 1) * step / 1000, 1),
                "area_km2": round(g.area / 1e6, 1), "land_km2": round(land_g.area / 1e6, 1),
                "shore_km": round(shore_all.intersection(g).length / 1000, 1),
                "elev_mean": round(float(dem[lm].mean()), 1) if lm.any() else 0.0,
                "elev_max": round(float(dem[lm].max())) if lm.any() else 0,
            }
            p_ll = ll(pt)
            row["pt_lon"], row["pt_lat"] = round(p_ll.x, 4), round(p_ll.y, 4)
            if side == "peninsula":
                # wave point: off the Atlantic shore of this sector, across the axis
                sea = g.intersection(open_sea)
                base = (max(parts(sea), key=lambda p: p.area) if not sea.is_empty else g).centroid
                v_out = max(((x - o.x) * vx + (y - o.y) * vy) for x, y in np.array(g.exterior.coords if g.geom_type == "Polygon" else max(parts(g), key=lambda p: p.area).exterior.coords))
                tt = T(base.x, base.y)
                sp = ll(Point(o.x + tt * ux + (v_out - MARGIN_M + SEA_POINT_OFFSHORE_M) * vx,
                              o.y + tt * uy + (v_out - MARGIN_M + SEA_POINT_OFFSHORE_M) * vy))
                row["sea_lon"], row["sea_lat"] = round(sp.x, 4), round(sp.y, 4)
            row["geometry"] = g.simplify(15)
            sector_rows.append(row)
    sectors = gpd.GeoDataFrame(sector_rows, crs=UTM)

    # --- stats -----------------------------------------------------------------------
    tide = ll(Point(mouth_mid.x - 4000 * ux, mouth_mid.y - 4000 * uy))   # just outside the mouth
    b = ll(area).bounds
    cl = ll(closing)
    stats = {
        "name": "Dakhla peninsula and bay",
        "city": {"lon": CITY[0], "lat": CITY[1]},
        "center": [round(v, 4) for v in ll(core.centroid).coords[0]],
        "bbox": [round(v, 4) for v in b],
        "area_km2": round(area.area / 1e6, 1),
        "peninsula_km2": round(peninsula.area / 1e6, 1),
        "bay_km2": round(bay.area / 1e6, 1),
        "islands_km2": round(islands.area / 1e6, 2) if not islands.is_empty else 0,
        "peninsula_km": round(float(pt1 - pt0) / 1000, 1),
        "peninsula_width_km": round(peninsula.area / float(pt1 - pt0) / 1000, 1),
        "shore_km": shore_km,
        "mouth": {"west": [round(v, 4) for v in cl.coords[0]], "east": [round(v, 4) for v in cl.coords[1]],
                  "width_km": round(closing.length / 1000, 1)},
        "neck_km": round(neck.length / 1000, 1),
        "tide_point": {"lon": round(tide.x, 4), "lat": round(tide.y, 4)},
        "axis_bearing": round((math.degrees(math.atan2(ux, uy)) + 360) % 360),
        "elev_mean": round(float(pen_elev.mean()), 1),
        "elev_max": round(float(pen_elev.max())),
        "summit": {"lon": round(summit.x, 5), "lat": round(summit.y, 5)},
        "low_ground_pct": {str(z): round(float((pen_elev < z).mean()) * 100, 1) for z in (2, 5, 10)},
        "margin_m": MARGIN_M,
        "hypsometry": {"band_m": HYPS_BAND_M, "from_m": [int(v) for v in edges[:-1]],
                       "area_km2": [round(float(v) * cell_km2, 2) for v in hist]},
        "profile": profile,
    }

    write("area.geojson", gpd.GeoDataFrame([{"name": stats["name"], "area_km2": stats["area_km2"]}],
                                           geometry=[area], crs=UTM).to_crs(4326))
    write("sectors.geojson", sectors.to_crs(4326))
    write("shore.geojson", shore_gdf.to_crs(4326))
    json.dump(stats, open(os.path.join(OUT, "bay.json"), "w"), separators=(",", ":"))
    print(json.dumps({k: v for k, v in stats.items() if k not in ("hypsometry", "profile")}, indent=1))
    print(sectors.drop(columns="geometry").to_string())

    if plot:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        fig, ax = plt.subplots(figsize=(12, 12))
        gpd.GeoSeries([land.intersection(area.buffer(4000))]).plot(ax=ax, color="#e5e0d5")
        sectors.plot(ax=ax, column="id", alpha=0.45, edgecolor="k", cmap="tab20")
        shore_gdf.plot(ax=ax, column="side", lw=1.2, cmap="cool")
        gpd.GeoSeries([closing, cut]).plot(ax=ax, color="red", lw=2)
        for _, s in sectors.iterrows():
            p = utm(Point(s.pt_lon, s.pt_lat))
            ax.plot(p.x, p.y, "k.")
            ax.annotate(s.id, (p.x, p.y), fontsize=11, weight="bold")
            if s.side == "peninsula":
                q = utm(Point(s.sea_lon, s.sea_lat))
                ax.plot(q.x, q.y, "b^")
        tq = utm(Point(stats["tide_point"]["lon"], stats["tide_point"]["lat"]))
        ax.plot(tq.x, tq.y, "g*", ms=14)
        ax.set_aspect("equal")
        plt.savefig(os.path.join(CACHE, "bay.png"), dpi=70, bbox_inches="tight")


if __name__ == "__main__":
    main()
