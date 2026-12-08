# HeatTwin3D Dakhla

A 3D thermal-energy twin of Dakhla, built on
[reza-geospatial/heattwin3d](https://github.com/reza-geospatial/heattwin3d).
Every building carries its modelled demand for hot water, cooling and heating,
the solar collectors and solar power its roof can hold, and the source,
confidence and gaps behind each figure.

**Open the app:** [index.html](index.html)
(on GitHub Pages: `https://alabbaci.github.io/adnanelabbaci.github.io/dakhla-heattwin/`)

![Demand view](docs/demand.jpg)

![A selected roof in the Solar roofs view](docs/solar-roofs.jpg)

## What it shows

Four tabs, each answering one question.

| Tab | Question | What the map shows |
| --- | --- | --- |
| Demand | How much heat and cold does each building need? | Demand per building, building use, or demand per metre of street |
| Solar roofs | Can the roof heat the water? | Roof fit, solar power yield, sea exposure, with the panels laid out on each roof |
| Transition | What changes between 2025 and 2045? | Roofs equipped year by year on a target path and a slower trend |
| Evidence | How sure is each number? | Confidence, and where height, use and footprint come from |

The page is laid out as a control console over the 3D map:

- **Rail, on the left.** The four views, then the layers (roof panels, coastal
  bands, thermal sites, place names).
- **Legend.** Every class is a button that isolates it on the map; the bar under
  it is its share of buildings.
- **Side panel, on the right.** The city overview for the view, with a dial for
  its headline share. Select a building, street, coastal band or site and the
  panel switches to it: a dial, the key figures, the split between hot water,
  cooling and heating, and "Where this comes from" (source, confidence, what is
  assumed or missing).
- **Chart row, along the bottom.** How concentrated the demand is, the sun on a
  collector month by month, the 2025 to 2045 timeline, and the four largest data
  gaps. Each gap opens the matching Evidence view with that class isolated.
- **Search.** Named buildings, streets and places; press `/` to start typing.

The page is in English and French and works on a phone, where the legend and
the selection become bottom sheets.

## What the model says

| | |
| --- | --- |
| Buildings | 3,611 (1,345 drawn in OpenStreetMap, 2,266 detected from imagery) |
| Thermal demand | 105 GWh a year: hot water 81, cooling 20, heating 4 |
| Collectors that fit | 62,952 m², covering 75 % of hot water (60.7 GWh a year) |
| Solar power on the remaining roof | 40.4 MWp, 76.8 GWh a year |
| Streets dense enough for a heat network | 0.8 km of 334 km |
| Target path, 2045 | 3,409 roofs, about 4,200 t of butane and 45,700 t of CO₂ avoided a year |
| Trend path, 2045 | 886 roofs, about 22,700 t of CO₂ avoided a year |

These are model values for planning discussion. Nothing here is metered.

## What changed from the original HeatTwin3D

The original serves municipal heat planning in Germany: space heating, heat
networks, borehole fields, water protection zones. Dakhla's climate asks a
different question. ERA5 gives a mean air temperature of 21 °C, 57 heating
degree days and 420 cooling degree days, so the thermal demand of the city is
mostly domestic hot water.

| Original | Dakhla |
| --- | --- |
| Space-heating demand from building age classes | Hot water, cooling and heating from population, floor area and ERA5 degree days |
| Borehole heat exchanger fields on parcels | Solar collectors and solar power laid out on each roof |
| Heat-network build-out along streets | Street density screening, which finds almost no network case |
| Water protection zones | 100 m coastal strip (Loi 81-12, art. 15) and an assumed 500 m salt-spray band |
| Waste-heat sources with known output | Power station and industrial zone, heat output not public |
| German and English | English and French |

Kept from the original: the `heattwin3d` library writes the tiles (OGC 3D Tiles
1.1, GLB with `EXT_mesh_features` and `EXT_structural_metadata`), every feature
carries `source`, `confidence` and `data_gap`, and the viewer reads only the
tiles and one summary file.

Not carried over, because there is no open data or no physical case for it in
Dakhla: boreholes and the underground view, development-plan building
envelopes, CityGML/XPlanGML inputs.

## Assumptions

All parameters are in [`pipeline/params.json`](pipeline/params.json), each with
its status. The main ones:

- **Heights.** 77 % of buildings have no mapped storey count and get two
  storeys of 3 m. Of the storey counts that are mapped, 94 % say two.
- **Residents.** 161,723 people (HCP, 2024 census) spread over the floor area of
  housing. This figure is the one used elsewhere in this repository and was not
  re-checked against the census decree in this build.
- **Hot water.** 40 litres a person a day at 50 °C.
- **Cooling and heating.** Degree days times an assumed loss coefficient and an
  assumed conditioned share of the floor area.
- **Roofs.** Flat roofs, 1 m setback, half of the panel slots left free, no
  shading model. Collectors yield 978 kWh per m² a year, solar power 1,900 kWh
  per kWp.
- **Large footprints of unmapped use** (5,000 m² and more) are not treated as
  housing. No demand is modelled for them, nor for industry and military sites.
- **Transition.** Roofs are equipped in 250 m cells in order of solar yield.
  The two paths are illustrations, not a programme of any authority.
- **CO₂.** 70 % of hot water from butane, the rest electric; grid factor falling
  from 0.60 to 0.35 kg per kWh between 2025 and 2045. Orders of magnitude.

Known limits: footprints detected from imagery sometimes merge a whole block
into one building; terrain is flat; the Moroccan thermal regulation for
buildings (RTCM, decree 2-13-874) could not be checked against a primary source
during this build, so none of its values are used.

## Rebuild

```bash
pip install -r pipeline/requirements.txt
```

```bash
python pipeline/build.py
```

The pipeline downloads Overture Maps extracts and the ERA5 series into
`pipeline/.cache/`, then writes `data/` and `schema/`. It checks every tile set
(vertices inside the bounding box, feature ids in range, metadata round trip)
and stops if a check fails.

```bash
python -m http.server 8000
```

Then open `http://localhost:8000/`. The viewer needs no build step, no API key
and no external service: CesiumJS and the typeface are in `lib/`, and the
basemap is drawn in the browser from `data/basemap.json`.

## Files

| Path | Content |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The viewer |
| `data/buildings`, `solar`, `streets`, `coast`, `sources` | 3D Tiles 1.1 tile sets |
| `data/summary.json` | City totals, climate, scenario paths and the parameters used |
| `data/basemap.json` | Coastline, land use, airport and place names for the drawn basemap |
| `schema/dakhla_heattwin.schema.json` | Metadata schema of the tiles |
| `pipeline/` | `build.py`, `params.json`, `requirements.txt` |
| `lib/` | CesiumJS 1.147.0 (trimmed to the files the viewer loads) and Bricolage Grotesque |

## Credits and licences

- [HeatTwin3D](https://github.com/reza-geospatial/heattwin3d) by reza-geospatial,
  Apache-2.0. The pipeline uses its Python package (`heattwin3d==0.3.0`) to write
  the tiles; the viewer follows the structure of its viewer.
- Buildings, streets, land use and places: [Overture Maps](https://overturemaps.org)
  release 2026-11-18.0, © OpenStreetMap contributors and Microsoft ML Buildings
  (ODbL 1.0), places CDLA-Permissive 2.0.
- Climate: ERA5 reanalysis (ECMWF, Copernicus Climate Change Service) through
  the [Open-Meteo](https://open-meteo.com) historical weather API.
- [CesiumJS](https://cesium.com/platform/cesiumjs/), Apache-2.0 (`lib/cesium/LICENSE.md`).
- Bricolage Grotesque, SIL Open Font Licence (`lib/fonts/LICENSE-BricolageGrotesque.txt`).
