/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* "Simulation" engine — the city as a realistic twin in three.js.

   Every real building (OpenStreetMap footprints + heights), the street network with
   moving traffic, the water with live ripples and sky reflections, trees in the green,
   a sky with a sun that can travel from day to night (windows and street lights come on).
   The indicator stays quiet: a tint on the ground under each district plus its outline;
   the selected district's buildings take its data colour.

   Same contract as model-engine.js (setTargets, setSelected, setHover, setLabels, focus,
   home, orbit, setPadding, refit, resize, destroy) plus setTime("day"|"golden"|"night")
   and cycle(on). Quality adapts: a tier is picked from the device and stepped down at
   run time if frames get slow. */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { basemapImage } from "../ground-image.js";
import { watchContextLoss } from "./context-loss.js";
import { UNIT, ease, polys, projector, ringCentroid, rampColor, getJSON } from "./geo-core.js";

const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const VS = 0.018;          // building metres → units (true scale is 0.01: a gentle ×1.8)
const ROAD_W = [0.2, 0.15, 0.12, 0.095, 0.06];   // motorway … minor (units)

/* sun elevation (degrees) → sky / light palette */
const SKY_KEYS = [
  { e: -24, top: "#03050e", hor: "#0f1730", sun: "#8fa6ff", si: 0.34, hemi: 0.2, exp: 1.05 },
  { e: -7, top: "#0c1434", hor: "#4a3b66", sun: "#b0a8ff", si: 0.3, hemi: 0.24, exp: 1.02 },
  { e: 1, top: "#243a78", hor: "#f27f4e", sun: "#ff9448", si: 1.3, hemi: 0.34, exp: 1.08 },
  { e: 10, top: "#3463b4", hor: "#f3c08c", sun: "#ffcf92", si: 2.6, hemi: 0.42, exp: 1.04 },
  { e: 22, top: "#2c6ac4", hor: "#cfe0f3", sun: "#fff0dc", si: 3.2, hemi: 0.5, exp: 1.02 },
  { e: 35, top: "#2466cf", hor: "#c4dcf3", sun: "#fff4e4", si: 3.5, hemi: 0.54, exp: 1.0 },
  { e: 70, top: "#1d5fcb", hor: "#c8dff4", sun: "#ffffff", si: 3.7, hemi: 0.58, exp: 1.0 },
];
const TIMES = { day: { e: 27, az: 212 }, golden: { e: 6, az: 255 }, night: { e: -24, az: 300 } };

// Dakhla: whitewash and sand-coloured render, a few terracotta and grey fronts, flat pale roofs
const WALLS = ["#efe6d6", "#e8dac2", "#f3eee4", "#dcc6a4", "#e2cfb0", "#cfb48f", "#f0e3cf", "#d9b897", "#c99f7d", "#e9e1d3", "#cfc8bd", "#dbcdb6"];
const ROOFS = ["#b9ab97", "#c7baa6", "#a79a88", "#d0c5b3", "#9c9184", "#bcae9b"];

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function hash(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

const idle = () => new Promise((r) => setTimeout(r, 0));

/* quality tier from the device: 2 high · 1 mid · 0 low */
function pickTier(renderer) {
  const coarse = matchMedia("(pointer: coarse)").matches;
  const mem = navigator.deviceMemory || 8;
  let gpu = "";
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "";
  } catch { /* unknown GPU */ }
  if (mem <= 3 || /Mali-[GT][0-9]{2}\b|Adreno \(TM\) [1-5]|PowerVR|SwiftShader|llvmpipe/i.test(gpu)) return 0;
  // a phone or tablet is not a weak device: today's phones draw the whole city; they get the
  // middle tier (every district, lighter trees and shadows) and the resolution governor does the rest
  if (coarse) return 1;
  if (/Apple M|RTX|GTX 1[6-9]|Radeon RX|Radeon Pro|Arc/i.test(gpu)) return 2;
  return mem >= 8 ? 2 : 1;
}

/* ---------- depth of field: a disc blur that grows with distance from the focus plane ----------
   Reads the depth the scene pass left in the composer's buffer. A touch of screen-space
   tilt is mixed in, so from high up the city reads like a scale model. */
class DepthOfFieldPass extends Pass {
  constructor(camera) {
    super();
    this.camera = camera;
    this.focus = 60;
    this.strength = 1;
    this.uniforms = {
      tDiffuse: { value: null }, tDepth: { value: null },
      uNear: { value: 0.1 }, uFar: { value: 1000 }, uFocus: { value: 60 },
      uTexel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) }, uMaxBlur: { value: 5 }, uTilt: { value: 0.35 },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, depthTest: false, depthWrite: false,
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `#include <packing>
        uniform sampler2D tDiffuse, tDepth; uniform float uNear, uFar, uFocus, uMaxBlur, uTilt; uniform vec2 uTexel; varying vec2 vUv;
        float viewZ(vec2 uv){ return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, uNear, uFar); }
        float coc(float z){
          float sharp = uFocus * 0.28;                    // in focus: a band around the subject
          float c = clamp((abs(z - uFocus) - sharp) / (uFocus * 1.7), 0.0, 1.0);
          return c;
        }
        void main(){
          float z = viewZ(vUv);
          float c = coc(z);
          c = max(c, uTilt * smoothstep(0.2, 0.5, abs(vUv.y - 0.5)));   // the miniature tilt
          float r = c * uMaxBlur;
          vec4 acc = texture2D(tDiffuse, vUv);
          float w = 1.0;
          if (r > 0.4) {
            // one ring of 8 taps, spun per pixel so the ring reads as a disc, not a stencil;
            // a sharp (in-focus) neighbour never bleeds into a blurred one
            float spin = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 0.785;
            for (int i = 0; i < 8; i++) {
              float a = 6.2831853 * float(i) / 8.0 + spin;
              float rr = r * (mod(float(i), 2.0) < 0.5 ? 0.55 : 1.0);
              vec2 uv = vUv + vec2(cos(a), sin(a)) * rr * uTexel;
              float cw = clamp(coc(viewZ(uv)) * 2.0 + 0.15, 0.0, 1.0);
              acc += texture2D(tDiffuse, uv) * cw;
              w += cw;
            }
          }
          gl_FragColor = acc / w;
        }`,
    });
    this.quad = new FullScreenQuad(this.material);
  }
  setSize(w, h) { this.uniforms.uTexel.value.set(1 / Math.max(1, w), 1 / Math.max(1, h)); }
  render(renderer, writeBuffer, readBuffer) {
    const u = this.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.tDepth.value = readBuffer.depthTexture;
    u.uNear.value = this.camera.near;
    u.uFar.value = this.camera.far;
    u.uFocus.value = this.focus;
    u.uMaxBlur.value = 5.5 * this.strength;
    u.uTilt.value = 0.38 * this.strength;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.quad.render(renderer);
  }
  dispose() { this.material.dispose(); this.quad.dispose(); }
}

/* ================================================================ */

export function createTwinEngine(container, opts) {
  const { fc, land, theme = "light", lang = "ar", names = {}, onHover, onClick, onUserInteract, layers = {} } = opts;
  const interactive = opts.interactive !== false;
  const strongData = Boolean(opts.strongData);   // presentation: the tints must read from the air
  const quietData = Boolean(opts.quietData);     // presentation: the data stays hidden until reveal()
  let alive = true;
  let orbitOn = false;
  const tweens = new Set();

  /* ---------- renderer ---------- */
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  // a presenter can pin the quality: localStorage uo_twin_q = 0 | 1 | 2
  let forced = null;
  try { const q = localStorage.getItem("uo_twin_q"); if (q !== null && q !== "") forced = Math.max(0, Math.min(2, Number(q))); } catch { /* storage blocked */ }
  let tier = opts.tier ?? forced ?? pickTier(renderer);
  // the story fills a whole screen with post-processing: it starts at 1.5× and the governor
  // takes it from there (a 2× retina frame costs twice the pixels for a difference no one sees)
  renderer.setPixelRatio(Math.min(devicePixelRatio, tier === 2 ? 1.5 : tier === 1 ? 1.25 : 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = tier > 0;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;   // re-rendered only when the view, the sun or the city changes
  container.appendChild(renderer.domElement);
  renderer.domElement.classList.add("model-canvas");
  const unwatchContext = watchContextLoss(renderer.domElement, container);

  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = "model-labels";
  container.appendChild(labelRenderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xcfe0f0, 300, 1600);
  const camera = new THREE.PerspectiveCamera(36, 1, 0.2, 6000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;
  controls.minDistance = 2.5;
  controls.maxDistance = 700;      // narrowed to the city once its size is known (below)
  controls.maxPolarAngle = 1.4;    // never quite level: the eye stays above the roofs and below the horizon line
  controls.zoomToCursor = true;    // the wheel zooms toward what is under the pointer, not the screen's centre
  controls.rotateSpeed = 0.7;
  controls.panSpeed = 0.9;
  controls.autoRotateSpeed = strongData ? -0.5 : -0.3;   // the story's turn must read as motion within a chapter
  controls.enabled = interactive;
  controls.addEventListener("start", () => { touring = false; onUserInteract?.(); });

  /* ---------- sky, sun, stars ---------- */
  const skyU = {
    uTop: { value: new THREE.Color() }, uHor: { value: new THREE.Color() },
    uSun: { value: new THREE.Color() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uNight: { value: 0 }, uFog: { value: new THREE.Color() },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyU, side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: "varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `uniform vec3 uTop, uHor, uSun, uSunDir, uFog; uniform float uNight; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        float h = d.y;
        float hz = max(h, 0.0);
        // zenith → horizon: a bright haze band low down, deep colour above
        vec3 c = mix(uHor, uTop, pow(hz, 0.38));
        // under the horizon the sky is the haze the ground fades into: the land never ends
        // on a visible edge, whatever the height of the eye
        float s = max(dot(d, uSunDir), 0.0);
        float low = 1.0 - smoothstep(0.0, 0.4, uSunDir.y);       // the sun near the horizon
        float up = smoothstep(-0.12, 0.02, uSunDir.y);            // the sun above it at all
        // Mie forward scatter: a wide warm glow around the sun, wider and warmer when it is low
        c += uSun * up * (pow(s, 5.0) * (0.09 + 0.26 * low) + pow(s, 40.0) * (0.14 + 0.35 * low)) * (1.0 - hz * 0.45);
        // the disc and its corona
        c += uSun * up * (smoothstep(0.99935, 0.99985, s) * 5.0 + pow(s, 1500.0) * 2.5);
        // sunset band along the horizon, strongest toward the sun
        c += uSun * 0.22 * low * up * exp(-abs(h) * 16.0) * (0.35 + 0.65 * s);
        // night: the city's own glow on the horizon
        c += vec3(0.46, 0.34, 0.2) * uNight * exp(-hz * 10.0) * 0.32;
        c = mix(c, uFog, smoothstep(0.015, -0.03, h));
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(2600, 48, 24), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  scene.add(sky);
  const skyScene = new THREE.Scene();   // the same sky alone → environment map (reflections)
  const skyForEnv = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMat);
  skyScene.add(skyForEnv);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT = null;

  const starGeo = new THREE.BufferGeometry();
  {
    const p = [];
    for (let i = 0; i < 1600; i += 1) {
      const u = hash(i * 3.1), v = hash(i * 7.7);
      const th = u * Math.PI * 2, ph = Math.acos(0.06 + v * 0.94);
      p.push(2400 * Math.sin(ph) * Math.cos(th), 2400 * Math.cos(ph), 2400 * Math.sin(ph) * Math.sin(th));
    }
    starGeo.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  }
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xdfe6ff, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
  stars.frustumCulled = false;
  scene.add(stars);

  /* soft glare around the sun (a billboard just inside the sky dome) */
  function glowTexture(inner = 0.08) {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const x = c.getContext("2d");
    const g = x.createRadialGradient(128, 128, 128 * inner, 128, 128, 128);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.25, "rgba(255,255,255,0.35)");
    g.addColorStop(0.6, "rgba(255,255,255,0.07)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    x.fillStyle = g;
    x.fillRect(0, 0, 256, 256);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  const glare = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  glare.scale.setScalar(520);
  glare.renderOrder = 0;
  scene.add(glare);

  /* clouds: a few soft banks high over the bay, drifting; lit by the sun, dim at night */
  function cloudTexture(seed) {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 128;
    const x = c.getContext("2d");
    for (let i = 0; i < 14; i += 1) {
      const px = 40 + hash(seed + i * 1.7) * 176, py = 44 + hash(seed + i * 2.3) * 40, r = 22 + hash(seed + i * 3.1) * 34;
      const g = x.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, "rgba(255,255,255,0.55)");
      g.addColorStop(0.5, "rgba(255,255,255,0.22)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      x.fillStyle = g;
      x.fillRect(0, 0, 256, 128);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  const clouds = [];
  {
    const texes = [cloudTexture(1), cloudTexture(7), cloudTexture(13)];
    for (let i = 0; i < 34; i += 1) {
      const m = new THREE.SpriteMaterial({ map: texes[i % 3], transparent: true, opacity: 0.9, depthWrite: false, fog: true });
      const sp = new THREE.Sprite(m);
      const ang = hash(i * 4.9) * Math.PI * 2, dist = 140 + hash(i * 6.1) * 520;
      sp.position.set(Math.cos(ang) * dist, 42 + hash(i * 2.2) * 30, Math.sin(ang) * dist);
      const w = 90 + hash(i * 8.3) * 170;
      sp.scale.set(w, w * 0.42, 1);
      sp.userData.v = 0.4 + hash(i * 1.3) * 0.5;
      scene.add(sp);
      clouds.push(sp);
    }
  }

  const hemi = new THREE.HemisphereLight(0xdfe9ff, 0x6b6250, 0.7);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 2.8);
  sun.castShadow = tier > 0;
  sun.shadow.mapSize.set(tier === 2 ? 4096 : 2048, tier === 2 ? 4096 : 2048);
  // depth range 0..800 units → bias in map units: −0.00003 ≈ 2 m; normalBias in world units
  sun.shadow.bias = -0.00003;
  sun.shadow.normalBias = 0.02;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 800;
  scene.add(sun, sun.target);

  /* ---------- post: depth of field (the miniature look) → bloom → output ---------- */
  // true anti-aliasing: 4× MSAA on the scene target (the default framebuffer's AA is lost
  // once a composer is in the way); the resolved depth feeds the depth-of-field pass
  const samples = tier === 2 ? 4 : tier === 1 ? 2 : 0;
  const mkTarget = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples, depthTexture: new THREE.DepthTexture(1, 1) });
  const composer = new EffectComposer(renderer, mkTarget());
  composer.renderTarget2.depthTexture = new THREE.DepthTexture(1, 1);   // both ping-pong buffers carry depth
  composer.setPixelRatio(renderer.getPixelRatio());   // a composer given its own target defaults to 1× — keep the retina crispness
  composer.addPass(new RenderPass(scene, camera));
  const dof = new DepthOfFieldPass(camera);
  dof.enabled = tier > 0;
  composer.addPass(dof);
  // gentle: thousands of windows add up — a strong bloom would wash the whole frame
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.42, 0.32, 0.9);
  bloom.enabled = false;
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  /* ---------- shared uniforms for the night ---------- */
  const night = { value: 0 };
  const winColor = { value: new THREE.Color("#ffc983") };
  const time = { value: 0 };

  /* ---------- projection + districts ---------- */
  const project = projector(fc);
  const toV3 = (p, y) => new THREE.Vector3(p[0], y, -p[1]);
  const landFc = land || fc;
  const districts = new Map();   // id → { carpet, outline, wall, anchor, label, labelEl, bmat, bmesh, size }
  const carpetGroup = new THREE.Group();
  scene.add(carpetGroup);
  /* the district's border as a curtain of light: a quad per edge, `along` = position around
     the ring (the pen draws from 0 to 1), `up` = 0 at the ground, 1 at the top. One
     material per district (its colour, its own progress / height / brightness). */
  const WALL_SHADER = {
    vertexShader: `
      attribute float along; attribute float up;
      uniform float uHeight;
      varying float vAlong; varying float vUp;
      void main() {
        vAlong = along; vUp = up;
        vec3 p = position; p.y = 0.03 + up * uHeight;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uColor; uniform float uProgress; uniform float uAlpha; uniform float uHead; uniform float uMode;
      varying float vAlong; varying float vUp;
      void main() {
        if (vAlong > uProgress) discard;
        float head = smoothstep(0.07, 0.0, uProgress - vAlong) * uHead;   // the pen: a bright comet
        float fall = (1.0 - vUp) * (1.0 - vUp);                             // the curtain fades upward
        float hem = smoothstep(0.75, 1.0, 1.0 - vUp);                       // a crisp line at the ground
        float rim = smoothstep(0.86, 1.0, vUp);                             // glass: a lit edge at the top
        float glass = step(0.5, uMode);
        vec3 col = mix(uColor, vec3(1.0), mix(0.3, 0.1, glass) + 0.7 * head + 0.3 * rim * glass);   // glass keeps its colour
        float body = mix(0.35 * fall, 0.2, glass);
        float a = uAlpha * (body + mix(0.65, 0.5, glass) * hem + 0.32 * rim * glass) + head;
        gl_FragColor = vec4(col * (1.0 + 1.6 * head), a);
      }`,
  };
  function wallGeometry(rings) {
    const pos = [], along = [], up = [];
    for (const ring of rings) {
      const n = ring.length;
      let total = 0;
      const cum = [0];
      for (let i = 0; i < n; i += 1) { const a = ring[i], b = ring[(i + 1) % n]; total += Math.hypot(b[0] - a[0], b[1] - a[1]); cum.push(total); }
      if (!total) continue;
      for (let i = 0; i < n; i += 1) {
        const a = ring[i], b = ring[(i + 1) % n];
        const ta = cum[i] / total, tb = cum[i + 1] / total;
        pos.push(a[0], 0, -a[1], b[0], 0, -b[1], b[0], 0, -b[1], a[0], 0, -a[1], b[0], 0, -b[1], a[0], 0, -a[1]);
        along.push(ta, tb, tb, ta, tb, ta);
        up.push(0, 0, 1, 0, 1, 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("along", new THREE.Float32BufferAttribute(along, 1));
    g.setAttribute("up", new THREE.Float32BufferAttribute(up, 1));
    return g;
  }
  for (const f of landFc.features) {
    const id = f.properties.id;
    const shapes = [];
    const segs = [];
    const rings = [];
    let best = null;
    for (const poly of polys(f.geometry)) {
      const ring = poly[0].map(project);
      for (const r of poly) rings.push(r.slice(0, -1).map(project));
      const c = ringCentroid(ring);
      if (!best || c.area > best.area) best = c;
      let pts = ring.map((p) => new THREE.Vector2(p[0], p[1]));
      if (THREE.ShapeUtils.isClockWise(pts)) pts = pts.reverse();
      const s = new THREE.Shape(pts);
      for (const hole of poly.slice(1)) {
        let hp = hole.map(project).map((p) => new THREE.Vector2(p[0], p[1]));
        if (!THREE.ShapeUtils.isClockWise(hp)) hp = hp.reverse();
        s.holes.push(new THREE.Path(hp));
      }
      shapes.push(s);
      for (const r of poly) for (let i = 0; i < r.length - 1; i += 1) {
        const a = project(r[i]), b = project(r[i + 1]);
        segs.push(a[0], 0.07, -a[1], b[0], 0.07, -b[1]);
      }
    }
    // the wash sits clearly above fields, parks and roads: at a distance the depth buffer is coarse,
    // and a carpet level with the green would flicker through it
    const carpetMat = new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0, roughness: 1, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
    const carpet = new THREE.Mesh(new THREE.ShapeGeometry(shapes).rotateX(-Math.PI / 2), carpetMat);
    carpet.position.y = 0.04;
    carpet.receiveShadow = true;
    carpet.userData.id = id;
    carpetGroup.add(carpet);
    const og = new THREE.BufferGeometry();
    og.setAttribute("position", new THREE.Float32BufferAttribute(segs, 3));
    const outline = new THREE.LineSegments(og, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
    scene.add(outline);
    const wallMat = new THREE.ShaderMaterial({
      ...WALL_SHADER,
      uniforms: { uColor: { value: new THREE.Color(0xffffff) }, uProgress: { value: 1 }, uHeight: { value: 0.22 }, uAlpha: { value: 0 }, uHead: { value: 0 }, uMode: { value: 0 } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,   // normal blending: it must read on a bright golden city too
    });
    const wall = new THREE.Mesh(wallGeometry(rings), wallMat);
    wall.renderOrder = 3;
    wall.frustumCulled = false;
    scene.add(wall);
    // the glass's lid: the district's footprint, floated to the value's height
    const cap = new THREE.Mesh(carpet.geometry, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    cap.position.y = 0.22;
    cap.visible = false;
    cap.renderOrder = 2;
    scene.add(cap);
    const anchor = toV3([best.x, best.y], 0);
    const labelEl = document.createElement("div");
    labelEl.className = "model-label";
    labelEl.dir = lang === "ar" ? "rtl" : "ltr";
    const label = new CSS2DObject(labelEl);
    label.position.copy(anchor).setY(1.4);
    label.visible = false;
    scene.add(label);
    carpet.geometry.computeBoundingBox();
    const bb = carpet.geometry.boundingBox;
    districts.set(id, {
      carpet, outline, wall, cap, anchor, label, labelEl, bmesh: null, bmat: null, hold: false, revealing: false, shown: false,
      size: Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z, 4),
      color: new THREE.Color(0xffffff), t: 0, na: true, dim: false,
      h: 0.22, hv: 0.22,   // the glass: its target height, and the height on screen (animated)
      k: quietData ? 0 : 1,   // how much of its data the district shows (reveal() brings it to 1)
    });
  }
  const box = new THREE.Box3().setFromObject(carpetGroup);
  const center = box.getCenter(new THREE.Vector3()).setY(0);
  const radius = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2;
  const focusPt = opts.geo?.focus ? toV3(project(opts.geo.focus), 0) : center.clone();
  controls.maxDistance = Math.max(240, radius * 3.2);   // far enough for the whole city, not so far it becomes a dot

  /* ground: a wide plain fading into the horizon fog — desert sand with soft wind
     streaks and a little grain, so the land never reads as a flat plastic sheet (a seamless 1.2 km tile) */
  function groundTexture() {
    const c = document.createElement("canvas");
    c.width = c.height = 512;
    const x = c.getContext("2d");
    // the sand of the Dakhla peninsula, in the tones of the satellite picture round the city
    x.fillStyle = "#d9bd94";
    x.fillRect(0, 0, 512, 512);
    const tones = ["#d3b58a", "#dfc59d", "#e3cba6", "#cfb084", "#dabf96", "#e0c8a2"];
    for (let i = 0; i < 90; i += 1) {
      const w = 30 + hash(i * 3.3) * 150, hh = 20 + hash(i * 5.1) * 110;
      const px = hash(i * 1.7) * 512, py = hash(i * 2.9) * 512;
      x.fillStyle = tones[i % tones.length];
      x.globalAlpha = 0.22 + hash(i * 7.7) * 0.2;
      for (const ox of [-512, 0, 512]) for (const oy of [-512, 0, 512]) x.fillRect(px + ox, py + oy, w, hh);   // toroidal → seamless
    }
    x.globalAlpha = 1;
    const img = x.getImageData(0, 0, 512, 512);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = (hash(i * 0.37) - 0.5) * 12;
      img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
    }
    x.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(400, 400);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return tex;
  }
  /* the basemap: a baked image of the real land round the city (tools/bake_twin_basemap.mjs),
     draped on the ground by geography — scene units → lon/lat → Web Mercator, so it lines up
     with the city exactly — and dissolving into the fields at its own edge */
  const baseU = {
    uBase: { value: null }, uBaseOn: { value: 0 },
    uBaseLL: { value: new THREE.Vector4() },   // lon0, lat0, kx, ky (the scene's projection)
    uCoast: { value: new THREE.Vector4() },    // the coast past the picture: lon, lat, lon, lat
    uSea: { value: new THREE.Color("#0b1c1c") },
    uBaseBox: { value: new THREE.Vector4() },  // west, east, mercator-y south, mercator-y north
  };
  {
    const P = project.params;
    baseU.uBaseLL.value.set(P.lon0, P.lat0, P.kx, P.ky);
  }
  const BASE_GLSL = `
    uniform sampler2D uBase; uniform float uBaseOn; uniform vec4 uBaseLL, uBaseBox, uCoast; uniform vec3 uSea;
    // past the picture: 1 on the sea side (west) of the coast's straight line, 0 on land or with no line given
    float seaAt(vec2 xz) {
      if (uCoast.w == uCoast.y) return 0.0;
      float lon = uBaseLL.x + xz.x / uBaseLL.z, lat = uBaseLL.y - xz.y / uBaseLL.w;
      float shore = uCoast.x + (lat - uCoast.y) * (uCoast.z - uCoast.x) / (uCoast.w - uCoast.y);
      return smoothstep(0.004, -0.004, lon - shore);
    }
    // the basemap's colour under a ground point (xz in scene units), and how much of it applies
    vec4 baseAt(vec2 xz) {
      if (uBaseOn < 0.5) return vec4(0.0);
      float lon = uBaseLL.x + xz.x / uBaseLL.z;
      float lat = uBaseLL.y - xz.y / uBaseLL.w;
      float my = log(tan(0.7853981634 + radians(lat) * 0.5));
      vec2 uv = vec2((lon - uBaseBox.x) / (uBaseBox.y - uBaseBox.x), (my - uBaseBox.z) / (uBaseBox.w - uBaseBox.z));
      float inside = smoothstep(0.0, 0.06, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
      return vec4(texture2D(uBase, clamp(uv, 0.0, 1.0)).rgb, inside);
    }`;
  const groundMat = new THREE.MeshStandardMaterial({ color: "#f0e9dd", map: groundTexture(), roughness: 1 });
  groundMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, baseU);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vGroundP;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvGroundP = (modelMatrix * vec4(transformed, 1.0)).xz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec2 vGroundP;${BASE_GLSL}`)
      .replace("#include <map_fragment>", `#include <map_fragment>
        { vec4 b = baseAt(vGroundP); diffuseColor.rgb = mix(diffuseColor.rgb, uSea, seaAt(vGroundP)); diffuseColor.rgb = mix(diffuseColor.rgb, b.rgb * diffuse, b.a); }`);
  };
  groundMat.customProgramCacheKey = () => "twin-ground";
  const ground = new THREE.Mesh(new THREE.CircleGeometry(2400, 96).rotateX(-Math.PI / 2), groundMat);
  ground.receiveShadow = true;
  scene.add(ground);
  if (layers.basemap) {
    basemapImage(layers.basemap).then(({ meta, img }) => {
      if (!alive) return;
      const tex = new THREE.Texture(img);
      tex.needsUpdate = true;
      const [w, so, e, n] = meta.bounds;
      const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      baseU.uBase.value = tex;
      baseU.uBaseBox.value.set(w, e, merc(so), merc(n));
      if (meta.coast) baseU.uCoast.value.set(...meta.coast);
      baseU.uBaseOn.value = 1;
      shadowDirty = true;
    }).catch(() => { /* no basemap: the fields alone */ });
  }

  /* ---------- materials ---------- */
  const waterMat = new THREE.MeshStandardMaterial({ color: "#1f3a48", roughness: 0.1, metalness: 0.0, envMapIntensity: 0.55, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  // real water: dark, slightly green-grey, no "blue paint" — what you see is mostly the
  // sky reflected at grazing angles (Fresnel on a dielectric), not the water's own colour
  const WATER_DAY = new THREE.Color("#2e4a55"), WATER_DUSK = new THREE.Color("#3a3f52"), WATER_NIGHT = new THREE.Color("#070e17");
  const quayMat = new THREE.LineBasicMaterial({ color: "#d9d5c9", transparent: true, opacity: 0.3, depthWrite: false });
  waterMat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWPos;")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWPos; uniform float uTime;")
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
        {
          vec2 p = vWPos.xz;
          float t = uTime;
          float dist = length(vWPos - cameraPosition);
          float fine = smoothstep(70.0, 4.0, dist);   // the fine chop only up close — far away it would moiré
          // three wave trains at odd angles and speeds: a surface, not a grid
          vec2 d1 = vec2(0.80, 0.60), d2 = vec2(-0.52, 0.85), d3 = vec2(0.27, -0.96);
          float w1 = sin(dot(p, d1) * 6.0 + t * 0.9);
          float w2 = sin(dot(p, d2) * 10.0 - t * 1.4 + 1.7);
          float w3 = sin(dot(p, d3) * 21.0 + t * 2.2) * fine;
          vec2 g = d1 * w1 * 0.9 + d2 * w2 * 0.55 + d3 * w3 * 0.3;
          float fade = smoothstep(150.0, 6.0, dist);
          vec3 nw = normalize(vec3(-g.x * 0.055 * fade, 1.0, -g.y * 0.055 * fade));
          normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);
        }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        {
          // slow tonal drift across the surface (silt, depth, wind lanes) so no two reaches match
          vec2 q = vWPos.xz;
          float n = sin(q.x * 0.53 + 1.3) * sin(q.y * 0.41 + 0.4) + 0.5 * sin((q.x + q.y) * 1.7 + uTime * 0.05);
          diffuseColor.rgb *= 0.9 + 0.1 * n;
        }`);
  };
  const greenMat = new THREE.MeshStandardMaterial({ color: "#a9c48c", roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const woodMat = new THREE.MeshStandardMaterial({ color: "#7fa36a", roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const roadMat = new THREE.MeshStandardMaterial({ color: "#a3a6ad", roughness: 0.92, emissive: "#ffb066", emissiveIntensity: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const streetMat = roadMat.clone();
  streetMat.color.set("#bdbfc4");

  /* the mapped land ends inside a rectangle: its roads, water and green take on the colour of
     the fields over its last few hundred metres, so the city never sits on the plain like a
     card. A blend, never a discard: on tile-based GPUs (every Apple chip) one discard in an
     opaque material switches off hidden-surface removal for the whole frame */
  const EDGE_W = 6;   // units (100 m) of blend inside the data's edge
  const edgeU = {
    uEdgeC: { value: new THREE.Vector2() }, uEdgeH: { value: new THREE.Vector2(1e6, 1e6) },
    uEdgeGround: { value: new THREE.Color("#cdb18a") },   // the sand as the ground material draws them
  };
  function edgeFade(mat, key) {
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = (sh, r) => {
      prev?.call(mat, sh, r);
      Object.assign(sh.uniforms, edgeU, baseU);
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vEdgeP;")
        .replace("#include <project_vertex>", "#include <project_vertex>\nvEdgeP = (modelMatrix * vec4(transformed, 1.0)).xz;");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", `#include <common>\nvarying vec2 vEdgeP; uniform vec2 uEdgeC, uEdgeH; uniform vec3 uEdgeGround;${BASE_GLSL}`)
        .replace("#include <color_fragment>", `#include <color_fragment>
          {
            vec2 q = abs(vEdgeP - uEdgeC) - (uEdgeH - ${EDGE_W.toFixed(1)});
            float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
            vec4 b = baseAt(vEdgeP);   // the land the basemap shows there, or the fields
            vec3 to = mix(mix(uEdgeGround, uSea, seaAt(vEdgeP)), b.rgb * vec3(0.760, 0.775, 0.687), b.a);   // × the ground's own tint (linear)
            diffuseColor.rgb = mix(diffuseColor.rgb, to, smoothstep(-${EDGE_W.toFixed(1)}, 0.0, d)${key === "water" ? " * step(abs(uCoast.w - uCoast.y), 0.0)" : ""});   // an open sea has no edge
          }`);
    };
    mat.customProgramCacheKey = () => `edge-${key}`;
  }
  edgeFade(roadMat, "road");
  edgeFade(streetMat, "street");
  edgeFade(greenMat, "green");
  edgeFade(woodMat, "wood");
  edgeFade(waterMat, "water");
  edgeFade(quayMat, "quay");

  function buildingMaterial() {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, side: THREE.DoubleSide });
    m.userData.tint = { value: 0 };
    m.userData.tintColor = { value: new THREE.Color("#3346c0") };
    m.customProgramCacheKey = () => "twin-building";
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uNight = night;
      sh.uniforms.uWin = winColor;
      sh.uniforms.uTint = m.userData.tint;
      sh.uniforms.uTintColor = m.userData.tintColor;
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec2 aWall; varying vec2 vWall;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWall = aWall;");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", `#include <common>
          varying vec2 vWall; uniform float uNight; uniform vec3 uWin; uniform float uTint; uniform vec3 uTintColor;
          float h12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }`)
        .replace("#include <color_fragment>", `#include <color_fragment>
          // façades: a window grid (3.2 m bays, 3 m floors) — glass by day, lit rooms by night
          float wall = step(0.0, vWall.x);
          vec2 g = vWall / vec2(32.0, 30.0);
          vec2 f = fract(g);
          vec2 fw = fwidth(g);
          float aa = clamp(1.0 - max(fw.x, fw.y) * 1.8, 0.0, 1.0);
          float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.3, f.y) * step(f.y, 0.85) * step(1.0, g.y);
          float lit = step(0.58, h12(floor(g) + vec2(floor(vWall.x / 911.0) * 3.7)));
          float winM = wall * mix(0.3, win, aa);
          float litM = wall * mix(0.035, win * lit, aa);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.45 + vec3(0.015, 0.025, 0.04), winM * 0.7);
          // streets are canyons: façades darken toward the ground (a cheap ambient occlusion)
          float groundAO = mix(0.58, 1.0, smoothstep(0.0, 160.0, vWall.y));
          diffuseColor.rgb *= mix(1.0, groundAO, wall);
          diffuseColor.rgb = mix(diffuseColor.rgb, uTintColor, uTint);`)
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          vec3 winTone = mix(uWin, vec3(0.78, 0.86, 1.0), step(0.82, h12(floor(g) * 1.7 + 3.1)));   // a few cool-white rooms among the warm
          totalEmissiveRadiance += winTone * uNight * litM * 1.9 + uTintColor * uTint * uNight * 0.35;`);
    };
    return m;
  }

  /* ---------- geometry builders ---------- */
  const decode = (o, arr) => {
    const out = [];
    for (let i = 0; i < arr.length; i += 2) out.push(project([o[0] + arr[i] / 1e5, o[1] + arr[i + 1] / 1e5]));
    return out;
  };

  function flatPolys(rows, o, y) {
    const shapes = [];
    for (const rings of rows) {
      let outer = decode(o, rings[0]).map((p) => new THREE.Vector2(p[0], p[1]));
      if (outer.length < 3) continue;
      if (THREE.ShapeUtils.isClockWise(outer)) outer = outer.reverse();
      const s = new THREE.Shape(outer);
      for (const hole of rings.slice(1)) {
        let hp = decode(o, hole).map((p) => new THREE.Vector2(p[0], p[1]));
        if (hp.length < 3) continue;
        if (!THREE.ShapeUtils.isClockWise(hp)) hp = hp.reverse();
        s.holes.push(new THREE.Path(hp));
      }
      shapes.push(s);
    }
    const g = new THREE.ShapeGeometry(shapes).rotateX(-Math.PI / 2);
    g.translate(0, y, 0);
    return g;
  }

  /* the same, built cooperatively: a few hundred polygons at a time, the page breathing in
     between (one ShapeGeometry over a whole layer is a long freeze at load) */
  async function flatPolysAsync(rows, o, y) {
    const pos = [], idx = [];
    let t = performance.now();
    for (const rings of rows) {
      let outer = decode(o, rings[0]).map((p) => new THREE.Vector2(p[0], p[1]));
      if (outer.length < 3) continue;
      if (THREE.ShapeUtils.isClockWise(outer)) outer = outer.reverse();
      const holes = [];
      for (const hole of rings.slice(1)) {
        let hp = decode(o, hole).map((p) => new THREE.Vector2(p[0], p[1]));
        if (hp.length < 3) continue;
        if (!THREE.ShapeUtils.isClockWise(hp)) hp = hp.reverse();
        holes.push(hp);
      }
      let tris;
      try { tris = THREE.ShapeUtils.triangulateShape(outer, holes); } catch { continue; }
      const base = pos.length / 3;
      for (const p of outer.concat(...holes)) pos.push(p.x, y, -p.y);
      for (const [a, b, c] of tris) idx.push(base + a, base + b, base + c);
      if (performance.now() - t > 24) { await idle(); if (!alive) return null; t = performance.now(); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    const nrm = new Float32Array(pos.length);
    for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
    g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
    g.setIndex(idx);
    return g;
  }

  /* ribbons along polylines (each segment overlaps its neighbours by half a width) */
  function ribbons(list, y) {
    let n = 0;
    for (const r of list) n += Math.max(0, r.pts.length - 1);
    const pos = new Float32Array(n * 12);
    const idx = new Uint32Array(n * 6);
    let v = 0, k = 0;
    for (const r of list) {
      const w = r.w / 2;
      const yy = y + (r.bridge ? 0.1 : 0);
      for (let i = 0; i < r.pts.length - 1; i += 1) {
        const [ax, ay] = r.pts[i];
        const [bx, by] = r.pts[i + 1];
        let dx = bx - ax, dy = by - ay;
        const len = Math.hypot(dx, dy) || 1e-6;
        dx /= len; dy /= len;
        const nx = -dy * w, ny = dx * w;
        const sx = ax - dx * w, sy = ay - dy * w, ex = bx + dx * w, ey = by + dy * w;
        const b = v / 3;
        pos.set([sx + nx, yy, -(sy + ny), sx - nx, yy, -(sy - ny), ex - nx, yy, -(ey - ny), ex + nx, yy, -(ey + ny)], v);
        v += 12;
        idx.set([b, b + 1, b + 2, b, b + 2, b + 3], k);
        k += 6;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const nrm = new Int8Array(pos.length);
    for (let i = 1; i < nrm.length; i += 3) nrm[i] = 127;
    g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3, true));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    return g;
  }

  /* one district's buildings: roofs + walls, colours, wall coordinates for the windows */
  function buildingsGeometry(data) {
    const o = data.o;
    const rows = data.b;
    // count first so the buffers are allocated once
    let nv = 0, ni = 0;
    const prepared = [];
    for (let bi = 0; bi < rows.length; bi += 1) {
      const row = rows[bi];
      let outer = decode(o, row[1]).map((p) => new THREE.Vector2(p[0], p[1]));
      if (outer.length < 3) continue;
      if (THREE.ShapeUtils.isClockWise(outer)) outer = outer.reverse();
      const holes = row.slice(2).map((r) => decode(o, r).map((p) => new THREE.Vector2(p[0], p[1]))).filter((r) => r.length >= 3)
        .map((r) => (THREE.ShapeUtils.isClockWise(r) ? r : r.reverse()));
      let tris;
      try { tris = THREE.ShapeUtils.triangulateShape(outer, holes); } catch { continue; }
      const rings = [outer, ...holes];
      let edges = 0;
      for (const r of rings) edges += r.length;
      prepared.push({ h: Math.max(3, row[0]), outer, holes, rings, tris, seed: hash(bi + o[0] * 13) });
      nv += outer.length + holes.reduce((s, r) => s + r.length, 0) + edges * 4;
      ni += tris.length * 3 + edges * 6;
    }
    const pos = new Float32Array(nv * 3);
    const nor = new Int8Array(nv * 3);
    const col = new Uint8Array(nv * 3);
    const wall = new Int16Array(nv * 2);
    const idx = new Uint32Array(ni);
    let v = 0, k = 0;
    const c = new THREE.Color();
    let nx = 0, ny = 127, nz = 0;
    const put = (x, y, z, u, w) => {
      pos[v * 3] = x; pos[v * 3 + 1] = y; pos[v * 3 + 2] = z;
      nor[v * 3] = nx; nor[v * 3 + 1] = ny; nor[v * 3 + 2] = nz;
      col[v * 3] = c.r * 255; col[v * 3 + 1] = c.g * 255; col[v * 3 + 2] = c.b * 255;
      wall[v * 2] = u; wall[v * 2 + 1] = w;
      return v++;
    };
    for (const b of prepared) {
      const H = b.h * VS;
      // roof
      c.set(ROOFS[Math.floor(b.seed * ROOFS.length)]).multiplyScalar(0.92 + hash(b.seed * 9) * 0.16);
      const base = v;
      nx = 0; ny = 127; nz = 0;
      for (const p of b.outer.concat(...b.holes)) put(p.x, H, -p.y, -1, -1);
      for (const [a, bb, cc] of b.tris) { idx[k++] = base + a; idx[k++] = base + bb; idx[k++] = base + cc; }
      // walls
      c.set(WALLS[Math.floor(hash(b.seed * 31) * WALLS.length)]).multiplyScalar(0.9 + hash(b.seed * 17) * 0.2);
      const hd = Math.min(32000, Math.round(b.h * 10));
      for (const ring of b.rings) {
        let along = 0;
        for (let i = 0; i < ring.length; i += 1) {
          const p = ring[i];
          const q = ring[(i + 1) % ring.length];
          const el = Math.hypot(q.x - p.x, q.y - p.y) || 1e-6;
          const len = Math.round(el * UNIT * 10);   // decimetres
          // outward normal: right of the edge for a CCW outline (holes run CW → into the courtyard)
          nx = Math.round(((q.y - p.y) / el) * 127); ny = 0; nz = Math.round(((q.x - p.x) / el) * 127);
          const u0 = along % 30000, u1 = u0 + len;
          along += len;
          const i0 = put(p.x, 0, -p.y, u0, 0);
          put(q.x, 0, -q.y, Math.min(32000, u1), 0);
          put(q.x, H, -q.y, Math.min(32000, u1), hd);
          put(p.x, H, -p.y, u0, hd);
          idx[k++] = i0; idx[k++] = i0 + 1; idx[k++] = i0 + 2;
          idx[k++] = i0; idx[k++] = i0 + 2; idx[k++] = i0 + 3;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos.subarray(0, v * 3), 3));
    g.setAttribute("normal", new THREE.BufferAttribute(nor.subarray(0, v * 3), 3, true));
    g.setAttribute("color", new THREE.BufferAttribute(col.subarray(0, v * 3), 3, true));
    g.setAttribute("aWall", new THREE.BufferAttribute(wall.subarray(0, v * 2), 2));
    g.setIndex(new THREE.BufferAttribute(idx.subarray(0, k), 1));
    g.computeBoundingSphere();
    return g;
  }

  /* low-poly tree (crown + trunk), vertex-coloured, base at y = 0, 1 unit tall. A crown is
     a few pixels across from the air: 36 faces read as round, and 26,000 of them stay cheap */
  function treeGeometry() {
    const crown = new THREE.DodecahedronGeometry(0.42, 0).translate(0, 0.62, 0);
    const trunk = new THREE.CylinderGeometry(0.06, 0.08, 0.36, 5, 1, true).translate(0, 0.18, 0);   // open: the caps are never seen
    const flat = (g) => (g.index ? g.toNonIndexed() : g);
    const parts = [[flat(crown), new THREE.Color("#ffffff")], [flat(trunk), new THREE.Color("#6b5443")]];
    let n = 0;
    for (const [g] of parts) n += g.attributes.position.count;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
    let o = 0;
    for (const [g, cc] of parts) {
      pos.set(g.attributes.position.array, o * 3);
      nor.set(g.attributes.normal.array, o * 3);
      for (let i = 0; i < g.attributes.position.count; i += 1) col.set([cc.r, cc.g, cc.b], (o + i) * 3);
      o += g.attributes.position.count;
      g.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    return g;
  }

  /* ---------- load the city ---------- */
  const city = new THREE.Group();
  scene.add(city);
  let cars = null;          // { mesh, list, dayMat, nightMat }
  let trees = null;
  let shadowDirty = true;
  let shadowFr = { half: 0, x: 0, z: 0 };   // the shadow frustum last rendered

  async function loadGround() {
    const [roads, water] = await Promise.all([
      layers.roads ? getJSON(layers.roads).catch(() => null) : null,
      layers.water ? getJSON(layers.water).catch(() => null) : null,
    ]);
    if (!alive) return;
    // each layer is built in its own task, so the page never freezes while the city loads
    if (water) {
      const wg = await flatPolysAsync(water.p, water.o, 0.02);
      if (!wg) return;
      const m = new THREE.Mesh(wg, waterMat);
      m.receiveShadow = true;
      city.add(m);
      // the open sea: the same water from the frame's sea side to the horizon, along the coast's straight line
      const coast = layers.basemap && (await basemapImage(layers.basemap).catch(() => null))?.meta.coast;
      if (!alive) return;
      if (coast) {
        const bb = new THREE.Box3().setFromBufferAttribute(wg.getAttribute("position"));
        const [s, n] = [project(coast.slice(0, 2)), project(coast.slice(2))], far = 2300;
        const at = (y) => s[0] + ((y - s[1]) * (n[0] - s[0])) / (n[1] - s[1]);
        const [w, so, no] = [bb.min.x, -bb.max.z, -bb.min.z];
        const ring = [[-far, -far], [at(-far), -far], [at(so), so], [w, so], [w, no], [at(no), no], [at(far), far], [-far, far]];
        const sg = new THREE.ShapeGeometry(new THREE.Shape(ring.map(([x, y]) => new THREE.Vector2(x, y)))).rotateX(-Math.PI / 2).translate(0, 0.02, 0);
        const sea = new THREE.Mesh(sg, waterMat);
        sea.userData.open = true;
        city.add(sea);
      }
      // quays: a light line along every bank, so the shore reads even from far up
      const seg = [];
      const fr = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [ring] of water.p) for (let i = 0; i < ring.length; i += 2) {
        fr[0] = Math.min(fr[0], ring[i]); fr[1] = Math.min(fr[1], ring[i + 1]); fr[2] = Math.max(fr[2], ring[i]); fr[3] = Math.max(fr[3], ring[i + 1]);
      }
      const onFrame = (r, i) => Math.min(r[2 * i] - fr[0], fr[2] - r[2 * i], r[2 * i + 1] - fr[1], fr[3] - r[2 * i + 1]) < 5;
      for (const rings of water.p) for (const ring of rings) {
        const pts = decode(water.o, ring);
        // not along the frame the sea was cut at: that is no shore
        const cut = (i) => (ring === rings[0] && onFrame(ring, i) && onFrame(ring, i + 1));
        for (let i = 0; i < pts.length - 1; i += 1) if (!cut(i)) seg.push(pts[i][0], 0.045, -pts[i][1], pts[i + 1][0], 0.045, -pts[i + 1][1]);
      }
      const qg = new THREE.BufferGeometry();
      qg.setAttribute("position", new THREE.Float32BufferAttribute(seg, 3));
      city.add(new THREE.LineSegments(qg, quayMat));
    }
    if (roads && alive) {
      await idle();
      const major = [], minor = [];
      for (const [cls, bridge, arr] of roads.r) {
        const r = { w: ROAD_W[cls], bridge, cls, pts: decode(roads.o, arr) };
        (cls < 4 ? major : minor).push(r);
      }
      const mm = new THREE.Mesh(ribbons(major, 0.035), roadMat);
      const sm = new THREE.Mesh(ribbons(minor, 0.03), streetMat);
      mm.receiveShadow = sm.receiveShadow = true;
      city.add(mm, sm);
      if (tier > 0) startTraffic(major);
    }
    // the data's rectangle, from every layer that came
    {
      const bb = new THREE.Box3();
      for (const o of city.children) { if (o.userData.open) continue; o.geometry.computeBoundingBox(); bb.union(o.geometry.boundingBox); }
      if (!bb.isEmpty()) { edgeU.uEdgeC.value.set((bb.min.x + bb.max.x) / 2, (bb.min.z + bb.max.z) / 2); edgeU.uEdgeH.value.set((bb.max.x - bb.min.x) / 2, (bb.max.z - bb.min.z) / 2); }
    }
    // the ground's programs compile in parallel now, not as a freeze on the first frame that draws them
    if (alive) await renderer.compileAsync(scene, camera).catch(() => {});
  }

  let greenP = null;
  function loadGreen() {
    return (greenP ||= (async () => {
      const green = layers.green ? await getJSON(layers.green, true).catch(() => null) : null;
      if (!green || !alive) return;
      for (const kind of [0, 1]) {
        const rows = green.p.filter((r) => r[0] === kind).map((r) => r.slice(1));
        const gg = await flatPolysAsync(rows, green.o, 0.012);
        if (!gg) return;
        const m = new THREE.Mesh(gg, kind ? woodMat : greenMat);
        m.receiveShadow = true;
        await renderer.compileAsync(m, camera, scene).catch(() => {});
        if (!alive) return;
        city.add(m);
        shadowDirty = true;
      }
      if (tier > 0 && alive) await plantTrees(green);
    })());
  }

  async function plantTrees(green) {
    const budget = tier === 2 ? 26000 : 9000;
    // area-weighted sampling over triangulated green: woods dense, lawns sparse
    const tris = [];
    let total = 0;
    let t0 = performance.now();
    for (const row of green.p) {
      if (performance.now() - t0 > 24) { await idle(); if (!alive) return; t0 = performance.now(); }   // the page breathes while the woods are surveyed
      const kind = row[0];
      let outer = decode(green.o, row[1]).map((p) => new THREE.Vector2(p[0], p[1]));
      if (outer.length < 3) continue;
      if (THREE.ShapeUtils.isClockWise(outer)) outer = outer.reverse();
      const holes = row.slice(2).map((r) => decode(green.o, r).map((p) => new THREE.Vector2(p[0], p[1]))).filter((r) => r.length >= 3);
      let faces;
      try { faces = THREE.ShapeUtils.triangulateShape(outer, holes); } catch { continue; }
      const all = outer.concat(...holes);
      for (const [a, b, c] of faces) {
        const A = all[a], B = all[b], C = all[c];
        const area = Math.abs((B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y)) / 2;
        const w = area * (kind ? 1 : 0.18);
        total += w;
        tris.push({ A, B, C, w, kind });
      }
    }
    if (!total) return;
    const geo = treeGeometry();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
    const mesh = new THREE.InstancedMesh(geo, mat, budget);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const greens = ["#5f8a4a", "#6f9a52", "#4f7a43", "#7aa55a", "#58834a"].map((x) => new THREE.Color(x));
    let n = 0, acc = 0;
    const step = total / budget;
    let next = hash(1) * step;
    for (const t of tris) {
      acc += t.w;
      while (next < acc && n < budget) {
        let r1 = hash(n * 1.37 + 0.1), r2 = hash(n * 2.71 + 0.3);
        if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
        const x = t.A.x + r1 * (t.B.x - t.A.x) + r2 * (t.C.x - t.A.x);
        const y = t.A.y + r1 * (t.B.y - t.A.y) + r2 * (t.C.y - t.A.y);
        const size = (t.kind ? 0.11 : 0.09) + hash(n * 5.3) * 0.06;   // crowns 9–17 m across
        p.set(x, 0.012, -y);
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), hash(n * 7.1) * 6.28);
        s.set(size, size * (1.5 + hash(n * 3.3) * 0.7), size);
        mesh.setMatrixAt(n, m4.compose(p, q, s));
        mesh.setColorAt(n, greens[n % greens.length]);
        n += 1;
        next += step;
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    city.add(mesh);
    trees = mesh;
    shadowDirty = true;
  }

  /* traffic: cars glide along the main roads, both directions; headlights / tail lights at night */
  function startTraffic(major) {
    const budget = tier === 2 ? 5200 : 2000;
    const paths = [];
    let total = 0;
    for (const r of major) {
      if (r.pts.length < 2) continue;
      const cum = [0];
      for (let i = 1; i < r.pts.length; i += 1) cum.push(cum[i - 1] + Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]));
      const len = cum[cum.length - 1];
      if (len < 1) continue;
      total += len * (4 - r.cls);   // busier on bigger roads
      paths.push({ pts: r.pts, cum, len, w: r.w, y: 0.035 + (r.bridge ? 0.1 : 0), acc: total });
    }
    if (!paths.length) return;
    const list = [];
    for (let i = 0; i < budget; i += 1) {
      const pick = hash(i * 1.913) * total;
      let lo = 0, hi = paths.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (paths[mid].acc < pick) lo = mid + 1; else hi = mid; }
      const path = paths[lo];
      const dir = hash(i * 9.1) < 0.5 ? 1 : -1;
      list.push({ path, s: hash(i * 4.4) * path.len, dir, speed: 0.22 + hash(i * 6.6) * 0.3, seg: 0 });
    }
    const geo = new THREE.BoxGeometry(0.05, 0.022, 0.022).translate(0, 0.011, 0);
    const dayMat = new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.3 });
    const nightMat = new THREE.MeshBasicMaterial();
    const mesh = new THREE.InstancedMesh(geo, dayMat, list.length);
    mesh.frustumCulled = false;
    const paints = ["#f2f2f0", "#2b2d33", "#9aa0a8", "#3d5b8c", "#8c2f2f", "#c9ccd2"].map((x) => new THREE.Color(x));
    const head = new THREE.Color("#fff1d0").multiplyScalar(3.2), tail = new THREE.Color("#ff3b2f").multiplyScalar(2.6);
    list.forEach((c, i) => { c.paint = paints[i % paints.length]; mesh.setColorAt(i, c.paint); });
    city.add(mesh);
    cars = { mesh, list, dayMat, nightMat, head, tail, lit: false };
  }

  const m4 = new THREE.Matrix4(), cq = new THREE.Quaternion(), cs = new THREE.Vector3(1, 1, 1), cp = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  function stepTraffic(dt) {
    if (!cars) return;
    const lit = night.value > 0.35;
    if (lit !== cars.lit) {
      cars.lit = lit;
      cars.mesh.material = lit ? cars.nightMat : cars.dayMat;
      cars.list.forEach((c, i) => cars.mesh.setColorAt(i, lit ? (c.dir > 0 ? cars.head : cars.tail) : c.paint));
      cars.mesh.instanceColor.needsUpdate = true;
    }
    const sec = dt / 1000;
    for (let i = 0; i < cars.list.length; i += 1) {
      const c = cars.list[i];
      const P = c.path;
      c.s += c.dir * c.speed * sec;
      if (c.s > P.len) { c.s -= P.len; c.seg = 0; }
      if (c.s < 0) { c.s += P.len; c.seg = P.cum.length - 2; }
      let k = Math.min(c.seg, P.cum.length - 2);
      while (k < P.cum.length - 2 && P.cum[k + 1] < c.s) k += 1;
      while (k > 0 && P.cum[k] > c.s) k -= 1;
      c.seg = k;
      const a = P.pts[k], b = P.pts[k + 1];
      const L = P.cum[k + 1] - P.cum[k] || 1e-6;
      const u = (c.s - P.cum[k]) / L;
      const dx = (b[0] - a[0]) / L, dy = (b[1] - a[1]) / L;
      const off = P.w * 0.22 * c.dir;   // keep right
      cp.set(a[0] + (b[0] - a[0]) * u + dy * off, P.y, -(a[1] + (b[1] - a[1]) * u - dx * off));
      cq.setFromAxisAngle(UP, Math.atan2(dy, dx));
      cars.mesh.setMatrixAt(i, m4.compose(cp, cq, cs));
    }
    cars.mesh.instanceMatrix.needsUpdate = true;
  }

  /* buildings stream in district by district, from the centre outwards; each rises as it lands */
  let buildingsP = null;   // built once, whoever asks first
  function loadBuildings() {
    return (buildingsP ||= buildAllBuildings());
  }
  /* every program compiled and the first shadow map drawn, off screen */
  async function warmUp() {
    try { await renderer.compileAsync(scene, camera); } catch { /* older drivers: compile on first frame */ }
    if (!alive) return;
    renderer.shadowMap.needsUpdate = true;
    composer.render();
  }
  async function buildAllBuildings() {
    if (!layers.buildings) return;
    const order = [...districts.entries()].sort((a, b) => a[1].anchor.distanceTo(focusPt) - b[1].anchor.distanceTo(focusPt));
    // low tier: only the districts near the centre
    const keep = tier === 0 ? order.slice(0, 8) : order;
    const urlOf = (i) => layers.buildings.replace("{id}", keep[i][0]);
    const AHEAD = 3;
    for (let i = 0; i < Math.min(AHEAD, keep.length); i += 1) getJSON(urlOf(i)).catch(() => {});
    for (const [i, [id, d]] of keep.entries()) {
      if (!alive) return;
      if (i + AHEAD < keep.length) getJSON(urlOf(i + AHEAD)).catch(() => {});
      let data;
      try { data = await getJSON(layers.buildings.replace("{id}", id)); } catch { continue; }
      if (!alive) return;
      await idle();
      const geo = buildingsGeometry(data);
      const mat = buildingMaterial();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = tier > 0;
      mesh.receiveShadow = tier > 0;
      mesh.scale.y = 0.001;
      // the first district compiles the buildings' program (all districts share it) off the frame
      if (!city.children.some((o) => o.material?.customProgramCacheKey?.() === "twin-building")) await renderer.compileAsync(mesh, camera, scene).catch(() => {});
      if (!alive) return;
      city.add(mesh);
      d.bmesh = mesh;
      d.bmat = mat;
      applyTint(id);
      tween(REDUCED || holding ? 0 : 1300, (k) => { mesh.scale.y = Math.max(0.001, 1 - Math.pow(1 - k, 3)); shadowDirty = true; });
      await idle();
    }
  }

  /* ---------- time of day ---------- */
  let sunE = 38, sunAz = 215;
  let cycling = false;
  let envClock = 0;
  const sunDir = new THREE.Vector3();
  function palette(e) {
    let i = 0;
    while (i < SKY_KEYS.length - 2 && e > SKY_KEYS[i + 1].e) i += 1;
    const a = SKY_KEYS[i], b = SKY_KEYS[i + 1];
    const k = Math.min(1, Math.max(0, (e - a.e) / (b.e - a.e)));
    const mix = (x, y) => new THREE.Color(x).lerp(new THREE.Color(y), k);
    return { top: mix(a.top, b.top), hor: mix(a.hor, b.hor), sun: mix(a.sun, b.sun), si: a.si + (b.si - a.si) * k, hemi: a.hemi + (b.hemi - a.hemi) * k, exp: a.exp + (b.exp - a.exp) * k };
  }
  function applyTime(refreshEnv = true) {
    const P = palette(sunE);
    const el = THREE.MathUtils.degToRad(Math.max(sunE, -90));
    const az = THREE.MathUtils.degToRad(sunAz);
    sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).normalize();
    // below the horizon the key light becomes moonlight from the opposite side
    const key = sunE > 0 ? sunDir.clone() : new THREE.Vector3(-sunDir.x, 0.75, -sunDir.z).normalize();
    sun.userData.dir = key;
    sun.color.copy(P.sun);
    // the story's grade: a stronger key and a softer fill, so the light rakes across the city
    sun.intensity = P.si * (strongData ? 1.18 : 1);
    hemi.intensity = P.hemi * (strongData ? 0.78 : 1);
    hemi.color.copy(P.top).lerp(new THREE.Color("#ffffff"), 0.72);
    skyU.uTop.value.copy(P.top);
    skyU.uHor.value.copy(P.hor);
    skyU.uSun.value.copy(P.sun).multiplyScalar(sunE > -3 ? 1 : 0);
    skyU.uSunDir.value.copy(sunDir);
    // the fog is the horizon as the sky draws it: haze, the low sun's band, the city's glow at night
    {
      const sy = sunDir.y;
      const low = 1 - smooth(0, 0.4, sy), up = smooth(-0.12, 0.02, sy);
      const lit = sunE > -3 ? 1 : 0;
      scene.fog.color.copy(P.hor)
        .add(P.sun.clone().multiplyScalar(0.22 * low * up * 0.5 * lit))
        .add(new THREE.Color(0.46, 0.34, 0.2).multiplyScalar(0.32 * smooth(4, -8, sunE)));
      skyU.uFog.value.copy(scene.fog.color);
    }
    renderer.toneMappingExposure = P.exp;
    night.value = smooth(4, -8, sunE);
    skyU.uNight.value = night.value;
    // water: by day a deep blue-green with soft reflections; at a low sun a mirror —
    // the sky and a sharp sun path glitter on the ripples; at night near-black glass
    {
      const low = 1 - smooth(3, 26, sunE);   // 1 when the sun sits on the horizon
      const n = night.value;
      waterMat.color.copy(WATER_DAY).lerp(WATER_DUSK, low * 0.6).lerp(WATER_NIGHT, n);
      waterMat.roughness = 0.16 - 0.05 * low;        // calmer as the evening settles (never a hard mirror from above)
      waterMat.metalness = 0;                        // dielectric: dark up close, mirror only at grazing angles
      waterMat.envMapIntensity = 1.0 + 0.25 * low * (1 - n) - 0.5 * n;
      quayMat.opacity = 0.3 * (1 - n * 0.6);
    }
    // glare: strongest at a low sun, gone below the horizon
    glare.material.color.copy(P.sun);
    glare.material.opacity = sunE > -3 ? (0.22 + 0.5 * (1 - smooth(2, 28, sunE))) : 0;
    // clouds: sunlit white by day, warm at dusk, dark banks at night
    const cloudCol = new THREE.Color("#ffffff").lerp(P.sun, 0.35 * (1 - smooth(4, 24, sunE))).multiplyScalar(1 - night.value * 0.82);
    for (const c of clouds) c.material.color.copy(cloudCol);
    stars.material.opacity = smooth(-4, -16, sunE) * 0.9;
    roadMat.emissiveIntensity = night.value * 0.55;
    streetMat.emissiveIntensity = night.value * 0.22;
    ground.material.color.set("#f0e9dd");
    bloom.enabled = tier > 0 && night.value > 0.2;
    scene.environmentIntensity = 0.35 + 0.65 * (1 - night.value);
    shadowDirty = true;
    if (refreshEnv) {
      envRT?.dispose();
      envRT = pmrem.fromScene(skyScene, 0, 0.1, 400);
      scene.environment = envRT.texture;
    }
  }
  function setTime(name, ms = 2600) {
    const t = TIMES[name] || TIMES.day;
    if (!cycling && sunE === t.e && sunAz === t.az) return Promise.resolve();   // already there: no needless relight
    cycling = false;
    const e0 = sunE, a0 = sunAz;
    if (REDUCED || !ms) { sunE = t.e; sunAz = t.az; applyTime(); return Promise.resolve(); }
    return tween(ms, (k) => {
      const e = ease(k);
      sunE = e0 + (t.e - e0) * e;
      sunAz = a0 + (t.az - a0) * e;
      applyTime(k >= 1 || Math.floor(k * 6) !== Math.floor((k - 0.02) * 6));
    });
  }

  /* ---------- data on the ground ---------- */
  let ramp = ["#cccccc", "#333333"];
  const SPOT_DIM = new THREE.Color("#161a26");
  const HSL = { h: 0, s: 0, l: 0 };
  let selected = null;
  let hoverId = null;
  let neutral = Boolean(opts.neutral);   // no indicator on the city: borders and hems in the opening's light, no colour wash
  function applyTint(id) {
    const d = districts.get(id);
    if (!d) return;
    const on = id === selected;
    const quiet = selected && !on;
    const col = neutral ? REVEAL_COLOR : d.na ? new THREE.Color("#b9bcc6") : d.color;
    const low = quiet || d.dim;
    const glass = !neutral && strongData;   // the story: the indicator is a glass volume on the city
    d.carpet.material.color.copy(col);
    // a wash, not paint: the city stays real. In the story the wash, the walls and the lid
    // deepen with the value's class: the districts the chapter is about carry the colour,
    // the low ones recede (a pale low class must never be the loudest thing in the frame)
    d.carpet.material.opacity = (neutral ? 0.05 : d.na ? 0.08 : on ? 0.3 : low ? 0.05 : glass ? 0.07 + 0.15 * d.t : 0.26) * d.k;
    d.outline.material.color.copy(on ? new THREE.Color("#ffffff") : col);
    d.outline.material.opacity = (id === hoverId || on ? 1 : low ? 0.25 : strongData ? 0.9 : 0.75) * d.k;
    // the border as a line of light; in the story, the glass: walls to the value's height and a lid
    const wu = d.wall.material.uniforms;
    const hv = glass ? d.hv : 0.22;
    if (!d.revealing) {
      wu.uColor.value.copy(col);
      wu.uProgress.value = 1; wu.uHead.value = 0;
      wu.uMode.value = glass ? 1 : 0;
      wu.uHeight.value = hv;
      wu.uAlpha.value = (on ? 0.9 : low ? 0.1 : id === hoverId ? 0.7 : neutral ? 0.45 : glass ? 0.28 + 0.34 * d.t : 0.3) * d.k;
    }
    d.cap.visible = glass && !d.na && d.k > 0.01 && !d.revealing;
    d.cap.position.y = hv;
    d.cap.material.color.copy(col);
    d.cap.material.opacity = (on ? 0.16 : low ? 0.05 : 0.1 + 0.24 * d.t) * d.k;
    d.label.position.y = (glass ? hv : 0.2) + 1.1;
    if (d.bmat) {
      // the story: with a district in focus, the rest of the city steps back into the dark and
      // the district's own buildings take its colour, lifted so a deep class still glows
      const spot = strongData && !neutral && selected && !on;
      d.bmat.userData.tint.value = on ? 0.45 : spot ? 0.55 : 0;
      const tc = d.bmat.userData.tintColor.value;
      if (spot) tc.copy(SPOT_DIM);
      else {
        tc.copy(d.color);
        if (strongData) { tc.getHSL(HSL); tc.setHSL(HSL.h, Math.max(HSL.s, 0.5), Math.max(HSL.l, 0.6)); }
      }
    }
  }
  /* the glass height for a target: amounts rise from the ground to the value's share of the
     maximum (the tallest ≈ 600 m at model scale, well above any roof); rates and missing values
     stay a thin sheet over the district, so a height never misleads */
  const GLASS_SHEET = 0.3;
  const GLASS_MAX = 1.6;
  const glassHeight = (x) => (!x || x.na || !(x.h > 0) ? GLASS_SHEET : 0.3 + GLASS_MAX * x.h);
  const byDistance = () => [...districts.entries()].sort((a, b) => a[1].anchor.distanceTo(focusPt) - b[1].anchor.distanceTo(focusPt));
  let tgTok = 0;   // the latest colour/height sweep (setTargets)
  let revTok = 0;  // the latest reveal (a newer sweep or neutral toggle ends it at once)
  let ntTok = 0;   // the latest neutral on/off (setNeutral)
  function setTargets(tg, { ramp: r, duration = 900, stagger = 35 } = {}) {
    if (r) ramp = r;
    revTok += 1;   // a reveal still drawing ends now: the data takes the stage
    const plan = byDistance().map(([id, d]) => {
      const x = tg[id];
      d.na = !x || x.na;
      d.dim = Boolean(x?.dim);
      d.t = x?.t ?? 0;
      d.h = glassHeight(x);
      return { id, d, h0: d.hv, c0: d.color.clone(), c1: d.na ? new THREE.Color("#b9bcc6") : rampColor(ramp, d.t) };
    });
    const my = ++tgTok;
    const total = (REDUCED ? 0 : duration) + (REDUCED ? 0 : stagger) * (plan.length - 1);
    // the glass rises from the core outward; colours cross-fade; in the neutral opening the
    // heights are only remembered, to rise when the first indicator comes
    return tween(total, (k) => {
      if (my !== tgTok) return;
      const now = k * total;
      plan.forEach((p, i) => {
        const kk = duration ? Math.min(1, Math.max(0, (now - i * stagger) / duration)) : 1;
        const e = ease(kk);
        p.d.color.copy(p.c0).lerp(p.c1, e);
        if (!neutral) p.d.hv = p.h0 + (p.d.h - p.h0) * e;
        applyTint(p.id);
      });
    });
  }
  /* neutral on: the glass sinks back to a hem; neutral off: it rises to the indicator */
  function setNeutral(on) {
    on = Boolean(on);
    if (on === neutral) return Promise.resolve();
    neutral = on;
    revTok += 1;   // a reveal still drawing ends now
    const plan = byDistance().map(([id, d]) => ({ id, d, h0: d.hv, h1: on ? 0.22 : d.h }));
    const dur = REDUCED ? 0 : 1100, stagger = REDUCED ? 0 : 40;
    // its own token: this moves heights only, and must never cut a colour sweep short
    const my = ++ntTok;
    const total = dur + stagger * (plan.length - 1);
    return tween(total, (k) => {
      if (my !== ntTok) return;
      const now = k * total;
      plan.forEach((p, i) => {
        const kk = dur ? Math.min(1, Math.max(0, (now - i * stagger) / dur)) : 1;
        p.d.hv = p.h0 + (p.h1 - p.h0) * ease(kk);
        applyTint(p.id);
      });
    });
  }
  function setSelected(id) {
    selected = id;
    for (const did of districts.keys()) applyTint(did);
  }
  function setHover(id) {
    const prev = hoverId;
    hoverId = id;
    if (prev) applyTint(prev);
    if (id) applyTint(id);
  }

  let labelOrder = [];
  function setLabels(items) {
    declutterTick = 3;   // the next frame places the new names
    labelOrder = [...items].sort((a, b) => Number(Boolean(b.strong)) - Number(Boolean(a.strong))).map((it) => it.id);
    const show = new Map(items.map((it) => [it.id, it]));
    for (const [id, d] of districts) {
      const it = show.get(id);
      d.shown = Boolean(it);
      d.label.visible = d.shown && !d.hold;   // a held label waits for the reveal to reach its district
      if (!it) continue;
      d.labelEl.classList.toggle("is-strong", Boolean(it.strong));
      d.labelEl.classList.toggle("is-all", Boolean(it.all));
      d.labelEl.replaceChildren();
      const n = document.createElement("b");
      n.textContent = it.title ?? names[id] ?? id;
      d.labelEl.appendChild(n);
      for (const [cls, text] of [["v", it.value], ["m", it.meta]]) {
        if (!text) continue;
        const v = document.createElement("span");
        v.className = cls;
        v.textContent = text;
        d.labelEl.appendChild(v);
      }
    }
  }
  /* the districts appear one by one, from the core outward (the opening chapter): a pen of
     light draws each border, a curtain of light rises from it and settles into a glowing
     hem, the buildings inside pulse once in the district's colour, and the name rises on a
     thin beam. The camera first pulls back so the whole city is in frame. */
  const REVEAL_COLOR = new THREE.Color("#c4ccff");   // the opening's light: cool against the warm city
  const beamGeo = new THREE.CylinderGeometry(0.05, 0.02, 1, 6).translate(0, 0.5, 0);
  const beamTex = (() => {
    const c = document.createElement("canvas"); c.width = 4; c.height = 64;
    const x = c.getContext("2d"); const g = x.createLinearGradient(0, 64, 0, 0);
    g.addColorStop(0, "rgba(255,255,255,0.9)"); g.addColorStop(1, "rgba(255,255,255,0)");
    x.fillStyle = g; x.fillRect(0, 0, 4, 64);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  function reveal({ stagger = 95, ms = 1200, fast = false, onLit } = {}) {
    const order = [...districts.entries()].sort((a, b) => a[1].anchor.distanceTo(focusPt) - b[1].anchor.distanceTo(focusPt));
    if (fast || REDUCED) {   // no ceremony: just make sure the data is on
      for (const [id, d] of order) { d.k = 1; d.hold = false; d.label.visible = d.shown; applyTint(id); }
      onLit?.(order.length, order.length);
      return Promise.resolve();
    }
    let lit = 0;   // districts whose name has risen (the caption counts them)
    const my = ++revTok;
    const lead = 3800;   // the camera climbs from the opening shot to the whole city before the first pen stroke
    const total = lead + ms + stagger * (order.length - 1);
    touring = false;
    const ov = overviewView();
    flyTo(ov.pos, ov.target, 4500, 0);   // a straight, unhurried climb: no arc
    const beams = [];
    for (const [, d] of order) {
      d.hold = true; d.label.visible = false; d.revealing = true;
      d.labelEl.classList.remove("is-rise");
      const m = new THREE.MeshBasicMaterial({ map: beamTex, color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
      const b = new THREE.Mesh(beamGeo, m);
      b.position.copy(d.anchor);
      b.scale.set(1, 0.001, 1);
      scene.add(b);
      beams.push(b);
    }
    const k0 = order.map(([, d]) => d.k);
    let done = false;
    const finish = () => {   // the beams go, every district stands in its final state, once
      done = true;
      for (const b of beams) { scene.remove(b); b.material.dispose(); }
      for (const [id, d] of order) {
        d.k = 1; d.revealing = false;
        if (d.hold) { d.hold = false; onLit?.(++lit, order.length); }
        d.label.visible = d.shown;
        applyTint(id);
      }
    };
    return tween(total, (k) => {
      if (done) return;
      if (my !== revTok) { finish(); return; }   // superseded: the story moved on mid-reveal
      const now = k * total - lead;
      order.forEach(([id, d], i) => {
        const kk = Math.min(1, Math.max(0, (now - i * stagger) / ms));
        if (kk <= 0) return;
        const ph = (a, b) => Math.min(1, Math.max(0, (kk - a) / (b - a)));
        d.k = k0[i] + (1 - k0[i]) * ease(ph(0, 0.5));
        applyTint(id);
        const wu = d.wall.material.uniforms;
        wu.uColor.value.copy(REVEAL_COLOR).lerp(neutral ? REVEAL_COLOR : d.color, ph(0.7, 1));   // the signature light, settling into the district's colour
        wu.uProgress.value = ease(ph(0, 0.38));                                   // the pen draws the border
        wu.uHead.value = kk < 0.38 ? 1 : 1 - ph(0.38, 0.5);                         // then the comet fades
        const rise = Math.sin(Math.PI * ph(0.2, 0.72));                             // the curtain rises and settles
        wu.uHeight.value = 0.22 + 2.2 * rise;
        wu.uAlpha.value = 0.3 * d.k + 0.65 * rise;
        if (d.bmat) d.bmat.userData.tint.value = Math.max(d.bmat.userData.tint.value, 0.3 * Math.sin(Math.PI * ph(0.3, 0.85)));   // the buildings pulse, softly
        const bm = beams[i];
        const bk = ph(0.45, 0.7);
        bm.scale.y = Math.max(0.001, 1.6 * ease(bk));
        bm.material.opacity = 0.9 * Math.sin(Math.PI * ph(0.45, 1));
        if (d.hold && kk >= 0.62) {                                                 // the name rises on the beam
          d.hold = false;
          d.label.visible = d.shown;
          d.labelEl.classList.add("is-rise");
          onLit?.(++lit, order.length);
        }
        if (kk >= 1 && d.revealing) { d.revealing = false; applyTint(id); }
      });
      if (k >= 1) finish();
    });
  }

  /* air: a soft haze over each district, denser where the value (0..1) is higher */
  const airGroup = new THREE.Group();
  scene.add(airGroup);
  let airSprites = [];
  let airTex = null;
  let airTime = 0;
  function setAir(values) {
    for (const s of airSprites) { airGroup.remove(s); s.material.dispose(); }
    airSprites = [];
    if (!values) return;
    if (!airTex) {
      const c = document.createElement("canvas");
      c.width = c.height = 128;
      const x = c.getContext("2d");
      const grd = x.createRadialGradient(64, 64, 4, 64, 64, 64);
      grd.addColorStop(0, "rgba(255,255,255,1)");
      grd.addColorStop(0.45, "rgba(255,255,255,0.45)");
      grd.addColorStop(1, "rgba(255,255,255,0)");
      x.fillStyle = grd;
      x.fillRect(0, 0, 128, 128);
      airTex = new THREE.CanvasTexture(c);
      airTex.colorSpace = THREE.SRGBColorSpace;
    }
    for (const [id, d] of districts) {
      const t = values[id];
      if (t == null) continue;
      // a few soft puffs per district, low over the roofs, sized to the district (never to the frame)
      const n = 6 + Math.round(d.size / 4);
      for (let i = 0; i < n; i += 1) {
        const m = new THREE.SpriteMaterial({ map: airTex, color: "#d9c3a0", transparent: true, depthWrite: false, opacity: 0, fog: true });
        const s = new THREE.Sprite(m);
        const r = d.size * 0.6;
        s.position.set(d.anchor.x + (Math.random() - 0.5) * r, 1.1 + Math.random() * 1.2, d.anchor.z + (Math.random() - 0.5) * r);
        s.scale.setScalar(Math.min(14, d.size * 0.18) * (0.7 + 0.6 * t) + Math.random() * 2);
        s.userData = { base: s.position.clone(), ph: Math.random() * Math.PI * 2, to: 0.05 + 0.22 * t };
        airGroup.add(s);
        airSprites.push(s);
      }
    }
    const mine = airSprites;
    tween(1400, (k) => { for (const s of mine) s.material.opacity = s.userData.to * k; });
  }
  function stepAir(dt) {
    if (!airSprites.length) return;
    airTime += dt;
    for (const s of airSprites) {
      s.position.x = s.userData.base.x + Math.sin(airTime * 0.0004 + s.userData.ph) * 1.2;
      s.position.y = s.userData.base.y + Math.sin(airTime * 0.0006 + s.userData.ph) * 0.4;
    }
  }

  /* names never overlap: only the words collide (the pin and its hairline below them may
     cross another name). A name that would collide when every district is named is lifted
     on a longer pin (the dot stays on its district) before it is ever hidden.
     One read of the layout, then the writes: the label's foot sits on its district, so a
     longer pin moves the words straight up by the difference — no need to measure again.
     Run every few frames; labels drift a pixel or two between runs, never more. */
  const LIFTS_ALL = [22, 42, 62, 82];            // every district named: compact names, short pins
  const LIFTS_STORY = [30, 62, 94, 126, 158];   // the story's few names: lifted clear of the caption
  const padCache = new Map();   // label class list → padding under the words
  let declutterTick = 0;
  function declutterLabels(force = false) {
    if (!force && (declutterTick = (declutterTick + 1) % 4) !== 0) return;
    const placed = typeof opts.avoid === "function" ? opts.avoid() : [];   // UI panels: labels never sit under them
    const items = [];
    for (const id of labelOrder) {
      const d = districts.get(id);
      if (!d || !d.label.visible) continue;
      const cl = d.labelEl.classList;
      const lifts = cl.contains("is-all") ? LIFTS_ALL : strongData && !cl.contains("is-compact") ? LIFTS_STORY : null;
      if (lifts) d.labelEl.style.setProperty("--lift", `${lifts[0]}px`);
      items.push({ d, lifts });
    }
    for (const it of items) {   // reads only
      const el = it.d.labelEl;
      it.rr = el.getBoundingClientRect();
      if (it.lifts) it.pb = it.lifts[0];
      else {
        const key = el.className;
        if (!padCache.has(key)) padCache.set(key, parseFloat(getComputedStyle(el).paddingBottom) || 0);
        it.pb = padCache.get(key);
      }
    }
    const frame = container.getBoundingClientRect();
    // two kinds of obstacle: the interface (panels, the frame's edges), which no name may cover,
    // and the names already placed, which only a name that must stay (the selection) may cross
    const ui = placed;
    const names = [];
    const meets = (r, p) => r.left < p.right + 6 && r.right > p.left - 6 && r.top < p.bottom + 6 && r.bottom > p.top - 6;
    for (const { d, lifts, rr, pb } of items) {   // writes only
      const strong = d.labelEl.classList.contains("is-strong");
      let clear = null, clearOfUi = null;
      for (const L of lifts || [null]) {
        const up = L === null ? 0 : L - lifts[0];
        const r = { left: rr.left, right: rr.right, top: rr.top - up, bottom: rr.bottom - pb - up };
        const onUi = r.top < frame.top + (L !== null ? 6 : 2) || r.left < frame.left + 2 || r.right > frame.right - 2 || ui.some((p) => meets(r, p));
        if (onUi) continue;
        if (!names.some((p) => meets(r, p))) { clear = { L, r }; break; }
        clearOfUi ||= { L, r };
      }
      const pick = clear || (strong ? clearOfUi : null);
      if (lifts) d.labelEl.style.setProperty("--lift", `${pick?.L ?? lifts[0]}px`);
      d.labelEl.style.visibility = pick ? "" : "hidden";
      if (pick) names.push(pick.r);
    }
  }

  /* ---------- camera ---------- */
  let padding = { left: 0, right: 0, top: 0, bottom: 0, ...(opts.padding || {}) };
  function applyViewOffset() {
    const w = container.clientWidth || 1;
    const hgt = container.clientHeight || 1;
    camera.setViewOffset(w, hgt, -(padding.left - padding.right) / 2, -(padding.top - padding.bottom) / 2, w, hgt);
  }
  function viewAround(target, r, dir) {
    const w = container.clientWidth || 1;
    const hgt = container.clientHeight || 1;
    const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
    const freeW = Math.max(200, w - padding.left - padding.right);
    const freeH = Math.max(200, hgt - padding.top - padding.bottom);
    const hHalf = Math.atan(Math.tan(vHalf) * (freeW / hgt));
    const vFree = Math.atan(Math.tan(vHalf) * (freeH / hgt));
    // a tall screen looks down more steeply, so the city fills its height instead of the sky
    const tall = THREE.MathUtils.clamp((1 - w / hgt) / 0.5, 0, 1);
    const flat = Math.hypot(dir.x, dir.z) || 1;
    const e0 = Math.atan2(dir.y, flat);
    const e = e0 + (Math.max(e0, THREE.MathUtils.degToRad(46)) - e0) * tall;
    const v = new THREE.Vector3((dir.x / flat) * Math.cos(e), Math.sin(e), (dir.z / flat) * Math.cos(e));
    const k = 0.62 + (1 - 0.62) * tall * 0.6;   // seen from higher, the city is less foreshortened
    const d = Math.max(r / Math.tan(hHalf), (r * k) / Math.tan(vFree));
    return { pos: target.clone().addScaledVector(v, d), target: target.clone() };
  }
  // home: the historic core at a low, three-quarter angle (the city reads as a place, not a map)
  const homeView = () => viewAround(focusPt, radius * 0.3, new THREE.Vector3(0.3, 0.3, 0.9));
  // the whole city in frame, from a little higher: every district visible (the reveal)
  // steep enough that the horizon stays out of frame, wide enough that every district is in it
  /* the opening shot as it was — the same closeness and the same low three-quarter angle —
     turned a little further round the city, so the districts at both ends sit in the frame */
  const overviewView = () => {
    const v = viewAround(center, radius * 0.47, new THREE.Vector3(0.42, 0.42, 0.8));
    const shift = new THREE.Vector3(radius * 0.09, 0, radius * 0.06);   // the eye a little to the south-east: the far enclave joins the frame
    return { pos: v.pos.add(shift), target: v.target.add(shift) };
  };
  /* the whole city in frame, as the overview frames it, but from the heading the camera
     already has: a story that turns around the city never swings back to a fixed angle.
     Nothing to do when the camera is already there (or already on its way). */
  /* a view moved round the city to the heading the camera already has */
  function headingKept(v) {
    const off = v.pos.clone().sub(v.target);
    const cur = camera.position.clone().sub(controls.target);
    const az = Math.atan2(cur.z, cur.x), r = Math.hypot(off.x, off.z);
    return { pos: v.target.clone().add(new THREE.Vector3(Math.cos(az) * r, off.y, Math.sin(az) * r)), target: v.target.clone() };
  }
  let flyDest = null;
  function frameAll(duration = 2400) {
    const ov = overviewView();
    const off = ov.pos.clone().sub(ov.target);
    const cur = camera.position.clone().sub(controls.target);
    const az = Math.atan2(cur.z, cur.x), r = Math.hypot(off.x, off.z);
    const pos = ov.target.clone().add(new THREE.Vector3(Math.cos(az) * r, off.y, Math.sin(az) * r));
    const tol = off.length() * 0.06;
    if (flying && flyDest && flyDest.distanceTo(ov.target) < tol) return Promise.resolve();
    const here = Math.abs(cur.length() - off.length()) < tol && Math.abs(camera.position.y - pos.y) < tol && controls.target.distanceTo(ov.target) < tol;
    if (here) return Promise.resolve();
    return flyTo(pos, ov.target, duration, 0.08);
  }
  let camTok = 0;
  let flying = false;
  function flyTo(pos, target, duration = 1800, arc = 0.25) {
    if (REDUCED) duration = 0;
    touring = false;
    const my = ++camTok;
    flying = true;
    const p0 = camera.position.clone();
    const t0 = controls.target.clone();
    flyDest = target.clone();
    // long hops arc up a little, like a drone
    const hop = Math.min(120, p0.distanceTo(pos) * arc);
    return tween(duration, (k) => {
      if (my !== camTok) return;
      const e = ease(k);
      camera.position.lerpVectors(p0, pos, e);
      camera.position.y += Math.sin(Math.PI * e) * hop;
      controls.target.lerpVectors(t0, target, e);
      if (k >= 1) flying = false;
    });
  }

  /* tour: a slow drone flight around the city core — low, circling, breathing in and out.
     Starts from wherever the camera is (no jump) and eases onto the path. */
  let touring = false;
  const tourS = { a: 0, r: 0, h: 0, t: 0, r0: 0, h0: 0 };
  const tourTarget = new THREE.Vector3();
  function tour(on) {
    touring = Boolean(on);
    if (!touring) return;
    camTok += 1;                       // supersede any fly-in still running
    flying = false;
    const off = camera.position.clone().sub(focusPt);
    tourS.a = Math.atan2(off.z, off.x);
    tourS.r = Math.hypot(off.x, off.z);
    tourS.h = camera.position.y;
    tourS.r0 = tourS.r;   // the flight circles where it starts: no rush in, no rush out
    tourS.h0 = tourS.h;
    tourS.t = 0;
  }
  function stepTour(dt) {
    if (!touring || REDUCED) return;
    tourS.t += dt;
    const rT = tourS.r0 * (0.94 + 0.06 * Math.sin(tourS.t * 0.00011));   // a gentle breath around the starting distance
    const hT = tourS.h0 * (0.96 + 0.04 * Math.sin(tourS.t * 0.00009));
    const k = 1 - Math.exp(-dt * 0.0005);                         // ease onto the path
    tourS.r += (rT - tourS.r) * k;
    tourS.h += (hT - tourS.h) * k;
    tourS.a -= dt * 0.000055;                                     // one lap ≈ 2 min
    camera.position.set(focusPt.x + Math.cos(tourS.a) * tourS.r, tourS.h, focusPt.z + Math.sin(tourS.a) * tourS.r);
    // look a little ahead along the flight, slightly down into the city — the gaze eases onto
    // the flight just like the position does, so the shot never jumps when the flight begins
    tourTarget.set(focusPt.x + Math.cos(tourS.a - 0.5) * tourS.r * 0.15, tourS.h * 0.42, focusPt.z + Math.sin(tourS.a - 0.5) * tourS.r * 0.15);
    controls.target.lerp(tourTarget, k);
  }

  /* cinematic drift (see model-engine.js): a slow push-in after the fly-in has landed */
  let driftRate = 0;
  let driftFloor = 0;
  function stepDrift(dt) {
    if (!driftRate || flying || REDUCED) return;
    const off = camera.position.clone().sub(controls.target);
    const d = off.length();
    if (!driftFloor) driftFloor = d * (driftRate < 0 ? 0.6 : 1.5);
    if (driftRate < 0 ? d <= driftFloor : d >= driftFloor) return;
    const k = 1 + (driftRate * dt) / 1000;
    const nd = driftRate < 0 ? Math.max(driftFloor, d * k) : Math.min(driftFloor, d * k);
    camera.position.copy(controls.target).addScaledVector(off, nd / d);
  }
  function focus(id) {
    const d = id && districts.get(id);
    // leaving a district: the story frames the whole city; the workspace returns to the core —
    // both from the heading the camera already has (an explicit reset is home(), below)
    if (!d) { if (strongData) return frameAll(2000); const v = headingKept(homeView()); return flyTo(v.pos, v.target, 1800, 0.1); }
    // the story frames the district from outside and above, neighbours in view, so its glass reads as a volume
    const dir = camera.position.clone().sub(controls.target).setY(0).normalize().multiplyScalar(0.86).setY(strongData ? 0.72 : 0.48);
    const v = viewAround(d.anchor, Math.max(9, d.size * (strongData ? 0.78 : 0.48)), dir);
    return flyTo(v.pos, v.target, 2000);
  }

  /* ---------- what the camera sees, for an overview map beside the stage ----------
     footprint(): the ground the view covers, as four lon/lat corners (screen order: bottom
     left, bottom right, top right, top left — the top edge clipped at the haze when the view
     reaches the horizon), the point the camera turns around, and its heading. lookAt() moves
     the view over a lon/lat point, keeping its distance and angle. */
  const PRJ = project.params;
  const toLonLat = (x, z) => [PRJ.lon0 + x / PRJ.kx, PRJ.lat0 - z / PRJ.ky];
  const fromLonLat = ([lon, lat]) => new THREE.Vector3((lon - PRJ.lon0) * PRJ.kx, 0, -(lat - PRJ.lat0) * PRJ.ky);
  const fpRay = new THREE.Raycaster();
  const fpNdc = new THREE.Vector2();
  const fpPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const fpHit = new THREE.Vector3();
  function footprint() {
    const reach = Math.max(60, camera.position.distanceTo(controls.target) * 4);   // as far as the haze lets one read the ground
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => {
      fpNdc.set(x, y);
      fpRay.setFromCamera(fpNdc, camera);
      const d = fpRay.ray.direction;
      let p = null;
      if (d.y < -1e-3 && fpRay.ray.intersectPlane(fpPlane, fpHit)) p = fpHit.clone();
      if (!p || p.distanceTo(camera.position) > reach) {
        const flat = new THREE.Vector3(d.x, 0, d.z);
        if (flat.lengthSq() < 1e-6) flat.set(0, 0, -1);
        flat.normalize();
        p = camera.position.clone().setY(0).addScaledVector(flat, reach);
      }
      return toLonLat(p.x, p.z);
    });
    const off = camera.position.clone().sub(controls.target);
    return {
      corners,
      center: toLonLat(controls.target.x, controls.target.z),
      eye: toLonLat(camera.position.x, camera.position.z),
      heading: Math.atan2(-off.x, off.z),   // radians, 0 = looking north
      distance: off.length() * UNIT,        // metres
    };
  }
  function lookAt(lonlat, duration = 1100) {
    const p = fromLonLat(lonlat);
    p.x = THREE.MathUtils.clamp(p.x, box.min.x - 8, box.max.x + 8);
    p.z = THREE.MathUtils.clamp(p.z, box.min.z - 8, box.max.z + 8);
    const off = camera.position.clone().sub(controls.target);
    return flyTo(p.clone().add(off), p, duration, 0);
  }
  /* the on-screen navigation: zoom by a factor of the distance, turn around the point the
     camera looks at (radians; the heading changes by -delta), both eased, both cancelling any
     flight or tour in progress */
  function zoomBy(f, ms = 450) {
    touring = false;
    const off = camera.position.clone().sub(controls.target);
    const d = THREE.MathUtils.clamp(off.length() * f, controls.minDistance, controls.maxDistance);
    return flyTo(controls.target.clone().add(off.setLength(d)), controls.target.clone(), ms, 0);
  }
  function turnBy(delta, ms = 600) {
    touring = false;
    const my = ++camTok;
    flying = true;
    const off0 = camera.position.clone().sub(controls.target);
    return tween(REDUCED ? 0 : ms, (k) => {
      if (my !== camTok) return;
      camera.position.copy(controls.target).add(off0.clone().applyAxisAngle(UP, delta * ease(k)));
      if (k >= 1) flying = false;
    });
  }

  // the overview follows the camera: told when the view really changed, a few times a second
  let viewSig = "", viewAt = 0;
  function notifyView(now) {
    if (!opts.onView || now - viewAt < 90) return;
    const sig = `${camera.position.x.toFixed(2)},${camera.position.y.toFixed(2)},${camera.position.z.toFixed(2)},${controls.target.x.toFixed(2)},${controls.target.z.toFixed(2)}`;
    if (sig === viewSig) return;
    viewSig = sig; viewAt = now;
    opts.onView(footprint());
  }

  /* ---------- tweens + render loop (continuous: the city is alive) ---------- */
  function tween(duration, step) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const tw = { step: (now) => {
        const k = duration ? Math.min(1, (now - t0) / duration) : 1;
        step(k);
        if (k >= 1) { tweens.delete(tw); resolve(); }
      } };
      tweens.add(tw);
    });
  }

  let visible = true;
  let lastT = performance.now();
  let perf = { t: 0, n: 0, slow: 0 };
  let perfDownAt = -1e9;   // the last time the resolution stepped down
  let shadowAt = -1e9;     // the last shadow-map render
  let settled = false;
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; });
  io.observe(container);
  renderer.setAnimationLoop((now) => {
    const dt = Math.min(80, now - lastT);
    lastT = now;
    if (!alive || !visible) return;
    for (const tw of [...tweens]) tw.step(now);
    if (holding) return;   // the presentation is still building behind its title: nothing to draw yet
    if (cycling && !REDUCED) {
      // one full day in ~48 s
      sunAz = (sunAz + dt * 0.0075) % 360;
      sunE = Math.sin(THREE.MathUtils.degToRad(sunAz - 160)) * 52 - 6;
      envClock += dt;
      applyTime(envClock > 900);
      if (envClock > 900) envClock = 0;
    }
    stepDrift(dt);
    stepTour(dt);
    if (!REDUCED) stepAir(dt);
    controls.autoRotate = orbitOn && !touring && !REDUCED;
    controls.update();
    // the hand can wander, the city cannot be lost: the point the camera turns around stays
    // over the city (the camera moves with it, so nothing jumps)
    {
      const tx = THREE.MathUtils.clamp(controls.target.x, box.min.x - 8, box.max.x + 8);
      const tz = THREE.MathUtils.clamp(controls.target.z, box.min.z - 8, box.max.z + 8);
      if (tx !== controls.target.x || tz !== controls.target.z) {
        camera.position.x += tx - controls.target.x; camera.position.z += tz - controls.target.z;
        controls.target.x = tx; controls.target.z = tz;
      }
    }
    time.value = now / 1000;
    if (!REDUCED) stepTraffic(dt);
    if (!REDUCED) for (const c of clouds) { c.position.x += c.userData.v * dt * 0.004; if (c.position.x > 720) c.position.x = -720; }
    // a cloud is sky: seen from above or from inside it, a soft sprite is only a smudge on the lens
    for (const c of clouds) c.material.opacity = 0.9 * (1 - smooth(c.position.y - 30, c.position.y + 4, camera.position.y));

    const camD = camera.position.distanceTo(controls.target);
    camera.near = THREE.MathUtils.clamp(camD * 0.012, 0.08, 12);
    camera.updateProjectionMatrix();
    // aerial perspective: haze builds from a little beyond the subject
    scene.fog.near = Math.max(40, camD * 1.0);
    scene.fog.far = scene.fog.near + 380 + camD * 3;
    sky.position.copy(camera.position);
    stars.position.copy(camera.position);
    glare.position.copy(camera.position).addScaledVector(sunDir, 2300);
    dof.focus = camD;
    dof.strength = tier === 2 ? 1 : 0.6;
    if (sun.castShadow) {
      // the shadow frustum follows what is in view (crisp up close, coarse from far away),
      // snapped to a coarse grid: a turn around a fixed point never re-renders the shadow
      // map — only a real change of view, light or city does
      const half = THREE.MathUtils.clamp(camD * 0.9, 10, 260);
      const hq = Math.pow(1.25, Math.ceil(Math.log(half) / Math.log(1.25)));
      const g = hq * 0.25;
      const fx = Math.round(controls.target.x / g) * g, fz = Math.round(controls.target.z / g) * g;
      let moved = false;
      if (hq !== shadowFr.half || fx !== shadowFr.x || fz !== shadowFr.z) { shadowFr = { half: hq, x: fx, z: fz }; shadowDirty = true; moved = true; }
      // a change in the city (buildings rising as they load, the light moving) re-shades a few
      // times a second, not every frame; a new view re-shades at once
      if (shadowDirty && (moved || now - shadowAt > 180)) {
        shadowAt = now;
        const H = hq * 1.15;   // covers the snap
        Object.assign(sun.shadow.camera, { left: -H, right: H, top: H, bottom: -H });
        sun.shadow.camera.updateProjectionMatrix();
        sun.target.position.set(fx, 0, fz);
        sun.position.copy(sun.target.position).addScaledVector(sun.userData.dir || sunDir, 400);
        renderer.shadowMap.needsUpdate = true;
        shadowDirty = false;
      }
    } else {
      sun.position.copy(controls.target).addScaledVector(sun.userData.dir || sunDir, 400);
      sun.target.position.copy(controls.target);
    }
    composer.render();
    labelRenderer.render(scene, camera);
    declutterLabels();
    notifyView(now);

    // quality governor: slow frames for a while → step down once per window
    // (judged only once the city has finished loading — building it is slow by nature)
    // The resolution follows the device first, a quarter step at a time (invisible: nothing
    // in the picture changes but its sharpness): down at once when frames drop under ~45 fps,
    // back up after a few seconds held at the display's rate (a passing load must not leave
    // the picture soft), never up again soon after a step down, so it cannot see-saw. Only a
    // device still slow at 1× gives up shadows, trees and cars (a visible change) — and the
    // story never does that mid-shot.
    if (!settled || document.hidden || forced !== null) return;
    perf.t += dt; perf.n += 1;
    if (perf.t > 1500) {
      const avg = perf.t / perf.n;
      const pr = renderer.getPixelRatio();
      let fast = avg < 17.5 ? (perf.fast || 0) + 1 : 0;
      let slow = avg > 40 && pr <= 1 ? (perf.slow || 0) + 1 : 0;
      if (avg > 22 && pr > 1) { setPixelRatio(Math.max(1, pr - 0.25)); perfDownAt = now; fast = 0; }
      else if (!strongData && slow >= 3 && tier > 0) { stepDown(); perfDownAt = now; slow = 0; }
      else if (fast >= 4 && pr < Math.min(devicePixelRatio, strongData ? 1.75 : 2) && now - perfDownAt > 30000) { setPixelRatio(pr + 0.25); fast = 0; }
      perf = { t: 0, n: 0, slow, fast };
    }
  });

  function setPixelRatio(pr) {
    renderer.setPixelRatio(pr);
    composer.setPixelRatio(pr);
    resize();
  }
  function stepDown() {   // the resolution is already at its floor when this runs
    tier -= 1;
    if (tier === 1) {
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
      if (cars) cars.mesh.count = Math.min(cars.mesh.count, 1600);
      if (trees) trees.count = Math.min(trees.count, 8000);
    } else {
      sun.castShadow = false;
      renderer.shadowMap.enabled = false;
      bloom.enabled = false;
      dof.enabled = false;
      composer.renderTarget1.samples = composer.renderTarget2.samples = 0;
      if (cars) cars.mesh.count = 0;
      if (trees) trees.count = Math.min(trees.count, 3000);
    }
    shadowDirty = true;
  }

  function resize() {
    const w = container.clientWidth || 1;
    const hgt = container.clientHeight || 1;
    renderer.setSize(w, hgt, false);
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    composer.setSize(w, hgt);
    bloom.setSize(w, hgt);
    dof.setSize(w * renderer.getPixelRatio(), hgt * renderer.getPixelRatio());
    labelRenderer.setSize(w, hgt);
    camera.aspect = w / hgt;
    // a tall screen keeps the city's width in view: the vertical angle opens until the
    // horizontal one is at least ~32° (a landscape screen keeps the cinematic 36°)
    camera.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(16)) / camera.aspect)), 36, 62);
    camera.updateProjectionMatrix();
    applyViewOffset();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  /* ---------- picking (district carpets — cheap, buildings are not tested) ---------- */
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const carpets = [...districts.values()].map((d) => d.carpet);
  let down = null;
  let pickRaf = 0;
  function pick(ev) {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(carpets, false)[0];
    return { id: hit ? hit.object.userData.id : null, point: { x: ev.clientX - r.left, y: ev.clientY - r.top } };
  }
  const onMove = (ev) => {
    cancelAnimationFrame(pickRaf);
    pickRaf = requestAnimationFrame(() => {
      const { id, point } = pick(ev);
      renderer.domElement.style.cursor = id ? "pointer" : "";
      onHover?.(id, point);
    });
  };
  const onDown = (ev) => { down = { x: ev.clientX, y: ev.clientY }; };
  const onUp = (ev) => {
    if (!down) return;
    const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
    down = null;
    if (moved < 5) onClick?.(pick(ev).id);
  };
  const onLeave = () => onHover?.(null, null);
  if (interactive) {
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointerleave", onLeave);
  }

  /* ---------- start: sky first, then the ground, then the city grows ---------- */
  const startTime = opts.time || (theme === "dark" ? "night" : "day");
  sunE = TIMES[startTime].e;
  sunAz = TIMES[startTime].az;
  applyTime();
  camera.position.copy(center).add(new THREE.Vector3(0, radius * 3.2, radius * 0.4));
  controls.target.copy(center);
  // the presentation builds the whole city and compiles every shader before it shows a
  // frame (its title holds the dark meanwhile): the opening flight then never stutters
  /* the story arrives out of the haze: farther out and higher along the opening's line of
     sight, a little round from it, the sky above the city — then one long, level glide in */
  function placeApproach() {
    const v = homeView();
    const off = v.pos.clone().sub(v.target);
    const az = Math.atan2(off.z, off.x) + 0.42;
    const r = Math.hypot(off.x, off.z) * 2.3;
    camera.position.set(v.target.x + Math.cos(az) * r, off.y * 2.1, v.target.z + Math.sin(az) * r);
    controls.target.copy(v.target);
    controls.update();
  }
  let holding = Boolean(opts.preload);
  const ready = loadGround().then(async () => {
    if (!opts.preload || !alive) return;
    await Promise.all([loadBuildings(), loadGreen()]);
    for (const tw of [...tweens]) tw.step(performance.now());   // every building at its full height
    if (opts.intro !== false && !REDUCED) placeApproach();     // compile and shade the first frame as it will be seen
    await warmUp();
    holding = false;
  });
  const introDone = new Promise((resolve) => queueMicrotask(async () => {
    await ready;
    Promise.all([loadBuildings(), loadGreen()]).then(() => setTimeout(() => { settled = true; }, 3000));
    const v = homeView();   // the fly-in lands low over the core: the opening shot under the title
    if (opts.intro === false || REDUCED) {
      camera.position.copy(v.pos);
      controls.target.copy(v.target);
      resolve();
    } else if (strongData) {
      placeApproach();
      flyTo(v.pos, v.target, 4400, 0).then(resolve);
    } else flyTo(v.pos, v.target, 3600).then(resolve);
  }));

  container.__model = { camera, controls, get tier() { return tier; }, setTime, scene, renderer, composer, dof, bloom, sun, get cars() { return cars; }, get trees() { return trees; } }; // console debugging

  return {
    kind: "twin",
    ready,
    introDone,
    setTargets,
    setSelected,
    setHover,
    setLabels,
    reveal,
    overview: () => { const v = overviewView(); return flyTo(v.pos, v.target, 2000); },
    frameAll,
    footprint,
    lookAt,
    zoomBy,
    turnBy,
    setNeutral,
    setAir,
    focus,
    home: () => { if (strongData) return frameAll(2000); const v = homeView(); return flyTo(v.pos, v.target, 1800, 0.1); },   // the reset: the opening view
    orbit: (on) => { orbitOn = on; },
    drift: (rate) => { driftRate = rate || 0; driftFloor = 0; },
    tour,
    setPadding: (p) => { padding = { ...padding, ...p }; applyViewOffset(); },
    refit: () => { const v = strongData ? overviewView() : homeView(); return flyTo(v.pos, v.target, 700); },
    setTime,
    cycle: (on) => { cycling = Boolean(on); },
    timeOfDay: () => (cycling ? "cycle" : sunE < -3 ? "night" : sunE < 15 ? "golden" : "day"),
    resize,
    destroy() {
      alive = false;
      unwatchContext();
      renderer.setAnimationLoop(null);
      io.disconnect();
      ro.disconnect();
      cancelAnimationFrame(pickRaf);
      controls.dispose();
      scene.traverse((o) => {
        o.geometry?.dispose();
        if (o.material) [].concat(o.material).forEach((m) => m.dispose());
      });
      cars?.dayMat.dispose();
      cars?.nightMat.dispose();
      envRT?.dispose();
      pmrem.dispose();
      composer.dispose?.();
      renderer.dispose();
      renderer.domElement.remove();
      labelRenderer.domElement.remove();
    },
  };
}
