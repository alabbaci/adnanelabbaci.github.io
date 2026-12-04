"""
02_reference_numbers.py

Works out, with shapely on exact geometry, the numbers the Geo Bench page
should give for a handful of operations. The README compares them with what
the page returns from its raster passes.

Reads dakhla-gpu/data/dakhla.json, so run 01_build_city.py first.
"""

import json
import os

import numpy as np
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

HERE = os.path.dirname(os.path.abspath(__file__))
d = json.load(open(os.path.join(HERE, "..", "data", "dakhla.json")))
B, L, P = d["buildings"], d["links"], d["pois"]
window = box(0, 0, *d["meta"]["size"])

# buildings: rings are listed one after another, `rn` per building
xy = np.array(B["xy"]).reshape(-1, 2) / 10
buildings, v, r = [], 0, 0
for b in range(B["n"]):
    rings = []
    for _ in range(B["rn"][b]):
        n = B["rs"][r]
        r += 1
        rings.append(xy[v:v + n])
        v += n
    buildings.append(Polygon(rings[0], rings[1:]).buffer(0))

lxy = np.array(L["xy"]).reshape(-1, 2) / 10
roads, s = [], 0
for n in L["len"]:
    roads.append(LineString(lxy[s:s + n]))
    s += n

places = [Point(P["xy"][2 * i] / 10, P["xy"][2 * i + 1] / 10) for i in range(P["n"])]

ha = lambda g: g.area / 1e4
near_places = unary_union([p.buffer(150, 64) for p in places]).intersection(window)
near_roads = unary_union([l.buffer(50, 16) for l in roads]).intersection(window)
near_buildings = unary_union([b.buffer(20, 16) for b in buildings]).intersection(window)
cut = [l.intersection(near_places).length for l in roads]

rows = [
    ("Buffer, 150 m around places", "%.1f ha" % ha(near_places)),
    ("Select, buildings within 150 m of a place", "%d buildings" % sum(b.intersects(near_places) for b in buildings)),
    ("Clip, roads to that buffer", "%d links, %.1f km" % (sum(x > 0 for x in cut), sum(cut) / 1e3)),
    ("Buffer, 50 m around roads", "%.1f ha" % ha(near_roads)),
    ("Select, buildings within 50 m of a road", "%d buildings" % sum(b.intersects(near_roads) for b in buildings)),
    ("Buffer, 20 m around buildings", "%.1f ha" % ha(near_buildings)),
    ("Clip, that to the 50 m road buffer", "%.1f ha" % ha(near_buildings.intersection(near_roads))),
    ("Merge, the same two", "%.1f ha" % ha(near_buildings.union(near_roads))),
]
for name, value in rows:
    print(f"{name:45s} {value}")
