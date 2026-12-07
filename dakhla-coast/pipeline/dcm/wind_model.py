"""Model 10 m wind for one pass, the wind layers on the 400 m grid, and the slick assessability gates.

The wind comes from Open-Meteo (keyless): the forecast API serves the ECMWF IFS analysis and
short-range forecast for the last weeks, the archive API serves ERA5 for older dates. Both are
read on a 0.25 degree lattice over the study box, hourly, for the 12 h before the pass.

Method of the layers and gates (unchanged from maritime_monitor/v2/wind_era5.py, Masoud
Banafsheh, MIT; only the source of the model wind differs, CDS ERA5 there):
  * u10/v10 linear in time between the two bracketing hours and bilinear in space, sampled at
    the 400 m grid; mean/min speed over the previous 3/6/12 h.
  * CMOD5.n radar wind with the model direction on the robust 400 m background.
  * Gates (all include the 400 m background >= NESZ + 3 dB):
      A  radar-only CMOD5.n proxy (45 deg) in [3, 12] m/s
      C  hybrid = A, plus rescue of radar-calm (< 3 m/s) cells where the model wind now is in
         [3, 12] and its 6 h mean >= 3
Fallback: when the wind API cannot be reached (rate limit, outage) the pass is processed with
model_src = 'radar_only'. Gate C then equals gate A, the wind direction and the low-model-wind
flag are unknown, and the state file schedules a re-run.

The array keys keep the upstream names (era5_u, era5_speed, ...) so that the vendored code that
reads them stays unchanged; they hold whichever model wind was fetched.
"""
from __future__ import annotations

import datetime as dt
import glob
import json
from pathlib import Path

import numpy as np
from lxml import etree
from pyproj import Transformer
from scipy import ndimage
from scipy.interpolate import RegularGridInterpolator

from . import net
from . import slick_core as C
from .cmod5n import cmod5n_inverse
from .settings import FALLBACK_SRC, MODEL_SRC, epsg, paths as _paths, pipeline_cfg

to_ll = Transformer.from_crs(epsg(), 4326, always_xy=True).transform
REASON_UNAVAILABLE = "unavailable"
REASON_RATE_LIMIT = "rate_limited"
REASON_INCOMPLETE = "incomplete"


# ------------------------------------------------------------------ Open-Meteo download
def lattice() -> tuple[np.ndarray, np.ndarray]:
    cfg = pipeline_cfg()["wind"]
    w, s, e, n = cfg["lattice_bbox"]; st = float(cfg["lattice_step_deg"])
    lons = np.round(np.arange(w, e + 1e-9, st), 4)
    lats = np.round(np.arange(s, n + 1e-9, st), 4)
    return lats, lons


def _hours_needed(t_mid: dt.datetime, history_h: int) -> list[dt.datetime]:
    t0 = (t_mid - dt.timedelta(hours=history_h + 1)).replace(minute=0, second=0, microsecond=0)
    t1 = (t_mid + dt.timedelta(hours=1)).replace(minute=0, second=0, microsecond=0) + dt.timedelta(hours=1)
    n = int((t1 - t0).total_seconds() // 3600)
    return [t0 + dt.timedelta(hours=h) for h in range(n + 1)]


def _request(kind: str, t_mid: dt.datetime, lats: np.ndarray, lons: np.ndarray) -> tuple[str, dict]:
    cfg = pipeline_cfg()["wind"]
    hrs = _hours_needed(t_mid, int(cfg["history_hours"]))
    LA, LO = np.meshgrid(lats, lons, indexing="ij")
    q = {"latitude": ",".join(f"{v:.2f}" for v in LA.ravel()), "longitude": ",".join(f"{v:.2f}" for v in LO.ravel()),
         "hourly": "wind_speed_10m,wind_direction_10m", "wind_speed_unit": "ms", "timezone": "GMT"}
    if kind == "forecast":
        q.update(start_hour=hrs[0].strftime("%Y-%m-%dT%H:00"), end_hour=hrs[-1].strftime("%Y-%m-%dT%H:00"),
                 models=cfg["forecast_model"])
        return cfg["forecast_url"], q
    q.update(start_date=hrs[0].strftime("%Y-%m-%d"), end_date=hrs[-1].strftime("%Y-%m-%d"))
    return cfg["archive_url"], q


def parse_open_meteo(data, lats: np.ndarray, lons: np.ndarray) -> dict | None:
    """Open-Meteo multi-location JSON -> {lat, lon, time_h, u10, v10} (time, lat, lon), hours with any gap dropped."""
    if isinstance(data, dict):
        data = [data]
    if not data or len(data) != len(lats) * len(lons):
        return None
    times = data[0]["hourly"]["time"]
    epoch = dt.datetime(1970, 1, 1)
    th = np.array([(dt.datetime.fromisoformat(t) - epoch).total_seconds() / 3600.0 for t in times])
    sp = np.full((len(times), len(lats), len(lons)), np.nan, np.float32); dr = sp.copy()
    for k, loc in enumerate(data):
        i, j = divmod(k, len(lons))
        h = loc["hourly"]
        if h["time"] != times:
            return None
        sp[:, i, j] = [np.nan if v is None else v for v in h["wind_speed_10m"]]
        dr[:, i, j] = [np.nan if v is None else v for v in h["wind_direction_10m"]]
    rad = np.radians(dr)
    u = (-sp * np.sin(rad)).astype(np.float32); v = (-sp * np.cos(rad)).astype(np.float32)
    ok = np.isfinite(u).reshape(len(times), -1).all(1) & np.isfinite(v).reshape(len(times), -1).all(1)
    if ok.sum() < 2:
        return None
    return dict(lat=np.asarray(lats, float), lon=np.asarray(lons, float), time_h=th[ok], u10=u[ok], v10=v[ok])


def fetch_wind(pid: str, t_mid: dt.datetime, now: dt.datetime | None = None) -> tuple[dict | None, str | None, str | None]:
    """Model wind around one pass. Returns (E, reason, source_detail); reason is None when E covers the pass."""
    cfg = pipeline_cfg()["wind"]
    now = now or dt.datetime.now(dt.timezone.utc)
    t_naive = t_mid.astimezone(dt.timezone.utc).replace(tzinfo=None)
    age_days = (now.astimezone(dt.timezone.utc).replace(tzinfo=None) - t_naive).total_seconds() / 86400.0
    order = ["forecast", "archive"] if age_days <= float(cfg["forecast_max_age_days"]) else ["archive", "forecast"]
    lats, lons = lattice()
    th = t_naive.replace(tzinfo=dt.timezone.utc).timestamp() / 3600.0
    reason = REASON_UNAVAILABLE
    cache = _paths().wind / f"{pid}_model_wind.json"
    for kind in order:
        url, q = _request(kind, t_naive, lats, lons)
        try:
            data = net.request_json("GET", url, params=q, timeout=60, max_wait=float(cfg["max_wait_s"]) / len(order))
        except net.RetryError as e:
            reason = REASON_RATE_LIMIT if "429" in str(e) else REASON_UNAVAILABLE
            print(f"[wind] {pid}: Open-Meteo {kind} API not reachable ({str(e)[:120]})", flush=True)
            continue
        except Exception as e:  # noqa: BLE001  (HTTP 400 for a date outside the API's range, bad JSON, ...)
            print(f"[wind] {pid}: Open-Meteo {kind} API failed ({type(e).__name__}: {str(e)[:120]})", flush=True)
            continue
        E = parse_open_meteo(data, lats, lons)
        if E is not None and covers(E, th, int(cfg["history_hours"])):
            detail = f"Open-Meteo {kind} API" + (f" ({cfg['forecast_model']})" if kind == "forecast" else " (ERA5)")
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_text(json.dumps({"source": detail, "lat": E["lat"].tolist(), "lon": E["lon"].tolist(),
                                         "time_h": E["time_h"].tolist(), "u10": np.round(E["u10"], 3).tolist(),
                                         "v10": np.round(E["v10"], 3).tolist()}))
            return E, None, detail
        reason = REASON_INCOMPLETE
        print(f"[wind] {pid}: Open-Meteo {kind} API has gaps around the pass time", flush=True)
    return None, reason, None


def load_cached(pid: str) -> tuple[dict | None, str | None]:
    p = _paths().wind / f"{pid}_model_wind.json"
    if not p.exists():
        return None, None
    d = json.loads(p.read_text())
    E = dict(lat=np.array(d["lat"]), lon=np.array(d["lon"]), time_h=np.array(d["time_h"]),
             u10=np.array(d["u10"], np.float32), v10=np.array(d["v10"], np.float32))
    return E, d.get("source")


# ------------------------------------------------------------------ interpolation (as upstream)
def era5_at(E: dict, field: str, th: float, X, Y):
    """Bilinear in space, linear in time at hour th (float)."""
    etime = E["time_h"]; fld = E[field]
    i = np.searchsorted(etime, th) - 1; i = int(np.clip(i, 0, len(etime) - 2)); t = float(np.clip(th - etime[i], 0, 1))
    if abs(etime[i + 1] - etime[i] - 1) > 1e-6 and t > 0:
        raise ValueError("model wind hours not contiguous around pass time")
    f = (1 - t) * fld[i] + t * fld[i + 1]
    return RegularGridInterpolator((E["lat"], E["lon"]), f, bounds_error=False, fill_value=None)((Y, X)).astype(np.float32)


def covers(E: dict | None, th: float, history_h: int = 12) -> bool:
    if E is None or len(E["time_h"]) < 2:
        return False
    have = set(np.round(E["time_h"]).astype(int).tolist())
    return all(h in have for h in range(int(np.floor(th)) - history_h, int(np.ceil(th)) + 1))


def heading(pid: str) -> float:
    hs = [float(etree.parse(f).findtext(".//platformHeading"))
          for f in glob.glob(str(_paths().meta_dir(pid) / "*__schema-product-vv.xml"))]
    return float(np.degrees(np.angle(np.mean(np.exp(1j * np.radians(hs))))))


# ------------------------------------------------------------------ layers + gates (as upstream era5_gates_run.py)
def wind_layers(pid: str, tm: dt.datetime, aux: dict, P: dict, E: dict | None):
    T400 = aux["T400"]; h4, w4 = aux["valid400"].shape
    xc = T400.c + (np.arange(w4) + 0.5) * T400.a; yc = T400.f + (np.arange(h4) + 0.5) * T400.e
    X, Y = np.meshgrid(xc, yc); LON, LAT = to_ll(X, Y)
    th = tm.timestamp() / 3600.0
    o: dict = {}
    if covers(E, th):
        et = E["time_h"]
        u = era5_at(E, "u10", th, LON, LAT); v = era5_at(E, "v10", th, LON, LAT); src = MODEL_SRC
        hrs = [h for h in et if th - 12 - 1e-6 < h <= th]
        sp = {h: np.hypot(era5_at(E, "u10", h, LON, LAT), era5_at(E, "v10", h, LON, LAT)) for h in hrs}
        now = np.hypot(u, v).astype(np.float32)
        for n in (3, 6, 12):
            st = np.stack([sp[h] for h in hrs if h > th - n] + [now])
            o[f"era5_mean{n}h"] = st.mean(0).astype(np.float32); o[f"era5_min{n}h"] = st.min(0).astype(np.float32)
    else:
        src = FALLBACK_SRC
        u = np.full((h4, w4), np.nan, np.float32); v = u.copy(); now = u.copy()
        for n in (3, 6, 12):
            o[f"era5_mean{n}h"] = u.copy(); o[f"era5_min{n}h"] = u.copy()
    o["era5_u"], o["era5_v"], o["era5_speed"] = u, v, now
    o["era5_dir"] = (np.degrees(np.arctan2(-u, -v)) % 360).astype(np.float32)
    o["ocn_speed"] = np.full((h4, w4), np.nan, np.float32)
    hd = heading(pid); look = (hd + 90.0) % 360
    o["phi_rel_deg"] = ((o["era5_dir"] - look + 180) % 360 - 180).astype(np.float32)
    bgw = np.where(aux["valid400"], aux["I400"], np.nan); bgw = C.fill_nearest(bgw)
    bgw = ndimage.percentile_filter(np.nan_to_num(bgw, nan=1e-6), P["wind_bg_percentile"], size=P["wind_bg_window_cells"])
    if src == MODEL_SRC:
        o["cmod_era5dir"] = cmod5n_inverse(np.maximum(bgw, 1e-7), o["phi_rel_deg"], aux["inc400"]).astype(np.float32)
    else:
        o["cmod_era5dir"] = np.full((h4, w4), np.nan, np.float32)
    o["proxy45"] = aux["wind400"]; o["margin"] = aux["margin400"]; o["inc"] = aux["inc400"]; o["nesz"] = aux["nesz400"]
    return o, src, hd


def make_gates(o: dict, valid, nesz_ok) -> dict:
    lo, hi = 3.0, 12.0; era = o["era5_speed"]; rad = o["proxy45"]; base = valid & nesz_ok
    with np.errstate(invalid="ignore"):
        era_in = (era >= lo) & (era <= hi)
        def hist(n):
            m = o[f"era5_mean{n}h"]; return ~np.isfinite(m) | (m >= lo)
        radar_ok = (rad >= lo) & (rad <= hi)
    g = {"A": base & radar_ok}
    g["B"] = base & era_in & hist(6); g["B_now"] = base & era_in
    g["C"] = g["A"] | (base & (rad < lo) & era_in & hist(6)); g["C3"] = g["A"] | (base & (rad < lo) & era_in & hist(3))
    return g
