"""Paths and configuration for the Dakhla Coast Monitor pipeline (no machine paths, no secrets).

PIPELINE  this folder's parent (dakhla-coast/pipeline)
SITE      the published site folder (dakhla-coast); per-pass folders live in SITE/data/<pass_id>/
WORK      scratch directory for the large per-pass rasters (env DCM_WORK_DIR, default pipeline/work)
STAGE     where a run stages its viewer files before `publish` merges them into SITE/data
          (env DCM_STAGE_DIR, default WORK/site)

Adapted from maritime_monitor/v2/settings.py (Masoud Banafsheh, MIT).
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path

from affine import Affine

PIPELINE = Path(__file__).resolve().parents[1]
SITE = PIPELINE.parent
CONFIG_DIR = PIPELINE / "config"
STATIC_DIR = PIPELINE / "static"
STATE_DIR = PIPELINE / "state"
PRODUCT = "Dakhla Coast Monitor"
MODEL_SRC = "open_meteo"            # wind model source label used across the pipeline and the viewer
FALLBACK_SRC = "radar_only"         # no model wind for this pass: the radar-only gate is used


def _env_path(name: str, default: Path) -> Path:
    v = os.environ.get(name, "").strip()
    return Path(v).expanduser().resolve() if v else default


@dataclass(frozen=True)
class Paths:
    work: Path
    stage: Path

    @property
    def processed(self) -> Path: return self.work / "processed"
    @property
    def raw_grd(self) -> Path: return self.work / "raw_grd"
    @property
    def logs(self) -> Path: return self.work / "logs"
    @property
    def wind(self) -> Path: return self.work / "wind"
    @property
    def slicks(self) -> Path: return self.work / "slicks"
    @property
    def vessels(self) -> Path: return self.work / "vessels"
    @property
    def stage_data(self) -> Path: return self.stage / "data"

    def sigma0_tif(self, pid: str) -> Path:
        return self.processed / f"{pid}_sea_sigma0.tif"

    def meta_dir(self, pid: str) -> Path:
        return self.raw_grd / pid / "meta"

    def pass_out(self, pid: str) -> Path:
        return self.stage_data / pid

    def ensure(self) -> "Paths":
        for p in (self.processed, self.raw_grd, self.logs, self.wind, self.slicks, self.vessels, self.stage_data):
            p.mkdir(parents=True, exist_ok=True)
        return self


def paths() -> Paths:
    work = _env_path("DCM_WORK_DIR", PIPELINE / "work")
    stage = _env_path("DCM_STAGE_DIR", work / "site")
    return Paths(work=work, stage=stage)


def site_data() -> Path:
    return _env_path("DCM_SITE_DATA", SITE / "data")


@lru_cache(maxsize=None)
def load_json(name: str) -> dict:
    return json.loads((CONFIG_DIR / name).read_text(encoding="utf-8"))


def study_area() -> dict:
    return load_json("study_area.json")


def pipeline_cfg() -> dict:
    return load_json("pipeline.json")


def detector_cfg() -> dict:
    return dict(load_json("slick_params.json"))


def crs() -> str:
    return study_area()["crs"]


def epsg() -> int:
    return int(crs().split(":")[1])


def orbit_cfg(code: str) -> dict:
    for o in study_area()["target_orbits"]:
        if o["code"] == code:
            return o
    raise KeyError(f"orbit {code} is not a target orbit")


def mode_of(pid_or_code: str) -> str:
    code = "_".join(pid_or_code.split("_")[-2:])
    return orbit_cfg(code)["mode"]


def resolution_m(pid_or_code: str) -> float:
    return float(study_area()["modes"][mode_of(pid_or_code)]["resolution_m"])


def grid(res_m: float) -> tuple[int, int, Affine]:
    """(width, height, transform) of the common study grid at this pixel size."""
    x0, y0, x1, y1 = study_area()["grid"]["bbox_utm"]
    w = int(round((x1 - x0) / res_m)); h = int(round((y1 - y0) / res_m))
    return w, h, Affine(res_m, 0.0, x0, 0.0, -res_m, y1)


def static_path(key: str, res_m: float | None = None) -> Path:
    """key in study_area.json paths; {res} is filled with the pixel size in metres."""
    rel = study_area()["paths"][key]
    if "{res}" in rel:
        rel = rel.format(res=int(round(res_m or 20)))
    return STATIC_DIR / rel


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_utc(iso: str) -> datetime:
    s = iso.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def orbit_code(orbit: int, direction: str) -> str:
    return f"R{int(orbit):03d}_{'ASC' if direction.upper().startswith('ASC') else 'DES'}"


def make_pass_id(t_start_utc: datetime, platform: str, orbit: int, direction: str) -> str:
    """UTC calendar date, platform, orbit code, e.g. 20261204_S1C_R023_DES."""
    return f"{t_start_utc.astimezone(timezone.utc):%Y%m%d}_{platform.upper()}_{orbit_code(orbit, direction)}"


def parse_pass_id(pid: str) -> dict:
    d, plat, rel, dcode = pid.split("_")
    code = f"{rel}_{dcode}"
    return dict(date_utc=f"{d[:4]}-{d[4:6]}-{d[6:]}", platform=plat, orbit=int(rel[1:]),
                direction="ASCENDING" if dcode == "ASC" else "DESCENDING", orbit_code=code,
                mode=orbit_cfg(code)["mode"])
