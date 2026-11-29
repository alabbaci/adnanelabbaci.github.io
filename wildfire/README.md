# DailyWildfireMAR

A dataset and a model for next-day wildfire spread in Morocco, built on the
recipe of [DailyWildfireCAN](https://github.com/milatechtransfer/DailyWildfireCAN)
([paper](https://arxiv.org/abs/2611.14207)): given the area a fire has burned so
far and the day's weather, terrain, vegetation and satellite image, mark where
it will burn tomorrow.

**Open it:** [`index.html`](index.html) (served by GitHub Pages at `/wildfire/`).

Everything comes from public data and needs no account or API key. The code is
written for this repository; the Canadian code is not copied (it is CC BY-NC).

## What is here

| | |
|---|---|
| Fires | 110 Moroccan fires, 2017 to 2025, 65,134 ha mapped, each with a day-of-burn grid |
| Samples | 179 Moroccan fire-days (a 23 km tile on a day the fire burns and burns again the next day), plus 615 from 179 large Algerian and Tunisian fires used for training only |
| Inputs | 33 channels on 256 x 256 tiles of 90 m pixels |
| Model | U-Net, Focal + Dice loss, three training runs per setting |
| Tests | Three held-out sets of Moroccan fire-days, as in the Canadian benchmark |

## Results

Pixel scores on the held-out Moroccan fire-days. U-Net rows are the mean of
three runs with the spread between runs. **AP** is average precision (area under
the precision-recall curve), computed once per fire-day and averaged, and once
with all pixels of a test set pooled. Test-Easy holds out years, Test-Medium
holds out regions, Test-Hard holds out both.

| Method | Easy, AP per day | Easy, AP pooled | Medium, AP per day | Medium, AP pooled | Hard, AP per day | Hard, AP pooled |
|---|---:|---:|---:|---:|---:|---:|
| U-Net, Moroccan + Algerian and Tunisian fires (3 runs) | 0.093 ± 0.017 | 0.006 ± 0.003 | **0.199 ± 0.003** | **0.074 ± 0.025** | 0.123 ± 0.022 | 0.094 ± 0.103 |
| U-Net, Moroccan fires only (3 runs) | 0.017 ± 0.001 | 0.002 ± 0.000 | 0.094 ± 0.009 | 0.065 ± 0.006 | 0.036 ± 0.016 | 0.003 ± 0.003 |
| Dilation: a one-pixel ring around the fire | **0.134** | **0.038** | 0.061 | 0.029 | **0.148** | **0.128** |
| Cellular automaton: wind and slope rule | 0.127 | 0.036 | 0.059 | 0.028 | 0.141 | 0.126 |
| Persistence: no growth | 0.002 | 0.002 | 0.001 | 0.001 | 0.000 | 0.000 |

Best value per column in bold. The same runs with the reference AUC-PR and with precision and recall at 50%:

| Method | Easy AUC-PR | P | R | Medium AUC-PR | P | R | Hard AUC-PR | P | R |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| U-Net, Moroccan + Algerian and Tunisian fires | 0.049 | 0.038 | 0.002 | 0.142 | 0.184 | 0.276 | 0.111 | 0.170 | 0.122 |
| U-Net, Moroccan fires only | 0.007 | 0.005 | 0.001 | 0.128 | 0.097 | 0.392 | 0.016 | 0.000 | 0.000 |
| Dilation: a one-pixel ring around the fire | 0.199 | 0.245 | 0.150 | 0.168 | 0.154 | 0.181 | 0.394 | 0.228 | 0.560 |
| Cellular automaton: wind and slope rule | 0.192 | 0.239 | 0.144 | 0.166 | 0.156 | 0.175 | 0.386 | 0.235 | 0.537 |
| Persistence: no growth | 0.001 | 0.000 | 0.000 | 0.001 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |

What the numbers say:

- **Regions the model never saw (Test-Medium): the U-Net is well ahead.** Its
  per-day AP is 0.199 against 0.061 for the best rule, and 0.074 against 0.029
  with all pixels pooled. This is the largest test set and the three runs agree
  (± 0.003).
- **Years the model never saw (Test-Easy, Test-Hard): the one-pixel ring is
  ahead.** 0.134 against 0.093 on Test-Easy, 0.148 against 0.123 on Test-Hard.
  The 2024 and 2025 seasons had small fires (1,635 ha and 3,187 ha
  mapped in the whole year, against 30,688 ha in 2022). The U-Net, trained
  mostly on large fires, expects them to stop: on Test-Easy it marks almost nothing above 50%.
- **Morocco alone is not enough.** Trained on the 67 Moroccan fire-days only,
  the U-Net is behind the simple rules everywhere except the per-day AP of
  Test-Medium. Adding the Algerian and Tunisian fires is what lifts it.
- **Fine-tuning the pooled model on Moroccan fires changed nothing.** A second
  pass at learning rate 1e-4 (`05_train.py --name finetune --init maghreb`)
  never lowered the validation loss in three runs, so the starting weights were
  kept and it has no row of its own.

So this is a working benchmark and a first model, not a model that beats simple
rules across the board. The most likely lever is more training fires that look
like the Moroccan ones: `EXTRA_MIN_DETECTIONS` in `config.py` keeps only
neighbour fires of 50 detections or more, and lowering it adds small fires at
the cost of more download and training time. That run has not been made.

Two notes on the scores:

- **AP is the number to compare across rows.** AUC-PR in the second table is
  the area computed the way the Canadian evaluator does. It joins the
  points of the precision-recall curve with straight lines. A rule that outputs
  only 0 or 1 has a single point, and the line drawn to it from "recall 0,
  precision 1" adds area the rule never earned. It also moves when a model's
  probabilities saturate. Both are reported; they rank the methods differently.
- **The test sets are small.** Test-Easy has 26 fire-days from 17 fires, Test-Medium 57 from 33, Test-Hard 8 from 4; the pixels that burn the next day are 0.16%, 0.14%, 0.03% of each set. A few large
  fires carry most of the pixels, so differences of a few points are within
  noise, and Test-Hard is too small to read on its own.

## How it follows DailyWildfireCAN, and where it cannot

Same: the task (next-day growth as a binary mask), the tile (256 x 256 at 90 m),
the sample rule (fire in the tile on day d and on day d + 1), the input layout
(inputs of day d, with the burned-so-far mask and the fire-day grid as the last
two channels), the split design (spatial clusters, held-out regions and years,
tile buffer, rotating validation cluster), the loss and optimiser (0.5 Focal
with alpha 0.85 and gamma 2 plus 0.5 Dice; AdamW, learning rate 1e-3, weight
decay 1e-4, batch 16, one warm-up epoch then cosine decay, best validation
loss), the baselines (persistence, dilation, Alexandridis cellular automaton)
and the metrics.

Different, because Morocco is not Canada:

| DailyWildfireCAN | DailyWildfireMAR | Why |
|---|---|---|
| Fire growth from the Canadian Fire Spread Dataset, inside NBAC perimeters | Events built from VIIRS detections; perimeter from the Sentinel-2 burn scar; day of burn from the earliest covering detection | No national fire-growth inventory exists |
| SCANFI forest inventory: biomass, height, crown closure, conifer and broadleaf share, eight species | Tree-cover share from WorldCover | No open Moroccan forest inventory. Meta's canopy-height tiles cannot be read at 90 m without a full download, the Copernicus 100 m land-cover bucket is gone, and Meta's population grid is empty over Morocco |
| CCRS land cover (15 classes), human influence index, CanLaD yearly disturbance | WorldCover (8 classes), built-up density within about 1 km, years since the last MCD64A1 burn (3 bins) | Nearest global equivalents |
| ERA5-Land for all weather | ERA5-Land for temperature and humidity, ERA5 (0.25 degree) for wind and rain | The open archive used here carries ERA5-Land without wind or rain |
| VIIRS VNP13A1 greenness | MODIS MOD13A1 / MYD13A1 greenness | Reachable without Earth Engine |
| 50 input channels | 33 input channels | Follows from the rows above |
| U-Net widths 64 to 512 | 32 to 256 by default (`--hidden 64 128 256 512` gives the reference) | Trained on CPU, on a few hundred samples |
| 20 epochs | 20 epochs for the pooled run; 100 for Morocco alone | 67 samples make five updates per epoch |
| One held-out year (2024), buffer of 2 tiles, 10 clusters | Two held-out years (2024, 2025), buffer of 1 tile, 6 clusters | One Moroccan season has too few fire-days |
| Canada only | Moroccan fires, plus Algerian and Tunisian fires of at least 50 detections in training | Morocco alone gives 67 training fire-days |

## Data and sources

| Source | Used for | Access |
|---|---|---|
| NASA FIRMS country archive, VIIRS 375 m (Suomi NPP, NOAA-20) | Fire events and burn days | `firms.modaps.eosdis.nasa.gov/data/country/` |
| Copernicus Sentinel-2 L2A | Burn scars; six input bands (B02, B03, B04, B08, B11, B12) | Microsoft Planetary Computer |
| ECMWF ERA5-Land and ERA5 | Daily maximum temperature; midday humidity, wind speed and wind components; 24 h rain | Open-Meteo open-data bucket on AWS (`s3://openmeteo`) |
| NASA MODIS MOD13A1 / MYD13A1 | NDVI, EVI | Microsoft Planetary Computer |
| NASA MODIS MCD64A1 | Years since the last burn | Microsoft Planetary Computer |
| Copernicus DEM GLO-30 | Elevation, slope, aspect | AWS open data |
| ESA WorldCover 2021 v200 (CC BY 4.0) | Land cover, tree-cover share, built-up density | AWS open data |
| Morocco 4X tables in this repository | Names of nearby cities and provinces on the page | `../morocco4x/data/places.json` |

## The 33 input channels

| | Channels | Scaling |
|---|---|---|
| Weather (6) | `tmax`, `rh`, `ws`, `prec`, `u10`, `v10` | z-score, training-set statistics |
| Greenness (2) | `evi`, `ndvi` | as is |
| Sentinel-2 (6) | `s2_b02` to `s2_b12` | reflectance, 0 where no clear pixel within 30 days |
| Terrain (4) | `dem`, `slope`, `aspect_sin`, `aspect_cos` | z-score; aspect as sine and cosine |
| Fuel (1) | `closure` | tree-cover share, 0 to 1 |
| Land cover (8) | `lc_tree`, `lc_shrub`, `lc_grass`, `lc_crop`, `lc_built`, `lc_bare`, `lc_water`, `lc_wetland` | one-hot |
| People (1) | `human` | log(1 + built-up % within about 1 km) |
| Fire history (3) | `burn_1_3y`, `burn_4_10y`, `burn_11_99y` | one-hot, years since the last mapped burn |
| Fire (2) | `fire_mask`, `fire_day` | burned so far; fire-day number / 100 |

Wind components are expressed along the grid axes (UTM 30N), so they line up
with the tile even far from the central meridian.

## Rebuilding it

```bash
pip install -r wildfire/pipeline/requirements.txt
```

```bash
cd wildfire/pipeline
```

```bash
python 01_fire_events.py
```

```bash
python 02_perimeters.py
```

```bash
python 03_features.py
```

```bash
python 04_samples.py
```

```bash
python 05_train.py --name morocco --epochs 100
```

```bash
python 05_train.py --name maghreb --extra --epochs 20
```

```bash
python 06_export_site.py
```

```bash
python test_core.py
```

The last line runs seven offline checks of the grid, the day-of-burn rule, the
splits, the loss, the baselines and the metrics.

Downloads and intermediate files go to `pipeline/.cache/` (about 5 GB, not
committed). Every step reuses what is already there, so an interrupted run can
be started again. On a 4-core machine without a GPU: steps 1 to 4 take about an
hour, most of it Sentinel-2 reads; one pooled training run takes about 30
minutes on a CPU with bfloat16 support (AMX or AVX-512 BF16), roughly three
times longer without.

The hosts the pipeline reads from: `firms.modaps.eosdis.nasa.gov`,
`planetarycomputer.microsoft.com`, `sentinel2l2a01.blob.core.windows.net`,
`modiseuwest.blob.core.windows.net`, and the AWS buckets `openmeteo`,
`copernicus-dem-30m` and `esa-worldcover`.

To build the same thing for another country, change `TARGET` and `COUNTRIES` in
[`pipeline/config.py`](pipeline/config.py) (FIRMS country names), the projection
`CRS`, and the MODIS tiles in `03_features.py`.

## Using the trained model

[`model/unet.pt`](model/unet.pt) (16 MB, half-precision) holds the pooled run with
the lowest validation loss, with the channel order and the normalisation
statistics it was trained with.

```python
import sys, torch
sys.path.insert(0, "wildfire/pipeline")
from model import UNet

ck = torch.load("wildfire/model/unet.pt", map_location="cpu")
net = UNet(len(ck["channels"]), ck["hidden"])
net.load_state_dict({k: v.float() if v.is_floating_point() else v for k, v in ck["state"].items()})
net.eval()

x = torch.zeros(1, len(ck["channels"]), ck["grid"], ck["grid"])   # one tile, channels in ck["channels"] order
with torch.no_grad():
    growth = torch.sigmoid(net(x))[0, 0]                          # probability of burning by the next day
```

`ck["channels"]` lists the 33 inputs in order and `ck["stats"]` the mean and
standard deviation used for the z-scored ones. `04_samples.py` shows how a tile
is assembled and scaled. The file is kept out of the published site; it is in
the repository only.

## Known limits

- Burn days come from satellite overpasses, about two per day per satellite.
  Smoke and cloud hide detections, so growth can be dated a day late, and a
  fire that runs between two overpasses is dated by the later one.
- 39 of the Moroccan fires had no usable pair of Sentinel-2
  images; their perimeter is the union of the 375 m detection footprints, which
  is coarser and blockier.
- The burn scar is grown from a fixed threshold on the Normalized Burn Ratio
  drop. It includes scrub, grass and field edges, so yearly totals run above the
  official forest-fire statistics, and it has not been checked against field
  perimeters.
- The inputs describe the current day only, as in the Canadian benchmark. There
  is no weather forecast for the day being predicted.
- Algerian and Tunisian tiles sit up to 14 degrees east of the UTM 30N central
  meridian, where pixels are about 2% smaller than 90 m.
- The southern provinces produced no qualifying fire. FIRMS files Western
  Sahara separately and it is not read.
- This is a research benchmark, not an operational forecast.

## Layout

```
wildfire/
  index.html, style.css, app.js   the page (no build step, no external request)
  data/site.json                  fires, day-of-burn grids, test days, scores
  data/img/                       Sentinel-2 crops behind the test days
  data/morocco.geojson            region outlines (copy of energy/data/regions.geojson)
  model/unet.pt                   trained weights (not published with the page)
  fonts/                          Sofia Sans Condensed, Source Serif 4 (SIL OFL 1.1)
  pipeline/
    config.py                     every setting, with the Canadian value where it differs
    common.py, s2.py, weather.py  grid, downloads, Sentinel-2 and reanalysis access
    01_fire_events.py             VIIRS detections -> fire events
    02_perimeters.py              burn scar and day of burn
    03_features.py                inputs per tile and day
    04_samples.py                 splits, normalisation, .npz samples
    model.py                      U-Net, loss, baselines, metrics
    05_train.py                   training and scoring
    06_export_site.py             files for the page, final scores, weights
    test_core.py                  offline checks
```

## Credits and licences

Method: Ettahri, Abdelwahed, Olutayo, Aloise and Caron, *DailyWildfireCAN: A
Dataset and Benchmark for Next-Day Wildfire Spread Prediction in Canada*,
arXiv:2611.14207 (2026). Day-of-burn recipe after the Canadian Fire Spread
Dataset. Cellular automaton after Alexandridis et al. (2008).

Code in this folder: MIT, as the rest of the repository. Data: NASA FIRMS and
MODIS (open), Copernicus Sentinel-2 and Copernicus DEM (free and open), ERA5 and
ERA5-Land (Copernicus licence), ESA WorldCover (CC BY 4.0). Fonts: SIL Open Font
License 1.1.
