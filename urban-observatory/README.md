# Urban Observatory · Dakhla

Ten city indicators for **Dakhla**, over 16 districts and five years
(2020–2024), each with its formula, its source and a label that says whether
the figure was published or computed, checked or estimated. In English and
Arabic.

**▶ App: [`index.html`](index.html)** · **Air story:
[`stories/air/`](stories/air/index.html)**

This is a port of [Urban Observatory](https://github.com/mohamed-a-ebrahim/urban-observatory)
by Mohamed Abdelrahman Ebrahim (MIT license), whose worked example is
Amsterdam. The app, its catalog of 263 indicators and its ten `OBS-` formulas
are his. The Dakhla data, its pipeline and the changes listed below are not,
and he has not reviewed them.

## What is in it

- **Home**: a scroll story over a 3D model of the peninsula.
- **Dashboard**: results, trends, agencies, data quality.
- **3D map**: the simulation, the district map and the ranking.
- **Report**: a printable A4 report.
- **Compare**: districts and city side by side.
- **Air story**: PM2.5 against the EU, US and WHO limits.
- **Sources**: every input, its license and how each value was made.

Edits a visitor makes stay in their browser.

## The figures for 2024

| Indicator | City | Basis |
|---|---|---|
| Population | 165,463 | 2024 census, published |
| Density | 2,871 per km² | census over all 57.6 km² of the municipality, built on or not |
| Running water | 98.4 % | 2024 census, share from a 20 % sample |
| Waste collection | 96.7 % | same: municipal bin 82.5 %, truck 14.2 % |
| Road deaths | 7.9 per 100,000 | 13 deaths, NARSA yearbook |
| Mapped green and open space | 1.18 m² per person | OpenStreetMap, December 2026 |
| PM2.5 | 14.5 µg/m³ | satellite-derived estimate |
| Completeness | 80 % | counted by the app |
| Public transport access | blank | no city bus network was running at the end of 2026 |
| Basic services | blank | the census gives no joint share for all services |

An unknown value stays blank. It is never shown as zero.

## What to be careful with

- **The districts are not official.** They were cut along main roads and the
  coast, for analysis. Their names are the common neighbourhood names.
- **District population is modelled.** The census total is split by dwelling
  floor area: mapped roofs where the map is good, built-up area from
  Sentinel-2 elsewhere. No district count was available to check it against.
- **2020 to 2023 are interpolated** between the 2014 and 2024 censuses, so all
  districts grow at the same rate by construction.
- **PM2.5 is uncertain by more than a factor of two.** No monitor in Dakhla
  publishes it. For 2024, SatPM2.5 V6.GL.03 (used here) gives 14, the same
  group's V5.GL.07.02 gives 21 and the CAMS model gives 46. All are above the
  WHO, US and EU limits. Much of it is desert dust and sea salt.
- **Green space is what is on the map**, the same for every year. The true
  figure is probably higher.
- **The 3D city is incomplete.** 4,041 buildings are mapped, 864 with a height
  or a floor count; the rest are drawn with two floors. Most of Ennahda is
  missing.

## Changes from the original

- Dakhla replaces Amsterdam in the data, texts, map credits and tests.
- Desert sand, pale walls and flat roofs replace the Dutch palette.
- The sea runs to the horizon instead of ending at the edge of the data.
- A computed series can name the years that are published (the census year),
  and a value can say that no figure exists at district level.
- The air story has a new scale, landmarks and method note.

## Rebuild

`source/` holds the inputs and tools. The site itself needs no build.

```bash
cd urban-observatory/source
# needs geopandas, rasterio, pyarrow, h5py, s3fs, requests, pandas and network access
for s in districts builtup air values layers; do python3 tools/dakhla/$s.py; done
python3 tools/build_app_catalog.py      # writes ../data
```

`tools/dakhla/air_check.py` compares the PM2.5 estimates. Downloads are cached
in `source/.cache/`. The pipeline shares `dakhla-watch/pipeline/common.py`.

## Test

```bash
cd urban-observatory/source
python3 tools/build_app_catalog.py      # the tests read data/catalog.json, which is not committed
python3 -m unittest tests.test_observatory_app_catalog
node --test tests/js/*.test.mjs
node tests/smoke.mjs                    # browser checks; --part 1/3 runs a third of them
node tools/serve.mjs                    # local server on http://127.0.0.1:8780
```

## Licenses

The code is MIT ([LICENSE.txt](LICENSE.txt),
[THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)). The data is not covered by
it: see [data/SOURCES.txt](data/SOURCES.txt). In short: HCP census figures
(reuse with credit), NARSA yearbooks (no license stated, five figures quoted),
SatPM2.5 (CC BY 4.0), OpenStreetMap and Microsoft buildings through Overture
Maps (ODbL 1.0), and modified Copernicus Sentinel data 2026.
