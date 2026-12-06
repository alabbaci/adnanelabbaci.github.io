"""RABAT: the map on the phone screen (the input of the film), drawn from the same rasters as the model.

Run after prep_a: python prep_phone.py -> render_data/phone_map.png
Map data (c) OpenStreetMap contributors, Overture Maps Foundation.
"""
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "kit"))
import fonts  # noqa: E402
WORK = HERE / "work"
RD = HERE / "render_data"
meta = json.loads((RD / "meta_a.json").read_text(encoding="utf-8"))
HX, HY, PX = meta["hx"], meta["hy"], meta["px"]
land = np.load(WORK / "land_mask.npy")
park = np.load(WORK / "park.npy")
sdf = np.load(WORK / "sdf_road.npy")
bmask = np.load(WORK / "bmask.npy")
H, W = land.shape

img = np.zeros((H, W, 3), np.uint8)
img[:] = (170, 211, 223)
img[land] = (242, 239, 233)
img[park > 0] = (200, 232, 178)
img[bmask > 0] = (222, 213, 204)
img[(sdf < 1.6) & land] = (206, 200, 192)
img[(sdf < 0.0) & land] = (255, 255, 255)
img[(sdf < -5.2) & land] = (253, 226, 147)

SW, SH = 1179, 2556
MPP = 1.45  # metres per screen pixel
pin = np.array(meta["pin"])
cx, cy = (pin[0] + HX) / PX, (HY - pin[1]) / PX
M = cv2.getRotationMatrix2D((cx, cy), -float(meta["rot_deg"]), PX / MPP)  # north up on the phone
M[0, 2] += SW * 0.5 - cx
M[1, 2] += SH * 0.40 - cy
scr = cv2.warpAffine(img, M, (SW, SH), flags=cv2.INTER_AREA, borderValue=(170, 211, 223))
scr = cv2.GaussianBlur(scr, (0, 0), 0.6)
im = Image.fromarray(scr).convert("RGBA")


def font(name, size):
    return fonts.font("sans_bold" if name == "seguisb.ttf" else "sans", size)


F_B = font("seguisb.ttf", 58)
F_R = font("segoeui.ttf", 44)
F_S = font("segoeui.ttf", 30)
F_T = font("seguisb.ttf", 40)
F_BTN = font("seguisb.ttf", 50)


def shadow(box, radius, blur=24, alpha=70, off=(0, 10)):
    sh = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(sh)
    d.rounded_rectangle((box[0] + off[0], box[1] + off[1], box[2] + off[0], box[3] + off[1]), radius, fill=(0, 0, 0, alpha))
    return sh.filter(ImageFilter.GaussianBlur(blur))


# status bar
d = ImageDraw.Draw(im)
d.text((92, 52), "9:41", font=F_T, fill=(20, 20, 22, 255))
for i, hgt in enumerate((14, 20, 26, 32)):
    d.rounded_rectangle((900 + i * 15, 92 - hgt, 910 + i * 15, 92), 3, fill=(20, 20, 22, 255))
d.rounded_rectangle((1010, 60, 1082, 94), 10, outline=(20, 20, 22, 255), width=4)
d.rounded_rectangle((1016, 66, 1066, 88), 5, fill=(20, 20, 22, 255))
# search pill
box = (58, 150, SW - 58, 286)
im = Image.alpha_composite(im, shadow(box, 68))
d = ImageDraw.Draw(im)
d.rounded_rectangle(box, 68, fill=(255, 255, 255, 255))
d.ellipse((104, 194, 150, 240), outline=(120, 124, 132, 255), width=7)
d.line((144, 236, 164, 256), fill=(120, 124, 132, 255), width=8)
d.text((196, 184), "Tour Hassan, Rabat", font=F_R, fill=(28, 30, 34, 255))
# pin
px_, py_ = SW * 0.5, SH * 0.40
sh = Image.new("RGBA", im.size, (0, 0, 0, 0))
ds = ImageDraw.Draw(sh)
ds.ellipse((px_ - 36, py_ - 10, px_ + 36, py_ + 14), fill=(0, 0, 0, 90))
im = Image.alpha_composite(im, sh.filter(ImageFilter.GaussianBlur(9)))
d = ImageDraw.Draw(im)
R_ = 62
d.polygon([(px_ - 46, py_ - 96), (px_ + 46, py_ - 96), (px_, py_)], fill=(226, 54, 44, 255))
d.ellipse((px_ - R_, py_ - 190, px_ + R_, py_ - 190 + 2 * R_), fill=(226, 54, 44, 255))
d.ellipse((px_ - 24, py_ - 152, px_ + 24, py_ - 104), fill=(255, 255, 255, 255))
# bottom sheet
box = (0, SH - 560, SW, SH + 80)
im = Image.alpha_composite(im, shadow(box, 70, blur=30, alpha=60, off=(0, -8)))
d = ImageDraw.Draw(im)
d.rounded_rectangle(box, 70, fill=(255, 255, 255, 255))
d.rounded_rectangle((SW / 2 - 60, SH - 536, SW / 2 + 60, SH - 524), 6, fill=(205, 207, 212, 255))
d.text((84, SH - 486), "Tour Hassan", font=F_B, fill=(22, 24, 28, 255))
d.text((84, SH - 402), "Quartier Hassan · Rabat · Maroc", font=F_S, fill=(110, 114, 122, 255))
btn = (72, SH - 320, SW - 72, SH - 176)
d.rounded_rectangle(btn, 72, fill=(24, 110, 255, 255))
tw = d.textlength("Build my city", font=F_BTN)
d.text(((SW - tw) / 2, SH - 286), "Build my city", font=F_BTN, fill=(255, 255, 255, 255))
d.rounded_rectangle((SW / 2 - 200, SH - 40, SW / 2 + 200, SH - 26), 7, fill=(22, 24, 28, 255))
# attribution on the map
att = "© OpenStreetMap contributors"
tw = d.textlength(att, font=F_S)
d.rounded_rectangle((SW - tw - 60, SH - 630, SW - 24, SH - 580), 12, fill=(255, 255, 255, 200))
d.text((SW - tw - 42, SH - 626), att, font=F_S, fill=(70, 74, 82, 255))
im.convert("RGB").save(RD / "phone_map.png")
im.convert("RGB").resize((SW // 3, SH // 3), Image.LANCZOS).save(WORK / "phone_map_small.jpg", quality=90)
print("phone map", im.size)
