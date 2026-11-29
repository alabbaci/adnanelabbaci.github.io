"""
03_climate.py

Builds the local record the dashboard compares its forecasts with, from the
Open-Meteo historical APIs (no key):

    weather   ERA5 / ECMWF IFS reanalysis at the city, hourly
    sea       wave model off the Atlantic shore of the city, hourly
    air       CAMS global PM10 and dust at the city, hourly

and writes dakhla-watch/data/climate.json: monthly normals, a wind rose, and for
each hazard the distribution of its daily maximum, so the page can say how
many days a year any threshold is reached.

Run 01_build_bay.py first (it sets the points).

Requirements: numpy, pandas
"""

import json
import os
import time
import urllib.error
import urllib.request

import numpy as np
import pandas as pd

from common import CACHE, OUT

TZ_OFFSET_H = 1                    # the clock in use over the record (UTC+1 until September 2026)
WEATHER_YEARS = range(2016, 2026)
SEA_YEARS = range(2022, 2026)      # the wave archive starts in late 2021
AIR_YEARS = range(2023, 2026)      # CAMS global, full years
KITE_KMH = 27.8                    # 15 knots: the usual floor for a kite session
ROSE_DIRS = 16
ROSE_SPEEDS = [0, 10, 20, 30, 40]  # km/h class edges; the last class is open
PROBS = [0.5, 0.75, 0.9, 0.95, 0.98, 0.99, 0.995, 0.998, 0.999]


def get(url, tries=8):
    for i in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=180) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code != 429:
                raise
            print("    rate limit reached, waiting a minute")   # the free tier weighs long series
            time.sleep(65)
        except Exception as e:                         # proxies drop long calls now and then
            print(f"    retry {i + 1}: {repr(e)[:80]}")
            time.sleep(4 * (i + 1))
    raise RuntimeError(url)


def series(name, base, lat, lon, years, variables):
    frames = []
    for y in years:
        path = os.path.join(CACHE, f"climate_{name}_{y}_{lat}_{lon}.json")
        if os.path.exists(path):
            d = json.load(open(path))
        else:
            d = get(f"{base}?latitude={lat}&longitude={lon}&start_date={y}-01-01&end_date={y}-12-31"
                    f"&hourly={','.join(variables)}&timezone=GMT")
            json.dump(d, open(path, "w"))
            time.sleep(8)
        frames.append(pd.DataFrame(d["hourly"]))
    df = pd.concat(frames, ignore_index=True)
    df["time"] = pd.to_datetime(df["time"]) + pd.Timedelta(hours=TZ_OFFSET_H)
    df = df.set_index("time")
    print(f"  {name}: {len(df)} hours, {int(df.isna().any(axis=1).sum())} with gaps, cell {d['latitude']:.3f}, {d['longitude']:.3f}")
    return df, {"lat": round(d["latitude"], 3), "lon": round(d["longitude"], 3)}


def daily_max(s, min_hours=20):
    """Daily maximum, dropping days with too few hours."""
    g = s.groupby(s.index.date)
    d = g.max()[g.count() >= min_hours]
    return d.dropna()


def dist(d, digits=1):
    """Distribution of a daily series: quantiles and the record."""
    return {"days": int(len(d)), "p": PROBS, "v": [round(float(v), digits) for v in d.quantile(PROBS)],
            "max": round(float(d.max()), digits), "max_date": str(d.idxmax()), "mean": round(float(d.mean()), digits)}


def monthly(s, digits=1):
    return [round(float(v), digits) for v in s.groupby(s.index.month).mean().reindex(range(1, 13))]


def main():
    sectors = json.load(open(os.path.join(OUT, "sectors.geojson")))["features"]
    bay = json.load(open(os.path.join(OUT, "bay.json")))
    city_sector = min((f["properties"] for f in sectors if f["properties"]["side"] == "peninsula"),
                      key=lambda p: (p["pt_lon"] - bay["city"]["lon"]) ** 2 + (p["pt_lat"] - bay["city"]["lat"]) ** 2)
    lat, lon = city_sector["pt_lat"], city_sector["pt_lon"]

    wx, wx_cell = series("weather", "https://archive-api.open-meteo.com/v1/archive", lat, lon, WEATHER_YEARS,
                         ["wind_speed_10m", "wind_gusts_10m", "wind_direction_10m", "temperature_2m",
                          "apparent_temperature", "precipitation"])
    sea, sea_cell = series("sea", "https://marine-api.open-meteo.com/v1/marine", city_sector["sea_lat"],
                           city_sector["sea_lon"], SEA_YEARS, ["wave_height", "wave_period", "sea_surface_temperature"])
    air, air_cell = series("air", "https://air-quality-api.open-meteo.com/v1/air-quality", bay["city"]["lat"],
                           bay["city"]["lon"], AIR_YEARS, ["pm10", "dust"])
    sea = sea.dropna(subset=["wave_height"])

    # --- wind rose: share of hours per direction and speed class -----------------
    w = wx.dropna(subset=["wind_speed_10m", "wind_direction_10m"])
    sector = (np.floor((w["wind_direction_10m"] + 360 / ROSE_DIRS / 2) / (360 / ROSE_DIRS)) % ROSE_DIRS).astype(int)
    cls = np.digitize(w["wind_speed_10m"], ROSE_SPEEDS[1:])
    rose = np.zeros((ROSE_DIRS, len(ROSE_SPEEDS)))
    np.add.at(rose, (sector.values, cls), 1)
    rose = rose / rose.sum() * 100

    day = (wx.index.hour >= 9) & (wx.index.hour < 19)
    rain_day = wx["precipitation"].groupby(wx.index.date).sum()
    rain_year = wx["precipitation"].groupby(wx.index.year).sum()
    tmax = wx["temperature_2m"].groupby(wx.index.date).max()
    tmin = wx["temperature_2m"].groupby(wx.index.date).min()
    tmax.index = pd.to_datetime(tmax.index)
    tmin.index = pd.to_datetime(tmin.index)

    out = {
        "source": "Open-Meteo historical weather (ERA5 / ECMWF IFS), marine and air-quality (CAMS global) archives",
        "periods": {"weather": [WEATHER_YEARS[0], WEATHER_YEARS[-1]], "sea": [str(sea.index[0].date()), str(sea.index[-1].date())],
                    "air": [AIR_YEARS[0], AIR_YEARS[-1]]},
        "cells": {"weather": wx_cell, "sea": sea_cell, "air": air_cell},
        "kite_kmh": KITE_KMH,
        "monthly": {
            "wind_kmh": monthly(wx["wind_speed_10m"]),
            "gust_kmh": monthly(daily_max(wx["wind_gusts_10m"]).pipe(lambda d: d.set_axis(pd.to_datetime(d.index)))),
            "kite_pct": monthly((wx["wind_speed_10m"][day] >= KITE_KMH).astype(float) * 100),
            "tmax_c": monthly(tmax), "tmin_c": monthly(tmin),
            "rain_mm": [round(float(v), 1) for v in (wx["precipitation"].groupby([wx.index.year, wx.index.month]).sum()
                                                       .groupby(level=1).mean().reindex(range(1, 13)))],
            "wave_m": monthly(sea["wave_height"], 2),
            "sst_c": monthly(sea["sea_surface_temperature"].dropna()),
            "pm10": monthly(air["pm10"].dropna(), 0),
        },
        "rose": {"dirs": ROSE_DIRS, "speeds_kmh": ROSE_SPEEDS, "pct": [[round(float(v), 2) for v in row] for row in rose]},
        "daily_max": {
            "gust": dist(daily_max(wx["wind_gusts_10m"])),
            "heat": dist(daily_max(wx["apparent_temperature"])),
            "rain24": dist(rain_day),
            "rain1": dist(daily_max(wx["precipitation"])),
            "wave": dist(daily_max(sea["wave_height"]), 2),
            "dust": dist(daily_max(air["pm10"]), 0),
        },
        "rain": {"mean_year_mm": round(float(rain_year.mean()), 1), "wettest_year_mm": round(float(rain_year.max()), 1),
                 "wet_days_per_year": round(float((rain_day >= 1).sum() / len(WEATHER_YEARS)), 1)},
        "wind": {"mean_kmh": round(float(wx["wind_speed_10m"].mean()), 1),
                 "kite_pct": round(float((wx["wind_speed_10m"][day] >= KITE_KMH).mean() * 100), 1)},
    }
    json.dump(out, open(os.path.join(OUT, "climate.json"), "w"), separators=(",", ":"))
    print(json.dumps({k: v for k, v in out.items() if k != "rose"}, indent=1)[:6000])
    dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
    print({d: round(float(r.sum()), 1) for d, r in zip(dirs, rose)})


if __name__ == "__main__":
    main()
