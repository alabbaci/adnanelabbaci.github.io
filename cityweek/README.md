# One week in a city

One engine for three pages. Each plays a period hour by hour over a 3D model
of a city: every building with its shadow, outdoor comfort at named places,
model weather, the swell at sea, the air, and the sun from its true position.

| Page | Buildings | Heights from | Places |
|---|---|---|---|
| [Alexandria](../alexandria/README.md) · [open](../alexandria/index.html) | 104,829 | Google Open Buildings 2.5D | 12 scored, 14 weather points |
| [Rabat and Salé](../rabat/README.md) · [open](../rabat/index.html) | 93,945 | OpenStreetMap, then GHSL | 12 scored, 15 weather points |
| [Dakhla](../dakhla/README.md) · [open](../dakhla/index.html) | 3,639 | OpenStreetMap, then GHSL | 8 scored, 9 weather points |

The workflow is that of [One week in Toubkal National Park](../toubkal/README.md),
itself after [One week in Triglav National Park](https://tomazbercic.github.io/tnp-dashboard/)
by Tomaž Berčič: a small Python pipeline builds the static layers from open
data, and a static page (Three.js, no build step, no API keys) reads the
weather live in the visitor's browser and plays it over the scene.
**Nothing that moves on these pages is a field measurement.**

## How it is put together

```
cityweek/cities/<city>.json     window, places, sea points, texts, camera
        │
        ▼
cityweek/pipeline/01_build_scene.py <city>
        │  Overture Maps (footprints, roads, rails, water, land use)
        │  Open Buildings 2.5D or GHSL (building heights)
        ▼
<city>/index.html               rendered from cityweek/template.html
<city>/data/buildings.bin       footprints and heights
<city>/data/ground.jpg, lines.webp, water.png, scene.json
        │
        ▼
cityweek/app.js + style.css     the engine, shared by every page
        │  Open-Meteo, live in the browser: weather, waves, air quality
        ▼
<city>/data/snapshot.json       one saved week, used only if Open-Meteo cannot be reached
```

| File | What it is |
|---|---|
| `app.js`, `style.css` | the engine: scene, animation, panels, controls |
| `template.html` | the page, with `{{placeholders}}` filled per city |
| `cities/*.json` | one config per city |
| `pipeline/01_build_scene.py` | builds a city's `index.html` and everything in its `data/` except the snapshot |
| `pipeline/02_snapshot.py` | refreshes a city's `snapshot.json` |
| `../vendor/three/` | Three.js 0.170 (MIT), vendored |

## Building heights

Overture Maps carries a height or a floor count for few buildings, so the
rest come from a raster, chosen per city:

| Source | Grid | Where | How it is used | Against OpenStreetMap values |
|---|---|---|---|---|
| [Open Buildings 2.5D Temporal](https://sites.research.google/gr/open-buildings/temporal/), Google, 2023 | 2 m (read) | Alexandria | 90th percentile of the cells under each footprint | off by 6.5 m on average, bias −0.1 m (328 buildings; a flat guess would be off by 15.8 m) |
| [GHSL GHS-BUILT-H](https://human-settlement.emergency.copernicus.eu/), European Commission, 2018 | 90 m | Rabat, Dakhla | the value of the cell the footprint stands in | Rabat: off by 3.2 m, bias −1.2 m (8,308 buildings; a flat guess 3.6 m). Dakhla: off by 2.3 m (838 buildings; a flat guess 0.4 m) |

Open Buildings 2.5D has no tiles over Rabat or Dakhla, hence GHSL there. GHSL is a
weak substitute: it gives one average height per 90 m cell, so neighbours
stand equally tall and towers disappear into the average. In Rabat it barely
beats guessing the same height for every building; in Dakhla it does not.
The buildings OpenStreetMap does describe (8,311 in Rabat, among them the
250 m Mohammed VI Tower) keep their own height. Each page quotes its own
figures under "Sources and notes".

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

- The weather model's cells are several kilometres wide: a city's places
  fall in four or five cells, neighbours read the same, and the ranking of
  places is mostly ties.
- The wave model gives the open sea off the city, not the surf on a given
  beach nor sheltered water. CAMS has cells of 10 to 40 km: its PM2.5 is a
  regional background. The CAMS forecast stops about five days ahead.
- The ground is drawn flat, which suits Alexandria and Dakhla and not Rabat.
- A footprint is one flat-roofed block; courtyards are filled in.
- Cars, trams, trains, lit windows and street lights follow a plausible
  daily rhythm, not data. Swell lines are drawn about seven times longer
  than real waves.
- Local time is asked of the visitor's browser day by day (summer time in
  Egypt, Ramadan in Morocco). Morocco returned to GMT for good on
  20 September 2026; that date is pinned in the Moroccan configs
  (`tz_fixed`) so that browsers with older time zone data are right too.
- The pages were checked in software rendering only, which shows that they
  work but not how fast they run. Alexandria and Rabat draw about 1.4
  million triangles with a shadow map; the engine steps down on its own
  (fewer pixels and a smaller shadow map, then no shadows) when a machine
  cannot keep up.
- Open-Meteo's free service limits requests per address. A visitor on a
  shared address may be refused; the page then plays the saved week and
  says so.

## Choosing a period

A page opens on the last 7 full days. The picker on the timeline offers 14
and 30 days, the next 7 days of forecast, or any range of up to 31 days
between 88 days back and 7 days ahead. The choice lives in the address:
`#from=2026-11-01&to=2026-11-14`.

## Rebuilding a city, or adding one

```bash
pip install -r cityweek/pipeline/requirements.txt
python cityweek/pipeline/01_build_scene.py rabat    # Overture + heights -> rabat/
python cityweek/pipeline/02_snapshot.py rabat       # optional: refresh the fallback week
python -m http.server                               # then http://localhost:8000/rabat/
```

Downloads are cached in `cityweek/pipeline/.cache/`. To add a city, copy a
file in `cities/`, then set:

- `window` (lon and lat of the corners) and `utm`; the engine's camera and
  particle sizes suit windows of 13 to 21 km;
- `points`: id, name, Arabic name, lon, lat, whether the place is scored,
  whether it gets the large label; `hi` and `lo` name the two places of the
  temperature panel;
- `marine` sea points and one `air` point;
- `heights`: `{"source": "ghsl"}` works anywhere; `open_buildings` needs the
  manifest that covers the city (S2 level-2 cell and UTM zone, as in
  `alexandria.json`) and fails with a clear message where Google has no tile;
- `tz`, and `tz_fixed` only for a change of clock too recent for browsers;
- `sheltered`: optional polygons of sea drawn calm (Dakhla's bay);
- `cell_selection`: `"nearest"` on a narrow peninsula, where Open-Meteo's
  default choice of a land cell lands on the mainland;
- `elev`: a height in metres to read every place at (flat cities), or
  `null` to use the model's own terrain;
- `home` and `anchors`: the opening camera and which way crowded labels hang.

## Licence

Code: MIT, see [LICENSE](../LICENSE). Weather, wave and air quality data by
[Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0); air quality from
CAMS, the Copernicus Atmosphere Monitoring Service. Building heights from
Open Buildings 2.5D Temporal, Google (CC BY 4.0) and GHSL GHS-BUILT-H
R2023A, European Commission, Joint Research Centre (CC BY 4.0). Map data
© Overture Maps Foundation, © OpenStreetMap contributors (ODbL), Microsoft
and Google building footprints.
