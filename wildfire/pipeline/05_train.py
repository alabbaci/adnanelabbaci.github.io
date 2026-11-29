"""Step 5. Train the U-Net and score it with the baselines on the three test splits.

  python 05_train.py --name morocco              Moroccan fires only, three runs (seeds 1, 2, 3)
  python 05_train.py --name maghreb --extra      plus the Algerian and Tunisian training fires
  python 05_train.py --name finetune --init maghreb --epochs 15 --lr 1e-4
                                                 start from the pooled runs, continue on Moroccan fires
  python 05_train.py --hidden 64 128 256 512     the reference U-Net widths (slow without a GPU)

Hyper-parameters are those of DailyWildfireCAN (Appendix B): AdamW, learning rate
1e-3, weight decay 1e-4, batch size 16, 20 epochs, one epoch of linear warm-up then
cosine decay, 0.5 Focal + 0.5 Dice, checkpoint with the lowest validation loss.
A finished seed is not trained again, so runs can be added one at a time.

Output: .cache/runs/<name>/seed<k>/{best.pt, log.json, predictions.npz} and metrics.json
"""
import argparse
import time

import numpy as np
import torch
from torch.utils.data import DataLoader, Dataset

import common as K
import config as C
from model import FocalDiceLoss, Scores, UNet, cellular_automaton, dilation, persistence

TESTS = ["test_easy", "test_medium", "test_hard"]


def cpu_bf16():
    """True on CPUs with native bfloat16 (AMX or AVX-512 BF16): about three times faster training."""
    try:
        flags = open("/proc/cpuinfo").read()
    except OSError:
        return False
    return "amx_bf16" in flags or "avx512_bf16" in flags


class Samples(Dataset):
    """A split held in memory (the Moroccan dataset is a few hundred tiles)."""

    def __init__(self, meta, splits, augment=False):
        rows = [r for r in meta["samples"] if r["split"] in splits]
        self.files = [r["file"] for r in rows]
        self.x = torch.empty((len(rows), len(meta["channels"]), C.GRID, C.GRID), dtype=torch.float32)
        self.y = torch.empty((len(rows), C.GRID, C.GRID), dtype=torch.float32)
        for i, r in enumerate(rows):
            z = np.load(C.SAMPLES / r["file"])
            self.x[i], self.y[i] = torch.from_numpy(z["x"]), torch.from_numpy(z["y"].astype(np.float32))
        self.augment = augment
        ch = meta["channels"]
        self.i_u, self.i_v = ch.index("u10"), ch.index("v10")
        self.i_s, self.i_c = ch.index("aspect_sin"), ch.index("aspect_cos")

    def __len__(self):
        return len(self.files)

    def __getitem__(self, i):
        x, y = self.x[i], self.y[i]
        if self.augment:
            x = x.clone()
            if torch.rand(()) < 0.5:              # mirror east-west: eastward components change sign
                x, y = x.flip(-1), y.flip(-1)
                x[self.i_u] = -x[self.i_u]
                x[self.i_s] = -x[self.i_s]        # aspect_sin is the eastward part of the aspect
            if torch.rand(()) < 0.5:              # mirror north-south
                x, y = x.flip(-2), y.flip(-2)
                x[self.i_v] = -x[self.i_v]
                x[self.i_c] = -x[self.i_c]
        return x, y


def evaluate(predict, data, batch=16):
    """predict: batch of inputs -> probability map. Returns the pooled scores and the maps."""
    sc, maps = Scores(), []
    with torch.no_grad():
        for k in range(0, len(data), batch):
            p = predict(data.x[k:k + batch]).float().cpu().numpy()
            sc.update(p, data.y[k:k + batch].numpy())
            maps.append(p)
    return sc.result(), (np.concatenate(maps) if maps else np.zeros((0, C.GRID, C.GRID), np.float32))


def val_loss(net, loss_fn, data, device):
    tot, n = 0.0, 0
    with torch.no_grad():
        for k in range(0, len(data), C.BATCH_SIZE):
            tot += loss_fn(net(data.x[k:k + C.BATCH_SIZE].to(device)).squeeze(1), data.y[k:k + C.BATCH_SIZE].to(device)).item()
            n += 1
    return tot / max(n, 1)


def train_one(seed, meta, sets, hidden, epochs, augment, out, device, lr=C.LR, init=None):
    if (out / "log.json").exists() and (out / "predictions.npz").exists():
        K.log(f"seed {seed}: already trained, reusing {out}")
        return K.load_json(out / "log.json")["scores"]
    torch.manual_seed(seed)
    np.random.seed(seed)
    sets["train"].augment = augment
    loader = DataLoader(sets["train"], batch_size=C.BATCH_SIZE, shuffle=True, drop_last=False,
                        generator=torch.Generator().manual_seed(seed))
    start = torch.load(init / f"seed{seed}" / "best.pt", map_location=device) if init else None
    hidden = start["hidden"] if start else hidden
    net = UNet(len(meta["channels"]), hidden).to(device).to(memory_format=torch.channels_last)
    if start:
        net.load_state_dict(start["state"])
    loss_fn = FocalDiceLoss(C.FOCAL_ALPHA, C.FOCAL_GAMMA)
    opt = torch.optim.AdamW(net.parameters(), lr=lr, weight_decay=C.WEIGHT_DECAY)
    steps, warm = epochs * len(loader), max(1, min(1, epochs - 1) * len(loader))
    sched = torch.optim.lr_scheduler.SequentialLR(opt, [
        torch.optim.lr_scheduler.LinearLR(opt, start_factor=0.1, end_factor=1.0, total_iters=warm),
        torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, steps - warm))], milestones=[warm])
    best, log = float("inf"), []
    fast = device.type == "cpu" and cpu_bf16()
    out.mkdir(parents=True, exist_ok=True)

    def keep(ep, vl):
        torch.save({"state": net.state_dict(), "epoch": ep, "val_loss": vl, "hidden": list(hidden),
                    "channels": meta["channels"], "stats": meta["stats"]}, out / "best.pt")

    if start:                                    # the starting weights stay unless fine-tuning beats them
        net.eval()
        best = val_loss(net, loss_fn, sets["val"], device)
        keep(0, best)
        K.log(f"seed {seed} starts from {init.name} with val {best:.4f}")
    for ep in range(1, epochs + 1):
        net.train()
        t0, tot = time.time(), 0.0
        for x, y in loader:
            opt.zero_grad()
            x = x.to(device).contiguous(memory_format=torch.channels_last)
            with torch.autocast("cpu", dtype=torch.bfloat16, enabled=fast):
                logits = net(x)
            loss = loss_fn(logits.float().squeeze(1), y.to(device))
            loss.backward()
            opt.step()
            sched.step()
            tot += loss.item()
        net.eval()
        vl = val_loss(net, loss_fn, sets["val"], device)
        log.append({"epoch": ep, "train_loss": tot / len(loader), "val_loss": vl, "seconds": round(time.time() - t0, 1)})
        K.log(f"seed {seed} epoch {ep:2d}/{epochs} train {tot / len(loader):.4f} val {vl:.4f} ({time.time() - t0:.0f}s)")
        if vl < best:
            best = vl
            keep(ep, vl)
    ck = torch.load(out / "best.pt", map_location=device)
    net.load_state_dict(ck["state"])
    net.eval()
    res, preds = {}, {}
    for sp in TESTS + ["val"]:
        res[sp], p = evaluate(lambda x: torch.sigmoid(net(x.to(device)).squeeze(1)), sets[sp])
        preds[sp] = (p * 255).round().astype(np.uint8)
    np.savez_compressed(out / "predictions.npz", **preds)
    K.save_json(out / "log.json", {"seed": seed, "best_epoch": ck["epoch"], "epochs": log, "scores": res}, indent=1)
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", default="unet")
    ap.add_argument("--seeds", type=int, nargs="+", default=C.RUN_SEEDS)
    ap.add_argument("--hidden", type=int, nargs="+", default=C.HIDDEN)
    ap.add_argument("--epochs", type=int, default=C.EPOCHS)
    ap.add_argument("--extra", action="store_true", help="add the neighbouring countries' fires to the training set")
    ap.add_argument("--init", help="name of a finished run to start from, seed by seed (fine-tuning)")
    ap.add_argument("--lr", type=float, default=C.LR)
    ap.add_argument("--augment", action="store_true", help="random mirroring (not used in the reference)")
    a = ap.parse_args()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    meta = K.load_json(C.SAMPLES / "meta.json")
    sets = {sp: Samples(meta, [sp]) for sp in ["val"] + TESTS}
    sets["train"] = Samples(meta, ["train", "train_extra"] if a.extra else ["train"])
    K.log({sp: len(d) for sp, d in sets.items()}, "| channels", len(meta["channels"]), "| device", device)

    ch, st = meta["channels"], meta["stats"]
    base = {"persistence": lambda x: persistence(x, ch), "dilation": lambda x: dilation(x, ch),
            "cellular_automaton": lambda x: cellular_automaton(x, ch, st)}
    metrics = {"baselines": {n: {sp: evaluate(f, sets[sp])[0] for sp in TESTS} for n, f in base.items()}}
    for n, r in metrics["baselines"].items():
        K.log(n, {sp: round(v["auc_pr"], 4) for sp, v in r.items()})

    out = C.RUNS / a.name
    runs = {s: train_one(s, meta, sets, a.hidden, a.epochs, a.augment, out / f"seed{s}", device,
                         lr=a.lr, init=C.RUNS / a.init if a.init else None) for s in a.seeds}
    summary = {}
    for sp in TESTS + ["val"]:
        summary[sp] = {m: {"mean": float(np.mean([runs[s][sp][m] for s in a.seeds])),
                           "std": float(np.std([runs[s][sp][m] for s in a.seeds]))}
                       for m in ["auc_pr", "precision", "recall", "f1", "iou"]}
    metrics.update({"model": {"name": a.name, "hidden": a.hidden, "epochs": a.epochs, "augment": a.augment, "extra": a.extra, "init": a.init, "lr": a.lr,
                              "seeds": a.seeds, "parameters": sum(p.numel() for p in UNet(len(ch), a.hidden).parameters())},
                    "runs": {str(s): r for s, r in runs.items()}, "summary": summary,
                    "samples": {sp: len(d) for sp, d in sets.items()}})
    K.save_json(out / "metrics.json", metrics, indent=1)
    for sp in TESTS:
        K.log(sp, {m: f"{v['mean']:.3f}±{v['std']:.3f}" for m, v in summary[sp].items()})


if __name__ == "__main__":
    main()
