"""Draw the shape of one or more builds from their manifests: the five acts as a thin bar, the parts
landing per quarter second as columns, every event as a tick, and the result of the checks.
It needs no render, so it shows what a film will feel like before a frame exists.

python tools/manifest_card.py <build folder> [<build folder> ...] --out card.png [--title "..."]

Colours: the acts are one blue in five steps (an ordered sequence), the landings are orange, and a
failed check is red with a cross and a label. Text is never coloured.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "kit"))
import fonts  # noqa: E402
import manifest as MF  # noqa: E402

SURFACE, INK, INK2, MUTED, GRID, AXIS = "#fcfcfb", "#0b0b0b", "#52514e", "#898781", "#e1e0d9", "#c3c2b7"
ACT_RAMP = ["#86b6ef", "#5598e7", "#2a78d6", "#1c5cab", "#104281"]  # one hue, light to dark: input, build, switch, dive, proof
LAND, GOOD, CRIT = "#eb6834", "#0ca30c", "#d03b3b"
W, PAD, X0, XR = 1600, 56, 356, 262
ROW, BAR_H, COL_H = 236, 10, 84


def opt(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def draw_card(manifests, out, title=None, note=None):
    n = len(manifests)
    tmax = max(m["film"]["seconds"] for m in manifests)
    x1 = W - PAD - XR
    px = (x1 - X0) / tmax
    top = 236
    H = top + n * ROW + 92
    im = Image.new("RGB", (W, H), SURFACE)
    d = ImageDraw.Draw(im)
    f_title, f_sub = fonts.font("sans_bold", 46), fonts.font("sans", 26)
    f_name, f_txt, f_small = fonts.font("sans_bold", 30), fonts.font("sans", 24), fonts.font("sans", 21)
    d.text((PAD, 40), title or f"{n} builds, one shape", font=f_title, fill=INK)
    d.text((PAD, 104), note or "Seconds of film. Bar: the five acts. Columns: parts landing per quarter second, each row to its own peak.",
           font=f_sub, fill=INK2)
    # legend: the acts in order, then the two other marks
    x, y = PAD, 164
    for k, key in enumerate(MF.ACTS):
        d.rounded_rectangle((x, y + 9, x + 30, y + 21), 6, fill=ACT_RAMP[k])
        d.text((x + 40, y), key, font=f_txt, fill=INK2)
        x += 40 + d.textlength(key, font=f_txt) + 30
    x += 18
    for h in (10, 18, 13):
        d.rounded_rectangle((x, y + 24 - h, x + 7, y + 24), 2, fill=LAND)
        x += 10
    d.text((x + 8, y), "parts landing", font=f_txt, fill=INK2)
    x += 8 + d.textlength("parts landing", font=f_txt) + 30
    d.rectangle((x, y + 8, x + 2, y + 22), fill=INK2)
    d.text((x + 12, y), "something new", font=f_txt, fill=INK2)
    # grid and axis
    step = 4 if tmax > 16 else 2
    yb = top + n * ROW
    for s in range(0, int(tmax) + 1, step):
        gx = X0 + s * px
        d.line((gx, top - 8, gx, yb), fill=GRID, width=1)
        lab = f"{s} s" if s == 0 else str(s)
        d.text((gx - d.textlength(lab, font=f_small) / 2, yb + 12), lab, font=f_small, fill=MUTED)
    d.line((X0, yb, x1, yb), fill=AXIS, width=1)
    for r, m in enumerate(manifests):
        y0 = top + r * ROW
        st = MF.stats(m)
        rows = MF.check(m)
        fails = [row for row in rows if not row[0]]
        # the row's name and input
        d.text((PAD, y0 + 40), m["name"], font=f_name, fill=INK)
        d.text((PAD, y0 + 82), m["input"]["kind"], font=f_txt, fill=INK2)
        d.text((PAD, y0 + 114), f"{m['parts']:,} {m['unit']}", font=f_txt, fill=INK2)
        # the acts: a thin bar with a surface gap between the parts
        yb0 = y0 + 34
        for k, a in enumerate(m["acts"]):
            xa, xb = X0 + a["t0"] * px + 1, X0 + a["t1"] * px - 1
            if xb - xa >= 2:
                d.rounded_rectangle((xa, yb0, xb, yb0 + BAR_H), 4, fill=ACT_RAMP[k])
        sx = X0 + m["switch"]["t"] * px
        d.ellipse((sx - 8, yb0 + BAR_H / 2 - 8, sx + 8, yb0 + BAR_H / 2 + 8), fill=SURFACE)
        d.ellipse((sx - 6, yb0 + BAR_H / 2 - 6, sx + 6, yb0 + BAR_H / 2 + 6), fill=INK)
        lab = f"switch at {m['switch']['t']:g} s"
        d.text((sx - d.textlength(lab, font=f_small) / 2, yb0 - 30), lab, font=f_small, fill=INK2)
        # the landings: columns from one baseline, 2 px apart
        base = y0 + 90 + COL_H
        per = np.histogram(np.asarray(m["lands"]), bins=np.arange(0.0, m["film"]["seconds"] + 0.25, 0.25))[0]
        peak = max(int(per.max()), 1)
        cw = px * 0.25
        for i, c in enumerate(per):
            if c:
                hgt = max(COL_H * c / peak, 2)
                xc = X0 + i * cw
                d.rounded_rectangle((xc + 1, base - hgt, xc + cw - 1, base + 4), 3, fill=LAND)
        d.rectangle((X0, base, x1, base + 5), fill=SURFACE)  # square at the baseline
        d.line((X0, base, X0 + m["film"]["seconds"] * px, base), fill=AXIS, width=1)
        ip = int(np.argmax(per))
        lab = f"busiest second: {st['peak_per_s']:,}"  # the one direct label of the row, above its extreme
        lx = min(max(X0 + (ip + 0.5) * cw - d.textlength(lab, font=f_small) / 2, X0), x1 - d.textlength(lab, font=f_small))
        d.text((lx, base - COL_H - 30), lab, font=f_small, fill=INK2)
        # events: one tick each
        ye = base + 14
        for e in m["events"]:
            ex = X0 + e["t"] * px
            d.rectangle((ex - 1, ye, ex + 1, ye + 14), fill=INK2)
        if st["quiet_film"] > MF.RULES["quiet_film"]:
            qa, qb = X0 + st["quiet_film_at"] * px, X0 + (st["quiet_film_at"] + st["quiet_film"]) * px
            d.line((qa + 6, ye + 7, qb - 6, ye + 7), fill=CRIT, width=2)
            lab = f"{st['quiet_film']:.2f} s with nothing new"
            d.text(((qa + qb) / 2 - d.textlength(lab, font=f_small) / 2, ye + 18), lab, font=f_small, fill=INK)
        # the checks: an icon and a label, never colour alone
        xr = x1 + 34
        ok = not fails
        cx, cy = xr + 13, y0 + 60
        d.ellipse((cx - 13, cy - 13, cx + 13, cy + 13), fill=GOOD if ok else CRIT)
        if ok:
            d.line([(cx - 6, cy), (cx - 2, cy + 5), (cx + 6, cy - 5)], fill="#ffffff", width=3, joint="curve")
        else:
            d.line((cx - 5, cy - 5, cx + 5, cy + 5), fill="#ffffff", width=3)
            d.line((cx - 5, cy + 5, cx + 5, cy - 5), fill="#ffffff", width=3)
        d.text((xr + 36, y0 + 44), f"{len(rows) - len(fails)} of {len(rows)}", font=f_name, fill=INK)
        d.text((xr, y0 + 86), "checks pass", font=f_txt, fill=INK2)
        d.text((xr, y0 + 118), f"{st['events']} events", font=f_txt, fill=INK2)
    im.save(out)
    return im.size


def main():
    builds = [a for i, a in enumerate(sys.argv[1:], 1) if not a.startswith("--") and sys.argv[i - 1] not in ("--out", "--title", "--note")]
    if not builds:
        raise SystemExit(__doc__)
    ms = [MF.load(Path(b) / "render_data" / "manifest.json") for b in builds]
    out = opt("--out", "manifest_card.png")
    print("card", out, draw_card(ms, out, opt("--title"), opt("--note")))


if __name__ == "__main__":
    main()
