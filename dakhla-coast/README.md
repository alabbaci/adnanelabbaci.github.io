# Dakhla Coast Monitor

Radar monitoring of the sea around **Dakhla**: every Sentinel-1 pass over the
peninsula, the bay and the Atlantic shelf is processed automatically into
radar vessel detections, slick candidates and the wind at the time of the
pass, and published to a map.

**▶ Map: [`index.html`](index.html)** — served by GitHub Pages at
`/dakhla-coast/`.

![Dakhla Coast Monitor](../images/dakhla_coast.jpg)

Adapted for Dakhla from
[masoudrbd/maritime-monitor](https://github.com/masoudrbd/maritime-monitor)
(Masoud Banafsheh, MIT), which watches the Strait of Hormuz the same way. The
detectors and their thresholds are his; the data access, the wind source, the
grid, the site and the automation were rebuilt so that the whole thing runs
as a static page of this repository, with no server, no secrets and no API
keys.

It sits beside the other Dakhla pages: [Dakhla Watch](../dakhla-watch/README.md)
(live weather, swell and tide), the [digital twin](../citytwin/README.md) and
[One week in Dakhla](../dakhla/README.md).

> **Observations only.** A *slick candidate* is a patch of low radar
> backscatter. It may be an oil or fish-oil film; on this coast it is far more
> often plankton, calm water or rain. It is not a confirmed spill. A *radar
> vessel* is a bright target with a position; no AIS is checked, so it has no
> name, flag or activity. A *possible source* is a pointer for a closer look,
> not a finding.

## What "live" means here

A radar satellite is not a camera that stays overhead. Three Sentinel-1
tracks cross the area:

| Track | Satellite | Time (UTC) | Comes back every | Image |
|---|---|---|---|---|
| R023, heading south | Sentinel-1C | 06:55 | 12 days | IW, 20 m pixels, the coast and the inner shelf |
| R162, heading north | Sentinel-1D | 19:03 | 12 days | IW, 20 m pixels, the peninsula and the bay |
| R060, heading north | Sentinel-1C and 1D in turn | 19:11 | 6 days | EW wide swath, 40 m pixels, the whole box |

That is a radar look every three days on average, at dawn or after dusk,
through cloud. The map shows the times in Dakhla's local time. Between two passes the page shows what can be known continuously: the
wind and the sea state now (refreshed every 15 minutes in the browser), the
wind forecast with the window in which the radar can see slicks, and the
time of the next pass.

A GitHub Actions job looks for new passes every three hours. A pass usually
appears in the catalogue a few hours after the satellite has flown over, so a
new pass is on the map the same day.

## What was processed so far

The site ships with the 25 passes between 25 September and 6 December 2026
(13 wide-swath, 6 on each 20 m track). All of them were processed without a
failure and with model wind.

| | R060 (EW, 40 m) | R023 (IW, 20 m) | R162 (IW, 20 m) |
|---|---|---|---|
| Passes | 13 | 6 | 6 |
| Sea imaged per pass | 24,400 km² | 9,100 km² | 3,900 km² |
| Radar vessels per pass (median, range) | 18 (12–30) | 28 (22–36) | 4.5 (3–8) |
| Downloaded per pass | 52 MB | 187 MB | 106 MB |
| Processing time per pass | 62 s | 126 s | 90 s |

- **435 radar vessel detections**, and 65 more that fall on a fixed object.
- **13 fixed objects** learnt from the detections: ten in a tight group at
  the head of the bay (24.00° N, 15.70° W), one by the town's bay shore seen
  in 13 passes, and two 8 to 13 km off the Atlantic shore west of the town,
  probably hulls at anchor.
- **166 dark patches** passed the detector. 82 were set aside as recurring
  dark areas and 44 as calm-water patches; **40 remain as slick candidates**,
  in 9 of the 25 passes, with a median area of 2.2 km². 11 of them have a
  vessel or fixed object as possible source. None is confirmed as anything:
  the larger ones, tens of km² and barely 4 dB darker than the sea around
  them, are most likely wind lulls.
- Model wind at pass time ranged from 1.7 to 11.2 m/s. The radar-derived wind
  is lower than the model by 1.2 m/s on average (largest gap 3.3 m/s).
- One pass (5 October, 1.7 m/s) had wind for slicks on 4 % of the sea only:
  vessels were detected, slicks could not be assessed.

`data/` weighs 23 MB for these 25 passes, a little under 1 MB a pass.

## How a pass is processed

1. **Find it.** A search of the Sentinel-1 GRD catalogue on the
   [Microsoft Planetary Computer](https://planetarycomputer.microsoft.com/)
   over the box 17.0–15.2° W, 22.8–24.6° N. Only the three tracks above are
   kept. Reading needs a short-lived token that anyone can request without
   an account.
2. **Read the radar.** Only the blocks of the image that hold sea are
   downloaded (HTTP range reads of the cloud-optimised GeoTIFF: about 190 MB
   for an IW pass and 55 MB for an EW pass, out of products of 1 to 1.7 GB).
   The two channels (VV, VH) are calibrated to sigma0 with the product's own
   tables, thermal noise is removed, and the image is placed on a fixed UTM
   28N grid with the product's geolocation grid corrected for the geoid.
   Land, and a 200 m strip along the shore, are masked from Overture Maps.
3. **Radar vessels.** A CFAR detector: a pixel is kept when it is brighter
   than the sea in a ring around it with a false-alarm probability of one in
   a million, in either channel; a faint target must show in both. Pixels
   are grown into objects;
   azimuth ghosts of bright targets, side lobes and wake fragments are
   removed. Each object gets a position, a peak brightness and, on 20 m
   passes, a rough length and width.
4. **Fixed objects.** Nothing was surveyed here, so the list is learnt:
   detections that come back within 80 m of each other in at least 3 passes
   spread over 10 days or more become a fixed object (a buoy, a cage, a
   wreck, a jetty head, a hull moored for weeks). Every detection within
   100 m of one is then shown as fixed, not as a vessel. The list is rebuilt
   from all published passes after each new one.
5. **Wind.** Hourly 10 m wind for the hours around the pass from
   [Open-Meteo](https://open-meteo.com) (ECMWF IFS; ERA5 for older passes),
   on a 0.25° grid over the box. Separately, the wind speed is computed from
   the radar brightness itself (CMOD5.n). The two are independent, and on
   the passes processed so far they differ by 1.2 m/s on average, which is
   also a check on the radar calibration.
6. **Slick candidates.** Dark regions against the local sea background at
   several scales. A candidate is kept when it covers at least 1 km², is at
   least 4 dB darker than its surroundings, stands clear of the sensor's
   noise floor, and lies where the wind allowed slicks to be seen (about 3
   to 12 m/s: below that the whole sea is dark, above it films break up).
7. **Setting aside what is not a slick.** Two rules added for this coast:
   - a patch that is dark at the same place in at least 3 passes on
     different days is a **recurring dark area**: the tidal flats and shoals
     of the bay, water sheltered by the peninsula;
   - a patch where the radar-derived wind around it is under 4 m/s, or the
     model wind under 3 m/s, is a **calm-water patch**. The 25 km wind model
     does not see the calm strip that often lies under the coast south of
     the peninsula; the radar does.

   Both stay on the map in pale colours and are not counted as candidates.
8. **Possible source.** For each remaining candidate: a vessel or fixed
   object touching it or within 1 km, or within 10 km and inside ±40° of the
   upwind direction.
9. **Publish.** A radar overlay (WebP, Web Mercator), the footprint, the
   wind grid, the detections with a small radar thumbnail of each target,
   and the slick polygons go to `data/<pass_id>/`; `data/index.json` lists
   the passes. The 40 most recent passes are kept.

If the wind service does not answer, the pass is published with the
radar-derived wind only and processed again a few hours later. A pass that
fails is retried with a growing delay and dropped after five failures.

## The map

A dashboard over a tilted map of the coast: glass panels around the radar
scene, one accent colour for what needs a look.

- **Top bar**: the pass on the map (click for the full list), search over
  passes, vessels, fixed objects and places (`/`), wind and wave height now
  on the shelf 25 km west of Dakhla, and the next pass, or the pass that has
  flown and whose data is awaited.
- **Tabs**: *Overview*, *Vessels* (adds the vessels of all passes, to show
  where traffic concentrates), *Slicks* (slick candidates and their possible
  sources only) and *Wind* (wind arrows at pass time).
- **Rail**: pass list, layers (radar image with an opacity slider, vessels,
  fixed objects, slicks, wind, coverage, vessels of all passes, and the
  satellite photo and chlorophyll map of the day of the pass from NASA GIBS),
  whole coast, bay, fit the pass, tilted or flat view, satellite photo.
- **Pass card**: wind at the time of the pass on a gauge with the 3–12 m/s
  band, targets per pass, counts, and how much of the sea could be assessed.
  Click a vessel for its thumbnail, size and brightness; a slick for its
  area, contrast, wind and possible source. ← and → step through passes;
  the address of the page keeps the pass (`#20261204_S1C_R023_DES`).
- **Bottom row**: the wind of the last 36 hours and the coming week with a
  marker at each coming pass, a wind rose of sixteen days of model wind,
  the three tracks on a timeline with the passes still to come, and the
  findings of the pass.

If the wind service does not answer, the wind card shows the wind at the
time of each pass and the rose is built from the pass on the map.

MapLibre GL from `../vendor/`, the Outfit typeface from `fonts/`; no build
step.

## Limits

- **Four looks in twelve days.** Most of the time nobody is looking. A
  spill that appears and disperses between two passes is missed.
- **No AIS.** No free AIS feed covers this coast well, so vessels are radar
  targets only. Upstream has an AIS matcher; it is not ported.
- **Small boats are not seen.** The wooden pirogues of the artisanal fleet
  are mostly below what a 20 m radar pixel can separate from the sea, and
  well below it at 40 m. The counts are of larger hulls and of whatever
  reflects strongly. Sizes are rough at 20 m and not given at 40 m.
- **Look-alikes dominate.** This is an upwelling coast: plankton films,
  fronts, sheltered water and rain cells all make dark patches. The two
  set-aside rules remove the obvious ones, not all of them.
- **A very large real film would be set aside too**: over a patch of tens
  of km² the radar-derived wind is low because the patch is dark, whatever
  made it dark. Set-aside patches stay visible for that reason.
- **Fixed objects need history.** With fewer than three passes of an area
  nothing can be learnt, and a ship moored for weeks becomes "fixed".
- **Within 200 m of the shore nothing is detected**, and the bay's tidal
  flats are radar-dark at low tide.
- **The possible-source rule is a wind screen**, not a drift model.

## What was left out of the original

Email and push alerts, the SFTP deployment and its safeguards, the AIS
matcher, the ERA5 download through the Copernicus Climate Data Store (needs
a key and lags five days; Open-Meteo serves the same reanalysis and the
forecast model without one), the Sentinel-2 mosaic per pass (replaced by the
same-day NASA GIBS layers), the surveyed list of static structures (replaced by
the learnt one), and the openEO route.

## Files

```
dakhla-coast/
  index.html, app.js, style.css     the map
  fonts/                            Outfit (variable, Latin)
  data/
    index.json                      passes, tracks, wording, credits
    coast.geojson                   coastline of the box
    static_targets.geojson          learnt fixed objects
    <pass_id>/                      pass.json, radar.webp, radar.json, footprint.geojson,
                                    wind.json, vessels.geojson, chips.webp, slicks.geojson
  pipeline/
    dcm/                            the pipeline (run.py is the entry point)
    config/                         study area, tracks, thresholds
    static/                         land masks (20 m and 40 m), geoid table
    state/passes.json               what was processed, what is due again
    build_masks.py                  rebuilds the land masks from Overture Maps
    tests/                          offline tests
.github/workflows/dakhla-coast.yml  every three hours
```

## Run it

```bash
cd dakhla-coast/pipeline
pip install -r requirements.txt pytest
python -m pytest tests -q
```

```bash
python -m dcm.run discover --days 14
```

```bash
python -m dcm.run run --pass-id 20261204_S1C_R023_DES
```

```bash
python -m dcm.run run --days 14 --max 2
```

```bash
python -m dcm.run refresh
```

An IW pass takes about two minutes and an EW pass about one on a small
machine; rasters go to `pipeline/work/` (ignored by git) and are deleted
after each pass. To look at the map, serve the repository root
(`python -m http.server`) and open `/dakhla-coast/`.

## Automation

`.github/workflows/dakhla-coast.yml` runs at minute 37 of every third hour.
It runs the tests, looks 14 days back in the catalogue, processes at most
two passes that are new or due again, commits `dakhla-coast/data` and the
state file, and starts the Pages deployment. A run with nothing to do ends
after the catalogue search and commits nothing. The workflow can also be
started by hand for one pass or a longer look back.

## Credits

- Method and detectors: [maritime-monitor](https://github.com/masoudrbd/maritime-monitor)
  by Masoud Banafsheh, MIT licence.
- Contains modified Copernicus Sentinel data (Sentinel-1), read from the
  Microsoft Planetary Computer.
- Wind and sea state: [Open-Meteo](https://open-meteo.com) (ECMWF IFS, ERA5,
  marine models).
- Coastline and land mask: [Overture Maps](https://overturemaps.org/).
- Geoid: EGM96.
- Daily true colour and chlorophyll: NASA GIBS. Basemaps: Esri.
- CMOD5.n: Hersbach (2010), ECMWF.
- Typeface: [Outfit](https://github.com/Outfitio/Outfit-Fonts), SIL Open Font
  Licence 1.1.
