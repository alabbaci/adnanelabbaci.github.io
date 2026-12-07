"""Microsoft Planetary Computer access: STAC search and short-lived SAS tokens.

The Sentinel-1 GRD archive on the Planetary Computer is public. Blobs are read with a SAS
token that anyone can request without an account, so this pipeline needs no secrets.
A token lasts about an hour; TokenManager renews it before it runs out.
"""
from __future__ import annotations

import threading
import time
from datetime import datetime, timezone

from . import net
from .settings import pipeline_cfg


def _cfg() -> dict:
    return pipeline_cfg()["discovery"]


class TokenManager:
    """One SAS token per collection, shared by all reader threads."""

    def __init__(self, collection: str | None = None) -> None:
        self.collection = collection or _cfg()["collection"]
        self._lock = threading.Lock()
        self._token: str | None = None
        self._exp = 0.0

    def get(self, force: bool = False) -> str:
        with self._lock:
            now = time.time()
            if not force and self._token and now < self._exp - 300:
                return self._token
            d = net.request_json("GET", f"{_cfg()['sas_url'].rstrip('/')}/{self.collection}", timeout=30, max_wait=180)
            self._token = d["token"]
            try:
                exp = datetime.fromisoformat(d["msft:expiry"].replace("Z", "+00:00"))
                self._exp = exp.astimezone(timezone.utc).timestamp()
            except (KeyError, ValueError):
                self._exp = now + 1800
            return self._token

    def sign(self, href: str, force: bool = False) -> str:
        return f"{href}{'&' if '?' in href else '?'}{self.get(force=force)}"


def search(bbox, start: datetime, end: datetime, *, budget: net.WaitBudget | None = None) -> list[dict]:
    """One bbox + date-range STAC search, following pages politely."""
    cfg = _cfg()
    payload = {
        "collections": [cfg["collection"]],
        "bbox": list(bbox),
        "datetime": f"{start.astimezone(timezone.utc):%Y-%m-%dT%H:%M:%SZ}/{end.astimezone(timezone.utc):%Y-%m-%dT%H:%M:%SZ}",
        "limit": int(cfg.get("stac_limit") or 200),
    }
    feats: list[dict] = []
    budget = budget or net.WaitBudget(net.DISCOVERY_MAX_WAIT)
    data = net.request_json("POST", cfg["stac_url"], json=payload, timeout=60, budget=budget)
    while True:
        feats.extend(data.get("features") or [])
        nxt = next((l for l in data.get("links", []) if l.get("rel") == "next"), None)
        if not nxt or len(feats) > 5000:
            break
        budget.take(net.PAGE_PAUSE)
        if nxt.get("method", "GET").upper() == "POST":
            data = net.request_json("POST", nxt["href"], json=nxt.get("body") or payload, timeout=60, budget=budget)
        else:
            data = net.request_json("GET", nxt["href"], timeout=60, budget=budget)
    return feats


def annotation_urls(feature: dict, pol: str) -> dict:
    """Product, calibration and noise annotation URLs of one polarisation.

    Derived from the measurement href (…/measurement/iw-vv.tiff): the catalogue's
    schema-product-* asset points at the RFI annotation for recent products, not the
    product annotation that carries the geolocation grid.
    """
    href = feature["assets"][pol]["href"]
    base, name = href.rsplit("/measurement/", 1)
    stem = name.rsplit(".", 1)[0]                      # iw-vv / ew-vh
    return {
        "product": f"{base}/annotation/{stem}.xml",
        "calibration": f"{base}/annotation/calibration/calibration-{stem}.xml",
        "noise": f"{base}/annotation/calibration/noise-{stem}.xml",
    }
