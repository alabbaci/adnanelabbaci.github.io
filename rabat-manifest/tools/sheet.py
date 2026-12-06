"""Contact sheet of look-dev stills: python tools/sheet.py <dir> <out.jpg> [cols] [tile_width]"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "kit"))
import fonts  # noqa: E402

src = Path(sys.argv[1])
out = Path(sys.argv[2])
cols = int(sys.argv[3]) if len(sys.argv) > 3 else 3
tw = int(sys.argv[4]) if len(sys.argv) > 4 else 640
files = sorted(src.glob("shot_*.png"), key=lambda f: (float(f.stem.split("_")[-1]), f.stem))
if not files:
    files = sorted(src.glob("f*.png")) + sorted(src.glob("f*.jpg"))
ims = [Image.open(f).convert("RGB") for f in files]
th = int(tw * ims[0].size[1] / ims[0].size[0])
rows = (len(ims) + cols - 1) // cols
sh = Image.new("RGB", (cols * tw, rows * th), (12, 12, 12))
d = ImageDraw.Draw(sh)
font = fonts.font("mono_bold", 16)
for k, (f, im) in enumerate(zip(files, ims)):
    x, y = (k % cols) * tw, (k // cols) * th
    sh.paste(im.resize((tw, th), Image.LANCZOS), (x, y))
    lab = f.stem.replace("shot_", "")
    d.rectangle((x, y, x + 9 * len(lab) + 10, y + 20), fill=(0, 0, 0))
    d.text((x + 4, y + 2), lab, fill=(255, 230, 0), font=font)
sh.save(out, quality=88)
print("sheet", out, len(ims), "tiles")
