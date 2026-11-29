"""Step 6. Write the small files the web page reads.

  ../data/site.json     fires (with their day-of-burn grids), the test days with the
                        model's forecast, the benchmark table and the dataset counts
  ../data/img/*.jpg     Sentinel-2 true-colour crops behind each test day
  ../data/morocco.geojson  region outlines for the overview map
  ../model/unet.pt      weights of the best run of the main model, in half precision
"""
import json
import shutil
from datetime import date, timedelta

import numpy as np
import pandas as pd
import torch
from PIL import Image
from sklearn.metrics import average_precision_score

import common as K
import config as C
from model import Scores, UNet, cellular_automaton, dilation, persistence

ROOT = C.HERE.parent.parent
MODELS = [("maghreb", "U-Net, Moroccan + Algerian and Tunisian fires"),
          ("finetune", "U-Net, the same, then fine-tuned on Moroccan fires"),
          ("morocco", "U-Net, Moroccan fires only")]
TESTS = ["test_easy", "test_medium", "test_hard"]
COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]


def rle(a):
    """Run-length pairs [value, count, value, count, ...] of a flattened integer grid."""
    a = np.asarray(a).ravel()
    cut = np.flatnonzero(np.diff(a)) + 1
    starts = np.r_[0, cut]
    out = np.empty(2 * len(starts), dtype=int)
    out[0::2] = a[starts]
    out[1::2] = np.diff(np.r_[starts, len(a)])
    return out.tolist()


def place_names():
    p = json.loads((ROOT / "morocco4x" / "data" / "places.json").read_text())
    prov = {x["id"]: x["name"] for x in p["provinces"]}
    return [(c["name"], c["lon"], c["lat"], prov.get(c["province"], "")) for c in p["cities"]]


def describe(lon, lat, cities):
    """'12 km SE of Chefchaouen' from the nearest city of the Morocco 4X table."""
    k = np.cos(np.radians(lat))
    best = min(cities, key=lambda c: ((c[1] - lon) * k) ** 2 + (c[2] - lat) ** 2)
    dx, dy = (lon - best[1]) * k * 111.2, (lat - best[2]) * 111.2
    dist = float(np.hypot(dx, dy))
    if dist < 3:
        return f"at {best[0]}", best[0], best[3]
    return f"{dist:.0f} km {COMPASS[int(((np.degrees(np.arctan2(dx, dy)) + 22.5) % 360) // 45)]} of {best[0]}", best[0], best[3]


def true_colour(dyn, box):
    """Sentinel-2 red, green, blue of a tile crop as an 8-bit image."""
    y0, y1, x0, x1 = box
    rgb = np.stack([dyn[f"s2_{b}"][y0:y1, x0:x1].astype(np.float32) * 1e-4 for b in ("b04", "b03", "b02")], -1)
    rgb = np.clip(rgb / 0.28, 0, 1) ** 0.75
    return Image.fromarray((rgb * 255).astype(np.uint8))


def crop_box(mask, pad=14, least=72):
    yy, xx = np.nonzero(mask)
    cy, cx = (yy.min() + yy.max() + 1) / 2, (xx.min() + xx.max() + 1) / 2
    side = min(C.GRID, max(least, int(max(yy.max() - yy.min(), xx.max() - xx.min()) + 1 + 2 * pad)))
    y0 = int(np.clip(round(cy - side / 2), 0, C.GRID - side))
    x0 = int(np.clip(round(cx - side / 2), 0, C.GRID - side))
    return y0, y0 + side, x0, x0 + side


def scores(prob, y):
    pred = prob >= 0.5
    tp, fp, fn = int((pred & y).sum()), int((pred & ~y).sum()), int((~pred & y).sum())
    return {"precision": round(tp / (tp + fp), 3) if tp + fp else None,
            "recall": round(tp / (tp + fn), 3) if tp + fn else None,
            "iou": round(tp / (tp + fp + fn), 3) if tp + fp + fn else None}


def main():
    meta = K.load_json(C.SAMPLES / "meta.json")
    fires = K.load_json(C.CACHE / "fires.json")
    split_of = {f["id"]: f for f in meta["fires"]}
    cities = place_names()
    ch = meta["channels"]
    out_dir = C.SITE_DATA
    if (out_dir / "img").exists():
        shutil.rmtree(out_dir / "img")
    (out_dir / "img").mkdir(parents=True)

    # ---- fires ---------------------------------------------------------------
    site_fires = []
    for f in fires:
        if f["country"] != C.TARGET:
            continue
        dob = np.load(C.CACHE / "progression" / f"{f['id']}.npz")["dob"]
        yy, xx = np.nonzero(dob >= 0)
        y0, y1, x0, x1 = max(yy.min() - 2, 0), min(yy.max() + 3, dob.shape[0]), max(xx.min() - 2, 0), min(xx.max() + 3, dob.shape[1])
        d = dob[y0:y1, x0:x1]
        wx, wy = f["window"][0] + x0 * C.PIXEL, f["window"][1] - y0 * C.PIXEL
        where, city, province = describe(f["lon"], f["lat"], cities)
        days = sorted(int(k) for k in f["daily_ha"])
        sp = split_of.get(f["id"], {})
        site_fires.append({
            "id": f["id"], "where": where, "city": city, "province": province, "year": f["year"],
            "start": f["day0"], "days": days[-1] + 1, "area_ha": round(f["area_ha"]),
            "daily_ha": [round(f["daily_ha"].get(str(k), 0)) for k in range(days[-1] + 1)],
            "perimeter": f["perimeter"], "detections": f["detections"], "split": sp.get("split", "none"),
            "cluster": int(sp.get("cluster", -1)), "lon": f["lon"], "lat": f["lat"],
            "grid": {"w": int(d.shape[1]), "h": int(d.shape[0]), "x": wx, "y": wy, "rle": rle(d + 1)},
        })
    site_fires.sort(key=lambda f: -f["area_ha"])

    # ---- test days with forecasts -----------------------------------------------
    rows = {sp: [r for r in meta["samples"] if r["split"] == sp] for sp in TESTS}
    xs = {sp: torch.from_numpy(np.stack([np.load(C.SAMPLES / r["file"])["x"] for r in rows[sp]])) for sp in TESTS}

    def forecasts(run, seed):
        """Probability maps of one trained run on the three test sets, from its checkpoint."""
        ck = torch.load(run / f"seed{seed}" / "best.pt", map_location="cpu")
        net = UNet(len(ck["channels"]), ck["hidden"])
        net.load_state_dict(ck["state"])
        net.eval()
        with torch.no_grad():
            return {sp: np.concatenate([torch.sigmoid(net(xs[sp][k:k + 16]).squeeze(1)).numpy()
                                        for k in range(0, len(xs[sp]), 16)]) for sp in TESTS}

    preds, per_seed, finetune = {}, {}, None
    for name, _ in MODELS:
        run = C.RUNS / name
        seeds = sorted(int(p.name[4:]) for p in run.glob("seed*") if (p / "log.json").exists())
        if not seeds:
            continue
        if name == "finetune" and all(K.load_json(run / f"seed{s}" / "log.json")["best_epoch"] == 0 for s in seeds):
            finetune = {"runs": len(seeds), "improved": 0}      # every run kept its starting weights: same model as "maghreb"
            continue
        per_seed[name] = {s: forecasts(run, s) for s in seeds}
        preds[name] = {sp: np.mean([per_seed[name][s][sp] for s in seeds], axis=0) for sp in TESTS}
    # the model shown by default and whose weights are shipped: lowest validation loss, never a test score
    best_val = {n: float(np.mean([min(e["val_loss"] for e in K.load_json(C.RUNS / n / f"seed{k}" / "log.json")["epochs"])
                                  for k in per_seed[n]])) for n in preds}
    if "finetune" in best_val:           # fine-tuning keeps its starting weights when it does not beat them
        best_val["finetune"] = float(np.mean([torch.load(C.RUNS / "finetune" / f"seed{k}" / "best.pt", map_location="cpu")["val_loss"]
                                              for k in per_seed["finetune"]]))
    main_model = min(best_val, key=best_val.get)
    K.log("validation loss:", {n: round(v, 4) for n, v in best_val.items()}, "-> main model", main_model)
    site_days = []
    for sp in TESTS:
        for i, r in enumerate(rows[sp]):
            z = np.load(C.SAMPLES / r["file"])
            x, y = z["x"], z["y"] > 0
            burned = x[ch.index("fire_mask")] > 0
            prob = {n: p[sp][i] for n, p in preds.items()}
            box = crop_box(burned | y | (prob[main_model] >= 0.3))
            y0, y1, x0, x1 = box
            dyn = np.load(C.CACHE / "dynamic" / f"{r['tile']}_{r['date']}.npz")
            img = f"{r['tile']}_{r['date']}.jpg"
            true_colour(dyn, box).save(out_dir / "img" / img, quality=82)
            un = lambda k: float(dyn[k][y0:y1, x0:x1].mean())
            u, v = un("u10"), un("v10")
            col, row = K.parse_tile(r["tile"])
            lon, lat = K.TO_DEG.transform(col * C.TILE_M + (x0 + x1) / 2 * C.PIXEL, (row + 1) * C.TILE_M - (y0 + y1) / 2 * C.PIXEL)
            where, _, province = describe(lon, lat, cities)
            site_days.append({
                "id": f"{r['tile']}_{r['date']}", "split": sp, "date": r["date"],
                "next": (date.fromisoformat(r["date"]) + timedelta(days=1)).isoformat(),
                "fires": r["fires"], "where": where, "province": province, "img": img, "side": int(y1 - y0),
                "burned_ha": round(float(burned.sum()) * C.PIXEL ** 2 / 1e4), "growth_ha": round(float(y.sum()) * C.PIXEL ** 2 / 1e4),
                "weather": {"tmax": round(un("tmax"), 1), "rh": round(un("rh")), "ws": round(un("ws")),
                            "wind_to_deg": round(float(np.degrees(np.arctan2(u, v)) % 360))},
                "s2_age": r["s2_age"],
                "burned": rle(burned[y0:y1, x0:x1].astype(int)), "growth": rle(y[y0:y1, x0:x1].astype(int)),
                "prob": {n: rle(np.round(p[y0:y1, x0:x1] * 9).astype(int)) for n, p in prob.items()},
                "score": {n: scores(p, y) for n, p in prob.items()},
            })
    site_days.sort(key=lambda d: -d["growth_ha"])

    # ---- benchmark: every score computed here from the checkpoints -------------------
    KEYS = ("ap", "ap_day", "auc_pr", "precision", "recall", "f1", "iou")
    truth = {sp: np.stack([np.load(C.SAMPLES / r["file"])["y"] for r in rows[sp]]) for sp in TESTS}

    def score(prob, sp):
        """Pooled pixel scores of a test set, plus `ap_day`: average precision of each
        fire-day on its own, averaged over days, so that one large fire cannot decide it."""
        sc = Scores()
        sc.update(prob, truth[sp])
        out = sc.result()
        out["ap_day"] = float(np.mean([average_precision_score(t.ravel() > 0, p.ravel()) for p, t in zip(prob, truth[sp])]))
        return out

    bench, curves = [], {}
    for name, label in MODELS:
        if name not in per_seed:
            continue
        seeds = sorted(per_seed[name])
        logs = {s: K.load_json(C.RUNS / name / f"seed{s}" / "log.json") for s in seeds}
        ck = torch.load(C.RUNS / name / f"seed{seeds[0]}" / "best.pt", map_location="cpu")
        per = {sp: [score(per_seed[name][s][sp], sp) for s in seeds] for sp in TESTS}
        bench.append({"id": name, "label": label, "kind": "model", "seeds": len(seeds), "epochs": len(logs[seeds[0]]["epochs"]),
                      "best_epochs": [logs[s]["best_epoch"] for s in seeds], "hidden": ck["hidden"], "val_loss": round(best_val[name], 4),
                      "parameters": int(sum(v.numel() for k, v in ck["state"].items() if "num_batches" not in k and "running" not in k)),
                      "scores": {sp: {k: [round(float(np.mean([r[k] for r in per[sp]])), 4), round(float(np.std([r[k] for r in per[sp]])), 4)]
                                      for k in KEYS} for sp in TESTS}})
        curves[name] = [[[round(e["train_loss"], 4), round(e["val_loss"], 4)] for e in logs[s]["epochs"]] for s in seeds]
    rules = {"dilation": ("Dilation: a one-pixel ring around the fire", lambda x: dilation(x, ch)),
             "cellular_automaton": ("Cellular automaton: wind and slope rule", lambda x: cellular_automaton(x, ch, meta["stats"])),
             "persistence": ("Persistence: no growth", lambda x: persistence(x, ch))}
    for name, (label, fn) in rules.items():
        res = {sp: score(fn(xs[sp]).numpy(), sp) for sp in TESTS}
        bench.append({"id": name, "label": label, "kind": "baseline",
                      "scores": {sp: {k: [round(res[sp][k], 4), 0] for k in KEYS} for sp in TESTS}})

    # ---- dataset counts -----------------------------------------------------------
    s = pd.DataFrame(meta["samples"])
    allf = pd.DataFrame(fires)
    counts = {sp: {"samples": int((s.split == sp).sum()),
                   "fires": len({f for l in s[s.split == sp].fires for f in l}),
                   "growth_ha": round(float(s[s.split == sp].growth_px.sum()) * C.PIXEL ** 2 / 1e4)}
              for sp in ["train", "train_extra", "val"] + TESTS}
    ma = allf[allf.country == C.TARGET]
    summary = {
        "fires": int(len(ma)), "area_ha": round(float(ma.area_ha.sum())), "years": [C.TARGET_YEARS[0], C.TARGET_YEARS[-1]],
        "samples_morocco": int((s.country == C.TARGET).sum()), "samples_total": int(len(s)),
        "neighbour_fires": int((allf.country != C.TARGET).sum()), "neighbour_area_ha": round(float(allf[allf.country != C.TARGET].area_ha.sum())),
        "perimeter_s2": int((ma.perimeter == "sentinel2_dnbr").sum()),
        "by_year": [{"year": int(y), "fires": int(len(g)), "area_ha": round(float(g.area_ha.sum()))} for y, g in ma.groupby("year")],
        "holdout_years": C.HOLDOUT_YEARS, "pixel_m": C.PIXEL, "tile_km": C.TILE_M / 1000, "channels": ch,
        "positive_share": {sp: round(float(s[s.split == sp].growth_px.sum()) / max(1, (s.split == sp).sum() * C.GRID ** 2), 5) for sp in TESTS},
    }
    site = {"generated": date.today().isoformat(), "crs": C.CRS, "summary": summary, "counts": counts, "main_model": main_model,
            "finetune": finetune, "bench": bench, "curves": curves, "fires": site_fires, "days": site_days}
    (out_dir / "site.json").write_text(json.dumps(site, separators=(",", ":")))
    shutil.copy(ROOT / "energy" / "data" / "regions.geojson", out_dir / "morocco.geojson")

    # ---- weights of the run with the lowest validation loss ------------------------
    run = C.RUNS / main_model
    seed = min(per_seed[main_model], key=lambda k: torch.load(run / f"seed{k}" / "best.pt", map_location="cpu")["val_loss"])
    ck = torch.load(run / f"seed{seed}" / "best.pt", map_location="cpu")
    ck["state"] = {k: (v.half() if v.is_floating_point() else v) for k, v in ck["state"].items()}
    ck.update({"seed": seed, "trained_on": main_model, "pixel_m": C.PIXEL, "grid": C.GRID})
    model_dir = C.HERE.parent / "model"
    model_dir.mkdir(exist_ok=True)
    torch.save(ck, model_dir / "unet.pt")
    K.log(f"weights: {main_model} seed {seed}, epoch {ck['epoch']}, {(model_dir / 'unet.pt').stat().st_size / 1e6:.1f} MB")
    size = sum(p.stat().st_size for p in out_dir.rglob("*") if p.is_file()) / 1e6
    K.log(f"{len(site_fires)} fires, {len(site_days)} test days, {len(bench)} benchmark rows -> {out_dir} ({size:.1f} MB)")


if __name__ == "__main__":
    main()
