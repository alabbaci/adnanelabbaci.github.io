"""Save one reading of the live feeds as data/snapshot.json.

The viewer reads weather, air quality and sea state from Open-Meteo itself, at
view time. This file is only the fallback it shows, clearly labelled, when
those requests fail (no network, or the API is down). The request addresses are
taken from js/live.js so the two can never drift apart.
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

from common import DATA, HERE

LAT, LON = 23.705, -15.945
OCEAN = {"lat": 23.705, "lon": -16.03}
BAY = {"lat": 23.700, "lon": -15.885}


def feed_urls() -> dict[str, str]:
    """Evaluate the template strings of FEEDS in js/live.js."""
    src = (HERE.parent / "js" / "live.js").read_text()
    q = re.search(r"const Q = '([^']+)'", src).group(1)
    block = src[src.index("export const FEEDS"):src.index("export const POINTS")]
    out = {}
    for name, body in re.findall(r"(\w+): \{\s*url: (.*?),\s*\},", block, re.S):
        url = "".join(re.findall(r"[`']([^`']*)[`']", body))
        for key, val in {"${LAT}": LAT, "${LON}": LON, "${OCEAN.lat}": OCEAN["lat"], "${OCEAN.lon}": OCEAN["lon"],
                         "${BAY.lat}": BAY["lat"], "${BAY.lon}": BAY["lon"], "${Q}": q}.items():
            url = url.replace(key, str(val))
        out[name] = url
    return out


def main() -> None:
    feeds = {}
    for name, url in feed_urls().items():
        for attempt in range(5):
            try:
                with urllib.request.urlopen(url, timeout=30) as r:
                    feeds[name] = json.load(r)
                break
            except urllib.error.HTTPError as err:   # 429: the free API is rate-limited per address
                if err.code != 429 or attempt == 4:
                    raise
                time.sleep(20 * (attempt + 1))
        print(f"{name}: {len(feeds[name]['hourly']['time'])} hourly steps")
    snap = {"fetched": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "feeds": feeds}
    (DATA / "snapshot.json").write_text(json.dumps(snap, separators=(",", ":")))
    print(f"snapshot.json {(DATA / 'snapshot.json').stat().st_size / 1024:.0f} kB")


if __name__ == "__main__":
    main()
