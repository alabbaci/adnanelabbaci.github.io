# Dakhla Watch

Live situational awareness for the **city of Dakhla**, the peninsula it
stands on and the bay behind it: wind, Atlantic swell, tide, heat, dust and
rain watch, earthquakes and daily satellite imagery on one map.

**▶ Dashboard: [`index.html`](index.html)** — served by GitHub Pages at
`/dakhla-watch/`.

![Dakhla Watch](../images/dakhla_watch.jpg)

The layout, the widgets and the look are those of
[Ourika Watch](../ourika/README.md) (itself adapted from
[simplifaisoul/osiris](https://github.com/simplifaisoul/osiris)): toggleable
live layers over a GPU-rendered map, a heads-up display, a click-through
intel panel, a ticker. It is rebuilt here for a coastal city, as a static
site with no server, no build step and no API keys.

It sits beside the other Dakhla pages of this repository: the
[3D heat map](../README.md), the [digital twin](../citytwin/README.md) and
[One week in Dakhla](../dakhla/README.md).

## Why Dakhla

Dakhla sits two thirds of the way down a spit of land 40.6 km long and
2.3 km wide on average, between the open Atlantic and a sheltered bay of
381 km². The trade wind blows from the north-north-east 47 % of the time
and reaches 15 knots in half of all daytime hours, which is what brings the
kite surfers. The rest of the picture is what a mountain basin does not
have: swell on one shore and flat water on the other, a tide that moves the
water by well over a metre, Saharan dust, and about 30 mm of rain a year that the
city's streets are not built for.

## From a watershed to a city

| Ourika Watch | Dakhla Watch |
|---|---|
| Watershed cut from a DEM | **Watch area** drawn from the coastline: peninsula + bay + a 3 km margin |
| 12 sub-basins | **12 sectors**: 6 bands across the long axis, each split into a peninsula side and a lagoon side |
| River network | **Shoreline**, split into lagoon, Atlantic and island |
| Flash-flood watch on rain | **City watch** on six rules: gusts, waves, felt temperature, dust, rain in 1 h and in 24 h |
| Rain chart | **Wind** chart, with the days of the week scored for a kite session |
| River discharge (GloFAS) | **Sea state** off the Atlantic shore |
| Snow line | **Tide** at the bay mouth, and **dust** at the city |
| Earthquakes within 300 km | Earthquakes within 800 km (the nearest active zone is the Canary Islands) |
| Terrain: long profile, hypsometry | **City & terrain**: crest profile of the peninsula, land per 5 m band |
| Buildings near channels | **Buildings near the shore** |
| MODIS snow cover and true colour | True colour, **sea surface temperature**, **chlorophyll** (the coastal upwelling) and **aerosol** |
| — | **Wind climate**: a rose and a month-by-month kite calendar from ten years of reanalysis |

## What is on the map

| Layer | Source | Live? |
|---|---|---|
| Watch area, 12 sectors, shoreline | Overture Maps coastline (`pipeline/01`) | static |
| Elevation stats, crest profile, low ground | Copernicus GLO-30 (`pipeline/01`) | static |
| Places, roads, buildings, beaches and wetlands, port, airport and power | Overture Maps (`pipeline/02`) | static |
| Wind, gusts, temperature, rain | [Open-Meteo](https://open-meteo.com) forecast, one point per sector | every 15 min |
| Waves, swell, sea temperature, tide | Open-Meteo marine forecast, one point off each peninsula sector and one at the bay mouth | every hour |
| PM10, PM2.5, aerosol optical depth, UV | Open-Meteo air quality (CAMS global) | every hour |
| Earthquakes (365 days, M 2.5+) and historic M 5+ within 800 km | USGS FDSN catalogue | every 5 min |
| True colour (VIIRS), sea surface temperature (MUR), chlorophyll (VIIRS), aerosol (MODIS) | NASA GIBS, date stepper | daily |
| 3D terrain and relief shading | Mapzen terrarium tiles on AWS | — |
| Wind rose, kite calendar, monthly normals, how often each threshold is reached | Open-Meteo historical archives (`pipeline/03`) | static |

Click a sector for its forecast, its exposure and what is mapped in it.
Click a wind arrow, a place, a building (zoom in first) or an earthquake for
its details. Right-click anywhere, or shift-click, for a point forecast.
Sectors can be coloured by watch level, peak gust, felt temperature or wave
height. **3D** tilts the map and raises the buildings; terrain and
buildings are drawn twice too tall, because the peninsula tops out at 32 m.

## Watch levels

Each sector is screened on the forecast for the next 48 hours; the level is
the highest any rule reaches. The thresholds sit in `HAZARDS` at the top of
`app.js`.

| Rule | WATCH | ALERT | SEVERE | WATCH reached, in the record |
|---|---|---|---|---|
| Wind gusts | ≥ 60 km/h | ≥ 75 km/h | ≥ 90 km/h | 23 days a year |
| Waves, Atlantic side | ≥ 2.5 m | ≥ 3.5 m | ≥ 5 m | 14 days a year |
| Felt temperature | ≥ 32 °C | ≥ 36 °C | ≥ 40 °C | 1.5 days a year |
| Dust, PM10 | ≥ 850 µg/m³ | ≥ 1200 µg/m³ | ≥ 1600 µg/m³ | 18 days a year |
| Rain in 1 h | ≥ 5 mm | ≥ 10 mm | ≥ 20 mm | 0.5 days a year |
| Rain in 24 h | ≥ 10 mm | ≥ 20 mm | ≥ 40 mm | 0.7 days a year |

The last column is read off `data/climate.json`: the distribution of each
hazard's daily maximum at the city (2016–2025 for weather, 2022–2025 for
waves, 2023–2025 for dust). The page computes it, so it follows any
threshold you change. For scale, the strongest gust in the ten-year record
is 90 km/h (11 April 2023), the wettest day 52 mm (22 October 2018) and the
highest waves 3.6 m.

These are screening thresholds, set against reanalysis and model archives
rather than station records. They are **not an official warning**. For
decisions, follow the vigilance bulletins of the Direction Générale de la
Météorologie and the port authority's notices to mariners.

## Limits worth knowing

- Everything live is **model output**, not a station, a buoy or a tide
  gauge. The weather model's grid is about 10 km wide: the 12 sectors fall
  in five cells, so neighbours often show the same wind. The cell under the
  two southern lagoon sectors is mostly mainland and runs several degrees
  warmer than the city.
- **Waves apply to the Atlantic side only.** The lagoon is sheltered and
  the wave model does not resolve it; lagoon sectors are screened on wind,
  heat, dust and rain.
- **The tide is a model** on an 8 km grid, relative to mean sea level. It
  gives the rhythm and the rough range, not the heights of a tide table,
  and nothing about the flats that dry inside the bay.
- **Dust reads very high.** CAMS puts PM10 at the city above 150 µg/m³ in
  an ordinary month, several times the health guidelines, and its daily
  peak above 850 µg/m³ on 18 days a year. The dust rule is therefore set on
  the model's own record (about its 95th and 99th percentile). It flags
  unusual dust; it says nothing reliable about the air people breathe.
- "Buildings near the shore" counts Overture footprints whose centre lies
  within 100 m of the mapped shoreline. It is a proximity count, not a
  flood or erosion map. Overture has 4,527 footprints in the watch area,
  many of them whole blocks in the city, so the count understates the
  number of buildings.
- Only 864 footprints carry a mapped height or floor count. The rest are
  drawn at a 4.5 m low-rise default.
- GLO-30 is a surface model with a few metres of error. "Below 5 m" (21 %
  of the peninsula) is indicative, not a survey.
- Sector names use the most prominent mapped name inside each unit; they
  are orientation aids, not administrative units.
- Times are local. The IANA time-zone database (release 2026e) has Morocco
  leaving UTC+1 for UTC+0 on 20 September 2026; the page follows the
  browser's copy of that database, so an out-of-date browser shows times an
  hour ahead.

## Rebuilding the static layers

```bash
pip install -r dakhla-watch/pipeline/requirements.txt
cd dakhla-watch/pipeline
python 01_build_bay.py                 # coastline + DEM → watch area, sectors, shoreline, terrain
python 02_fetch_overture_context.py    # Overture → places, roads, buildings, exposure, habitats, port and airport
python 03_climate.py                   # Open-Meteo archives → wind rose, normals, threshold frequencies
cd ../.. && python -m http.server      # then http://localhost:8000/dakhla-watch/
```

`01` reads the Overture ocean polygons and three Copernicus tiles (~50 MB,
cached in `pipeline/.cache/`). The bay is the ocean behind a closing line
from the tip of the peninsula to the El Argoub cape (11.2 km); the
peninsula is the land cut off by a line from the head of the bay to the
nearest Atlantic shore (2.2 km). Sectors are bands across the long axis of
the two; a point belongs to the peninsula side or the lagoon side according
to which it is nearer. Add `--plot` for a check image.

`02` reads Overture GeoParquet straight from S3 (anonymous). Set
`OVERTURE_RELEASE` if the pinned release has been retired.

`03` downloads 17 station-years of hourly series. The free Open-Meteo tier
weighs long series heavily, so the script waits a minute and retries when
it is told to slow down; a first run takes around ten minutes. Everything
is cached.

## What was left out of OSIRIS

As in Ourika Watch: flight and ship tracking, CCTV, news streams, the RECON
toolkit, Telegram feeds and the AI forecasting engine. Ship positions would
suit a port city, but every open AIS feed needs a key.

## Credits

Coastline, places, roads, buildings: © Overture Maps Foundation and
OpenStreetMap contributors; ML-detected footprints from Microsoft.
Elevation: Copernicus DEM GLO-30 © DLR e.V. 2010–2014 and © Airbus Defence
and Space GmbH 2014–2018, provided under COPERNICUS by the European Union
and ESA. Weather, marine and air-quality forecasts and archives: Open-Meteo
(CC BY 4.0), with ECMWF, Copernicus Marine and CAMS data. Earthquakes: USGS.
Imagery: NASA GIBS; Esri World Imagery. Basemaps: Esri Dark Gray Canvas,
OpenTopoMap. Population: HCP, RGPH 2024. Map engine:
[MapLibre GL JS](https://maplibre.org) (BSD-3-Clause, vendored in
`/vendor`).
