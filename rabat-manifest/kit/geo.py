"""Procedural geometry in plain numpy (no bpy): primitives, transforms and a mesh accumulator.

A primitive is a dict: V (n,3) float32 and faces = [(F (m,k) int32, smooth bool), ...].
MeshAcc collects primitives into flat arrays that kit.b3.mesh_from() turns into a Blender mesh.
"""
import math

import numpy as np

F32 = np.float32


# ------------------------------------------------------------------ transforms
def T(x=0.0, y=0.0, z=0.0):
    M = np.eye(4)
    M[:3, 3] = (x, y, z)
    return M


def Sc(x=1.0, y=None, z=None):
    y = x if y is None else y
    z = x if z is None else z
    return np.diag([x, y, z, 1.0])


def R(axis, ang):
    if isinstance(axis, str):
        axis = {"x": (1, 0, 0), "y": (0, 1, 0), "z": (0, 0, 1)}[axis.lower()]
    a = np.asarray(axis, float)
    a = a / np.linalg.norm(a)
    c, s = math.cos(ang), math.sin(ang)
    x, y, z = a
    M = np.eye(4)
    M[:3, :3] = [[c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
                 [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
                 [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)]]
    return M


def apply(M, V):
    V = np.asarray(V, float)
    return (V @ M[:3, :3].T + M[:3, 3]).astype(F32)


def prim(V, faces):
    return dict(V=np.asarray(V, F32), faces=[(np.asarray(f, np.int32), bool(s)) for f, s in faces])


def xf(p, M):
    """Transform a primitive (flips winding if the matrix mirrors)."""
    V = apply(M, p["V"])
    if np.linalg.det(M[:3, :3]) < 0:
        return dict(V=V, faces=[(f[:, ::-1].copy(), s) for f, s in p["faces"]])
    return dict(V=V, faces=p["faces"])


def join(*ps):
    Vs, groups, off = [], {}, 0
    for p in ps:
        Vs.append(p["V"])
        for f, s in p["faces"]:
            groups.setdefault((f.shape[1], s), []).append(f + off)
        off += len(p["V"])
    return dict(V=np.concatenate(Vs), faces=[(np.concatenate(v), k[1]) for k, v in groups.items()])


# ------------------------------------------------------------------ primitives
_BOX_F = np.array([[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]], np.int32)


def box(size=(1, 1, 1), c=(0, 0, 0)):
    sx, sy, sz = (s / 2 for s in size)
    V = np.array([[-sx, -sy, -sz], [sx, -sy, -sz], [sx, sy, -sz], [-sx, sy, -sz],
                  [-sx, -sy, sz], [sx, -sy, sz], [sx, sy, sz], [-sx, sy, sz]], F32) + np.asarray(c, F32)
    return prim(V, [(_BOX_F, False)])


def cbox(size=(1, 1, 1), ch=0.05, c=(0, 0, 0)):
    """Box with every edge chamfered (24 verts): real bevel highlights without shader tricks."""
    h = np.asarray(size, float) / 2
    ch = min(ch, h.min() * 0.49)
    V = []
    idx = {}
    for ax in range(3):
        for sg in (-1, 1):
            a, b = (ax + 1) % 3, (ax + 2) % 3
            for sa, sb in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                p = [0.0, 0.0, 0.0]
                p[ax] = sg * h[ax]
                p[a] = sa * (h[a] - ch)
                p[b] = sb * (h[b] - ch)
                idx[(ax, sg, sa, sb)] = len(V)
                V.append(p)
    V = np.array(V, F32)
    quads, tris = [], []

    def vid(ax, sg, signs):
        a, b = (ax + 1) % 3, (ax + 2) % 3
        return idx[(ax, sg, signs[a], signs[b])]

    for ax in range(3):
        for sg in (-1, 1):
            a, b = (ax + 1) % 3, (ax + 2) % 3
            q = [idx[(ax, sg, sa, sb)] for sa, sb in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
            quads.append(q if sg > 0 else q[::-1])
    # edge quads: an edge is where two axes are at their extremes
    for ax in range(3):  # edge runs along ax
        a, b = (ax + 1) % 3, (ax + 2) % 3
        for sa in (-1, 1):
            for sb in (-1, 1):
                s0 = [0, 0, 0]
                s1 = [0, 0, 0]
                s0[ax], s1[ax] = -1, 1
                s0[a] = s1[a] = sa
                s0[b] = s1[b] = sb
                q = [vid(a, sa, s0), vid(a, sa, s1), vid(b, sb, s1), vid(b, sb, s0)]
                quads.append(q)
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                s = [sx, sy, sz]
                tris.append([vid(0, sx, s), vid(1, sy, s), vid(2, sz, s)])
    V = V + np.asarray(c, F32)
    quads = np.array(quads, np.int32)
    tris = np.array(tris, np.int32)
    # fix winding so normals point outward
    ctr = np.asarray(c, F32)

    def fix(F):
        p = V[F]
        n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
        out = ((p.mean(1) - ctr) * n).sum(1) < 0
        F = F.copy()
        F[out] = F[out][:, ::-1]
        return F

    return prim(V, [(fix(quads), False), (fix(tris), False)])


def _ring(r, z, n, ph=0.0):
    a = np.arange(n) * (2 * math.pi / n) + ph
    return np.stack([r * np.cos(a), r * np.sin(a), np.full(n, z)], 1)


def frustum(r0, r1, h, n=24, caps=(True, True), z0=0.0, smooth=True):
    """Cone frustum along +Z from z0 to z0+h (r0 at the bottom). Caps have their own vertices."""
    V = [_ring(r0, z0, n), _ring(r1, z0 + h, n)]
    i = np.arange(n)
    j = (i + 1) % n
    faces = [(np.stack([i, j, j + n, i + n], 1), smooth)]
    off = 2 * n
    if caps[0] and r0 > 0:
        V.append(_ring(r0, z0, n))
        faces.append((np.arange(off, off + n)[::-1][None, :], False))
        off += n
    if caps[1] and r1 > 0:
        V.append(_ring(r1, z0 + h, n))
        faces.append((np.arange(off, off + n)[None, :], False))
        off += n
    return prim(np.concatenate(V), faces)


def cyl(r, h, n=24, caps=(True, True), z0=0.0, smooth=True):
    return frustum(r, r, h, n, caps, z0, smooth)


def tube_ring(r0, r1, h, n=24, z0=0.0):
    """Washer / pipe section: outer radius r1, inner r0."""
    Vo0, Vo1, Vi0, Vi1 = _ring(r1, z0, n), _ring(r1, z0 + h, n), _ring(r0, z0, n), _ring(r0, z0 + h, n)
    i = np.arange(n)
    j = (i + 1) % n
    V = np.concatenate([Vo0, Vo1, Vi0, Vi1, Vo0, Vi0, Vo1, Vi1])
    faces = [(np.concatenate([np.stack([i, j, j + n, i + n], 1),
                              np.stack([j + 2 * n, i + 2 * n, i + 3 * n, j + 3 * n], 1)]), True),
             (np.concatenate([np.stack([j + 4 * n, i + 4 * n, i + 5 * n, j + 5 * n], 1),
                              np.stack([i + 6 * n, j + 6 * n, j + 7 * n, i + 7 * n], 1)]), False)]
    return prim(V, faces)


def lathe(profile, n=32, smooth=True, close=False):
    """Revolve (r, z) profile around Z. Profile goes bottom to top."""
    pr = np.asarray(profile, float)
    m = len(pr)
    V = np.concatenate([_ring(pr[k, 0], pr[k, 1], n) for k in range(m)])
    i = np.arange(n)
    j = (i + 1) % n
    F = []
    for k in range(m - 1):
        F.append(np.stack([i + k * n, j + k * n, j + (k + 1) * n, i + (k + 1) * n], 1))
    faces = [(np.concatenate(F), smooth)]
    if close:
        off = m * n
        V = np.concatenate([V, _ring(pr[0, 0], pr[0, 1], n), _ring(pr[-1, 0], pr[-1, 1], n)])
        faces.append((np.arange(off, off + n)[::-1][None, :], False))
        faces.append((np.arange(off + n, off + 2 * n)[None, :], False))
    return prim(V, faces)


def sphere(r, nu=24, nv=14):
    V = [np.array([[0, 0, -r]])]
    for k in range(1, nv):
        ph = -math.pi / 2 + math.pi * k / nv
        V.append(_ring(r * math.cos(ph), r * math.sin(ph), nu))
    V.append(np.array([[0, 0, r]]))
    V = np.concatenate(V)
    i = np.arange(nu)
    j = (i + 1) % nu
    quads = []
    for k in range(nv - 2):
        a = 1 + k * nu
        quads.append(np.stack([a + i, a + j, a + nu + j, a + nu + i], 1))
    top = len(V) - 1
    a = 1 + (nv - 2) * nu
    tris = np.concatenate([np.stack([np.zeros(nu, int), 1 + j, 1 + i], 1), np.stack([a + i, a + j, np.full(nu, top)], 1)])
    return prim(V, [(np.concatenate(quads), True), (tris, True)])


def torus(Rm, r, nu=32, nv=12):
    V = []
    for k in range(nu):
        a = 2 * math.pi * k / nu
        b = np.arange(nv) * (2 * math.pi / nv)
        rr = Rm + r * np.cos(b)
        V.append(np.stack([rr * math.cos(a), rr * math.sin(a), r * np.sin(b)], 1))
    V = np.concatenate(V)
    F = []
    for k in range(nu):
        k2 = (k + 1) % nu
        i = np.arange(nv)
        j = (i + 1) % nv
        F.append(np.stack([k * nv + i, k2 * nv + i, k2 * nv + j, k * nv + j], 1))
    return prim(V, [(np.concatenate(F), True)])


def tube(points, r, n=10, caps=True, closed=False, radii=None):
    """Tube along a 3D polyline (parallel-transport frames)."""
    P = np.asarray(points, float)
    m = len(P)
    if closed:
        tan = np.roll(P, -1, 0) - np.roll(P, 1, 0)
    else:
        tan = np.empty_like(P)
        tan[1:-1] = P[2:] - P[:-2]
        tan[0] = P[1] - P[0]
        tan[-1] = P[-1] - P[-2]
    tan /= np.maximum(np.linalg.norm(tan, axis=1)[:, None], 1e-12)
    up = np.array([0.0, 0.0, 1.0]) if abs(tan[0, 2]) < 0.9 else np.array([1.0, 0.0, 0.0])
    nrm = np.cross(tan[0], up)
    nrm /= np.linalg.norm(nrm)
    rings = []
    ang = np.arange(n) * (2 * math.pi / n)
    for k in range(m):
        if k > 0:
            nrm = nrm - tan[k] * (nrm @ tan[k])
            nrm /= max(np.linalg.norm(nrm), 1e-12)
        b = np.cross(tan[k], nrm)
        rk = r if radii is None else radii[k]
        rings.append(P[k] + rk * (np.cos(ang)[:, None] * nrm + np.sin(ang)[:, None] * b))
    V = np.concatenate(rings)
    i = np.arange(n)
    j = (i + 1) % n
    F = []
    segs = m if closed else m - 1
    for k in range(segs):
        k2 = (k + 1) % m
        F.append(np.stack([k * n + i, k * n + j, k2 * n + j, k2 * n + i], 1))
    faces = [(np.concatenate(F), True)]
    if caps and not closed:
        off = len(V)
        V = np.concatenate([V, rings[0], rings[-1]])
        faces.append((np.arange(off, off + n)[::-1][None, :], False))
        faces.append((np.arange(off + n, off + 2 * n)[None, :], False))
    return prim(V, faces)


def prism(poly, z0, z1, cap_tris=None, top=True, bottom=True):
    """Extrude a 2D polygon (CCW). Convex polygons get n-gon caps, others need cap_tris (m,3)."""
    P = np.asarray(poly, float)
    n = len(P)
    lo = np.concatenate([P, np.full((n, 1), z0)], 1)
    hi = np.concatenate([P, np.full((n, 1), z1)], 1)
    i = np.arange(n)
    j = (i + 1) % n
    # walls with their own vertices per quad (flat shading, crisp edges)
    V = np.concatenate([lo[i], lo[j], hi[j], hi[i]])
    faces = [(np.stack([i, i + n, i + 2 * n, i + 3 * n], 1), False)]
    off = 4 * n
    if top:
        V = np.concatenate([V, hi])
        if cap_tris is None:
            faces.append((np.arange(off, off + n)[None, :], False))
        else:
            faces.append((np.asarray(cap_tris, np.int32) + off, False))
        off += n
    if bottom:
        V = np.concatenate([V, lo])
        if cap_tris is None:
            faces.append((np.arange(off, off + n)[::-1][None, :], False))
        else:
            faces.append((np.asarray(cap_tris, np.int32)[:, ::-1] + off, False))
    return prim(V, faces)


def rrect(w, d, r, n=6):
    """Rounded rectangle outline (CCW, convex)."""
    r = min(r, w / 2 - 1e-6, d / 2 - 1e-6)
    pts = []
    for cx, cy, a0 in ((w / 2 - r, d / 2 - r, 0.0), (-w / 2 + r, d / 2 - r, math.pi / 2),
                       (-w / 2 + r, -d / 2 + r, math.pi), (w / 2 - r, -d / 2 + r, 1.5 * math.pi)):
        for k in range(n + 1):
            a = a0 + (math.pi / 2) * k / n
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return np.array(pts)


def rbox(w, d, h, r, ch=0.0, n=6, z0=0.0):
    """Rounded-rectangle slab; optional chamfer on the top and bottom rims."""
    out = rrect(w, d, r, n)
    if ch <= 0:
        return prism(out, z0, z0 + h)
    inn = rrect(w - 2 * ch, d - 2 * ch, max(r - ch, 1e-5), n)
    m = len(out)
    i = np.arange(m)
    j = (i + 1) % m
    z = [z0, z0 + ch, z0 + h - ch, z0 + h]
    rings = [np.c_[inn, np.full(m, z[0])], np.c_[out, np.full(m, z[1])], np.c_[out, np.full(m, z[2])], np.c_[inn, np.full(m, z[3])]]
    V = np.concatenate(rings + [rings[0], rings[3]])
    F = [np.stack([k * m + i, k * m + j, (k + 1) * m + j, (k + 1) * m + i], 1) for k in range(3)]
    faces = [(np.concatenate(F), False), (np.arange(4 * m, 5 * m)[::-1][None, :], False), (np.arange(5 * m, 6 * m)[None, :], False)]
    return prim(V, faces)


def plane(w, d, z=0.0, nx=1, ny=1):
    xs = np.linspace(-w / 2, w / 2, nx + 1)
    ys = np.linspace(-d / 2, d / 2, ny + 1)
    X, Y = np.meshgrid(xs, ys)
    V = np.stack([X.ravel(), Y.ravel(), np.full(X.size, z)], 1)
    i, j = np.meshgrid(np.arange(nx), np.arange(ny))
    a = (j * (nx + 1) + i).ravel()
    F = np.stack([a, a + 1, a + nx + 2, a + nx + 1], 1)
    return prim(V, [(F, False)])


def helix(Rm, pitch, turns, r, n=8, seg=24):
    k = int(turns * seg) + 1
    a = np.linspace(0, turns * 2 * math.pi, k)
    P = np.stack([Rm * np.cos(a), Rm * np.sin(a), pitch * a / (2 * math.pi)], 1)
    return tube(P, r, n)


def gear(r_root, r_tip, teeth, h, r_hole=0.0, z0=0.0):
    """Spur gear outline (trapezoid teeth) as a prism with a fan-triangulated cap."""
    pts = []
    for k in range(teeth):
        a = 2 * math.pi * k / teeth
        da = 2 * math.pi / teeth
        for f, rr in ((0.00, r_root), (0.22, r_root), (0.34, r_tip), (0.66, r_tip), (0.78, r_root)):
            pts.append((rr * math.cos(a + f * da), rr * math.sin(a + f * da)))
    P = np.array(pts)
    n = len(P)
    lo = np.c_[P, np.full(n, z0)]
    hi = np.c_[P, np.full(n, z0 + h)]
    i = np.arange(n)
    j = (i + 1) % n
    V = np.concatenate([lo[i], lo[j], hi[j], hi[i]])
    faces = [(np.stack([i, i + n, i + 2 * n, i + 3 * n], 1), False)]
    off = 4 * n
    if r_hole > 0:
        ci = _ring(r_hole, z0 + h, n)
        cj = _ring(r_hole, z0, n)
        V = np.concatenate([V, hi, ci, lo, cj])
        faces.append((np.stack([off + i, off + j, off + n + j, off + n + i], 1), False))
        faces.append((np.stack([off + 2 * n + j, off + 2 * n + i, off + 3 * n + i, off + 3 * n + j], 1), False))
        o2 = len(V)
        V = np.concatenate([V, _ring(r_hole, z0, n), _ring(r_hole, z0 + h, n)])
        faces.append((np.stack([o2 + j, o2 + i, o2 + n + i, o2 + n + j], 1), True))
    else:
        V = np.concatenate([V, hi, [[0, 0, z0 + h]], lo, [[0, 0, z0]]])
        c1 = off + n
        faces.append((np.stack([off + i, off + j, np.full(n, c1)], 1), False))
        o2 = c1 + 1
        faces.append((np.stack([o2 + j, o2 + i, np.full(n, o2 + n)], 1), False))
    return prim(V, faces)


# ------------------------------------------------------------------ accumulator
class MeshAcc:
    """Collects primitives; every add() is one rigid part (for the swarm) unless part= is given."""

    def __init__(self):
        self.V = []
        self.groups = []  # (F global, smooth, mat)
        self.vpart = []
        self.nv = 0
        self.nparts = 0
        self.vattr = {}  # name -> list of per-vertex arrays
        self.pinfo = []  # per-part dict

    def add(self, p, M=None, mat=0, part=None, info=None, **vattrs):
        V = p["V"] if M is None else apply(M, p["V"])
        flip = M is not None and np.linalg.det(M[:3, :3]) < 0
        if part is None:
            part = self.nparts
            self.nparts += 1
            self.pinfo.append(info or {})
        elif part >= self.nparts:
            while self.nparts <= part:
                self.pinfo.append({})
                self.nparts += 1
            if info:
                self.pinfo[part].update(info)
        n = len(V)
        self.V.append(V)
        self.vpart.append(np.full(n, part, np.int32))
        for f, s in p["faces"]:
            ff = f[:, ::-1] if flip else f
            self.groups.append((ff + self.nv, s, mat))
        for k, v in vattrs.items():
            arr = np.asarray(v, F32)
            if arr.ndim == 0 or (arr.ndim == 1 and arr.shape[0] != n):
                arr = np.broadcast_to(arr, (n,) + arr.shape).copy()
            self.vattr.setdefault(k, []).append((self.nv, arr))
        self.nv += n
        return part

    def arrays(self):
        V = np.concatenate(self.V).astype(F32) if self.V else np.zeros((0, 3), F32)
        lv, ls, lt, sm, mt = [], [], [], [], []
        pos = 0
        for F, s, m in self.groups:
            k = F.shape[1]
            lv.append(F.ravel())
            ls.append(pos + np.arange(F.shape[0]) * k)
            lt.append(np.full(F.shape[0], k, np.int32))
            sm.append(np.full(F.shape[0], s, bool))
            mt.append(np.full(F.shape[0], m, np.int32))
            pos += F.size
        out = dict(V=V, loop_vert=np.concatenate(lv).astype(np.int32), loop_start=np.concatenate(ls).astype(np.int32),
                   loop_total=np.concatenate(lt), smooth=np.concatenate(sm), mat=np.concatenate(mt),
                   vpart=np.concatenate(self.vpart), nparts=self.nparts)
        for k, items in self.vattr.items():
            dim = items[0][1].shape[1:] if items[0][1].ndim > 1 else ()
            a = np.zeros((self.nv,) + dim, F32)
            for off, arr in items:
                a[off:off + len(arr)] = arr
            out["a_" + k] = a
        return out
