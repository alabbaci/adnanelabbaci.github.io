"""
02_snapshot.py

Saves one week of the live feeds as alexandria/data/snapshot.json. The page
reads Open-Meteo straight from the visitor's browser; the snapshot is only
what it falls back to when that request fails (offline, blocked, rate
limited), so that the scene still plays a real week instead of nothing.

    python 02_snapshot.py                       # last 7 full days, fetched now
    python 02_snapshot.py 2026-11-22 2026-11-28
    python 02_snapshot.py 2026-11-22 2026-11-28 --print-urls

--print-urls shows the three requests instead of sending them.

The requests are the same ones app.js sends, built from scene.json: weather
at the named places, the wave model at the sea points and the CAMS air
quality model at one point. Standard library only.
"""

import argparse
import datetime as dt
import json
import os
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")
ELEV = 5      # every place is read at 5 m above sea level, so places in one model cell read the same
WEATHER = ("temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,cloud_cover,"
           "wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index")
MARINE = "wave_height,wave_direction,wave_period,sea_surface_temperature"
AIR = "pm2_5,pm10,dust"


def urls(scene, d0, d1):
    pts, sea, air = scene["points"], scene["marine"], scene["air"]
    span = f"&timezone=GMT&start_date={d0 - dt.timedelta(days=1)}&end_date={d1}"
    lat = lambda a: ",".join(str(p["lat"]) for p in a)
    lon = lambda a: ",".join(str(p["lon"]) for p in a)
    return (
        f"https://api.open-meteo.com/v1/forecast?latitude={lat(pts)}&longitude={lon(pts)}"
        f"&elevation={','.join(str(ELEV) for _ in pts)}&hourly={WEATHER}&wind_speed_unit=ms{span}",
        f"https://marine-api.open-meteo.com/v1/marine?latitude={lat(sea)}&longitude={lon(sea)}&hourly={MARINE}{span}",
        f"https://air-quality-api.open-meteo.com/v1/air-quality?latitude={air['lat']}&longitude={air['lon']}&hourly={AIR}{span}",
    )


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "alexandria-dashboard-snapshot"})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = json.load(r)
            return data if isinstance(data, list) else [data]
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 4:
                raise
            time.sleep(10 * (attempt + 1))      # Open-Meteo asks callers that share an address to slow down


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("start", nargs="?")
    ap.add_argument("end", nargs="?")
    ap.add_argument("--print-urls", action="store_true")
    a = ap.parse_args()
    scene = json.load(open(os.path.join(DATA, "scene.json"), encoding="utf-8"))
    today = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=2)).date()      # Egypt is UTC+2 or +3
    d1 = dt.date.fromisoformat(a.end) if a.end else today - dt.timedelta(days=1)
    d0 = dt.date.fromisoformat(a.start) if a.start else d1 - dt.timedelta(days=6)
    wurl, murl, aurl = urls(scene, d0, d1)
    if a.print_urls:
        print(wurl, murl, aurl, sep="\n")
        return
    weather, marine, air = get(wurl), get(murl), get(aurl)
    if len(weather) != len(scene["points"]) or len(marine) != len(scene["marine"]) or len(air) != 1:
        raise SystemExit("response does not match the points in scene.json")
    cell = lambda r: [round(r["latitude"], 3), round(r["longitude"], 3)]
    snap = {
        "from": str(d0), "to": str(d1),
        "fetched": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "weather": [{"cell": cell(w), "hourly": w["hourly"]} for w in weather],
        "marine": [{"cell": cell(m), "hourly": m["hourly"]} for m in marine],
        "air": [{"cell": cell(x), "hourly": x["hourly"]} for x in air],
    }
    path = os.path.join(DATA, "snapshot.json")
    json.dump(snap, open(path, "w", encoding="utf-8"), separators=(",", ":"))
    cells = len({tuple(w["cell"]) for w in snap["weather"]})
    print(f"wrote snapshot.json, {d0} to {d1}, {os.path.getsize(path) / 1024:.0f} kB; "
          f"{len(weather)} places fall in {cells} weather model cells")


if __name__ == "__main__":
    main()
