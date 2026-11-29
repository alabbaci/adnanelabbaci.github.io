"""Checks of the pieces that need no download. Run: python test_core.py"""
import importlib

import numpy as np
import torch
from sklearn.metrics import average_precision_score

import config as C
from model import FocalDiceLoss, Scores, UNet, cellular_automaton, dilation, persistence

F3 = importlib.import_module("03_features")
EXPORT = importlib.import_module("06_export_site")


def test_scores_match_sklearn():
    rng = np.random.default_rng(0)
    y = rng.random(20000) < 0.05
    p = np.clip(0.25 * y + rng.random(20000) * 0.8, 0, 1)
    sc = Scores()
    sc.update(p[:9000], y[:9000])          # two batches pool into one curve
    sc.update(p[9000:], y[9000:])
    r = sc.result()
    assert abs(r["ap"] - average_precision_score(y, p)) < 0.01
    pred = p >= 0.5
    assert abs(r["precision"] - (pred & y).sum() / pred.sum()) < 0.02
    assert abs(r["recall"] - (pred & y).sum() / y.sum()) < 0.02


def test_scores_binary_rule():
    """A 0/1 rule: average precision is recall x precision plus the chance tail; the trapezoid is larger."""
    y = np.zeros(1000, bool); y[:100] = True
    p = np.zeros(1000); p[50:150] = 1          # 50 hits, 50 misses
    r = Scores(); r.update(p, y); r = r.result()
    assert abs(r["precision"] - 0.5) < 1e-9 and abs(r["recall"] - 0.5) < 1e-9
    assert abs(r["ap"] - (0.5 * 0.5 + 0.5 * 0.1)) < 1e-6
    assert r["auc_pr"] > r["ap"] + 0.1


def test_perfect_and_empty():
    y = np.zeros(500, bool); y[:20] = True
    r = Scores(); r.update(y.astype(float), y)
    assert abs(r.result()["ap"] - 1) < 1e-9
    r = Scores(); r.update(np.zeros(500), y)
    assert r.result()["recall"] == 0 and r.result()["precision"] == 0


def test_fire_in_tile_alignment():
    """A fire window straddling two tiles lands on the right pixels of each."""
    col, row = 3, 7
    x0 = (col + 1) * C.TILE_M - 2 * C.PIXEL          # two pixels inside tile (3, 7), the rest in (4, 7)
    y1 = (row + 1) * C.TILE_M - 5 * C.PIXEL
    dob = np.arange(12, dtype=np.int16).reshape(3, 4)
    fire = {"id": "x", "window": [x0, y1, 4, 3]}
    left = F3.fire_in_tile(fire, col, row, dob)
    right = F3.fire_in_tile(fire, col + 1, row, dob)
    assert (left[5:8, -2:] == dob[:, :2]).all() and (left >= 0).sum() == 6
    assert (right[5:8, :2] == dob[:, 2:]).all() and (right >= 0).sum() == 6


def test_baselines():
    ch = ["ws", "u10", "v10", "slope", "ndvi", "lc_water", "lc_built", "lc_bare", "fire_mask"]
    x = torch.zeros(1, len(ch), 16, 16)
    x[0, ch.index("fire_mask"), 8, 8] = 1
    assert persistence(x, ch).sum() == 1
    ring = dilation(x, ch)
    assert ring.sum() == 8 and ring[0, 8, 8] == 0
    stats = {k: {"mean": 0.0, "std": 1.0} for k in ("ws", "u10", "v10", "slope")}
    grown = cellular_automaton(x, ch, stats)
    assert grown[0, 8, 8] == 0 and 0 < grown.sum() <= 8
    x[0, ch.index("lc_water")] = 1                      # nothing burns on water
    assert cellular_automaton(x, ch, stats).sum() == 0


def test_unet_and_loss():
    net = UNet(5, (8, 16, 32, 64))
    out = net(torch.randn(2, 5, 64, 64))
    assert out.shape == (2, 1, 64, 64)
    y = torch.zeros(2, 64, 64); y[:, 10:20, 10:20] = 1
    loss = FocalDiceLoss()
    good = loss(torch.where(y > 0, 8.0, -8.0), y)
    bad = loss(torch.where(y > 0, -8.0, 8.0), y)
    assert good < 0.01 < bad


def test_rle_round_trip():
    a = (np.random.default_rng(1).random((9, 11)) > 0.6).astype(int) * 3
    pairs = EXPORT.rle(a)
    back = np.concatenate([np.full(n, v) for v, n in zip(pairs[0::2], pairs[1::2])])
    assert (back == a.ravel()).all()


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
