// Dakhla Sightline: what a sensor on a car sees from an intersection.
// Everything that looks along a line of sight runs in WebGL2 shaders.

import { initGL, gpuName, program, target, bindTarget, mesh, updateMesh, FULL_VS, drawFull, bindEmpty, bindTex, fitCanvas } from "./shared/gl.js";
import { loadCity, eachWall, footprintMesh, linkRibbons, landTriangles, landOutline, linkClass, linkName, latinName, ASSUMED_KMH } from "./shared/city.js";

const $ = id => document.getElementById(id);
const RAD = Math.PI / 180;

const DSM_N = 1024;            // cells across the height raster
const R_MAX = 300;             // longest range the levers allow, m
const WIN = 2 * R_MAX + 40;    // the raster covers this square around the car, m
const CELL = WIN / DSM_N;
const STEP = 0.6;              // ray step, m
const RI_W = 2048, RI_H = 64;  // beams in one scan
const TARGET_H = 1.0;          // ground counts as seen if a point this high above it is, m
const EL_MAX = 20 * RAD;
const STRAIGHT_ON = 40 * RAD;  // a street carries on through a junction if it bends less than this
const SWEEP_MS = 900;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  node: -1, heading: 0, armSel: -1,
  height: 1.9, range: 120, fov: 360,
  cam: { tx: 0, ty: 0, dist: 520, bearing: 0, tilt: 52 * RAD },
  tiltOn: true,
};
let city, G, gl, R = {};       // R: programs, meshes, targets
let dsmBytes = new Uint8Array(DSM_N * DSM_N * 4), viewBytes = new Uint8Array(DSM_N * DSM_N * 4), riBytes = new Uint8Array(RI_W * RI_H * 4);
let win = { x: 0, y: 0 }, selfId = -1, arms = [], hitIds = new Set();
let scanDirty = false, dsmDirty = true, frameAsked = false, sweepStart = 0, ease = null;

// ---- shaders ---------------------------------------------------------------

// Reading the height raster. Height is stored in decimetres in two bytes,
// the building number plus one in the other two.
const DSM_GLSL = `
uniform sampler2D uDsm;
uniform vec2 uWinMin;
uniform float uWinSize;
uniform float uSelf;
vec2 dsmRaw(vec2 p) {
  vec2 uv = (p - uWinMin) / uWinSize;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec2(0.0);
  vec4 t = floor(texture(uDsm, uv) * 255.0 + 0.5);
  return vec2((t.r * 256.0 + t.g) * 0.1, t.b * 256.0 + t.a);
}
// Height of what stands at p. The footprint the car itself is in does not count.
float surf(vec2 p) {
  vec2 t = dsmRaw(p);
  return t.y == uSelf ? 0.0 : t.x;
}`;

const SENSOR_GLSL = `
uniform vec3 uSensor;
uniform float uRange;
uniform float uStep;
uniform vec2 uHdg;
uniform float uCosHalfFov;
bool inFov(vec2 d) {
  return uCosHalfFov < -0.999 || dot(normalize(d), uHdg) >= uCosHalfFov;
}`;

const DSM_VS = `
layout(location=0) in vec4 a;
uniform vec2 uWinMin;
uniform float uWinSize;
flat out vec2 vHI;
void main() {
  vHI = vec2(a.w, a.z);
  gl_Position = vec4((a.xy - uWinMin) / uWinSize * 2.0 - 1.0, 0.0, 1.0);
}`;
const DSM_FS = `
flat in vec2 vHI;
out vec4 o;
void main() {
  float dm = floor(vHI.x * 10.0 + 0.5), id = vHI.y + 1.0;
  o = vec4(floor(dm / 256.0), mod(dm, 256.0), floor(id / 256.0), mod(id, 256.0)) / 255.0;
}`;

// Ground viewshed. r: seen, g: within range and field of view, b: under a building.
const VIEW_FS = DSM_GLSL + SENSOR_GLSL + `
uniform float uTargetH;
in vec2 vUv;
out vec4 o;
void main() {
  vec2 p = uWinMin + vUv * uWinSize;
  vec2 d = p - uSensor.xy;
  float dist = length(d);
  bool scan = dist <= uRange && (dist < 0.5 || inFov(d));
  vec2 here = dsmRaw(p);
  bool bld = here.x > 0.0 && here.y != uSelf;
  float vis = 0.0;
  if (scan && !bld) {
    vis = 1.0;
    vec3 a = uSensor, b = vec3(p, uTargetH);
    float n = clamp(ceil(dist / uStep), 1.0, 640.0);
    for (int i = 1; i < 640; i++) {
      float fi = float(i);
      if (fi >= n) break;
      vec3 q = mix(a, b, fi / n);
      if (surf(q.xy) > q.z) { vis = 0.0; break; }
    }
  }
  o = vec4(vis, scan ? 1.0 : 0.0, bld ? 1.0 : 0.0, 1.0);
}`;

// One scan: a beam per pixel. Distance in centimetres in two bytes, then
// what was hit (1 ground, 2 building) and the building number plus one.
const RANGE_FS = DSM_GLSL + SENSOR_GLSL + `
uniform float uHeading, uFov, uElMin, uElMax;
in vec2 vUv;
out vec4 o;
void main() {
  float az = uHeading + (vUv.x - 0.5) * uFov;
  float el = mix(uElMin, uElMax, vUv.y);
  float ce = cos(el), se = sin(el);
  vec2 h = vec2(sin(az), cos(az));
  float sGround = se < -1e-4 ? uSensor.z * ce / -se : 1e9;   // where the beam meets the road
  float sEnd = min(uRange, sGround);
  float n = clamp(ceil(sEnd / uStep), 1.0, 520.0), ds = sEnd / n;
  float hit = -1.0;
  for (int i = 1; i <= 520; i++) {
    float fi = float(i);
    if (fi > n) break;
    float s = fi * ds;
    if (surf(uSensor.xy + h * s) > uSensor.z + s * se / ce) {
      float lo = s - ds, hi = s;
      for (int k = 0; k < 5; k++) {
        float m = 0.5 * (lo + hi);
        if (surf(uSensor.xy + h * m) > uSensor.z + m * se / ce) hi = m; else lo = m;
      }
      hit = hi;
      break;
    }
  }
  float type = 0.0, dist = 0.0, id = 0.0;
  if (hit > 0.0) { type = 2.0; dist = hit / ce; id = dsmRaw(uSensor.xy + h * hit).y; }
  else if (sGround <= uRange) { type = 1.0; dist = sGround / ce; }
  float cm = floor(min(dist * 100.0, 65535.0) + 0.5);
  o = vec4(floor(cm / 256.0), mod(cm, 256.0), type * 64.0 + floor(id / 256.0), mod(id, 256.0)) / 255.0;
}`;

const VIEW_LOOKUP = `
uniform sampler2D uView;
uniform vec2 uWinMin;
uniform float uWinSize;
// r: seen, g: in the scan, b: building. Zero outside the raster.
vec4 viewAt(vec2 p) {
  vec2 uv = (p - uWinMin) / uWinSize;
  if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return vec4(0.0);
  return texture(uView, uv);
}`;

const FLAT_VS = `
layout(location=0) in vec2 a;
uniform mat4 uMVP;
out vec2 vXY;
void main() { vXY = a; gl_Position = uMVP * vec4(a, 0.0, 1.0); }`;

const GROUND_FS = VIEW_LOOKUP + `
uniform vec3 uSensor;
uniform float uRange;
in vec2 vXY;
out vec4 o;
void main() {
  vec3 col = vec3(0.043, 0.071, 0.066);
  vec4 v = viewAt(vXY);
  if (v.g > 0.0) {
    float d = distance(vXY, uSensor.xy);
    float w = max(fwidth(d), 1e-4) * 1.2;
    float ring = 1.0 - smoothstep(0.0, w, abs(fract(d / 25.0 + 0.5) - 0.5) * 25.0);
    vec3 seen = mix(vec3(0.030, 0.205, 0.175), vec3(0.050, 0.345, 0.290), 1.0 - d / uRange) + ring * vec3(0.03, 0.22, 0.18);
    vec3 hidden = vec3(0.098, 0.047, 0.030);
    col = mix(col, mix(hidden, seen, v.r), v.g);
  }
  o = vec4(col, 1.0);
}`;

const ROAD_VS = `
layout(location=0) in vec4 a;
uniform mat4 uMVP;
out vec2 vXY;
out float vW;
void main() { vXY = a.xy; vW = a.w; gl_Position = uMVP * vec4(a.xy, 0.0, 1.0); }`;
const ROAD_FS = VIEW_LOOKUP + `
in vec2 vXY;
in float vW;
out vec4 o;
void main() {
  vec3 col = mix(vec3(0.075, 0.120, 0.110), vec3(0.200, 0.300, 0.275), vW);
  vec4 v = viewAt(vXY);
  vec3 seen = vec3(0.86, 1.0, 0.95), hidden = vec3(0.90, 0.56, 0.08);
  // a road under a mapped footprint keeps its plain colour
  col = mix(col, mix(hidden, seen, v.r), v.g * (1.0 - v.b));
  o = vec4(col, 1.0);
}`;

const BUILD_VS = `
layout(location=0) in vec3 aP;
layout(location=1) in vec3 aN;
layout(location=2) in float aId;
uniform mat4 uMVP;
out vec3 vP;
out vec3 vN;
flat out float vId;
void main() { vP = aP; vN = aN; vId = aId; gl_Position = uMVP * vec4(aP, 1.0); }`;
const BUILD_FS = DSM_GLSL + SENSOR_GLSL + `
in vec3 vP;
in vec3 vN;
flat in float vId;
out vec4 o;
float seen() {
  vec3 d = vP - uSensor;
  if (length(d.xy) > uRange || !inFov(d.xy)) return 0.0;
  if (dot(vN, -d) <= 0.0 || vId + 1.0 == uSelf) return 0.0;      // faces away, or the car is inside it
  vec3 b = vP + vN * 0.35;
  d = b - uSensor;
  float dist = length(d.xy);
  float n = clamp(ceil(dist / uStep), 1.0, 520.0);
  for (int i = 1; i < 520; i++) {
    float fi = float(i);
    if (fi >= n) break;
    float t = fi / n;
    if (dist * (1.0 - t) < 1.1) break;                         // stop short of the wall itself
    vec3 q = uSensor + d * t;
    if (surf(q.xy) > q.z + 0.02) return 0.0;
  }
  return 1.0;
}
void main() {
  float sun = 0.55 + 0.45 * max(dot(vN, normalize(vec3(-0.45, -0.55, 0.70))), 0.0);
  vec3 base = mix(vec3(0.050, 0.078, 0.073), vec3(0.120, 0.170, 0.158), sun);
  if (vN.z > 0.5) base = vec3(0.070, 0.105, 0.098);
  float s = seen();
  float near = 1.0 - clamp(distance(vP.xy, uSensor.xy) / uRange, 0.0, 1.0);
  vec3 lit = vec3(0.27, 0.97, 0.83) * (0.50 + 0.50 * near) * (0.75 + 0.25 * sun);
  o = vec4(mix(base, lit, s), 1.0);
}`;

const LINE_VS = `
layout(location=0) in vec3 a;
uniform mat4 uMVP;
void main() { gl_Position = uMVP * vec4(a, 1.0); }`;
const LINE_FS = `
uniform vec4 uColor;
out vec4 o;
void main() { o = uColor; }`;

// The returns of the scan, as points.
const POINTS_VS = `
uniform sampler2D uRI;
uniform ivec2 uSize;
uniform vec3 uSensor;
uniform float uHeading, uFov, uElMin, uElMax, uSweep, uPx;
uniform mat4 uMVP;
out vec4 vCol;
void main() {
  int col = gl_VertexID % uSize.x, row = gl_VertexID / uSize.x;
  vec4 t = floor(texelFetch(uRI, ivec2(col, row), 0) * 255.0 + 0.5);
  float dist = (t.r * 256.0 + t.g) * 0.01, type = floor(t.b / 64.0);
  float fx = (float(col) + 0.5) / float(uSize.x), fy = (float(row) + 0.5) / float(uSize.y);
  if (type < 0.5 || fx > uSweep) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; return; }
  float az = uHeading + (fx - 0.5) * uFov, el = mix(uElMin, uElMax, fy);
  vec3 P = uSensor + vec3(sin(az) * cos(el), cos(az) * cos(el), sin(el)) * dist;
  gl_Position = uMVP * vec4(P, 1.0);
  gl_Position.z -= 0.0008 * gl_Position.w;
  float front = uSweep < 1.0 ? smoothstep(uSweep - 0.05, uSweep, fx) : 0.0;
  gl_PointSize = uPx * (1.0 + front);
  vCol = type > 1.5 ? vec4(0.78, 1.0, 0.94, 0.85 + front * 0.15) : vec4(0.25, 0.85, 0.72, 0.42 + front * 0.4);
}`;
const POINTS_FS = `
in vec4 vCol;
out vec4 o;
void main() { o = vCol; }`;

// Intersections and places, as small marks. a.z: 0 intersection, 1 place out of view, 2 place in view.
const MARK_VS = `
layout(location=0) in vec3 a;
uniform mat4 uMVP;
uniform float uPx;
out float vKind;
void main() {
  vKind = a.z;
  gl_Position = uMVP * vec4(a.xy, a.z > 0.5 ? 0.5 : 0.0, 1.0);
  gl_PointSize = (a.z > 0.5 ? 9.0 : 3.5) * uPx;
}`;
const MARK_FS = `
in float vKind;
out vec4 o;
void main() {
  vec2 c = abs(gl_PointCoord - 0.5);
  if (vKind < 0.5) { if (length(c) > 0.5) discard; o = vec4(0.93, 0.89, 0.82, 0.5); return; }
  float d = c.x + c.y;                    // a diamond
  if (d > 0.5) discard;
  vec3 col = vKind > 1.5 ? vec3(1.0, 0.70, 0.14) : vec3(0.45, 0.27, 0.10);
  o = vec4(d > 0.32 ? col : col * 0.35, 1.0);
}`;

// ---- small matrix kit ---------------------------------------------------------

function camBasis() {
  const c = state.cam, st = Math.sin(c.tilt), ct = Math.cos(c.tilt), sb = Math.sin(c.bearing), cb = Math.cos(c.bearing);
  return {
    eye: [c.tx - sb * st * c.dist, c.ty - cb * st * c.dist, ct * c.dist],
    f: [sb * st, cb * st, -ct], r: [cb, -sb, 0], u: [sb * ct, cb * ct, st],
  };
}
const FOVY = 34 * RAD;
function mvp(aspect) {
  const { eye, f, r, u } = camBasis();
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const near = Math.max(1, state.cam.dist * 0.03), far = state.cam.dist * 14 + 4000;
  const t = 1 / Math.tan(FOVY / 2), A = (far + near) / (near - far), B = 2 * far * near / (near - far);
  // projection * view, written out, column-major
  const V = [[r[0], r[1], r[2], -dot(r, eye)], [u[0], u[1], u[2], -dot(u, eye)], [-f[0], -f[1], -f[2], dot(f, eye)]];
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    m[c * 4] = t / aspect * V[0][c];
    m[c * 4 + 1] = t * V[1][c];
    m[c * 4 + 2] = A * V[2][c] + (c === 3 ? B : 0);
    m[c * 4 + 3] = -V[2][c];
  }
  return m;
}
// Where a point on the canvas (CSS pixels) meets the ground.
function groundAt(px, py) {
  const cv = $("view"), w = cv.clientWidth, h = cv.clientHeight;
  const { eye, f, r, u } = camBasis();
  const th = Math.tan(FOVY / 2), nx = (px / w * 2 - 1) * th * w / h, ny = (1 - py / h * 2) * th;
  const d = [f[0] + r[0] * nx + u[0] * ny, f[1] + r[1] * nx + u[1] * ny, f[2] + r[2] * nx + u[2] * ny];
  if (d[2] > -1e-4) return null;
  const t = -eye[2] / d[2];
  return [eye[0] + d[0] * t, eye[1] + d[1] * t];
}

// ---- the network ----------------------------------------------------------------

const nodeXY = n => [city.nodes.xy[2 * n], city.nodes.xy[2 * n + 1]];

// Points of a link in travel order, leaving from its end `end`.
function linkPoints(l, end) {
  const L = city.links, s = L.start[l], e = L.start[l + 1], pts = [];
  if (end === 0) for (let v = s; v < e; v++) pts.push([L.xy[2 * v], L.xy[2 * v + 1]]);
  else for (let v = e - 1; v >= s; v--) pts.push([L.xy[2 * v], L.xy[2 * v + 1]]);
  return pts;
}
function bearingOf(dx, dy) { return (Math.atan2(dx, dy) + 2 * Math.PI) % (2 * Math.PI); }
function angleDiff(a, b) { let d = Math.abs(a - b) % (2 * Math.PI); return d > Math.PI ? 2 * Math.PI - d : d; }

// Bearing of a link as it leaves a node, measured a little way along it.
function leavingBearing(l, end) {
  const pts = linkPoints(l, end);
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (s >= 12 || i === pts.length - 1) return bearingOf(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
  }
  return 0;
}

function armsOf(n) {
  const out = [];
  for (const { link, end } of city.nodes.links[n]) {
    if (!city.links.drive[link]) continue;
    const cls = linkClass(city, link), mapped = city.links.kmh[link];
    out.push({ link, end, bearing: leavingBearing(link, end), name: latinName(linkName(city, link)), cls,
               kmh: mapped || ASSUMED_KMH[cls] || 40, mapped: !!mapped });
  }
  return out.sort((a, b) => a.bearing - b.bearing);
}

// Walk a street away from a node, straight on through the junctions it crosses.
// visit(x, y, s) is called every metre; return false to stop.
function walkStreet(n, link, end, maxDist, visit) {
  let s = 0, next = 1, node = n;
  for (let guard = 0; guard < 200; guard++) {
    const pts = linkPoints(link, end);
    let dirX = 0, dirY = 0;
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1][0], ay = pts[i - 1][1], dx = pts[i][0] - ax, dy = pts[i][1] - ay, len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      dirX = dx / len; dirY = dy / len;
      while (next <= s + len) {
        if (next > maxDist || visit(ax + dirX * (next - s), ay + dirY * (next - s), next) === false) return;
        next += 1;
      }
      s += len;
    }
    node = end === 0 ? city.links.b[link] : city.links.a[link];
    const inBearing = bearingOf(dirX, dirY);
    let best = null, bestTurn = STRAIGHT_ON;
    for (const c of city.nodes.links[node]) {
      if (c.link === link || !city.links.drive[c.link]) continue;
      const turn = angleDiff(leavingBearing(c.link, c.end), inBearing);
      if (turn < bestTurn) { bestTurn = turn; best = c; }
    }
    if (!best) return;
    link = best.link; end = best.end;
  }
}

function stoppingDistance(kmh) { return 0.278 * kmh * 2.5 + kmh * kmh / (254 * (3.4 / 9.81)); }

function viewPixel(x, y) {
  const i = Math.floor((x - win.x) / CELL), j = Math.floor((y - win.y) / CELL);
  return i < 0 || j < 0 || i >= DSM_N || j >= DSM_N ? -1 : (j * DSM_N + i) * 4;
}

// ---- setup ------------------------------------------------------------------------

async function main() {
  const cv = $("view");
  G = initGL(cv);
  if (!G) return fail("This page needs WebGL2", "Your browser or device does not offer it. A current Chrome, Edge, Firefox or Safari does.");
  gl = G.gl;
  try {
    city = await loadCity("data/dakhla.json");
  } catch (e) {
    return fail("The map data did not load", e.message + " If you opened the file directly, serve the folder over HTTP instead.");
  }
  try { build(); } catch (e) { console.error(e); return fail("The graphics card refused the shaders", String(e.message).split("\n")[0]); }

  fillAbout();
  wire();
  restoreOrDefault();
  $("status").hidden = true;
  addEventListener("resize", ask);
  new ResizeObserver(ask).observe(cv);
  ask();
  window.__sightline = { state, city, scanNow: () => { scan(); render(performance.now()); } };
}

function fail(title, text) {
  $("status").innerHTML = `<strong>${title}</strong>${text}`;
  $("status").hidden = false;
}

function build() {
  R.pDsm = program(gl, DSM_VS, DSM_FS);
  R.pView = program(gl, FULL_VS, VIEW_FS);
  R.pRange = program(gl, FULL_VS, RANGE_FS);
  R.pGround = program(gl, FLAT_VS, GROUND_FS);
  R.pRoad = program(gl, ROAD_VS, ROAD_FS);
  R.pBuild = program(gl, BUILD_VS, BUILD_FS);
  R.pLine = program(gl, LINE_VS, LINE_FS);
  R.pPoints = program(gl, POINTS_VS, POINTS_FS);
  R.pMark = program(gl, MARK_VS, MARK_FS);

  R.dsm = target(gl, DSM_N, DSM_N, "RGBA8");
  R.view = target(gl, DSM_N, DSM_N, "RGBA8", { filter: gl.LINEAR });
  R.ri = target(gl, RI_W, RI_H, "RGBA8");

  R.foot = mesh(gl, footprintMesh(city), [[0, 4]]);
  R.land = mesh(gl, landTriangles(city), [[0, 2]]);
  R.roads = mesh(gl, linkRibbons(city), [[0, 4]]);

  const coast = landOutline(city), c3 = new Float32Array(coast.length / 2 * 3);
  for (let i = 0; i < coast.length / 2; i++) { c3[3 * i] = coast[2 * i]; c3[3 * i + 1] = coast[2 * i + 1]; }
  R.coast = mesh(gl, c3, [[0, 3]]);

  // walls and roofs, and their edges
  const B = city.buildings, solid = [], edge = [];
  eachWall(city, (ax, ay, bx, by, b, nx, ny) => {
    const h = B.h[b];
    solid.push(ax, ay, 0, nx, ny, 0, b, bx, by, 0, nx, ny, 0, b, bx, by, h, nx, ny, 0, b,
               ax, ay, 0, nx, ny, 0, b, bx, by, h, nx, ny, 0, b, ax, ay, h, nx, ny, 0, b);
    edge.push(ax, ay, h, bx, by, h, ax, ay, 0, ax, ay, h);
  });
  const foot = footprintMesh(city);
  for (let i = 0; i < foot.length; i += 4) solid.push(foot[i], foot[i + 1], foot[i + 3], 0, 0, 1, foot[i + 2]);
  R.solid = mesh(gl, new Float32Array(solid), [[0, 3], [1, 3], [2, 1]]);
  R.edges = mesh(gl, new Float32Array(edge), [[0, 3]]);

  const marks = [];
  for (let n = 0; n < city.nodes.n; n++) if (city.nodes.deg[n] >= 3) marks.push(city.nodes.xy[2 * n], city.nodes.xy[2 * n + 1], 0);
  R.nodeMarks = mesh(gl, new Float32Array(marks), [[0, 3]]);
  R.poiMarks = mesh(gl, new Float32Array(3), [[0, 3]], gl.DYNAMIC_DRAW);
  R.overlay = mesh(gl, new Float32Array(3), [[0, 3]], gl.DYNAMIC_DRAW);
  R.car = mesh(gl, new Float32Array(3), [[0, 3]], gl.DYNAMIC_DRAW);
}

// ---- the scan -----------------------------------------------------------------------

function sensorUniforms(p) {
  const [x, y] = nodeXY(state.node);
  gl.uniform3f(p.u.uSensor, x, y, state.height);
  gl.uniform1f(p.u.uRange, state.range);
  gl.uniform1f(p.u.uStep, STEP);
  gl.uniform2f(p.u.uHdg, Math.sin(state.heading), Math.cos(state.heading));
  gl.uniform1f(p.u.uCosHalfFov, state.fov >= 359.5 ? -1 : Math.cos(state.fov * RAD / 2));
}
function dsmUniforms(p, unit = 0) {
  bindTex(gl, unit, R.dsm, p.u.uDsm);
  gl.uniform2f(p.u.uWinMin, win.x, win.y);
  gl.uniform1f(p.u.uWinSize, WIN);
  gl.uniform1f(p.u.uSelf, selfId);
}
const elMin = () => -(20 + Math.min(50, state.height * 2)) * RAD;

function scan() {
  const t0 = performance.now();
  const [sx, sy] = nodeXY(state.node);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);

  if (dsmDirty) {
    win = { x: sx - WIN / 2, y: sy - WIN / 2 };
    bindTarget(gl, R.dsm);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(R.pDsm.prog);
    gl.uniform2f(R.pDsm.u.uWinMin, win.x, win.y);
    gl.uniform1f(R.pDsm.u.uWinSize, WIN);
    gl.bindVertexArray(R.foot.vao);
    gl.drawArrays(gl.TRIANGLES, 0, R.foot.count);
    gl.readPixels(0, 0, DSM_N, DSM_N, gl.RGBA, gl.UNSIGNED_BYTE, dsmBytes);
    const c = viewPixel(sx, sy);
    selfId = dsmBytes[c + 2] * 256 + dsmBytes[c + 3] || -1;     // footprint the car stands in, if the data puts it in one
    dsmDirty = false;
  }

  bindTarget(gl, R.view);
  gl.useProgram(R.pView.prog);
  dsmUniforms(R.pView);
  sensorUniforms(R.pView);
  gl.uniform1f(R.pView.u.uTargetH, TARGET_H);
  drawFull(gl);
  gl.readPixels(0, 0, DSM_N, DSM_N, gl.RGBA, gl.UNSIGNED_BYTE, viewBytes);

  bindTarget(gl, R.ri);
  gl.useProgram(R.pRange.prog);
  dsmUniforms(R.pRange);
  sensorUniforms(R.pRange);
  gl.uniform1f(R.pRange.u.uHeading, state.heading);
  gl.uniform1f(R.pRange.u.uFov, state.fov * RAD);
  gl.uniform1f(R.pRange.u.uElMin, elMin());
  gl.uniform1f(R.pRange.u.uElMax, EL_MAX);
  drawFull(gl);
  gl.readPixels(0, 0, RI_W, RI_H, gl.RGBA, gl.UNSIGNED_BYTE, riBytes);
  bindTarget(gl, null);

  const gpuMs = performance.now() - t0;
  readings();
  $("timing").textContent = `Scan ${gpuMs < 10 ? gpuMs.toFixed(1) : Math.round(gpuMs)} ms, readback included, on ${gpuName(G.renderer)}.`;
  scanDirty = false;
  sweepStart = reduceMotion ? 0 : performance.now();
}

// Turn what came back from the card into the numbers on the dash.
function readings() {
  const [sx, sy] = nodeXY(state.node);
  // ground and buildings within the scan
  let open = 0, seen = 0;
  const inRange = new Set();
  for (let i = 0; i < viewBytes.length; i += 4) {
    if (viewBytes[i + 1] < 128) continue;
    if (viewBytes[i + 2] > 127) { inRange.add(dsmBytes[i + 2] * 256 + dsmBytes[i + 3]); continue; }
    open++;
    if (viewBytes[i] > 127) seen++;
  }
  hitIds = new Set();
  for (let i = 0; i < riBytes.length; i += 4) {
    if (riBytes[i + 2] >= 128) hitIds.add((riBytes[i + 2] & 63) * 256 + riBytes[i + 3]);
  }
  hitIds.delete(0);
  let hit = 0;
  for (const id of hitIds) if (inRange.has(id)) hit++;

  // road within the scan, sampled every metre
  let roadIn = 0, roadSeen = 0;
  const L = city.links, reach = state.range + 2;
  for (let l = 0; l < L.n; l++) {
    if (!L.drive[l]) continue;
    const s = L.start[l], e = L.start[l + 1];
    let near = false;
    for (let v = s; v < e && !near; v++) near = Math.abs(L.xy[2 * v] - sx) < reach + 150 && Math.abs(L.xy[2 * v + 1] - sy) < reach + 150;
    if (!near) continue;
    for (let v = s; v < e - 1; v++) {
      const ax = L.xy[2 * v], ay = L.xy[2 * v + 1], dx = L.xy[2 * v + 2] - ax, dy = L.xy[2 * v + 3] - ay, len = Math.hypot(dx, dy);
      for (let d = 0.5; d < len; d += 1) {
        const k = viewPixel(ax + dx * d / len, ay + dy * d / len);
        if (k < 0 || viewBytes[k + 1] < 128 || viewBytes[k + 2] > 127) continue;
        roadIn++;
        if (viewBytes[k] > 127) roadSeen++;
      }
    }
  }

  // places: seen if the spot is seen, or if it sits in a building the scan hit
  const P = city.pois, marks = new Float32Array(P.n * 3), list = [];
  let poiIn = 0;
  for (let p = 0; p < P.n; p++) {
    const x = P.xy[2 * p], y = P.xy[2 * p + 1], k = viewPixel(x, y);
    let kind = 1;
    if (k >= 0 && viewBytes[k + 1] > 127) {
      poiIn++;
      const id = dsmBytes[k + 2] * 256 + dsmBytes[k + 3];
      if (viewBytes[k] > 127 || (viewBytes[k + 2] > 127 && hitIds.has(id))) {
        kind = 2;
        list.push({ name: P.name[p], d: Math.hypot(x - sx, y - sy) });
      }
    }
    marks.set([x, y, kind], p * 3);
  }
  updateMesh(gl, R.poiMarks, marks);
  list.sort((a, b) => a.d - b.d);

  const m2 = CELL * CELL;
  setSeg("share", open ? Math.round(100 * seen / open) : 0);
  $("area").innerHTML = `${fmtArea(seen * m2)} <small>of ${fmtArea(open * m2)}</small>`;
  $("road").innerHTML = `${roadSeen} m <small>of ${roadIn} m</small>`;
  $("blds").innerHTML = `${hit} <small>of ${inRange.size}</small>`;
  $("places").innerHTML = `${list.length} <small>of ${poiIn}</small>`;
  $("place-list").innerHTML = list.length
    ? list.slice(0, 8).map(p => `<li title="${esc(p.name)}">${esc(p.name)} <small>${Math.round(p.d)} m</small></li>`).join("")
    : `<li class="none">${poiIn ? "None of the mapped places within range is in view." : "No mapped place within range."}</li>`;

  // each street leaving the intersection
  for (const a of arms) {
    a.sight = 0; a.inFov = true; a.full = false;
    let first = true;
    walkStreet(state.node, a.link, a.end, state.range, (x, y, s) => {
      if (s < 2) return true;                               // the junction itself
      const k = viewPixel(x, y);
      if (k < 0) return false;
      if (first && viewBytes[k + 1] < 128) { a.inFov = false; return false; }
      first = false;
      if (viewBytes[k] < 128) return false;
      a.sight = s;
      return true;
    });
    a.full = a.sight >= state.range - 1.5;
    a.need = stoppingDistance(a.kmh);
  }
  drawArms();
  drawStrip();

  $("lamp-heights").classList.toggle("on", state.height > 3);
  $("lamp-heights").title = "Above the rooftops the result depends on building heights, and most of them are assumed here.";
  $("lamp-inside").classList.toggle("on", selfId > 0);
  $("lamp-inside").classList.toggle("bad", selfId > 0);
}

function fmtArea(m2) { return m2 >= 10000 ? (m2 / 10000).toFixed(m2 >= 100000 ? 0 : 1) + " ha" : Math.round(m2 / 10) * 10 + " m²"; }
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
function setSeg(id, v) { $(id).firstElementChild.textContent = v; }
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = b => COMPASS[Math.round(b / (Math.PI / 4)) % 8];
const CLASS_WORDS = { primary: "Main road", secondary: "Main road", tertiary: "Through street", residential: "Residential street",
  unclassified: "Minor road", service: "Service road", living_street: "Shared street", track: "Track", unknown: "Road" };

function drawArms() {
  const ol = $("arms");
  ol.innerHTML = "";
  arms.forEach((a, i) => {
    const li = document.createElement("li"), b = document.createElement("button");
    const short = a.inFov && !a.full && a.sight < a.need;
    b.type = "button";
    b.className = "arm" + (short ? " short" : "") + (a.inFov ? "" : " off");
    b.setAttribute("aria-pressed", String(i === state.armSel));
    const speed = `${a.kmh} km/h${a.mapped ? "" : " assumed"}`;
    let dist, why;
    if (!a.inFov) { dist = "–"; why = "Outside the field of view"; }
    else if (a.full) { dist = `${Math.round(state.range)} m+`; why = `Clear to the edge of range · ${speed}`; }
    else if (short) { dist = `${Math.round(a.sight)} m`; why = `${Math.round(a.need - a.sight)} m short of the ${Math.round(a.need)} m needed to stop from ${speed}`; }
    else { dist = `${Math.round(a.sight)} m`; why = `Enough to stop from ${speed} (${Math.round(a.need)} m)`; }
    const tick = a.need <= state.range ? `<b style="left:${(100 * a.need / state.range).toFixed(1)}%"></b>` : "";
    b.innerHTML = `<span class="dir">${compass(a.bearing)}</span><span class="name">${esc(a.name || CLASS_WORDS[a.cls] || "Road")}</span>` +
      `<span class="dist">${dist}</span><span class="bar"><i style="width:${a.inFov ? Math.min(100, 100 * a.sight / state.range).toFixed(1) : 0}%"></i>${tick}</span>` +
      `<span class="why">${why}</span>`;
    b.addEventListener("click", () => { state.armSel = i; setHeading(a.bearing); });
    li.append(b);
    ol.append(li);
  });
  if (!arms.length) ol.innerHTML = `<li class="hint">No drivable street meets here.</li>`;
}

// The scan as a picture: one column per direction, one row per beam.
function drawStrip() {
  const cv = $("strip"), ctx = cv.getContext("2d"), img = ctx.createImageData(RI_W, RI_H), d = img.data;
  for (let row = 0; row < RI_H; row++) {
    for (let col = 0; col < RI_W; col++) {
      const s = (row * RI_W + col) * 4, o = ((RI_H - 1 - row) * RI_W + col) * 4;
      const type = riBytes[s + 2] >> 6, dist = (riBytes[s] * 256 + riBytes[s + 1]) / 100;
      const near = Math.max(0, 1 - dist / (state.range * 1.05));
      if (type === 2) { d[o] = 40 + 200 * near; d[o + 1] = 120 + 135 * near; d[o + 2] = 105 + 130 * near; }
      else if (type === 1) { d[o] = 6; d[o + 1] = 40 + 70 * near; d[o + 2] = 34 + 58 * near; }
      else { d[o] = 2; d[o + 1] = 5; d[o + 2] = 5; }
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const full = state.fov >= 359.5;
  $("strip-l").textContent = full ? "behind" : `${Math.round(state.fov / 2)}° left`;
  $("strip-r").textContent = full ? "behind" : `${Math.round(state.fov / 2)}° right`;
}

// ---- drawing ---------------------------------------------------------------------------

function ask() { if (!frameAsked) { frameAsked = true; requestAnimationFrame(frame); } }

function frame(now) {
  frameAsked = false;
  if (state.node < 0) return;
  if (ease) {
    const t = Math.min(1, (now - ease.t0) / ease.ms), k = 1 - Math.pow(1 - t, 3);
    state.cam.tx = ease.x0 + (ease.x1 - ease.x0) * k;
    state.cam.ty = ease.y0 + (ease.y1 - ease.y0) * k;
    if (t >= 1) ease = null; else ask();
  }
  if (scanDirty) scan();
  render(now);
}

function render(now) {
  const cv = $("view");
  fitCanvas(cv);
  const dpr = cv.width / cv.clientWidth;
  const M = mvp(cv.width / cv.height);
  const [sx, sy] = nodeXY(state.node);
  let sweep = 1;
  if (sweepStart) {
    sweep = (now - sweepStart) / SWEEP_MS;
    if (sweep >= 1) { sweep = 1; sweepStart = 0; } else ask();
  }

  bindTarget(gl, null);
  gl.viewport(0, 0, cv.width, cv.height);
  gl.clearColor(0.016, 0.027, 0.030, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);

  const viewU = p => {
    bindTex(gl, 1, R.view, p.u.uView);
    gl.uniform2f(p.u.uWinMin, win.x, win.y);
    gl.uniform1f(p.u.uWinSize, WIN);
    gl.uniformMatrix4fv(p.u.uMVP, false, M);
  };
  gl.useProgram(R.pGround.prog);
  viewU(R.pGround);
  gl.uniform3f(R.pGround.u.uSensor, sx, sy, state.height);
  gl.uniform1f(R.pGround.u.uRange, state.range);
  gl.bindVertexArray(R.land.vao);
  gl.drawArrays(gl.TRIANGLES, 0, R.land.count);

  gl.useProgram(R.pRoad.prog);
  viewU(R.pRoad);
  gl.bindVertexArray(R.roads.vao);
  gl.drawArrays(gl.TRIANGLES, 0, R.roads.count);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  const line = (m, color, mode = gl.LINES) => {
    gl.useProgram(R.pLine.prog);
    gl.uniformMatrix4fv(R.pLine.u.uMVP, false, M);
    gl.uniform4fv(R.pLine.u.uColor, color);
    gl.bindVertexArray(m.vao);
    gl.drawArrays(mode, 0, m.count);
  };
  line(R.coast, [0.11, 0.58, 0.50, 0.9]);

  if (state.cam.dist < 2600) {
    gl.useProgram(R.pMark.prog);
    gl.uniformMatrix4fv(R.pMark.u.uMVP, false, M);
    gl.uniform1f(R.pMark.u.uPx, dpr);
    gl.bindVertexArray(R.nodeMarks.vao);
    gl.drawArrays(gl.POINTS, 0, R.nodeMarks.count);
  }
  line(R.overlay, [1.0, 0.70, 0.14, 0.8]);

  // buildings
  gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.POLYGON_OFFSET_FILL);
  gl.polygonOffset(1, 1);
  gl.useProgram(R.pBuild.prog);
  gl.uniformMatrix4fv(R.pBuild.u.uMVP, false, M);
  dsmUniforms(R.pBuild);
  sensorUniforms(R.pBuild);
  gl.bindVertexArray(R.solid.vao);
  gl.drawArrays(gl.TRIANGLES, 0, R.solid.count);
  gl.disable(gl.POLYGON_OFFSET_FILL);
  gl.enable(gl.BLEND);
  line(R.edges, [0.16, 0.62, 0.54, state.cam.dist < 1500 ? 0.55 : 0.25]);

  // the returns of the scan
  gl.depthMask(false);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  gl.useProgram(R.pPoints.prog);
  gl.uniformMatrix4fv(R.pPoints.u.uMVP, false, M);
  bindTex(gl, 2, R.ri, R.pPoints.u.uRI);
  gl.uniform2i(R.pPoints.u.uSize, RI_W, RI_H);
  gl.uniform3f(R.pPoints.u.uSensor, sx, sy, state.height);
  gl.uniform1f(R.pPoints.u.uHeading, state.heading);
  gl.uniform1f(R.pPoints.u.uFov, state.fov * RAD);
  gl.uniform1f(R.pPoints.u.uElMin, elMin());
  gl.uniform1f(R.pPoints.u.uElMax, EL_MAX);
  gl.uniform1f(R.pPoints.u.uSweep, sweep);
  gl.uniform1f(R.pPoints.u.uPx, Math.max(1.5, 1.6 * dpr));
  bindEmpty(gl);
  gl.drawArrays(gl.POINTS, 0, RI_W * RI_H);
  gl.depthMask(true);
  gl.disable(gl.DEPTH_TEST);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  gl.useProgram(R.pMark.prog);
  gl.uniformMatrix4fv(R.pMark.u.uMVP, false, M);
  gl.uniform1f(R.pMark.u.uPx, dpr);
  gl.bindVertexArray(R.poiMarks.vao);
  gl.drawArrays(gl.POINTS, 0, R.poiMarks.count);

  // the car: an arrow that keeps a readable size
  const Lc = Math.max(5, state.cam.dist * 0.035), sh = Math.sin(state.heading), ch = Math.cos(state.heading);
  const P = (r, f) => [sx + r * ch + f * sh, sy - r * sh + f * ch, 0.2];
  const tip = P(0, Lc * 0.62), l = P(-Lc * 0.34, -Lc * 0.42), n = P(0, -Lc * 0.2), r = P(Lc * 0.34, -Lc * 0.42);
  updateMesh(gl, R.car, new Float32Array([...tip, ...l, ...n, ...tip, ...n, ...r]));
  line(R.car, [0.93, 0.89, 0.82, 1], gl.TRIANGLES);
  updateMesh(gl, R.car, new Float32Array([...tip, ...l, ...n, ...r]));
  line(R.car, [1.0, 0.29, 0.21, 1], gl.LINE_LOOP);

  hud();
}

// Range circle, or the wedge when the field of view is narrower.
function buildOverlay() {
  const [sx, sy] = nodeXY(state.node), pts = [], full = state.fov >= 359.5;
  const half = state.fov * RAD / 2, N = 160;
  for (let i = 0; i < N; i++) {
    const a0 = state.heading - half + (2 * half) * i / N, a1 = state.heading - half + (2 * half) * (i + 1) / N;
    pts.push(sx + Math.sin(a0) * state.range, sy + Math.cos(a0) * state.range, 0.1, sx + Math.sin(a1) * state.range, sy + Math.cos(a1) * state.range, 0.1);
  }
  if (!full) for (const a of [state.heading - half, state.heading + half]) pts.push(sx, sy, 0.1, sx + Math.sin(a) * state.range, sy + Math.cos(a) * state.range, 0.1);
  updateMesh(gl, R.overlay, new Float32Array(pts));
}

function hud() {
  $("north").style.transform = `rotate(${-state.cam.bearing / RAD}deg)`;
  // metres per CSS pixel at the middle of the view
  const cv = $("view"), mPerPx = 2 * state.cam.dist * Math.tan(FOVY / 2) / cv.clientHeight;
  const nice = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find(v => v / mPerPx > 60) || 5000;
  const sc = $("scale");
  sc.firstElementChild.style.width = Math.round(nice / mPerPx) + "px";
  sc.lastElementChild.textContent = nice >= 1000 ? nice / 1000 + " km" : nice + " m";
}

// ---- moving about ---------------------------------------------------------------------------

function nearestIntersection(x, y) {
  let best = -1, bd = Infinity;
  for (let n = 0; n < city.nodes.n; n++) {
    if (city.nodes.deg[n] < 3) continue;
    const d = (city.nodes.xy[2 * n] - x) ** 2 + (city.nodes.xy[2 * n + 1] - y) ** 2;
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}

function setNode(n, { heading = null, fly = true } = {}) {
  if (n < 0) return;
  state.node = n;
  arms = armsOf(n);
  if (heading == null) {
    // face down the biggest street
    const rank = a => (a.cls === "primary" ? 3 : a.cls === "tertiary" ? 2 : 1);
    const best = arms.reduce((b, a, i) => (b < 0 || rank(a) > rank(arms[b]) ? i : b), -1);
    state.armSel = best;
    state.heading = best >= 0 ? arms[best].bearing : 0;
  } else {
    state.heading = heading;
    state.armSel = arms.findIndex(a => angleDiff(a.bearing, heading) < 0.02);
  }
  const [x, y] = nodeXY(n);
  if (fly && !reduceMotion && Math.hypot(state.cam.tx - x, state.cam.ty - y) < 3000) {
    ease = { x0: state.cam.tx, y0: state.cam.ty, x1: x, y1: y, t0: performance.now(), ms: 450 };
  } else { state.cam.tx = x; state.cam.ty = y; ease = null; }
  dsmDirty = true;
  describePlace();
  changed();
}

function setHeading(h) {
  state.heading = (h + 2 * Math.PI) % (2 * Math.PI);
  changed();
}

function changed() {
  buildOverlay();
  scanDirty = true;
  saveHash();
  ask();
}

function describePlace() {
  const names = [...new Set(arms.map(a => a.name).filter(Boolean))];
  const [x, y] = nodeXY(state.node), [lon, lat] = city.lonlat(x, y);
  const ways = arms.length === 3 ? "Three-way" : arms.length === 4 ? "Four-way" : `${arms.length}-way`;
  $("place").textContent = names.length ? names.slice(0, 3).join(" × ") : `${ways} intersection, streets unnamed in the data`;
  $("coords").textContent = `${names.length ? ways + " intersection · " : ""}${Math.abs(lat).toFixed(5)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(5)}° ${lon < 0 ? "W" : "E"}`;
}

function turn(dir) {
  if (!arms.length) return;
  // the next street clockwise (dir +1) or anticlockwise (dir -1) from where the car points
  let best = -1, bd = Infinity;
  arms.forEach((a, i) => {
    let d = ((a.bearing - state.heading) * dir + 4 * Math.PI) % (2 * Math.PI);
    if (d < 0.03) d += 2 * Math.PI;
    if (d < bd) { bd = d; best = i; }
  });
  state.armSel = best;
  setHeading(arms[best].bearing);
}

function driveOn() {
  if (!arms.length) return;
  let i = state.armSel;
  if (i < 0) i = arms.reduce((b, a, k) => (angleDiff(a.bearing, state.heading) < angleDiff(arms[b].bearing, state.heading) ? k : b), 0);
  let { link, end } = arms[i], node = state.node, inB = arms[i].bearing;
  for (let guard = 0; guard < 60; guard++) {
    const pts = linkPoints(link, end), a = pts[pts.length - 2], b = pts[pts.length - 1];
    inB = bearingOf(b[0] - a[0], b[1] - a[1]);
    node = end === 0 ? city.links.b[link] : city.links.a[link];
    if (city.nodes.deg[node] >= 3) break;
    const next = city.nodes.links[node].find(c => c.link !== link && city.links.drive[c.link]);
    if (!next) return;                    // dead end: stay put
    link = next.link; end = next.end;
  }
  if (node === state.node) return;
  const nextArms = armsOf(node);
  const ahead = nextArms.reduce((b, a) => (!b || angleDiff(a.bearing, inB) < angleDiff(b.bearing, inB) ? a : b), null);
  setNode(node, { heading: ahead && angleDiff(ahead.bearing, inB) < Math.PI / 2 ? ahead.bearing : inB });
}

function zoomBy(f, px, py) {
  const before = px != null ? groundAt(px, py) : null;
  state.cam.dist = Math.min(14000, Math.max(70, state.cam.dist * f));
  if (before) {
    const after = groundAt(px, py);
    if (after) { state.cam.tx += before[0] - after[0]; state.cam.ty += before[1] - after[1]; }
  }
  ease = null;
  ask();
}

function wire() {
  const cv = $("view"), pts = new Map();
  let drag = null;
  cv.addEventListener("contextmenu", e => e.preventDefault());
  cv.addEventListener("pointerdown", e => {
    cv.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    const orbit = e.button === 2 || e.shiftKey || e.ctrlKey;
    drag = { x: e.offsetX, y: e.offsetY, t: performance.now(), moved: 0, orbit, grab: groundAt(e.offsetX, e.offsetY), pinch: null };
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      drag.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), ang: Math.atan2(b.y - a.y, b.x - a.x), dist: state.cam.dist, bearing: state.cam.bearing };
    }
  });
  cv.addEventListener("pointermove", e => {
    if (!pts.has(e.pointerId) || !drag) return;
    const prev = pts.get(e.pointerId), dx = e.offsetX - prev.x, dy = e.offsetY - prev.y;
    pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    drag.moved += Math.abs(dx) + Math.abs(dy);
    ease = null;
    if (pts.size === 2 && drag.pinch) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
      state.cam.dist = Math.min(14000, Math.max(70, drag.pinch.dist * drag.pinch.d / Math.max(d, 1)));
      state.cam.bearing = drag.pinch.bearing + (ang - drag.pinch.ang);
    } else if (drag.orbit) {
      state.cam.bearing += dx * 0.006;
      state.cam.tilt = Math.min(72 * RAD, Math.max(0, state.cam.tilt - dy * 0.006));
      state.tiltOn = state.cam.tilt > 0.05;
      $("tilt").setAttribute("aria-pressed", String(state.tiltOn));
    } else if (drag.grab) {
      const g = groundAt(e.offsetX, e.offsetY);
      if (g) { state.cam.tx += drag.grab[0] - g[0]; state.cam.ty += drag.grab[1] - g[1]; }
    }
    ask();
  });
  const up = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (drag && e.type === "pointerup" && drag.moved < 6 && performance.now() - drag.t < 600 && !drag.pinch) {
      const g = groundAt(e.offsetX, e.offsetY);
      if (g) setNode(nearestIntersection(g[0], g[1]));
    }
    if (!pts.size) drag = null;
  };
  cv.addEventListener("pointerup", up);
  cv.addEventListener("pointercancel", up);
  cv.addEventListener("wheel", e => { e.preventDefault(); zoomBy(Math.exp(e.deltaY * 0.0014), e.offsetX, e.offsetY); }, { passive: false });

  addEventListener("keydown", e => {
    if (e.target.matches("input, select, textarea") || $("about").open || e.metaKey || e.ctrlKey || e.altKey) return;
    const act = { ArrowUp: driveOn, ArrowLeft: () => turn(-1), ArrowRight: () => turn(1), ArrowDown: () => setHeading(state.heading + Math.PI),
                  "+": () => zoomBy(0.8), "=": () => zoomBy(0.8), "-": () => zoomBy(1.25) }[e.key];
    if (act) { e.preventDefault(); act(); }
  });

  $("zoom-in").addEventListener("click", () => zoomBy(0.75));
  $("zoom-out").addEventListener("click", () => zoomBy(1.33));
  $("recentre").addEventListener("click", () => { const [x, y] = nodeXY(state.node); state.cam.tx = x; state.cam.ty = y; state.cam.dist = Math.max(260, state.range * 4.2); ask(); });
  $("tilt").addEventListener("click", () => {
    state.tiltOn = !state.tiltOn;
    state.cam.tilt = state.tiltOn ? 52 * RAD : 0;
    $("tilt").setAttribute("aria-pressed", String(state.tiltOn));
    ask();
  });
  $("turn-left").addEventListener("click", () => turn(-1));
  $("turn-right").addEventListener("click", () => turn(1));
  $("go").addEventListener("click", driveOn);

  $("height").addEventListener("input", e => { state.height = heightFromLever(+e.target.value); showLevers(); changed(); });
  $("range").addEventListener("input", e => { state.range = +e.target.value; showLevers(); changed(); });
  $("fov").addEventListener("input", e => { state.fov = +e.target.value; showLevers(); changed(); });

  $("about-open").addEventListener("click", () => $("about").showModal());
  $("about-close").addEventListener("click", () => $("about").close());
  $("about").addEventListener("click", e => { if (e.target === $("about")) $("about").close(); });

  const soft = /swiftshader|llvmpipe|software|basic render/i.test(G.renderer);
  $("lamp-soft").classList.toggle("on", soft);
  $("lamp-soft").title = "The browser is drawing in software, so scans are slow.";
}

// The height lever runs from 1 m to 30 m on a log scale: most of its travel is near the road.
const heightFromLever = v => Math.round(Math.pow(30, v / 100) * 10) / 10;
const leverFromHeight = h => Math.round(100 * Math.log(h) / Math.log(30));
function showLevers() {
  setSeg("height-out", state.height.toFixed(1));
  setSeg("range-out", state.range);
  setSeg("fov-out", state.fov);
  const h = state.height;
  $("height-band").textContent = h < 1.5 ? "driver's eye" : h < 2.4 ? "car roof" : h < 4.5 ? "bus or truck roof" : h < 12 ? "camera on a pole" : "drone";
  $("height").setAttribute("aria-valuetext", `${h.toFixed(1)} metres`);
}

// ---- address -----------------------------------------------------------------------------

function saveHash() {
  const [x, y] = nodeXY(state.node), [lon, lat] = city.lonlat(x, y);
  const h = `#${lat.toFixed(5)},${lon.toFixed(5)},h${Math.round(state.heading / RAD)},s${state.height},r${state.range},f${state.fov}`;
  history.replaceState(null, "", h);
}

function restoreOrDefault() {
  const m = location.hash.match(/^#(-?[\d.]+),(-?[\d.]+)(?:,h(\d+))?(?:,s([\d.]+))?(?:,r(\d+))?(?:,f(\d+))?/);
  let node = -1, heading = null;
  if (m) {
    const lat = +m[1], lon = +m[2];
    let bd = Infinity;
    for (let n = 0; n < city.nodes.n; n++) {
      if (city.nodes.deg[n] < 3) continue;
      const [lo, la] = city.lonlat(city.nodes.xy[2 * n], city.nodes.xy[2 * n + 1]);
      const d = ((lo - lon) * Math.cos(lat * RAD)) ** 2 + (la - lat) ** 2;
      if (d < bd) { bd = d; node = n; }
    }
    if (m[3]) heading = (+m[3] % 360) * RAD;
    if (m[4]) state.height = Math.min(30, Math.max(1, +m[4]));
    if (m[5]) state.range = Math.min(R_MAX, Math.max(30, +m[5]));
    if (m[6]) state.fov = Math.min(360, Math.max(30, +m[6]));
  }
  // Boulevard Al Moukaouama at Avenue Imlili, in the dense centre
  if (node < 0) node = nearestIntersection(5192, 4881);
  $("height").value = leverFromHeight(state.height);
  $("range").value = state.range;
  $("fov").value = state.fov;
  showLevers();
  state.cam.dist = Math.max(260, state.range * 4.2);
  setNode(node, { heading, fly: false });
}

function fillAbout() {
  const s = city.meta.stats, pct = Math.round(100 * s.height_assumed / s.buildings);
  $("about-heights").textContent = `Heights are thin: ${s.height_mapped} of ${s.buildings.toLocaleString("en")} buildings have a mapped height and ${s.height_from_floors} a floor count. The other ${pct}% are assumed to have two floors, 6.4 m. From a car that changes nothing, because every building is taller than the sensor. Raise the sensor above the rooftops and the result leans on those assumed heights, so a lamp comes on.`;
  $("about-data").innerHTML = `Buildings, roads and places: <a href="https://overturemaps.org">Overture Maps</a> release ${esc(city.meta.overture_release)}, which includes © OpenStreetMap contributors and Microsoft ML Buildings (ODbL). ` +
    `${s.buildings.toLocaleString("en")} footprints, ${s.road_km} km of road, ${s.intersections.toLocaleString("en")} intersections, ${s.pois} places.`;
}

main();
