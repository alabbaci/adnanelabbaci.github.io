"""Settings shared by every step of the DailyWildfireMAR pipeline.

The values mirror DailyWildfireCAN where a Moroccan equivalent exists: the same
256 x 256 tiles of 90 m pixels, the same target-year logic (the Sentinel-2 era)
and the same split, loss and optimiser settings.
"""
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE = HERE / ".cache"            # downloads and intermediate rasters (not committed)
SAMPLES = CACHE / "samples"        # the .npz training samples
RUNS = CACHE / "runs"              # checkpoints and per-run metrics
SITE_DATA = HERE.parent / "data"   # small files read by index.html (committed)

TARGET = "Morocco"                 # the country the model is built and tested for
# Countries read from the FIRMS archive (name -> prefix of the fire ids). Fires outside the
# target country are only ever used for training: Morocco alone has too few fire-days.
COUNTRIES = {"Morocco": "MA", "Algeria": "DZ", "Tunisia": "TN"}
EXTRA_MIN_DETECTIONS = 50          # neighbouring countries: large fires only (keeps training affordable)
ARCHIVE_YEARS = list(range(2012, 2026))   # full VIIRS record, used to spot static heat sources
TARGET_YEARS = list(range(2017, 2026))    # years turned into samples (Sentinel-2 L2A era)

# ---- grid -----------------------------------------------------------------
CRS = "EPSG:32630"                 # WGS 84 / UTM 30N, metres, for the whole country
PIXEL = 90                         # m
GRID = 256                         # pixels per tile side
TILE_M = PIXEL * GRID              # 23.04 km

# ---- fire events (step 1) ---------------------------------------------------
SENSORS = ["viirs-snpp", "viirs-jpss1"]   # 375 m active fires: S-NPP 2012+, NOAA-20 2018+
LINK_DIST_M = 1500                 # two detections belong to one fire within this distance ...
LINK_DAYS = 2.5                    # ... and this many days
STATIC_MIN_DAYS = 10               # a 0.01 deg cell lit on >= 10 days ...
STATIC_MIN_YEARS = 3               # ... in >= 3 different years is a static source, not a wildfire
MIN_DETECTIONS = 6                 # smallest event kept
MIN_BURN_DAYS = 2                  # a single-day event gives no day-to-day growth
MIN_WILDLAND_SHARE = 0.5           # share of detections on tree, shrub or grass cover

# ---- burned perimeter and day of burn (step 2) -------------------------------
EVENT_MARGIN_M = 1500              # window around the detections searched for burn scar
S2_PRE_DAYS = 45                   # look this far back for a clear pre-fire image
S2_POST_DAYS = 60                  # and this far forward for a clear post-fire image
DNBR_SEED = 0.15                   # burn-scar threshold next to a detection
DNBR_GROW = 0.10                   # lower threshold used when growing the scar from the seeds
SEED_DIST_M = 500                  # seeds must lie this close to a detection
GROW_DIST_M = 1500                 # and the grown scar this close
FOOTPRINT_FACTOR = 0.7             # detection footprint radius = factor x pixel size (262 m at nadir)
MIN_AREA_HA = 20                   # events with a smaller mapped scar are dropped

# ---- inputs (step 3) --------------------------------------------------------
S2_BANDS = ["B02", "B03", "B04", "B08", "B11", "B12"]
S2_LOOKBACK_DAYS = 30
VI_LOOKBACK_DAYS = 48
NOON_UTC = 12                      # Morocco is UTC+1 / UTC: 12:00 UTC is local midday

DYNAMIC = ["tmax", "rh", "ws", "prec", "u10", "v10", "evi", "ndvi",
           "s2_b02", "s2_b03", "s2_b04", "s2_b08", "s2_b11", "s2_b12"]
LANDCOVER_CLASSES = {10: "tree", 20: "shrub", 30: "grass", 40: "crop",
                     50: "built", 60: "bare", 80: "water", 90: "wetland"}
PRIOR_BURN_BINS = [(1, 3), (4, 10), (11, 99)]   # years since the last mapped burn

# ---- splits (step 4) ---------------------------------------------------------
SEED = 42
HOLDOUT_YEARS = [2024, 2025]       # the two latest seasons (Canada holds out one; one Moroccan season is too small)
N_CLUSTERS = 6                     # regions of Morocco (10 in Canada)
MIN_CLUSTER_FIRES = 5              # smallest region that can be held out (100 in Canada)
BUFFER_TILES = 1                   # training fires on a test tile or a tile touching one are set aside (2 in Canada)

# ---- training (step 5), DailyWildfireCAN Appendix B ----------------------------
BATCH_SIZE = 16
EPOCHS = 20
LR = 1e-3
WEIGHT_DECAY = 1e-4
FOCAL_ALPHA = 0.85
FOCAL_GAMMA = 2.0
HIDDEN = [32, 64, 128, 256]        # half the reference widths (64-512): trained on CPU, on far less data
RUN_SEEDS = [1, 2, 3]
