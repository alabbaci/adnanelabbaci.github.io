"""Model, loss, baselines and metrics.

Written for this repository from the published description of DailyWildfireCAN
(arXiv:2611.14207): a U-Net with four encoder levels, trained with
0.5 x Focal (alpha 0.85, gamma 2) + 0.5 x Dice, compared against persistence,
dilation and an Alexandridis cellular automaton, scored with AUC-PR, precision
and recall.
"""
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F


# ------------------------------------------------------------------ U-Net ---
def conv_block(cin, cout):
    return nn.Sequential(
        nn.Conv2d(cin, cout, 3, padding=1), nn.BatchNorm2d(cout), nn.ReLU(inplace=True),
        nn.Conv2d(cout, cout, 3, padding=1), nn.BatchNorm2d(cout), nn.ReLU(inplace=True))


class UNet(nn.Module):
    """Encoder-decoder with skip connections; one logit per pixel."""

    def __init__(self, in_channels, hidden=(64, 128, 256, 512)):
        super().__init__()
        self.down = nn.ModuleList()
        c = in_channels
        for h in hidden:
            self.down.append(conv_block(c, h))
            c = h
        self.bottom = conv_block(hidden[-1], hidden[-1] * 2)
        self.up = nn.ModuleList()
        self.merge = nn.ModuleList()
        for h in reversed(hidden):
            self.up.append(nn.ConvTranspose2d(h * 2, h, 2, stride=2))
            self.merge.append(conv_block(h * 2, h))
        self.head = nn.Conv2d(hidden[0], 1, 1)

    def forward(self, x):
        skips = []
        for block in self.down:
            x = block(x)
            skips.append(x)
            x = F.max_pool2d(x, 2)
        x = self.bottom(x)
        for up, merge, skip in zip(self.up, self.merge, reversed(skips)):
            x = merge(torch.cat([skip, up(x)], dim=1))
        return self.head(x)


# ------------------------------------------------------------------- loss ---
class FocalDiceLoss(nn.Module):
    def __init__(self, alpha=0.85, gamma=2.0, focal_weight=0.5, dice_weight=0.5, smooth=1.0):
        super().__init__()
        self.alpha, self.gamma, self.fw, self.dw, self.smooth = alpha, gamma, focal_weight, dice_weight, smooth

    def forward(self, logits, target):
        target = target.type_as(logits)
        bce = F.binary_cross_entropy_with_logits(logits, target, reduction="none")
        pt = torch.exp(-bce)
        alpha_t = torch.where(target == 1, self.alpha, 1 - self.alpha)
        focal = (alpha_t * (1 - pt) ** self.gamma * bce).mean()
        p = torch.sigmoid(logits).reshape(-1)
        t = target.reshape(-1)
        dice = 1 - (2 * (p * t).sum() + self.smooth) / (p.sum() + t.sum() + self.smooth)
        return self.fw * focal + self.dw * dice


# -------------------------------------------------------------- baselines ---
def persistence(x, channels):
    """Tomorrow's growth = today's burned area (the reference's weakest baseline)."""
    return x[:, channels.index("fire_mask")]


def dilation(x, channels, kernel=3):
    """Tomorrow's growth = a ring of (kernel - 1) / 2 pixels around today's burned area."""
    m = x[:, channels.index("fire_mask")].unsqueeze(1)
    ring = F.relu(F.max_pool2d(m, kernel, stride=1, padding=kernel // 2) - m)
    return ring.squeeze(1)


def cellular_automaton(x, channels, stats, steps=1, p0=0.3, c1=0.045, c2=0.131, a_s=0.078):
    """Alexandridis et al. (2008) spread rule: wind and slope raise the chance that
    fire passes from a burning cell to each of its eight neighbours."""
    ch = lambda n: x[:, channels.index(n)]
    un = lambda n: ch(n) * stats[n]["std"] + stats[n]["mean"]
    ws, u, v, slope, ndvi = un("ws"), un("u10"), un("v10"), un("slope"), ch("ndvi")
    fire = (ch("fire_mask") > 0).float().unsqueeze(1)
    start = fire.clone()
    burnable = (ch("lc_water") + ch("lc_built") + ch("lc_bare") == 0).float().unsqueeze(1)
    wind_dir = torch.atan2(v, u)                 # direction the wind blows towards
    wsc = ws.clamp(0, 30)
    p_base = (p0 + 0.2 * ndvi).clamp(0.1, 0.8)
    p_slope = 1 + torch.exp(a_s * slope)
    ring = torch.ones(1, 1, 3, 3)
    ring[0, 0, 1, 1] = 0
    for _ in range(steps):
        cand = (fire == 0) & (burnable == 1) & (F.conv2d(fire, ring, padding=1) > 0)
        if not cand.any():
            break
        total = torch.zeros_like(fire)
        for dx, dy in [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]:
            ang = wind_dir - np.arctan2(dy, dx)
            p_wind = 1 + torch.exp(c1 * wsc) * torch.exp(wsc * c2 * (torch.cos(ang) - 1))
            # spread goes dx east and dy north: rows grow southwards, so shift rows by -dy
            total += torch.roll(fire, shifts=(-dy, dx), dims=(2, 3)) * (p_base * p_wind * p_slope).unsqueeze(1)
        fire = (fire + (total > 0.5).float() * cand.float()).clamp(0, 1)
    return (fire - start).squeeze(1)


# ---------------------------------------------------------------- metrics ---
class Scores:
    """Pixel metrics pooled over a split, on 200 thresholds as in the reference evaluator:
    AUC-PR (trapezoid), average precision, and precision, recall, F1 and IoU at 0.5.

    The trapezoid joins the points of the precision-recall curve with straight lines. For
    a rule that only outputs 0 or 1 the curve has a single point, and the line drawn to it
    from (recall 0, precision 1) adds area the rule never earned; average precision does not."""

    def __init__(self, bins=200):
        self.t = np.linspace(0, 1, bins)
        self.pos = np.zeros(bins)
        self.neg = np.zeros(bins)

    def update(self, prob, target):
        prob, target = np.asarray(prob).ravel(), np.asarray(target).ravel() > 0
        idx = np.clip(np.searchsorted(self.t, prob, side="right") - 1, 0, len(self.t) - 1)
        self.pos += np.bincount(idx[target], minlength=len(self.t))
        self.neg += np.bincount(idx[~target], minlength=len(self.t))

    def result(self):
        tp = np.cumsum(self.pos[::-1])[::-1]          # predicted positive at threshold t_k: prob >= t_k
        fp = np.cumsum(self.neg[::-1])[::-1]
        n_pos = self.pos.sum()
        with np.errstate(divide="ignore", invalid="ignore"):
            prec = np.where(tp + fp > 0, tp / (tp + fp), 1.0)
            rec = tp / n_pos if n_pos else np.zeros_like(tp)
        prec, rec = np.append(prec, 1.0), np.append(rec, 0.0)
        trapezoid = getattr(np, "trapezoid", None) or np.trapz
        aucpr = float(-trapezoid(prec, rec))             # the reference's area: straight lines between points
        ap = float(np.sum((rec[:-1] - rec[1:]) * prec[:-1]))   # average precision: steps, no interpolation
        k = int(np.searchsorted(self.t, 0.5, side="left"))     # first threshold above 0.5
        tp5, fp5 = tp[k], fp[k]
        fn5 = n_pos - tp5
        p = tp5 / (tp5 + fp5) if tp5 + fp5 else 0.0
        r = tp5 / n_pos if n_pos else 0.0
        return {"auc_pr": aucpr, "ap": ap, "precision": float(p), "recall": float(r),
                "f1": float(2 * p * r / (p + r)) if p + r else 0.0,
                "iou": float(tp5 / (tp5 + fp5 + fn5)) if tp5 + fp5 + fn5 else 0.0,
                "positive_share": float(n_pos / (n_pos + self.neg.sum())) if n_pos + self.neg.sum() else 0.0}
