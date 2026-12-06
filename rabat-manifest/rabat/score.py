"""RABAT score (HOMETOWN's score of MANIFEST, re-tuned), synthesised from the film's own events (no samples, no generated music).

Every building that lands is a wooden tock, towers are thuds, the laser crackles while streets burn,
resin gurgles, the reveal wave is a rising shimmer with window pings, the flight is wind shaped by the
real building walls on the left and right of Avenue Mohamed V. python rabat/score.py -> audio/score.wav
"""
import json
import math
import wave
from pathlib import Path

import numpy as np
from numba import njit

HERE = Path(__file__).resolve().parent
RD = HERE / "render_data"
AU = HERE / "audio"
AU.mkdir(exist_ok=True)
SR = 48000
S = json.loads((RD / "sched.json").read_text(encoding="utf-8"))
DUR = S["frames"] / S["fps"]
NS = int((DUR + 0.6) * SR)
fl = np.load(RD / "flight.npz")
rng = np.random.default_rng(8)
buf = np.zeros((2, NS))


@njit(cache=True)
def grains(buf, t0, amp, pan, freq, tau, f2, a2, seed):
    n = buf.shape[1]
    np.random.seed(seed)
    for e in range(t0.shape[0]):
        s0 = int(t0[e] * SR)
        if s0 < 0 or s0 >= n:
            continue
        L = int(tau[e] * 7 * SR)
        gl = math.cos((pan[e] + 1) * math.pi / 4)
        gr = math.sin((pan[e] + 1) * math.pi / 4)
        w1 = 2 * math.pi * freq[e] / SR
        w2 = 2 * math.pi * f2[e] / SR
        ph = np.random.random() * 6.283
        for k in range(L):
            s = s0 + k
            if s >= n:
                break
            env = math.exp(-k / (tau[e] * SR)) * min(1.0, k / 20.0)
            v = amp[e] * env * (math.sin(ph + w1 * k) + a2[e] * math.sin(ph * 1.7 + w2 * k) * math.exp(-k / (tau[e] * 0.5 * SR)))
            buf[0, s] += v * gl
            buf[1, s] += v * gr


def put(sig, t0, pan=0.0):
    s0 = int(t0 * SR)
    e = min(NS, s0 + len(sig))
    if e <= s0:
        return
    buf[0, s0:e] += sig[:e - s0] * math.cos((pan + 1) * math.pi / 4)
    buf[1, s0:e] += sig[:e - s0] * math.sin((pan + 1) * math.pi / 4)


def tone(t0, f, tau, a, pan=0.0, partials=((1, 1.0),), glide=0.0):
    L = int(tau * 7 * SR)
    k = np.arange(L)
    fr = f * (1 + glide * k / L)
    ph = 2 * np.pi * np.cumsum(fr) / SR
    sig = sum(pa * np.sin(ph * m) for m, pa in partials) * np.exp(-k / (tau * SR)) * a * np.minimum(1, k / 40)
    put(sig, t0, pan)


def band_noise(dur, lo, hi, seed):
    n = int(dur * SR)
    x = np.random.default_rng(seed).standard_normal(n)
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    X *= np.exp(-0.5 * ((np.log(np.maximum(f, 1.0)) - math.log(math.sqrt(lo * hi))) / (0.5 * math.log(hi / lo))) ** 2)
    y = np.fft.irfft(X, n)
    return y / (np.abs(y).max() + 1e-9)


def env(n, a, r):
    k = np.arange(n) / SR
    d = n / SR
    return np.clip(k / a, 0, 1) * np.clip((d - k) / r, 0, 1)


def sstep(x, a, b):
    u = np.clip((x - a) / (b - a), 0.0, 1.0)
    return u * u * (3 - 2 * u)


# ---- 0: the tap on "Build my city", then the camera lifts
tone(0.62, 1900, 0.004, 0.6, -0.2, ((1, 1.0), (2.1, 0.4)))
tone(0.63, 420, 0.02, 0.35, -0.2)
w = band_noise(1.7, 180, 1400, 1) * env(int(1.7 * SR), 0.9, 0.7) * 0.2
put(w, 0.75)

# ---- streets burn: crackle whose density follows the burn, plus a thin hiss
b0, bd = S["burn"]
n = 2600
t = b0 + np.sort(rng.random(n)) ** 0.9 * (bd + 0.15)
grains(buf, t, rng.uniform(0.012, 0.05, n) * 2.2, np.linspace(-0.7, 0.6, n) + rng.normal(0, 0.15, n), rng.uniform(2400, 7000, n),
       rng.uniform(0.0008, 0.003, n), rng.uniform(900, 1800, n), np.full(n, 0.5), 3)
h = band_noise(bd + 0.4, 3500, 9500, 2) * env(int((bd + 0.4) * SR), 0.5, 0.5) * 0.09
put(h, b0)
tone(b0, 96, 0.9, 0.035, 0.0, ((1, 1.0), (2, 0.5), (3, 0.3)))

# ---- resin: low gurgle and a few bloops
r0, rd = S["resin"]
g = band_noise(rd + 0.3, 70, 420, 4)
k = np.arange(len(g)) / SR
g *= env(len(g), 0.4, 0.6) * (0.6 + 0.4 * np.sin(2 * np.pi * 3.1 * k + np.sin(2 * np.pi * 0.7 * k) * 2)) * 0.2
put(g, r0)
for i in range(11):
    tone(r0 + rng.uniform(0.1, rd), rng.uniform(300, 640), 0.035, 0.12, rng.uniform(-0.5, 0.5), glide=-0.45)

# ---- buildings: one tock each (all of them), towers thud
land = np.array(S["land"])
n = len(land)
u = (land - S["tb"][0]) / (S["tb"][1] - S["tb"][0])
size = rng.lognormal(0.0, 0.5, n)
freq = np.clip(1500 * size ** -0.45 * rng.uniform(0.8, 1.25, n), 380, 3200)
grains(buf, land, 0.02 * size ** 0.35 * rng.uniform(0.5, 1.2, n), np.clip(-0.75 + 1.5 * u + rng.normal(0, 0.25, n), -1, 1), freq,
       rng.uniform(0.004, 0.011, n), freq * rng.uniform(0.45, 0.6, n), np.full(n, 0.4), 5)
for tt, hgt in S["tall"]:
    a = float(np.clip(hgt / 110.0, 0.45, 1.6))  # here a tower starts at 40 m
    pan = float(np.clip(-0.75 + 1.5 * (tt - S["tb"][0]) / (S["tb"][1] - S["tb"][0]), -0.9, 0.9))
    tone(tt, 150 - 30 * min(a, 1.2), 0.09, 0.07 * a, pan, ((1, 1.0), (2.02, 0.5), (3.4, 0.3)))
    tone(tt, 900, 0.006, 0.12 * a, pan)
tl = S["last"]
tone(tl, 55, 0.4, 0.3, 0.3, ((1, 1.0), (2.0, 0.6), (4.0, 0.35)))
tone(tl, 98, 0.2, 0.3, 0.3)
tone(tl, 1500, 0.01, 0.2, 0.3, ((1, 1.0), (2.3, 0.5)))
# trees: a soft sprinkle
n = 1400
tt = S["tb"][1] - 2.1 + np.sort(rng.random(n)) * 2.0
grains(buf, tt, rng.uniform(0.006, 0.016, n), rng.uniform(-0.8, 0.8, n), rng.uniform(3800, 6800, n), rng.uniform(0.002, 0.005, n),
       rng.uniform(7000, 9000, n), np.full(n, 0.3), 6)

# ---- the wave: rising shimmer left to right, then the pad and window pings
w0, wd = S["tw"]
n1 = int((wd + 0.5) * SR)
sh = band_noise(wd + 0.5, 900, 7000, 7) * env(n1, 0.7, 0.5) * 0.2
sweep = np.linspace(-0.85, 0.85, n1)
s0 = int((w0 - 0.15) * SR)
buf[0, s0:s0 + n1] += sh * np.cos((sweep + 1) * np.pi / 4)
buf[1, s0:s0 + n1] += sh * np.sin((sweep + 1) * np.pi / 4)
tone(w0 - 0.1, 180, 0.8, 0.07, 0.0, ((1, 1.0), (1.5, 0.5), (2.0, 0.35)), glide=1.2)
c0 = w0 + 0.1
L = NS - int(c0 * SR)
k = np.arange(L) / SR
pad = np.zeros(L)
chord_a = [138.59, 207.65, 277.18, 349.23, 415.30, 523.25, 622.25, 698.46]  # D flat major 9
chord_b = [123.47, 185.00, 277.18, 369.99, 466.16, 554.37, 698.46, 830.61]  # B major-ish lift for the ending
xf = sstep(k, 21.6 - c0, 23.2 - c0)
for j, (fa, fb) in enumerate(zip(chord_a, chord_b)):
    det = 1 + (j % 2 - 0.5) * 0.002
    va = np.sin(2 * np.pi * fa * det * k + j) + 0.3 * np.sin(2 * np.pi * 2 * fa * k + 2 * j)
    vb = np.sin(2 * np.pi * fb * det * k + j) + 0.3 * np.sin(2 * np.pi * 2 * fb * k + 2 * j)
    pad += (va * (1 - xf) + vb * xf) / (1 + j * 0.22)
pad *= (1 - np.exp(-k / 0.9)) * np.clip((L / SR - k) / 0.8, 0, 1) * 0.02
buf[0, int(c0 * SR):] += pad
buf[1, int(c0 * SR):] += np.roll(pad, 300)
scale = [554.37, 622.25, 698.46, 830.61, 932.33, 1108.73, 1244.51, 1396.91, 1661.22]
for i in range(70):
    tt = w0 + 0.3 + rng.random() ** 0.7 * 3.2
    tone(tt, scale[rng.integers(len(scale))] * rng.choice([1, 2]), rng.uniform(0.12, 0.3), rng.uniform(0.03, 0.075),
         float(np.clip(-0.8 + 1.6 * (tt - w0) / 3.0 + rng.normal(0, 0.3), -1, 1)), ((1, 1.0), (2.76, 0.25)))

# ---- flight: wind shaped by the walls beside the avenue
f0, f1, s_a, s_b = S["fly"]
n1 = int((f1 - f0 + 2.4) * SR)
tt = f0 - 0.9 + np.arange(n1) / SR
s_at = s_a + (s_b - s_a) * np.clip((tt - f0) / (f1 - f0), 0, 1)
wl = np.interp(s_at, fl["s"], fl["wall_l"]) / 30.0
wr = np.interp(s_at, fl["s"], fl["wall_r"]) / 30.0
ker = np.ones(2400) / 2400
wl, wr = np.convolve(wl, ker, mode="same"), np.convolve(wr, ker, mode="same")
gate = sstep(tt, f0 - 0.9, f0) * (1 - sstep(tt, f1 + 0.2, f1 + 1.5))
wind = band_noise(n1 / SR, 140, 1100, 9)[:n1]
hiss = band_noise(n1 / SR, 900, 4200, 10)[:n1]
buf[0, int((f0 - 0.9) * SR):int((f0 - 0.9) * SR) + n1] += (wind * 0.1 + hiss * 0.12 * np.clip(wl, 0, 1.5)) * gate
buf[1, int((f0 - 0.9) * SR):int((f0 - 0.9) * SR) + n1] += (np.roll(wind, 900) * 0.1 + np.roll(hiss, 500) * 0.12 * np.clip(wr, 0, 1.5)) * gate
hum = np.sin(2 * np.pi * 55 * tt) * 0.5 + np.sin(2 * np.pi * 82.5 * tt + 1) * 0.3 + np.sin(2 * np.pi * 110 * tt + 2) * 0.2
buf[:, int((f0 - 0.9) * SR):int((f0 - 0.9) * SR) + n1] += hum * gate * 0.008
for i in range(7):
    th = rng.uniform(f0 + 0.3, f1 - 0.2)
    pan = rng.choice([-0.7, 0.7])
    tone(th, 392, 0.09, 0.012, pan, ((1, 1.0), (1.26, 0.9)))
# ---- the beacon: one clear note when the last shot opens
tone(22.9, 1108.73, 0.9, 0.12, -0.3, ((1, 1.0), (2.0, 0.3), (3.0, 0.1)))
tone(22.9, 554.37, 1.2, 0.05, -0.3)

# ---- room: short reverb, then level
ir_len = int(0.7 * SR)
kk = np.arange(ir_len)
ir = rng.standard_normal(ir_len) * np.exp(-kk / (0.16 * SR)) * 0.085
ir[0] = 1.0
fft_n = 1 << int(math.ceil(math.log2(NS + ir_len)))
IR = np.fft.rfft(ir, fft_n)
for ch in range(2):
    buf[ch] = np.fft.irfft(np.fft.rfft(buf[ch], fft_n) * IR, fft_n)[:NS]
# soft limiter so the tocks do not eat the headroom
peak = np.abs(buf).max()
buf /= peak
buf = np.tanh(buf * 1.25) / np.tanh(1.25)
buf *= 0.89 / np.abs(buf).max()
out = buf[:, :int(DUR * SR)]
fade = np.clip((DUR - np.arange(out.shape[1]) / SR) / 0.25, 0, 1)
out = out * fade
pcm = (np.clip(out.T, -1, 1) * 32767).astype(np.int16)
with wave.open(str(AU / "score.wav"), "wb") as wf:
    wf.setnchannels(2)
    wf.setsampwidth(2)
    wf.setframerate(SR)
    wf.writeframes(pcm.tobytes())
rms = float(np.sqrt((out ** 2).mean()))
print("score.wav", round(out.shape[1] / SR, 2), "s  rms dBFS", round(20 * math.log10(rms), 1), "buildings", len(land), "towers", len(S["tall"]))
