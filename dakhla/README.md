# Dakhla city twin

**A 3D digital twin of Dakhla that runs in a web browser: traffic, air quality, weather and
sea readings and community indicators on one view, every figure with its source.**

**▶ Open [`index.html`](index.html)** (served at `/dakhla/` by this site).

![The city in late afternoon: long shadows, streets coloured by simulated traffic, live readings as pins](docs/day.jpg)

| After dark, during a dust episode | Where many people live far from health care |
|---|---|
| ![Night view with the air quality panel](docs/night.jpg) | ![Community grid coloured by distance to health care](docs/community.jpg) |

## What it is for

- **One picture for every stakeholder.** Traffic, air quality, sensor readings and community
  indicators share one scene and one clock, so leadership, planners and technical teams
  discuss the same facts.
- **Access without barriers.** A folder of static files. No install, no account, no build
  step, no tile server. It opens on a phone.
- **Every figure shows its source.** Each number carries a tag (census count, model,
  simulation, assumption, computed here, open map data) that opens the source, its licence
  and when it was read.
- **Your data stays under your control.** The geometry and the indicators are served from
  wherever you host the folder. The only outside requests are the three live feeds. Your own
  sensors are listed in a local file and read by the browser directly.

## What you see

| | |
|---|---|
| The city | The Río de Oro peninsula between the Atlantic and Dakhla Bay: coast, beaches, 4,115 building footprints, 448 km of streets and paths, the airport, the port jetty, parks, land use |
| Sky and light | The sun at its true position for the moment shown, with shadows; dusk, night with street lighting and lit windows; cloud cover, haze from dust, wind streaks and sea state from the live feeds |
| Traffic | Vehicles moving on the real street network, streets coloured by load, busiest streets, virtual counters |
| Air | European Air Quality Index, five pollutants against the WHO daily guideline, PM10 and desert dust over 48 hours |
| Weather and sea | Wind rose, temperature, humidity, gusts, UV, pressure; wave height and period, sea temperature, sea level in the bay; sunrise and sunset |
| Community | 2024 census figures for the commune; a 200 m grid of residents, built-up share and distance to the nearest school, health facility, green space and mosque |
| Time | A 48-hour strip, 24 hours back and 24 ahead, drawn as the sky itself. Drag it, or press play: 1 hour passes in 3 seconds |
| Tour | A camera tour through six viewpoints |

Click a building, a street, a grid cell or a reading to see what is known about it.

## What is real and what is not

| Figure | Kind | Source |
|---|---|---|
| Streets, buildings, coast, land use, places | Open map data | [Overture Maps](https://overturemaps.org/) `2026-11-18.0` (OpenStreetMap contributors, Microsoft ML Buildings; ODbL, CDLA Permissive 2.0) |
| Population, households, work, housing | Census count | Haut-Commissariat au Plan, RGPH 2024, commune de Dakhla |
| Weather | Model | [Open-Meteo](https://open-meteo.com/) forecast API, read by the browser |
| Air quality | Model | CAMS global forecast (Copernicus / ECMWF) through Open-Meteo, one value for a grid cell of about 40 km |
| Sea state, sea level | Model | Open-Meteo marine API, one point on each side of the peninsula |
| Sun, shadows, sunrise, sunset | Computed here | Solar position formulas; checked against the `astral` library to within 0.2° |
| Population per 200 m cell | Computed here | Municipal population spread by residential building volume |
| Distance to services | Computed here | Straight line from each cell to the nearest mapped facility |
| Building heights | Assumption | 864 footprints carry a floor count; the other 3,251 are drawn at 6 m |
| **Traffic** | **Simulation** | See below |

Read these before using a number:

- **Traffic is simulated.** Dakhla publishes no traffic counts, so nothing here was measured
  on a road. The size comes from the census: 56,668 employed people and how they travel to
  work, converted to vehicles with stated occupancies (1.3 per car, 3 per taxi, 25 per staff
  bus, 1.1 per motorcycle), with commuting taken as 30% of vehicle trips, 9% of trips in the
  busiest hour and 7 minutes per trip. That gives about 104,000 vehicle trips a day and 1,090
  vehicles on the road at the peak. The daily curve is an assumed weekday shape. Each vehicle
  takes the quickest route between a home-weighted and an activity-weighted point. All of it
  is in [`js/traffic.js`](js/traffic.js), in one block of constants.
- **Air quality and weather are model values**, not instruments in the street. The air model
  shows dust episodes and regional pollution well. It cannot show a busy junction. There is
  no public monitoring station in Dakhla.
- **The map is incomplete.** Blocks without footprints look empty on the population grid, and
  only mapped facilities count for the distances. Read the grid as a pattern.
- **The haze is an impression.** It follows the model's visibility and dust, but it is
  floored so the city stays readable, and thinned in far views.

## Add your own sensors

List them in [`data/sensors.json`](data/sensors.json):

```json
{
  "sensors": [
    {
      "id": "port-wind",
      "name": "Port anemometer",
      "lon": -15.9258, "lat": 23.6822,
      "unit": "km/h",
      "url": "https://example.org/dakhla/port-wind.json",
      "path": "latest.wind_kmh",
      "source": "Your organisation, 10-minute mean"
    }
  ]
}
```

Each one appears as a reading in the scene, tagged "Your sensor". The visitor's browser reads
`url` directly (the address must allow cross-origin requests) and takes the number at `path`.

## Run it

```bash
python -m http.server 8000
```

then open `http://localhost:8000/dakhla/`. It needs a server because it loads its data with
`fetch`; any static host works.

| Address | Effect |
|---|---|
| `?view=city` | Start at a viewpoint: `city`, `centre`, `airport`, `bay`, `atlantic`, `peninsula` |
| `?tab=air` | Open a panel: `traffic`, `air`, `weather`, `community` |
| `?t=18:30` | Show that local time today |
| `?layers=community,places,-wind` | Turn layers on, or off with a minus |
| `?snapshot` | Use the saved snapshot instead of calling the live feeds |

When the live feeds do not answer, the twin shows `data/snapshot.json` and says so. When that
is missing too, the city, the census and the traffic model still work.

## Rebuild the data

```bash
cd dakhla/pipeline
pip install -r requirements.txt
python 01_fetch_overture.py     # Overture layers for the peninsula, cached in .cache/
python 02_build_scene.py        # data/scene.json, data/shore.png, data/census.json
python 03_snapshot.py           # data/snapshot.json, the fallback for the live feeds
```

`02_build_scene.py` splits every street at its connectors to get a routable graph, derives
the land from the ocean polygons, and computes the 200 m grid. The Overture release is pinned
in `pipeline/common.py`.

## Limits

- Open-Meteo's free service is for non-commercial use and is rate-limited per address. A
  deployment for an organisation needs their paid plan or a self-hosted Open-Meteo.
- Local time comes from the browser's time zone data for `Africa/El_Aaiun`, so it follows
  Morocco's clock changes without a release of this page.
- No terrain: the peninsula is drawn flat. It rises about 20 m at most.
- Buildings are extruded footprints (LoD1). Windows, street lamps and vehicle shapes are
  decoration.
- On a slow device the page lowers its own rendering quality (resolution first, then
  shadows).

## Credits

Built from a written description of what a browser-based city twin should give its users. The
design, code and data pipeline here are original. Three.js 0.170 (MIT) and the Archivo
typeface (SIL Open Font License) are vendored. For the building-level heat-exposure analysis
of the same city, see [`../citytwin/`](../citytwin/README.md).
