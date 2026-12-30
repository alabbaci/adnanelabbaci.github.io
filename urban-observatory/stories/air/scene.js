/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* One city, three rulebooks.
   Dakhla's annual PM2.5 by district (SatPM2.5 V6.GL.03, a 0.01° satellite-derived grid, 2020–2024, from
   the platform's own dataset) rises as solid blocks on an honest zero-based scale; then one sheet of light descends
   through three official limits — EU 2030 (10 µg/m³), US EPA (9), WHO guideline (5) — and every
   district whose block pierces the sheet turns red, its exceedance glowing above the line.
   ?t=N freezes the clock at N s · ?lang=ar Arabic labels · ?clean hides the corners. */

import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

const DATA = "../../data/";
const CITY = DATA + "cities/dakhla/";
const Q = new URLSearchParams(location.search);
if (Q.has("clean")) document.body.classList.add("clean");
const FILM = Q.has("film");                     // ?film: frame-exact fades and the opening title, for the rendered video
if (FILM) document.body.classList.add("film", "clean");
const LANG = (() => { const q = Q.get("lang"); if (q === "ar" || q === "en") return q; try { return localStorage.getItem("uo_lang") === "ar" ? "ar" : "en"; } catch { return "en"; } })();
document.documentElement.lang = LANG; document.documentElement.dir = LANG === "ar" ? "rtl" : "ltr";
const YEARS = ["2020", "2021", "2022", "2023", "2024"];
const $ = (s) => document.querySelector(s);
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const easeOut = (x) => 1 - Math.pow(1 - clamp01(x), 3);
const easeIO = (x) => { x = clamp01(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const lerp = (a, b, k) => a + (b - a) * k;
const span = (t, a, b) => clamp01((t - a) / (b - a));
const yieldFrame = () => new Promise((r) => setTimeout(r, 0));

/* ---------- data ---------- */
const [areas, land, ws, water, roads, baseMeta] = await Promise.all([
  fetch(CITY + "areas.geojson").then((r) => r.json()),
  fetch(CITY + "land.geojson").then((r) => r.json()),
  fetch(DATA + "seed_workspace.json").then((r) => r.json()),
  fetch(CITY + "layers/twin/water.json").then((r) => r.json()),
  fetch(CITY + "layers/twin/roads.json").then((r) => r.json()),
  fetch(CITY + "layers/twin/basemap.json").then((r) => r.json()),
]);
const dakhla = ws.cities.find((c) => c.id === "dakhla");
const district = new Map();
for (const a of dakhla.areas) {
  const pm = YEARS.map((y) => dakhla.values[y]?.[a.id]?.VAR_PM25_ANNUAL?.value ?? null);
  const full = LANG === "ar" ? a.name_ar : a.name_en;
  district.set(a.id, { id: a.id, name: full.split(/[،,]/)[0].trim(), borough: LANG === "ar" ? a.borough_ar : a.borough_en, pop: dakhla.values["2024"][a.id].VAR_POP_TOTAL.value, pm });
}
const cityPM = YEARS.map((y) => dakhla.values[y].city.VAR_PM25_ANNUAL.value);
const POP = [...district.values()].reduce((s, d) => s + d.pop, 0);
// the district each rulebook names: the highest; the closest call above the US line (5,000+ residents); the cleanest
const CALLIDS = (() => {
  const all = [...district.values()], v = (d) => d.pm[4];
  const hi = all.reduce((a, b) => (v(b) > v(a) ? b : a));
  const close = all.filter((d) => d.pop >= 5000 && v(d) > 9).reduce((a, b) => (v(b) < v(a) ? b : a));
  const lo = all.reduce((a, b) => (v(b) < v(a) ? b : a));
  return [hi.id, close.id, lo.id];
})();

/* ---------- projection: metres east / north of the districts' centre; three: x east, y up, z south ---------- */
let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
const polysOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
for (const f of areas.features) for (const p of polysOf(f.geometry)) for (const [x, y] of p[0]) {
  x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
}
const LON0 = (x0 + x1) / 2, LAT0 = (y0 + y1) / 2;
const KX = Math.cos(LAT0 * Math.PI / 180) * 111320, KY = 110574;
const P = ([lon, lat]) => [(lon - LON0) * KX, (lat - LAT0) * KY];          // → [east, north]
const decode = (o, a) => { const out = []; for (let i = 0; i < a.length; i += 2) out.push(P([o[0] + a[i] / 1e5, o[1] + a[i + 1] / 1e5])); return out; };
const BOX = { w: (x1 - x0) * KX, d: (y1 - y0) * KY };
const ringArea = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return a / 2; };

/* ---------- renderer, night sky ---------- */
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.18;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
{
  const c = document.createElement("canvas"); c.width = 4; c.height = 512;
  const x = c.getContext("2d"), g = x.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, "#0b1430"); g.addColorStop(0.42, "#18264c"); g.addColorStop(0.6, "#2c3866"); g.addColorStop(0.7, "#584a7c"); g.addColorStop(0.76, "#8a6482"); g.addColorStop(1, "#262a44");
  x.fillStyle = g; x.fillRect(0, 0, 4, 512);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  scene.background = tex;
}
const FOG = new THREE.Color("#252c4c");
const PORTRAIT = innerHeight > innerWidth;          // the 4:5 film: number on top, city in the middle, gauge across the bottom
document.body.classList.toggle("portrait", PORTRAIT);
const camera = new THREE.PerspectiveCamera(PORTRAIT ? 34 : 30, innerWidth / innerHeight, 50, 90000);

const FOG_GLSL = `uniform vec3 uFog; uniform vec2 uFogR; varying float vDepth;
  vec3 fogged(vec3 c) { return mix(c, uFog, smoothstep(uFogR.x, uFogR.y, vDepth)); }`;
const fogU = { uFog: { value: FOG }, uFogR: { value: new THREE.Vector2(26000, 70000) } };

/* ---------- ground: the baked basemap, graded to night ---------- */
{
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = CITY + "layers/twin/basemap.jpg"; });
  const tex = new THREE.Texture(img); tex.needsUpdate = true; tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const [w, s, e, n] = baseMeta.bounds, merc = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...fogU, uMap: { value: tex }, uLL: { value: new THREE.Vector4(LON0, LAT0, KX, KY) }, uBox: { value: new THREE.Vector4(w, e, merc(s), merc(n)) }, uCoast: { value: new THREE.Vector4(...baseMeta.coast) } },
    vertexShader: `varying vec2 vP; varying float vDepth;
      void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vP = wp.xz; vec4 mv = viewMatrix * wp; vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform sampler2D uMap; uniform vec4 uLL, uBox, uCoast; varying vec2 vP; ${FOG_GLSL}
      void main() {
        float lon = uLL.x + vP.x / uLL.z, lat = uLL.y - vP.y / uLL.w;
        float my = log(tan(0.7853981634 + radians(lat) * 0.5));
        vec2 uv = vec2((lon - uBox.x) / (uBox.y - uBox.x), (my - uBox.z) / (uBox.w - uBox.z));
        vec3 b = texture2D(uMap, clamp(uv, 0.0, 1.0)).rgb;
        // past the picture: sea west of the coast's straight line, desert east of it
        float shore = uCoast.x + (lat - uCoast.y) * (uCoast.z - uCoast.x) / (uCoast.w - uCoast.y);
        float inside = smoothstep(0.0, 0.06, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
        b = mix(mix(vec3(0.70, 0.50, 0.30), vec3(0.003, 0.010, 0.010), smoothstep(0.004, -0.004, lon - shore)), b, inside);
        float l = dot(b, vec3(0.3, 0.59, 0.11));
        vec3 c = vec3(0.030, 0.040, 0.075) + b * 0.15 + l * vec3(0.045, 0.065, 0.110);
        gl_FragColor = vec4(fogged(c), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  mat.depthWrite = false;   // the flat water lies 0.6 m above: drawn over it, never fighting it for depth
  const g = new THREE.Mesh(new THREE.PlaneGeometry(160000, 160000).rotateX(-Math.PI / 2), mat);
  g.renderOrder = -1;
  scene.add(g);
}

/* flat polygons (rows of rings in twin encoding) → one geometry at height y */
function flatPolys(rows, o, y) {
  const shapes = [];
  for (const rings of rows) {
    let outer = decode(o, rings[0]).map(([a, b]) => new THREE.Vector2(a, b));
    if (outer.length < 3) continue;
    if (THREE.ShapeUtils.isClockWise(outer)) outer.reverse();
    const s = new THREE.Shape(outer);
    for (const h of rings.slice(1)) { let hp = decode(o, h).map(([a, b]) => new THREE.Vector2(a, b)); if (hp.length < 3) continue; if (!THREE.ShapeUtils.isClockWise(hp)) hp.reverse(); s.holes.push(new THREE.Path(hp)); }
    shapes.push(s);
  }
  return new THREE.ShapeGeometry(shapes).rotateX(-Math.PI / 2).translate(0, y, 0);
}

/* water: dark glass that holds a little of the sky */
{
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...fogU },
    vertexShader: `varying float vDepth; varying vec3 vW; void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; vec4 mv = viewMatrix * wp; vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `${FOG_GLSL} varying vec3 vW;
      void main() { vec3 v = normalize(cameraPosition - vW); float fr = pow(1.0 - max(v.y, 0.0), 4.0);
        vec3 c = mix(vec3(0.006, 0.012, 0.028), vec3(0.16, 0.12, 0.24), fr);
        gl_FragColor = vec4(fogged(c), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  scene.add(new THREE.Mesh(flatPolys(water.p, water.o, 0.6), mat));
}

/* roads: threads of sodium light */
{
  const pos = [], col = [];
  const tone = [[1.0, 0.62, 0.28, 0.9], [1.0, 0.6, 0.3, 0.6], [0.95, 0.62, 0.36, 0.38], [0.8, 0.6, 0.45, 0.2], [0.7, 0.6, 0.5, 0.12]];
  for (const [cls, , arr] of roads.r) {
    const pts = decode(roads.o, arr), t = tone[Math.min(cls, 4)];
    for (let i = 0; i < pts.length - 1; i++) {
      pos.push(pts[i][0], 1.2, -pts[i][1], pts[i + 1][0], 1.2, -pts[i + 1][1]);
      col.push(t[0] * t[3], t[1] * t[3], t[2] * t[3], t[0] * t[3], t[1] * t[3], t[2] * t[3]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  const m = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
  m.renderOrder = 1;
  scene.add(m);
}

/* ---------- buildings: every footprint of the twin, lit from inside ---------- */
const bldMat = new THREE.ShaderMaterial({
  uniforms: { ...fogU, uDim: { value: 1 } },
  vertexShader: `attribute vec2 aL; varying vec2 vL; varying float vDepth; varying float vH;
    void main() { vL = aL; vH = position.y; vec4 wp = modelMatrix * vec4(position, 1.0); vec4 mv = viewMatrix * wp; vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `${FOG_GLSL} varying vec2 vL; varying float vH; uniform float uDim;
    void main() {
      float roof = vL.x, lit = vL.y;
      vec3 wall = vec3(0.030, 0.034, 0.050) + vec3(1.0, 0.66, 0.36) * lit * 0.55;
      vec3 top = vec3(0.045, 0.050, 0.075) + vec3(1.0, 0.75, 0.5) * lit * 0.10;
      vec3 c = mix(wall, top, roof) * uDim;
      gl_FragColor = vec4(fogged(c), 1.0);
      #include <colorspace_fragment>
    }`,
  side: THREE.DoubleSide,
});
async function buildDistrict(id) {
  const data = await fetch(CITY + `layers/buildings/${id}.json`).then((r) => r.json());
  const prepared = []; let nv = 0, ni = 0, tY = performance.now();
  for (let bi = 0; bi < data.b.length; bi++) {
    const row = data.b[bi];
    let outer = decode(data.o, row[1]).map(([a, b]) => new THREE.Vector2(a, b));
    if (outer.length < 3) continue;
    if (THREE.ShapeUtils.isClockWise(outer)) outer.reverse();
    const holes = row.slice(2).map((r) => decode(data.o, r).map(([a, b]) => new THREE.Vector2(a, b))).filter((r) => r.length >= 3).map((r) => (THREE.ShapeUtils.isClockWise(r) ? r : r.reverse()));
    let tris; try { tris = THREE.ShapeUtils.triangulateShape(outer, holes); } catch { continue; }
    const rings = [outer, ...holes]; let edges = 0; for (const r of rings) edges += r.length;
    const h = Math.max(3, row[0]);
    const r = Math.abs(Math.sin(bi * 12.9898 + data.o[0] * 78.233) * 43758.5453) % 1;
    prepared.push({ h, rings, tris, lit: 0.08 + 0.55 * r * r + Math.min(0.25, h / 160) });
    nv += rings.reduce((s, q) => s + q.length, 0) + edges * 4; ni += tris.length * 3 + edges * 6;
    if (performance.now() - tY > 24) { await yieldFrame(); tY = performance.now(); }
  }
  const pos = new Float32Array(nv * 3), al = new Uint8Array(nv * 2), idx = new Uint32Array(ni);
  let v = 0, k = 0;
  for (const b of prepared) {
    const base = v, L = Math.round(b.lit * 255);
    for (const r of b.rings) for (const p of r) { pos.set([p.x, b.h, -p.y], v * 3); al.set([255, L], v * 2); v++; }
    for (const t of b.tris) { idx[k++] = base + t[0]; idx[k++] = base + t[1]; idx[k++] = base + t[2]; }
    for (const r of b.rings) for (let i = 0; i < r.length; i++) {
      const a = r[i], c = r[(i + 1) % r.length], w0 = v;
      pos.set([a.x, 0, -a.y, c.x, 0, -c.y, a.x, b.h, -a.y, c.x, b.h, -c.y], v * 3);
      al.set([0, Math.round(L * 1.25 > 255 ? 255 : L * 1.25), 0, L, 0, Math.round(L * 0.55), 0, Math.round(L * 0.55)], v * 2);
      v += 4; idx.set([w0, w0 + 1, w0 + 2, w0 + 1, w0 + 3, w0 + 2], k); k += 6;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aL", new THREE.BufferAttribute(al, 2, true));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  scene.add(new THREE.Mesh(g, bldMat));
}

/* ---------- the scale: zero-based, metres per µg/m³ ---------- */
const HPU = 90;                       // 10 µg/m³ stands 900 m high
const Hof = (v) => v * HPU;
const RULES = [
  { id: "eu", limit: 10, en: ["EU limit from 2030", "Directive (EU) 2024/2881"], ar: ["حد الاتحاد الأوروبي من 2030", "التوجيه 2024/2881"] },
  { id: "us", limit: 9, en: ["US EPA standard", "NAAQS, upheld June 2026"], ar: ["معيار وكالة حماية البيئة الأمريكية", "أُقرّ قضائيًا في يونيو 2026"] },
  { id: "who", limit: 5, en: ["WHO guideline", "Air Quality Guidelines 2021"], ar: ["إرشاد منظمة الصحة العالمية", "إرشادات جودة الهواء 2021"] },
];
const TXT = {
  en: { above: ["residents above the EU 2030 limit", "residents above the US EPA standard", "residents above the WHO guideline"], of: (n) => `${n} of ${district.size} districts`, all: "every district", mean: "Dakhla mean", eyebrow: `Dakhla · annual PM2.5 · ${district.size} districts` },
  ar: { above: ["نسمة فوق حد الاتحاد الأوروبي 2030", "نسمة فوق معيار وكالة حماية البيئة الأمريكية", "نسمة فوق إرشاد منظمة الصحة العالمية"], of: (n) => `${n} من ${district.size} حيًا`, all: "كل الأحياء", mean: "متوسط الداخلة", eyebrow: `الداخلة · ${district.size} حيًا · المتوسط السنوي للجسيمات الدقيقة PM2.5` },
}[LANG];

/* ---------- districts as solid blocks ---------- */
const planeU = { uPlaneY: { value: 99999 }, uPlaneOn: { value: 0 } };
const walls = [];
const centroidOf = new Map();
const RAMP = ["#3d3576", "#6a3f86", "#b4527a", "#e88a5a", "#f8cf8a"].map((c) => new THREE.Color(c));
const rampAt = (x) => { x = clamp01(x) * (RAMP.length - 1); const i = Math.min(RAMP.length - 2, Math.floor(x)); return RAMP[i].clone().lerp(RAMP[i + 1], x - i); };
for (const f of land.features) {
  const d = district.get(f.properties.id); if (!d) continue;
  let ca = 0, cx = 0, cy = 0;
  const shapes = [], tops = [];
  for (const poly of polysOf(f.geometry)) {
    const ring = poly[0].map(P), A = Math.abs(ringArea(ring));
    if (A < 40000) continue;
    for (const [x, y] of ring) { cx += x * A; cy += y * A; } ca += A * ring.length;
    let sh = ring.map(([a, b]) => new THREE.Vector2(a, b)); if (THREE.ShapeUtils.isClockWise(sh)) sh.reverse();
    const s = new THREE.Shape(sh);
    for (const hole of poly.slice(1)) { let hp = hole.map(P).map(([a, b]) => new THREE.Vector2(a, b)); if (hp.length < 3) continue; if (!THREE.ShapeUtils.isClockWise(hp)) hp.reverse(); s.holes.push(new THREE.Path(hp)); }
    shapes.push(s);
    for (let i = 0; i < ring.length - 1; i++) tops.push(ring[i][0], 1, -ring[i][1], ring[i + 1][0], 1, -ring[i + 1][1]);
  }
  centroidOf.set(d.id, [cx / ca, cy / ca]); d.area = ca;
  d.rings = polysOf(f.geometry).map((poly) => poly.map((r) => r.map(P))).filter((poly) => Math.abs(ringArea(poly[0])) >= 40000);
  const geo = new THREE.ExtrudeGeometry(shapes, { depth: 1, bevelEnabled: false, curveSegments: 1 }).rotateX(-Math.PI / 2);
  const u = { ...planeU, ...fogU, uH: { value: 0 }, uCol: { value: new THREE.Color() }, uJudged: { value: 0 }, uFail: { value: 0 }, uTime: { value: 0 }, uSel: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: `uniform float uH; varying vec3 vN; varying float vY; varying float vK; varying float vDepth;
      void main() { vec3 p = position; vK = p.y; p.y *= uH; vN = normal; vec4 wp = modelMatrix * vec4(p, 1.0); vY = wp.y; vec4 mv = viewMatrix * wp; vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uCol; uniform float uJudged, uFail, uPlaneY, uPlaneOn, uTime, uH; varying vec3 vN; varying float vY; varying float vK; ${FOG_GLSL}
      void main() {
        vec3 n = normalize(vN);
        float top = step(0.5, n.y);
        float side = 0.40 + 0.40 * max(dot(n, normalize(vec3(-0.5, 0.0, 0.8))), 0.0) + 0.14 * max(dot(n, normalize(vec3(0.8, 0.0, -0.3))), 0.0);
        vec3 pass = vec3(0.095, 0.15, 0.24), fail = vec3(0.40, 0.035, 0.05), hot = vec3(0.80, 0.07, 0.06);
        vec3 judged = mix(pass, fail, uFail);
        vec3 base = mix(uCol, judged, uJudged);
        float over = step(uPlaneY, vY) * uPlaneOn * uFail;            // the exceedance: what stands above the limit
        base = mix(base, hot, over * uJudged);
        vec3 c = base * mix(side, 1.0, top);
        c *= mix(0.5, 1.0, smoothstep(0.0, 1.0, vK));
        c += hot * over * uJudged * (0.10 + 0.06 * sin(uTime * 3.0)) * (0.5 + 0.5 * top);
        float rim = smoothstep(0.975, 1.0, vK) * (1.0 - top);           // a crisp lit edge round each top
        c += mix(vec3(0.5, 0.55, 0.7), hot, uFail * uJudged) * rim * 0.9;
        float cut = exp(-pow((vY - uPlaneY) / 5.0, 2.0)) * uPlaneOn * (1.0 - top);
        c += vec3(0.85, 0.97, 1.0) * cut * 2.2;
        gl_FragColor = vec4(fogged(c), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(geo, mat); m.renderOrder = 2; scene.add(m);
  const lg = new THREE.BufferGeometry(); lg.setAttribute("position", new THREE.Float32BufferAttribute(tops, 3));
  const lm = new THREE.LineSegments(lg, new THREE.ShaderMaterial({
    uniforms: u, transparent: true, depthWrite: false,
    vertexShader: `uniform float uH; void main() { vec3 p = position; p.y = uH + 1.5; gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(p, 1.0); }`,
    fragmentShader: `uniform float uSel; void main() { gl_FragColor = vec4(mix(vec3(0.02, 0.03, 0.06), vec3(1.6, 1.6, 1.7), uSel), mix(0.8, 1.0, uSel)); }`,
  }));
  lm.renderOrder = 3; scene.add(lm);
  walls.push({ d, u, C: centroidOf.get(d.id), meshes: [m, lm] });
}
// each year step: a short morph, then a hold on the year's exact values (the label shows the year being moved to)
const step = (yi) => { const i = Math.min(3, Math.floor(yi)); return [i, easeIO(Math.min(1, (yi - i) / 0.45))]; };
const pmAt = (d, yi) => { const [i, k] = step(yi); return lerp(d.pm[i], d.pm[i + 1], k); };
const cityAt = (yi) => { const [i, k] = step(yi); return lerp(cityPM[i], cityPM[i + 1], k); };

/* ---------- the limit: a frosted sheet of light ---------- */
const SHEET = { w: BOX.w + 4000, d: BOX.d + 4000 };
const sheetU = { uOn: { value: 0 }, uSize: { value: new THREE.Vector2(SHEET.w, SHEET.d) }, uTime: { value: 0 }, uRipple: { value: 0 }, uFrost: { value: 0 } };
const sheet = new THREE.Mesh(
  new THREE.PlaneGeometry(SHEET.w, SHEET.d).rotateX(-Math.PI / 2),
  new THREE.ShaderMaterial({
    uniforms: sheetU, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `varying vec2 vUv; varying vec3 vW; void main() { vUv = uv; vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: `uniform float uOn, uTime, uRipple, uFrost; uniform vec2 uSize; varying vec2 vUv; varying vec3 vW;
      float grid(vec2 p, float s) { vec2 q = abs(fract(p / s - 0.5) - 0.5) / fwidth(p / s); return 1.0 - min(min(q.x, q.y), 1.0); }
      void main() {
        vec2 p = vUv * uSize;
        float e = min(min(p.x, uSize.x - p.x), min(p.y, uSize.y - p.y));
        float rim = exp(-e / 55.0);
        float body = smoothstep(0.0, 2600.0, e);
        float g = grid(p, 500.0) * 0.5 + grid(p, 2500.0) * 0.7;
        float r = length(vW.xz);
        float ring = exp(-pow((r - uRipple * 17000.0) / 240.0, 2.0)) * (1.0 - uRipple) * step(0.001, uRipple);
        float shimmer = 0.5 + 0.5 * sin(p.x * 0.0021 + p.y * 0.0017 + uTime * 0.9);
        vec3 c = vec3(0.55, 0.78, 1.0);
        float a = ((0.035 + 0.045 * uFrost) + 0.015 * shimmer) * body + g * 0.045 * body + rim * 0.75 + ring * 0.5;
        gl_FragColor = vec4(c * (1.0 + rim * 1.6 + ring * 1.4), a * uOn);
      }`,
  }),
);
sheet.renderOrder = 4; sheet.visible = false; scene.add(sheet);

/* ---------- post ---------- */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.45, 0.45, 0.84));
composer.addPass(new OutputPass());

for (const id of district.keys()) await buildDistrict(id);
$("#loading").classList.add("done");

/* ---------- the shot ---------- */
const T = {
  rise: [1.0, 3.4], years: [4.0, 8.6],
  stages: [
    // each rule: the sheet lands, the residents count (2 s), the named district appears, then a pause to read
    { y0: 19, at: [9.4, 11.8], count: [12.0, 14.0] },   // EU: the sheet arrives from above
    { at: [18.6, 20.4], count: [20.6, 22.6] },            // US
    { at: [27.2, 29.4], count: [29.6, 31.6] },            // WHO
  ],
  end: 38,
};
const fmt = (v, d = 0) => Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const tmp = new THREE.Vector3();
const toScreen = (x, y, z) => { tmp.set(x, y, z).project(camera); return [(tmp.x + 1) / 2 * innerWidth, (1 - tmp.y) / 2 * innerHeight, tmp.z < 1]; };
const Cam = { R0: 29000, H0: 16500, R1: 24500, H1: 13000, R2: 28000, H2: 16500, A0: -0.5, spin: 0.012 };
let lastNow = performance.now();

/* the sheet's limit at time t (µg/m³) and the rule in force */
function limitAt(t) {
  const [s1, s2, s3] = T.stages;
  if (t < s1.at[0]) return { v: s1.y0, rule: -1, on: 0 };
  if (t < s2.at[0]) return { v: lerp(s1.y0, RULES[0].limit, easeOut(span(t, ...s1.at))), rule: 0, on: easeOut(span(t, s1.at[0], s1.at[0] + 0.8)) };
  if (t < s3.at[0]) return { v: lerp(RULES[0].limit, RULES[1].limit, easeIO(span(t, ...s2.at))), rule: 1, on: 1 };
  return { v: lerp(RULES[1].limit, RULES[2].limit, easeIO(span(t, ...s3.at))), rule: 2, on: 1 };
}

function frame(t, frozen) {
  const now = performance.now(), dt = Math.min(0.1, (now - lastNow) / 1000); lastNow = now;
  const yi = 4 * span(t, ...T.years);
  const yearIdx = Math.min(4, Math.ceil(yi - 1e-6));
  const L = limitAt(t);
  const judged = easeIO(span(t, T.stages[0].at[1] - 0.4, T.stages[0].at[1] + 0.6));   // once the first limit has landed

  // camera: a slow orbit; it leans in for the EU verdict and lifts away for the WHO one
  const sIn = easeIO(span(t, 8.6, 12.5)), sOut = easeIO(span(t, 27.2, 32));
  const R = lerp(lerp(Cam.R0, Cam.R1, sIn), Cam.R2, sOut), H = lerp(lerp(Cam.H0, Cam.H1, sIn), Cam.H2, sOut);
  const a = Cam.A0 + Cam.spin * t;
  // drift toward the district each rule names, and back as the next rule comes
  let fx = 0, fz = 0;
  T.stages.forEach((st, i) => {
    const k = easeIO(span(t, st.at[1] - 0.6, st.at[1] + 1.6)) * (1 - easeIO(span(t, (T.stages[i + 1]?.at[0] ?? 99) - 0.3, (T.stages[i + 1]?.at[0] ?? 99) + 1.2)));
    const c = centroidOf.get(CALLIDS[i]);
    fx += (c[0] + 2600) * 0.32 * k; fz += (-c[1] - 2000) * 0.32 * k;
  });
  const PR = PORTRAIT ? 1.32 : 1;
  camera.position.set(Math.sin(a) * R * PR - 2600 + fx, H * PR, Math.cos(a) * R * PR + 2600 + fz);
  camera.lookAt(-2600 + fx, 300, 2000 + fz);
  camera.updateMatrixWorld();

  // blocks
  const rise = (d) => easeOut(span(t, T.rise[0] + (Math.hypot(...d.C) / 9000) * 0.9, T.rise[1]));
  for (const w of walls) {
    const v = pmAt(w.d, yi);
    const H = Hof(v) * rise(w);
    w.u.uH.value = H;
    w.u.uCol.value.copy(rampAt((v - 11.5) / 5.5)).multiplyScalar(1.25);
    const fail = L.rule >= 0 && v > L.v ? clamp01((v - L.v) / 0.06) : 0;   // turns as the sheet passes its top
    w.u.uFail.value = fail; w.u.uJudged.value = Math.max(judged, fail > 0 ? 1 : 0) * (L.rule >= 0 ? 1 : 0);
    w.u.uTime.value = t;
    for (const m of w.meshes) m.visible = H > 6;
  }

  // the sheet
  const y = Hof(L.v);
  sheet.visible = L.on > 0; sheet.position.y = y;
  sheetU.uOn.value = L.on; sheetU.uTime.value = t; sheetU.uFrost.value = judged;
  const rip = [span(t, T.stages[0].at[1] - 0.1, T.stages[0].at[1] + 2.3), span(t, T.stages[1].at[1] - 0.1, T.stages[1].at[1] + 2.3), span(t, T.stages[2].at[1] - 0.1, T.stages[2].at[1] + 2.3)];
  sheetU.uRipple.value = rip[L.rule] ?? 0;
  planeU.uPlaneY.value = y; planeU.uPlaneOn.value = L.on;

  // labels: year, gauge, landmarks, the one district each rule names, verdict
  drawMarks(t, L, judged);
  $("#year").textContent = YEARS[yearIdx];
  $("#eyebrow").classList.toggle("on", t > 0.6);
  drawGauge(t, yi, L);
  if (FILM) {
    $("#eyebrow").style.opacity = easeOut(span(t, 3.2, 4.2));
    $("#gauge").style.opacity = easeOut(span(t, T.years[0] - 0.8, T.years[0]));
    $("#ruleBox").style.opacity = L.rule >= 0 ? easeOut(span(t, T.stages[0].at[0] + 0.6, T.stages[0].at[0] + 1.2)) : 0;
    const ti = $("#title"), k = easeOut(span(t, 0.2, 1.0)) * (1 - easeIO(span(t, 2.6, 3.3)));
    ti.style.opacity = k; ti.style.transform = `translate(-50%, -50%) translateY(${(1 - k) * 12}px)`;
  }

  // the verdict: it holds while the sheet moves, then counts once — from the last rule's figure to this one — and settles
  const vd = $("#verdict");
  let st = -1;
  T.stages.forEach((sg, i) => { if (t >= sg.count[0]) st = i; });
  vd.style.opacity = st >= 0 ? (FILM ? easeOut(span(t, T.stages[0].count[0] - 0.1, T.stages[0].count[0] + 0.5)) : 1) : 0;
  if (st >= 0) {
    const sg = T.stages[st], from = st > 0 ? VERDICT[st - 1].pop : 0, to = VERDICT[st].pop;
    const k = easeOut(span(t, ...sg.count));
    $("#vNum").textContent = fmt(Math.round(lerp(from, to, k)));
    const settle = span(t, sg.count[1], sg.count[1] + 0.45);
    $("#vNum").style.transform = `scale(${1 + 0.05 * Math.sin(Math.PI * settle)})`;
    $("#vLabel").textContent = TXT.above[st];
    const V = VERDICT[st];
    $("#vSub").textContent = V.n === district.size ? `${TXT.all} · 100%` : `${TXT.of(V.n)} · ${Math.round((V.pop / POP) * 100)}%`;
  }
  T.stages.forEach((sg, i) => {
    const row = LEDGER[i];
    row.style.opacity = easeOut(span(t, sg.count[1] - 0.1, sg.count[1] + 0.6)) * (i === st ? 1 : 0.62);
    row.classList.toggle("now", i === st);
  });
}
// the ledger under the verdict: the three rules side by side, a row as each verdict lands
const LEDGER = RULES.map((r, i) => {
  const e = document.createElement("div"); e.className = "lrow";
  e.innerHTML = `<span class="lr" dir="ltr">${r.id === "eu" ? "EU 2030" : r.id === "us" ? "US EPA" : "WHO"} <span class="num">${r.limit}</span></span><span class="ld"></span><span class="lp num"></span>`;
  $("#ledger").append(e); return e;
});
// each rule's verdict on the 2024 values: districts and residents above its limit
const VERDICT = RULES.map((r) => { const f = [...district.values()].filter((d) => d.pm[4] > r.limit); return { n: f.length, pop: f.reduce((s, d) => s + d.pop, 0) }; });
LEDGER.forEach((e, i) => { e.querySelector(".ld").textContent = LANG === "ar" ? `${VERDICT[i].n} من ${district.size} حيًا` : `${VERDICT[i].n}/${district.size} districts`; e.querySelector(".lp").textContent = fmt(VERDICT[i].pop); });
const $$ = (s) => document.querySelectorAll(s);

/* ---------- the gauge: the districts on one PM2.5 axis, the city mean, and the limit in force ----------
   landscape: a vertical axis in the left column · portrait: a horizontal axis across the bottom */
const G = PORTRAIT ? { lo: 4, hi: 18, len: 900, band: 64 } : { lo: 4, hi: 18, len: 360, band: 170 };
const along = (v) => { const k = ((v - G.lo) / (G.hi - G.lo)) * G.len; return PORTRAIT ? k : G.len - k; };
const XY = (a, c) => (PORTRAIT ? { x: a, y: c } : { x: c, y: a });   // a: along the axis, c: across it
const NS = "http://www.w3.org/2000/svg";
const svg = $("#gauge svg");
svg.setAttribute("viewBox", PORTRAIT ? `-24 -40 ${G.len + 48} ${G.band + 100}` : `-58 -14 ${G.band + 150} ${G.len + 28}`);
const el = (tag, attrs, parent = svg) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); parent.append(e); return e; };
const line = (a1, c1, a2, c2, attrs, parent) => { const p1 = XY(a1, c1), p2 = XY(a2, c2); return el("line", { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, ...attrs }, parent); };
const text = (a, c, str, attrs, parent) => { const p = XY(a, c); const e = el("text", { x: p.x, y: p.y, ...attrs }, parent); e.textContent = str; return e; };
const AX = PORTRAIT ? G.band + 6 : 0;   // where the axis line runs, across
line(0, AX, G.len, AX, { class: "axis" });
for (let v = G.lo; v <= G.hi; v++) {
  if (PORTRAIT) { line(along(v), AX, along(v), AX + 5, { class: "axis" }); text(along(v), AX + 19, v, { class: "tick", "text-anchor": "middle" }); }
  else { line(along(v), -5, along(v), 0, { class: "axis" }); text(along(v), -10, v, { class: "tick", "text-anchor": "end", dy: 4 }); }
}
if (PORTRAIT) text(G.len, AX + 40, "µg/m³", { class: "unit", "text-anchor": "end" }); else text(-2, -10, "µg/m³", { class: "unit", "text-anchor": "end" });
const RNAME = (r) => (r.id === "eu" ? "EU 2030" : r.id === "us" ? "US EPA" : "WHO");
const ruleMarks = RULES.map((r) => {
  const g = el("g", { class: "rulemark" });
  line(along(r.limit), 0, along(r.limit), PORTRAIT ? G.band : G.band, {}, g);
  if (PORTRAIT) text(along(r.limit), -10, `${RNAME(r)} ${r.limit}`, { "text-anchor": "middle" }, g);
  else text(along(r.limit), G.band + 8, `${RNAME(r)}  ${r.limit}`, { dy: 4 }, g);
  return g;
});
const limitLine = line(0, -4, 0, G.band + 4, { class: "limit" });
const order = [...district.values()].sort((a, b) => a.pm[4] - b.pm[4]);
const dots = order.map((d, i) => ({ d, c: 10 + ((i * 37) % 23) / 23 * (G.band - 20), el: el("circle", { r: PORTRAIT ? 5 : 4.2, class: "dot" }) }));
const meanG = el("g", { class: "mean" });
const meanL = line(0, -6, 0, G.band + 6, {}, meanG);
const meanT = PORTRAIT ? text(0, AX + 40, "", { "text-anchor": "middle" }, meanG) : text(0, G.band + 8, "", { dy: 15 }, meanG);
function drawGauge(t, yi, L) {
  $("#gauge").classList.toggle("on", t > T.years[0] - 0.8);
  for (const p of dots) {
    const v = pmAt(p.d, yi), q = XY(along(v), p.c);
    p.el.setAttribute("cx", q.x); p.el.setAttribute("cy", q.y);
    p.el.classList.toggle("over", L.rule >= 0 && t > T.stages[0].at[1] - 0.2 && v > L.v);
  }
  const m = cityAt(yi), ma = along(m);
  for (const [k, v] of Object.entries(PORTRAIT ? { x1: ma, x2: ma } : { y1: ma, y2: ma })) meanL.setAttribute(k, v);
  meanT.setAttribute(PORTRAIT ? "x" : "y", ma);
  meanT.textContent = `${TXT.mean} ${fmt(m, 2)}`;
  const on = L.rule >= 0;
  limitLine.style.opacity = on ? 1 : 0;
  const la = along(Math.min(G.hi, L.v));
  for (const [k, v] of Object.entries(PORTRAIT ? { x1: la, x2: la } : { y1: la, y2: la })) limitLine.setAttribute(k, v);
  ruleMarks.forEach((g, i) => g.setAttribute("class", "rulemark" + (i === L.rule ? " active" : i < L.rule ? " past" : "")));
  const r = on ? RULES[L.rule] : null;
  $("#ruleName").textContent = r ? r[LANG][0] : "";
  $("#ruleSrc").textContent = r ? r[LANG][1] : "";
  $("#ruleBox").classList.toggle("on", on && t > T.stages[0].at[0] + 0.6);
}

/* ---------- orientation: a few places everyone in Dakhla knows, as thin beams of light ---------- */
const LANDMARKS = [
  { ll: [-15.9356, 23.6970], en: "Old centre", ar: "وسط المدينة" },
  { ll: [-15.9510, 23.6653], en: "Port", ar: "الميناء" },
  { ll: [-15.9320, 23.7183], en: "Airport", ar: "المطار" },
];
const BEAM = 1900;
for (const m of LANDMARKS) {
  const [x, n] = P(m.ll); m.x = x; m.z = -n;
  const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x, 0, -n), new THREE.Vector3(x, BEAM, -n)]);
  m.line = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xcfe6ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  m.line.renderOrder = 8; scene.add(m.line);
  m.el = document.createElement("div"); m.el.className = "lm"; m.el.textContent = m[LANG]; $("#marks").append(m.el);
}

/* ---------- each rulebook names one district: the one that tells its story ---------- */
const v24 = (d) => d.pm[4];
const allD = [...district.values()];
const worst = allD.reduce((a, b) => (v24(b) > v24(a) ? b : a));
const closest = allD.filter((d) => d.pop >= 5000 && v24(d) > RULES[1].limit).reduce((a, b) => (v24(b) < v24(a) ? b : a));
const cleanest = allD.reduce((a, b) => (v24(b) < v24(a) ? b : a));
const CALL = [
  { d: worst, tag: { en: "highest in Dakhla", ar: "الأعلى في الداخلة" }, line: (d) => LANG === "ar" ? `${fmt(v24(d), 1)} · أعلى من الحد بـ ${fmt((v24(d) / RULES[0].limit - 1) * 100, 0)}٪` : `${fmt(v24(d), 1)} · ${fmt((v24(d) / RULES[0].limit - 1) * 100, 0)}% over the limit` },
  { d: closest, tag: { en: "nearest to the limit, 5,000+ residents", ar: "الأقرب إلى الحد، 5,000 نسمة فأكثر" }, line: (d) => LANG === "ar" ? `${fmt(v24(d), 1)} · فوق الحد بـ ${fmt(v24(d) - RULES[1].limit, 1)}` : `${fmt(v24(d), 1)} · still ${fmt(v24(d) - RULES[1].limit, 1)} over` },
  { d: cleanest, tag: { en: "lowest in Dakhla", ar: "الأدنى في الداخلة" }, line: (d) => LANG === "ar" ? `${fmt(v24(d), 1)} · ${fmt(v24(d) / RULES[2].limit, 1)} ضعف الإرشاد` : `${fmt(v24(d), 1)} · ${fmt(v24(d) / RULES[2].limit, 1)}× the guideline` },
];
const wallOf = new Map(walls.map((w) => [w.d.id, w]));
function drawMarks(t, L, judged) {
  // landmarks: present from the moment the blocks stand
  const lmOn = easeOut(span(t, T.rise[1] - 0.4, T.rise[1] + 0.8));
  for (const m of LANDMARKS) {
    m.line.material.opacity = 0.55 * lmOn;
    const [sx, sy, ok] = toScreen(m.x, BEAM, m.z);
    const inFrame = ok && (PORTRAIT ? sx > 40 && sx < innerWidth - 40 && sy > 360 && sy < innerHeight - 430 : sx > 380 && sx < innerWidth - 40 && sy > 60 && sy < innerHeight - 60);
    m.sx = sx; m.sy = sy; m.vis = inFrame ? lmOn : 0;
    m.el.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -100%)`;
  }
  // the named district: after each verdict lands, until the next rule moves the sheet
  const stage = L.rule;
  const callOn = stage >= 0 ? easeOut(span(t, T.stages[stage].count[1] - 0.2, T.stages[stage].count[1] + 0.7)) * (1 - span(t, (T.stages[stage + 1]?.at[0] ?? 99) - 0.4, T.stages[stage + 1]?.at[0] ?? 99)) : 0;
  for (const w of walls) w.u.uSel.value = 0;
  const box = $("#call");
  if (stage >= 0 && callOn > 0) {
    const c = CALL[stage], w = wallOf.get(c.d.id);
    w.u.uSel.value = callOn * (0.75 + 0.25 * Math.sin(t * 4));
    const [sx, sy, ok] = toScreen(w.C[0], w.u.uH.value + 60, -w.C[1]);
    if (box.dataset.stage !== String(stage)) {   // write the text (and measure it) only when the named district changes
      box.querySelector(".cn").textContent = c.d.name;
      box.querySelector(".ct").textContent = c.tag[LANG];
      box.querySelector(".cv").textContent = c.line(c.d);
      box.querySelector(".cv").dir = LANG === "ar" ? "rtl" : "ltr";
      box.dataset.stage = stage; box.dataset.w = box.offsetWidth; box.dataset.h = box.offsetHeight;
    }
    box.style.opacity = ok ? callOn : 0;
    box.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -100%)`;
    const bw = +box.dataset.w + 40, bh = +box.dataset.h + 20;
    for (const m of LANDMARKS) if (Math.abs(m.sx - sx) < bw / 2 + 70 && m.sy > sy - bh && m.sy < sy + 30) m.vis *= 1 - callOn;
  } else box.style.opacity = 0;
  for (const m of LANDMARKS) m.el.style.opacity = m.vis;
}

/* ---------- labels in the page ---------- */
$("#eyebrow .t").textContent = TXT.eyebrow;
for (const e of $$("#key span")) e.textContent = e.dataset[LANG];
// where the figures come from, how they were worked out and what the years are: said in the page's language
// (the markup carries the film's English lines, and the film keeps them)
if (!FILM) $("#credit").firstChild.textContent = "Data: SatPM2.5 V6.GL.03 (ACAG) · HCP · © OpenStreetMap contributors · Overture Maps · modified Copernicus Sentinel data 2026";
if (LANG === "ar" && !FILM) {
  $("#note").firstChild.textContent = "تقدير من الأقمار الصناعية، بلا محطة قياس في الداخلة. تتراوح التقديرات المفتوحة لسنة 2024 بين 14 و46، وكلها فوق الحدود الثلاثة. وجزء كبير منها غبار صحراوي وملح بحري · كل حد هنا معيار للمقارنة، وليس تقييمًا قانونيًا";
  $("#note .web").textContent = " · الفروق بين السنوات والأحياء أصغر من خطأ التقدير";
  $("#credit").firstChild.textContent = "البيانات: SatPM2.5 V6.GL.03 (ACAG) · المندوبية السامية للتخطيط · © مساهمو OpenStreetMap · Overture Maps · بيانات كوبرنيكوس سنتينل معدّلة 2026";
  $("#yr").textContent = " · الفروق بين السنوات والأحياء أصغر من خطأ التقدير";
  $("#sources").textContent = "المصادر والترخيص";
}
// the key stands on the note, which takes more lines on a narrow screen
new ResizeObserver(() => document.body.style.setProperty("--note-h", `${$("#note").offsetHeight}px`)).observe($("#note"));
$("#sources").href = `../../index.html?lang=${LANG}#/sources/ind_obs_air_001`;
$("#home").textContent = LANG === "ar" ? "مرصد الداخلة ←" : "← Dakhla observatory";
$("#home").href = `../../index.html?lang=${LANG}#/city/dakhla`;
$("#replay").textContent = LANG === "ar" ? "↺ إعادة" : "↺ Replay";

window.__proj = (x, y, z) => toScreen(x, y, z).map((v) => (typeof v === "number" ? Math.round(v) : v));
window.__box = { w: BOX.w, d: BOX.d };
let t0 = performance.now();
let fixed = Q.has("t") ? Number(Q.get("t")) : null;
window.__at = (s) => { fixed = s; };
$("#replay").onclick = () => { t0 = performance.now(); };
let frames = 0, fpsT = performance.now();
renderer.setAnimationLoop(() => {
  const t = fixed ?? (performance.now() - t0) / 1000;
  frame(t, fixed !== null);
  composer.render();
  frames++;
  const now = performance.now();
  if (now - fpsT > 1000) { window.__fps = Math.round(frames * 1000 / (now - fpsT)); frames = 0; fpsT = now; }
  window.__ready = true;
});
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
});
