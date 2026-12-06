"""Engine self test: every primitive, a swarm, uniforms, instancing, camera path, bloom. Renders 3 tiny frames.

blender -b --factory-startup --python-exit-code 1 -P selftest.py -- --out DIR
"""
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import bpy  # noqa: E402
import numpy as np  # noqa: E402

import b3  # noqa: E402
import geo  # noqa: E402

OUT = b3.arg("--out", os.path.join(HERE, "selftest_out"))
FPS, NF = 30, 60
scene = b3.reset()
b3.setup(scene, FPS, NF, samples=24, pct=int(b3.arg("--pct", "40")), view="AgX", look="AgX - Medium High Contrast", noise=0.05)
U = b3.Uniforms(scene, NF, FPS)
U.track("Night", lambda t: min(max(t - 1.0, 0.0), 1.0))

m, nt, out = b3.new_mat("Part")
T = U.get(nt, "Time")
land = b3.attr(nt, "land")
rnd = b3.attr(nt, "rnd")
flash = T.pulse(land, 0.02, 0.3)
col = b3.ramp(nt, rnd, [(0.0, (0.8, 0.3, 0.1)), (0.5, (0.2, 0.5, 0.8)), (1.0, (0.9, 0.9, 0.85))])
em = b3.vmath(nt, "SCALE", b3.rgb(nt, (1.0, 0.8, 0.4)), scale=flash * 3.0)
b3.pbr(nt, out, color=col, rough=0.4, emit=em, emit_strength=1.0, normal=b3.bump(nt, b3.noise(nt, b3.geom(nt), scale=300.0), 0.2, 0.001))

acc = geo.MeshAcc()
prims = [geo.cbox((0.1, 0.1, 0.1), 0.01), geo.cyl(0.05, 0.12, 16), geo.sphere(0.06, 16, 10), geo.torus(0.05, 0.015, 20, 8),
         geo.frustum(0.06, 0.02, 0.1, 12), geo.tube_ring(0.03, 0.05, 0.08, 16), geo.gear(0.04, 0.055, 12, 0.03, r_hole=0.015),
         geo.rbox(0.12, 0.08, 0.03, 0.02, ch=0.004), geo.lathe([(0.02, 0), (0.05, 0.02), (0.03, 0.08), (0.045, 0.1)], 20),
         geo.helix(0.04, 0.02, 3, 0.006), geo.tube([(0, 0, 0), (0.05, 0, 0.05), (0.1, 0.03, 0.05)], 0.008),
         geo.prism(geo.rrect(0.1, 0.06, 0.015), 0.0, 0.04), geo.box((0.08, 0.08, 0.08), c=(0, 0, 0.04))]
rng = np.random.default_rng(1)
C, Tl = [], []
for i, p in enumerate(prims):
    x, y = (i % 5) * 0.2 - 0.4, (i // 5) * 0.2 - 0.2
    t_land = 0.3 + 0.1 * i
    acc.add(p, M=geo.T(x, y, 0.0), land=t_land, rnd=rng.random())
    C.append((x, y, 0.05))
    Tl.append(t_land)
A = acc.arrays()
ob = b3.mesh_from("Parts", A, [m])
P = len(Tl)
sw = b3.Swarm(ob, A["vpart"], np.array(C), np.array(Tl), np.full(P, 0.3), np.tile([0.0, 0.1, 0.5], (P, 1)),
              rng.normal(0, 1, (P, 3)), rng.normal(0, 1.5, P), S0=0.4, hop=0.01)
floor = b3.obj_from_prim("Floor", geo.plane(4, 4, z=0.0), b3.simple("Floor", (0.5, 0.5, 0.52), rough=0.6))
proto = b3.obj_from_prim("Proto", geo.sphere(0.01, 8, 6), b3.simple("Dot", (0.1, 0.6, 0.2)))
pts = rng.uniform(-0.6, 0.6, (200, 3)).astype(np.float32)
pts[:, 2] = 0.01
inst = b3.instancer("Dots", pts, proto, attrs=dict(scl=rng.uniform(0.5, 2.0, 200).astype(np.float32),
                                                    rot=rng.uniform(0, 3, (200, 3)).astype(np.float32)))
b3.world_color(scene, (0.6, 0.65, 0.7), 0.6)
key = b3.area("Key", (-1, -1, 2), (0, 0, 0), 1.0, 1.0, 300.0)
cam = b3.camera(scene)
cp = b3.CamPath([dict(t=0, pos=(0, -1.6, 1.2), tgt=(0, 0, 0.05), lens=35, fstop=8),
                 dict(t=2, pos=(0.8, -1.2, 0.6), tgt=(0, 0, 0.05), lens=40, fstop=8)])
b3.bloom(scene, threshold=1.0, strength=0.4)


def on_frame(v):
    t = v / FPS
    sw.apply(t)
    cp.apply(cam, t)


b3.render_frames(scene, [5, 20, 45], OUT, on_frame)
V = np.empty(len(ob.data.vertices) * 3, np.float32)
ob.data.vertices.foreach_get("co", V)
print("SELFTEST OK verts", len(V) // 3, "max |z|", float(np.abs(V.reshape(-1, 3)[:, 2]).max()))
