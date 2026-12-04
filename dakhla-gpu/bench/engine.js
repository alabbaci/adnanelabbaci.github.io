// The Geo Bench engine: map layers and four operations on them, as WebGL2 passes.
//
// One grid covers the whole window. A layer is a list of parts. A part is either
// a set of features of one base layer (drawn as vectors, optionally cut by a field)
// or an area, held as a field: a raster of signed distance to the area's edge in
// metres, negative inside. "Inside" means the field is at most EPS.

import { program, texture, upload, target, freeTarget, bindTarget, mesh, FULL_VS, drawFull, bindTex } from "../shared/gl.js";
import { landTriangles, landOutline, latinName, HEIGHT_SOURCE, FOOTPRINT_SOURCE } from "../shared/city.js";
import { traceField } from "./trace.js";

export const EPS = 0.02;          // metres: "inside" means the field is at most this
const FAR = 30000;                // marks a cell that knows no nearest point yet
const TABLE_W = 256;              // per-feature tables are this many features wide
const SAMPLE_M = 2;               // spacing of the sample points, metres
const PALETTE = ["#45f7d3", "#ffb224", "#ff6a4d", "#7cc8ff", "#b6f24a", "#ff7ad9", "#f4f1a8"];

const GLSL_EPS = `const float EPS = ${EPS};\nconst float FAR = ${FAR}.0;\n`;
const SEL = `
uniform sampler2D uSel;
bool selected(float fid) {
  int f = int(fid + 0.5);
  return texelFetch(uSel, ivec2(f % ${TABLE_W}, f / ${TABLE_W}), 0).r > 0.5;
}`;
const CLIP = GLSL_EPS + `
uniform sampler2D uClip;
uniform float uHasClip;
uniform vec2 uExtent;
bool clipped(vec2 q) { return uHasClip > 0.5 && texture(uClip, q / uExtent).r > EPS; }`;
const OFFSCREEN = "vec4(2.0, 2.0, 2.0, 1.0)";

// ---- seeding: every cell a layer touches learns the vector to its nearest point ----
const SEED_OUT = `
out vec4 o;
void seed(vec2 off) { o = vec4(off, 0.0, 1.0); gl_FragDepth = min(length(off) / 60000.0, 1.0); }`;

const SEED_PT_VS = SEL + `
layout(location=0) in vec3 a;
uniform vec2 uExtent;
flat out vec2 vP;
void main() {
  vP = a.xy;
  gl_PointSize = 1.0;
  gl_Position = selected(a.z) ? vec4(a.xy / uExtent * 2.0 - 1.0, 0.0, 1.0) : ${OFFSCREEN};
}`;
const SEED_PT_FS = CLIP + SEED_OUT + `
flat in vec2 vP;
uniform float uCell;
void main() {
  if (clipped(vP)) discard;
  seed(vP - gl_FragCoord.xy * uCell);
}`;

const SEED_SEG_VS = SEL + `
layout(location=0) in vec4 ab;
layout(location=1) in vec2 cf;
uniform vec2 uExtent;
uniform float uHalf;
flat out vec4 vAB;
void main() {
  vAB = ab;
  vec2 d = ab.zw - ab.xy;
  float l = length(d);
  d = l > 1e-5 ? d / l : vec2(1.0, 0.0);
  vec2 n = vec2(-d.y, d.x);
  int c = int(cf.x + 0.5);
  vec2 p = ((c & 1) == 0 ? ab.xy - d * uHalf : ab.zw + d * uHalf) + n * ((c & 2) == 0 ? -uHalf : uHalf);
  gl_Position = selected(cf.y) ? vec4(p / uExtent * 2.0 - 1.0, 0.0, 1.0) : ${OFFSCREEN};
}`;
const SEED_SEG_FS = CLIP + SEED_OUT + `
flat in vec4 vAB;
uniform float uCell;
void main() {
  vec2 p = gl_FragCoord.xy * uCell, a = vAB.xy, d = vAB.zw - a;
  vec2 q = a + d * clamp(dot(p - a, d) / max(dot(d, d), 1e-9), 0.0, 1.0);    // nearest point of the piece
  if (clipped(q)) discard;
  seed(q - p);
}`;

// Which cells lie inside a layer: footprints drawn solid, areas where their field says so.
const MASK_FILL_VS = SEL + `
layout(location=0) in vec3 a;
uniform vec2 uExtent;
void main() { gl_Position = selected(a.z) ? vec4(a.xy / uExtent * 2.0 - 1.0, 0.0, 1.0) : ${OFFSCREEN}; }`;
const MASK_FILL_FS = CLIP + `
uniform float uCell;
out vec4 o;
void main() {
  if (clipped(gl_FragCoord.xy * uCell)) discard;
  o = vec4(1.0);
}`;
const MASK_AREA_FS = GLSL_EPS + `
uniform sampler2D uField;
out vec4 o;
void main() {
  if (texelFetch(uField, ivec2(gl_FragCoord.xy), 0).r > EPS) discard;
  o = vec4(1.0);
}`;

// Seeds from the edge of an area: cells near the edge step back onto it along the field's slope.
// With uCut on, the field is the one a footprint layer was cut by, and only the stretch of
// its edge that runs through the footprints counts.
const SEED_AREA_FS = SEED_OUT + `
uniform sampler2D uField, uMask;
uniform float uCell, uCut;
uniform vec2 uExtent;
float at(ivec2 c) { return texelFetch(uField, clamp(c, ivec2(0), textureSize(uField, 0) - 1), 0).r; }
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float F = at(c);
  if (abs(F) > 2.5 * uCell) discard;
  vec2 g = vec2(at(c + ivec2(1, 0)) - at(c - ivec2(1, 0)), at(c + ivec2(0, 1)) - at(c - ivec2(0, 1)));
  float gl = length(g);
  if (gl < 1e-6) discard;
  g /= gl;
  vec2 off = -F * g;
  if (uCut > 0.5) {
    vec2 inner = gl_FragCoord.xy * uCell + off - g * 0.75 * uCell;
    if (texture(uMask, inner / uExtent).r < 0.5) discard;
  }
  seed(off);
}`;

// Jump flooding: look at eight neighbours a step away and keep the nearest point any of them knows.
const JFA_FS = `
uniform sampler2D uSeed;
uniform float uStep, uCell;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), size = textureSize(uSeed, 0);
  vec2 best = texelFetch(uSeed, c, 0).rg;
  float bd = dot(best, best);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    if (i == 0 && j == 0) continue;
    ivec2 n = c + ivec2(i, j) * int(uStep);
    if (n.x < 0 || n.y < 0 || n.x >= size.x || n.y >= size.y) continue;
    vec2 s = texelFetch(uSeed, n, 0).rg;
    if (s.x > 20000.0) continue;
    vec2 cand = s + vec2(float(i), float(j)) * uStep * uCell;
    float d = dot(cand, cand);
    if (d < bd) { bd = d; best = cand; }
  }
  o = vec4(best, 0.0, 1.0);
}`;

// ---- fields -------------------------------------------------------------------
// Signed distance to a layer's edge, less d: the flood gives the distance, the mask the sign.
const FIELD_FS = GLSL_EPS + `
uniform sampler2D uSeed, uMask;
uniform float uD;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 s = texelFetch(uSeed, c, 0).rg;
  float d = s.x > 20000.0 ? FAR : length(s);
  o = vec4((texelFetch(uMask, c, 0).r > 0.5 ? -d : d) - uD);
}`;
const COMBINE_FS = `
uniform sampler2D uA, uB;
uniform float uMode;          // 0 copy A, 1 smaller of the two (either), 2 larger (both)
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float a = texelFetch(uA, c, 0).r, b = texelFetch(uB, c, 0).r;
  o = vec4(uMode < 0.5 ? a : uMode < 1.5 ? min(a, b) : max(a, b));
}`;
const FLAT_VS = `
layout(location=0) in vec2 a;
uniform vec2 uExtent;
void main() { gl_Position = vec4(a / uExtent * 2.0 - 1.0, 0.0, 1.0); }`;
const FLAT_FS = `
uniform float uVal;
out vec4 o;
void main() { o = vec4(uVal); }`;

// Per-feature tally: each sample point that falls inside the field adds its weight
// and a count to its feature's slot in a small table.
const TABLE_VS = SEL + GLSL_EPS + `
layout(location=0) in vec4 a;        // x, y, feature, weight
uniform sampler2D uField, uClip;
uniform float uHasClip;
uniform vec2 uExtent, uTable;
out vec2 vVal;
void main() {
  int f = int(a.z + 0.5);
  vec2 uv = a.xy / uExtent;
  bool ok = selected(a.z) && texture(uField, uv).r <= EPS;
  if (ok && uHasClip > 0.5) ok = texture(uClip, uv).r <= EPS;
  vVal = vec2(a.w, 1.0);
  gl_PointSize = 1.0;
  gl_Position = ok ? vec4((vec2(float(f % ${TABLE_W}), float(f / ${TABLE_W})) + 0.5) / uTable * 2.0 - 1.0, 0.0, 1.0) : ${OFFSCREEN};
}`;
const TABLE_FS = `
in vec2 vVal;
out vec4 o;
void main() { o = vec4(vVal, 0.0, 1.0); }`;

// Count the cells inside a field, eight by eight.
const REDUCE_FS = GLSL_EPS + `
uniform sampler2D uField;
out vec4 o;
void main() {
  ivec2 base = ivec2(gl_FragCoord.xy) * 8, size = textureSize(uField, 0);
  float s = 0.0;
  for (int j = 0; j < 8; j++) for (int i = 0; i < 8; i++) {
    ivec2 c = base + ivec2(i, j);
    if (c.x < size.x && c.y < size.y && texelFetch(uField, c, 0).r <= EPS) s += 1.0;
  }
  o = vec4(s);
}`;
// A field near its edge, packed into bytes, for tracing outlines off the card.
const ENCODE_FS = GLSL_EPS + `
uniform sampler2D uField;
uniform float uCell;
out vec4 o;
void main() {
  float v = clamp((texelFetch(uField, ivec2(gl_FragCoord.xy), 0).r - EPS) / uCell, -2.0, 2.0);
  float u = floor((v + 2.0) / 4.0 * 65535.0 + 0.5);
  o = vec4(floor(u / 256.0), mod(u, 256.0), 0.0, 255.0) / 255.0;
}`;

// ---- drawing ---------------------------------------------------------------------
const DRAW_CLIP = GLSL_EPS + `
uniform sampler2D uClip;
uniform float uHasClip;
uniform vec2 uExtent;
uniform vec4 uColor;
in vec2 vXY;
out vec4 o;
void cut() { if (uHasClip > 0.5 && texture(uClip, vXY / uExtent).r > EPS) discard; }`;
const DRAW_FILL_VS = SEL + `
layout(location=0) in vec3 a;
uniform vec4 uView;
out vec2 vXY;
void main() { vXY = a.xy; gl_Position = selected(a.z) ? vec4((a.xy - uView.xy) * uView.zw, 0.0, 1.0) : ${OFFSCREEN}; }`;
const DRAW_FILL_FS = DRAW_CLIP + `
void main() { cut(); o = uColor; }`;
const DRAW_SEG_VS = SEL + `
layout(location=0) in vec4 ab;
layout(location=1) in vec2 cf;
uniform vec4 uView;
uniform vec2 uViewport;
uniform float uWidth;
out vec2 vXY;
void main() {
  vec2 A = (ab.xy - uView.xy) * uView.zw, B = (ab.zw - uView.xy) * uView.zw;
  vec2 d = (B - A) * uViewport * 0.5;
  float l = length(d);
  d = l > 1e-6 ? d / l : vec2(1.0, 0.0);
  vec2 n = vec2(-d.y, d.x);
  int c = int(cf.x + 0.5);
  bool end = (c & 1) == 1;
  vXY = end ? ab.zw : ab.xy;
  vec2 px = n * ((c & 2) == 0 ? -0.5 : 0.5) * uWidth + d * (end ? 0.25 : -0.25) * uWidth;
  gl_Position = selected(cf.y) ? vec4((end ? B : A) + px / (uViewport * 0.5), 0.0, 1.0) : ${OFFSCREEN};
}`;
const DRAW_PT_VS = SEL + `
layout(location=0) in vec3 a;
uniform vec4 uView;
uniform float uSize;
out vec2 vXY;
void main() {
  vXY = a.xy;
  gl_PointSize = uSize;
  gl_Position = selected(a.z) ? vec4((a.xy - uView.xy) * uView.zw, 0.0, 1.0) : ${OFFSCREEN};
}`;
const DRAW_PT_FS = DRAW_CLIP + `
void main() {
  cut();
  float r = length(gl_PointCoord - 0.5);
  if (r > 0.5) discard;
  o = r > 0.34 ? vec4(0.02, 0.03, 0.03, uColor.a) : uColor;
}`;
const DRAW_AREA_FS = GLSL_EPS + `
uniform sampler2D uField;
uniform vec4 uView, uColor;
uniform vec2 uExtent;
uniform float uPx;             // metres per screen pixel
in vec2 vUv;
out vec4 o;
void main() {
  vec2 p = uView.xy + (vUv * 2.0 - 1.0) / uView.zw, uv = p / uExtent;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) discard;
  float F = texture(uField, uv).r;
  float fill = 1.0 - smoothstep(-uPx * 0.6, uPx * 0.6, F);
  float line = 1.0 - smoothstep(uPx * 0.7, uPx * 1.9, abs(F));
  float a = max(fill * 0.26, line * 0.95);
  if (a < 0.004) discard;
  o = vec4(uColor.rgb, a * uColor.a);
}`;

const hex = (c, a = 1) => [parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255, a];

export class Engine {
  constructor(G, city, cell) {
    const gl = this.gl = G.gl;
    this.G = G;
    this.city = city;
    this.cell = cell;
    this.W = Math.ceil(city.width / cell);
    this.H = Math.ceil(city.height / cell);
    this.extent = [this.W * cell, this.H * cell];
    this.canSum = !!G.ext.floatBlend;
    this.layers = [];
    this.nextId = 1;
    this.nextColor = 0;
    this.steps = [];

    const P = (vs, fs) => program(gl, vs, fs);
    this.p = {
      seedPt: P(SEED_PT_VS, SEED_PT_FS), seedSeg: P(SEED_SEG_VS, SEED_SEG_FS), maskFill: P(MASK_FILL_VS, MASK_FILL_FS), maskArea: P(FULL_VS, MASK_AREA_FS),
      seedArea: P(FULL_VS, SEED_AREA_FS), jfa: P(FULL_VS, JFA_FS), field: P(FULL_VS, FIELD_FS), combine: P(FULL_VS, COMBINE_FS),
      flat: P(FLAT_VS, FLAT_FS), table: P(TABLE_VS, TABLE_FS), reduce: P(FULL_VS, REDUCE_FS), encode: P(FULL_VS, ENCODE_FS),
      fill: P(DRAW_FILL_VS, DRAW_FILL_FS), seg: P(DRAW_SEG_VS, DRAW_FILL_FS), pt: P(DRAW_PT_VS, DRAW_PT_FS), area: P(FULL_VS, DRAW_AREA_FS),
    };

    // scratch for flooding: two offset textures, one with a depth buffer so the nearest seed wins a cell
    this.seedA = target(gl, this.W, this.H, "RG16F");
    this.seedB = target(gl, this.W, this.H, "RG16F");
    this.depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, this.W, this.H);
    this.seedFb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.seedFb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.seedA.tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("This graphics card cannot draw into the flooding buffer.");
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.mask = target(gl, this.W, this.H, "R8");
    this.reduced = target(gl, Math.ceil(this.W / 8), Math.ceil(this.H / 8), "R32F");
    this.encoded = null;
    this.white = texture(gl, 1, 1, "R8", { data: new Uint8Array([255]) });
    this.boxMesh = mesh(gl, new Float32Array(12), [[0, 2]], gl.DYNAMIC_DRAW);

    this.land = mesh(gl, withZero(landTriangles(city)), [[0, 3]]);
    this.coast = mesh(gl, segQuads(landOutline(city), null), [[0, 4], [1, 2]]);
    this.bases = buildBases(gl, city);
    for (const key of ["buildings", "roads", "junctions", "places"]) {
      const b = this.bases[key];
      this.addLayer({ name: b.label, color: b.color, base: true, visible: key !== "junctions",
                      parts: [this.vecPart(b, new Uint8Array(b.n).fill(1))] });
    }
  }

  // ---- layers ----

  vecPart(base, sel, clip = null, inside = null) {
    const part = { kind: "vec", base, sel, clip, inside, selTex: null };
    const rows = Math.ceil(base.n / TABLE_W), data = new Uint8Array(TABLE_W * rows);
    for (let f = 0; f < base.n; f++) data[f] = sel[f] ? 255 : 0;
    part.selTex = texture(this.gl, TABLE_W, rows, "R8", { data });
    return part;
  }

  addLayer({ name, parts, color, base = false, visible = true, note = "" }) {
    const layer = { id: this.nextId++, name, parts, base, visible, note,
                    color: color || PALETTE[this.nextColor++ % PALETTE.length] };
    layer.stats = this.statsOf(layer);
    this.layers.push(layer);
    return layer;
  }

  removeLayer(layer) {
    for (const p of layer.parts) {
      if (p.kind === "vec") { this.gl.deleteTexture(p.selTex.tex); freeTarget(this.gl, p.clip); }
      else freeTarget(this.gl, p.field);
    }
    this.layers = this.layers.filter(l => l !== layer);
  }

  // Counts and measures of a layer, for the rack.
  statsOf(layer) {
    const out = { groups: [], area: 0, hasArea: false };
    for (const p of layer.parts) {
      if (p.kind === "area") { out.area += this.areaOf(p.field); out.hasArea = true; continue; }
      let count = 0, measure = 0;
      for (let f = 0; f < p.base.n; f++) {
        if (!p.sel[f]) continue;
        count++;
        measure += p.inside ? p.inside[f] : p.base.measure[f];
      }
      out.groups.push({ base: p.base, count, measure: p.inside && !this.canSum ? NaN : measure, cut: !!p.clip });
    }
    return out;
  }

  // ---- building blocks ----

  newField() { return target(this.gl, this.W, this.H, "R16F", { filter: this.gl.LINEAR }); }

  pass(prog, dst, set) {
    const gl = this.gl;
    bindTarget(gl, dst);
    gl.disable(gl.BLEND);                       // the map is drawn with blending on; a pass must not be
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(prog.prog);
    set(prog.u);
    drawFull(gl);
  }

  vecUniforms(u, part) {
    const gl = this.gl;
    bindTex(gl, 0, part ? part.selTex : this.white, u.uSel);
    if (u.uClip) bindTex(gl, 1, part && part.clip ? part.clip : this.white, u.uClip);
    if (u.uHasClip) gl.uniform1f(u.uHasClip, part && part.clip ? 1 : 0);
    if (u.uExtent) gl.uniform2fv(u.uExtent, this.extent);
    if (u.uCell) gl.uniform1f(u.uCell, this.cell);
  }

  // Flood the grid from a layer. Afterwards every cell within `reach` metres holds the
  // vector to the nearest point of the layer's lines, points and edges, and this.mask
  // says which cells lie inside it. Returns the texture that holds the vectors.
  flood(layer, reach) {
    const gl = this.gl;
    const draw = (prog, part, m, mode) => {
      gl.useProgram(prog.prog);
      this.vecUniforms(prog.u, part);
      if (prog.u.uHalf) gl.uniform1f(prog.u.uHalf, this.cell);
      gl.bindVertexArray(m.vao);
      gl.drawArrays(mode, 0, m.count);
    };
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    // inside or not
    bindTarget(gl, this.mask);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const part of layer.parts) {
      if (part.kind === "area") {
        gl.useProgram(this.p.maskArea.prog);
        bindTex(gl, 2, part.field, this.p.maskArea.u.uField);
        drawFull(gl);
      } else if (part.base.geom === "polygon") draw(this.p.maskFill, part, part.base.tri, gl.TRIANGLES);
    }

    // seeds: where several fall in a cell the depth test keeps the nearest
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.seedFb);
    gl.viewport(0, 0, this.W, this.H);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.clearColor(FAR, FAR, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const edgeOf = (field, cut) => {
      const u = this.p.seedArea.u;
      gl.useProgram(this.p.seedArea.prog);
      bindTex(gl, 2, field, u.uField);
      bindTex(gl, 3, this.mask, u.uMask);
      gl.uniform1f(u.uCell, this.cell);
      gl.uniform1f(u.uCut, cut ? 1 : 0);
      gl.uniform2fv(u.uExtent, this.extent);
      drawFull(gl);
    };
    for (const part of layer.parts) {
      if (part.kind === "area") { edgeOf(part.field, false); continue; }
      const b = part.base;
      if (b.geom === "point") draw(this.p.seedPt, part, b.pts, gl.POINTS);
      else draw(this.p.seedSeg, part, b.seg, gl.TRIANGLES);
      if (b.geom === "polygon" && part.clip) edgeOf(part.clip, true);      // the cut edge of cut footprints
    }
    gl.disable(gl.DEPTH_TEST);

    const cells = Math.max(1, reach / this.cell), cap = Math.max(this.W, this.H) / 2;
    let step = 1;
    while (step < cells && step < cap) step *= 2;
    let src = this.seedA, dst = this.seedB, passes = 0;
    const steps = [];
    for (let s = step; s >= 1; s /= 2) steps.push(s);
    steps.push(1);
    for (const s of steps) {
      this.pass(this.p.jfa, dst, u => { bindTex(gl, 0, src, u.uSeed); gl.uniform1f(u.uStep, s); gl.uniform1f(u.uCell, this.cell); });
      [src, dst] = [dst, src];
      passes++;
    }
    this.steps.push(`${passes} flood passes`);
    return src;
  }

  // Distance to a layer, less d, as a new field.
  distanceField(layer, d, reach) {
    const seed = this.flood(layer, reach), gl = this.gl, f = this.newField();
    this.pass(this.p.field, f, u => { bindTex(gl, 0, seed, u.uSeed); bindTex(gl, 1, this.mask, u.uMask); gl.uniform1f(u.uD, d); });
    return f;
  }

  combine(a, b, mode) {
    const gl = this.gl, f = this.newField();
    this.pass(this.p.combine, f, u => { bindTex(gl, 0, a, u.uA); bindTex(gl, 1, b || a, u.uB); gl.uniform1f(u.uMode, mode); });
    return f;
  }

  // For each feature of a part: the measure and the number of its sample points inside a field.
  tally(part, field) {
    const gl = this.gl, b = part.base, rows = Math.ceil(b.n / TABLE_W);
    if (!b.table) b.table = target(gl, TABLE_W, rows, this.canSum ? "RGBA32F" : "RGBA8");
    bindTarget(gl, b.table);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const u = this.p.table.u;
    gl.useProgram(this.p.table.prog);
    bindTex(gl, 0, part.selTex, u.uSel);
    bindTex(gl, 1, part.clip || this.white, u.uClip);
    bindTex(gl, 2, field, u.uField);
    gl.uniform1f(u.uHasClip, part.clip ? 1 : 0);
    gl.uniform2fv(u.uExtent, this.extent);
    gl.uniform2f(u.uTable, TABLE_W, rows);
    gl.bindVertexArray(b.samples.vao);
    gl.drawArrays(gl.POINTS, 0, b.samples.count);
    gl.disable(gl.BLEND);
    const inside = new Float32Array(b.n), hits = new Float32Array(b.n);
    if (this.canSum) {
      const px = new Float32Array(TABLE_W * rows * 4);
      gl.readPixels(0, 0, TABLE_W, rows, gl.RGBA, gl.FLOAT, px);
      for (let f = 0; f < b.n; f++) { inside[f] = px[4 * f]; hits[f] = px[4 * f + 1]; }
    } else {
      const px = new Uint8Array(TABLE_W * rows * 4);
      gl.readPixels(0, 0, TABLE_W, rows, gl.RGBA, gl.UNSIGNED_BYTE, px);
      for (let f = 0; f < b.n; f++) hits[f] = px[4 * f + 1];
    }
    this.steps.push(`${b.samples.count.toLocaleString("en")} sample points`);
    return { inside, hits };
  }

  areaOf(field) {
    const gl = this.gl, r = this.reduced;
    this.pass(this.p.reduce, r, u => bindTex(gl, 0, field, u.uField));
    const px = new Float32Array(r.w * r.h * 4);
    gl.readPixels(0, 0, r.w, r.h, gl.RGBA, gl.FLOAT, px);
    let n = 0;
    for (let i = 0; i < px.length; i += 4) n += px[i];
    return n * this.cell * this.cell;
  }

  // Run fn with a timer around it. The time includes reading results back.
  run(fn) {
    this.steps = [];
    const t0 = performance.now();
    const layer = fn();
    this.gl.finish();
    return { layer, ms: performance.now() - t0, steps: this.steps };
  }

  // ---- the four operations ----

  // Keep the features of a layer for which keep(base, f) is true. No card needed.
  selectWhere(layer, keep, name) {
    const src = layer.parts[0], sel = new Uint8Array(src.base.n);
    for (let f = 0; f < src.base.n; f++) sel[f] = src.sel[f] && keep(src.base, f) ? 1 : 0;
    this.steps.push("a filter in JavaScript");
    return this.addLayer({ name, parts: [this.vecPart(src.base, sel, src.clip ? this.combine(src.clip, null, 0) : null, src.inside)] });
  }

  // Keep the features of a layer that come within d metres of another layer.
  selectNear(layer, other, d, name) {
    const field = this.distanceField(other, d, d + 3 * this.cell);
    const out = this.keepInside(layer, field, name);
    freeTarget(this.gl, field);
    return out;
  }

  // Keep the features of a layer that touch a box, given by two corners in metres.
  selectBox(layer, x0, y0, x1, y1, name) {
    const gl = this.gl, field = this.newField();
    bindTarget(gl, field);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.boxMesh.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1]), gl.DYNAMIC_DRAW);
    gl.useProgram(this.p.flat.prog);
    gl.uniform2fv(this.p.flat.u.uExtent, this.extent);
    gl.uniform1f(this.p.flat.u.uVal, -1);
    gl.bindVertexArray(this.boxMesh.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    const out = this.keepInside(layer, field, name);
    freeTarget(gl, field);
    return out;
  }

  keepInside(layer, field, name) {
    const src = layer.parts[0], { hits } = this.tally(src, field), sel = new Uint8Array(src.base.n);
    for (let f = 0; f < src.base.n; f++) sel[f] = src.sel[f] && hits[f] > 0 ? 1 : 0;
    return this.addLayer({ name, parts: [this.vecPart(src.base, sel, src.clip ? this.combine(src.clip, null, 0) : null, src.inside)] });
  }

  // The area within d metres of a layer.
  buffer(layer, d, name) {
    const field = this.distanceField(layer, d, d + 3 * this.cell);
    return this.addLayer({ name, parts: [{ kind: "area", field }] });
  }

  // Cut a layer to the shape of another.
  clip(layer, mask, name) {
    const gl = this.gl, M = this.distanceField(mask, 0, 4 * this.cell), parts = [];
    for (const p of layer.parts) {
      if (p.kind === "area") { parts.push({ kind: "area", field: this.combine(p.field, M, 2) }); continue; }
      const { inside, hits } = this.tally(p, M), sel = new Uint8Array(p.base.n);
      for (let f = 0; f < p.base.n; f++) sel[f] = p.sel[f] && hits[f] > 0 ? 1 : 0;
      parts.push(this.vecPart(p.base, sel, p.clip ? this.combine(p.clip, M, 2) : this.combine(M, null, 0), inside));
    }
    freeTarget(gl, M);
    return this.addLayer({ name, parts });
  }

  // Combine two layers into one. Areas dissolve together; whole feature sets of the same base are joined.
  merge(a, b, name) {
    const parts = [];
    let area = null;
    for (const p of [...a.parts, ...b.parts]) {
      if (p.kind === "area") {
        const next = area ? this.combine(area, p.field, 1) : this.combine(p.field, null, 0);
        freeTarget(this.gl, area);
        area = next;
        continue;
      }
      const same = parts.find(q => q.kind === "vec" && q.base === p.base && !q.clip && !p.clip);
      if (same) {
        for (let f = 0; f < p.base.n; f++) same.sel[f] = same.sel[f] || p.sel[f];
        continue;
      }
      parts.push({ kind: "vec", base: p.base, sel: Uint8Array.from(p.sel), clip: p.clip ? this.combine(p.clip, null, 0) : null, inside: p.inside });
    }
    const out = parts.map(p => this.vecPart(p.base, p.sel, p.clip, p.inside));
    if (area) out.push({ kind: "area", field: area });
    this.steps.push(area ? "areas dissolved on the card" : "feature sets joined");
    return this.addLayer({ name, parts: out });
  }

  // ---- drawing ----

  draw(view) {
    const gl = this.gl, dpr = view.dpr;
    bindTarget(gl, null);
    gl.viewport(0, 0, view.w, view.h);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0.016, 0.027, 0.030, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const V = [view.cx, view.cy, 2 * view.scale / view.w, 2 * view.scale / view.h];
    const vec = (prog, part, m, mode, color, extra) => {
      gl.useProgram(prog.prog);
      this.vecUniforms(prog.u, part);
      gl.uniform4fv(prog.u.uView, V);
      gl.uniform4fv(prog.u.uColor, color);
      if (prog.u.uViewport) gl.uniform2f(prog.u.uViewport, view.w, view.h);
      if (extra) extra(prog.u);
      gl.bindVertexArray(m.vao);
      gl.drawArrays(mode, 0, m.count);
    };
    vec(this.p.fill, null, this.land, gl.TRIANGLES, [0.043, 0.071, 0.066, 1]);
    vec(this.p.seg, null, this.coast, gl.TRIANGLES, [0.11, 0.58, 0.50, 0.9], u => gl.uniform1f(u.uWidth, 1.2 * dpr));

    for (const layer of this.layers) {
      if (!layer.visible) continue;
      const dim = layer.base ? 0.8 : 1;
      for (const p of layer.parts) {
        if (p.kind === "area") {
          gl.useProgram(this.p.area.prog);
          const u = this.p.area.u;
          bindTex(gl, 2, p.field, u.uField);
          gl.uniform4fv(u.uView, V);
          gl.uniform4fv(u.uColor, hex(layer.color, 1));
          gl.uniform2fv(u.uExtent, this.extent);
          gl.uniform1f(u.uPx, 1 / view.scale);
          drawFull(gl);
          continue;
        }
        const b = p.base;
        if (b.geom === "polygon") {
          vec(this.p.fill, p, b.tri, gl.TRIANGLES, hex(layer.color, 0.5 * dim));
          vec(this.p.seg, p, b.seg, gl.TRIANGLES, hex(layer.color, 0.95 * dim), u => gl.uniform1f(u.uWidth, 1.0 * dpr));
        } else if (b.geom === "line") {
          vec(this.p.seg, p, b.seg, gl.TRIANGLES, hex(layer.color, dim), u => gl.uniform1f(u.uWidth, (layer.base ? 1.3 : 2.4) * dpr));
        } else {
          vec(this.p.pt, p, b.pts, gl.POINTS, hex(layer.color, 1), u => gl.uniform1f(u.uSize, (layer.base ? 6 : 8) * dpr));
        }
      }
    }    gl.disable(gl.BLEND);
  }

  // ---- saving ----

  toGeoJSON(layer) {
    const gl = this.gl, city = this.city, features = [];
    const ll = (x, y) => city.lonlat(x, y).map(v => Math.round(v * 1e7) / 1e7);      // about a centimetre
    for (const p of layer.parts) {
      if (p.kind === "vec") {
        for (let f = 0; f < p.base.n; f++) {
          if (!p.sel[f]) continue;
          const props = { layer: layer.name, kind: p.base.label.toLowerCase(), ...p.base.props(f) };
          if (p.inside && this.canSum) props[p.base.geom === "polygon" ? "inside_m2" : p.base.geom === "line" ? "inside_m" : "inside"] = Math.round(p.inside[f] * 10) / 10;
          features.push({ type: "Feature", properties: props, geometry: p.base.geometry(f, ll) });
        }
        continue;
      }
      if (!this.encoded) this.encoded = target(gl, this.W, this.H, "RGBA8");
      this.pass(this.p.encode, this.encoded, u => { bindTex(gl, 0, p.field, u.uField); gl.uniform1f(u.uCell, this.cell); });
      const px = new Uint8Array(this.W * this.H * 4);
      gl.readPixels(0, 0, this.W, this.H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const polys = traceField(px, this.W, this.H, this.cell);
      if (polys.length) {
        features.push({
          type: "Feature",
          properties: { layer: layer.name, kind: "area", area_m2: Math.round(this.areaOf(p.field)), grid_m: this.cell },
          geometry: { type: "MultiPolygon", coordinates: polys.map(rings => rings.map(r => r.map(([x, y]) => ll(x, y)))) },
        });
      }
    }
    return {
      type: "FeatureCollection", name: layer.name,
      source: `Overture Maps ${city.meta.overture_release}, © OpenStreetMap contributors, Microsoft; ODbL`,
      features,
    };
  }
}

// ---- base layers -------------------------------------------------------------------

function withZero(xy) {
  const out = new Float32Array(xy.length / 2 * 3);
  for (let i = 0; i < xy.length / 2; i++) { out[3 * i] = xy[2 * i]; out[3 * i + 1] = xy[2 * i + 1]; }
  return out;
}

// Line pieces [ax, ay, bx, by, ...] as quads the shaders can widen: ax, ay, bx, by, corner, feature.
function segQuads(segs, fids) {
  const n = segs.length / 4, out = new Float32Array(n * 36);
  for (let i = 0, o = 0; i < n; i++) {
    for (const c of [0, 2, 1, 1, 2, 3]) {
      out[o++] = segs[4 * i]; out[o++] = segs[4 * i + 1]; out[o++] = segs[4 * i + 2]; out[o++] = segs[4 * i + 3];
      out[o++] = c; out[o++] = fids ? fids[i] : 0;
    }
  }
  return out;
}

function buildBases(gl, city) {
  const B = city.buildings, L = city.links, N = city.nodes, P = city.pois;
  const enumField = (key, label, values, get) => ({ key, label, type: "enum", values, get });
  const numField = (key, label, get, blank) => ({ key, label, type: "num", get, blank });   // blank: the value that means "not mapped"
  const textField = (key, label, get) => ({ key, label, type: "text", get });
  const props = (base, f) => Object.fromEntries(base.fields.map(fd => [fd.key, fd.get(f)]).filter(([, v], i) => v !== "" && v != null && v !== base.fields[i].blank));

  // --- buildings
  const tri = new Float32Array(B.tri.length * 3), bSegs = [], bFids = [], bSamples = [];
  let o = 0;
  for (let b = 0; b < B.n; b++) {
    for (let t = B.bTri[b] * 3; t < B.bTri[b + 1] * 3; t++) { const v = B.tri[t]; tri[o++] = B.xy[2 * v]; tri[o++] = B.xy[2 * v + 1]; tri[o++] = b; }
    const edges = [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let r = B.bRing[b]; r < B.bRing[b + 1]; r++) {
      const v0 = B.ringStart[r], v1 = B.ringStart[r + 1];
      for (let v = v0; v < v1; v++) {
        const w = v + 1 < v1 ? v + 1 : v0, ax = B.xy[2 * v], ay = B.xy[2 * v + 1], bx = B.xy[2 * w], by = B.xy[2 * w + 1];
        bSegs.push(ax, ay, bx, by); bFids.push(b);
        edges.push(ax, ay, bx, by);
        bSamples.push(ax, ay, b, 0);                       // corners count as touching, but carry no area
        x0 = Math.min(x0, ax); y0 = Math.min(y0, ay); x1 = Math.max(x1, ax); y1 = Math.max(y1, ay);
      }
    }
    // lattice points inside the footprint share its area between them
    const inside = [];
    for (let y = Math.ceil(y0 / SAMPLE_M) * SAMPLE_M; y <= y1; y += SAMPLE_M) {
      for (let x = Math.ceil(x0 / SAMPLE_M) * SAMPLE_M; x <= x1; x += SAMPLE_M) {
        let c = false;
        for (let e = 0; e < edges.length; e += 4) {
          const ay = edges[e + 1], by = edges[e + 3];
          if ((ay > y) !== (by > y) && x < edges[e] + (y - ay) / (by - ay) * (edges[e + 2] - edges[e])) c = !c;
        }
        if (c) inside.push(x, y);
      }
    }
    if (!inside.length) inside.push(B.cx[b], B.cy[b]);
    const w = B.area[b] / (inside.length / 2);
    for (let i = 0; i < inside.length; i += 2) bSamples.push(inside[i], inside[i + 1], b, w);
  }
  const bClasses = [...B.classes, "not mapped"];
  const buildings = {
    key: "buildings", label: "Buildings", one: "building", geom: "polygon", n: B.n, color: "#93a39e", unit: "area",
    tri: mesh(gl, tri, [[0, 3]]), seg: mesh(gl, segQuads(bSegs, bFids), [[0, 4], [1, 2]]),
    samples: mesh(gl, new Float32Array(bSamples), [[0, 4]]), measure: B.area,
    fields: [
      enumField("class", "Class", bClasses, f => B.cls[f] < 0 ? "not mapped" : B.classes[B.cls[f]]),
      numField("height_m", "Height, m", f => Math.round(B.h[f] * 10) / 10),
      enumField("height_from", "Height comes from", HEIGHT_SOURCE, f => HEIGHT_SOURCE[B.hs[f]]),
      numField("floors", "Floors mapped", f => B.floors[f], 0),
      numField("area_m2", "Footprint, m²", f => Math.round(B.area[f] * 10) / 10),
      enumField("drawn_by", "Footprint from", FOOTPRINT_SOURCE, f => FOOTPRINT_SOURCE[B.src[f]]),
      textField("name", "Name", f => B.names[f] || ""),
    ],
    geometry(f, ll) {
      const rings = [];
      for (let r = B.bRing[f]; r < B.bRing[f + 1]; r++) {
        const ring = [];
        for (let v = B.ringStart[r]; v < B.ringStart[r + 1]; v++) ring.push(ll(B.xy[2 * v], B.xy[2 * v + 1]));
        ring.push(ring[0]);
        rings.push(ring);
      }
      return { type: "Polygon", coordinates: rings };
    },
  };
  buildings.props = f => ({ id: B.id[f], ...props(buildings, f) });

  // --- roads
  const rSegs = [], rFids = [], rSamples = [];
  for (let l = 0; l < L.n; l++) {
    for (let v = L.start[l]; v < L.start[l + 1] - 1; v++) {
      const ax = L.xy[2 * v], ay = L.xy[2 * v + 1], bx = L.xy[2 * v + 2], by = L.xy[2 * v + 3], len = Math.hypot(bx - ax, by - ay);
      rSegs.push(ax, ay, bx, by); rFids.push(l);
      const m = Math.max(1, Math.round(len / SAMPLE_M));
      for (let k = 0; k < m; k++) { const t = (k + 0.5) / m; rSamples.push(ax + (bx - ax) * t, ay + (by - ay) * t, l, len / m); }
    }
  }
  const surfaces = [...L.surfaces, "not mapped"];
  const roads = {
    key: "roads", label: "Roads", one: "road link", geom: "line", n: L.n, color: "#3f7f73", unit: "length",
    seg: mesh(gl, segQuads(rSegs, rFids), [[0, 4], [1, 2]]), samples: mesh(gl, new Float32Array(rSamples), [[0, 4]]), measure: L.length,
    fields: [
      enumField("class", "Class", [...L.classes], f => L.classes[L.cls[f]]),
      textField("name", "Name", f => L.name[f] >= 0 ? L.names[L.name[f]] : ""),
      enumField("surface", "Surface", surfaces, f => L.surf[f] < 0 ? "not mapped" : L.surfaces[L.surf[f]]),
      numField("speed_limit_kmh", "Speed limit, km/h", f => L.kmh[f], 0),
      numField("length_m", "Length, m", f => Math.round(L.length[f] * 10) / 10),
      enumField("open_to_cars", "Open to cars", ["yes", "no"], f => L.drive[f] ? "yes" : "no"),
    ],
    geometry(f, ll) {
      const line = [];
      for (let v = L.start[f]; v < L.start[f + 1]; v++) line.push(ll(L.xy[2 * v], L.xy[2 * v + 1]));
      return { type: "LineString", coordinates: line };
    },
  };
  roads.props = f => ({ id: L.ids[L.seg[f]], ...props(roads, f) });

  // --- intersections: connectors where three or more drivable links meet
  const jn = [];
  for (let n = 0; n < N.n; n++) if (N.deg[n] >= 3) jn.push(n);
  const jPts = new Float32Array(jn.length * 3), jSamples = new Float32Array(jn.length * 4);
  jn.forEach((n, i) => { jPts.set([N.xy[2 * n], N.xy[2 * n + 1], i], 3 * i); jSamples.set([N.xy[2 * n], N.xy[2 * n + 1], i, 1], 4 * i); });
  const streetsAt = i => [...new Set(N.links[jn[i]].map(c => L.name[c.link] >= 0 ? latinName(L.names[L.name[c.link]]) : "").filter(Boolean))].join(" × ");
  const junctions = {
    key: "junctions", label: "Intersections", one: "intersection", geom: "point", n: jn.length, color: "#e6dfcf", unit: "count",
    pts: mesh(gl, jPts, [[0, 3]]), samples: mesh(gl, jSamples, [[0, 4]]), measure: new Float32Array(jn.length).fill(1),
    fields: [
      numField("streets_meeting", "Streets meeting", i => N.deg[jn[i]]),
      textField("streets", "Street names", streetsAt),
    ],
    geometry: (i, ll) => ({ type: "Point", coordinates: ll(N.xy[2 * jn[i]], N.xy[2 * jn[i] + 1]) }),
  };
  junctions.props = f => props(junctions, f);

  // --- places
  const pPts = new Float32Array(P.n * 3), pSamples = new Float32Array(P.n * 4);
  for (let i = 0; i < P.n; i++) { pPts.set([P.xy[2 * i], P.xy[2 * i + 1], i], 3 * i); pSamples.set([P.xy[2 * i], P.xy[2 * i + 1], i, 1], 4 * i); }
  const words = s => s.replace(/_/g, " ");
  const places = {
    key: "places", label: "Places", one: "place", geom: "point", n: P.n, color: "#ffb224", unit: "count",
    pts: mesh(gl, pPts, [[0, 3]]), samples: mesh(gl, pSamples, [[0, 4]]), measure: new Float32Array(P.n).fill(1),
    fields: [
      enumField("category", "Category", P.cats.map(words).sort(), i => words(P.cats[P.cat[i]])),
      textField("name", "Name", i => P.name[i]),
      numField("confidence", "Confidence, 0 to 1", i => Math.round(P.conf[i] * 100) / 100),
    ],
    geometry: (i, ll) => ({ type: "Point", coordinates: ll(P.xy[2 * i], P.xy[2 * i + 1]) }),
  };
  places.props = f => ({ id: P.id[f], ...props(places, f) });

  return { buildings, roads, junctions, places };
}
