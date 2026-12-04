# 🌊 Kenitra Flood Simulator

A flood on the Oued Sebou at Kenitra, Morocco, routed live in the browser.

**[Open the simulator](index.html)**

The idea comes from a post by the author of [MRRpy](https://github.com/SauravBhattarai19/MRRpy)
about flood maps at 15 m: take Google Research's new **GEM-15** terrain, fill
the rivers it leaves empty using only its own banks, then run a 2D flood on it.
This app does that for Kenitra and the lower Sebou, and lets you set the flood
yourself.

## What it does

1. **Terrain.** GEM-15 v1.1.0 (15 m, from sub-metre stereo satellite images)
   has no data under water, so the Sebou, the Gharb canals and the merjas are
   holes. They are filled with the three rules from the post:
   fit the largest circle at each place in the river; water cannot stand above
   the lowest bank that circle touches; and it must run downhill to the sea.
   The author's code for this is not yet released, so `pipeline/riverfill.py`
   is written from the description in the post.
2. **Flow.** The local-inertial shallow-water scheme (Bates et al., 2010) with
   the same choices as MRRpy's `Flood2D` solver, written twice: as WebGL2
   shaders (`sim-gpu.js`) and as plain JavaScript (`sim-core.js`).
3. **Scenario.** River inflow at the north edge of the model, the sea level and
   tide at Mehdia, rain on the whole area, and the one thing no satellite can
   see: how deep the river is below its water surface.

The map shows depth, deepest water so far, hazard class, flow speed and arrival
time. The panels count flooded land, buildings standing in 30 cm of water or
more, the volume on the land, river levels at five places and the flow that
actually passes the Oulad Berjal bridge. Click the map to follow one point.

## What was checked

| Check | Result |
|---|---|
| River fill | 64,949 water cells filled; 65.8 km of the Sebou, about 200 m wide. No filled cell stands above the banks it touches, apart from 2,814 cells held at sea level where a bank reads below it. The level never rises toward the sea. |
| Against Copernicus GLO-30 | GLO-30 keeps the river flat at 0 m for most of its length. The filled Sebou climbs to 2.6 m at the north edge and stands 0.46 m above GLO-30 on average (0 to 2.0 m). There is no lidar here, so this is a difference, not an error. |
| JavaScript solver against MRRpy 1.0.0 | Same ground (340 × 340 cells of 15 m), 3,500 m³/s for 3 hours: 12,620 steps each, largest depth difference 4 × 10⁻¹⁴ m, the same 49,886 flooded cells. `pipeline/03_check_against_mrrpy.py` |
| The page against MRRpy's kernels, whole model | 3,500 m³/s flood at 60 m, 24 hours in: 30.68 km² under water, 2.58 m at the bridge and 1,256 m³/s passing it, in the browser and in `pipeline/floodrun.py` alike. |
| GPU solver against the JavaScript solver | 1,500 steps: largest depth difference 8 × 10⁻⁶ m (32-bit floats on the card), the same flooded cells. `tests/gpu_check.js` |

Nothing here has been compared with a surveyed flood extent or a gauge record.

## What the model says, and what to make of it

Runs at 60 m with a 6 m channel (the default), using the same kernels as MRRpy:

| Flood sent in at the north edge | Peak passing the Oulad Berjal bridge | Highest level at the bridge | Land wet at some point | Most buildings in 30 cm or more |
|---|---|---|---|---|
| 1,500 m³/s for a day | 1,030 m³/s | 2.1 m | 12.8 km² | 220 |
| 3,500 m³/s for a day | 1,340 m³/s | 2.8 m | 53.8 km² | 980 |

The grid matters. The same 3,500 m³/s flood on the 30 m grid, 42 hours in:
40 km² under water against 46 at 60 m, 745 buildings against 980, 2.6 m at the
bridge against 2.75 m, 1,380 m³/s passing it against 1,340. The coarser grid
floods more land. The 15 m grid was not run to the end for this note.

In both runs the river holds its low flow of 300 m³/s, the first water leaves
the channel in the Gharb plain near the north edge, and near Kenitra it goes
onto the right bank in the meander loops around the Oulad Berjal bridge. The
city, on the higher left bank, stays almost dry. That is the pattern the 2010 study
describes (no flooding from the mouth to the port, first overflows on the
right bank by the bridge), but it is a likeness, not a validation.
Of the 1,150 buildings that stand in 30 cm of water at some point in the
3,500 m³/s run, about 830 are nearest Mograne and 250 nearest Mnasra, in the
plain; 7 are in Kenitra itself (Bab Fès).

The peak of February 2010, 3,500 m³/s, was measured at the Oulad Berjal bridge
(Lebunetel, Farnole & Lazrak, 2014). In the model that flow enters 46 km of
river upstream of the bridge, the Gharb plain takes much of it, and far less
reaches Kenitra. The 2010 flood did put the Gharb under water, but the model's
split between plain and channel depends on the channel depth, which is assumed.
Read the maps as "where the water goes first on this terrain", not as a
reconstruction of 2010.

## Limits

- Not a forecast and not a regulatory flood map.
- No river bed survey. The bed is the filled surface lowered by a parabolic
  section of the depth you set; the result depends on that number more than on
  anything else.
- Only what a 15 m terrain model shows: small dikes, culverts, drains and
  walls are missing. Bridge decks that GEM-15 keeps across the river are cut
  open (778 cells).
- No infiltration, no evaporation, no dam operation upstream.
- Heights are EGM2008; the sea is held at 0 m plus what you set.
- On coarser grids (30 m, 60 m) cells are averaged from the 15 m terrain, with
  the river kept continuous.
- Buildings (Overture Maps) are counted by the cell they stand in.

## Files

```
index.html, style.css, app.js   the page
sim-core.js                     grid building, forcing, reference solver
sim-gpu.js                      the solver and the map picture as WebGL2 shaders
sim-cpu-view.js                 fallback when float render targets are missing
data/terrain.png                elevation (16 bit in R,G) and channel shape (B), 1680 × 1744 at 15 m
data/cover.png                  land cover and water kind (R), buildings per cell (G)
data/glo30.png                  Copernicus GLO-30 on the same grid at 30 m
data/meta.json                  grid, encoding, fill statistics, long profile
data/context.json               river gauges, crossings
data/places.geojson             place names
data/check_mrrpy.json           the comparison with MRRpy
pipeline/                       how the data was built (not published with the site)
tests/                          solver checks (not published with the site)
```

Page options: `?engine=cpu` forces the JavaScript solver, `?res=60|30|15` sets
the grid, `?depth=6` the channel depth.

## Rebuilding the data

```bash
pip install -r pipeline/requirements.txt
```

```bash
python pipeline/01_build_terrain.py
```

```bash
python pipeline/02_fetch_context.py
```

```bash
python pipeline/03_check_against_mrrpy.py
```

`01` downloads the GEM-15 tile, Copernicus GLO-30 and ESA WorldCover, fills the
water and writes the PNGs. `02` reads buildings, places and bridges from
Overture Maps. `03` needs Node.js and runs the same case through MRRpy and
through `sim-core.js`. `pipeline/floodrun.py` runs whole scenarios on MRRpy's
kernels with the sea and inflow handling the page uses.

## Sources

- GEM-15 v1.1.0 DTM, Google Research, CC BY 4.0, doi:[10.31223/X55N75](https://doi.org/10.31223/X55N75)
- [MRRpy](https://github.com/SauravBhattarai19/MRRpy) by Saurav Bhattarai: the river-fill rule as described in the post, and the 2D scheme (`pip install MRRpy`)
- Lebunetel, Farnole & Lazrak (2014), *Propagation de crue et aléa de submersion : l'Oued Sebou, Kénitra*, XIIIèmes JNGCGC, Dunkerque ([pdf](https://www.paralia.fr/jngcgc/13_47_lebunetel.pdf)): the 2010 peak, the tide, the hazard classes
- Bates, Horritt & Fewtrell (2010), J. Hydrol. 387, doi:[10.1016/j.jhydrol.2010.03.027](https://doi.org/10.1016/j.jhydrol.2010.03.027)
- Copernicus DEM GLO-30 (ESA, Airbus); ESA WorldCover 2021 v200 (CC BY 4.0); Overture Maps 2026-11-18.0 (buildings, places, transport)
- Basemaps: Esri World Imagery; CARTO and OpenStreetMap contributors
