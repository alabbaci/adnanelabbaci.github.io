/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* "Living model" engine — the city as an architectural model in three.js.

   Land-only district blocks (the sea and the bay already cut out) stand on a plinth
   with the water as a quiet inlay. Matte clay material, soft shadows, ambient
   occlusion, studio environment light. The active indicator is "projected" onto the
   model: colour sweeps across the blocks; blocks rise only for amount-like indicators.
   Labels are HTML (CSS2D) so Arabic shapes correctly. Renders on demand.

   Engine contract (shared with the MapLibre engine, see views/city/map.js):
     createModelEngine(container, opts) → {
       ready, setTargets(targets, {ramp, duration, stagger, sweep}), setSelected(id),
       setHover(id), setLabels(items), focus(id), orbit(on), resize(), destroy() }
     targets: { areaId: { t: 0..1 colour position, h: 0..1 height share, na, dim } }

   opts.miniature: the model as a small linked panel (the workspace's «المجسم»). A
   tabletop miniature on a transparent canvas: the city cut out of a slab (water as its
   top) with a soft contact shadow, sharp blocks with hairline top edges, studio light
   without post-processing (no AO / bloom: cheap at panel size). The whole city — or
   the whole ranking line — is always framed with a margin, measured on screen (also
   after a resize, a new indicator or a selection; the camera glides back home after
   the user lets go). Selection and hover are drawn as outlines; the real-city lenses
   stay off (the city beside it carries the detail). Low classes recede (less chroma,
   closer to the background), high classes carry the colour, n/a is a grey ghost. */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { createLenses } from "./lenses.js";
import { watchContextLoss } from "./context-loss.js";
import { UNIT, ease, polys, projector, ringCentroid, rampColor } from "./geo-core.js";

const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const MAX_H = 48;            // tallest block (scene units, ≈3.4 km — model exaggeration) for amount indicators
const BASE_H = 0.45;         // plinth height every block keeps
const GAP = 0.992;           // each land part shrinks toward its centre → hairline creases
const TOKEN = 11;            // ranking mode: every district shrinks/grows to this footprint
const RANK_MAX = 165;         // ranking mode: tallest bar (value share 1)
const UP = new THREE.Vector3(0, 1, 0);

const THEMES = {
  light: { ground: "#e9edf5", plinth: "#f2f3f7", water: "#8fb5e6", clay: "#f4f2ee", na: "#d9dce4", dim: "#e3e5eb", fog: "#e9edf5", edge: "#ffffff", hemiSky: "#ffffff", hemiGround: "#c9cfdd" },
  dark: { ground: "#171b29", plinth: "#1e2335", water: "#1e3b6b", clay: "#3b4362", na: "#323954", dim: "#2a3048", fog: "#171b29", edge: "#c9d1ff", hemiSky: "#c8d0ff", hemiGround: "#1a1f30" },
};

/* the miniature's own palette: slab, water inlay, hairlines, highlight */
const MINI = {
  light: { slabTop: "#b4c8e2", slabSide: "#cdd3df", plinth: "#e4e7ee", clay: "#ece9e3", na: "#cdd0d8", naOpacity: 0.5, dim: "#e6e8ee",
    bg: "#eef0f5", hair: "#ffffff", hairOpacity: 0.75, sel: "#3346c0", hover: "#5b6bd6", shadow: 0.34, shadowColor: "#1d2540",
    hemiSky: "#ffffff", hemiGround: "#d6d2c9", hemi: 1.3, key: 1.5, fill: 0.45, env: 0.22, exposure: 1.0 },
  dark: { slabTop: "#2a4673", slabSide: "#262d45", plinth: "#262c42", clay: "#454c66", na: "#3f4459", naOpacity: 0.45, dim: "#2e3449",
    bg: "#1a1f33", hair: "#dfe4ff", hairOpacity: 0.22, sel: "#aab6ff", hover: "#8e9cf2", shadow: 0.7, shadowColor: "#000000",
    hemiSky: "#dfe4ff", hemiGround: "#2a2f44", hemi: 1.2, key: 1.4, fill: 0.45, env: 0.2, exposure: 1.06 },
};
const SLAB = 4.5;            // miniature: thickness of the slab the city is cut out of

const easeOut = (x) => 1 - Math.pow(1 - x, 3);

/* GeoJSON (multi)polygon → THREE.Shape[] in plane coords, each part shrunk a hair */
function shapesFor(geom, project, gap = GAP) {
  const out = [];
  for (const poly of polys(geom)) {
    const outer = poly[0].map(project);
    const c = ringCentroid(outer);
    const shrink = ([x, y]) => new THREE.Vector2(c.x + (x - c.x) * gap, c.y + (y - c.y) * gap);
    let pts = outer.map(shrink);
    if (THREE.ShapeUtils.isClockWise(pts)) pts = pts.reverse();
    const shape = new THREE.Shape(pts);
    const rings = [pts];
    for (const hole of poly.slice(1)) {
      let hp = hole.map(project).map(shrink);
      if (!THREE.ShapeUtils.isClockWise(hp)) hp = hp.reverse();
      shape.holes.push(new THREE.Path(hp));
      rings.push(hp);
    }
    out.push({ shape, centroid: c, rings });
  }
  return out;
}

/* rings (shape plane) → hairline segments on the block's top (local y = 0, moved with the height) */
function ringLines(rings) {
  const pos = [];
  for (const r of rings) for (let i = 0; i < r.length; i += 1) {
    const p = r[i], q = r[(i + 1) % r.length];
    if (p.equals(q)) continue;
    pos.push(p.x, 0, -p.y, q.x, 0, -q.y);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/* rings → a flat ribbon of width w along them (a visible outline: WebGL lines stay 1 px) */
function ringRibbon(rings, w) {
  const pos = [];
  const d = new THREE.Vector2(), n = new THREE.Vector2(), a = new THREE.Vector2(), b = new THREE.Vector2();
  for (const r of rings) for (let i = 0; i < r.length; i += 1) {
    const p = r[i], q = r[(i + 1) % r.length];
    d.subVectors(q, p);
    const len = d.length();
    if (len < 1e-6) continue;
    d.divideScalar(len);
    n.set(-d.y, d.x).multiplyScalar(w / 2);
    a.copy(p).addScaledVector(d, -w / 2);   // overlap at the joints
    b.copy(q).addScaledVector(d, w / 2);
    const c = [[a.x + n.x, a.y + n.y], [a.x - n.x, a.y - n.y], [b.x - n.x, b.y - n.y], [b.x + n.x, b.y + n.y]];
    for (const k of [0, 1, 2, 0, 2, 3]) pos.push(c[k][0], 0, -c[k][1]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/* a soft contact shadow: the footprints, blurred, as a texture under the slab */
function contactShadow(shapesList, box, size = 512) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const ctx = cv.getContext("2d");
  const sx = size / (box.max.x - box.min.x);
  const sy = size / (box.max.y - box.min.y);
  const X = (x) => (x - box.min.x) * sx;
  const Y = (y) => (box.max.y - y) * sy;
  // drawn off-canvas: only the blurred shadow lands on it (works without ctx.filter)
  ctx.shadowColor = "#ffffff";   // white + alpha: the material's colour tints it
  ctx.shadowBlur = size / 20;
  ctx.shadowOffsetX = size * 2;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  for (const shape of shapesList) {
    const pts = shape.getPoints(1);
    pts.forEach((p, i) => (i ? ctx.lineTo(X(p.x) - size * 2, Y(p.y)) : ctx.moveTo(X(p.x) - size * 2, Y(p.y))));
    ctx.closePath();
  }
  ctx.fill("nonzero");
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

function mixHex(a, b, k) {
  return new THREE.Color(a).lerp(new THREE.Color(b), k);
}

/* ================================================================ */

export function createModelEngine(container, opts) {
  const { fc, land, theme = "light", lang = "ar", names = {}, onHover, onClick, onUserInteract } = opts;
  const interactive = opts.interactive !== false; // false = backdrop (hero): no controls, no picking
  const dark = theme === "dark";
  const mini = Boolean(opts.miniature);
  const M = MINI[dark ? "dark" : "light"];
  const P = mini ? { ...(THEMES[theme] || THEMES.light), plinth: M.plinth, clay: M.clay, na: M.na, dim: M.dim } : (THEMES[theme] || THEMES.light);
  let alive = true;
  let dirty = true;
  let orbitOn = false;
  const tweens = new Set();

  /* ---------- renderer ---------- */
  // the miniature: transparent (the panel's own surface shows), a pixel ratio of at most 2
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: mini, powerPreference: mini ? "default" : "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = mini ? M.exposure : dark ? 1.05 : 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = mini ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
  if (mini) renderer.setClearColor(0x000000, 0);
  else renderer.setClearColor(P.ground);
  container.appendChild(renderer.domElement);
  renderer.domElement.classList.add("model-canvas");
  const unwatchContext = watchContextLoss(renderer.domElement, container);

  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = "model-labels";
  container.appendChild(labelRenderer.domElement);

  const scene = new THREE.Scene();
  if (!mini) {
    scene.background = new THREE.Color(P.ground);
    scene.fog = new THREE.Fog(P.fog, 420, 900);
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = mini ? M.env : dark ? 0.3 : 0.38;

  const camera = new THREE.PerspectiveCamera(32, 1, 1, 3000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;
  controls.minPolarAngle = 0.25;
  controls.maxPolarAngle = 1.22;
  controls.minDistance = 60;
  controls.maxDistance = 900;
  controls.autoRotateSpeed = -0.35;
  controls.enabled = interactive;
  controls.addEventListener("change", () => { dirty = true; });
  controls.addEventListener("start", () => { onUserInteract?.(); });
  // miniature: turn and tilt, no panning; let go and it glides back to the framed view
  let settled = false;   // the first framing is done
  let held = false;      // the user has moved the camera (no automatic re-framing meanwhile)
  let backT = 0;
  if (mini) {
    controls.enablePan = false;
    controls.minDistance = 20;
    controls.maxDistance = 3000;
    controls.addEventListener("start", () => { held = true; clearTimeout(backT); });
    controls.addEventListener("end", () => {
      clearTimeout(backT);
      backT = setTimeout(() => { held = false; if (alive) reframe(1400); }, 4500);
    });
  }

  /* lights: soft sky fill + one low "gallery" key light with shadows */
  scene.add(new THREE.HemisphereLight(mini ? M.hemiSky : P.hemiSky, mini ? M.hemiGround : P.hemiGround, mini ? M.hemi : dark ? 0.55 : 0.6));
  // low warm key light from the south-west → long readable shadows
  // (miniature: a higher studio key — short soft shadows that never swallow a block)
  const sun = new THREE.DirectionalLight(0xfff4e6, mini ? M.key : dark ? 1.8 : 2.6);
  if (mini) sun.position.set(-150, 260, 150);
  else sun.position.set(-230, 170, 190);
  sun.castShadow = true;
  sun.shadow.mapSize.set(mini ? 1024 : 2048, mini ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -230, right: 230, top: 230, bottom: -230, near: 10, far: 900 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.6;
  sun.shadow.radius = mini ? 4 : 3;
  scene.add(sun);
  if (mini) {
    // a cool fill from the opposite side: the shaded walls stay readable, never black
    const fill = new THREE.DirectionalLight(dark ? 0xc8d0ff : 0xe8eeff, M.fill);
    fill.position.set(180, 120, -90);
    scene.add(fill);
  }

  /* post: ambient occlusion makes relative heights read at a glance (skipped on touch,
     and in the miniature: at panel size it costs more than it shows) */
  const composer = mini ? null : new EffectComposer(renderer);
  composer?.addPass(new RenderPass(scene, camera));
  const coarse = matchMedia("(pointer: coarse)").matches;
  let gtao = null;
  if (!coarse && !mini) {
    gtao = new GTAOPass(scene, camera, 1, 1);
    gtao.output = GTAOPass.OUTPUT.Default;
    gtao.blendIntensity = dark ? 0.8 : 1.0;
    gtao.updateGtaoMaterial({ radius: 6, distanceExponent: 1.4, thickness: 3, scale: 1 });
    composer.addPass(gtao);
  }
  // translucent overlays (air haze) render after AO — GTAO would read sprites as solid geometry
  const overlay = new THREE.Scene();
  const overlayPass = new RenderPass(overlay, camera);
  overlayPass.clear = false;
  overlayPass.clearDepth = true;
  composer?.addPass(overlayPass);
  // night model: lit lines, parks and beacons bloom softly (dark theme only)
  let bloom = null;
  if (dark && !mini) {
    bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.5, 0.78);
    composer.addPass(bloom);
  }
  composer?.addPass(new OutputPass());
  // the miniature renders straight to the canvas (tone mapping + sRGB in the materials)
  function draw() {
    if (composer) { composer.render(); return; }
    renderer.render(scene, camera);
    if (overlay.children.some((o) => o.children.length)) {
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.render(overlay, camera);
      renderer.autoClear = true;
    }
  }

  /* ---------- scene content ---------- */
  const project = projector(fc);
  const blocks = new Map();   // id → { mesh, mat, base(Float32Array), top idx, h, color, centroid, label }
  const group = new THREE.Group();
  scene.add(group);

  // ground + plinth + water inlay (full district footprints incl. water)
  const ground = new THREE.Mesh(new THREE.CircleGeometry(900, 64), new THREE.MeshStandardMaterial({ color: P.ground, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.6;
  ground.receiveShadow = true;
  ground.visible = !mini;
  scene.add(ground);

  // miniature: one slab cut to the city's outline (unshrunk — no cracks), its top the water
  const waterShapes = [];
  for (const f of fc.features) for (const s of shapesFor(f.geometry, project, mini ? 1 : GAP)) waterShapes.push(s.shape);
  const water = mini
    ? new THREE.Mesh(
      new THREE.ExtrudeGeometry(waterShapes, { depth: SLAB, bevelEnabled: false, curveSegments: 1 }).rotateX(-Math.PI / 2).translate(0, -SLAB - 0.08, 0),   // a hair under the blocks' feet: no shadow acne
      [new THREE.MeshStandardMaterial({ color: M.slabTop, roughness: 0.55, metalness: 0.05, envMapIntensity: 0.8 }),
        new THREE.MeshStandardMaterial({ color: M.slabSide, roughness: 0.9 })])
    : new THREE.Mesh(
      new THREE.ExtrudeGeometry(waterShapes, { depth: 0.5, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, -0.5, 0),
      new THREE.MeshStandardMaterial({ color: P.water, roughness: 0.2, metalness: 0.25, envMapIntensity: 1.2 }));
  water.receiveShadow = true;
  scene.add(water);
  const baseMats = [].concat(water.material);
  // …and under it, a soft contact shadow on the panel's floor
  let floor = null;
  if (mini) {
    const fb = new THREE.Box2();
    for (const sh of waterShapes) for (const p of sh.getPoints(1)) fb.expandByPoint(p);
    fb.expandByScalar(Math.max(fb.max.x - fb.min.x, fb.max.y - fb.min.y) * 0.12);
    const fw = fb.max.x - fb.min.x, fh = fb.max.y - fb.min.y;
    const fmat = new THREE.MeshBasicMaterial({ map: contactShadow(waterShapes, fb), color: M.shadowColor, transparent: true, opacity: M.shadow, depthWrite: false, toneMapped: false });
    floor = new THREE.Mesh(new THREE.PlaneGeometry(fw, fh).rotateX(-Math.PI / 2), fmat);
    // a touch away from the key light: the slab seems to float a hair above the floor
    floor.position.set((fb.min.x + fb.max.x) / 2 + 1.5, -SLAB - 0.6, -(fb.min.y + fb.max.y) / 2 - 1.2);
    floor.renderOrder = -1;
    scene.add(floor);
    baseMats.push(fmat);
  }
  const baseTo = baseMats.map((m) => m.opacity);
  let baseK = 1;   // the slab / water / floor: shown (1) on the map, faded out (0) in the ranking
  function setBase(k, settle = false) {
    baseK = k;
    baseMats.forEach((m, i) => {
      const solid = settle && k >= 1 && m !== floor?.material;
      if (m.transparent === solid) { m.transparent = !solid; m.needsUpdate = true; }
      m.opacity = baseTo[i] * k;
    });
    water.visible = k > 0.001;
    if (floor) floor.visible = k > 0.001;
  }

  const landFc = land || fc;
  let bounds = new THREE.Box3();
  for (const f of landFc.features) {
    const id = f.properties.id;
    const parts = shapesFor(f.geometry, project, mini ? 0.995 : GAP);
    if (!parts.length) continue;
    // miniature: sharp blocks (no bevel) — the top edge is a clean line
    const geo = new THREE.ExtrudeGeometry(parts.map((p) => p.shape), mini
      ? { depth: 1, bevelEnabled: false, curveSegments: 1 }
      : { depth: 1, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.12, bevelSegments: 2, curveSegments: 1 });
    geo.rotateX(-Math.PI / 2);   // shape Y (north) → −Z; extrusion → +Y
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    const bb = geo.boundingBox;
    const size = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z, 1);
    const pos = geo.attributes.position;
    const base = Float32Array.from(pos.array);
    const top = [];
    for (let i = 0; i < pos.count; i += 1) if (base[i * 3 + 1] > 0.5) top.push(i);
    const mat = new THREE.MeshStandardMaterial({ color: P.clay, roughness: mini ? 0.82 : 0.72, metalness: 0, emissive: 0x000000 });
    if (mini) Object.assign(mat, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });   // hairlines sit on top
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.id = id;
    group.add(mesh);
    // miniature: a hairline around the top (the cut edge of a paper model); outlines for hover/selection
    let hair = null, rings = null;
    if (mini) {
      rings = parts.flatMap((p) => p.rings);
      hair = new THREE.LineSegments(ringLines(rings), new THREE.LineBasicMaterial({ color: M.hair, transparent: true, opacity: M.hairOpacity, depthWrite: false }));
      hair.renderOrder = 2;
      mesh.add(hair);
    }
    // label anchor: the largest part's centre
    const big = parts.reduce((a, b) => (b.centroid.area > a.centroid.area ? b : a));
    const anchor = new THREE.Vector3(big.centroid.x, 0, -big.centroid.y);
    const labelEl = document.createElement("div");
    labelEl.className = "model-label";
    labelEl.dir = lang === "ar" ? "rtl" : "ltr";
    const label = new CSS2DObject(labelEl);
    label.position.copy(anchor);
    label.visible = false;
    scene.add(label);
    // at/s/rot/lift: where the district stands now (its home on the map, or a ranking slot)
    const b = { mesh, mat, base, top, h: 0, color: new THREE.Color(P.clay), anchor, label, labelEl,
      size, at: anchor.clone(), s: 1, rot: 0, lift: 0, dest: anchor.clone(), destS: 1,
      hair, rings, ring: null, hT: BASE_H, foot: bb.clone() };
    blocks.set(id, b);
    setBlockHeight(b, BASE_H);
  }
  bounds.setFromObject(group);
  const center = bounds.getCenter(new THREE.Vector3());
  const span = bounds.getSize(new THREE.Vector3());
  const radius = Math.max(span.x, span.z) / 2;

  function setBlockHeight(b, h) {
    b.h = h;
    const pos = b.mesh.geometry.attributes.position;
    for (const i of b.top) pos.array[i * 3 + 1] = b.base[i * 3 + 1] - 1 + h;
    pos.needsUpdate = true;
    b.mesh.geometry.computeBoundingSphere();
    b.label.position.y = h + 0.8 + b.lift;
    if (b.hair) b.hair.position.y = h + 0.01;
    if (b.ring) b.ring.position.y = h + 0.03;
  }

  /* move a district: scale/turn about its anchor, anchor lands on b.at */
  function place(b) {
    const off = new THREE.Vector3(b.anchor.x * b.s, 0, b.anchor.z * b.s).applyAxisAngle(UP, b.rot);
    b.mesh.scale.set(b.s, 1, b.s);
    b.mesh.rotation.y = b.rot;
    b.mesh.position.set(b.at.x - off.x, b.lift, b.at.z - off.z);
    b.label.position.set(b.at.x, b.h + 0.8 + b.lift, b.at.z);
  }

  /* ---------- camera ---------- */
  let padding = { left: 0, right: 0, top: 0, bottom: 0, ...(opts.padding || {}) };

  /* miniature framing, measured on screen: the camera looks along `dir`; the distance and
     the aim are solved so every point lands inside the frame minus the margins (px) —
     centred in the free part, as large as it can be */
  const fitCam = new THREE.PerspectiveCamera();
  function fitView(dir, aim, pts, m) {
    const w = container.clientWidth || 1;
    const hgt = container.clientHeight || 1;
    fitCam.copy(camera);
    fitCam.clearViewOffset();
    fitCam.aspect = w / hgt;
    fitCam.updateProjectionMatrix();
    const xLo = -1 + (2 * m.left) / w, xHi = 1 - (2 * m.right) / w;
    const yLo = -1 + (2 * m.bottom) / hgt, yHi = 1 - (2 * m.top) / hgt;
    const target = aim.clone();
    const v = new THREE.Vector3();
    const box = (d) => {
      fitCam.position.copy(target).addScaledVector(dir, d);
      fitCam.lookAt(target);
      fitCam.updateMatrixWorld();
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, behind = false;
      for (const p of pts) {
        v.copy(p).project(fitCam);
        if (v.z > 1) behind = true;
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      }
      return { x0, x1, y0, y1, behind };
    };
    const tanV = Math.tan(THREE.MathUtils.degToRad(fitCam.fov / 2));
    const right = new THREE.Vector3(), up = new THREE.Vector3();
    let d = 300;
    for (let pass = 0; pass < 4; pass += 1) {
      // the size: the largest model whose extent fits the free box
      let lo = 20, hi = 3000;
      for (let i = 0; i < 26; i += 1) {
        const mid = (lo + hi) / 2;
        const b = box(mid);
        if (!b.behind && b.x1 - b.x0 <= xHi - xLo && b.y1 - b.y0 <= yHi - yLo) hi = mid; else lo = mid;
      }
      d = hi;
      // the aim: move the model's on-screen box onto the free box's centre
      const b = box(d);
      const dx = (b.x0 + b.x1) / 2 - (xLo + xHi) / 2;
      const dy = (b.y0 + b.y1) / 2 - (yLo + yHi) / 2;
      if (Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) break;
      right.setFromMatrixColumn(fitCam.matrixWorld, 0);
      up.setFromMatrixColumn(fitCam.matrixWorld, 1);
      target.addScaledVector(right, dx * d * tanV * fitCam.aspect).addScaledVector(up, dy * d * tanV);
    }
    // guarantee: back off until every point is strictly inside
    for (let i = 0; i < 40; i += 1) {
      const b = box(d);
      if (!b.behind && b.x0 >= xLo && b.x1 <= xHi && b.y0 >= yLo && b.y1 <= yHi) break;
      d *= 1.02;
    }
    return { pos: target.clone().addScaledVector(dir, d), target };
  }

  // the outline samples the miniature frames: slab rim (top and foot), block tops at their final height
  const rimPts = [];
  if (mini) {
    const all = waterShapes.flatMap((sh) => sh.getPoints(1));
    const step = Math.max(1, Math.floor(all.length / 360));
    for (let i = 0; i < all.length; i += step) {
      rimPts.push(new THREE.Vector3(all[i].x, 0, -all[i].y), new THREE.Vector3(all[i].x, -SLAB, -all[i].y));
    }
  }
  const MINI_DIR = new THREE.Vector3(0.2, 0.86, 1).normalize();   // ≈ 40° above the horizon, a little from the east
  function miniMargins(extra = {}) {
    // the panel's padding (its header) plus a calm margin all round
    return { left: padding.left + 14 + (extra.side || 0), right: padding.right + 14 + (extra.side || 0), top: padding.top + 10 + (extra.top || 0), bottom: padding.bottom + 12 };
  }
  function miniHome() {
    const pts = [...rimPts];
    for (const b of blocks.values()) {
      if (b.hT <= BASE_H + 0.5) continue;
      const f = b.foot;
      for (const x of [f.min.x, f.max.x]) for (const z of [f.min.z, f.max.z]) pts.push(new THREE.Vector3(x, b.hT, z));
    }
    return fitView(MINI_DIR, center.clone().setY(0), pts, miniMargins());
  }

  const homeView = () => {
    if (mini) return miniHome();
    // fit the whole model into the free part of the frame (what the panels leave over)
    const w = container.clientWidth || 1;
    const hgt = container.clientHeight || 1;
    const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
    const freeW = Math.max(200, w - padding.left - padding.right);
    const freeH = Math.max(200, hgt - padding.top - padding.bottom);
    const hHalf = Math.atan(Math.tan(vHalf) * (freeW / hgt));
    const vFree = Math.atan(Math.tan(vHalf) * (freeH / hgt));
    // opts.fit < 1 frames tighter (hero: a bigger model that may bleed off the edge)
    const d = Math.max(radius * 1.04 / Math.tan(hHalf), radius * 0.62 / Math.tan(vFree)) * (opts.fit || 1);
    return { pos: new THREE.Vector3(center.x + d * 0.14, d * 0.5, center.z + d * 0.84), target: center.clone() };
  };

  function applyViewOffset() {
    if (mini) { camera.clearViewOffset(); dirty = true; return; }   // the miniature frames by itself (fitView)
    const w = container.clientWidth || 1;
    const hgt = container.clientHeight || 1;
    const dx = (padding.left - padding.right) / 2;
    const dy = (padding.top - padding.bottom) / 2;
    camera.setViewOffset(w, hgt, -dx, -dy, w, hgt);
    dirty = true;
  }

  let camTok = 0;   // a newer camera move supersedes an older one (no tug-of-war)
  let flying = false;
  function flyTo(pos, target, duration = 1600) {
    if (REDUCED) duration = 0;
    const my = ++camTok;
    flying = true;
    const p0 = camera.position.clone();
    const t0 = controls.target.clone();
    return tween(duration, (k) => {
      if (my !== camTok) return;
      const e = ease(k);
      camera.position.lerpVectors(p0, pos, e);
      controls.target.lerpVectors(t0, target, e);
      if (k >= 1) flying = false;
    });
  }

  /* cinematic drift: once a fly-in has landed, the camera keeps creeping in (or out)
     at `rate` per second until it reaches a floor — the slow push-in of a film shot.
     Stops on its own; orbit and user input are unaffected. */
  let driftRate = 0;
  let driftFloor = 0;
  function stepDrift(dt) {
    if (!driftRate || flying || REDUCED) return false;
    const off = camera.position.clone().sub(controls.target);
    const d = off.length();
    if (!driftFloor) driftFloor = d * (driftRate < 0 ? 0.6 : 1.5);
    if (driftRate < 0 ? d <= driftFloor : d >= driftFloor) return false;
    const k = 1 + (driftRate * dt) / 1000;
    const nd = driftRate < 0 ? Math.max(driftFloor, d * k) : Math.min(driftFloor, d * k);
    camera.position.copy(controls.target).addScaledVector(off, nd / d);
    return true;
  }

  /* generic tween runner (drives on-demand rendering) */
  function tween(duration, step) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const tw = { step: (now) => {
        const k = duration ? Math.min(1, (now - t0) / duration) : 1;
        step(k);
        if (k >= 1) { tweens.delete(tw); resolve(); }
      } };
      tweens.add(tw);
      dirty = true;
    });
  }

  /* ---------- lenses (real-city detail per indicator) ---------- */
  let lensOverride = null;   // district whose bar gives way to its real buildings
  let lensMute = 0;          // how much the district colours step back while a lens shows
  let lensClose = false;     // camera currently pulled in for a detail lens
  const lenses = createLenses({ scene, overlay, project, blocks, theme, layers: opts.layers, tween, invalidate: () => { dirty = true; } });

  /* ---------- render loop (on demand) ---------- */
  let visible = true;
  let lastT = performance.now();
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; dirty = true; });
  io.observe(container);
  renderer.setAnimationLoop((now) => {
    const dt = Math.min(64, now - lastT);
    lastT = now;
    if (!alive || !visible) return;
    for (const tw of [...tweens]) tw.step(now);
    if (stepDrift(dt)) dirty = true;
    controls.autoRotate = orbitOn && !REDUCED;
    const moved = controls.update();
    const live = lenses.animating() && !REDUCED;
    if (live) lenses.update(dt);
    if (!dirty && !moved && !tweens.size && !controls.autoRotate && !live) return;
    dirty = false;
    // fog sits behind what is framed, however far the camera has pulled back
    if (scene.fog) {
      const camD = camera.position.distanceTo(controls.target);
      scene.fog.near = Math.max(420, camD * 1.1);
      scene.fog.far = scene.fog.near + 600;
    }
    draw();
    labelRenderer.render(scene, camera);
    declutterLabels();
  });

  /* hide labels that collide with a more important one (order = priority given by the view) */
  let labelOrder = [];
  /* miniature: a label never leaves the panel — it slides back inside (below the header) */
  function keepInside(el, frame) {
    let r = el.getBoundingClientRect();
    if (!frame || !r.width) return r;
    const dx = r.left < frame.left ? frame.left - r.left : r.right > frame.right ? Math.max(frame.left - r.left, frame.right - r.right) : 0;
    const dy = r.top < frame.top ? frame.top - r.top : r.bottom > frame.bottom ? frame.bottom - r.bottom : 0;
    if (dx || dy) {
      el.style.transform += ` translate(${Math.round(dx)}px, ${Math.round(dy)}px)`;
      r = new DOMRect(r.x + dx, r.y + dy, r.width, r.height);
    }
    return r;
  }
  function declutterLabels() {
    const placed = typeof opts.avoid === "function" ? opts.avoid() : [];   // UI panels: labels never sit under them
    let frame = null;
    if (mini) {
      const c = container.getBoundingClientRect();
      frame = { left: c.left + 6, right: c.right - 6, top: c.top + Math.max(6, padding.top), bottom: c.bottom - 6 };
      if (levelLabel.visible) keepInside(levelEl, frame);
    }
    for (const id of labelOrder) {
      const b = blocks.get(id);
      if (!b || !b.label.visible) continue;
      b.labelEl.style.visibility = "";
      // miniature: a name card stands above its district (the outline under it stays in view)
      if (mini && !b.labelEl.classList.contains("is-compact")) b.labelEl.style.transform += " translateY(calc(-50% - 6px))";
      const r = keepInside(b.labelEl, frame);
      const hit = placed.some((p) => r.left < p.right + 4 && r.right > p.left - 4 && r.top < p.bottom + 2 && r.bottom > p.top - 2);
      if (hit && !b.labelEl.classList.contains("is-strong")) b.labelEl.style.visibility = "hidden";
      else placed.push(r);
    }
  }

  function resize() {
    const w = container.clientWidth || 1;
    const hgt = container.clientHeight || 1;
    renderer.setSize(w, hgt, false);
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    composer?.setSize(w, hgt);
    gtao?.setSize(w, hgt);
    bloom?.setSize(w, hgt);
    labelRenderer.setSize(w, hgt);
    camera.aspect = w / hgt;
    camera.updateProjectionMatrix();
    applyViewOffset();
    if (mini && settled && !held) reframe(0);   // a new panel size: the whole city stays framed
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  /* ---------- picking ---------- */
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down = null;
  let hoverId = null;
  let pickRaf = 0;
  const meshes = [...blocks.values()].map((b) => b.mesh);

  function pick(ev) {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(meshes, false)[0];
    return { id: hit ? hit.object.userData.id : null, point: { x: ev.clientX - r.left, y: ev.clientY - r.top } };
  }
  const onMove = (ev) => {
    cancelAnimationFrame(pickRaf);
    pickRaf = requestAnimationFrame(() => {
      const { id, point } = pick(ev);
      renderer.domElement.style.cursor = id ? "pointer" : "";
      if (id !== hoverId) onHover?.(id, point);
      else if (id) onHover?.(id, point);
    });
  };
  const onDown = (ev) => { down = { x: ev.clientX, y: ev.clientY }; };
  const onUp = (ev) => {
    if (!down) return;
    const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
    down = null;
    if (moved < 5) onClick?.(pick(ev).id);
  };
  const onLeave = () => { onHover?.(null, null); };
  if (interactive) {
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointerleave", onLeave);
  }

  /* ---------- state from the view ---------- */
  let ramp = ["#cccccc", "#333333"];
  const bgTone = new THREE.Color(M.bg);
  let targetsNow = {};
  let selected = null;

  /* miniature: the low classes recede — less chroma, a step toward the panel's surface —
     the high classes keep the ramp's full colour (hue order is untouched, so the key holds) */
  const hsl = { h: 0, s: 0, l: 0 };
  const L_BG = dark ? 0.24 : 0.93;
  const L_K = dark ? 0.4 : 0.26;
  const lOf = (c) => (c.getHSL(hsl, THREE.SRGBColorSpace), hsl.l);
  const kOf = (t) => Math.pow(1 - THREE.MathUtils.clamp(t, 0, 1), 1.6);
  const shifted = (l, t) => l + (L_BG - l) * L_K * kOf(t);
  function recede(c, t) {
    const k = kOf(t);
    const l0 = lOf(c);
    const { h, s } = hsl;
    let l1 = shifted(l0, t);
    // order-preserving: a class never drifts into the lightness of the class above it
    // (each keeps ≥ 70 % of its original lightness step to the next class)
    if (t < 1) {
      const tn = Math.min(1, t + 0.25);
      const ln0 = lOf(rampColor(ramp, tn));
      const ln1 = shifted(ln0, tn);
      const gap = l0 - ln0;
      if (Math.abs(gap) > 0.02 && (l1 - ln1) / gap < 0.7) l1 = ln1 + 0.7 * gap;
    }
    c.setHSL(h, s * (1 - 0.5 * k), THREE.MathUtils.clamp(l1, 0, 1), THREE.SRGBColorSpace);
    return c;
  }

  function colorFor(id, tg) {
    if (!tg || tg.na) return new THREE.Color(P.na);
    const c = rampColor(ramp, tg.t);
    if (mini) {
      // the selection's step-back is drawn by paint() (animated, same for every theme)
      recede(c, tg.t);
      if (tg.dim && !selected) c.lerp(bgTone, 0.45);
      return c;
    }
    if (tg.dim) c.lerp(new THREE.Color(P.dim), 0.72);
    else if (lensOverride === id) c.multiplyScalar(dark ? 0.9 : 0.72);   // deeper plinth so white buildings read on it
    else if (lensMute) c.lerp(new THREE.Color(P.clay), lensMute);   // let the lens layer carry the eye
    return c;
  }

  function heightFor(tg, id) {
    if (arrangement === "rank") return BASE_H + Math.max(0, rankH[id] ?? 0) * RANK_MAX;   // a bar from zero
    if (lensOverride && id === lensOverride) return BASE_H;   // the district's buildings stand in for its bar
    if (!tg) return BASE_H;
    // neighbours sink to low plinths so they never wall off the street-level view
    if (lensOverride) return BASE_H + Math.max(0, tg.h) * MAX_H * 0.06;
    return BASE_H + Math.max(0, tg.h) * MAX_H;
  }

  /* animate heights + colours; `sweep` = the projector light passing across the model */
  let tgTok = 0;   // a newer setTargets takes over from wherever the older one got to
  function setTargets(tg, { ramp: r, duration = 900, stagger = 0, sweep = false } = {}) {
    if (r) ramp = r;
    targetsNow = tg;
    const my = ++tgTok;
    const ids = [...blocks.keys()];
    const xs = ids.map((id) => blocks.get(id).at.x);
    const xmin = Math.min(...xs);
    const xspan = Math.max(...xs) - xmin || 1;
    const order = Object.keys(tg).sort((a, b) => (tg[a].h || 0) - (tg[b].h || 0));
    const plan = ids.map((id) => {
      const b = blocks.get(id);
      const along = (b.at.x - xmin) / xspan;
      const delay = sweep ? (lang === "ar" ? 1 - along : along) * 900 : stagger ? Math.max(0, order.indexOf(id)) * stagger : 0;
      return { b, h0: b.h, h1: heightFor(tg[id], id), c0: b.color.clone(), c1: colorFor(id, tg[id]), delay, na: !tg[id] || Boolean(tg[id].na) };
    });
    const dur = REDUCED ? 0 : duration;
    const total = dur + Math.max(0, ...plan.map((p) => p.delay));
    if (sweep && !REDUCED) sweepLight(total);
    if (mini) {
      // no data: a grey ghost of the district, never mistaken for a low class
      for (const p of plan) {
        p.b.hT = p.h1;
        p.b.na = p.na;
        const ghost = p.na && Object.keys(tg).length > 0;
        if (p.b.mat.transparent !== ghost) { p.b.mat.transparent = ghost; p.b.mat.needsUpdate = true; }
        p.b.mat.opacity = ghost ? M.naOpacity : 1;
        p.b.mat.depthWrite = !ghost;
        if (p.b.hair) p.b.hair.material.opacity = M.hairOpacity * (ghost ? 0.5 : 1);
      }
      // new heights: the frame follows (the city never grows out of the panel)
      if (settled && !held && arrangement === "map") reframe(Math.max(900, total), 0.015);
    }
    return tween(total, (k) => {
      if (my !== tgTok) return;
      const now = k * total;
      for (const p of plan) {
        const kk = dur ? Math.min(1, Math.max(0, (now - p.delay) / dur)) : 1;
        const e = easeOut(kk);
        setBlockHeight(p.b, p.h0 + (p.h1 - p.h0) * e);
        p.b.color.copy(p.c0).lerp(p.c1, e);
        paint(p.b);
      }
    });
  }

  /* the block's colour on screen: its class colour; in the miniature, while a district is
     selected, the others step back a little toward the panel's surface */
  let selK = 0;
  function paint(b) {
    b.mat.color.copy(b.color);
    if (mini && selK && selected && b.mesh.userData.id !== selected) b.mat.color.lerp(bgTone, (dark ? 0.42 : 0.3) * selK);
  }

  /* a soft vertical light bar that travels across the model during a sweep */
  const beam = new THREE.Mesh(
    new THREE.PlaneGeometry(6, 60),
    new THREE.MeshBasicMaterial({ color: dark ? 0xb8c4ff : 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  beam.rotation.y = 0;
  scene.add(beam);
  function sweepLight(total) {
    const xs = [...blocks.values()].map((b) => b.at.x);
    const xa = Math.min(...xs) - 20;
    const xb = Math.max(...xs) + 20;
    const from = lang === "ar" ? xb : xa;
    const to = lang === "ar" ? xa : xb;
    beam.position.set(from, 20, center.z);
    beam.lookAt(camera.position.x, 20, camera.position.z);
    tween(total, (k) => {
      beam.position.x = from + (to - from) * k;
      beam.material.opacity = Math.sin(Math.PI * k) * (dark ? 0.16 : 0.22);
    });
  }

  /* miniature outlines: a ribbon of a fixed on-screen width around the block's top */
  function outline(b, color, px, order) {
    if (b.ring) { b.mesh.remove(b.ring); b.ring.geometry.dispose(); b.ring.material.dispose(); b.ring = null; }
    if (!color || !b.rings) return;
    const w = container.clientWidth || 1;
    const d = camera.position.distanceTo(controls.target);
    const unitsPerPx = (2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect) / w;
    const width = (px * unitsPerPx) / Math.max(0.05, b.destS);
    b.ring = new THREE.Mesh(ringRibbon(b.rings, width), new THREE.MeshBasicMaterial({
      color, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    b.ring.renderOrder = order;
    b.ring.position.y = b.h + 0.03;
    b.mesh.add(b.ring);
  }
  function miniOutlines() {
    for (const [bid, b] of blocks) {
      if (bid === selected) outline(b, M.sel, 2.4, 4);
      else if (bid === hoverId) outline(b, M.hover, 1.6, 3);
      else if (b.ring) outline(b, null);
    }
  }

  let selTok = 0;
  function setSelected(id) {
    selected = id;
    if (mini) {
      miniOutlines();
      const my = ++selTok;
      const k0 = selK, k1 = id ? 1 : 0;
      tween(REDUCED ? 0 : 500, (k) => {
        if (my !== selTok) return;
        selK = k0 + (k1 - k0) * easeOut(k);
        for (const b of blocks.values()) paint(b);
      });
      dirty = true;
      return;
    }
    for (const [bid, b] of blocks) {
      b.mat.emissive.set(bid === id ? (dark ? 0x2a3a90 : 0x1b2a7a) : 0x000000);
      b.mat.emissiveIntensity = bid === id ? 0.35 : 0;
    }
    dirty = true;
  }

  function setHover(id) {
    if (mini) {
      if (id === hoverId) return;
      hoverId = id;   // outlines only: the block keeps its true class colour
      miniOutlines();
      dirty = true;
      return;
    }
    if (hoverId && blocks.get(hoverId) && hoverId !== selected) blocks.get(hoverId).mat.emissive.set(0x000000);
    hoverId = id;
    if (id && blocks.get(id) && id !== selected) {
      blocks.get(id).mat.emissive.set(dark ? 0x3a4a9a : 0x2a3a8a);
      blocks.get(id).mat.emissiveIntensity = 0.22;
    }
    dirty = true;
  }

  /* items: [{ id, title, value }] — only the ones to show (top districts, hover, selection) */
  function setLabels(items) {
    // strong (hovered/selected) first, then the order the view gave
    labelOrder = [...items].sort((a, b) => Number(Boolean(b.strong)) - Number(Boolean(a.strong))).map((it) => it.id);
    const show = new Map(items.map((it) => [it.id, it]));
    for (const [id, b] of blocks) {
      const it = show.get(id);
      b.label.visible = Boolean(it);
      if (it) {
        b.labelEl.classList.toggle("is-strong", Boolean(it.strong));
        b.labelEl.classList.toggle("is-compact", Boolean(it.compact));   // ranking: just the place number
        b.labelEl.replaceChildren();
        const n = document.createElement("b");
        n.textContent = it.title ?? names[id] ?? id;
        b.labelEl.appendChild(n);
        for (const [cls, text] of [["v", it.value], ["m", it.meta]]) {
          if (!text) continue;
          const v = document.createElement("span");
          v.className = cls;
          v.textContent = text;
          b.labelEl.appendChild(v);
        }
      }
    }
    dirty = true;
  }

  /* ---------- arrangement: the city as a map, or its districts lined up as a ranking ----------
     Ranking: every district keeps its real outline but shrinks to one token size and flies
     to a slot on an arc (first place on the reading side). Bars rise from zero to the
     value's share of the maximum; a lit line marks the city's own value. Later calls
     with a new order re-shuffle the slots — playing the years becomes a race. */
  let arrangement = "map";
  let rankH = {};
  let arrTok = 0;
  const STEP = 12.5;                                   // slot spacing along the line
  const rankLen = (blocks.size - 1) * STEP;
  // the line runs from the front (1st place, on the reading side) into the depth
  const lineDir = new THREE.Vector3(lang === "ar" ? -Math.cos(0.42) : Math.cos(0.42), 0, -Math.sin(0.42));
  const lineMid = new THREE.Vector3(center.x, 0, center.z);
  const slotAt = (i, n) => lineMid.clone().addScaledVector(lineDir, (i - (n - 1) / 2) * STEP);
  const lineYaw = Math.atan2(-lineDir.z, lineDir.x);

  const stageMat = new THREE.MeshStandardMaterial({ color: P.plinth, roughness: 0.9, transparent: true, opacity: 0 });
  const stage = new THREE.Mesh(new THREE.BoxGeometry(rankLen + 22, 0.5, 20), stageMat);
  stage.position.set(lineMid.x, -0.24, lineMid.z);
  stage.rotation.y = lineYaw;
  stage.receiveShadow = true;
  stage.visible = false;
  scene.add(stage);

  // the city's own value: a sheet of tinted glass the bars rise through
  const levelMat = new THREE.MeshBasicMaterial({ color: dark ? 0x9aa8ff : 0x3346c0, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
  const level = new THREE.Mesh(new THREE.BoxGeometry(rankLen + 22, 0.3, 20), levelMat);
  const levelEdge = new THREE.LineSegments(new THREE.EdgesGeometry(level.geometry), new THREE.LineBasicMaterial({ color: dark ? 0xc9d1ff : 0x3346c0, transparent: true, opacity: 0 }));
  level.add(levelEdge);
  level.position.set(lineMid.x, 0, lineMid.z);
  level.rotation.y = lineYaw;
  level.visible = false;
  scene.add(level);
  const levelEl = document.createElement("div");
  levelEl.className = "model-label is-level";
  levelEl.dir = lang === "ar" ? "rtl" : "ltr";
  const levelLabel = new CSS2DObject(levelEl);
  levelLabel.visible = false;
  levelLabel.position.copy(lineMid.clone().addScaledVector(lineDir, rankLen / 2 + 9));   // the far (last-place) end
  scene.add(levelLabel);

  /* frame the whole line (bars included) inside the part of the frame the panels leave free */
  function rankView() {
    const w = container.clientWidth || 1;
    const hgt = container.clientHeight || 1;
    const side = lang === "ar" ? 1 : -1;
    // ~30° off square-on to the line: bars stand apart, yet the line still runs into depth
    const dir = new THREE.Vector3(-0.12 * side, 0.36, 0.92).normalize();
    if (mini) {
      // the whole line-up, its bars at their real heights, the stage under it; room above for the place numbers
      const top = BASE_H + Math.max(0.05, ...Object.values(rankH).map((x) => x || 0)) * RANK_MAX;
      const pts = [];
      for (const k of [-0.5, 0.5]) for (const y of [-0.5, top]) for (const z of [-6, 6]) {
        pts.push(lineMid.clone().addScaledVector(lineDir, k * (rankLen + 12)).add(new THREE.Vector3(-lineDir.z * z, 0, lineDir.x * z)).setY(y));
      }
      return fitView(new THREE.Vector3(-0.1 * side, 0.42, 0.9).normalize(), new THREE.Vector3(lineMid.x, top * 0.4, lineMid.z), pts, miniMargins({ top: 20, side: 10 }));
    }
    const target = new THREE.Vector3(lineMid.x, RANK_MAX * 0.4, lineMid.z);
    const pts = [];
    for (const k of [-0.5, 0.5]) for (const y of [0, RANK_MAX + 8]) pts.push(lineMid.clone().addScaledVector(lineDir, k * (rankLen + 14)).setY(y));
    const cam = camera.clone();
    cam.setViewOffset(w, hgt, -(padding.left - padding.right) / 2, -(padding.top - padding.bottom) / 2, w, hgt);
    const xLo = -1 + (2 * padding.left) / w, xHi = 1 - (2 * padding.right) / w;
    const yLo = -1 + (2 * padding.bottom) / hgt, yHi = 1 - (2 * padding.top) / hgt;
    const fits = (d) => {
      cam.position.copy(target).addScaledVector(dir, d);
      cam.lookAt(target);
      cam.updateMatrixWorld();
      return pts.every((p) => {
        const v = p.clone().project(cam);
        return v.z < 1 && v.x > xLo + 0.16 && v.x < xHi - 0.16 && v.y > yLo + 0.05 && v.y < yHi - 0.1;
      });
    };
    let lo = 40, hi = 1400;
    for (let i = 0; i < 24; i += 1) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; }
    return { pos: target.clone().addScaledVector(dir, hi), target };
  }

  /* mode: "map" | "rank"; order: ids best → worst; heights: id → 0..1; level: city value 0..1 */
  function arrange(mode, { order = [], heights = {}, level: lv = null, levelText = "" } = {}) {
    const was = arrangement;
    const changed = mode !== was;
    const rank = mode === "rank";
    if (!changed && !rank) return Promise.resolve();
    arrangement = mode;
    rankH = heights;
    const my = ++arrTok;   // a newer arrangement takes over from wherever this one is
    const ids = [...order.filter((id) => blocks.has(id)), ...[...blocks.keys()].filter((id) => !order.includes(id))];
    const plan = ids.map((id, i) => {
      const b = blocks.get(id);
      const to = rank
        ? { at: slotAt(i, ids.length), s: THREE.MathUtils.clamp(TOKEN / b.size, 0.05, 4) }
        : { at: b.anchor.clone(), s: 1 };
      // leaving/entering the ranking: one by one, with a lift and a turn; re-ranking: a quick slide
      const delay = changed ? (rank ? i : ids.length - 1 - i) * 38 : 0;
      b.dest = to.at.clone();   // where it is heading — the camera frames this, not a mid-flight spot
      b.destS = to.s;
      return { b, at0: b.at.clone(), s0: b.s, rot0: b.rot, lift0: b.lift, to, delay,
        moves: b.at.distanceTo(to.at) > 0.01 || Math.abs(b.s - to.s) > 1e-3 || b.lift > 0.01 };
    });
    const dur = REDUCED ? 0 : changed ? 1500 : 900;
    const total = dur + Math.max(0, ...plan.map((p) => p.delay));

    // stage, water and the city line fade with the mode
    stage.visible = level.visible = true;
    setBase(baseK);
    const st0 = stageMat.opacity, w0 = baseK, l0 = levelMat.opacity;
    const ly0 = level.position.y;
    const ly1 = lv == null ? ly0 : BASE_H + lv * RANK_MAX;
    levelLabel.visible = rank && lv != null;
    if (rank && lv != null) levelEl.textContent = levelText;
    // miniature: frame for the heights the blocks are heading to (not the bars they leave)
    if (mini && !rank) for (const [id, b] of blocks) b.hT = heightFor(targetsNow[id], id);
    if (mini && changed) held = false;
    if (changed) {
      const v = rank ? rankView() : lensClose ? closeView() : homeView();
      flyTo(v.pos, v.target, rank ? 2200 : 1800);
    }
    return tween(total, (k) => {
      if (my !== arrTok) return;
      const now = k * total;
      for (const p of plan) {
        if (!p.moves) continue;
        const kk = dur ? Math.min(1, Math.max(0, (now - p.delay) / dur)) : 1;
        const e = ease(kk);
        p.b.at.lerpVectors(p.at0, p.to.at, e);
        p.b.s = p.s0 + (p.to.s - p.s0) * e;
        p.b.lift = p.lift0 * (1 - e) + Math.sin(Math.PI * kk) * (changed ? 16 : 5);
        p.b.rot = changed ? p.rot0 + (Math.PI * 2 - p.rot0) * e : p.rot0 * (1 - e);
        if (kk >= 1) { p.b.rot = 0; p.b.lift = 0; }
        place(p.b);
      }
      const f = easeOut(k);
      stageMat.opacity = st0 + ((rank ? 1 : 0) - st0) * f;
      setBase(w0 + ((rank ? 0 : 1) - w0) * f);
      levelMat.opacity = l0 + ((rank && lv != null ? (dark ? 0.16 : 0.12) : 0) - l0) * f;
      levelEdge.material.opacity = levelMat.opacity * 6;
      level.position.y = ly0 + (ly1 - ly0) * f;
      levelLabel.position.y = level.position.y + 1.6;
      if (k >= 1) {
        stage.visible = rank;
        level.visible = rank && lv != null;
        setBase(rank ? 0 : 1, true);
      }
    });
  }

  /* pulled-in view of the city core, used while a detail lens is on */
  function closeView() {
    const v = homeView();
    return { pos: v.target.clone().add(v.pos.clone().sub(v.target).multiplyScalar(0.52)), target: v.target.clone().add(new THREE.Vector3(0, 0, -radius * 0.08)) };
  }

  /* miniature: (re)frame the whole city or the whole line-up; `min` = skip tiny moves */
  function reframe(duration = 900, min = 0) {
    const v = arrangement === "rank" ? rankView() : homeView();
    if (min) {
      const d = camera.position.distanceTo(controls.target) || 1;
      if (camera.position.distanceTo(v.pos) / d < min && controls.target.distanceTo(v.target) / d < min) return Promise.resolve();
    }
    if (!duration) {
      ++camTok;
      flying = false;
      camera.position.copy(v.pos);
      controls.target.copy(v.target);
      dirty = true;
      return Promise.resolve();
    }
    return flyTo(v.pos, v.target, duration);
  }

  function focus(id) {
    // the miniature never zooms into a district: the whole city stays in view, the outline marks it
    if (mini) { held = false; clearTimeout(backT); return reframe(1100, 0.01); }
    if (!id || !blocks.get(id)) {
      const hv = arrangement === "rank" ? rankView() : lensClose ? closeView() : homeView();
      return flyTo(hv.pos, hv.target, 1500);
    }
    const b = blocks.get(id);
    const foot = b.size * b.destS;
    const size = new THREE.Vector3(foot, 0, foot);
    const hEnd = heightFor(targetsNow[id], id);          // where the block is heading, not where it is
    const street = lensOverride === id;                   // its real buildings are rising: come in lower and closer
    const d = arrangement === "rank"
      ? 90 + hEnd * 1.5                                  // a bar in the line-up: its full height in view
      : Math.max(size.x, size.z, 30) * (street ? 1.2 : 3.4) + hEnd * 3.4;
    const target = new THREE.Vector3(b.dest.x, street ? 0.6 : hEnd * 0.45, b.dest.z);
    const dir = camera.position.clone().sub(controls.target).setY(0).normalize();
    const pos = target.clone().add(dir.multiplyScalar(d * (street ? 0.88 : 0.78))).setY(d * (street ? 0.42 : 0.62));
    return flyTo(pos, target, 1500);
  }

  /* intro: from a top-down plan into the three-quarter view. Deferred one microtask so
     the view can set its panel padding first (the home framing depends on it). */
  camera.position.set(center.x, radius * 5.2, center.z + 0.01);
  controls.target.copy(center);
  const ready = Promise.resolve();
  const introDone = new Promise((resolve) => queueMicrotask(() => {
    const hv = homeView();
    if (opts.intro === false || REDUCED) {
      camera.position.copy(hv.pos);
      controls.target.copy(hv.target);
      dirty = true;
      settled = true;
      resolve();
    } else flyTo(hv.pos, hv.target, 2600).then(() => { settled = true; resolve(); });
  }));

  container.__model = { camera, controls, get padding() { return padding; }, radius, center, homeView }; // console debugging

  return {
    kind: "model",
    ready,
    introDone,
    setTargets,
    setSelected,
    setHover,
    setLabels,
    focus,
    home: () => focus(null),
    orbit: (on) => { orbitOn = on; dirty = true; },
    /* rate per second: −0.012 = a slow push-in, 0 = stop */
    drift: (rate) => { driftRate = rate || 0; driftFloor = 0; dirty = true; },
    setPadding: (p) => { padding = { ...padding, ...p }; applyViewOffset(); },
    /* name: null | "buildings" | "parks" | "transit" | "air"; call before setTargets */
    setLens(name, { selected = null, values = null } = {}) {
      // the miniature is the data alone: the real-city detail lives on the city beside it
      if (mini) return;
      lensOverride = name === "buildings" ? selected : null;
      lensMute = name === "parks" || name === "transit" ? 0.3 : name === "air" ? 0.2 : 0;
      lenses.set(name, { selected, values });
      // detail lenses pull the camera into the city's core; leaving them pulls back out
      const close = (name === "parks" || name === "transit") && !selected;
      if (close !== lensClose && !selected) {
        lensClose = close;
        const v = close ? closeView() : homeView();
        flyTo(v.pos, v.target, close ? 1700 : 1500);
      } else if (selected) lensClose = false;
    },
    /* re-frame the home view (e.g. after the panels or the window changed size) */
    refit: () => {
      if (mini) { held = false; clearTimeout(backT); return reframe(700, 0.005); }
      const v = arrangement === "rank" ? rankView() : homeView();
      return flyTo(v.pos, v.target, 700);
    },
    arrange,
    resize,
    destroy() {
      alive = false;
      unwatchContext();
      clearTimeout(backT);
      renderer.setAnimationLoop(null);
      lenses.dispose();
      io.disconnect();
      ro.disconnect();
      cancelAnimationFrame(pickRaf);
      controls.dispose();
      for (const b of blocks.values()) {
        b.mesh.geometry.dispose(); b.mat.dispose();
        b.hair?.geometry.dispose(); b.hair?.material.dispose();
        b.ring?.geometry.dispose(); b.ring?.material.dispose();
      }
      floor?.geometry.dispose(); floor?.material.map?.dispose();
      water.geometry.dispose();
      stage.geometry.dispose();
      level.geometry.dispose();
      levelEdge.geometry.dispose();
      pmrem.dispose();
      composer.dispose?.();
      renderer.dispose();
      renderer.domElement.remove();
      labelRenderer.domElement.remove();
    },
  };
}
