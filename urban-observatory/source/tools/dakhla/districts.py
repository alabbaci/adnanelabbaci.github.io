# SPDX-License-Identifier: MIT
"""Step 1. Cut the municipality of Dakhla into 16 analytical districts.

There is no open official neighbourhood boundary for Dakhla. The commune is cut along its main
roads (Overture/OpenStreetMap: trunk to tertiary) plus the hand-placed lines below, where no main
road separates two neighbourhoods. Each piece takes the name used in the addresses found inside
it (Overture Places). The result is a frame for analysis, NOT an administrative division.
"""
import geopandas as gpd
from shapely.geometry import LineString, Point
from shapely.ops import polygonize, unary_union
from geo import SPATIAL, UTM, commune, overture

# coordinates below: UTM 28N, metres east of 400 000 and north of 2 600 000
def line(*pts):
    return LineString([(400000 + x, 2600000 + y) for x, y in pts])

CUTS = [
    line((-9000, 17600), (9000, 17600)),                                   # Lassarga | industrial zone and port
    line((-9000, 26200), (20000, 26200)),                                  # Oum Labouir | northern plain
    line((2720, 20430), (2330, 20900), (1000, 21900)),                     # El Wahda | industrial zone
    line((3290, 19690), (3700, 18000)),                                    # Errahma's shore | port
    line((4080, 19660), (4300, 18900)), line((4515, 20300), (4900, 20000)),
    line((5230, 21230), (5700, 20900)), line((6000, 22590), (6600, 22600)),   # the bay shore, quarter by quarter
    line((1000, 24200), (2300, 23640), (4300, 22850)), line((2460, 22495), (1500, 22700)),   # Ennahda
    line((4900, 21500), (4980, 22720), (5010, 23000), (5880, 24440)), line((4980, 22720), (5790, 22720)),   # airport fence
    line((5880, 24440), (6270, 24310), (6420, 24540), (6900, 24480), (7600, 24480)),
    line((5880, 24440), (6400, 25620), (6830, 25680), (7100, 25480), (7700, 25480)),         # El Kassam, El Amal
    line((3000, 21410), (3990, 20990)),                                    # El Hassani | El Aouda
]
CENTRE, WEST = ("Centre", "الوسط"), ("West side", "الواجهة الغربية")
NORTH, SOUTH = ("North", "الشمال"), ("South and port", "الجنوب والميناء")
DISTRICTS = [   # id, English, Arabic, sector, points that belong to it
    ("DK01", "City centre", "وسط المدينة", CENTRE, [(4831, 20958), (5321, 21328)]),
    ("DK02", "Oum Tounsi", "أم التونسي", CENTRE, [(4476, 21088)]),
    ("DK03", "El Massira", "المسيرة", CENTRE, [(4308, 20375), (4298, 20174), (4196, 19875), (4146, 20586), (3997, 20381), (4025, 20208)]),
    ("DK04", "Errahma", "الرحمة", CENTRE, [(3723, 19937), (3616, 20284), (3750, 19500)]),
    ("DK05", "Essalam", "السلام", WEST, [(3145, 19933), (2954, 20388), (3334, 20379)]),
    ("DK06", "El Hassani", "الحسني", WEST, [(3300, 20900)]),
    ("DK07", "El Aouda", "العودة", WEST, [(3700, 21300), (4189, 21469), (3941, 20890), (3742, 20465)]),
    ("DK08", "El Wahda", "الوحدة", WEST, [(3639, 21630), (2800, 21300)]),
    ("DK09", "Ennahda", "النهضة", WEST, [(3500, 22700), (2320, 23200)]),
    ("DK10", "Moulay Rachid", "مولاي رشيد", NORTH, [(5659, 22054), (5400, 22300)]),
    ("DK11", "El Montazah", "المنتزه", NORTH, [(5600, 23100), (6200, 23500)]),
    ("DK12", "El Kassam and El Amal", "القسم والأمل", NORTH, [(6300, 24900), (6700, 24900)]),
    ("DK13", "Airport and northern plain", "المطار والسهل الشمالي", NORTH, [(4100, 24500), (4700, 23000), (7100, 25900)]),
    ("DK14", "Oum Labouir", "أم لبوير", NORTH, [(6434, 27376), (7116, 30130), (8151, 30897), (6100, 28400)]),
    ("DK15", "Industrial zone and port", "المنطقة الصناعية والميناء", SOUTH, [(2000, 20300), (2700, 19000), (1871, 18972), (1200, 19500)]),
    ("DK16", "Lassarga", "لاسركا", SOUTH, [(-2000, 14500)]),
]


def main():
    com = commune()
    roads = overture("transportation", "segment", ["names", "subtype", "class", "road_flags"])
    roads = roads[(roads["subtype"] == "road") & roads["class"].isin(["trunk", "primary", "secondary", "tertiary"])]
    cells = [c for c in polygonize(unary_union([*roads.geometry, com.boundary, *CUTS])) if c.representative_point().within(com)]
    owner = {}
    for k, (did, *_rest, pts) in enumerate(DISTRICTS):
        for x, y in pts:
            hit = [n for n, c in enumerate(cells) if c.contains(Point(400000 + x, 2600000 + y))]
            if not hit or owner.get(hit[0], k) != k:
                raise SystemExit(f"{did}: point {x},{y} is outside the commune or already taken; the road network changed")
            owner[hit[0]] = k
    # what no point names (roundabouts, slivers) joins the neighbour it shares most border with
    left = set(range(len(cells))) - set(owner)
    while left:
        for n in sorted(left, key=lambda n: -cells[n].area):
            shared = {}
            for m, k in owner.items():
                length = cells[n].boundary.intersection(cells[m].boundary).length
                if length:
                    shared[k] = shared.get(k, 0) + length
            if shared:
                owner[n] = max(shared, key=shared.get)
                left.discard(n)
                break
        else:
            raise SystemExit("some pieces touch no district")
    g = gpd.GeoDataFrame([{
        "id": d[0], "name_en": d[1], "name_ar": d[2], "borough_en": d[3][0], "borough_ar": d[3][1],
        "geometry": unary_union([cells[n] for n, k in owner.items() if k == i]).buffer(0.5).buffer(-0.5),
    } for i, d in enumerate(DISTRICTS)], crs=UTM)
    if abs(g.area.sum() - com.area) > 500:
        raise SystemExit("the districts do not add up to the commune")
    out = SPATIAL / "boundaries"
    out.mkdir(parents=True, exist_ok=True)
    g.to_crs(4326).to_file(out / "districts.geojson", driver="GeoJSON", COORDINATE_PRECISION=6)
    print(g.assign(km2=g.area / 1e6)[["id", "name_en", "km2"]].round(3).to_string(index=False), f"\ntotal {com.area / 1e6:.2f} km²")


if __name__ == "__main__":
    main()
