"""A HUD drawn from a manifest and nothing else: the group checklist, the part counter, event captions
and the proof. Every number is looked up in the manifest at the frame's second, none is typed in.

    from hud import ManifestHUD
    H = ManifestHUD("render_data/manifest.json");  frame = H.draw(frame, v, fps)

The three big builds carry their own hud.py with extra readouts; this one is the default for a new build.
"""
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

import fonts

WHITE = (255, 255, 255)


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


class ManifestHUD:
    def __init__(self, manifest, accent=(64, 214, 232), ok=(86, 232, 150), warm=(255, 214, 150), verdict=None, footer=None):
        self.m = manifest if isinstance(manifest, dict) else json.loads(Path(manifest).read_text(encoding="utf-8"))
        m = self.m
        self.lands = np.asarray(m["lands"])
        self.acts = {a["key"]: a for a in m["acts"]}
        self.accent, self.ok, self.warm = accent, ok, warm
        self.verdict = verdict or m.get("verdict") or m["name"]
        self.footer = footer or f"ONE {m['input']['kind'].upper()} · {m['parts']:,} {m['unit'].upper()}"
        self.f_num, self.f_lab, self.f_row = fonts.font("ui", 54, "SemiBold"), fonts.font("ui", 17, "SemiBold"), fonts.font("ui", 21, "SemiBold")
        self.f_small, self.f_cap = fonts.font("ui", 15, "Regular"), fonts.font("ui", 34, "SemiBold")
        self.f_big, self.f_val = fonts.font("ui", 76, "Bold"), fonts.font("ui", 40, "SemiBold")

    def draw(self, im, v, fps):
        m = self.m
        t = v / fps
        ov = Image.new("RGBA", im.size, (0, 0, 0, 0))
        d = ImageDraw.Draw(ov)
        Wd, Hd = im.size
        a_in, a_pr, sw = self.acts["input"], self.acts["proof"], m["switch"]["t"]
        groups = m["groups"][:9]
        a_all = sstep(t, a_in["t1"] - 0.1, a_in["t1"] + 0.3) * (1.0 - sstep(t, a_pr["t0"] - 0.45, a_pr["t0"] - 0.05))
        if a_all > 0:
            A = int(255 * a_all)
            x0, y0 = 58, 50
            ph = 150 + 31 * len(groups)
            d.rounded_rectangle((x0 - 20, y0 - 16, x0 + 292, y0 + ph), 16, fill=(8, 10, 14, int(128 * a_all)))
            spaced(d, (x0, y0), m["input"]["kind"].upper(), self.f_lab, WHITE + (int(215 * a_all),), 1.5)
            y = y0 + 34
            for g in groups:
                done, active = t >= g["t1"], g["t0"] <= t < g["t1"]
                if done:
                    tick(d, x0 + 1, y + 3, 15, self.ok + (A,))
                    col = WHITE + (int(235 * a_all),)
                elif active:
                    pul = 0.6 + 0.4 * np.sin(t * 14.0)
                    d.rectangle((x0 + 2, y + 5, x0 + 14, y + 17), fill=self.accent + (int(255 * a_all * pul),))
                    col = self.accent + (A,)
                else:
                    d.rectangle((x0 + 2, y + 5, x0 + 14, y + 17), outline=WHITE + (int(90 * a_all),), width=2)
                    col = WHITE + (int(110 * a_all),)
                d.text((x0 + 30, y - 1), g["label"], font=self.f_row, fill=col)
                if active:
                    u = (t - g["t0"]) / max(g["t1"] - g["t0"], 1e-6)
                    d.rectangle((x0 + 150, y + 10, x0 + 262, y + 12), fill=WHITE + (int(50 * a_all),))
                    d.rectangle((x0 + 150, y + 10, x0 + 150 + int(112 * u), y + 12), fill=self.accent + (A,))
                y += 31
            y += 14
            d.line((x0, y, x0 + 262, y), fill=WHITE + (int(46 * a_all),), width=1)
            y += 14
            spaced(d, (x0, y), m["unit"].upper(), self.f_lab, WHITE + (int(215 * a_all),), 1.5)
            n = int(np.searchsorted(self.lands, t, side="right"))
            lit = sstep(t, sw, sw + 0.6)
            col = tuple(int(255 + (c - 255) * lit) for c in self.warm)
            num = f"{n:,}"
            d.text((x0 - 2, y + 22), num, font=self.f_num, fill=col + (A,))
            wn = d.textlength(num, font=self.f_num)
            d.text((x0 + wn + 12, y + 57), f"/ {m['parts']:,}", font=self.f_lab, fill=WHITE + (int(150 * a_all),))
        # captions: events that carry a "say" line
        for e in m["events"]:
            if not e.get("say"):
                continue
            ac = sstep(t, e["t"], e["t"] + 0.25) * (1.0 - sstep(t, e["t"] + 1.1, e["t"] + 1.5))
            if ac > 0:
                txt = e["say"].upper()
                tw = spaced_w(d, txt, self.f_cap, 5.0)
                x, y = (Wd - tw) / 2, Hd - 132
                spaced(d, (x + 2, y + 3), txt, self.f_cap, (0, 0, 0, int(170 * ac)), 5.0)
                spaced(d, (x, y), txt, self.f_cap, WHITE + (int(245 * ac),), 5.0)
        # the proof: the verdict and the numbers, one by one
        av = sstep(t, a_pr["t0"] + 0.05, a_pr["t0"] + 0.4)
        if av > 0:
            lines = m["proof"][:4]
            wv = d.textlength(self.verdict, font=self.f_big)
            cw = [max(d.textlength(s, font=self.f_val), 120) + 70 for s in lines]
            total = wv + 60 + sum(cw)
            x = (Wd - total) / 2
            y = Hd - 232
            d.rounded_rectangle((x - 40, y - 24, x + total + 10, y + 122), 20, fill=(8, 10, 14, int(150 * av)))
            d.text((x, y + 6), self.verdict, font=self.f_big, fill=self.ok + (int(255 * av),))
            x += wv + 60
            for k, s in enumerate(lines):
                ak = sstep(t, a_pr["t0"] + 0.3 + 0.2 * k, a_pr["t0"] + 0.55 + 0.2 * k)
                if ak > 0:
                    tick(d, x, y + 40, 22, self.ok + (int(255 * ak),), 4)
                    d.text((x + 34, y + 24), s, font=self.f_val, fill=WHITE + (int(255 * ak),))
                x += cw[k]
        left = m.get("credit") or f"{m['name']} · {m['scale']}"
        d.text((58, Hd - 46), left.upper(), font=self.f_small, fill=WHITE + (170,))
        wr = d.textlength(self.footer, font=self.f_small)
        d.text((Wd - 58 - wr, Hd - 46), self.footer, font=self.f_small, fill=WHITE + (170,))
        return Image.alpha_composite(im.convert("RGBA"), ov).convert("RGB")
