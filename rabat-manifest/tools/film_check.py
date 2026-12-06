"""Check a finished mp4 from the file itself: frame count, duplicate frames, jumps at chunk seams,
dark and blown-out share, loudness. Optionally writes a contact sheet.

python -I -X utf8 film_check.py <file.mp4> [--sheet out.jpg] [--cols 6] [--rows 4] [--chunk 12]
"""
import re
import subprocess
import sys
from pathlib import Path

import imageio_ffmpeg
import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "kit"))
import fonts  # noqa: E402

FF = imageio_ffmpeg.get_ffmpeg_exe()


def opt(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def main():
    path = Path(sys.argv[1])
    err = subprocess.run([FF, "-hide_banner", "-i", str(path)], capture_output=True, text=True).stderr
    w, h = map(int, re.search(r"Video:.*?(\d{3,5})x(\d{3,5})", err).groups())
    fps = float(re.search(r"([\d.]+) fps", err).group(1))
    hh, mm, ss = re.search(r"Duration: (\d+):(\d+):([\d.]+)", err).groups()
    dur = int(hh) * 3600 + int(mm) * 60 + float(ss)
    print(f"{path.name}: {w}x{h} {fps:g} fps {dur:.2f} s {path.stat().st_size / 1e6:.1f} MB")
    sw, sh = 320, 180
    p = subprocess.Popen([FF, "-v", "error", "-i", str(path), "-vf", f"scale={sw}:{sh}:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         stdout=subprocess.PIPE)
    frames = []
    while True:
        buf = p.stdout.read(sw * sh * 3)
        if len(buf) < sw * sh * 3:
            break
        frames.append(np.frombuffer(buf, np.uint8).reshape(sh, sw, 3))
    p.wait()
    n = len(frames)
    F = np.stack(frames).astype(np.float32)
    luma = F.mean(3)
    diff = np.abs(luma[1:] - luma[:-1]).mean((1, 2))
    dup = [i + 1 for i in np.nonzero(diff < 0.02)[0]]
    chunk = int(opt("--chunk", "12"))
    seams = np.arange(chunk, n, chunk) - 1
    inner = np.setdiff1d(np.arange(1, n - 2), seams)
    ratio = []
    for s_ in seams:
        if 1 <= s_ < n - 2:
            nb = (diff[s_ - 1] + diff[s_ + 1]) / 2 + 1e-3
            ratio.append((diff[s_] / nb, int(s_ + 1)))
    ratio.sort(reverse=True)
    r_in = sorted(((diff[i] / ((diff[i - 1] + diff[i + 1]) / 2 + 1e-3)), int(i + 1)) for i in inner)[::-1]
    dark = float((luma < 16).mean())
    blown = float((F.min(3) > 250).mean())
    print(f"frames {n} (expected {round(dur * fps)}), duplicates {dup[:10]}")
    print("largest jump at chunk seams (ratio to neighbours, frame):", [(round(a, 2), b) for a, b in ratio[:4]])
    print("largest jump inside chunks:", [(round(a, 2), b) for a, b in r_in[:4]])
    print(f"dark share (<16) {dark * 100:.1f}%  blown share (>250) {blown * 100:.2f}%  mean luma {luma.mean():.1f}")
    per = [f"{int(i / fps)}s:{luma[i].mean():.0f}/{(luma[i] < 16).mean() * 100:.0f}%" for i in range(0, n, int(fps * 2))]
    print("luma / dark share every 2 s:", " ".join(per))
    a = subprocess.run([FF, "-hide_banner", "-i", str(path), "-af", "ebur128=peak=true", "-f", "null", "-"], capture_output=True, text=True).stderr
    il = re.findall(r"I:\s+(-?[\d.]+) LUFS", a)
    pk = re.findall(r"Peak:\s+(-?[\d.]+) dBFS", a)
    print("audio:", (il[-1] + " LUFS") if il else "none", ("peak " + pk[-1] + " dBFS") if pk else "")
    sheet = opt("--sheet")
    if sheet:
        cols, rows = int(opt("--cols", "6")), int(opt("--rows", "4"))
        k = cols * rows
        idx = np.linspace(0, n - 1, k).round().astype(int)
        tw = 480
        th = int(tw * h / w)
        pick = ",".join(f"eq(n\\,{i})" for i in idx)
        raw = subprocess.run([FF, "-v", "error", "-i", str(path), "-vf", f"select='{'+'.join(f'eq(n,{i})' for i in idx)}',scale={tw}:{th}:flags=lanczos",
                              "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout
        img = Image.new("RGB", (cols * tw, rows * th), (10, 10, 10))
        d = ImageDraw.Draw(img)
        font = fonts.font("mono_bold", 15)
        for j in range(min(k, len(raw) // (tw * th * 3))):
            tile = Image.frombytes("RGB", (tw, th), raw[j * tw * th * 3:(j + 1) * tw * th * 3])
            x, y = (j % cols) * tw, (j // cols) * th
            img.paste(tile, (x, y))
            d.rectangle((x, y, x + 58, y + 18), fill=(0, 0, 0))
            d.text((x + 3, y + 2), f"{idx[j] / fps:5.2f}", fill=(255, 230, 0), font=font)
        img.save(sheet, quality=88)
        print("sheet", sheet)


if __name__ == "__main__":
    main()
