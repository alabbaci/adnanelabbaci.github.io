"""Small synthesis kit for the film scores: everything is generated from event times (no samples).

from synth import Mix;  m = Mix(24.0);  m.tone(...);  m.grains(...);  m.write(path)
"""
import math
import wave

import numpy as np
from numba import njit

SR = 48000


@njit(cache=True)
def _grains(buf, t0, amp, pan, freq, tau, f2, a2, seed):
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


def band_noise(dur, lo, hi, seed):
    n = max(int(dur * SR), 8)
    x = np.random.default_rng(seed).standard_normal(n)
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    X *= np.exp(-0.5 * ((np.log(np.maximum(f, 1.0)) - math.log(math.sqrt(lo * hi))) / (0.5 * math.log(hi / lo))) ** 2)
    y = np.fft.irfft(X, n)
    return y / (np.abs(y).max() + 1e-9)


def env(n, a, r):
    k = np.arange(n) / SR
    d = n / SR
    return np.clip(k / max(a, 1e-4), 0, 1) * np.clip((d - k) / max(r, 1e-4), 0, 1)


def sstep(x, a, b):
    u = np.clip((np.asarray(x, float) - a) / (b - a), 0.0, 1.0)
    return u * u * (3 - 2 * u)


class Mix:
    def __init__(self, dur, tail=0.6, seed=1):
        self.dur = dur
        self.ns = int((dur + tail) * SR)
        self.buf = np.zeros((2, self.ns))
        self.rng = np.random.default_rng(seed)
        self._seed = seed * 100

    def seed(self):
        self._seed += 1
        return self._seed

    def put(self, sig, t0, pan=0.0):
        s0 = int(t0 * SR)
        if s0 < 0:
            sig = sig[-s0:]
            s0 = 0
        e = min(self.ns, s0 + len(sig))
        if e <= s0:
            return
        self.buf[0, s0:e] += sig[:e - s0] * math.cos((pan + 1) * math.pi / 4)
        self.buf[1, s0:e] += sig[:e - s0] * math.sin((pan + 1) * math.pi / 4)

    def put_pan(self, sig, t0, pan_curve):
        s0 = int(t0 * SR)
        e = min(self.ns, s0 + len(sig))
        if e <= s0:
            return
        p = np.asarray(pan_curve)[:e - s0]
        self.buf[0, s0:e] += sig[:e - s0] * np.cos((p + 1) * np.pi / 4)
        self.buf[1, s0:e] += sig[:e - s0] * np.sin((p + 1) * np.pi / 4)

    def tone(self, t0, f, tau, a, pan=0.0, partials=((1, 1.0),), glide=0.0, attack=40):
        L = int(tau * 7 * SR)
        k = np.arange(L)
        fr = f * (1 + glide * k / L)
        ph = 2 * np.pi * np.cumsum(fr) / SR
        sig = sum(pa * np.sin(ph * m) for m, pa in partials) * np.exp(-k / (tau * SR)) * a * np.minimum(1, k / attack)
        self.put(sig, t0, pan)

    def noise(self, t0, dur, lo, hi, a, pan=0.0, attack=0.02, release=0.1):
        w = band_noise(dur, lo, hi, self.seed())
        self.put(w * env(len(w), attack, release) * a, t0, pan)

    def grains(self, t, amp, pan, freq, tau, f2=None, a2=0.5):
        t = np.asarray(t, np.float64)
        n = len(t)
        b = lambda x: np.broadcast_to(np.asarray(x, np.float64), (n,)).copy()
        f2 = b(freq) * 2.3 if f2 is None else b(f2)
        _grains(self.buf, t, b(amp), b(pan), b(freq), b(tau), f2, b(a2), self.seed())

    def pad(self, t0, t1, freqs, a, attack=0.9, release=0.8, detune=0.002):
        L = int((t1 - t0) * SR)
        k = np.arange(L) / SR
        sig = np.zeros(L)
        for j, f in enumerate(freqs):
            det = 1 + (j % 2 - 0.5) * detune
            sig += (np.sin(2 * np.pi * f * det * k + j) + 0.3 * np.sin(2 * np.pi * 2 * f * k + 2 * j)) / (1 + j * 0.22)
        sig *= (1 - np.exp(-k / attack)) * np.clip(((t1 - t0) - k) / release, 0, 1) * a
        s0 = int(t0 * SR)
        e = min(self.ns, s0 + L)
        self.buf[0, s0:e] += sig[:e - s0]
        self.buf[1, s0:e] += np.roll(sig, 300)[:e - s0]

    def reverb(self, decay=0.16, wet=0.085, length=0.7):
        ir_len = int(length * SR)
        kk = np.arange(ir_len)
        ir = np.random.default_rng(self.seed()).standard_normal(ir_len) * np.exp(-kk / (decay * SR)) * wet
        ir[0] = 1.0
        fft_n = 1 << int(math.ceil(math.log2(self.ns + ir_len)))
        IR = np.fft.rfft(ir, fft_n)
        for ch in range(2):
            self.buf[ch] = np.fft.irfft(np.fft.rfft(self.buf[ch], fft_n) * IR, fft_n)[:self.ns]

    def write(self, path, drive=1.25, peak=0.89):
        b = self.buf / (np.abs(self.buf).max() + 1e-12)
        b = np.tanh(b * drive) / np.tanh(drive)
        b *= peak / np.abs(b).max()
        out = b[:, :int(self.dur * SR)]
        out = out * np.clip((self.dur - np.arange(out.shape[1]) / SR) / 0.25, 0, 1)
        pcm = (np.clip(out.T, -1, 1) * 32767).astype(np.int16)
        with wave.open(str(path), "wb") as wf:
            wf.setnchannels(2)
            wf.setsampwidth(2)
            wf.setframerate(SR)
            wf.writeframes(pcm.tobytes())
        return float(np.sqrt((out ** 2).mean()))
