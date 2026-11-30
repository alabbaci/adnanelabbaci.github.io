"""Download the Overture Maps layers the twin is built from.

Reads the public GeoParquet release on S3 (anonymous, bbox-filtered) and keeps
one Parquet file per layer in pipeline/.cache/. Nothing else in the pipeline
touches the network, so the scene can be rebuilt offline afterwards.

    python 01_fetch_overture.py            # skip layers already cached
    python 01_fetch_overture.py --refresh  # download again
"""
from __future__ import annotations

import sys
import time

import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.parquet as pq
import s3fs

from common import BBOX, CACHE, CONTEXT_BBOX, OVERTURE_RELEASE, S3_BUCKET

LAYERS = {
    "land": ("base", "land", ["id", "geometry", "subtype", "class", "names"]),
    "water": ("base", "water", ["id", "geometry", "subtype", "class", "names"]),
    "land_use": ("base", "land_use", ["id", "geometry", "subtype", "class", "names"]),
    "infrastructure": ("base", "infrastructure", ["id", "geometry", "subtype", "class", "names"]),
    "building": ("buildings", "building",
                 ["id", "geometry", "height", "num_floors", "class", "subtype", "names", "sources"]),
    "segment": ("transportation", "segment",
                ["id", "geometry", "subtype", "class", "subclass", "names", "connectors",
                 "speed_limits", "road_surface", "road_flags", "access_restrictions"]),
    "place": ("places", "place",
              ["id", "geometry", "names", "categories", "basic_category", "confidence",
               "sources", "operating_status"]),
    "division": ("divisions", "division", ["id", "geometry", "subtype", "names", "population"]),
    # Coastline for the horizon: the same water layer over a much wider box,
    # so the land does not end at the edge of the detailed area.
    "water_context": ("base", "water", ["id", "geometry", "subtype", "class"]),
}


def main() -> None:
    refresh = "--refresh" in sys.argv
    CACHE.mkdir(exist_ok=True)
    fs = s3fs.S3FileSystem(anon=True, client_kwargs={"region_name": "us-west-2"})
    for name, (theme, typ, cols) in LAYERS.items():
        xmin, ymin, xmax, ymax = CONTEXT_BBOX if name.endswith("_context") else BBOX
        inside = ((pc.field("bbox", "xmin") < xmax) & (pc.field("bbox", "xmax") > xmin)
                  & (pc.field("bbox", "ymin") < ymax) & (pc.field("bbox", "ymax") > ymin))
        if name.endswith("_context"):
            inside = inside & (pc.field("subtype") == "ocean")
        out = CACHE / f"{name}.parquet"
        if out.exists() and not refresh:
            print(f"{name}: cached")
            continue
        t = time.time()
        d = ds.dataset(f"{S3_BUCKET}/release/{OVERTURE_RELEASE}/theme={theme}/type={typ}/",
                       filesystem=fs, format="parquet")
        keep = [c for c in cols if c in d.schema.names]
        table = d.to_table(filter=inside, columns=keep)
        pq.write_table(table, out)
        print(f"{name}: {table.num_rows} rows, {time.time() - t:.0f} s"
              + (f" (not in this release: {sorted(set(cols) - set(keep))})" if len(keep) < len(cols) else ""))


if __name__ == "__main__":
    main()
