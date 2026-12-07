#!/usr/bin/env python3
"""Land masks for the Dakhla Coast Monitor grid.

Land is the study box minus the Overture Maps ocean polygons (the same coastline the
other Dakhla pages of this repository use). Written once and committed; re-run only
when the study box or the Overture release changes.

Outputs (pipeline/static/masks/):
  landmask_core_{20,40}m.tif        1 = land, 0 = sea
  landmask_buffer200_{20,40}m.tif   1 = land or within 200 m of it (detector exclusion)
  mask_provenance.json              release, counts, areas
and ../data/coast.geojson (simplified coastline for the viewer).

    pip install -r requirements-masks.txt
    python build_masks.py [--plot check.png]
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import numpy as np
import pyarrow.compute as pc
import pyarrow.dataset as ds
import rasterio
import s3fs
import shapely
from affine import Affine
from pyproj import Transformer
from rasterio.features import rasterize
from scipy import ndimage
from shapely.geometry import box, mapping

HERE = Path(__file__).resolve().parent
CFG = json.loads((HERE / "config" / "study_area.json").read_text())
OVERTURE_RELEASE = os.environ.get("OVERTURE_RELEASE", "2026-11-18.0")
S3_ROOT = f"overturemaps-us-west-2/release/{OVERTURE_RELEASE}"
CACHE = Path(os.environ.get("DCM_CACHE", HERE / ".cache"))


def s3():
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    cfg = {"proxies": {"https": proxy, "http": proxy}} if proxy else {}
    return s3fs.S3FileSystem(anon=True, config_kwargs=cfg, client_kwargs={"region_name": "us-west-2"})


def read_ocean(bbox):
    """Overture base/water polygons of class 'ocean' that touch the box (WGS84 geometries)."""
    CACHE.mkdir(parents=True, exist_ok=True)
    cache = CACHE / f"ocean_{OVERTURE_RELEASE}_{'_'.join(f'{v:.2f}' for v in bbox)}.wkb.json"
    if cache.exists():
        return [shapely.from_wkb(bytes.fromhex(h)) for h in json.loads(cache.read_text())]
    xmin, ymin, xmax, ymax = bbox
    flt = ((pc.field("bbox", "xmin") < xmax) & (pc.field("bbox", "xmax") > xmin)
           & (pc.field("bbox", "ymin") < ymax) & (pc.field("bbox", "ymax") > ymin)
           & (pc.field("class") == "ocean"))
    dataset = ds.dataset(f"{S3_ROOT}/theme=base/type=water/", filesystem=s3(), format="parquet")
    tab = dataset.to_table(filter=flt, columns=["id", "class", "geometry"])
    geoms = [shapely.from_wkb(g) for g in tab.column("geometry").to_pylist()]
    print(f"  Overture {OVERTURE_RELEASE} base/water class=ocean: {len(geoms)} polygons")
    cache.write_text(json.dumps([g.wkb_hex for g in geoms]))
    return geoms


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--plot", default="")
    a = ap.parse_args()
    bbox = CFG["processing_bbox"]
    pad = 0.15
    wide = (bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad)
    window = box(*wide)
    ocean_ll = shapely.intersection(shapely.union_all(read_ocean(wide)), window)
    to_utm = Transformer.from_crs("EPSG:4326", CFG["crs"], always_xy=True)
    to_ll = Transformer.from_crs(CFG["crs"], "EPSG:4326", always_xy=True)
    tf = lambda g, t: shapely.transform(g, lambda c: np.column_stack(t.transform(c[:, 0], c[:, 1])))
    win_utm = tf(shapely.segmentize(window, 0.01), to_utm)
    ocean = tf(ocean_ll, to_utm).buffer(0)
    land = win_utm.difference(ocean)
    x0, y0, x1, y1 = CFG["grid"]["bbox_utm"]
    out = HERE / "static" / "masks"
    out.mkdir(parents=True, exist_ok=True)
    prov = {"source": f"Overture Maps {OVERTURE_RELEASE}, theme=base type=water class=ocean; land = box minus ocean",
            "crs": CFG["crs"], "bbox_utm": [x0, y0, x1, y1], "coast_buffer_m": CFG["coast_buffer_m"], "grids": {}}
    base = None
    for res in (20, 40):
        w, h = int(round((x1 - x0) / res)), int(round((y1 - y0) / res))
        tr = Affine(res, 0, x0, 0, -res, y1)
        # all_touched: a cell is land when the land polygon touches it (conservative for a sea-only detector)
        core = rasterize([(land, 1)], out_shape=(h, w), transform=tr, fill=0, dtype="uint8", all_touched=True)
        dist = ndimage.distance_transform_edt(core == 0, sampling=res)
        buf = ((core == 1) | (dist <= CFG["coast_buffer_m"])).astype("uint8")
        prof = dict(driver="GTiff", height=h, width=w, count=1, dtype="uint8", crs=CFG["crs"], transform=tr,
                    tiled=True, blockxsize=512, blockysize=512, compress="DEFLATE", NBITS=1)
        for name, arr in (("core", core), ("buffer200", buf)):
            p = out / f"landmask_{name}_{res}m.tif"
            with rasterio.open(p, "w", **prof) as d:
                d.write(arr, 1)
            print(f"  wrote {p.name} ({p.stat().st_size / 1024:.0f} kB)")
        prov["grids"][f"{res}m"] = {"width": w, "height": h, "land_km2": round(float(core.sum()) * res * res / 1e6, 1),
                                    "sea_km2": round(float((core == 0).sum()) * res * res / 1e6, 1),
                                    "sea_outside_buffer_km2": round(float((buf == 0).sum()) * res * res / 1e6, 1)}
        if res == 40:
            base = core
    (out / "mask_provenance.json").write_text(json.dumps(prov, indent=1))

    # viewer coastline: the land edge inside the study box, simplified to ~60 m
    proc = tf(shapely.segmentize(box(*bbox), 0.01), to_utm)
    coast = land.intersection(proc).boundary.intersection(proc.buffer(-50)).simplify(60)
    coast_ll = tf(coast, to_ll)
    geo = mapping(shapely.set_precision(coast_ll, 1e-5))
    data = HERE.parent / "data"
    data.mkdir(exist_ok=True)
    (data / "coast.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"kind": "coastline", "source": f"Overture Maps {OVERTURE_RELEASE}"}, "geometry": geo}]},
        separators=(",", ":")))
    print(f"  wrote data/coast.geojson ({(data / 'coast.geojson').stat().st_size / 1024:.0f} kB)")
    print(json.dumps(prov["grids"], indent=1))
    if a.plot:
        from PIL import Image
        Image.fromarray(np.where(base[::4, ::4] == 1, 200, 30).astype("uint8")).save(a.plot)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
