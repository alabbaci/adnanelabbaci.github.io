"""Step 4. Splits, normalisation and the .npz samples.

Follows the DailyWildfireCAN sample format:

  x  [channels, 256, 256]  inputs for day d; the last two channels are the area
                           burned so far and the fire-day number of each burned pixel
  y  [256, 256]            1 where the fire grows on day d + 1

and its split design, applied to the Moroccan fires: they are grouped into
spatial clusters, two clusters and the latest years are held out, giving
Test-Easy (held-out years, seen regions), Test-Medium (seen years, held-out
regions) and Test-Hard (both), with a buffer of tiles between training and test
regions and a rotating validation cluster.

Fires from the neighbouring countries never enter validation or test. Those of
the seen years form a separate `train_extra` split that step 5 can add to the
Moroccan training set.

Output: .cache/samples/<split>/<tile>_<date>.npz and .cache/samples/meta.json
"""
import importlib
import shutil

import numpy as np
import pandas as pd
from skimage import morphology
from sklearn.cluster import AgglomerativeClustering

import common as K
import config as C

F3 = importlib.import_module("03_features")

LC = [f"lc_{n}" for n in C.LANDCOVER_CLASSES.values()]
BURN = [f"burn_{a}_{b}y" for a, b in C.PRIOR_BURN_BINS]
STATIC = ["dem", "slope", "aspect_sin", "aspect_cos", "closure"] + LC + ["human"] + BURN
CHANNELS = C.DYNAMIC + STATIC + ["fire_mask", "fire_day"]
ZSCORE = ["tmax", "rh", "ws", "prec", "u10", "v10", "dem", "slope"]
MINMAX = ["closure"]
SPLITS = ["train", "train_extra", "val", "test_easy", "test_medium", "test_hard"]


# ------------------------------------------------------------- splits -------
def split_fires(fires, burns):
    """Fire id -> split, plus the table used to decide it."""
    tiles = {}
    for key, lst in burns.items():
        col, row = K.parse_tile(key.split("|")[0])
        for fid, _ in lst:
            tiles.setdefault(fid, set()).add((col, row))
    allf = pd.DataFrame([{"id": f["id"], "country": f["country"], "year": f["year"], "area_ha": f["area_ha"],
                          "days": len(f["daily_ha"]),
                          "col": np.mean([c for c, _ in tiles[f["id"]]]), "row": np.mean([r for _, r in tiles[f["id"]]])}
                         for f in fires if f["id"] in tiles])
    extra = allf[allf.country != C.TARGET].copy()
    extra["split"] = np.where(extra.year.isin(C.HOLDOUT_YEARS), "unused", "train_extra")
    extra["cluster"] = -1
    df = allf[allf.country == C.TARGET].copy().reset_index(drop=True)

    # fires sharing a tile form one spatial group; groups are clustered into regions
    parent = {i: i for i in df.id}

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    owner = {}
    for fid in df.id:
        for t in tiles[fid]:
            if t in owner:
                parent[find(fid)] = find(owner[t])
            owner[t] = fid
    df["group"] = df.id.map(find)
    cent = df.groupby("group")[["col", "row"]].mean()
    cent["cluster"] = AgglomerativeClustering(n_clusters=C.N_CLUSTERS, linkage="complete").fit_predict(cent[["col", "row"]])
    df["cluster"] = df.group.map(cent.cluster)

    # two held-out regions: one west, one east, as different as possible in size and duration
    hold = df.year.isin(C.HOLDOUT_YEARS)
    seen = df[~hold]
    summ = seen.groupby("cluster").agg(fires=("id", "size"), days=("days", "mean"), size=("area_ha", "median"),
                                       geo=("col", "mean"))
    summ["holdout"] = df[hold].groupby("cluster").size().reindex(summ.index).fillna(0)
    elig = summ[(summ.fires >= C.MIN_CLUSTER_FIRES) & (summ.holdout >= 1)].copy()
    if len(elig) < 2:
        raise SystemExit(f"need two clusters with >= {C.MIN_CLUSTER_FIRES} fires and a held-out-year fire:\n{summ}")
    for k in ("days", "size", "geo"):
        elig["n_" + k] = (elig[k] - elig[k].min()) / (elig[k].max() - elig[k].min() + 1e-6)
    elig = elig.sort_values("geo")
    west, east = elig[elig.geo <= elig.geo.median()], elig[elig.geo > elig.geo.median()]
    if len(west) == 0 or len(east) == 0:
        west, east = elig.iloc[:len(elig) // 2], elig.iloc[len(elig) // 2:]
    best, pair = -1, None
    for wi, wr in west.iterrows():
        for ei, er in east.iterrows():
            score = abs(wr.n_geo - er.n_geo) * (1 + abs(wr.n_size - er.n_size)) * (1 + abs(wr.n_days - er.n_days))
            if score > best:
                best, pair = score, [int(wi), int(ei)]
    df["test_region"] = df.cluster.isin(pair)

    # buffer: training fires on tiles within BUFFER_TILES of any test-region tile are set aside
    test_tiles = np.array(sorted({t for fid in df[df.test_region].id for t in tiles[fid]}))
    def near_test(fid):
        ts = np.array(sorted(tiles[fid]))
        return bool((np.abs(ts[:, None, :] - test_tiles[None, :, :]).max(2).min() <= C.BUFFER_TILES))
    df["buffer"] = [(not tr) and near_test(fid) for fid, tr in zip(df.id, df.test_region)]

    df["split"] = "train"
    df.loc[hold & ~df.test_region, "split"] = "test_easy"
    df.loc[~hold & df.test_region, "split"] = "test_medium"
    df.loc[hold & df.test_region, "split"] = "test_hard"
    df.loc[~hold & ~df.test_region & df.buffer, "split"] = "buffer"
    pool = df[df.split == "train"]
    rota = dict(zip(sorted(pool.year.unique()), sorted(pool.cluster.unique())))   # one validation cluster per year
    val = [rota.get(y) == c for y, c in zip(pool.year, pool.cluster)]
    df.loc[pool.index[val], "split"] = "val"
    df = pd.concat([df, extra], ignore_index=True)
    return df, {"test_clusters": pair, "validation_rota": {int(k): int(v) for k, v in rota.items()},
                "clusters": summ.round(1).reset_index().to_dict("records")}


# ---------------------------------------------------------- assembling ------
def fire_layers(sample, fires, col, row):
    """Burned-so-far mask, fire-day grid and next-day growth for one sample."""
    cur = np.zeros((C.GRID, C.GRID), dtype=bool)
    fday = np.zeros((C.GRID, C.GRID), dtype=np.float32)
    for fid, d in sample["fires"]:
        g = F3.fire_in_tile(fires[fid], col, row)
        new = (g >= 0) & (g <= d) & ~cur
        fday[new] = (g[new] + 1) / 100.0
        cur |= new
    nxt = np.zeros_like(cur)
    for fid, d in sample["next_fires"]:
        nxt |= F3.fire_in_tile(fires[fid], col, row) == d
    y = nxt & ~cur
    try:                                           # close single-pixel gaps, as the reference loader intends
        y = morphology.remove_small_holes(y, max_size=1)
    except TypeError:                              # scikit-image < 0.26
        y = morphology.remove_small_holes(y, area_threshold=2)
    return cur, fday, y & ~cur


def raw_inputs(sample, fires):
    """Un-normalised channels in CHANNELS order."""
    tid, day = sample["tile"], sample["date"]
    col, row = K.parse_tile(tid)
    dyn = np.load(C.CACHE / "dynamic" / f"{tid}_{day}.npz")
    st = np.load(C.CACHE / "static" / f"{tid}.npz")
    x = np.zeros((len(CHANNELS), C.GRID, C.GRID), dtype=np.float32)
    put = lambda name, a: x.__setitem__(CHANNELS.index(name), a)
    for k in ["tmax", "rh", "ws", "prec", "u10", "v10"]:
        put(k, dyn[k])
    for k in ["ndvi", "evi"]:
        put(k, np.clip(np.nan_to_num(dyn[k], nan=0.0), -0.2, 1.0))
    for b in C.S2_BANDS:
        put(f"s2_{b.lower()}", dyn[f"s2_{b.lower()}"].astype(np.float32) * 1e-4)
    put("dem", st["dem"])
    put("slope", st["slope"])
    put("aspect_sin", np.sin(np.radians(st["aspect"])))
    put("aspect_cos", np.cos(np.radians(st["aspect"])))
    put("closure", st["closure"])
    for code, name in C.LANDCOVER_CLASSES.items():
        put(f"lc_{name}", st["landcover"] == code)
    put("human", np.log1p(100 * st["human"]))
    year = int(day[:4])
    past = st["burn_bits"] & np.uint32((1 << (year - 2001)) - 1)          # burns mapped before this year
    since = np.where(past > 0, year - (2001 + np.floor(np.log2(np.maximum(past, 1))).astype(int)), 0)
    for (a, b), name in zip(C.PRIOR_BURN_BINS, BURN):
        put(name, (since >= a) & (since <= b))
    cur, fday, y = fire_layers(sample, fires, col, row)
    put("fire_mask", cur)
    put("fire_day", fday)
    return x, y.astype(np.uint8), int(dyn["s2_age"]), float(dyn["s2_filled"])


def main():
    idx = K.load_json(C.CACHE / "index.json")
    fires = {f["id"]: f for f in K.load_json(C.CACHE / "fires.json")}
    table, split_info = split_fires(list(fires.values()), idx["burns"])
    split_of = dict(zip(table.id, table.split))
    print(table.groupby(["cluster", "split"]).size().unstack(fill_value=0).to_string())
    country = dict(zip(table.id, table.country))

    samples, dropped = [], 0
    for s in idx["samples"]:
        sp = {split_of[f] for f, _ in s["fires"] + s["next_fires"]}
        if len(sp) != 1:
            dropped += 1
            continue
        samples.append({**s, "split": sp.pop()})

    # normalisation statistics from the training split only
    acc = {k: [0.0, 0.0, 0, np.inf, -np.inf] for k in ZSCORE + MINMAX}
    for s in samples:
        if s["split"] != "train":
            continue
        x, _, _, _ = raw_inputs(s, fires)
        for k, a in acc.items():
            v = x[CHANNELS.index(k)].astype(np.float64)
            a[0] += v.sum(); a[1] += (v * v).sum(); a[2] += v.size
            a[3] = min(a[3], float(v.min())); a[4] = max(a[4], float(v.max()))
    stats = {k: {"mean": a[0] / a[2], "std": float(np.sqrt(max(a[1] / a[2] - (a[0] / a[2]) ** 2, 1e-12))),
                 "min": a[3], "max": a[4]} for k, a in acc.items()}

    if C.SAMPLES.exists():
        shutil.rmtree(C.SAMPLES)
    rows = []
    for s in samples:
        if s["split"] in ("buffer", "unused"):
            continue
        x, y, age, filled = raw_inputs(s, fires)
        for k in ZSCORE:
            i = CHANNELS.index(k)
            x[i] = (x[i] - stats[k]["mean"]) / stats[k]["std"]
        for k in MINMAX:
            i = CHANNELS.index(k)
            x[i] = (x[i] - stats[k]["min"]) / max(stats[k]["max"] - stats[k]["min"], 1e-6)
        out = C.SAMPLES / s["split"] / f"{s['tile']}_{s['date']}.npz"
        out.parent.mkdir(parents=True, exist_ok=True)
        col, row = K.parse_tile(s["tile"])
        lon, lat = K.TO_DEG.transform((col + 0.5) * C.TILE_M, (row + 0.5) * C.TILE_M)
        np.savez_compressed(out, x=x, y=y, delta_t=np.float32(age), coords=np.float32([lon, lat]))
        mask = x[CHANNELS.index("fire_mask")]
        rows.append({"file": f"{s['split']}/{out.name}", "split": s["split"], "tile": s["tile"], "date": s["date"],
                     "country": country[s["fires"][0][0]],
                     "fires": sorted({f for f, _ in s["fires"]}), "burned_px": int(mask.sum()), "growth_px": int(y.sum()),
                     "s2_age": age, "s2_filled": round(filled, 3), "lon": round(lon, 4), "lat": round(lat, 4)})

    meta = {"channels": CHANNELS, "stats": stats, "splits": split_info,
            "fires": table[["id", "country", "year", "cluster", "split"]].to_dict("records"), "samples": rows}
    K.save_json(C.SAMPLES / "meta.json", meta)
    df = pd.DataFrame(rows)
    K.log(f"{len(df)} samples written, {dropped} dropped (fires from two splits in one tile), "
          f"{sum(1 for s in samples if s['split'] == 'buffer')} in the buffer, "
          f"{sum(1 for s in samples if s['split'] == 'unused')} neighbour samples of the held-out years unused")
    summ = df.groupby("split").agg(samples=("file", "size"), fires=("fires", lambda c: len({f for l in c for f in l})),
                                   empty_labels=("growth_px", lambda c: int((c == 0).sum())),
                                   growth_px=("growth_px", "sum"), burned_px=("burned_px", "sum")).reindex(SPLITS)
    summ["positive_share_%"] = (100 * summ.growth_px / (summ.samples * C.GRID ** 2)).round(3)
    print(summ.to_string())
    print("held-out regions:", split_info["test_clusters"], "| held-out years:", C.HOLDOUT_YEARS)


if __name__ == "__main__":
    main()
