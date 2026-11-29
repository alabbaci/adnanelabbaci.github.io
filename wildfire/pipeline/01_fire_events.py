"""Step 1. Turn VIIRS active-fire detections into fire events.

DailyWildfireCAN starts from the Canadian Fire Spread Dataset, which already
lists every large fire. Morocco has no such inventory, so the events are built
here from the NASA FIRMS country archives: 375 m detections from VIIRS on
Suomi NPP and NOAA-20 are filtered, grouped in space and time, and kept when
they burn wildland on at least two days.

Output: .cache/hotspots.csv (detections with their event) and .cache/events.json
"""
import numpy as np
import pandas as pd
import rasterio
from scipy.spatial import cKDTree

import common as K
import config as C

FIRMS = "https://firms.modaps.eosdis.nasa.gov/data/country/{s}/{y}/{s}_{y}_{c}.csv"


def load_detections(country):
    frames = []
    for s in C.SENSORS:
        for y in C.ARCHIVE_YEARS:
            f = K.fetch(FIRMS.format(s=s, y=y, c=country), C.CACHE / "firms" / f"{s}_{y}_{country}.csv", timeout=300)
            if f is None:           # NOAA-20 starts in 2018
                continue
            d = pd.read_csv(f, dtype={"acq_time": str})
            d["sensor"] = s
            frames.append(d)
    df = pd.concat(frames, ignore_index=True)
    df["time"] = pd.to_datetime(df.acq_date + " " + df.acq_time.str.zfill(4), format="%Y-%m-%d %H%M")
    return df


def drop_static_sources(df):
    """Remove cells that light up year after year: plants, kilns, flares."""
    cell = np.round(df.latitude, 2).astype(str) + "_" + np.round(df.longitude, 2).astype(str)
    g = pd.DataFrame({"cell": cell, "date": df.acq_date, "year": df.time.dt.year}).groupby("cell")
    stat = g.agg(days=("date", "nunique"), years=("year", "nunique"))
    bad = stat[(stat.days >= C.STATIC_MIN_DAYS) & (stat.years >= C.STATIC_MIN_YEARS)].index
    keep = ~cell.isin(bad)
    K.log(f"static sources: {len(bad)} cells, {int((~keep).sum())} detections removed")
    return df[keep].copy()


def cluster(df):
    """Single-linkage grouping: detections within LINK_DIST_M and LINK_DAYS share an event."""
    xy = np.c_[df.x.values, df.y.values]
    t = (df.time - df.time.min()).dt.total_seconds().values / 86400
    pairs = cKDTree(xy).query_pairs(C.LINK_DIST_M, output_type="ndarray")
    pairs = pairs[np.abs(t[pairs[:, 0]] - t[pairs[:, 1]]) <= C.LINK_DAYS]
    parent = np.arange(len(df))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for a, b in pairs:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb
    return np.array([find(i) for i in range(len(df))])


def landcover_at(lon, lat):
    """ESA WorldCover class under each detection, read from the 80 m overviews."""
    out = np.zeros(len(lon), dtype=np.uint8)
    names = np.array([K.worldcover_tile_name(la, lo) for la, lo in zip(lat, lon)])
    for name in np.unique(names):
        cache = C.CACHE / "worldcover80" / f"{name}.npy"
        if not cache.exists():
            cache.parent.mkdir(parents=True, exist_ok=True)

            def read():
                with rasterio.open(K.worldcover_url(name), overview_level=2) as s:
                    return s.read(1), s.transform
            try:
                arr, tr = K.retry(read)
            except Exception as e:        # tile over open sea: no file
                K.log("no WorldCover tile", name, type(e).__name__)
                continue
            np.save(cache, arr)
            np.save(cache.with_suffix(".tr.npy"), np.array(tr)[:6])
        arr = np.load(cache)
        a, b, c, d, e, f = np.load(cache.with_suffix(".tr.npy"))
        m = names == name
        col = np.clip(((lon[m] - c) / a).astype(int), 0, arr.shape[1] - 1)
        row = np.clip(((lat[m] - f) / e).astype(int), 0, arr.shape[0] - 1)
        out[m] = arr[row, col]
    return out


def country_events(country, prefix):
    df = load_detections(country)
    K.log(f"{country}: {len(df)} detections {C.ARCHIVE_YEARS[0]}-{C.ARCHIVE_YEARS[-1]}")
    df = df[(df.type == 0) & (df.confidence != "l")]       # presumed vegetation fire, nominal or high confidence
    df = drop_static_sources(df)
    df = df[df.time.dt.year.isin(C.TARGET_YEARS)].copy()
    df["x"], df["y"] = K.TO_M.transform(df.longitude.values, df.latitude.values)
    df["cluster"] = cluster(df)
    df["date"] = df.time.dt.strftime("%Y-%m-%d")

    g = df.groupby("cluster")
    size, days = g.size(), g.date.nunique()
    least = C.MIN_DETECTIONS if country == C.TARGET else C.EXTRA_MIN_DETECTIONS
    keep = size.index[(size >= least) & (days >= C.MIN_BURN_DAYS)]
    df = df[df.cluster.isin(keep)].copy()
    K.log(f"{len(keep)} clusters with >= {least} detections on >= {C.MIN_BURN_DAYS} days")

    df["landcover"] = landcover_at(df.longitude.values, df.latitude.values)
    df["wildland"] = df.landcover.isin([10, 20, 30])
    share = df.groupby("cluster").wildland.mean()
    keep = share.index[share >= C.MIN_WILDLAND_SHARE]
    K.log(f"{len(keep)} of them burn mostly tree, shrub or grass cover")
    df = df[df.cluster.isin(keep)].copy()

    events, counter, ids = [], {}, {}
    for cl in df.groupby("cluster").time.min().sort_values().index:
        d = df[df.cluster == cl]
        year = int(d.time.min().year)
        counter[year] = counter.get(year, 0) + 1
        eid = f"{prefix}{year}_{counter[year]:03d}"
        ids[cl] = eid
        events.append({
            "id": eid, "country": country, "year": year,
            "start": d.time.min().strftime("%Y-%m-%dT%H:%M"), "end": d.time.max().strftime("%Y-%m-%dT%H:%M"),
            "burn_days": int(d.date.nunique()), "detections": int(len(d)),
            "lon": round(float(d.longitude.mean()), 4), "lat": round(float(d.latitude.mean()), 4),
            "frp_mw": round(float(d.frp.sum()), 1),
            "wildland_share": round(float(d.wildland.mean()), 2),
        })
    df["event"] = df.cluster.map(ids)
    cols = ["event", "longitude", "latitude", "x", "y", "time", "date", "sensor", "scan", "track",
            "frp", "confidence", "daynight", "landcover"]
    return events, df[cols]


def main():
    events, spots = [], []
    for country, prefix in C.COUNTRIES.items():
        ev, hs = country_events(country, prefix)
        events += ev
        spots.append(hs)
    pd.concat(spots).sort_values(["event", "time"]).to_csv(C.CACHE / "hotspots.csv", index=False)
    K.save_json(C.CACHE / "events.json", events, indent=1)
    ev = pd.DataFrame(events)
    K.log(f"{len(ev)} events, {int(ev.detections.sum())} detections")
    for country in C.COUNTRIES:
        print(country)
        print(ev[ev.country == country].groupby("year").agg(
            events=("id", "size"), detections=("detections", "sum"), burn_days=("burn_days", "sum")).T.to_string())


if __name__ == "__main__":
    main()
