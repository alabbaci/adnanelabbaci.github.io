# One week in Alexandria

An animated 3D view of Alexandria (Egypt) that plays a period hour by hour:
104,829 buildings with their shadows, outdoor comfort at 12 places, model
weather at 14 points, the swell on the Corniche, the air, and the sun from
its true position.

**▶ Dashboard: [`index.html`](index.html)**, served by GitHub Pages at
`/alexandria/`.

![One week in Alexandria](../images/alexandria_dashboard.jpg)

It follows the workflow of [One week in Toubkal National Park](../toubkal/README.md)
in this repository, itself after
[One week in Triglav National Park](https://tomazbercic.github.io/tnp-dashboard/)
by Tomaž Berčič: a small Python pipeline builds the static layers from open
data, and a static page (Three.js, no build step, no API keys) reads the
weather live in the visitor's browser and plays it over the scene.

| The Eastern Harbour at 07:30, shadows of the Corniche on the water |
|---|
| ![Morning shadows on the Eastern Harbour](../images/alexandria_shadows.jpg) |

## What changes from the Toubkal page, and why

Toubkal is a mountain: its scene is terrain. Alexandria is flat and built,
so its scene is buildings.

| Toubkal | Here |
|---|---|
| Terrain mesh from the Copernicus DEM | Flat ground (the city lies between 0 and about 30 m) and one mesh of every building footprint raised to its height |
| Elevation from a measured DEM | Building heights from Google's **Open Buildings 2.5D** raster, because Overture has a height or a floor count for only 330 of the buildings |
| Walking index at 12 places | **Outdoor comfort** index at 12 places, from felt temperature, wind, rain and fine particles |
| 4 river points, GloFAS | 2 sea points of the Open-Meteo **wave model**: wave height, direction, period, sea surface temperature |
| Snow line on the terrain | **Air quality** from CAMS (PM2.5, desert dust), and lit windows and streets at night |
| Hikers and cars, drawn | Cars, trams and trains, drawn |
| English and French | English and Arabic |
| Morocco time, fixed UTC+1 | Egypt time, UTC+2 or UTC+3: the offset is asked of the browser day by day |

As on the Toubkal page, **nothing that moves is a field measurement**. No
open station feed, tide gauge or traffic counter is published for
Alexandria.

## Building heights

Overture Maps has 104,829 footprints of 20 m² or more in the window
(Microsoft ML Buildings 55,773, OpenStreetMap 25,865, Google Open Buildings
23,191) but a height for 77 of them and a floor count for 253 more. The
pipeline fills the rest from the
[Open Buildings 2.5D Temporal](https://sites.research.google/gr/open-buildings/temporal/)
raster for 2023, a model run on Sentinel-2 imagery, read at 2 m:

| Height comes from | Buildings |
|---|---|
| OpenStreetMap `height` | 77 |
| OpenStreetMap floor count × 3.2 m | 253 |
| Open Buildings 2.5D raster, 90th percentile of the cells under the footprint | 92,127 |
| One storey (4 m) by default: the raster does not see the footprint as built | 12,372 |

Against the 328 buildings where OpenStreetMap gives a height or a floor
count, the raster value is off by 6.5 m on average (median 5.1 m) with a
bias of −0.1 m. The 90th percentile was chosen over the median of the cells
because the median reads 8.8 m too low: the raster averages roofs with the
ground around them. The result: median height 11 m, one building in ten
above 23 m, 6,378 buildings of 30 m or more, the tallest 97 m, and about
122 km² of floor on 24 km² of ground. `01_build_scene.py` prints this check
and stores it in `scene.json`; the page quotes it under "Sources and notes".

## Outdoor comfort index

For every hour and place: `100 × felt temperature × wind × rain × air`.

| Factor | Counts in full | Falls away |
|---|---|---|
| Felt temperature (Open-Meteo apparent temperature) | 20 to 26 °C | to nothing at 2 °C and at 40 °C |
| Wind | up to 6 m/s | to nothing at 18 m/s |
| Precipitation | none | to nothing at 4 mm/h |
| PM2.5 | up to 15 µg/m³, the WHO 24 hour guideline | takes off up to half, reached at 75 µg/m³ |

An hour is *comfortable* at 70 or more, *fair* from 40. Only the hours from
07:00 to 23:00 are counted. The thresholds sit in `comfort()` and in `GOOD`,
`FAIR` and `AWAKE` at the top of `app.js`.

The index is a screening figure from weather models. It knows nothing of
shade, of the street you stand in or of your health. **It is not a forecast
and not health advice.**

## Limits worth knowing

- The weather model's cells are about 6 km wide. The 14 places fall in 5
  cells, so neighbours read the same and the ranking of places is mostly
  ties. Every place is read at 5 m above sea level, so that two places in
  one cell do not differ by an artefact of the elevation model.
- The wave model's cells are about 9 km: it gives the open sea off the
  city, not the surf on a given beach or the water inside the harbours.
- CAMS has one cell of about 40 km for the whole city. Its PM2.5 is a
  regional background, not what you breathe beside a road. The CAMS
  forecast stops about five days ahead; later hours are left blank.
- Building heights are a model of a model (see above), and a footprint is
  one flat-roofed block. Courtyards are filled in.
- Cars, trams, trains, lit windows and street lights follow a plausible
  daily rhythm, not data. Swell lines are drawn about seven times longer
  than real waves so that they can be seen from above. Buildings are drawn
  twice their height.
- The page was checked here in software rendering only, which shows that it
  works but not how fast it runs. It draws 1.37 million triangles with a
  shadow map, and steps down on its own (fewer pixels and a smaller shadow
  map, then no shadows) when a machine cannot keep up.

## Files

| File | What it is |
|---|---|
| `index.html`, `style.css`, `app.js` | the page |
| `data/buildings.bin` | 104,829 footprints and heights: corners on a 0.3 m grid, heights in decimetres (2.5 MB) |
| `data/ground.jpg` | ground texture: land use, sand, parks, water |
| `data/lines.webp` | the street network as one grey channel, lit at night |
| `data/water.png` | red: open sea; green: nearness of the shore; blue: lakes and canals |
| `data/scene.json` | main roads, tramway, railway, the named places, district names, the numbers quoted in the notes |
| `data/snapshot.json` | one saved week of the live feeds, shown only if Open-Meteo cannot be reached |
| `pipeline/01_build_scene.py` | builds everything in `data/` except the snapshot |
| `pipeline/02_snapshot.py` | refreshes `snapshot.json` |
| `../vendor/three/` | Three.js 0.170 (MIT), vendored |

## Choosing a period

The page opens on the last 7 full days. The picker on the timeline offers
14 and 30 days, the next 7 days of forecast, or any range of up to 31 days
between 88 days back and 7 days ahead. The choice lives in the address:
`#from=2026-11-01&to=2026-11-14`.

## Rebuilding the static layers

```bash
pip install -r alexandria/pipeline/requirements.txt
python alexandria/pipeline/01_build_scene.py    # Overture + Open Buildings 2.5D -> data/
python alexandria/pipeline/02_snapshot.py       # optional: refresh the fallback week
python -m http.server                           # then http://localhost:8000/alexandria/
```

The first run downloads the Overture extracts and reads nine height tiles
over HTTP range requests (the 2 m overview only, a few hundred megabytes of
memory); both are cached in `pipeline/.cache/`. To move the scene, change
`WINDOW`, `POINTS` and `MARINE` at the top of `01_build_scene.py`, and the
manifest name in `OB_MANIFEST` if the new window leaves S2 cell `15` or UTM
zone 35N.

## Licence

Code: MIT, see [LICENSE](../LICENSE). Weather, wave and air quality data by
[Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0); air quality from
CAMS, the Copernicus Atmosphere Monitoring Service. Building heights from
Open Buildings 2.5D Temporal, Google (CC BY 4.0). Map data © Overture Maps
Foundation, © OpenStreetMap contributors (ODbL), Microsoft and Google
building footprints.
