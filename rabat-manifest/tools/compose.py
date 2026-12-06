"""Overlay a build's HUD on its rendered frames and encode the mp4 with its score.

python tools/compose.py <build folder> [--fps 30] [--frames frames] [--out name.mp4] [--crf 15]
python tools/compose.py <build folder> --sheet 0.5,4,8,11 [--sheet-name sheet.jpg]

The build provides hud.py with draw(im, v, fps) -> PIL image (RGB, 1920x1080) and, optionally,
audio/score.wav. Frames are <build>/frames/fNNNN.jpg or .png; smaller frames are scaled up to 1920x1080
before the HUD is drawn, so a draft render gets the same HUD as the final one.
--sheet writes a contact sheet of composed frames at the given seconds instead of encoding.
"""
import importlib.util
import subprocess
import sys
from pathlib import Path

import imageio_ffmpeg
import numpy as np
from PIL import Image

W, H = 1920, 1080


def opt(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def main():
    P = Path(sys.argv[1]).resolve()
    proj = P.name
    fps = int(opt("--fps", "30"))
    FR = P / opt("--frames", "frames")
    out = P / "out" / opt("--out", f"{proj}.mp4")
    out.parent.mkdir(exist_ok=True)
    spec = importlib.util.spec_from_file_location("hud", P / "hud.py")
    hud = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(hud)
    files = sorted(FR.glob("f*.jpg")) + sorted(FR.glob("f*.png"))
    idx = sorted({int(f.stem[1:]) for f in files})
    nv = int(opt("--n", str(max(idx) + 1 if idx else 0)))

    def load(v):
        for ext in ("jpg", "png"):
            f = FR / f"f{v:04d}.{ext}"
            if f.exists():
                im = Image.open(f).convert("RGB")
                return im if im.size == (W, H) else im.resize((W, H), Image.LANCZOS)
        return None

    sheet = opt("--sheet")
    if sheet:
        ts = [float(x) for x in sheet.split(",")]
        cols = int(opt("--cols", "4"))
        rows = (len(ts) + cols - 1) // cols
        tw, th = 640, 360
        sh = Image.new("RGB", (cols * tw, rows * th), (16, 16, 16))
        for k, t in enumerate(ts):
            v = min(int(round(t * fps)), nv - 1)
            im = load(v)
            if im is None:
                continue
            sh.paste(hud.draw(im, v, fps).resize((tw, th), Image.LANCZOS), ((k % cols) * tw, (k // cols) * th))
        dst = P / "checks" / opt("--sheet-name", "sheet.jpg")
        dst.parent.mkdir(exist_ok=True)
        sh.save(dst, quality=90)
        print("sheet", dst)
        return
    ff = imageio_ffmpeg.get_ffmpeg_exe()
    wav = P / "audio" / "score.wav"
    cmd = [ff, "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(fps), "-i", "-"]
    if wav.exists():
        cmd += ["-i", str(wav)]
    cmd += ["-vf", "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int",
            "-c:v", "libx264", "-preset", "slow", "-crf", opt("--crf", "15"), "-pix_fmt", "yuv420p", "-profile:v", "high",
            "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709", "-color_range", "tv",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart"]
    if wav.exists():
        cmd += ["-c:a", "aac", "-b:a", "256k", "-shortest"]
    cmd += [str(out)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
    missing, last = 0, None
    for v in range(nv):
        im = load(v)
        if im is None:
            missing += 1
            im = last if last is not None else Image.new("RGB", (W, H))
        last = im
        p.stdin.write(np.asarray(hud.draw(im, v, fps)).tobytes())
    p.stdin.close()
    p.wait()
    print("wrote", out, "frames", nv, "missing", missing, "MB", round(out.stat().st_size / 1e6, 1))


if __name__ == "__main__":
    main()
