"""Render a build on this machine with Blender. Frames that already exist are skipped, so a stopped
render picks up where it left off.

python tools/render_local.py <build folder> --manifest                      write render_data/manifest.json, render nothing
python tools/render_local.py <build folder> --sched                         the big builds: write render_data/sched.json
python tools/render_local.py <build folder> --shots "film@0.4,film@6.4"     stills at these seconds into checks/shots
python tools/render_local.py <build folder> --frames 0-359 [--chunk 24]     the film's frames into <build>/frames
        [--extra "--samples 64 --pct 50 --gpu"] [--out frames] [--jobs 1]

--extra is passed to the build's scene.py (see its docstring). Blender is found from the BLENDER
environment variable, then the PATH, then the usual install folders.
The three big builds were filmed before the manifest format: they write a schedule (--sched) and
their own manifest.py turns it into the manifest. The starter writes its manifest directly.
"""
import glob
import os
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def opt(name, default=None, flag=False):
    if flag:
        return name in sys.argv
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def find_blender():
    c = os.environ.get("BLENDER")
    if c and Path(c).exists():
        return c
    w = shutil.which("blender")
    if w:
        return w
    for pat in ("C:/Program Files/Blender Foundation/Blender*/blender.exe", "C:/tools/blender*/blender.exe",
                "/Applications/Blender.app/Contents/MacOS/Blender", "/opt/blender*/blender", str(Path.home() / "blender*/blender")):
        hits = sorted(glob.glob(pat))
        if hits:
            return hits[-1]
    raise SystemExit("Blender not found. Install Blender 5.x or set BLENDER to the path of its executable.")


def frames_from(s):
    out = []
    for part in str(s).split(","):
        if "-" in part:
            a, b = part.split("-")
            out += list(range(int(a), int(b) + 1))
        elif part:
            out.append(int(part))
    return out


def main():
    if len(sys.argv) < 2 or sys.argv[1].startswith("--"):
        raise SystemExit(__doc__)
    build = Path(sys.argv[1]).resolve()
    data = build / "render_data"
    base = [find_blender(), "-b", "--factory-startup", "--python-exit-code", "1", "-P", str(data / "scene.py"), "--",
            "--data", str(data), "--kit", str(ROOT / "kit")]
    extra = (opt("--extra", "") or "").split()

    def run(args, quiet=True):
        p = subprocess.run(base + args + extra, capture_output=True, text=True)
        lines = [ln for ln in (p.stdout or "").splitlines() if ln.startswith(("FRAME", "SHOT", "DONE", "GPU", "manifest", "sched", "scene"))]
        if p.returncode != 0:
            print((p.stdout or "")[-3000:], (p.stderr or "")[-2000:])
            raise SystemExit(f"Blender failed with code {p.returncode}")
        return lines

    if opt("--manifest", flag=True):
        print("\n".join(run(["--out", str(build / "checks" / "x"), "--write-manifest"])))
        return
    if opt("--sched", flag=True):  # the three big builds: write sched.json, then run the build's own manifest.py
        print("\n".join(run(["--out", str(build / "checks" / "x"), "--write-sched", "--frames", "0", "--samples", "1", "--pct", "10", "--noblur"])))
        return
    shots = opt("--shots")
    if shots:
        out = build / "checks" / opt("--name", "shots")
        print("\n".join(run(["--out", str(out), "--shots", shots])))
        print("stills in", out, "| sheet: python tools/sheet.py", out, out.with_suffix(".jpg"))
        return
    out = build / opt("--out", "frames")
    out.mkdir(parents=True, exist_ok=True)
    todo = [f for f in frames_from(opt("--frames", "0")) if not (out / f"f{f:04d}.png").exists() and not (out / f"f{f:04d}.jpg").exists()]
    chunk = int(opt("--chunk", "24"))
    chunks, cur = [], []
    for f in todo:
        if cur and (f != cur[-1] + 1 or len(cur) >= chunk):
            chunks.append(cur)
            cur = []
        cur.append(f)
    if cur:
        chunks.append(cur)
    print(len(todo), "frames to render in", len(chunks), "chunks", flush=True)
    t0 = time.time()
    done = [0]

    def one(c):
        spec = f"{c[0]}-{c[-1]}" if len(c) > 1 else str(c[0])
        tail = run(["--out", str(out), "--frames", spec])
        done[0] += len(c)
        print(f"frames {spec}: {done[0]}/{len(todo)} after {time.time() - t0:.0f} s  {tail[-1] if tail else ''}", flush=True)

    with ThreadPoolExecutor(max_workers=int(opt("--jobs", "1"))) as ex:
        list(ex.map(one, chunks))
    print("done in", round(time.time() - t0), "s ->", out)


if __name__ == "__main__":
    main()
