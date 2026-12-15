> **Also in this repo:** [⚡ Morocco Energy Forecasts](energy/README.md), a
> zero-cost daily forecasting platform for electricity load, solar PV and
> weather in Morocco ([dashboard](energy/index.html)).
>
> [🏔 Ourika Watch](ourika/README.md), a live flash-flood, snow, river and
> seismic dashboard for the Ourika watershed in the High Atlas
> ([dashboard](ourika/index.html)).
>
> [⛰ One week in Toubkal National Park](toubkal/README.md), an animated 3D
> view of the park hour by hour: walking conditions, model weather, river
> flow and the sun from its true position ([dashboard](toubkal/index.html)).
>
> [🏙 citytwin · Dakhla](citytwin/README.md), an auditable digital twin of the
> city: Overture footprints to a LoD1 model (CityJSON, 3D Tiles, OGC API),
> building heights with stated uncertainty and a heat-exposure index
> ([viewer](citytwin/index.html)).
>
> [🕌 Rabat free roam](rabat-roam/README.md), an open Rabat to fly over, walk and
> drive through in the browser: 20,000 real footprints, the medina, the Kasbah
> of the Udayas, the Hassan Tower and the Bouregreg, day and night
> ([open it](rabat-roam/index.html)).

> [🌊 One week in a city](cityweek/README.md), the Toubkal workflow moved to
> cities: every building with its shadow, outdoor comfort, model weather,
> the swell at sea and the air, hour by hour, on one shared engine.
> [Alexandria](alexandria/index.html) · [Rabat](rabat/index.html) ·
> [Dakhla](dakhla/index.html)

> [🪁 Dakhla Watch](dakhla-watch/README.md), a live dashboard for the city, its
> peninsula and its bay: wind, Atlantic swell, tide, heat and dust watch,
> earthquakes and daily satellite imagery, with the widgets and look of
> Ourika Watch ([dashboard](dakhla-watch/index.html)).

> [♜ Morocco 4X](morocco4x/README.md), the whole country drawn as a
> strategy-game map: hex terrain from satellite land cover and elevation,
> 166 cities, national yields, 20 data lenses and 134 resources, all from
> public data ([map](morocco4x/index.html)).

> [🌊 Kenitra Flood Simulator](kenitra-flood/README.md), a flood on the Oued
> Sebou routed live in the browser: Google's GEM-15 terrain at 15 m with the
> river filled back in from its own banks, and the flow scheme of MRRpy's 2D
> solver on the graphics card ([simulator](kenitra-flood/index.html)).

> [🚘 Dakhla on the GPU](dakhla-gpu/README.md), two pages that run on the
> visitor's graphics card: what a car at an intersection can see, ray traced
> against the buildings ([Sightline](dakhla-gpu/index.html)), and select,
> buffer, clip and merge on the town's map layers
> ([Geo Bench](dakhla-gpu/bench/index.html)).

> [🛰 Dakhla Coast Monitor](dakhla-coast/README.md), every Sentinel-1 radar
> pass over the peninsula, the bay and the Atlantic shelf turned into radar
> vessel detections, slick candidates and the wind at pass time, processed
> automatically every three hours with no server and no keys
> ([map](dakhla-coast/index.html)).

# 3D Heat Traps & Pedestrian Exposure in Dakhla

A spatial analysis pipeline that maps Dakhla's 3D urban geometry to find
dense blocks that trap heat, then overlays the walkable street network and
a population estimate to ask a concrete urban-planning question:

> **Are Dakhla's residents forced to navigate the densest, most heat-prone
> blocks during their daily walks?**

Adapted for Dakhla (Western Sahara) from
[fereshtehsabeghi/Torino-3d-heat-mapping](https://github.com/fereshtehsabeghi/Torino-3d-heat-mapping),
rebuilt on [Overture Maps](https://overturemaps.org/) GeoParquet +
[GeoPandas](https://geopandas.org/), and visualized with
[deck.gl](https://deck.gl/) (a ready-made scene ships in this repo) or
[Kepler.gl](https://kepler.gl/).

**▶ Interactive map: [`index.html`](index.html)** — served by GitHub Pages
at the site root once this branch is merged.

![Dakhla city 3D heat scene](images/01_city_3d_overview.jpg)

## Why this approach

A flat temperature map tells you *where* it's hot. It doesn't tell you
whether that heat is concentrated in dense, building-lined streets where
people on foot have no escape, or whether it overlaps with the blocks where
most residents actually live. Stacking 3D building geometry, a heat proxy,
the walkable network, and population in the same scene makes that
intersection visible and arguable, not just inferred.

Dakhla adds a twist the Torino original didn't have: the city sits on a
narrow Atlantic peninsula cooled by the Canary Current, so the *average*
summer day is mild (~26°C). The exposure that matters is the dense old-town
fabric that blocks the ocean breeze and stores heat — punished hardest
during episodic *chergui* (Saharan wind) events when temperatures spike.

| Old-town canyons, heat at street level | Where the people are (population columns) |
|---|---|
| ![Urban canyon close-up](images/02_urban_canyon_closeup.jpg) | ![Population columns](images/03_population_columns.jpg) |

![City-wide heat grid overview](images/04_heat_grid_overview.png)

## Pipeline overview

```
scripts/01_fetch_overture_geometry.py → buildings (with height) + walkable network
scripts/01b_fetch_mars_footprints.py  → optional: footprints from MARS on Azure
scripts/02_generate_heat_grid.py      → 200m grid, urban density, temperature_proxy
scripts/03_integrate_demographics.py  → RGPH 2024 population distributed onto the grid
                                       ↓
                          index.html (deck.gl) or kepler.gl/demo
```

### 1. Urban geometry & walkable network (Overture Maps)

`scripts/01_fetch_overture_geometry.py` pulls Dakhla's building footprints
and street segments from the Overture Maps GeoParquet release on S3
(bbox-filtered, anonymous access — no Overpass server needed), resolves a
usable height per building (actual `height` attribute, falling back to
`num_floors` × 3.2m, falling back to a 4.5m low-rise default), and keeps
every walkable road class.

> The original Torino pipeline used OSMnx/Overpass. Overture bundles the
> same OSM geometry *plus* Microsoft/Google ML-detected footprints, which
> matters in Dakhla where hand-mapped OSM coverage is thinner than in a
> European city.

For a higher-fidelity footprint layer extracted from your own
high-resolution satellite imagery, `scripts/01b_fetch_mars_footprints.py`
runs Microsoft's MARS model against a Planetary Computer Pro collection and
writes the result in this same schema. It needs an Azure deployment and
commercial imagery, so it is optional and off the default path — see
[`docs/mars_building_footprints.md`](docs/mars_building_footprints.md).

```bash
python scripts/01_fetch_overture_geometry.py
```

Outputs:
- `data/processed/dakhla_buildings_3d.geojson` (3,953 buildings, `calculated_height` property)
- `data/processed/dakhla_pedestrian_network.geojson` (5,243 segments)

### 2. Heat grid (density proxy, upgradeable to real LST/MRT)

`scripts/02_generate_heat_grid.py` builds a uniform 200m × 200m grid
(UTM 28N), intersects it with the buildings layer to compute urban density
per cell, and derives a `temperature_proxy` (26°C coastal baseline + up to
+6.5°C from density). This is a fast, defensible stand-in for real
microclimate data — see [`docs/heat_data_sources.md`](docs/heat_data_sources.md)
for how to swap it out for actual Landsat/Sentinel Land Surface Temperature
or a SOLWEIG Mean Radiant Temperature simulation.

```bash
python scripts/02_generate_heat_grid.py
```

Output: `data/processed/dakhla_heat_grid.geojson` (325 cells, proxy range 26.1–29.9°C)

### 3. Demographics (RGPH 2024)

`scripts/03_integrate_demographics.py` distributes Dakhla's official 2024
census population (161,723 — RGPH 2024) across the grid proportionally to
residential building volume (a dasymetric proxy), because Morocco's HCP
does not openly publish sub-communal census geodata the way Italy's ISTAT
does. Drop a real census polygon layer at `data/raw/census_sections.geojson`
and the script switches to area-weighted apportionment automatically — see
[`docs/demographic_data_sources.md`](docs/demographic_data_sources.md).

```bash
python scripts/03_integrate_demographics.py
```

Output: `data/processed/dakhla_demographics_grid.geojson` (`population_estimate` per cell)

### 4. Explore the scene

**Option A — bundled deck.gl scene (zero setup).** Open
[`index.html`](index.html) over HTTP:

```bash
python -m http.server   # then http://localhost:8000
```

Layers: translucent heat grid, buildings extruded ×4 and colored charcoal,
walkable network as thin cyan lines, and an optional population-column
overlay. deck.gl is vendored (`vendor/`), so only the CARTO basemap needs
the network.

**Option B — Kepler.gl.** Drag the generated GeoJSONs into
[kepler.gl/demo](https://kepler.gl/demo) and style them following
[`docs/kepler_setup.md`](docs/kepler_setup.md).

## Setup

```bash
python -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

Then run the three scripts in order (1 → 2 → 3). Each one reads the output
of the previous step from `data/processed/`. Unlike the Torino original,
the processed GeoJSONs (~2.9MB total — Dakhla is a compact city) **are**
committed, so the GitHub Pages map works without running anything.

## Caveats

- `temperature_proxy` is a **density-based proxy**, not measured
  temperature — clearly label it as such in any write-up, and see
  `docs/heat_data_sources.md` to upgrade to real LST/MRT data. In Dakhla
  specifically, density stands in for "blocks the sea breeze / stores
  heat", not for a classic inland heat island.
- `population_estimate` is a **model** (census total × residential building
  volume share), not counts; per-cell accuracy is unvalidated.
- Building heights are sparse in Overture for Dakhla; most buildings fall
  back to the 4.5m low-rise default, so the extrusion layer shows form more
  than measured height. Footprint *coverage* is uneven too, especially in
  the informal fabric — `docs/mars_building_footprints.md` weighs a
  commercial-imagery alternative.

## License

MIT — see [LICENSE](LICENSE). Overture Maps data is licensed under
[ODbL](https://opendatacommons.org/licenses/odbl/) / CDLA-Permissive-2.0
depending on theme and includes OpenStreetMap data © OpenStreetMap
contributors. RGPH 2024 population figure © HCP Morocco.
