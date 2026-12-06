"""RABAT HUD: every number is read from the manifest, the schedule and the map data at the frame's second.

The counter panel is HOMETOWN's (buildings, streets, trees) with the two sources of the footprints shown
apart; the flight captions and the proof block follow the default HUD of the MANIFEST kit.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "kit"))
import fonts  # noqa: E402

RD = HERE / "render_data"
meta = json.loads((RD / "meta_a.json").read_text(encoding="utf-8"))
sched = json.loads((RD / "sched.json").read_text(encoding="utf-8"))
M = json.loads((RD / "manifest.json").read_text(encoding="utf-8"))
LAND, HAND, ML = np.array(M["lands"]), np.array(sched["land_hand"]), np.array(sched["land_ml"])
NB = int(M["parts"])
BURN0, BURN = sched["burn"]
TB0, TB1 = sched["tb"]
TW0, TWD = sched["tw"]
ACT = {a["key"]: a for a in M["acts"]}
PROOF0 = ACT["proof"]["t0"]
WHITE = (255, 255, 255)
OK = (86, 232, 150)
WARM = (255, 214, 150)

F_NUM = fonts.font("ui", 54, "SemiBold")
F_LAB = fonts.font("ui", 17, "SemiBold")
F_ROW = fonts.font("ui", 22, "SemiBold")
F_SMALL = fonts.font("ui", 15, "Regular")
F_CAP = fonts.font("ui", 34, "SemiBold")
F_BIG = fonts.font("ui", 76, "Bold")
F_VAL = fonts.font("ui", 40, "SemiBold")


def sstep(x, a, b):
    u = min(max((x - a) / (b - a), 0.0), 1.0)
    return u * u * (3 - 2 * u)


def spaced(d, xy, text, f, fill, gap=2.0):
    x, y = xy
    for ch in text:
        d.text((x, y), ch, font=f, fill=fill)
        x += d.textlength(ch, font=f) + gap
    return x


def spaced_w(d, text, f, gap=2.0):
    return sum(d.textlength(ch, font=f) + gap for ch in text) - gap


def tick(d, x, y, s, col, w=3):
    d.line([(x, y + s * 0.5), (x + s * 0.36, y + s * 0.86), (x + s, y + s * 0.1)], fill=col, width=w, joint="curve")


def draw(im, v, fps):
    t = v / fps
    ov = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    Wd, Hd = im.size
    a_all = sstep(t, 1.0, 1.5) * (1.0 - sstep(t, PROOF0 - 0.45, PROOF0 - 0.05))
    if a_all > 0:
        x0, y0 = 58, 50
        A = int(255 * a_all)
        dim = WHITE + (int(150 * a_all),)
        n = int(np.searchsorted(LAND, t, side="right"))
        night = sstep(t, TW0, TW0 + TWD)
        col = tuple(int(255 + (WARM[i] - 255) * night) for i in range(3))
        num = f"{n:,}"
        wn = d.textlength(num, font=F_NUM)
        tail = f"/ {NB:,}"
        w = max(wn + 14 + d.textlength(tail, font=F_LAB), 286)
        d.rounded_rectangle((x0 - 20, y0 - 16, x0 + w + 22, y0 + 246), 16, fill=(10, 12, 16, int(122 * a_all)))
        d.text((x0, y0), "BUILDINGS", font=F_LAB, fill=WHITE + (int(215 * a_all),))
        d.text((x0 - 2, y0 + 22), num, font=F_NUM, fill=col + (A,))
        d.text((x0 + wn + 12, y0 + 57), tail, font=F_LAB, fill=dim)
        rows = [("BY HAND", f"{int(np.searchsorted(HAND, t, side='right')):,}"),
                ("MACHINE", f"{int(np.searchsorted(ML, t, side='right')):,}"),
                ("STREETS", f"{meta['streets_km'] * sstep(t, BURN0, BURN0 + BURN):,.0f} km"),
                ("TREES", f"{int(meta['trees'] * sstep(t, TB1 - 2.1, TB1)):,}")]
        y = y0 + 98
        for k, (lab, val) in enumerate(rows):
            if k == 2:
                d.line((x0, y + 1, x0 + w, y + 1), fill=WHITE + (int(46 * a_all),), width=1)
                y += 10
            d.text((x0, y + 5), lab, font=F_LAB, fill=dim)
            d.text((x0 + 112, y), val, font=F_ROW, fill=WHITE + (A,))
            y += 34
    for e in M["events"]:  # captions: the events that carry a "say" line
        if not e.get("say"):
            continue
        ac = sstep(t, e["t"], e["t"] + 0.25) * (1.0 - sstep(t, e["t"] + 1.1, e["t"] + 1.5))
        if ac > 0:
            txt = e["say"].upper()
            tw = spaced_w(d, txt, F_CAP, 5.0)
            x, y = (Wd - tw) / 2, Hd - 132
            spaced(d, (x + 2, y + 3), txt, F_CAP, (0, 0, 0, int(170 * ac)), 5.0)
            spaced(d, (x, y), txt, F_CAP, WHITE + (int(245 * ac),), 5.0)
    av = sstep(t, PROOF0 + 0.05, PROOF0 + 0.4)
    if av > 0:  # the proof: the verdict and the numbers, one by one
        lines = M["proof"][:4]
        verdict = M.get("verdict", M["name"])
        wv = d.textlength(verdict, font=F_BIG)
        cw = [max(d.textlength(s, font=F_VAL), 120) + 70 for s in lines]
        total = wv + 60 + sum(cw)
        x = (Wd - total) / 2
        y = Hd - 232
        d.rounded_rectangle((x - 40, y - 24, x + total + 10, y + 122), 20, fill=(8, 10, 14, int(150 * av)))
        d.text((x, y + 6), verdict, font=F_BIG, fill=OK + (int(255 * av),))
        x += wv + 60
        for k, s in enumerate(lines):
            ak = sstep(t, PROOF0 + 0.3 + 0.2 * k, PROOF0 + 0.55 + 0.2 * k)
            if ak > 0:
                tick(d, x, y + 40, 22, OK + (int(255 * ak),), 4)
                d.text((x + 34, y + 24), s, font=F_VAL, fill=WHITE + (int(255 * ak),))
            x += cw[k]
    d.text((58, Hd - 46), M["credit"].upper(), font=F_SMALL, fill=WHITE + (170,))
    right = f"RABAT · 1 : {meta['scale']:,}"
    wr = d.textlength(right, font=F_SMALL)
    d.text((Wd - 58 - wr, Hd - 46), right, font=F_SMALL, fill=WHITE + (int(170 * sstep(t, 1.0, 1.5)),))
    return Image.alpha_composite(im.convert("RGBA"), ov).convert("RGB")
