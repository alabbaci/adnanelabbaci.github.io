"""MANIFEST engine for Blender 5.x (Cycles): render setup, time uniforms, a small shader DSL,
mesh building from numpy, the part swarm (fly-in assembly as one deforming mesh), actors,
camera keys, lights, bloom and the render loop.
"""
import math
import os
import sys
import time

import bpy
import numpy as np
from mathutils import Matrix, Vector

ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name, default=None, flag=False):
    if flag:
        return name in ARGV
    if name in ARGV:
        return ARGV[ARGV.index(name) + 1]
    return default


def frames_from(s):
    out = []
    for part in str(s).split(","):
        if "-" in part:
            a, b = part.split("-")
            out += list(range(int(a), int(b) + 1))
        elif part:
            out.append(int(part))
    return out


def log(*a):
    print(*a, flush=True)


# ------------------------------------------------------------------ scene / render
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    return bpy.context.scene


def setup(scene, fps, nframes, samples=128, gpu=False, pct=100, blur=True, shutter=0.5, view="AgX", look=None,
          exposure=0.0, res=(1920, 1080), noise=0.01, clamp_indirect=8.0, bounces=(8, 3, 4, 8, 8), volume_bounces=0,
          filter_size=1.3):
    scene.render.engine = "CYCLES"
    scene.render.resolution_x, scene.render.resolution_y = res
    scene.render.resolution_percentage = pct
    scene.render.fps = fps
    scene.frame_start = 0
    scene.frame_end = nframes - 1
    if gpu:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for kind in ("OPTIX", "CUDA"):
            try:
                prefs.compute_device_type = kind
                try:
                    prefs.refresh_devices()
                except Exception:
                    prefs.get_devices()
                devs = [d for d in prefs.devices if d.type == kind]
                if devs:
                    for d in prefs.devices:
                        d.use = d.type == kind
                    log("GPU", kind, [d.name for d in devs])
                    break
            except Exception as e:
                log("device", kind, e)
        scene.cycles.device = "GPU"
    cy = scene.cycles
    cy.samples = samples
    cy.use_adaptive_sampling = True
    cy.adaptive_threshold = noise
    cy.max_bounces, cy.diffuse_bounces, cy.glossy_bounces, cy.transmission_bounces, cy.transparent_max_bounces = bounces
    cy.volume_bounces = volume_bounces
    cy.caustics_reflective = False
    cy.caustics_refractive = False
    cy.blur_glossy = 0.6
    cy.sample_clamp_indirect = clamp_indirect
    cy.use_denoising = True
    try:
        cy.denoiser = "OPENIMAGEDENOISE"
        cy.denoising_input_passes = "RGB_ALBEDO_NORMAL"
        cy.denoising_prefilter = "ACCURATE"
        cy.denoising_use_gpu = bool(gpu)
    except Exception as e:
        log("denoise cfg", e)
    scene.render.use_persistent_data = True
    scene.render.filter_size = filter_size
    scene.render.use_motion_blur = blur
    scene.render.motion_blur_shutter = shutter
    for o, prop in ((cy, "motion_blur_position"), (scene.render, "motion_blur_position")):
        try:
            setattr(o, prop, "CENTER")
        except Exception:
            pass
    vs = scene.view_settings
    vs.view_transform = view
    if look:
        try:
            vs.look = look
        except Exception as e:
            log("look", look, e)
    vs.exposure = exposure
    vs.gamma = 1.0
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = "8"
    return cy


def bloom(scene, threshold=1.0, strength=0.5, size=0.5, smoothness=0.3, saturation=1.0, clamp=None):
    cg = bpy.data.node_groups.new("Comp", "CompositorNodeTree")
    cg.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    rl = cg.nodes.new("CompositorNodeRLayers")
    gl = cg.nodes.new("CompositorNodeGlare")
    out = cg.nodes.new("NodeGroupOutput")
    gl.inputs["Type"].default_value = "Bloom"
    gl.inputs["Quality"].default_value = "High"
    gl.inputs["Threshold"].default_value = threshold
    gl.inputs["Smoothness"].default_value = smoothness
    gl.inputs["Strength"].default_value = strength
    gl.inputs["Saturation"].default_value = saturation
    gl.inputs["Size"].default_value = size
    if clamp:
        gl.inputs["Clamp"].default_value = True
        gl.inputs["Maximum"].default_value = clamp
    cg.links.new(rl.outputs["Image"], gl.inputs["Image"])
    cg.links.new(gl.outputs["Image"], out.inputs[0])
    scene.render.compositor_device = "CPU"  # the GPU compositor needs a GL context (none in headless boxes)
    scene.compositing_node_group = cg
    scene.render.use_compositing = True
    return gl


# ------------------------------------------------------------------ uniforms (animated shader values)
def _fcurves(idblock):
    out = []
    ad = idblock.animation_data
    if not ad or not ad.action:
        return out
    for layer in ad.action.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                out += list(bag.fcurves)
    return out


class Uniforms:
    """One shader node group whose outputs are values animated by f-curves (Time is frame / fps)."""

    def __init__(self, scene, nframes, fps):
        self.fps = fps
        self.nframes = nframes
        self.ng = bpy.data.node_groups.new("B3U", "ShaderNodeTree")
        self.go = self.ng.nodes.new("NodeGroupOutput")
        self.names = []
        self.track("Time", lambda t: t)

    def track(self, name, fn):
        ng = self.ng
        ng.interface.new_socket(name=name, in_out="OUTPUT", socket_type="NodeSocketFloat")
        v = ng.nodes.new("ShaderNodeValue")
        v.name = "U_" + name
        ng.links.new(v.outputs[0], self.go.inputs[name])
        n = self.nframes + 2
        v.outputs[0].default_value = float(fn(0.0))
        v.outputs[0].keyframe_insert("default_value", frame=-1)
        path = f'nodes["{v.name}"].outputs[0].default_value'
        fc = [f for f in _fcurves(ng) if f.data_path == path][0]
        fc.keyframe_points.add(n - 1)
        co = np.empty(n * 2, np.float32)
        fr = np.arange(-1, n - 1)
        co[0::2] = fr
        co[1::2] = [float(fn(max(f, 0) / self.fps)) for f in fr]
        fc.keyframe_points.foreach_set("co", co)
        for kp in fc.keyframe_points:
            kp.interpolation = "LINEAR"
        fc.extrapolation = "LINEAR" if name == "Time" else "CONSTANT"
        fc.update()
        self.names.append(name)

    def get(self, nt, name="Time"):
        key = "B3U_node"
        g = nt.nodes.get(key)
        if g is None:
            g = nt.nodes.new("ShaderNodeGroup")
            g.name = key
            g.node_tree = self.ng
        return S(nt, g.outputs[name])


# ------------------------------------------------------------------ shader DSL
def _set(nt, inp, x):
    if x is None:
        return
    if isinstance(x, S):
        nt.links.new(x.sock, inp)
    elif isinstance(x, (tuple, list)) and inp.type == "RGBA" and len(x) == 3:
        inp.default_value = (*x, 1.0)
    else:
        inp.default_value = x


class S:
    """A node socket with arithmetic."""
    __slots__ = ("nt", "sock")

    def __init__(self, nt, sock):
        self.nt = nt
        self.sock = sock

    def m(self, op, *xs, clamp=False, first=None):
        n = self.nt.nodes.new("ShaderNodeMath")
        n.operation = op
        n.use_clamp = clamp
        ins = [self] + list(xs) if first is None else [first, self] + list(xs)
        for i, x in enumerate(ins):
            _set(self.nt, n.inputs[i], x)
        return S(self.nt, n.outputs[0])

    def __add__(self, o): return self.m("ADD", o)
    def __radd__(self, o): return self.m("ADD", o)
    def __sub__(self, o): return self.m("SUBTRACT", o)
    def __rsub__(self, o): return self.m("SUBTRACT", first=o)
    def __mul__(self, o): return self.m("MULTIPLY", o)
    def __rmul__(self, o): return self.m("MULTIPLY", o)
    def __truediv__(self, o): return self.m("DIVIDE", o)
    def __rtruediv__(self, o): return self.m("DIVIDE", first=o)
    def __neg__(self): return self.m("MULTIPLY", -1.0)
    def __pow__(self, o): return self.m("POWER", o)

    def abs(self): return self.m("ABSOLUTE")
    def sin(self): return self.m("SINE")
    def cos(self): return self.m("COSINE")
    def frac(self): return self.m("FRACT")
    def floor(self): return self.m("FLOOR")
    def sqrt(self): return self.m("SQRT")
    def mod(self, o): return self.m("FLOORED_MODULO", o)
    def min(self, o): return self.m("MINIMUM", o)
    def max(self, o): return self.m("MAXIMUM", o)
    def gt(self, o): return self.m("GREATER_THAN", o)
    def lt(self, o): return self.m("LESS_THAN", o)
    def sat(self): return self.m("ADD", 0.0, clamp=True)

    def _range(self, a, b, c, d, kind):
        n = self.nt.nodes.new("ShaderNodeMapRange")
        n.interpolation_type = kind
        n.clamp = True
        for i, x in enumerate((self, a, b, c, d)):
            _set(self.nt, n.inputs[i], x)
        return S(self.nt, n.outputs[0])

    def smooth(self, a, b, c=0.0, d=1.0): return self._range(a, b, c, d, "SMOOTHSTEP")
    def lin(self, a, b, c=0.0, d=1.0): return self._range(a, b, c, d, "LINEAR")

    def pulse(self, t0, rise, fall):
        """0 before t0, 1 at t0+rise, back to 0 at t0+rise+fall (self is time)."""
        return self.lin(t0, t0 + rise) * (1.0 - self.smooth(t0 + rise, t0 + rise + fall))


def new_mat(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    return m, nt, out


def node(nt, kind, **props):
    n = nt.nodes.new(kind)
    for k, v in props.items():
        setattr(n, k, v)
    return n


def val(nt, x):
    n = nt.nodes.new("ShaderNodeValue")
    n.outputs[0].default_value = x
    return S(nt, n.outputs[0])


def rgb(nt, c):
    n = nt.nodes.new("ShaderNodeRGB")
    n.outputs[0].default_value = (*c, 1.0)
    return S(nt, n.outputs[0])


def attr(nt, name, kind="GEOMETRY", out="Fac"):
    n = node(nt, "ShaderNodeAttribute", attribute_type=kind, attribute_name=name)
    return S(nt, n.outputs[{"Fac": 2, "Color": 0, "Vector": 1, "Alpha": 3}[out]])


def geom(nt, out="Position"):
    n = nt.nodes.get("B3_geom") or node(nt, "ShaderNodeNewGeometry", name="B3_geom")
    return S(nt, n.outputs[out])


def texco(nt, out="Object"):
    n = nt.nodes.get("B3_texco") or node(nt, "ShaderNodeTexCoord", name="B3_texco")
    return S(nt, n.outputs[out])


def objinfo(nt, out="Random"):
    n = nt.nodes.get("B3_obj") or node(nt, "ShaderNodeObjectInfo", name="B3_obj")
    return S(nt, n.outputs[out])


def sep(nt, v):
    n = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(v.sock, n.inputs[0])
    return S(nt, n.outputs[0]), S(nt, n.outputs[1]), S(nt, n.outputs[2])


def comb(nt, x=0.0, y=0.0, z=0.0):
    n = nt.nodes.new("ShaderNodeCombineXYZ")
    for i, v in enumerate((x, y, z)):
        _set(nt, n.inputs[i], v)
    return S(nt, n.outputs[0])


def vmath(nt, op, a, b=None, scale=None):
    n = node(nt, "ShaderNodeVectorMath", operation=op)
    _set(nt, n.inputs[0], a)
    if b is not None:
        _set(nt, n.inputs[1], b)
    if scale is not None:
        _set(nt, n.inputs["Scale"], scale)
    return S(nt, n.outputs[1] if op in ("LENGTH", "DISTANCE", "DOT_PRODUCT") else n.outputs[0])


def mapping(nt, v, scale=(1, 1, 1), loc=(0, 0, 0), rot=(0, 0, 0)):
    n = nt.nodes.new("ShaderNodeMapping")
    _set(nt, n.inputs["Vector"], v)
    for key, x in (("Location", loc), ("Rotation", rot), ("Scale", scale)):
        _set(nt, n.inputs[key], x)
    return S(nt, n.outputs[0])


def mixc(nt, fac, a, b, mode="MIX", clamp=True):
    n = node(nt, "ShaderNodeMix", data_type="RGBA", blend_type=mode)
    n.clamp_factor = clamp
    _set(nt, n.inputs[0], fac)
    _set(nt, n.inputs[6], a)
    _set(nt, n.inputs[7], b)
    return S(nt, n.outputs[2])


def mixf(nt, fac, a, b):
    n = node(nt, "ShaderNodeMix", data_type="FLOAT")
    _set(nt, n.inputs[0], fac)
    _set(nt, n.inputs[2], a)
    _set(nt, n.inputs[3], b)
    return S(nt, n.outputs[0])


def noise(nt, v=None, scale=5.0, detail=2.0, rough=0.5, w=None, dist=0.0, out=0, lac=2.0):
    n = node(nt, "ShaderNodeTexNoise", noise_dimensions="4D" if w is not None else "3D")
    _set(nt, n.inputs["Vector"], v)
    if w is not None:
        _set(nt, n.inputs["W"], w)
    for key, x in (("Scale", scale), ("Detail", detail), ("Roughness", rough), ("Distortion", dist), ("Lacunarity", lac)):
        _set(nt, n.inputs[key], x)
    return S(nt, n.outputs[out])


def voronoi(nt, v=None, scale=5.0, feature="F1", out=0, rnd=1.0, dims="3D", w=None):
    n = node(nt, "ShaderNodeTexVoronoi", feature=feature, voronoi_dimensions=dims)
    _set(nt, n.inputs["Vector"], v)
    if w is not None:
        _set(nt, n.inputs["W"], w)
    _set(nt, n.inputs["Scale"], scale)
    _set(nt, n.inputs["Randomness"], rnd)
    return S(nt, n.outputs[out])


def white(nt, v, dims="3D", out=0):
    n = node(nt, "ShaderNodeTexWhiteNoise", noise_dimensions=dims)
    _set(nt, n.inputs[1 if dims == "1D" else 0], v)
    return S(nt, n.outputs[out])


def wave(nt, v, scale=5.0, dist=0.0, detail=2.0, kind="BANDS", direction="X", dscale=1.0):
    n = node(nt, "ShaderNodeTexWave", wave_type=kind)
    if kind == "BANDS":
        n.bands_direction = direction
    _set(nt, n.inputs["Vector"], v)
    for key, x in (("Scale", scale), ("Distortion", dist), ("Detail", detail), ("Detail Scale", dscale)):
        _set(nt, n.inputs[key], x)
    return S(nt, n.outputs[1])


def ramp(nt, fac, stops, interp="LINEAR"):
    n = nt.nodes.new("ShaderNodeValToRGB")
    cr = n.color_ramp
    cr.interpolation = interp
    while len(cr.elements) < len(stops):
        cr.elements.new(0.5)
    for el, (pos, col) in zip(cr.elements, stops):
        el.position = pos
        el.color = (*col, 1.0) if len(col) == 3 else col
    _set(nt, n.inputs[0], fac)
    return S(nt, n.outputs[0])


def bump(nt, height, strength=0.2, distance=0.001, normal=None):
    n = nt.nodes.new("ShaderNodeBump")
    _set(nt, n.inputs["Strength"], strength)
    _set(nt, n.inputs["Distance"], distance)
    _set(nt, n.inputs["Height"], height)
    if normal is not None:
        _set(nt, n.inputs["Normal"], normal)
    return S(nt, n.outputs[0])


def bevel(nt, radius=0.001, samples=4, normal=None):
    n = node(nt, "ShaderNodeBevel", samples=samples)
    _set(nt, n.inputs["Radius"], radius)
    if normal is not None:
        _set(nt, n.inputs["Normal"], normal)
    return S(nt, n.outputs[0])


def image(path, colorspace="Non-Color"):
    img = bpy.data.images.load(path)
    img.colorspace_settings.name = colorspace
    return img


def tex(nt, img, v=None, interp="Linear", ext="EXTEND", out=0):
    n = node(nt, "ShaderNodeTexImage", image=img, interpolation=interp, extension=ext)
    _set(nt, n.inputs[0], v)
    return S(nt, n.outputs[out])


def pbr(nt, out, **kw):
    """Principled BSDF wired to the output. Keys are input names with underscores."""
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    names = {"color": "Base Color", "metal": "Metallic", "rough": "Roughness", "ior": "IOR", "alpha": "Alpha",
             "normal": "Normal", "sss": "Subsurface Weight", "sss_radius": "Subsurface Radius", "sss_scale": "Subsurface Scale",
             "spec": "Specular IOR Level", "trans": "Transmission Weight", "coat": "Coat Weight", "coat_rough": "Coat Roughness",
             "coat_normal": "Coat Normal", "sheen": "Sheen Weight", "sheen_rough": "Sheen Roughness", "sheen_tint": "Sheen Tint",
             "emit": "Emission Color", "emit_strength": "Emission Strength", "aniso": "Anisotropic", "aniso_rot": "Anisotropic Rotation",
             "spec_tint": "Specular Tint", "coat_tint": "Coat Tint", "tangent": "Tangent"}
    for k, v in kw.items():
        _set(nt, b.inputs[names[k]], v)
    if out is not None:
        nt.links.new(b.outputs[0], out.inputs["Surface"])
    return b


def emission(nt, color, strength):
    n = nt.nodes.new("ShaderNodeEmission")
    _set(nt, n.inputs["Color"], color)
    _set(nt, n.inputs["Strength"], strength)
    return S(nt, n.outputs[0])


def mix_shader(nt, fac, a, b):
    n = nt.nodes.new("ShaderNodeMixShader")
    _set(nt, n.inputs[0], fac)
    nt.links.new(a if not isinstance(a, S) else a.sock, n.inputs[1])
    nt.links.new(b if not isinstance(b, S) else b.sock, n.inputs[2])
    return S(nt, n.outputs[0])


def add_shader(nt, a, b):
    n = nt.nodes.new("ShaderNodeAddShader")
    nt.links.new(a if not isinstance(a, S) else a.sock, n.inputs[0])
    nt.links.new(b if not isinstance(b, S) else b.sock, n.inputs[1])
    return S(nt, n.outputs[0])


def simple(name, color, rough=0.5, metal=0.0, **kw):
    m, nt, out = new_mat(name)
    pbr(nt, out, color=color, rough=rough, metal=metal, **kw)
    return m


# ------------------------------------------------------------------ meshes
def mesh_from(name, A, mats=(), sharp_angle=35.0, link=True, collection=None):
    """A = MeshAcc.arrays() (or a dict with the same keys). Returns the object."""
    me = bpy.data.meshes.new(name)
    V = np.ascontiguousarray(A["V"], np.float32)
    me.vertices.add(len(V))
    me.loops.add(len(A["loop_vert"]))
    me.polygons.add(len(A["loop_start"]))
    me.vertices.foreach_set("co", V.ravel())
    me.loops.foreach_set("vertex_index", np.ascontiguousarray(A["loop_vert"], np.int32))
    me.polygons.foreach_set("loop_start", np.ascontiguousarray(A["loop_start"], np.int32))
    me.polygons.foreach_set("loop_total", np.ascontiguousarray(A["loop_total"], np.int32))
    if "smooth" in A:
        me.polygons.foreach_set("use_smooth", np.ascontiguousarray(A["smooth"], bool))
    if "mat" in A:
        me.polygons.foreach_set("material_index", np.ascontiguousarray(A["mat"], np.int32))
    me.update(calc_edges=True)
    if "smooth" in A and bool(np.any(A["smooth"])) and sharp_angle:
        try:
            me.set_sharp_from_angle(angle=math.radians(sharp_angle))
        except Exception as e:
            log("sharp", e)
    for m in mats:
        me.materials.append(m)
    for k, v in A.items():
        if k.startswith("a_"):
            set_attr(me, k[2:], v)
    ob = bpy.data.objects.new(name, me)
    if link:
        (collection or bpy.context.scene.collection).objects.link(ob)
    return ob


def set_attr(me, name, values, domain="POINT"):
    v = np.ascontiguousarray(values, np.float32)
    old = me.attributes.get(name)
    if old is not None:
        me.attributes.remove(old)
    if v.ndim == 1:
        a = me.attributes.new(name, "FLOAT", domain)
        a.data.foreach_set("value", v)
    elif v.shape[1] == 3:
        a = me.attributes.new(name, "FLOAT_VECTOR", domain)
        a.data.foreach_set("vector", v.ravel())
    else:
        a = me.attributes.new(name, "FLOAT_COLOR", domain)
        a.data.foreach_set("color", v.ravel())
    return a


def obj_from_prim(name, p, mat=None, **kw):
    from geo import MeshAcc
    acc = MeshAcc()
    acc.add(p)
    ob = mesh_from(name, acc.arrays(), [mat] if mat else [], **kw)
    return ob


# ------------------------------------------------------------------ fly-in maths
def ease_out(u, k=3.0):
    return 1.0 - (1.0 - u) ** k


class Swarm:
    """Parts of one mesh that fly in and land. All per-part arrays have length P.

    C centre (P,3); T land time; D flight duration; O start offset (P,3); AX spin axis (P,3);
    ANG start angle (rad); S0 start scale; K ease power; hop = small settle amplitude (model units).
    """

    def __init__(self, ob, vpart, C, T, D, O, AX=None, ANG=None, S0=0.35, K=3.0, hop=None, hop_t=0.16):
        self.ob = ob
        self.me = ob.data
        n = len(vpart)
        self.vpart = np.asarray(vpart, np.int64)
        self.P = len(T)
        self.C = np.asarray(C, np.float32)
        self.T = np.asarray(T, np.float32)
        self.D = np.maximum(np.asarray(D, np.float32), 1e-4)
        self.O = np.asarray(O, np.float32)
        self.K = K
        self.S0 = np.broadcast_to(np.asarray(S0, np.float32), (self.P,)).copy()
        self.hop = None if hop is None else np.broadcast_to(np.asarray(hop, np.float32), (self.P,)).copy()
        self.hop_t = hop_t
        V0 = np.empty(n * 3, np.float32)
        self.me.vertices.foreach_get("co", V0)
        self.V0 = V0.reshape(n, 3)
        self.rel = self.V0 - self.C[self.vpart]
        self.spin = AX is not None and ANG is not None
        if self.spin:
            ax = np.asarray(AX, np.float32)
            ax = ax / np.maximum(np.linalg.norm(ax, axis=1)[:, None], 1e-9)
            self.ANG = np.asarray(ANG, np.float32)
            axv = ax[self.vpart]
            self.cross = np.cross(axv, self.rel).astype(np.float32)
            self.para = (axv * (axv * self.rel).sum(1)[:, None]).astype(np.float32)
        self.buf = np.empty_like(self.V0)
        self.state = None

    def apply(self, t):
        u = np.clip((t - (self.T - self.D)) / self.D, 0.0, 1.0)
        key = (float(u.min()), float(u.max()), t if (u.min() < 1.0 or self.hop is not None and t < self.T.max() + self.hop_t) else -1.0)
        if key == self.state:
            return
        self.state = key
        e = 1.0 - (1.0 - u) ** self.K
        sc = np.where(u > 0.0, self.S0 + (1.0 - self.S0) * np.minimum(1.0, u * 4.0), 0.0).astype(np.float32)
        off = self.O * (1.0 - e)[:, None]
        if self.hop is not None:
            tau = t - self.T
            w = (tau > 0) & (tau < self.hop_t)
            if w.any():
                off = off.copy()
                off[w, 2] += self.hop[w] * np.sin(np.pi * tau[w] / self.hop_t) * (1.0 - tau[w] / self.hop_t)
        vp = self.vpart
        if self.spin:
            a = self.ANG * (1.0 - e)
            c = np.cos(a).astype(np.float32)[vp][:, None]
            s = np.sin(a).astype(np.float32)[vp][:, None]
            r = self.rel * c + self.cross * s + self.para * (1.0 - c)
        else:
            r = self.rel
        np.multiply(r, sc[vp][:, None], out=self.buf)
        self.buf += (self.C + off)[vp]
        self.me.vertices.foreach_set("co", self.buf.ravel())
        self.me.update()


def fly_matrix(t, T, D, O, axis=(0, 0, 1), ang=0.0, s0=0.35, k=3.0):
    """Matrix to pre-multiply onto an actor's rest matrix (around its own origin)."""
    u = min(max((t - (T - D)) / D, 0.0), 1.0)
    if u <= 0.0:
        return Matrix.Scale(0.0, 4)
    e = 1.0 - (1.0 - u) ** k
    sc = s0 + (1.0 - s0) * min(1.0, u * 4.0)
    off = Vector(O) * (1.0 - e)
    return Matrix.Translation(off) @ Matrix.Rotation(ang * (1.0 - e), 4, Vector(axis)) @ Matrix.Scale(sc, 4)


class Actors:
    """Objects whose world matrix is a function of time."""

    def __init__(self):
        self.items = []

    def add(self, ob, fn):
        self.items.append((ob, fn))
        return ob

    def apply(self, t):
        for ob, fn in self.items:
            ob.matrix_world = fn(t)


# ------------------------------------------------------------------ camera
def hermite(ts, vs, t):
    """Monotone cubic (Fritsch-Carlson) through the keys: C1 and never overshoots a key value,
    so a camera cannot swing past its keys into geometry."""
    if t <= ts[0]:
        return vs[0]
    if t >= ts[-1]:
        return vs[-1]
    i = int(np.searchsorted(ts, t, side="right") - 1)
    i = min(i, len(ts) - 2)
    t0, t1 = ts[i], ts[i + 1]

    def tan(j):
        if j == 0 or j == len(ts) - 1:
            return np.zeros_like(vs[j])
        h0, h1 = ts[j] - ts[j - 1], ts[j + 1] - ts[j]
        d0, d1 = (vs[j] - vs[j - 1]) / h0, (vs[j + 1] - vs[j]) / h1
        w1, w2 = 2 * h1 + h0, h1 + 2 * h0
        same = (d0 * d1) > 0
        den = np.where(same, w1 / np.where(same, d0, 1.0) + w2 / np.where(same, d1, 1.0), 1.0)
        return np.where(same, (w1 + w2) / den, 0.0)

    m0, m1 = tan(i) * (t1 - t0), tan(i + 1) * (t1 - t0)
    u = (t - t0) / (t1 - t0)
    return ((2 * u ** 3 - 3 * u ** 2 + 1) * vs[i] + (u ** 3 - 2 * u ** 2 + u) * m0
            + (-2 * u ** 3 + 3 * u ** 2) * vs[i + 1] + (u ** 3 - u ** 2) * m1)


class CamPath:
    """keys: dict(t, pos, tgt, lens=35, fstop=4, up=(0,0,1), roll=0, focus=None)."""

    def __init__(self, keys):
        ks = sorted(keys, key=lambda k: k["t"])
        self.ts = np.array([k["t"] for k in ks], float)
        self.pos = [np.array(k["pos"], float) for k in ks]
        self.tgt = [np.array(k["tgt"], float) for k in ks]
        self.up = [np.array(k.get("up", (0, 0, 1)), float) for k in ks]
        self.sc = [np.array([k.get("lens", 35.0), k.get("fstop", 4.0), k.get("roll", 0.0),
                             k["focus"] if k.get("focus") is not None else -1.0]) for k in ks]

    def at(self, t):
        p = hermite(self.ts, self.pos, t)
        g = hermite(self.ts, self.tgt, t)
        up = hermite(self.ts, self.up, t)
        lens, fstop, roll, focus = hermite(self.ts, self.sc, t)
        f = g - p
        dist = float(np.linalg.norm(f))
        f = f / max(dist, 1e-9)
        up = up - f * (up @ f)
        nu = np.linalg.norm(up)
        up = up / nu if nu > 1e-6 else np.array([0.0, 1.0, 0.0])
        r = np.cross(f, up)
        if roll:
            c, s = math.cos(roll), math.sin(roll)
            r, up = r * c + up * s, up * c - r * s
        M = Matrix.Identity(4)
        for i in range(3):
            M[i][0], M[i][1], M[i][2], M[i][3] = r[i], up[i], -f[i], p[i]
        # negative focus keys mean "focus on the target"
        fd = dist if focus < 0 else focus
        return M, float(lens), float(fstop), float(fd), p, f

    def apply(self, cam, t):
        M, lens, fstop, fd, _, _ = self.at(t)
        cam.matrix_world = M
        cam.data.lens = lens
        cam.data.dof.aperture_fstop = fstop
        cam.data.dof.focus_distance = fd


def camera(scene, clip=(0.002, 100.0), sensor=36.0, dof=True):
    cd = bpy.data.cameras.new("Cam")
    cd.sensor_width = sensor
    cd.sensor_fit = "AUTO"
    cd.clip_start, cd.clip_end = clip
    cd.dof.use_dof = dof
    ob = bpy.data.objects.new("Cam", cd)
    scene.collection.objects.link(ob)
    scene.camera = ob
    return ob


# ------------------------------------------------------------------ lights / world
def aim(ob, target):
    d = Vector(target) - ob.location
    ob.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


def area(name, loc, target, size, size_y=None, energy=100.0, color=(1, 1, 1), spread=None):
    ld = bpy.data.lights.new(name, "AREA")
    ld.shape = "RECTANGLE"
    ld.size = size
    ld.size_y = size_y or size
    ld.energy = energy
    ld.color = color
    if spread is not None:
        ld.spread = spread
    o = bpy.data.objects.new(name, ld)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    aim(o, target)
    return o


def point(name, loc, energy=10.0, color=(1, 1, 1), radius=0.01):
    ld = bpy.data.lights.new(name, "POINT")
    ld.energy = energy
    ld.color = color
    ld.shadow_soft_size = radius
    o = bpy.data.objects.new(name, ld)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    return o


def spot(name, loc, target, energy=100.0, color=(1, 1, 1), angle=40.0, blend=0.3, radius=0.02):
    ld = bpy.data.lights.new(name, "SPOT")
    ld.energy = energy
    ld.color = color
    ld.spot_size = math.radians(angle)
    ld.spot_blend = blend
    ld.shadow_soft_size = radius
    o = bpy.data.objects.new(name, ld)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    aim(o, target)
    return o


def world_color(scene, color=(0.5, 0.5, 0.5), strength=1.0):
    w = bpy.data.worlds.new("W")
    scene.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (*color, 1)
    bg.inputs["Strength"].default_value = strength
    return bg


# ------------------------------------------------------------------ instancing (geometry nodes)
def instancer(name, points, inst_ob, mat=None, attrs=None, scale_attr="scl", rot_attr="rot"):
    """Point mesh + geometry nodes that put inst_ob on every point. attrs: name -> per-point array.
    Per-point 'scl' (float or vec3) and 'rot' (euler vec3) are used if present."""
    me = bpy.data.meshes.new(name + "_pts")
    P = np.ascontiguousarray(points, np.float32)
    me.vertices.add(len(P))
    me.vertices.foreach_set("co", P.ravel())
    for k, v in (attrs or {}).items():
        set_attr(me, k, v)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ng = bpy.data.node_groups.new(name + "_gn", "GeometryNodeTree")
    ng.interface.new_socket(name="Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket(name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    gi = ng.nodes.new("NodeGroupInput")
    go = ng.nodes.new("NodeGroupOutput")
    m2p = ng.nodes.new("GeometryNodeMeshToPoints")
    oi = ng.nodes.new("GeometryNodeObjectInfo")
    oi.inputs["Object"].default_value = inst_ob
    oi.transform_space = "ORIGINAL"
    iop = ng.nodes.new("GeometryNodeInstanceOnPoints")
    ng.links.new(gi.outputs[0], m2p.inputs["Mesh"])
    ng.links.new(m2p.outputs["Points"], iop.inputs["Points"])
    ng.links.new(oi.outputs["Geometry"], iop.inputs["Instance"])
    names = set((attrs or {}).keys())
    if scale_attr in names:
        na = ng.nodes.new("GeometryNodeInputNamedAttribute")
        v = np.asarray(attrs[scale_attr])
        na.data_type = "FLOAT" if v.ndim == 1 else "FLOAT_VECTOR"
        na.inputs["Name"].default_value = scale_attr
        ng.links.new(na.outputs["Attribute"], iop.inputs["Scale"])
    if rot_attr in names:
        na = ng.nodes.new("GeometryNodeInputNamedAttribute")
        na.data_type = "FLOAT_VECTOR"
        na.inputs["Name"].default_value = rot_attr
        e2r = ng.nodes.new("FunctionNodeEulerToRotation")
        ng.links.new(na.outputs["Attribute"], e2r.inputs[0])
        ng.links.new(e2r.outputs[0], iop.inputs["Rotation"])
    last = iop.outputs["Instances"]
    if mat is not None:
        sm = ng.nodes.new("GeometryNodeSetMaterial")
        sm.inputs["Material"].default_value = mat
        ng.links.new(last, sm.inputs["Geometry"])
        last = sm.outputs["Geometry"]
    ng.links.new(last, go.inputs[0])
    mod = ob.modifiers.new("inst", "NODES")
    mod.node_group = ng
    inst_ob.hide_render = True
    return ob


# ------------------------------------------------------------------ render loop
def render_frames(scene, frames, out_dir, on_frame):
    """on_frame(v) gets the (sub)frame number as float; it is called for motion blur subframes too."""
    os.makedirs(out_dir, exist_ok=True)

    def handler(scn, depsgraph=None):
        on_frame(scn.frame_current + scn.frame_subframe)

    bpy.app.handlers.frame_change_pre.append(handler)
    t_all = time.time()
    for f in frames:
        t0 = time.time()
        scene.frame_set(f)
        scene.render.filepath = os.path.join(out_dir, f"f{f:04d}.png")
        bpy.ops.render.render(write_still=True)
        log(f"FRAME {f} {time.time() - t0:.1f}s")
    log(f"DONE {len(frames)} frames {time.time() - t_all:.1f}s")
