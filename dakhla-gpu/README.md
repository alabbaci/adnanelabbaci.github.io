# Dakhla on the GPU

Two pages that run spatial work for Dakhla on the graphics card of whoever
opens them.

**▶ [Dakhla Sightline](index.html)**, served by GitHub Pages at `/dakhla-gpu/`:
what a car at an intersection can see, ray traced against the buildings
around it.

**▶ [Dakhla Geo Bench](bench/index.html)**, at `/dakhla-gpu/bench/`: select,
buffer, clip and merge on the town's buildings, roads, intersections and
places, with GeoJSON out.

They follow a LinkedIn post about two apps built on
[NVIDIA cuGeo](https://github.com/NVIDIA/cuGeo) (GPU spatial operations, a
developer preview): a field-of-view tool for autonomous vehicles from lidar
and building footprints, and a small interface for basic geo operations. The
post used Overture Maps and USGS lidar, and dressed both apps as an 1980s car
dashboard. These pages take the idea, the data source and the dashboard to
Dakhla.

## What is different from the post, and why

| The post | Here |
|---|---|
| NVIDIA cuGeo on an NVIDIA card | **WebGL2 shaders on the visitor's card.** cuGeo needs CUDA on a server; this site is static files. Nothing here uses cuGeo. |
| USGS lidar for the surface | **No lidar exists for Dakhla** (USGS 3DEP covers the United States). The surface is Overture footprints raised to a height, on flat ground. The scan is simulated against that model. |
| Overture buildings, roads, places | The same, release `2026-11-18.0`. |

Both pages say this in their About sheet.

## Dakhla Sightline

![Dakhla Sightline](../images/dakhla_sightline.jpg)

Put a car on any of 3,191 intersections. Three levers set the sensor: height
above the road (1 to 30 m), range (30 to 300 m) and field of view (a 30°
camera up to a 360° lidar). The page shows:

- the ground and walls the sensor sees, and in amber the road within range
  that a building hides;
- for each street leaving the intersection, how far down it the sensor sees,
  against the distance a car coming at that street's speed needs to stop;
- the share of open ground in view, the buildings hit and the places in view;
- the scan as the sensor would get it back, a strip of 2,048 by 64 beams.

Drive with the arrow keys or the pad: up goes to the next intersection ahead,
left and right turn to the next street. The address bar keeps the position
and the lever settings, so a view can be shared as a link.

How it is computed, each time a lever moves:

1. Footprints within 320 m are drawn into a height raster, 1,024 cells a
   side, 0.625 m each.
2. A fragment shader marches a ray from the sensor to every ground cell
   (target 1 m above the ground), and another marches one ray per beam of the
   scan.
3. The results are read back to count ground, road, buildings and places.
4. Sight distance down a street follows the street through bends of up to 40°.
   Stopping distance is `0.278·V·2.5 + V² / (254·0.347)` (2.5 s reaction,
   braking at 3.4 m/s²). `V` is the mapped speed limit, or 60, 50, 40 or
   20 km/h by road class where none is mapped, which is almost everywhere.

What it leaves out:

- Only buildings block the view. Walls, parked cars, trees, signs and people
  are not in the data, so the real view is smaller.
- The ground is flat.
- Heights are thin: 2 of 3,590 buildings have a mapped height and 836 a floor
  count (× 3.2 m). The other 2,752 are assumed to have two floors, 6.4 m.
  From a car this changes nothing, since every building is taller than the
  sensor. Above 3 m the result leans on assumed heights and a lamp says so.
- Footprints are coarse: a block is often one polygon, and some districts
  have none and read as open ground.

## Dakhla Geo Bench

![Dakhla Geo Bench](../images/dakhla_geobench.jpg)

Four operations on four layers. Each result is a new layer that can feed the
next operation or be saved as GeoJSON.

| | |
|---|---|
| **Select** | Keep the features that match a value, lie within a distance of another layer, or fall in a box drawn on the map. |
| **Buffer** | The area within 5 to 1,000 m of a layer. |
| **Clip** | Cut a layer to the shape of another. |
| **Merge** | Combine two layers. Areas dissolve together. |

How it runs:

- One grid covers the town: 4 m cells, 2,000 by 3,250 (`?cell=2`, `8` or
  `16` changes it).
- Distance comes from **jump flooding**. Lines, points and edges are drawn
  into the grid as exact nearest points, then about a dozen passes spread
  them, so every cell knows the vector to the nearest part of the layer. A
  second raster marks the inside of footprints and areas, which gives a signed
  distance. A buffer is that field less the distance.
- Clip and merge on areas are the larger or the smaller of two fields.
- To test features against an area, the card looks the field up at sample
  points (every 2 m along roads, a 2 m lattice across footprints, plus every
  corner) and adds the hits per feature into a small table with additive
  blending. That gives the count, and the length or area inside.
- Matching a value is a plain filter in JavaScript.
- Saving an area traces its outline off the grid (marching squares, then
  thinning), and checks that no two outlines cross before writing.

### Checked against shapely

`pipeline/02_reference_numbers.py` works the same operations out on exact
geometry. At the default 4 m grid:

| Operation | Geo Bench | shapely |
|---|---|---|
| Buffer, 150 m around places | 604.8 ha | 604.5 ha |
| Select, buildings within 150 m of a place | 2,059 | 2,058 |
| Clip, roads to that buffer | 3,412 links, 148.5 km | 3,417 links, 148.5 km |
| Buffer, 50 m around roads | 1,882.3 ha | 1,881.9 ha |
| Select, buildings within 50 m of a road | 3,371 | 3,371 |
| Buffer, 20 m around buildings | 649.2 ha | 649.0 ha |
| Clip, that to the 50 m road buffer | 591.5 ha | 591.3 ha |
| Merge, the same two | 1,940.0 ha | 1,939.6 ha |

Five links enter the buffer by less than a metre, which is less than the 2 m
between sample points, and that matches the five the bench misses. The saved
outline of the 20 m building buffer (238 polygons, 133 holes) is a valid
polygon and differs from shapely's by 4 ha of 649.

What to keep in mind:

- Areas are rasters. Edges are placed to a fraction of a cell; areas and
  lengths are good to about 1%.
- A clipped layer is drawn cut and measured cut, but its features are saved
  whole, with the part inside as a property.
- Timings include reading the result back, and describe the device in hand.

## How it was tested

In headless Chromium with software rendering (SwiftShader), which is the
only renderer the build machine has. There a Sightline scan takes 170 to
370 ms and a bench operation 1.3 to 2.9 s at 4 m cells. **Neither page has
been timed on a real graphics card yet**, so the README gives no such figure;
each page shows its own timing, and a lamp comes on when the browser has no
card to use.

Both pages need WebGL2 with float render targets (`EXT_color_buffer_float`),
which desktop and recent mobile browsers have. Without `EXT_float_blend` the
bench still counts features but cannot give cut lengths and areas.

## Data

One file, `data/dakhla.json` (1.2 MB), built by `pipeline/01_build_city.py`
from [Overture Maps](https://overturemaps.org/) release `2026-11-18.0`:

| | |
|---|---|
| Window | 8 by 13 km in UTM 28N, south-west corner at 400000 E, 2616500 N |
| Buildings | 3,590 footprints, 1.99 km²: 1,332 from OpenStreetMap, 2,258 from Microsoft ML Buildings |
| Roads | 5,142 segments cut at their connectors into 5,629 links, 384.8 km |
| Intersections | 3,191 connectors where three or more drivable links meet |
| Places | 253 |
| Land | 37.6 km², for the coastline |

Coordinates are whole decimetres from the corner of the window. The file
carries a cubic polynomial back to longitude and latitude, checked against
pyproj to under a centimetre across the window.

To rebuild:

```bash
pip install -r dakhla-gpu/pipeline/requirements.txt
```

```bash
python dakhla-gpu/pipeline/01_build_city.py
```

```bash
python dakhla-gpu/pipeline/02_reference_numbers.py
```

The first script reads Overture's GeoParquet from S3 without an account and
keeps its extracts in `pipeline/.cache/`.

## Files

```
dakhla-gpu/
  index.html, sightline.css, sightline.js     Sightline
  bench/index.html, bench.css, bench.js       Geo Bench: the page
  bench/engine.js                             Geo Bench: layers and the passes
  bench/trace.js                              outlines of areas, for saving
  shared/gl.js, city.js                       WebGL2 helpers, the data loader
  shared/dash.css, fonts/                     the dashboard kit
  data/dakhla.json                            the town
  pipeline/                                   builds the data, checks the numbers
```

No build step and no dependencies at run time.

## The look

An early-eighties digital dashboard: oxblood moulded plastic, black glass,
blue-green vacuum-fluorescent readouts, amber for warnings, a red pinstripe,
seven-segment numerals. The post made the same choice and gave its reasons.

Fonts, all under the SIL Open Font License and kept in `shared/fonts/` with
their licences: [Michroma](https://fonts.google.com/specimen/Michroma),
[Barlow Semi Condensed](https://github.com/jpt/barlow) and
[DSEG7](https://github.com/keshikan/DSEG).

## Licence

Code: MIT, see [LICENSE](../LICENSE). Data: Overture Maps, which includes
© OpenStreetMap contributors and Microsoft ML Buildings, under
[ODbL](https://opendatacommons.org/licenses/odbl/).

It sits beside the other Dakhla pages of this repository: the
[3D heat map](../README.md), the [digital twin](../citytwin/README.md),
[One week in Dakhla](../dakhla/README.md) and
[Dakhla Watch](../dakhla-watch/README.md).
