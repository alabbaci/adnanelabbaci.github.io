"""RABAT: Rabat and Salé around the mouth of the Bouregreg as a 1:3500 table model that builds itself
(Blender 5.x, Cycles). HOMETOWN's scene from the MANIFEST skill, moved to another city: the pin is the Hassan
Tower, the tallest piece is the Mohammed VI Tower, the flight runs in over the ocean and up Avenue Mohamed V.

blender -b --factory-startup -P scene.py -- --data DIR --kit DIR --out DIR --frames 0-23
        [--fps 30] [--samples 128] [--pct 100] [--gpu] [--noblur] [--cam top|west] [--shots "film@2.0,film@11"]
        [--write-sched] [--camcheck]
Map data (c) OpenStreetMap contributors, Overture Maps Foundation, Microsoft.
"""
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
_argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
KIT = _argv[_argv.index("--kit") + 1] if "--kit" in _argv else os.path.join(HERE, "..", "..", "kit")
sys.path.insert(0, KIT)

import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

import b3  # noqa: E402
import geo  # noqa: E402
from b3 import S, arg, log  # noqa: E402

DATA = os.path.abspath(arg("--data", HERE))
OUT = os.path.abspath(arg("--out", os.path.join(HERE, "out")))
FPS = int(arg("--fps", "30"))
DUR = 24.0
NF = int(round(DUR * FPS))
SAMPLES = int(arg("--samples", "128"))
PCT = int(arg("--pct", "100"))
GPU = arg("--gpu", flag=True)
NOBLUR = arg("--noblur", flag=True)
CAMMODE = arg("--cam", "film")
ZX = float(arg("--zx", "1.0"))
TALL_M = 40.0  # set down slowly, from straight above: the Mohammed VI Tower, the Hassan Tower and four more

# ------------------------------------------------------------------ timeline (seconds)
T_BURN0, T_BURN = 1.15, 2.5
T_RES0, T_RES = 3.0, 2.3
TB0, TB1 = 4.3, 12.7
TW0, TWD = 13.55, 1.5
T_NIGHT0, T_NIGHT1 = 13.45, 15.6
T_FLY0, T_FLY1 = 16.25, 21.7
S_FLY0, S_FLY1 = 30.0, 1790.0

meta = json.load(open(os.path.join(DATA, "meta_a.json"), encoding="utf-8"))
SC = 1.0 / float(meta["scale"])
HX, HY = meta["hx"], meta["hy"]
PIN = np.array(meta["pin"]) * SC
MX, MY = HX * SC, HY * SC  # half sizes of the slab in model metres (0.63, 0.90)
DMAX = float(max(np.hypot(sx * MX - PIN[0], sy * MY - PIN[1]) for sx in (-1, 1) for sy in (-1, 1)))
RES = tuple(int(v) for v in arg("--res", "1920x1080").split("x"))

scene = b3.reset()
b3.setup(scene, FPS, NF, samples=SAMPLES, gpu=GPU, pct=PCT, blur=not NOBLUR, view="AgX", look="AgX - Medium High Contrast",
         exposure=float(arg("--exposure", "0.0")), noise=float(arg("--noise", "0.012")), clamp_indirect=6.0, res=RES)
U = b3.Uniforms(scene, NF, FPS)


def sstep(x, a, b):
    u = min(max((x - a) / (b - a), 0.0), 1.0)
    return u * u * (3 - 2 * u)


U.track("Night", lambda t: sstep(t, T_NIGHT0, T_NIGHT1))
U.track("WinGain", lambda t: 1.0 + 0.9 * sstep(t, 21.7, 23.3))
rng = np.random.default_rng(5)
city = np.load(os.path.join(DATA, "city.npz"))
aux = np.load(os.path.join(DATA, "cityaux.npz"))
log("loaded", {k: city[k].shape for k in ("b_V", "b_Q", "b_T", "l_V")})


def tri_quads(Q, T, off=0):
    lv = np.concatenate([Q.ravel(), T.ravel()]).astype(np.int32)
    ls = np.concatenate([np.arange(len(Q)) * 4, len(Q) * 4 + np.arange(len(T)) * 3]).astype(np.int32)
    lt = np.concatenate([np.full(len(Q), 4), np.full(len(T), 3)]).astype(np.int32)
    return lv, ls, lt


def model(V):
    V = np.asarray(V, np.float32).copy()
    V[:, :2] *= SC
    V[:, 2] *= SC * ZX
    return V


def sepc(nt, col):
    n = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(col.sock, n.inputs[0])
    return S(nt, n.outputs[0]), S(nt, n.outputs[1]), S(nt, n.outputs[2])


def scale_col(nt, col, k):
    return b3.vmath(nt, "SCALE", col, scale=k)


def add_col(nt, a, b):
    return b3.vmath(nt, "ADD", a, b)


# ------------------------------------------------------------------ schedule for the buildings
P_z0, P_z1, P_fid, P_col, P_rcol, P_bld, P_lm, P_cen = (city["p_" + k] for k in ("z0", "z1", "fid", "col", "rcol", "bld", "lm", "cen"))
P_ml = city["p_ml"]
NP = len(P_z0)
cen_m = P_cen * SC
dpin = np.hypot(cen_m[:, 0] - PIN[0], cen_m[:, 1] - PIN[1])
# buildings land together: one time per outline, tiers of a landmark stack bottom to top
bld = P_bld.copy()
bld[bld < 0] = P_bld.max() + 1 + np.arange((bld < 0).sum())
nb = int(bld.max()) + 1
b_d = np.zeros(nb)
b_n = np.zeros(nb)
np.add.at(b_d, bld, dpin)
np.add.at(b_n, bld, 1)
b_d /= np.maximum(b_n, 1)
b_h = np.zeros(nb)
np.maximum.at(b_h, bld, P_z1)
b_rnd = rng.random(nb)
dn = b_d / b_d.max()
b_T = TB0 + (0.80 * dn ** 0.9 + 0.20 * b_rnd) * (TB1 - TB0 - 0.9)
b_T += np.where(b_h > TALL_M, 0.3, 0.0)
tallest = int(np.argmax(b_h))
b_T[tallest] = TB1 - 0.3
P_T = (b_T[bld] + 0.16 * (P_z0 / np.maximum(b_h[bld], 1.0)) * np.where(b_h[bld] > 60, 1.0, 0.3)).astype(np.float32)
P_D = np.where(b_h[bld] > TALL_M, 0.55, 0.24 + 0.14 * rng.random(NP)).astype(np.float32)
P_rev = (TW0 + dpin / DMAX * TWD).astype(np.float32)
P_rnd = rng.random(NP).astype(np.float32)
tall = b_h[bld] > TALL_M
P_O = np.stack([rng.normal(0, 0.018, NP), 0.045 + rng.normal(0, 0.02, NP), 0.085 + 0.07 * rng.random(NP)], 1)
P_O[tall] = [0.0, 0.0, 0.26]
P_AX = rng.normal(0, 1, (NP, 3))
P_ANG = np.where(tall, 0.0, rng.normal(0, 1.1, NP))
P_C = np.c_[cen_m, P_z0 * SC * ZX].astype(np.float32)
roofgray = np.stack([0.16 + 0.22 * rng.random(NP)] * 3, 1) * np.array([1.0, 0.98, 0.95])
roofc = np.where((P_rcol[:, :1] >= 0), P_rcol, roofgray).astype(np.float32)
NB = int(meta["buildings"])
b_ml = np.zeros(nb, bool)
b_ml[bld[P_ml]] = True  # the outline came from machine detection, not from a hand-drawn map
if arg("--write-sched", flag=True):
    json.dump(dict(fps=FPS, frames=NF, buildings=NB, land=np.sort(b_T[:NB]).round(3).tolist(),
                   land_hand=np.sort(b_T[:NB][~b_ml[:NB]]).round(3).tolist(), land_ml=np.sort(b_T[:NB][b_ml[:NB]]).round(3).tolist(),
                   tb=[TB0, TB1], tw=[TW0, TWD], burn=[T_BURN0, T_BURN], night=[T_NIGHT0, T_NIGHT1], resin=[T_RES0, T_RES],
                   tall_m=TALL_M, tall=[[round(float(b_T[i]), 3), round(float(b_h[i]), 1)] for i in np.where(b_h[:NB] > TALL_M)[0]],
                   last=round(float(b_T[tallest]), 3), fly=[T_FLY0, T_FLY1, S_FLY0, S_FLY1], cars=int(arg("--cars", "1600"))),
              open(os.path.join(DATA, "sched.json"), "w"))
    log("sched written:", NB, "buildings,", int((b_h[:NB] > TALL_M).sum()), "over", TALL_M, "m, last lands at", round(float(b_T[tallest]), 2))

# ------------------------------------------------------------------ materials
G_A = b3.image(os.path.join(DATA, "ground_a.png"))
G_B = b3.image(os.path.join(DATA, "ground_b.png"))


def ground_uv(nt):
    x, y, z = b3.sep(nt, b3.geom(nt, "Position"))
    return b3.comb(nt, x / (2 * MX) + 0.5, y / (2 * MY) + 0.5, 0.0), x, y


def birch(nt, vec, tone=1.0):
    """Light plywood: long grain bands plus fine noise. Returns colour and a height for bump."""
    g1 = b3.wave(nt, b3.mapping(nt, vec, scale=(3.0, 26.0, 3.0)), scale=1.0, dist=6.0, detail=3.0, dscale=1.2)
    g2 = b3.noise(nt, b3.mapping(nt, vec, scale=(14.0, 160.0, 14.0)), scale=1.0, detail=4.0)
    f = g1 * 0.4 + g2 * 0.6
    col = b3.ramp(nt, f, [(0.2, (0.78 * tone, 0.63 * tone, 0.42 * tone)), (0.8, (0.62 * tone, 0.47 * tone, 0.29 * tone))])
    return col, f


WINK = float(arg("--win", "1.0"))


def mat_building():
    m, nt, out = b3.new_mat("Building")
    T = U.get(nt, "Time")
    night = U.get(nt, "Night")
    land = b3.attr(nt, "land")
    rev = b3.attr(nt, "rev")
    rnd = b3.attr(nt, "rnd")
    fam = b3.attr(nt, "fam")
    wuv = b3.attr(nt, "wuv", out="Vector")
    s, h, isroof = b3.sep(nt, wuv)
    col = b3.attr(nt, "col", out="Color")
    rcol = b3.attr(nt, "rcol", out="Color")
    rest = b3.attr(nt, "rest", out="Vector")
    k = T.smooth(rev - 0.06, rev + 0.14)  # 0 = bare wood block, 1 = finished
    # ---- wood block
    wcol, wf = birch(nt, b3.mapping(nt, rest, scale=(1.0, 0.09, 1.0)), 1.04)
    wcol = b3.mixc(nt, rnd * 0.5, wcol, (0.86, 0.74, 0.55))
    # ---- windows
    glass = fam.gt(4.5) * fam.lt(5.5)
    dark = fam.gt(5.5) * fam.lt(6.5)
    rampart = fam.gt(6.5)
    cs = s / b3.mixf(nt, glass, 3.3, 1.9)
    ch = h / b3.mixf(nt, glass, 3.3, 3.9)
    ci, cj = cs.floor(), ch.floor()
    fs, fh = cs.frac(), ch.frac()
    lo_s = b3.mixf(nt, glass, 0.24, 0.1)
    lo_h = b3.mixf(nt, glass, 0.28, 0.12)
    hi_h = b3.mixf(nt, glass, 0.82, 0.9)
    win = fs.gt(lo_s) * fs.lt(1.0 - lo_s) * fh.gt(lo_h) * fh.lt(hi_h) * (1.0 - isroof) * (1.0 - rampart)
    cell = b3.comb(nt, ci, cj, rnd * 97.0)
    r1 = b3.white(nt, cell)
    r2 = b3.white(nt, b3.comb(nt, cj, ci, rnd * 31.0 + 5.0))
    shop = h.lt(4.2)
    p_lit = b3.mixf(nt, shop, b3.mixf(nt, glass, 0.27, 0.4), 0.7)
    lit = r1.lt(p_lit)
    r3 = b3.white(nt, b3.comb(nt, ci + 13.0, cj + 7.0, rnd * 53.0))
    blind = fh.lt(0.3 + r3 * 0.75)  # blinds pulled down to a random height
    vary = (0.25 + r3 * r3 * 1.1) * b3.mixf(nt, blind, 0.25, 1.0)
    on = T.gt(rev + 0.25 + r2 * 1.1)
    wcolr = b3.ramp(nt, r2, [(0.0, (1.0, 0.56, 0.22)), (0.45, (1.0, 0.74, 0.42)), (0.75, (1.0, 0.9, 0.72)),
                             (0.9, (0.72, 0.86, 1.0)), (1.0, (0.45, 0.8, 1.0))])
    wstr = win * lit * on * vary * b3.mixf(nt, shop, b3.mixf(nt, glass, 2.6, 1.7), 3.6) * WINK * U.get(nt, "WinGain")
    # ---- finished surfaces
    grime = b3.noise(nt, b3.comb(nt, s * 0.08, h * 0.03, rnd * 9.0), scale=1.0, detail=2.0)
    wall = b3.mixc(nt, grime * 0.35, col, (0.05, 0.05, 0.055))
    wall = b3.mixc(nt, glass, wall, b3.mixc(nt, r1 * 0.4, col, (0.02, 0.035, 0.05)))
    glassc = b3.mixc(nt, r1 * 0.5, (0.012, 0.018, 0.026), (0.03, 0.045, 0.06))
    face = b3.mixc(nt, win, wall, glassc)
    rn = b3.noise(nt, b3.mapping(nt, rest, scale=(900.0, 900.0, 1.0)), scale=1.0, detail=3.0)
    roof = b3.mixc(nt, rn * 0.5, rcol, (0.06, 0.06, 0.065))
    fin = b3.mixc(nt, isroof, face, roof)
    base = b3.mixc(nt, k, wcol, fin)
    rough = b3.mixf(nt, k, 0.5, b3.mixf(nt, isroof, b3.mixf(nt, win, b3.mixf(nt, glass, 0.62, 0.22), 0.09), 0.8))
    metal = k * glass * (1.0 - win) * (1.0 - isroof) * 0.55 + k * dark * 0.3
    flash = T.pulse(land, 0.02, 0.3)
    front = T.pulse(rev - 0.03, 0.04, 0.18)
    em = add_col(nt, scale_col(nt, b3.rgb(nt, (1.0, 0.78, 0.4)), flash * 2.2), scale_col(nt, b3.rgb(nt, (0.35, 0.85, 1.0)), front * 0.85))
    em = add_col(nt, em, scale_col(nt, wcolr, wstr))
    flood = rampart * (1.0 - isroof) * T.smooth(rev + 0.3, rev + 1.2) * night  # the ramparts are floodlit after dark
    em = add_col(nt, em, scale_col(nt, b3.rgb(nt, (1.0, 0.5, 0.2)), flood * 0.55))
    nrm = b3.bump(nt, wf * (1.0 - k), strength=0.25, distance=0.00015)
    b3.pbr(nt, out, color=base, rough=rough, metal=metal, emit=em, emit_strength=1.0, normal=nrm, spec=0.5)
    return m


def mat_ground():
    m, nt, out = b3.new_mat("Ground")
    T = U.get(nt, "Time")
    night = U.get(nt, "Night")
    uv, x, y = ground_uv(nt)
    r, g, b = sepc(nt, b3.tex(nt, G_A, uv, interp="Cubic"))
    pitch, _, _ = sepc(nt, b3.tex(nt, G_B, uv, interp="Linear"))
    sdf = r * 64.0 - 16.0  # metres to the roadway edge, negative on the roadway
    park = b * 64.0 - 32.0
    tb = T_BURN0 + (g ** 0.8) * T_BURN
    burned = T.smooth(tb, tb + 0.05)
    dx, dy = x - float(PIN[0]), y - float(PIN[1])
    rev = TW0 + (dx * dx + dy * dy).sqrt() / DMAX * TWD
    k = T.smooth(rev - 0.06, rev + 0.14)
    pos = b3.geom(nt, "Position")
    # ---- engraved plywood
    wcol, wf = birch(nt, pos, 0.66)
    road = sdf.smooth(0.6, -0.4)  # 1 on the roadway
    halo = sdf.smooth(5.0, 0.0) * 0.45
    etch = (road + halo * (1.0 - road)) * burned
    inpark = park.smooth(0.6, -0.6)
    wood = b3.mixc(nt, inpark * burned * 0.5, wcol, (0.42, 0.44, 0.22))
    wood = b3.mixc(nt, etch, wood, (0.075, 0.042, 0.022))
    glow = T.pulse(tb, 0.015, 0.22) * road
    # ---- living ground
    an = b3.noise(nt, b3.mapping(nt, pos, scale=(4000.0, 4000.0, 1.0)), scale=1.0, detail=3.0)
    asph = b3.mixc(nt, an, (0.022, 0.023, 0.026), (0.045, 0.046, 0.05))
    side = sdf.smooth(4.6, 3.6)
    lot = b3.mixc(nt, an, (0.11, 0.105, 0.1), (0.2, 0.19, 0.175))
    walk = b3.mixc(nt, an * 0.6, (0.36, 0.355, 0.34), (0.5, 0.49, 0.47))
    gnd = b3.mixc(nt, side, lot, walk)
    gn = b3.noise(nt, b3.mapping(nt, pos, scale=(700.0, 700.0, 1.0)), scale=1.0, detail=4.0)
    grass = b3.ramp(nt, gn, [(0.25, (0.03, 0.085, 0.022)), (0.6, (0.07, 0.17, 0.04)), (0.85, (0.12, 0.22, 0.06))])
    grass = b3.mixc(nt, pitch, grass, (0.16, 0.26, 0.08))
    gnd = b3.mixc(nt, inpark, gnd, grass)
    gnd = b3.mixc(nt, road, gnd, asph)
    # centre line glints and lamps: voronoi cells along the kerb
    lamp_cell = b3.voronoi(nt, b3.mapping(nt, pos, scale=(1 / (28.0 * SC), 1 / (28.0 * SC), 1.0)), scale=1.0, out=0, dims="2D")
    lamp = lamp_cell.lt(0.11) * sdf.gt(0.3) * sdf.lt(3.4)
    lamp_on = T.gt(rev + 0.2 + an * 0.5) * lamp
    base = b3.mixc(nt, k, wood, gnd)
    rough = b3.mixf(nt, k, b3.mixf(nt, etch, 0.5, 0.9), b3.mixf(nt, road, b3.mixf(nt, inpark, 0.75, 0.95), b3.mixf(nt, night, 0.6, 0.34)))
    front = T.pulse(rev - 0.03, 0.04, 0.18)
    em = add_col(nt, scale_col(nt, b3.rgb(nt, (1.0, 0.33, 0.05)), glow * 4.5), scale_col(nt, b3.rgb(nt, (0.35, 0.85, 1.0)), front * 0.7))
    em = add_col(nt, em, scale_col(nt, b3.rgb(nt, (1.0, 0.72, 0.36)), lamp_on * 9.0))
    hgt = wf * 0.25 - etch * 1.0 * (1.0 - k)
    nrm = b3.bump(nt, hgt, strength=0.5, distance=0.0002)
    b3.pbr(nt, out, color=base, rough=rough, emit=em, emit_strength=1.0, normal=nrm)
    return m


def mat_water():
    m, nt, out = b3.new_mat("Resin")
    T = U.get(nt, "Time")
    night = U.get(nt, "Night")
    uv, x, y = ground_uv(nt)
    shore, g, _ = sepc(nt, b3.tex(nt, G_B, uv, interp="Cubic"))
    depth = (shore * 400.0 / 260.0).sat()
    tr = T_RES0 + g * T_RES
    poured = T.smooth(tr - 0.03, tr + 0.03)
    col = b3.ramp(nt, depth, [(0.0, (0.06, 0.3, 0.38)), (0.05, (0.035, 0.2, 0.32)), (0.3, (0.016, 0.105, 0.21)), (1.0, (0.008, 0.045, 0.11))])
    col = b3.mixc(nt, night * 0.75, col, (0.004, 0.012, 0.03))
    pos = b3.geom(nt, "Position")
    rip = b3.noise(nt, b3.mapping(nt, pos, scale=(1 / (38.0 * SC), 1 / (60.0 * SC), 1.0)), scale=1.0, detail=2.0, w=T * 0.55)
    rip2 = b3.noise(nt, b3.mapping(nt, pos, scale=(1 / (11.0 * SC), 1 / (16.0 * SC), 1.0)), scale=1.0, detail=1.0, w=T * 1.1 + 7.0)
    lip = T.pulse(tr - 0.06, 0.06, 0.1)
    nrm = b3.bump(nt, (rip * 0.7 + rip2 * 0.3) * night.smooth(0.0, 0.4) + lip * 3.0, strength=0.35, distance=0.00012)
    bs = b3.pbr(nt, None, color=col, rough=0.035, coat=1.0, coat_rough=0.02, normal=nrm, ior=1.45, spec=0.6)
    tr_node = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix = b3.mix_shader(nt, poured, tr_node.outputs[0], bs.outputs[0])
    nt.links.new(mix.sock, out.inputs["Surface"])
    return m


def mat_wood_plain(name, light, dark_, scale=(9.0, 140.0, 9.0), rough=0.5):
    m, nt, out = b3.new_mat(name)
    pos = b3.geom(nt, "Position")
    g1 = b3.wave(nt, b3.mapping(nt, pos, scale=scale), scale=1.0, dist=5.0, detail=3.0)
    g2 = b3.noise(nt, b3.mapping(nt, pos, scale=(60.0, 600.0, 60.0)), scale=1.0, detail=3.0)
    f = g1 * 0.6 + g2 * 0.4
    col = b3.ramp(nt, f, [(0.2, light), (0.85, dark_)])
    b3.pbr(nt, out, color=col, rough=rough, normal=b3.bump(nt, f, strength=0.2, distance=0.0002))
    return m


def mat_ply_edge():
    """Plywood edge: thin layers stacked along Z."""
    m, nt, out = b3.new_mat("PlyEdge")
    x, y, z = b3.sep(nt, b3.geom(nt, "Position"))
    lay = (z / 0.00042).frac().gt(0.5)
    col = b3.mixc(nt, lay, (0.72, 0.58, 0.38), (0.46, 0.33, 0.2))
    b3.pbr(nt, out, color=col, rough=0.6)
    return m


def mat_tree():
    m, nt, out = b3.new_mat("Tree")
    T = U.get(nt, "Time")
    night = U.get(nt, "Night")
    r = b3.attr(nt, "rnd", kind="INSTANCER")
    col = b3.ramp(nt, r, [(0.0, (0.02, 0.085, 0.018)), (0.5, (0.05, 0.15, 0.03)), (0.85, (0.1, 0.2, 0.04)), (1.0, (0.22, 0.2, 0.05))])
    b3.pbr(nt, out, color=col, rough=0.85, sss=0.1, sss_radius=(0.0004, 0.0006, 0.0002))
    return m


def mat_roofbits():
    m, nt, out = b3.new_mat("RoofBits")
    r = b3.attr(nt, "rnd", kind="INSTANCER")
    col = b3.ramp(nt, r, [(0.0, (0.1, 0.1, 0.105)), (0.5, (0.27, 0.27, 0.27)), (1.0, (0.5, 0.48, 0.45))])
    b3.pbr(nt, out, color=col, rough=0.7, metal=r * 0.4)
    return m


def mat_car():
    m, nt, out = b3.new_mat("Car")
    x, y, z = b3.sep(nt, b3.texco(nt, "Object"))
    r = b3.attr(nt, "rnd", kind="INSTANCER")
    vis = b3.attr(nt, "vis", kind="INSTANCER")
    head = x.gt(0.38)
    tail = x.lt(-0.38)
    body = b3.ramp(nt, r, [(0.0, (0.02, 0.02, 0.022)), (0.3, (0.5, 0.5, 0.52)), (0.55, (0.03, 0.16, 0.7)), (0.7, (0.3, 0.02, 0.02)), (1.0, (0.7, 0.72, 0.75))])
    em = add_col(nt, scale_col(nt, b3.rgb(nt, (1.0, 0.93, 0.78)), head * 22.0 * vis), scale_col(nt, b3.rgb(nt, (1.0, 0.03, 0.01)), tail * 11.0 * vis))
    b3.pbr(nt, out, color=body, rough=0.3, metal=0.5, emit=em, emit_strength=1.0)
    return m


M_BLD = mat_building()
M_GND = mat_ground()
M_WAT = mat_water()
M_EDGE = mat_ply_edge()
M_WALNUT = mat_wood_plain("Walnut", (0.17, 0.095, 0.05), (0.07, 0.035, 0.018), scale=(2.0, 18.0, 2.0), rough=0.38)
M_BED = b3.simple("RiverBed", (0.012, 0.03, 0.05), rough=0.55)
M_PIER = mat_wood_plain("Pier", (0.42, 0.33, 0.22), (0.26, 0.19, 0.12), scale=(300.0, 300.0, 9.0), rough=0.7)
M_DECK = b3.simple("Deck", (0.17, 0.17, 0.175), rough=0.6)
M_STONE = b3.simple("BridgeStone", (0.42, 0.37, 0.31), rough=0.8)
M_STEEL = b3.simple("BridgeSteel", (0.2, 0.25, 0.3), rough=0.45, metal=0.6)
M_CABLE = b3.simple("Cable", (0.05, 0.05, 0.055), rough=0.5, metal=0.7)

# ------------------------------------------------------------------ city mesh
bV = model(city["b_V"])
lv, ls, lt = tri_quads(city["b_Q"], city["b_T"])
vp = city["b_vp"]
A = dict(V=bV, loop_vert=lv, loop_start=ls, loop_total=lt)
BLD = b3.mesh_from("Buildings", A, [M_BLD])
me = BLD.data
b3.set_attr(me, "land", P_T[vp])
b3.set_attr(me, "rev", P_rev[vp])
b3.set_attr(me, "rnd", P_rnd[vp])
b3.set_attr(me, "fam", P_fid.astype(np.float32)[vp])
b3.set_attr(me, "wuv", city["b_wuv"])
b3.set_attr(me, "col", np.c_[P_col, np.ones(NP)].astype(np.float32)[vp])
b3.set_attr(me, "rcol", np.c_[roofc, np.ones(NP)].astype(np.float32)[vp])
b3.set_attr(me, "rest", bV)
SW = b3.Swarm(BLD, vp, P_C, P_T, P_D, P_O, P_AX, P_ANG, S0=0.7, K=3.0)
log("buildings", NP, "verts", len(bV))

lV = model(city["l_V"])
lV[:, 2] = city["l_V"][:, 2] / 15.0 * 0.003  # the land sheet is 3 mm of plywood
lq, lt3 = city["l_Q"], city["l_T"]
lv2, ls2, lt2 = tri_quads(lq, lt3)
mats = np.concatenate([np.ones(len(lq), np.int32), np.zeros(len(lt3), np.int32)])
LAND = b3.mesh_from("Land", dict(V=lV, loop_vert=lv2, loop_start=ls2, loop_total=lt2, mat=mats), [M_GND, M_EDGE])

acc = geo.MeshAcc()
acc.add(geo.plane(2 * MX, 2 * MY, z=-0.00055), mat=0)  # resin surface
acc.add(geo.plane(2 * MX, 2 * MY, z=-0.00285), mat=1)  # painted river bed, a hair above the base board
WAT = b3.mesh_from("Water", acc.arrays(), [M_WAT, M_BED])
# base board and walnut frame
acc = geo.MeshAcc()
acc.add(geo.box((2 * MX + 0.004, 2 * MY + 0.004, 0.018), c=(0, 0, -0.012)), mat=0)
fw, ft = 0.014, 0.024
for sx in (-1, 1):
    acc.add(geo.cbox((fw, 2 * MY + 2 * fw, ft), 0.0012, c=(sx * (MX + fw / 2), 0, -0.021 + ft / 2 + 0.0002)), mat=0)
for sy in (-1, 1):
    acc.add(geo.cbox((2 * MX, fw, ft), 0.0012, c=(0, sy * (MY + fw / 2), -0.021 + ft / 2 + 0.0002)), mat=0)
FRAME = b3.mesh_from("Frame", acc.arrays(), [M_WALNUT])
Z_TABLE = -0.0215

if "pr_V" in city.files:
    pV = model(city["pr_V"])
    low = city["pr_V"][:, 2] < 0
    pV[low, 2] = -0.003
    pV[~low, 2] = 0.00025
    a, b_, c = tri_quads(city["pr_Q"], city["pr_T"])
    b3.mesh_from("Piers", dict(V=pV, loop_vert=a, loop_start=b_, loop_total=c), [M_PIER])
dV = model(city["d_V"])
a, b_, c = tri_quads(city["d_Q"], city["d_T"])
DECK = b3.mesh_from("Decks", dict(V=dV, loop_vert=a, loop_start=b_, loop_total=c), [M_DECK])
# bridge towers and cables
tw = city["towers"]
acc = geo.MeshAcc()
for x, y, dx, dy, th, hw, kind, zd in tw:
    ang = math.atan2(dy, dx)
    for side in (-1, 1):
        leg = geo.cbox((9.0 * SC, 7.0 * SC, (th + 15) * SC * ZX), 0.6 * SC)
        Mx = geo.T(x * SC, y * SC, (th - 15) / 2 * SC * ZX) @ geo.R("z", ang) @ geo.T(0, side * (hw - 3) * SC, 0)
        acc.add(leg, M=Mx, mat=0 if kind == 0 else 1)
    for zz in ((zd + 22), th - 5):
        bar = geo.cbox((7.0 * SC, 2 * hw * SC, 6.0 * SC * ZX), 0.5 * SC)
        acc.add(bar, M=geo.T(x * SC, y * SC, zz * SC * ZX) @ geo.R("z", ang), mat=0 if kind == 0 else 1)
if "cab_xy" in city.files:
    pos0 = 0
    for n in city["cab_len"]:
        Pc = model(city["cab_xy"][pos0:pos0 + n])
        pos0 += n
        acc.add(geo.tube(Pc, 0.45 * SC, n=6), mat=2)
if acc.nv:
    b3.mesh_from("BridgeTowers", acc.arrays(), [M_STONE, M_STEEL, M_CABLE])

# ------------------------------------------------------------------ table, props
M_MAT = None


def mat_cutting_mat():
    m, nt, out = b3.new_mat("CuttingMat")
    x, y, z = b3.sep(nt, b3.geom(nt, "Position"))
    fine = ((x / 0.01).frac() - 0.5).abs().gt(0.47).max(((y / 0.01).frac() - 0.5).abs().gt(0.47))
    bold = ((x / 0.05).frac() - 0.5).abs().gt(0.488).max(((y / 0.05).frac() - 0.5).abs().gt(0.488))
    n = b3.noise(nt, b3.geom(nt, "Position"), scale=40.0, detail=3.0)
    col = b3.mixc(nt, n * 0.3, (0.016, 0.05, 0.043), (0.03, 0.075, 0.062))
    col = b3.mixc(nt, fine * 0.16 + bold * 0.28, col, (0.5, 0.62, 0.55))
    b3.pbr(nt, out, color=col, rough=b3.mixf(nt, n, 0.42, 0.6), spec=0.35)
    return m


M_MAT = mat_cutting_mat()
M_BENCH = b3.simple("Bench", (0.05, 0.045, 0.04), rough=0.6)
acc = geo.MeshAcc()
acc.add(geo.rbox(2.3, 3.0, 0.003, 0.03, z0=Z_TABLE - 0.003), mat=0)
acc.add(geo.plane(14.0, 14.0, z=Z_TABLE - 0.003), mat=1)
b3.mesh_from("Table", acc.arrays(), [M_MAT, M_BENCH])

# phone with the map on its screen (the "input")
PH = np.array([-(MX + 0.2), 0.52, Z_TABLE])
M_PHBODY = b3.simple("PhoneBody", (0.02, 0.02, 0.022), rough=0.25, metal=0.9)
M_PHGLASS = b3.simple("PhoneGlass", (0.004, 0.004, 0.005), rough=0.04, coat=1.0)


def mat_screen():
    m, nt, out = b3.new_mat("Screen")
    img = b3.image(os.path.join(DATA, "phone_map.png"), "sRGB")
    uvw = b3.texco(nt, "Object")
    x, y, z = b3.sep(nt, uvw)
    col = b3.tex(nt, img, b3.comb(nt, x / 0.0655 + 0.5, y / 0.1418 + 0.5, 0.0), ext="CLIP")
    night = U.get(nt, "Night")
    e = b3.emission(nt, col, 1.25 - night * 0.9)
    nt.links.new(e.sock, out.inputs["Surface"])
    return m


M_SCREEN = mat_screen()
acc = geo.MeshAcc()
acc.add(geo.rbox(0.0715, 0.1475, 0.0078, 0.0105, ch=0.0012, n=8), mat=0)
acc.add(geo.rbox(0.0685, 0.1445, 0.0003, 0.0092, n=8, z0=0.0078), mat=1)
PHONE = b3.mesh_from("Phone", acc.arrays(), [M_PHBODY, M_PHGLASS])
SCR = b3.obj_from_prim("PhoneScreen", geo.rbox(0.0655, 0.1418, 0.00012, 0.0082, n=8, z0=0.0081), M_SCREEN)
for o in (PHONE, SCR):
    o.matrix_world = Matrix.Translation(Vector(PH)) @ Matrix.Rotation(math.radians(-90 + 7), 4, "Z")

# ruler, pencil and a heap of spare blocks
M_RULER = b3.simple("Ruler", (0.62, 0.63, 0.65), rough=0.28, metal=1.0)
M_PENCIL = b3.simple("Pencil", (0.75, 0.52, 0.05), rough=0.4)
M_GRAPH = b3.simple("Graphite", (0.03, 0.03, 0.035), rough=0.4, metal=0.3)
M_BLOCK = mat_wood_plain("SpareBlock", (0.8, 0.67, 0.47), (0.66, 0.52, 0.34), scale=(40.0, 600.0, 40.0), rough=0.5)
acc = geo.MeshAcc()
acc.add(geo.cbox((0.03, 0.5, 0.0012), 0.0003), M=geo.T(-(MX + 0.11), -0.35, Z_TABLE + 0.0006) @ geo.R("z", 0.05), mat=0)
pen = geo.join(geo.xf(geo.cyl(0.0036, 0.16, n=6), geo.R("y", math.pi / 2)),
               geo.xf(geo.frustum(0.0036, 0.0009, 0.014, n=6), geo.T(0.16, 0, 0) @ geo.R("y", math.pi / 2)))
acc.add(pen, M=geo.T(-(MX + 0.2), 0.12, Z_TABLE + 0.0036) @ geo.R("z", 2.0), mat=1)
acc.add(geo.xf(geo.frustum(0.0009, 0.0001, 0.004, n=6), geo.T(-(MX + 0.2), 0.12, Z_TABLE + 0.0036) @ geo.R("z", 2.0) @ geo.T(0.174, 0, 0) @ geo.R("y", math.pi / 2)), mat=2)
r2 = np.random.default_rng(3)
for i in range(70):
    sz = (r2.uniform(0.004, 0.012), r2.uniform(0.004, 0.012), r2.uniform(0.003, 0.03))
    rr = abs(r2.normal(0, 0.035))
    aa = r2.uniform(0, 6.283)
    lay = r2.random() < 0.6
    Mb = geo.T(-(MX + 0.17) + rr * math.cos(aa), -0.75 + rr * math.sin(aa), Z_TABLE) @ geo.R("z", r2.uniform(0, 3.14))
    if lay:
        Mb = Mb @ geo.T(0, 0, min(sz[0], sz[1]) / 2) @ geo.R("x", math.pi / 2)
    else:
        Mb = Mb @ geo.T(0, 0, sz[2] / 2)
    acc.add(geo.cbox(sz, 0.0004), M=Mb, mat=3)
b3.mesh_from("Props", acc.arrays(), [M_RULER, M_PENCIL, M_GRAPH, M_BLOCK])

# map pin at home
M_PINHEAD = b3.simple("PinHead", (0.8, 0.03, 0.02), rough=0.12, coat=1.0)
acc = geo.MeshAcc()
acc.add(geo.xf(geo.sphere(0.0042, 20, 12), geo.T(0, 0, 0.026)), mat=0)
acc.add(geo.frustum(0.0001, 0.0006, 0.024, n=8), mat=1)
PINO = b3.mesh_from("Pin", acc.arrays(), [M_PINHEAD, M_RULER])
PINO.location = (float(PIN[0]), float(PIN[1]), 0.0)


def mat_beacon():
    m, nt, out = b3.new_mat("Beacon")
    T = U.get(nt, "Time")
    x, y, z = b3.sep(nt, b3.geom(nt, "Position"))
    fade = (1.0 - z / 0.3).sat() ** 1.6
    on = T.smooth(TW0, TW0 + 0.6)
    e = b3.emission(nt, (0.55, 0.88, 1.0), fade * on * 9.0)
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix = b3.mix_shader(nt, (fade * on).sat(), tr.outputs[0], e)
    nt.links.new(mix.sock, out.inputs["Surface"])
    return m


BEACON = b3.obj_from_prim("Beacon", geo.cyl(0.0011, 0.3, n=10, caps=(False, False), z0=0.03), mat_beacon())
BEACON.location = (float(PIN[0]), float(PIN[1]), 0.0)
BEACON.visible_shadow = False

# ------------------------------------------------------------------ instances: trees, rooftop bits, cars
TREES = aux["trees"]
nT = len(TREES)
tr_pos = np.c_[TREES[:, 0] * SC, TREES[:, 1] * SC, np.zeros(nT)].astype(np.float32)
tr_size = (TREES[:, 2] * SC * 0.5).astype(np.float32)
tr_d = np.hypot(tr_pos[:, 0] - PIN[0], tr_pos[:, 1] - PIN[1]) / DMAX
tr_T = (TB1 - 2.1 + tr_d * 1.5 + rng.random(nT) * 0.5).astype(np.float32)
crown = geo.join(geo.xf(geo.sphere(1.0, 10, 6), geo.Sc(1.0, 1.0, 0.85) @ geo.T(0, 0, 1.25)), geo.cyl(0.12, 0.6, n=5))
TREE_OB = b3.obj_from_prim("TreeProto", crown, mat_tree())
TREE_I = b3.instancer("Trees", tr_pos, TREE_OB, attrs=dict(scl=np.zeros(nT, np.float32), rnd=rng.random(nT).astype(np.float32),
                                                             rot=np.c_[np.zeros(nT), np.zeros(nT), rng.random(nT) * 6.28].astype(np.float32)))
RB = aux["rb"]
nR = len(RB)
part_T_at = None
# rooftop boxes inherit the landing time of the nearest part (looked up through a coarse grid of part centres)
order = np.argsort(P_z1)
from collections import defaultdict  # noqa: E402

gridp = defaultdict(list)
for i in range(NP):
    gridp[(int(P_cen[i, 0] // 60), int(P_cen[i, 1] // 60))].append(i)


def land_time_near(x, y, hgt):
    best, bd = None, 1e9
    gx, gy = int(x // 60), int(y // 60)
    for ix in (gx - 1, gx, gx + 1):
        for iy in (gy - 1, gy, gy + 1):
            for i in gridp.get((ix, iy), ()):
                d2 = (P_cen[i, 0] - x) ** 2 + (P_cen[i, 1] - y) ** 2 + (P_z1[i] - hgt) ** 2 * 4
                if d2 < bd:
                    best, bd = i, d2
    return (float(P_T[best]), float(P_rev[best])) if best is not None else (TB1, TW0)


rb_T = np.array([land_time_near(r[0], r[1], r[2])[0] for r in RB], np.float32) + 0.12
rb_pos = np.c_[RB[:, 0] * SC, RB[:, 1] * SC, RB[:, 2] * SC * ZX].astype(np.float32)
rb_scl = np.c_[RB[:, 3] * SC, RB[:, 4] * SC, RB[:, 5] * SC * ZX].astype(np.float32)
BOX_OB = b3.obj_from_prim("RoofBoxProto", geo.box((1, 1, 1), c=(0, 0, 0.5)), mat_roofbits())
RB_I = b3.instancer("RoofBoxes", rb_pos, BOX_OB, attrs=dict(scl=np.zeros((nR, 3), np.float32), rnd=rng.random(nR).astype(np.float32),
                                                             rot=np.c_[np.zeros(nR), np.zeros(nR), RB[:, 6]].astype(np.float32)))
# cars: looping along chained routes
rt_xy, rt_start, rt_len, rt_meta = aux["rt_xy"], aux["rt_start"], aux["rt_len"], aux["rt_meta"]
rt_z = city["rt_z"] if "rt_z" in city.files else np.zeros(len(rt_xy), np.float32)
NCAR = int(arg("--cars", "1600"))
Lr = rt_meta[:, 3]
wgt = Lr * np.array([3.2, 2.6, 2.6, 1.8, 1.2, 0.35, 0.3])[rt_meta[:, 4].astype(int)]
car_route = rng.choice(len(Lr), size=NCAR, p=wgt / wgt.sum())
car_s0 = rng.random(NCAR) * Lr[car_route]
car_dir = np.where(rt_meta[car_route, 1] > 0.5, 1.0, rng.choice([-1.0, 1.0], NCAR))
car_v = rng.uniform(130.0, 230.0, NCAR) * car_dir  # real metres per second of film: a time lapse
car_lane = np.where(rt_meta[car_route, 1] > 0.5, rng.uniform(-0.55, 0.55, NCAR), -car_dir * rng.uniform(0.3, 0.6, NCAR)) * rt_meta[car_route, 0]
car_d = None
routes = []
for k in range(len(rt_start)):
    Pk = rt_xy[rt_start[k]:rt_start[k] + rt_len[k]].astype(np.float64)
    zk = rt_z[rt_start[k]:rt_start[k] + rt_len[k]].astype(np.float64)
    cum = np.concatenate([[0], np.cumsum(np.linalg.norm(Pk[1:] - Pk[:-1], axis=1))])
    routes.append((Pk, zk, cum))
by_route = defaultdict(list)
for i, r in enumerate(car_route):
    by_route[int(r)].append(i)
by_route = {k: np.array(v) for k, v in by_route.items()}
car_pos = np.zeros((NCAR, 3), np.float32)
car_rot = np.zeros((NCAR, 3), np.float32)
car_vis = np.zeros(NCAR, np.float32)
CAR_OB = b3.obj_from_prim("CarProto", geo.cbox((1.0, 0.42, 0.3), 0.06, c=(0, 0, 0.17)), mat_car())
CAR_I = b3.instancer("Cars", car_pos, CAR_OB, attrs=dict(scl=np.zeros(NCAR, np.float32), rnd=rng.random(NCAR).astype(np.float32),
                                                          rot=car_rot, vis=car_vis))
CAR_LEN = 5.2 * SC * float(arg("--carscale", "1.3"))  # the camera flies lower than over Manhattan: smaller cars, dimmer lamps


def cars_at(t):
    for k, idx in by_route.items():
        Pk, zk, cum = routes[k]
        s = np.mod(car_s0[idx] + car_v[idx] * t, cum[-1])
        x = np.interp(s, cum, Pk[:, 0])
        y = np.interp(s, cum, Pk[:, 1])
        z = np.interp(s, cum, zk)
        s2 = np.clip(s + 4.0, 0, cum[-1])
        dx = np.interp(s2, cum, Pk[:, 0]) - x
        dy = np.interp(s2, cum, Pk[:, 1]) - y
        ln = np.maximum(np.hypot(dx, dy), 1e-6)
        nx, ny = -dy / ln, dx / ln
        car_pos[idx, 0] = (x + nx * car_lane[idx]) * SC
        car_pos[idx, 1] = (y + ny * car_lane[idx]) * SC
        car_pos[idx, 2] = z * SC * ZX + 0.00003
        car_rot[idx, 2] = np.arctan2(dy * car_dir[idx], dx * car_dir[idx])
    d = np.hypot(car_pos[:, 0] - PIN[0], car_pos[:, 1] - PIN[1]) / DMAX
    vis = np.clip((t - (TW0 + d * TWD + 0.15)) / 0.5, 0.0, 1.0)
    return vis


def set_inst(ob, name, values):
    a = ob.data.attributes[name]
    v = np.ascontiguousarray(values, np.float32)
    a.data.foreach_set("vector" if v.ndim == 2 else "value", v.ravel())


def pop(t, T, dur=0.22):
    u = np.clip((t - T) / dur, 0.0, 1.0)
    return (1.0 - (1.0 - u) ** 3) * (1.0 + 0.25 * np.sin(u * math.pi))


# ------------------------------------------------------------------ light and world
LK = float(arg("--light", "0.3"))


def world_gradient():
    """Studio dome by day (brighter overhead). At night a blue-hour sky: glow at the horizon, dark zenith."""
    w = bpy.data.worlds.new("W")
    scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    bg = nt.nodes["Background"]
    x, y, z = b3.sep(nt, b3.texco(nt, "Generated"))
    night = U.get(nt, "Night")
    day = b3.vmath(nt, "SCALE", b3.rgb(nt, (0.62, 0.66, 0.72)), scale=z.lin(-0.1, 1.0, 0.25, 1.6) * (0.5 * LK))
    sky = b3.ramp(nt, z.lin(-0.02, 0.75), [(0.0, (0.034, 0.066, 0.18)), (0.1, (0.022, 0.046, 0.14)), (0.3, (0.009, 0.02, 0.07)),
                                           (1.0, (0.0025, 0.005, 0.02))])
    col = b3.mixc(nt, night, day, sky)
    nt.links.new(col.sock, bg.inputs["Color"])
    bg.inputs["Strength"].default_value = 1.0
    return bg, None


BG, BGC = world_gradient()
KEY = b3.area("Key", (-2.5, 1.7, 1.55), (0.0, 0.0, 0.0), 1.4, 1.4, 900.0, (1.0, 0.95, 0.88))
FILL = b3.area("Fill", (0.6, -2.2, 2.0), (0.0, 0.0, 0.0), 2.4, 2.4, 260.0, (0.88, 0.93, 1.0))
RIM = b3.area("Rim", (2.4, 1.6, 1.3), (0.0, 0.0, 0.05), 1.2, 1.6, 320.0, (1.0, 0.9, 0.8))
MOON = b3.area("Moon", (-0.6, 0.8, 3.2), (0.0, 0.0, 0.0), 3.5, 3.5, 0.0, (0.42, 0.56, 1.0))
SUNSET = b3.area("Sunset", (-2.8, -1.0, 0.55), (0.0, 0.0, 0.05), 1.0, 2.6, 0.0, (1.0, 0.45, 0.16))
for _l in (KEY, FILL, RIM, MOON, SUNSET):
    _l.visible_glossy = False  # no soft-box rectangles in the resin
    _l.visible_camera = False


def lights_at(t):
    n = sstep(t, T_NIGHT0, T_NIGHT1)
    mid = math.sin(math.pi * n) ** 1.2
    KEY.data.energy = 900.0 * LK * (1.0 - n) ** 2
    FILL.data.energy = 260.0 * LK * (1.0 - n) ** 1.5
    RIM.data.energy = 320.0 * LK * (1.0 - n) ** 2
    MOON.data.energy = 300.0 * LK * n
    SUNSET.data.energy = 520.0 * LK * mid


# ------------------------------------------------------------------ camera
CAM = b3.camera(scene, clip=(0.0015, 60.0))
fl = np.load(os.path.join(DATA, "flight.npz"))
F_xy = fl["xy"].astype(np.float64) * SC
F_s = fl["s"].astype(np.float64)
F_cor = fl["cor"].astype(np.float64)


def fly_point(s):
    s = min(max(s, 0.0), F_s[-1])
    return np.array([np.interp(s, F_s, F_xy[:, 0]), np.interp(s, F_s, F_xy[:, 1])])


def _envelope(c, half=34, sigma=22.0):
    """Smooth upper envelope of the roof heights along the flight line (samples are 5 m apart)."""
    n = len(c)
    mx = np.array([c[max(0, i - half):i + half + 1].max() for i in range(n)])
    k = np.arange(-3 * int(sigma), 3 * int(sigma) + 1)
    g = np.exp(-0.5 * (k / sigma) ** 2)
    g /= g.sum()
    pad = np.concatenate([np.full(len(k) // 2, mx[0]), mx, np.full(len(k) // 2, mx[-1])])
    return np.maximum(np.convolve(pad, g, mode="valid"), c)


F_env = _envelope(F_cor)


def fly_alt(s):
    """Metres above the ground along the flight: high over the shore, over the medina's roofs, then roof height in the avenue."""
    base = np.interp(s, [0, 300, 700, 1000, 1400, 1800], [50.0, 36.0, 31.0, 22.0, 19.0, 26.0])
    return max(base, float(np.interp(s, F_s, F_env)) + 9.0)


TOWER = cen_m[int(np.argmax(P_z1))]  # the Mohammed VI Tower, the tallest piece and the last to land
keys = [
    dict(t=0.0, pos=(PH[0], PH[1], 0.64), tgt=(PH[0], PH[1], Z_TABLE), up=(1, 0, 0), lens=55.0, fstop=8.0),
    dict(t=0.85, pos=(PH[0] + 0.01, PH[1] - 0.01, 0.68), tgt=(PH[0] + 0.01, PH[1] - 0.01, Z_TABLE), up=(1, 0, 0), lens=55.0, fstop=8.0),
    dict(t=2.4, pos=(-0.15, 0.1, 2.35), tgt=(0.02, 0.05, 0.0), up=(1, 0, 0), lens=40.0, fstop=11.0),
    dict(t=3.6, pos=(-0.5, 0.1, 2.2), tgt=(0.0, 0.03, 0.0), up=(1, 0, 0.3), lens=40.0, fstop=11.0),
    dict(t=5.6, pos=(-1.55, 0.5, 1.15), tgt=(0.0, 0.2, 0.0), up=(0, 0, 1), lens=42.0, fstop=11.0),
    dict(t=8.6, pos=(-1.32, -0.3, 0.78), tgt=(0.03, -0.08, 0.01), up=(0, 0, 1), lens=45.0, fstop=11.0),
    # low over the ocean, across the Kasbah and the medina towards the Hassan Tower and the Mohammed VI Tower
    dict(t=11.4, pos=(-0.76, -0.5, 0.3), tgt=(0.2, 0.14, 0.03), up=(0, 0, 1), lens=50.0, fstop=13.0),
    dict(t=12.75, pos=(-0.71, -0.52, 0.27), tgt=(0.21, 0.15, 0.035), up=(0, 0, 1), lens=50.0, fstop=13.0),
    dict(t=13.75, pos=(-1.62, -0.02, 0.92), tgt=(0.0, 0.03, 0.0), up=(0, 0, 1), lens=38.0, fstop=11.0),
    dict(t=14.45, pos=(-1.55, -0.2, 0.84), tgt=(-0.01, -0.05, 0.0), up=(0, 0, 1), lens=37.0, fstop=11.0),
]
p0 = fly_point(S_FLY0)
d0 = fly_point(S_FLY0 + 60) - p0
d0 /= np.linalg.norm(d0)
side = np.array([d0[1], -d0[0]])  # to the right of the flight direction
if side[0] > 0:
    side = -side  # seaward of the line: the way the camera comes in
far = p0 - d0 * 0.45 + side * 0.12
appr = p0 - d0 * 0.10
keys.append(dict(t=15.15, pos=(far[0], far[1], 0.16), tgt=(p0[0], p0[1], 0.02), up=(0, 0, 1), lens=28.0, fstop=32.0))
keys.append(dict(t=15.75, pos=(appr[0], appr[1], 0.05), tgt=(p0[0] + d0[0] * 0.1, p0[1] + d0[1] * 0.1, 0.012), up=(0, 0, 1), lens=24.0, fstop=64.0))
NK = 15
AHEAD = 210.0
for i in range(NK):
    u = i / (NK - 1)
    tt = T_FLY0 + (T_FLY1 - T_FLY0) * u
    s = S_FLY0 + (S_FLY1 - S_FLY0) * u
    p = fly_point(s)
    q = fly_point(s + AHEAD)
    alt = fly_alt(s) * SC * ZX
    alt2 = (fly_alt(s + AHEAD) - 15.0) * SC * ZX
    keys.append(dict(t=tt, pos=(p[0], p[1], alt), tgt=(q[0], q[1], alt2), up=(0, 0, 1), lens=24.0, fstop=110.0))
# the proof: climb out of the avenue and turn to the Hassan Tower, with the Mohammed VI Tower behind it
pe = fly_point(S_FLY1)
de = fly_point(S_FLY1 + 80) - pe
de /= np.linalg.norm(de)
HERO = 0.62 * PIN + 0.38 * TOWER
keys.append(dict(t=23.0, pos=(pe[0] + de[0] * 0.05, pe[1] + de[1] * 0.05 - 0.03, 0.05), tgt=(HERO[0], HERO[1], 0.02), up=(0, 0, 1), lens=34.0, fstop=45.0))
keys.append(dict(t=24.0, pos=(pe[0] + de[0] * 0.06, pe[1] + de[1] * 0.06 - 0.045, 0.058), tgt=(HERO[0] + 0.01, HERO[1] + 0.01, 0.026), up=(0, 0, 1), lens=40.0, fstop=45.0))
CP = b3.CamPath(keys)
TOP = b3.CamPath([dict(t=0, pos=(0.0, 0.0, 2.6), tgt=(0.0, 0.0, 0.0), up=(1, 0, 0), lens=40.0, fstop=22.0)])
WEST = b3.CamPath([dict(t=0, pos=(-1.6, -0.2, 0.9), tgt=(0.0, -0.05, 0.02), up=(0, 0, 1), lens=42.0, fstop=16.0)])
BRIDGE = b3.CamPath([dict(t=0, pos=(-0.2, 0.3, 0.06), tgt=(0.05, 0.12, 0.004), up=(0, 0, 1), lens=50.0, fstop=32.0)])  # Pont Hassan II
CLOSE = b3.CamPath([dict(t=0, pos=(-0.62, -0.2, 0.1), tgt=(-0.3, -0.06, 0.004), up=(0, 0, 1), lens=45.0, fstop=22.0)])  # the Kasbah
_ps, _qs = fly_point(1250.0), fly_point(1250.0 + AHEAD)
STREET = b3.CamPath([dict(t=0, pos=(_ps[0], _ps[1], fly_alt(1250.0) * SC * ZX), tgt=(_qs[0], _qs[1], (fly_alt(1250.0 + AHEAD) - 15.0) * SC * ZX),
                          up=(0, 0, 1), lens=24.0, fstop=110.0)])


def on_frame(v):
    t = v / FPS
    SW.apply(t)
    set_inst(TREE_I, "scl", tr_size * pop(t, tr_T))
    set_inst(RB_I, "scl", rb_scl * pop(t, rb_T, 0.16)[:, None])
    vis = cars_at(t)
    CAR_I.data.vertices.foreach_set("co", car_pos.ravel())
    set_inst(CAR_I, "rot", car_rot)
    set_inst(CAR_I, "scl", (vis > 0) * CAR_LEN * np.ones(NCAR, np.float32))
    set_inst(CAR_I, "vis", vis)
    for ob in (TREE_I, RB_I, CAR_I):
        ob.data.update()
    lights_at(t)
    if not NOBLUR and scene.frame_subframe == 0.0:
        # shorter shutter while the camera rushes into the city, so the entry stays readable
        scene.render.motion_blur_shutter = 0.5 - 0.38 * sstep(t, 15.45, 15.7) * (1.0 - sstep(t, 16.3, 16.6))
    {"film": CP, "top": TOP, "west": WEST, "close": CLOSE, "street": STREET, "bridge": BRIDGE}[CAMMODE].apply(CAM, t)
    PINO.scale = (1, 1, 1) if t > 0.9 else (0, 0, 0)


if arg("--camcheck", flag=True):
    from mathutils.bvhtree import BVHTree
    log("building BVH for the clearance check ...")
    polys = [tuple(int(i) for i in q) for q in city["b_Q"]] + [tuple(int(i) for i in t3) for t3 in city["b_T"]]
    bvh = BVHTree.FromPolygons([Vector(v) for v in bV.tolist()], polys)
    worst, inside = (9.0, -1.0), []
    rows = []
    for f in range(int(14.6 * FPS), NF):
        t = f / FPS
        M, lens, fstop, fd, pc, fw = CP.at(t)
        loc, nrm, idx, dist = bvh.find_nearest(Vector(pc))
        up_hit = bvh.ray_cast(Vector(pc), Vector((0, 0, 1)))
        ins = up_hit[0] is not None and up_hit[1].z > 0.5
        rows.append((t, dist, pc[2], ins))
        if dist < worst[0]:
            worst = (dist, t)
        if ins:
            inside.append(round(t, 2))
    for t, dist, z, ins in rows[::3]:
        log(f"cam t={t:5.2f} z={z * 1000:6.1f} mm  nearest building {dist * 1000:6.2f} mm {'INSIDE' if ins else ''}")
    log(f"CAMCHECK worst clearance {worst[0] * 1000:.2f} mm at t={worst[1]:.2f}; inside frames: {inside}")
    raise SystemExit(0)

b3.bloom(scene, threshold=1.6, strength=0.3, size=0.45, clamp=30.0)
SHOTS = arg("--shots", "")
if SHOTS:
    # look-dev: "cam@seconds,cam@seconds" renders named stills in one session
    import time as _time
    os.makedirs(OUT, exist_ok=True)
    cur = {"t": 0.0}

    def _h(scn, dg=None):
        on_frame(cur["t"] * FPS + scn.frame_subframe)

    bpy.app.handlers.frame_change_pre.append(_h)
    for k, item in enumerate(SHOTS.split(",")):
        cam_name, tt = item.split("@")
        CAMMODE = cam_name
        cur["t"] = float(tt)
        t0 = _time.time()
        scene.frame_set(int(round(float(tt) * FPS)))
        scene.render.filepath = os.path.join(OUT, f"shot_{cam_name}_{float(tt):05.2f}.png")
        bpy.ops.render.render(write_still=True)
        log(f"SHOT {item} {_time.time() - t0:.1f}s")
else:
    frames = b3.frames_from(arg("--frames", "0"))
    log("scene ready, frames", len(frames))
    b3.render_frames(scene, frames, OUT, on_frame)
