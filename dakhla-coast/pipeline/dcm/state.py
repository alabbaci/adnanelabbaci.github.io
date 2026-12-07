"""Processed-pass state (pipeline/state/passes.json, committed back to the repository by the workflow).

status:
  published      on the site with model wind (final)
  wind_pending   on the site with the radar-only wind gate because the wind API did not answer;
                 processed again after retry_after_utc, until max_retry_days after the pass,
                 then it stays as it is (published, radar-only)
  failed         last attempt failed; fail_count, last_error and next_retry_utc are recorded and
                 the pass is retried by the first run after next_retry_utc
  failed_skipped gave up after max_failures attempts; a manual run with --pass-id retries it
  skipped        not processable (too little sea inside the study box); never retried

Simplified from maritime_monitor/v2/state.py (Masoud Banafsheh, MIT).
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .settings import STATE_DIR, parse_utc, pipeline_cfg, utc_now_iso

STATE_FILE = STATE_DIR / "passes.json"
FINAL = ("published", "skipped", "failed_skipped")


def load(path: Path = STATE_FILE) -> dict:
    if path.exists():
        return json.loads(path.read_text())
    return {"version": 1, "passes": {}}


def save(state: dict, path: Path = STATE_FILE) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    state["updated_utc"] = utc_now_iso()
    state["passes"] = dict(sorted(state.get("passes", {}).items()))
    path.write_text(json.dumps(state, indent=1) + "\n")


def _iso(t: datetime) -> str:
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def mark_done(state: dict, pid: str, t_mid_utc: str, model_wind: bool, *, now: datetime | None = None, **info) -> dict:
    now = now or datetime.now(timezone.utc)
    cfg = pipeline_cfg()["wind"]
    rec = state["passes"].setdefault(pid, {})
    for k in ("fail_count", "last_error", "next_retry_utc", "retry_after_utc"):
        rec.pop(k, None)
    rec.update(info)
    rec.update(t_mid_utc=t_mid_utc, updated_utc=_iso(now), attempts=int(rec.get("attempts", 0)) + 1)
    give_up = parse_utc(t_mid_utc) + timedelta(days=float(cfg["max_retry_days"]))
    if model_wind or now >= give_up:
        rec["status"] = "published"
    else:
        rec["status"] = "wind_pending"
        rec["retry_after_utc"] = _iso(now + timedelta(hours=float(cfg["retry_after_hours"])))
    return rec


def mark_skipped(state: dict, pid: str, t_mid_utc: str, reason: str, *, now: datetime | None = None) -> dict:
    rec = state["passes"].setdefault(pid, {})
    rec.update(status="skipped", t_mid_utc=t_mid_utc, reason=reason, updated_utc=_iso(now or datetime.now(timezone.utc)))
    return rec


def mark_failed(state: dict, pid: str, t_mid_utc: str, error: str, *, now: datetime | None = None) -> dict:
    """A failed redo of a pass that is already on the site keeps its wind_pending status."""
    now = now or datetime.now(timezone.utc)
    lim = pipeline_cfg()["limits"]
    rec = state["passes"].setdefault(pid, {})
    n = int(rec.get("fail_count", 0)) + 1
    rec.update(t_mid_utc=t_mid_utc, fail_count=n, last_error=str(error)[-400:], updated_utc=_iso(now),
               attempts=int(rec.get("attempts", 0)) + 1)
    on_site = rec.get("status") == "wind_pending"
    if n >= int(lim["max_failures"]):
        rec["status"] = "published" if on_site else "failed_skipped"
        rec.pop("next_retry_utc", None); rec.pop("retry_after_utc", None)
    else:
        hours = lim["retry_hours"][min(n - 1, len(lim["retry_hours"]) - 1)]
        rec["next_retry_utc"] = _iso(now + timedelta(hours=float(hours)))
        if not on_site:
            rec["status"] = "failed"
    return rec


def is_due(rec: dict | None, now: datetime) -> bool:
    """True when this pass should be processed now."""
    if rec is None or not rec.get("status"):
        return True
    st = rec["status"]
    if st in FINAL:
        return False
    for key in ("next_retry_utc", "retry_after_utc"):
        if rec.get(key) and now < parse_utc(rec[key]):
            return False
    return True


def todo(discovered: list[dict], state: dict, now: datetime | None = None) -> list[dict]:
    """Passes to process now: new ones first (newest first), then redo / retry candidates."""
    now = now or datetime.now(timezone.utc)
    known = state.get("passes", {})
    by_id = {d["pass_id"]: d for d in discovered}
    # a wind_pending pass that left the catalogue lookback is still retried
    for pid, rec in known.items():
        if pid not in by_id and rec.get("status") in ("wind_pending", "failed") and rec.get("t_mid_utc"):
            by_id[pid] = {"pass_id": pid, "t_mid_utc": rec["t_mid_utc"].rstrip("Z")}
    due = [d for d in by_id.values() if is_due(known.get(d["pass_id"]), now)]
    new = sorted((d for d in due if d["pass_id"] not in known), key=lambda d: d["t_mid_utc"], reverse=True)
    old = sorted((d for d in due if d["pass_id"] in known), key=lambda d: d["t_mid_utc"], reverse=True)
    return new + old
