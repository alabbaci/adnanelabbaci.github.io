"""A score written from a manifest: every landing is a grain, every event a tick, the switch a rising sweep
and a chord, the dive a wind, the proof a chime. No samples and no generated music: the sound is the film's
own clock made audible. The mix is then driven to a loudness target measured with ffmpeg's ebur128.

    from autoscore import score
    score("render_data/manifest.json", "audio/score.wav")      # prints the measured LUFS and peak

The three big builds carry their own score.py (wind shaped by real walls, fan hum from the rpm curve, and
so on). This one is the default for a new build: change the root note, then add what your build does.
"""
import json
import re
import subprocess
from pathlib import Path

import numpy as np

from synth import Mix

PENTA = (0, 2, 4, 7, 9, 12, 14, 16, 19, 21)


def hz(root, semis):
    return root * 2.0 ** (semis / 12.0)


def loudness(path):
    """(integrated LUFS, true peak dBFS) of a wav or mp4, measured by ffmpeg."""
    import imageio_ffmpeg
    err = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-hide_banner", "-i", str(path), "-af", "ebur128=peak=true", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    il = re.findall(r"I:\s+(-?[\d.]+) LUFS", err)
    pk = re.findall(r"Peak:\s+(-?[\d.]+) dBFS", err)
    return (float(il[-1]) if il else None), (float(pk[-1]) if pk else None)


def build(m, root=110.0, seed=3):
    """The mix before mastering. root is the note of the pad in Hz (110 = A2)."""
    dur = m["film"]["seconds"]
    acts = {a["key"]: a for a in m["acts"]}
    mx = Mix(dur, seed=seed)
    rng = np.random.default_rng(seed)
    lands = np.asarray(m["lands"], float)
    # landings: one grain each, pitched by the group the part belongs to; thinned above 4,000 so the mix stays clean
    if len(lands):
        keep = lands if len(lands) <= 4000 else lands[np.sort(rng.choice(len(lands), 4000, replace=False))]
        gi = np.zeros(len(keep), int)
        for k, g in enumerate(m["groups"]):
            gi[(keep >= g["t0"] - 1e-6) & (keep <= g["t1"] + 1e-6)] = k
        per = np.histogram(keep, bins=np.arange(0.0, dur + 0.25, 0.25))[0]
        dens = np.maximum(per[np.minimum((keep / 0.25).astype(int), len(per) - 1)], 1)
        amp = 0.5 / np.sqrt(dens) * rng.uniform(0.6, 1.0, len(keep))
        freq = np.array([hz(root * 4, PENTA[g % len(PENTA)]) for g in gi]) * rng.uniform(0.985, 1.015, len(keep))
        mx.grains(keep, amp, rng.uniform(-0.6, 0.6, len(keep)), freq, rng.uniform(0.018, 0.045, len(keep)), a2=0.35)
    # events: a soft tick, a fifth above the root
    for e in m["events"]:
        mx.tone(e["t"], hz(root * 4, 7), 0.07, 0.16, pan=float(rng.uniform(-0.3, 0.3)), partials=((1, 1.0), (2.01, 0.3)))
    # the switch: a sweep that rises into it, a thump and a chord that rings after it
    sw = m["switch"]["t"]
    mx.noise(sw - 0.7, 0.75, 500.0, 7000.0, 0.22, attack=0.6, release=0.05)
    mx.tone(sw, root / 2, 0.22, 0.55, glide=-0.3, attack=10)
    for semis, a in ((0, 0.3), (7, 0.22), (12, 0.2), (16, 0.14)):
        mx.tone(sw + 0.01, hz(root * 2, semis), 0.55, a, pan=float(rng.uniform(-0.4, 0.4)), partials=((1, 1.0), (2, 0.35), (3, 0.12)))
    # what runs after the switch: a low pad that stays to the end
    mx.pad(sw, dur, [hz(root, 0), hz(root, 7), hz(root * 2, 4)], 0.05, attack=1.0, release=0.6)
    # the dive: wind that swells while the camera is inside
    dv = acts["dive"]
    mx.noise(dv["t0"] - 0.2, dv["t1"] - dv["t0"] + 0.4, 180.0, 1600.0, 0.2, attack=0.9, release=0.7)
    mx.noise(dv["t0"], dv["t1"] - dv["t0"], 1500.0, 6000.0, 0.05, attack=1.2, release=0.8, pan=0.3)
    # the proof: three notes up
    pr = acts["proof"]
    for k, semis in enumerate((0, 7, 12)):
        mx.tone(pr["t0"] + 0.12 + 0.14 * k, hz(root * 4, semis), 0.4, 0.24, pan=-0.3 + 0.3 * k, partials=((1, 1.0), (2, 0.4), (3.01, 0.15)))
    # a bed under the whole film
    mx.pad(0.0, dur, [hz(root / 2, 0), hz(root, 7)], 0.035, attack=1.2, release=1.0)
    mx.reverb()
    return mx


def score(manifest, out, target=-14.0, peak_db=-1.0, root=110.0, seed=3):
    """Write the score and return (LUFS, peak). The drive is searched so the loudness lands on the target."""
    m = manifest if isinstance(manifest, dict) else json.loads(Path(manifest).read_text(encoding="utf-8"))
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    mx = build(m, root=root, seed=seed)
    peak = 10 ** (peak_db / 20.0) * 0.995
    lo, hi, drive = 0.3, 6.0, 1.25
    res = (None, None)
    for _ in range(9):
        mx.write(out, drive=drive, peak=peak)
        res = loudness(out)
        if res[0] is None or abs(res[0] - target) <= 0.2:
            break
        if res[0] < target:
            lo = drive
        else:
            hi = drive
        drive = (lo * hi) ** 0.5
    print(f"score {out}: {res[0]} LUFS, peak {res[1]} dBFS, drive {drive:.2f}, {len(m['lands']):,} landings, {len(m['events'])} events")
    return res
