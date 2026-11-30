// The 3D scene: sky, sea, peninsula, streets, buildings, vehicles, wind and the things drawn on top.
// Scene data is in metres east (x) and north (y) of the origin; in three.js that is (x, up, -y).

import * as THREE from 'three';
import { OrbitControls } from '../../vendor/three/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from '../../vendor/three/CSS2DRenderer.js';
import { clamp, lerp, smooth, rad, hex, keyed, ramp } from './geo.js';

const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- palette of the place: sand, lime-washed walls, lagoon, Atlantic ----------
const C = {
  sand: '#d2b98b', sandFar: '#c8b083',
  flats: {
    beach: '#ecdcb6', wetland: '#8fae95', reef: '#7fb9b0', water: '#58b9b5', residential: '#d3c2a2',
    industrial: '#b9b3a6', commercial: '#d0bd9d', military: '#c2b594', school: '#dccba6', hospital: '#dccba6',
    cemetery: '#c9bb9a', pitch: '#b9a878', construction: '#c7b48f', plaza: '#ddd0b4', religious: '#dccba6',
    camp: '#cdbb92', farm: '#a9b184', airport: '#cbbc9c', apron: '#a9a69d', parking: '#b4ada0', pier: '#a7a399',
    green: '#86a86b',
  },
  road: { primary: '#5f5e5b', secondary: '#666461', tertiary: '#6e6c68', unclassified: '#85817a', residential: '#8f8a80',
    living_street: '#9a9488', service: '#9d9788', track: '#bda781', unknown: '#b3a283', pedestrian: '#cdbf9f',
    footway: '#cbbb98', path: '#c4b28c', runway: '#55555a', taxiway: '#77767a' },
  roadWidth: { primary: 15, secondary: 11, tertiary: 9.5, unclassified: 7, residential: 6, living_street: 5, service: 4,
    track: 3.4, unknown: 3.4, pedestrian: 4, footway: 2.2, path: 2, runway: 45, taxiway: 20 },
  walls: [
    ['#f1e9da', '#e9dcc4', '#f5efe4', '#e3cbae', '#edd8c6', '#dcc7a8', '#f0e2cf'],   // home
    ['#e9cfa3', '#dbb98b', '#f0dcb9'],                                                  // commerce
    ['#bcc2c4', '#aab3b6', '#c9c6bd'],                                                  // industry
    ['#f6f1e7', '#efe7d7'],                                                             // civic
    ['#fbf8f1'],                                                                        // worship
    ['#cfc0a3', '#c5b596'],                                                             // light structures
  ],
  roofs: [null, null, null, '#c98a5e', '#4d9d83', null],
};

// Sky by sun altitude (degrees). Linear between keys.
const SKY_KEYS = [
  { a: -18, zen: '#040914', hor: '#0b1a2e', sun: '#000000', amb: 0.34, dir: 0.00 },
  { a: -8, zen: '#0b1736', hor: '#3a3558', sun: '#3a2a3a', amb: 0.38, dir: 0.00 },
  { a: -2, zen: '#25407a', hor: '#e58a5c', sun: '#ff8a4a', amb: 0.60, dir: 0.30 },
  { a: 3, zen: '#3a6fb4', hor: '#f3c08d', sun: '#ffb070', amb: 0.70, dir: 1.90 },
  { a: 12, zen: '#3682cf', hor: '#bcdcf0', sun: '#ffe2bd', amb: 0.64, dir: 2.70 },
  { a: 35, zen: '#2c7fd0', hor: '#b4d8f0', sun: '#fff3e0', amb: 0.62, dir: 3.10 },
  { a: 90, zen: '#2a7bcc', hor: '#b0d6f0', sun: '#fff6ea', amb: 0.64, dir: 3.30 },
];
function skyAt(altDeg) {
  const K = SKY_KEYS;
  let i = 1; while (i < K.length - 1 && altDeg > K[i].a) i++;
  const A = K[i - 1], B = K[i], k = clamp((altDeg - A.a) / (B.a - A.a));
  const mix = (p, q) => hex(p).map((v, j) => lerp(v, hex(q)[j], k));
  return { zen: mix(A.zen, B.zen), hor: mix(A.hor, B.hor), sun: mix(A.sun, B.sun), amb: lerp(A.amb, B.amb, k), dir: lerp(A.dir, B.dir, k) };
}

const TONE = '#include <tonemapping_fragment>\n#include <colorspace_fragment>';
const NOISE = /* glsl */`
float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= .5; } return s; }`;

/** Wind every triangle so that it faces up (+y): flat ground lit and shadowed from above. */
function faceUp(pos, idx) {
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ny = (pos[b + 2] - pos[a + 2]) * (pos[c] - pos[a]) - (pos[b] - pos[a]) * (pos[c + 2] - pos[a + 2]);
    if (ny < 0) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  }
}
const upNormals = n => { const a = new Float32Array(n); for (let i = 1; i < n; i += 3) a[i] = 1; return a; };

export const VIEWS = {
  city: { name: 'City', x: 700, y: -1200, dist: 5200, bearing: 208, tilt: 60 },
  centre: { name: 'Centre and port', x: 900, y: -2050, dist: 1750, bearing: 150, tilt: 63 },
  airport: { name: 'Airport', x: 1500, y: 1500, dist: 4300, bearing: 245, tilt: 58 },
  bay: { name: 'Bay shore', x: 2000, y: -500, dist: 2100, bearing: 96, tilt: 79 },
  atlantic: { name: 'Atlantic side', x: -1300, y: -600, dist: 2900, bearing: 285, tilt: 66 },
  peninsula: { name: 'Peninsula', x: -900, y: -2500, dist: 24000, bearing: 196, tilt: 42 },
};

export class World {
  constructor(stage, labelsEl, data) {
    this.data = data;
    this.stage = stage;
    this.layers = { buildings: true, roads: true, traffic: true, wind: true, readings: true, community: false, places: false, labels: true };
    this.exag = 1.5;
    this.env = { night: 0, dust: 0 };
    this.clock = 0;
    this.pad = { left: 0, right: 0, bottom: 0 };   // screen covered by panels, set by the page

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.0;
    stage.appendChild(r.domElement);
    this.css = new CSS2DRenderer({ element: labelsEl });

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xbcdcf0, 0.00003);
    this.camera = new THREE.PerspectiveCamera(36, 1, 20, 190000);
    this.controls = new OrbitControls(this.camera, r.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.08, maxPolarAngle: 84 * rad, minDistance: 220,
      maxDistance: 38000, screenSpacePanning: false, zoomSpeed: 0.9, rotateSpeed: 0.55 });
    this.controls.addEventListener('start', () => { this.tween = null; this.onUserMove?.(); });

    this.hemi = new THREE.HemisphereLight(0xcfe6ff, 0xd8c59f, 0.8);
    this.sun = new THREE.DirectionalLight(0xffffff, 2.5);
    this.sun.castShadow = true;
    const big = Math.min(r.capabilities.maxTextureSize, devicePixelRatio > 1.5 || innerWidth > 1500 ? 4096 : 2048);
    this.sun.shadow.mapSize.set(big, big);
    this.sun.shadow.bias = -0.00007; this.sun.shadow.normalBias = 0.5;
    this.scene.add(this.hemi, this.sun, this.sun.target);
    this.sunDir = new THREE.Vector3(0.3, 0.8, 0.2).normalize();

    this._sky(); this._water(); this._land(); this._flats(); this._roads(); this._buildings();
    this._vehicles(); this._lamps(); this._wind(); this._grid(); this._points(); this._labels();
    this.pins = new Map();
    this.pinGroup = new THREE.Group(); this.scene.add(this.pinGroup);
    this.hi = new THREE.Group(); this.scene.add(this.hi);
    this.ray = new THREE.Raycaster();

    this.setView('peninsula');
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  // ------------------------------------------------------------------ sky
  _sky() {
    const mat = this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
      uniforms: { uZen: { value: new THREE.Color() }, uHor: { value: new THREE.Color() }, uSun: { value: new THREE.Color() },
        uSunDir: { value: new THREE.Vector3() }, uNight: { value: 0 }, uCloud: { value: 0.2 }, uDrift: { value: new THREE.Vector2() },
        uHaze: { value: 0 }, uCloudLit: { value: new THREE.Color() } },
      vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: /* glsl */`
        varying vec3 vDir;
        uniform vec3 uZen, uHor, uSun, uSunDir, uCloudLit; uniform float uNight, uCloud, uHaze; uniform vec2 uDrift;
        ${NOISE}
        void main(){
          vec3 d = normalize(vDir);
          float h = max(d.y, 0.);
          vec3 col = mix(uHor, uZen, pow(h, mix(0.42, 0.75, uHaze)));
          col = mix(col, uHor * 0.82, smoothstep(0., -0.3, d.y));
          float s = max(dot(d, uSunDir), 0.);
          col += uSun * (pow(s, 1400.) * 6. + pow(s, 40.) * 0.25 * (1. - uHaze * .5) + pow(s, 5.) * (0.07 + uHaze * 0.12));
          // stars
          vec3 p = d * 190.; vec3 ip = floor(p);
          float r = fract(sin(dot(ip, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          float star = step(0.9972, r) * smoothstep(0.55, 0.05, length(fract(p) - 0.5));
          col += vec3(0.9, 0.95, 1.) * star * uNight * smoothstep(0.02, 0.25, d.y) * (0.5 + r * 0.5);
          // clouds: a flat deck projected on the dome
          if (d.y > 0.012) {
            vec2 uv = d.xz / (d.y + 0.12) * 1.25 + uDrift;
            float n = fbm(uv * 1.7);
            float cover = smoothstep(1.02 - uCloud * 0.86, 1.24 - uCloud * 0.86, n + 0.33);
            float body = fbm(uv * 4.3 + 9.);
            vec3 cc = mix(uCloudLit * 0.62, uCloudLit, body);
            col = mix(col, cc, cover * smoothstep(0.012, 0.075, d.y) * 0.92);
          }
          gl_FragColor = vec4(col, 1.);
          ${TONE}
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(150000, 48, 24), mat);
    this.sky.renderOrder = -10; this.sky.frustumCulled = false;
    this.scene.add(this.sky);
  }

  // ------------------------------------------------------------------ sea
  _water() {
    const shore = new THREE.TextureLoader().load('data/shore.png');
    shore.colorSpace = THREE.NoColorSpace; shore.minFilter = shore.magFilter = THREE.LinearFilter; shore.generateMipmaps = false;
    const mat = this.waterMat = new THREE.ShaderMaterial({
      depthWrite: false, depthTest: false, fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        uTime: { value: 0 }, uShore: { value: null }, uHalf: { value: this.data.meta.shore.half },
        uSunDir: { value: new THREE.Vector3() }, uSun: { value: new THREE.Color() }, uSky: { value: new THREE.Color() },
        uZen: { value: new THREE.Color() }, uLight: { value: 1 }, uWave: { value: 0.5 }, uWaveDir: { value: new THREE.Vector2(0, 1) },
        uTide: { value: 0 } }]),
      vertexShader: /* glsl */`
        varying vec3 vW;
        #include <fog_pars_vertex>
        void main(){ vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vW;
        uniform sampler2D uShore; uniform float uHalf, uTime, uLight, uWave, uTide;
        uniform vec3 uSunDir, uSun, uSky, uZen; uniform vec2 uWaveDir;
        #include <fog_pars_fragment>
        ${NOISE}
        float waves(vec2 p, float t){
          return vnoise(p * 0.021 + uWaveDir * t * 0.30) * 0.6 + vnoise(p * 0.057 - uWaveDir.yx * t * 0.22 + 3.) * 0.3 + vnoise(p * 0.19 + t * 0.4) * 0.1;
        }
        void main(){
          vec2 uv = vec2(vW.x / (2. * uHalf) + .5, .5 - vW.z / (2. * uHalf));
          vec2 edge = smoothstep(vec2(0.), vec2(0.03), uv) * smoothstep(vec2(0.), vec2(0.03), 1. - uv);
          float inside = edge.x * edge.y;
          vec4 s = texture2D(uShore, clamp(uv, 0., 1.));
          float dist = mix(1., s.r, inside);            // 0 at the shore, 1 from 1500 m out
          float open = mix(1., s.g, inside);            // 1 on the Atlantic side, 0 in the bay
          float depth = pow(dist, mix(0.38, 0.62, open)) * mix(0.72, 1., open);
          vec3 shallow = vec3(0.30, 0.78, 0.72), mid = vec3(0.10, 0.52, 0.62), deep = vec3(0.035, 0.21, 0.36);
          vec3 base = mix(shallow, mid, smoothstep(0., 0.42, depth));
          base = mix(base, deep, smoothstep(0.32, 1., depth));
          base = mix(base, vec3(0.80, 0.73, 0.55), smoothstep(0.035, 0., dist) * 0.55);   // sand showing through at the edge
          float cam = distance(cameraPosition, vW);
          float amp = (0.25 + uWave * 0.55) * mix(0.35, 1., open) / (1. + cam / 9000.);
          float e = 6.;
          float h0 = waves(vW.xz, uTime), hx = waves(vW.xz + vec2(e, 0.), uTime), hz = waves(vW.xz + vec2(0., e), uTime);
          vec3 n = normalize(vec3((h0 - hx) * amp * 9., 1., (h0 - hz) * amp * 9.));
          vec3 V = normalize(cameraPosition - vW);
          float fres = 0.03 + 0.97 * pow(1. - max(dot(n, V), 0.), 5.);
          vec3 refl = mix(uSky, uZen, clamp(reflect(-V, n).y, 0., 1.));
          vec3 col = base * (0.06 + 0.94 * uLight);
          col = mix(col, refl, fres * 0.75);
          float spec = pow(max(dot(reflect(-uSunDir, n), V), 0.), 180.);
          col += uSun * spec * 1.6 * step(0.0, uSunDir.y);
          // surf: lines of foam running in to the shore, stronger on the Atlantic side
          float m = dist * 1500.;
          float run = sin(m * 0.085 - uTime * 0.9 + vnoise(vW.xz * 0.02) * 5.);
          float foam = smoothstep(0.55, 0.95, run) * smoothstep(150. * (0.25 + uWave), 8., m) * mix(0.25, 1., open);
          foam += smoothstep(10., 0., m) * 0.5;
          col = mix(col, vec3(0.96, 0.97, 0.95) * (0.12 + 0.88 * uLight), clamp(foam, 0., 1.) * 0.85 * inside);
          gl_FragColor = vec4(col, 1.);
          #include <fog_fragment>
          ${TONE}
        }`,
    });
    mat.uniforms.uShore.value = shore;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(360000, 360000).rotateX(-Math.PI / 2), mat);
    m.position.y = -0.5; m.renderOrder = -5; m.frustumCulled = false;
    this.scene.add(m);
  }

  // ------------------------------------------------------------------ ground
  _triangulate(rings) {
    const toV = r => { const a = []; for (let i = 0; i < r.length; i += 2) a.push(new THREE.Vector2(r[i], r[i + 1])); return a; };
    const contour = toV(rings[0]), holes = rings.slice(1).map(toV);
    const all = contour.concat(...holes);
    return { pts: all, tris: THREE.ShapeUtils.triangulateShape(contour, holes) };
  }

  _groundMesh(polys, colorOf, order, y = 0) {
    const pos = [], col = [], idx = [];
    polys.forEach((poly, pi) => {
      const { pts, tris } = this._triangulate(poly.p || poly);
      const base = pos.length / 3, c = colorOf(poly, pi);
      for (const p of pts) { pos.push(p.x, y, -p.y); col.push(c[0], c[1], c[2]); }
      for (const t of tris) idx.push(base + t[0], base + t[1], base + t[2]);
    });
    faceUp(pos, idx);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(upNormals(pos.length), 3));
    g.setIndex(idx);
    const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, depthWrite: false, depthTest: false }));
    mesh.renderOrder = order; mesh.receiveShadow = true; mesh.frustumCulled = false;
    this.scene.add(mesh);
    return mesh;
  }

  _land() {
    const near = hex(C.sand), far = hex(C.sandFar);
    this.land = this._groundMesh(this.data.land, (p, i) => (i < 3 ? near : far), -4);
    // A little grain so the sand is not a flat fill.
    const cv = document.createElement('canvas'); cv.width = cv.height = 256;
    const cx = cv.getContext('2d'), img = cx.createImageData(256, 256);
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 256 * 256; i++) { const v = 232 + rnd() * 23; img.data.set([v, v, v, 255], i * 4); }
    cx.putImageData(img, 0, 0); cx.filter = 'blur(1.2px)'; cx.drawImage(cv, 0, 0);
    const tex = new THREE.CanvasTexture(cv); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const pos = this.land.geometry.attributes.position, uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) { uv[2 * i] = pos.getX(i) / 140; uv[2 * i + 1] = pos.getZ(i) / 140; }
    this.land.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.land.material.map = tex;
  }

  _flats() {
    const order = ['residential', 'airport', 'military', 'industrial', 'commercial', 'construction', 'camp', 'farm', 'cemetery', 'school',
      'hospital', 'religious', 'beach', 'wetland', 'reef', 'pitch', 'plaza', 'green', 'parking', 'apron', 'pier', 'water'];
    const flats = [...this.data.flats].sort((a, b) => order.indexOf(a.k) - order.indexOf(b.k));
    this.flatsMesh = this._groundMesh(flats, f => hex(C.flats[f.k] || C.sand), -3);
  }

  // Ribbon for one polyline (flat array of x,y) into pos/col/idx arrays. Returns [firstVertex, count].
  _ribbon(p, width, color, out, y = 0) {
    const n = p.length / 2, first = out.pos.length / 3, w = width / 2;
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
      let dx = p[2 * i1] - p[2 * i0], dy = p[2 * i1 + 1] - p[2 * i0 + 1];
      const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
      const x = p[2 * i], yy = p[2 * i + 1];
      out.pos.push(x - dy * w, y, -(yy + dx * w), x + dy * w, y, -(yy - dx * w));
      out.col.push(color[0], color[1], color[2], color[0], color[1], color[2]);
      if (i < n - 1) { const b = first + 2 * i; out.idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
    }
    return [first, 2 * n];
  }

  _roads() {
    const R = this.data.roads, out = { pos: [], col: [], idx: [] };
    for (const a of this.data.air) this._ribbon(a.p, C.roadWidth[a.k], hex(C.road[a.k]), out);
    const rank = c => R.classes.length - c;      // minor streets first, main roads on top
    const order = R.edges.map((e, i) => i).sort((a, b) => rank(R.edges[a].c) - rank(R.edges[b].c));
    this.edgeRange = new Array(R.edges.length);
    this.edgeBase = new Array(R.edges.length);
    for (const i of order) {
      const e = R.edges[i], cls = R.classes[e.c], c = hex(C.road[cls]);
      this.edgeRange[i] = this._ribbon(e.p, C.roadWidth[cls], c, out);
      this.edgeBase[i] = c;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(out.pos, 3));
    const col = new THREE.Float32BufferAttribute(out.col, 3); col.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('color', col);
    faceUp(out.pos, out.idx);
    g.setAttribute('normal', new THREE.Float32BufferAttribute(upNormals(out.pos.length), 3));
    g.setIndex(out.idx);
    this.roadMesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, depthWrite: false, depthTest: false }));
    this.roadMesh.renderOrder = -2; this.roadMesh.receiveShadow = true; this.roadMesh.frustumCulled = false;
    this.scene.add(this.roadMesh);
    this.loadRamp = keyed([[0, '#8f8a80'], [3, '#3fd0bb'], [12, '#f1c740'], [28, '#f28b3b'], [55, '#e5523f']]);
  }

  /** Colour drivable streets by simulated load (vehicles per km), or back to asphalt. */
  paintTraffic(traffic) {
    const col = this.roadMesh.geometry.attributes.color, on = this.layers.traffic && this.layers.roads;
    for (const E of traffic.edges) {
      const [first, n] = this.edgeRange[E.idx], base = this.edgeBase[E.idx];
      const k = on ? clamp(E.load / 2.5) : 0, c = on ? this.loadRamp(E.load) : base;
      const r = lerp(base[0], c[0], k), g = lerp(base[1], c[1], k), b = lerp(base[2], c[2], k);
      for (let i = first; i < first + n; i++) col.setXYZ(i, r, g, b);
    }
    col.needsUpdate = true;
  }

  // ------------------------------------------------------------------ buildings
  _buildings() {
    const items = this.data.buildings.items, pos = [], nor = [], col = [], seed = [], idx = [];
    this.bTri = new Uint32Array(items.length + 1);
    let rs = 11; const rnd = () => (rs = (rs * 48271) % 2147483647) / 2147483647;
    items.forEach((b, bi) => {
      this.bTri[bi] = idx.length / 3;
      let p = b.p; const n = p.length / 2;
      let area = 0; for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += p[2 * i] * p[2 * j + 1] - p[2 * j] * p[2 * i + 1]; }
      if (area < 0) { const q = []; for (let i = n - 1; i >= 0; i--) q.push(p[2 * i], p[2 * i + 1]); p = q; }   // counter-clockwise
      const pal = C.walls[b.t], wall = hex(pal[Math.floor(rnd() * pal.length)]);
      const shade = 0.94 + rnd() * 0.08, sd = rnd();
      const roof = C.roofs[b.t] ? hex(C.roofs[b.t]) : wall.map((v, i) => v * [0.86, 0.84, 0.80][i]);
      const h = b.h;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, x0 = p[2 * i], y0 = p[2 * i + 1], x1 = p[2 * j], y1 = p[2 * j + 1];
        const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1, nx = dy / l, nz = dx / l;   // outward for CCW, in three coords
        const base = pos.length / 3;
        pos.push(x0, 0, -y0, x1, 0, -y1, x1, h, -y1, x0, h, -y0);
        for (let k = 0; k < 4; k++) { nor.push(nx, 0, nz); col.push(wall[0] * shade, wall[1] * shade, wall[2] * shade); seed.push(sd); }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
      const contour = []; for (let i = 0; i < n; i++) contour.push(new THREE.Vector2(p[2 * i], p[2 * i + 1]));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []), base = pos.length / 3, roofIdx = [];
      for (const v of contour) { pos.push(v.x, h, -v.y); nor.push(0, 1, 0); col.push(roof[0], roof[1], roof[2]); seed.push(sd); }
      for (const t of tris) roofIdx.push(base + t[0], base + t[1], base + t[2]);
      faceUp(pos, roofIdx); for (const v of roofIdx) idx.push(v);
    });
    this.bTri[items.length] = idx.length / 3;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
    g.setIndex(idx);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const U = this.bUniforms = { uNight: { value: 0 }, uLit: { value: 0.3 }, uExag: { value: this.exag } };
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aSeed; varying vec3 vWPos; varying vec3 vON; varying float vSeed;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.)).xyz; vON = normal; vSeed = aSeed;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uNight, uLit, uExag; varying vec3 vWPos; varying vec3 vON; varying float vSeed;')
        .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
          float wallF = 1. - step(0.5, abs(vON.y));
          vec2 wuv = vec2(dot(vWPos.xz, vec2(-vON.z, vON.x)) / 3.4, vWPos.y / (3.2 * uExag));
          vec2 wc = floor(wuv), wf = fract(wuv);
          float win = wallF * step(0.26, wf.x) * step(wf.x, 0.74) * step(0.36, wf.y) * step(wf.y, 0.80);
          float wr = fract(sin(dot(wc + vSeed * 31., vec2(12.9898, 78.233))) * 43758.5453);
          float wfade = 1. - smoothstep(700., 2400., distance(cameraPosition, vWPos));
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.5 + vec3(0.04, 0.08, 0.11), win * wfade * 0.9);
          diffuseColor.rgb *= mix(1., 0.93 + 0.07 * step(0.5, fract(wuv.y * 0.5)), wallF * wfade * 0.0);`)
        .replace('#include <emissivemap_fragment>', /* glsl */`#include <emissivemap_fragment>
          float lit = mix(uLit * 0.22 * wallF, win * step(wr, uLit), wfade);
          totalEmissiveRadiance += vec3(1., 0.76, 0.42) * lit * uNight * 1.1;`);
    };
    this.buildings = new THREE.Mesh(g, mat);
    this.buildings.castShadow = this.buildings.receiveShadow = true;
    this.buildings.scale.y = this.exag; this.buildings.frustumCulled = false;
    this.scene.add(this.buildings);
  }

  setExag(v) {
    this.exag = v; this.buildings.scale.y = v; this.bUniforms.uExag.value = v;
    if (this.selected) this.highlight(this.selected);
  }

  // ------------------------------------------------------------------ vehicles and lamps
  _vehicles() {
    const MAX = 1600;
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    this.cars = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial(), MAX);
    this.cars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.cars.setColorAt(0, new THREE.Color(1, 1, 1));
    this.cars.count = 0; this.cars.castShadow = true; this.cars.frustumCulled = false;
    this.scene.add(this.cars);
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.headlights = new THREE.Points(pg, new THREE.PointsMaterial({ color: 0xfff1c8, size: 3, sizeAttenuation: false, transparent: true,
      opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
    this.headlights.frustumCulled = false; this.headlights.geometry.setDrawRange(0, 0);
    this.scene.add(this.headlights);
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._s = new THREE.Vector3(); this._p = new THREE.Vector3();
    this._c = new THREE.Color(); this._up = new THREE.Vector3(0, 1, 0);
    // length, height, width in metres
    this.vSize = [[4.4, 1.5, 1.9], [4.4, 1.55, 1.9], [10.5, 3.0, 2.5], [2.1, 1.2, 0.8]];
    this.vPaint = [['#f4f2ec', '#c9ccd0', '#3a3d42', '#8a1f24', '#2c4a7a', '#d9c7a0', '#6f7377'], ['#f6f6f2', '#f6f6f2', '#e9eef0'], ['#f0f0ea', '#2f7f8f'], ['#2b2b2e', '#7a2a25', '#e6e2d8']]
      .map(a => a.map(hex));
  }

  updateVehicles(traffic) {
    const V = traffic.vehicles, show = this.layers.traffic, n = show ? Math.min(V.length, 1600) : 0;
    const dist = this.camera.position.distanceTo(this.controls.target);
    const k = clamp(dist / 1300, 1.25, 3.2);                    // drawn larger than life from far away, so they stay visible
    const hp = this.headlights.geometry.attributes.position;
    for (let i = 0; i < n; i++) {
      const c = V[i], sz = this.vSize[c.type];
      this._q.setFromAxisAngle(this._up, Math.atan2(c.hy, c.hx));
      this._p.set(c.x, 0.05, -c.y);
      this._s.set(sz[0] * k, sz[1] * k * 0.9, sz[2] * k);
      this._m.compose(this._p, this._q, this._s);
      this.cars.setMatrixAt(i, this._m);
      const pal = this.vPaint[c.type], col = pal[Math.floor(c.tone * pal.length) % pal.length];
      this.cars.setColorAt(i, this._c.setRGB(col[0], col[1], col[2]));
      hp.setXYZ(i, c.x + c.hx * sz[0] * k * 0.5, sz[1] * k * 0.5, -(c.y + c.hy * sz[0] * k * 0.5));
    }
    this.cars.count = n;
    this.cars.instanceMatrix.needsUpdate = true;
    if (this.cars.instanceColor) this.cars.instanceColor.needsUpdate = true;
    hp.needsUpdate = true;
    this.headlights.geometry.setDrawRange(0, n);
    this.headlights.material.opacity = this.env.night * 0.95;
    this.headlights.material.size = clamp(4200 / dist, 1.6, 5) * this.renderer.getPixelRatio();
  }

  _lamps() {   // street lighting along the main streets: decoration for the night view, not data
    const R = this.data.roads, pts = [];
    for (const e of R.edges) {
      const cls = R.classes[e.c];
      const every = cls === 'primary' ? 38 : cls === 'tertiary' || cls === 'secondary' ? 46 : cls === 'residential' ? 95 : 0;
      if (!every) continue;
      let acc = (e.a * 13) % every; const p = e.p;
      for (let i = 2; i < p.length; i += 2) {
        const dx = p[i] - p[i - 2], dy = p[i + 1] - p[i - 1], l = Math.hypot(dx, dy);
        for (let d = every - acc; d < l; d += every) pts.push(p[i - 2] + dx * d / l, 7, -(p[i - 1] + dy * d / l));
        acc = (acc + l) % every;
      }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.lamps = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffc27a, size: 2.4, sizeAttenuation: false, transparent: true, opacity: 0,
      depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
    this.lamps.frustumCulled = false; this.lamps.visible = false;
    this.scene.add(this.lamps);
  }

  // ------------------------------------------------------------------ wind
  _wind() {
    const N = this.windN = 520;
    this.windP = new Float32Array(N * 4);       // x, y, z, life
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 6), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(N * 6), 3).setUsage(THREE.DynamicDrawUsage));
    this.wind = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, fog: false }));
    this.wind.frustumCulled = false;
    this.scene.add(this.wind);
    for (let i = 0; i < N; i++) this.windP[4 * i + 3] = -1;
    this.windVec = new THREE.Vector2(0, 0); this.windKmh = 0;
  }

  _stepWind(dt) {
    const on = this.layers.wind && this.windKmh > 0.5 && !REDUCED;
    this.wind.visible = on;
    if (!on) return;
    const N = this.windN, P = this.windP, pos = this.wind.geometry.attributes.position, col = this.wind.geometry.attributes.color;
    const T = this.controls.target, dist = this.camera.position.distanceTo(T);
    const R = dist * 0.75, speed = this.windKmh / 3.6 * clamp(dist / 180, 3, 60);     // sped up with distance so the flow reads at any zoom
    const vx = this.windVec.x * speed, vz = this.windVec.y * speed, len = speed * 0.32;
    const dust = this.env.dust, tint = [lerp(1, 0.93, dust), lerp(1, 0.78, dust), lerp(1, 0.52, dust)];
    const bright = lerp(0.9, 0.22, this.env.night);
    for (let i = 0; i < N; i++) {
      let life = P[4 * i + 3];
      const dx = P[4 * i] - T.x, dz = P[4 * i + 2] - T.z;
      if (life <= 0 || dx * dx + dz * dz > R * R * 1.3) {
        const a = Math.random() * 6.283, r = Math.sqrt(Math.random()) * R;
        P[4 * i] = T.x + Math.cos(a) * r; P[4 * i + 2] = T.z + Math.sin(a) * r;
        P[4 * i + 1] = (12 + Math.random() * 70) * clamp(dist / 2500, 0.5, 6);
        life = P[4 * i + 3] = 1.5 + Math.random() * 2.5;
      }
      P[4 * i] += vx * dt; P[4 * i + 2] += vz * dt; P[4 * i + 3] = life - dt;
      const x = P[4 * i], y = P[4 * i + 1], z = P[4 * i + 2], f = clamp(Math.min(life, 4 - life) * 1.2) * bright;
      pos.setXYZ(2 * i, x, y, z); pos.setXYZ(2 * i + 1, x - this.windVec.x * len, y, z - this.windVec.y * len);
      col.setXYZ(2 * i, tint[0] * f, tint[1] * f, tint[2] * f); col.setXYZ(2 * i + 1, 0, 0, 0);
    }
    pos.needsUpdate = col.needsUpdate = true;
    this.wind.material.blending = THREE.AdditiveBlending;
    this.wind.material.opacity = lerp(0.3, 0.5, dust);
  }

  // ------------------------------------------------------------------ community grid, places
  _grid() {
    const cells = this.data.grid, g = this.data.meta.grid_m;
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    this.grid = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ transparent: true, opacity: 0.8, depthWrite: false }), cells.length);
    this.grid.setColorAt(0, new THREE.Color());
    this.grid.visible = false; this.grid.frustumCulled = false; this.grid.renderOrder = 5;
    this.scene.add(this.grid);
    this.gridG = g;
  }

  /** Draw the indicator grid: `value(cell)` in [0,1] for colour, `height(cell)` in metres. */
  paintGrid(colorOf, heightOf) {
    const cells = this.data.grid, g = this.gridG;
    cells.forEach((c, i) => {
      const h = Math.max(1.5, heightOf(c));
      this._m.compose(this._p.set(c.x + g / 2, 0.4, -(c.y + g / 2)), this._q.identity(), this._s.set(g - 14, h, g - 14));
      this.grid.setMatrixAt(i, this._m);
      const col = colorOf(c); this.grid.setColorAt(i, this._c.setRGB(col[0], col[1], col[2]));
    });
    this.grid.instanceMatrix.needsUpdate = true; this.grid.instanceColor.needsUpdate = true;
    this.gridHeight = heightOf;
  }

  _points() {
    const disc = document.createElement('canvas'); disc.width = disc.height = 64;
    const cx = disc.getContext('2d');
    cx.beginPath(); cx.arc(32, 32, 26, 0, 7); cx.fillStyle = '#fff'; cx.fill(); cx.lineWidth = 7; cx.strokeStyle = 'rgba(7,29,38,.9)'; cx.stroke();
    const tex = new THREE.CanvasTexture(disc); tex.colorSpace = THREE.SRGBColorSpace;
    const make = (list, colorOf, size) => {
      const pos = [], col = [];
      for (const p of list) { pos.push(p.x, 14, -p.y); const c = colorOf(p); col.push(c[0], c[1], c[2]); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      const m = new THREE.Points(g, new THREE.PointsMaterial({ map: tex, size, sizeAttenuation: false, vertexColors: true, transparent: true,
        alphaTest: 0.3, depthTest: false, fog: false }));
      m.renderOrder = 20; m.visible = false; m.frustumCulled = false; this.scene.add(m);
      return m;
    };
    const px = this.renderer.getPixelRatio();
    this.placeList = this.data.places;
    this.places = make(this.placeList, () => hex('#f3ecdc'), 7 * px);
    const FC = { school: '#f1c740', health: '#ef6a4e', green: '#7fcf7a', worship: '#b9a5f0' };
    this.facList = Object.entries(this.data.facilities).flatMap(([k, v]) => v.map(f => ({ ...f, kind: k })));
    this.facilities = make(this.facList, f => hex(FC[f.kind]), 11 * px);
    this.facColors = FC;
  }

  _labels() {
    this.labelObjs = [];
    for (const l of this.data.labels) {
      const d = document.createElement('div');
      d.className = 'lbl lbl-' + l.k; d.textContent = l.n.replace(/\s+[\u0600-\u06FF].*$/, '').replace(/ - Dakhla$/, '');
      const o = new CSS2DObject(d); o.position.set(l.x, l.k === 'district' || l.k === 'sea' ? 2 : 40, -l.y);
      o.userData = l; this.scene.add(o); this.labelObjs.push(o);
    }
  }

  /** Names that would overlap an earlier (more important) name are dropped until there is room. */
  _declutter() {
    const placed = [], v = new THREE.Vector3(), w = this.stage.clientWidth, h = this.stage.clientHeight;
    for (const o of this.labelObjs) {
      const d = o.element;
      if (!o.userData.w) o.userData.w = d.offsetWidth || d.textContent.length * 6.5;
      v.copy(o.position).project(this.camera);
      const x = (v.x * 0.5 + 0.5) * w, y = (-v.y * 0.5 + 0.5) * h, bw = o.userData.w / 2 + 6;
      const hit = v.z < 1 && placed.some(p => Math.abs(p.x - x) < p.bw + bw && Math.abs(p.y - y) < 17);
      o.userData.hidden = hit;
      if (!hit && v.z < 1) placed.push({ x, y, bw });
    }
  }

  // ------------------------------------------------------------------ pins (readings)
  addPin(id, x, y, kind, height = 150) {
    const colors = { model: '#7fc4ea', sim: '#eaa63f', sea: '#3fd0bb', own: '#f3ecdc' };
    const c = new THREE.Color(colors[kind] || '#f3ecdc');
    const grp = new THREE.Group();
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 1, 6).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ color: c, fog: false }));
    const head = new THREE.Mesh(new THREE.SphereGeometry(11, 16, 12), new THREE.MeshBasicMaterial({ color: c, fog: false }));
    stem.scale.y = height; head.position.y = height;
    const div = document.createElement('button');
    div.type = 'button'; div.className = 'pin pin-' + kind; div.dataset.pin = id;
    const lab = new CSS2DObject(div); lab.position.y = height; lab.center.set(0.5, 1.25);
    grp.add(stem, head, lab); grp.position.set(x, 0, -y);
    grp.userData = { id, kind, x, y, height, head, stem, lab };
    this.pinGroup.add(grp); this.pins.set(id, grp);
    return div;
  }

  // ------------------------------------------------------------------ environment
  /** env: { sunAlt, sunAz (rad), cloud 0-1, windKmh, windDir (deg from), dust 0-1, visibility (m), wave (m), waveDir, lit 0-1 } */
  setEnv(e) {
    const altDeg = e.sunAlt / rad, s = skyAt(altDeg), dust = clamp(e.dust);
    const night = this.env.night = 1 - smooth(altDeg, -9, 4);
    this.env.dust = dust;
    const hazeCol = hex(altDeg > 0 ? '#dcc9a6' : '#3b3a44');
    const zen = s.zen.map((v, i) => lerp(v, hazeCol[i], dust * 0.4)), hor = s.hor.map((v, i) => lerp(v, hazeCol[i], dust * 0.72));
    const cloud = clamp(e.cloud);
    // Sun direction: azimuth clockwise from north -> (east, up, -north)
    this.sunDir.set(Math.sin(e.sunAz) * Math.cos(e.sunAlt), Math.sin(e.sunAlt), -Math.cos(e.sunAz) * Math.cos(e.sunAlt));
    const U = this.skyMat.uniforms;
    U.uZen.value.setRGB(...zen); U.uHor.value.setRGB(...hor); U.uSun.value.setRGB(...s.sun).multiplyScalar(1 - dust * 0.35);
    U.uSunDir.value.copy(this.sunDir); U.uNight.value = night * (1 - cloud * 0.8) * (1 - dust * 0.7);
    U.uCloud.value = cloud; U.uHaze.value = dust;
    U.uCloudLit.value.setRGB(...s.sun).lerp(new THREE.Color(...hor), 0.45).multiplyScalar(lerp(1.05, 0.16, night));
    // Lights. Dust and cloud take light out of the direct beam and put some back as sky light.
    const direct = s.dir * (1 - cloud * 0.55) * (1 - dust * 0.28);
    const moon = night * 0.42;
    const low = e.sunAlt < 2 * rad;
    const L = low ? new THREE.Vector3(-0.35, 0.8, 0.45).normalize() : this.sunDir;
    this.lightDir = L;
    this.sun.color.setRGB(...(low ? [0.62, 0.72, 1] : s.sun));
    this.sun.intensity = low ? moon + direct * 0.3 : direct;
    this.sun.castShadow = !this.noShadows && !low && direct > 0.25;
    this.hemi.intensity = s.amb * (1 + cloud * 0.15) + dust * 0.12;
    this.hemi.color.setRGB(...zen).lerp(new THREE.Color(...hor), 0.5);
    this.hemi.groundColor.set(C.sand).multiplyScalar(lerp(0.9, 0.3, night));
    if (night > 0.5) this.hemi.color.lerp(new THREE.Color(0.42, 0.52, 0.78), (night - 0.5) * 1.4);
    // Haze. The model visibility is shortened by dust, and floored so the city stays readable:
    // it is an impression of the air, not a measurement of visual range.
    const vis = clamp((e.visibility || 30000) / (1 + dust * 2), 11000, 70000);
    this.fogDensity = 0.8 / vis;
    this.scene.fog.color.setRGB(...hor);
    this.renderer.toneMappingExposure = lerp(0.92, 1.3, night);
    // Sea
    const W = this.waterMat.uniforms;
    W.uSunDir.value.copy(this.sunDir); W.uSun.value.setRGB(...s.sun).multiplyScalar(direct / 2.6);
    W.uSky.value.setRGB(...hor); W.uZen.value.setRGB(...zen);
    W.uLight.value = clamp(direct * 0.3 * clamp(this.sunDir.y * 2.6 + 0.2, 0.2, 1) + lerp(0.34, 0.07, night));
    W.uWave.value = clamp((e.wave ?? 1) / 2.5);
    const wd = ((e.waveDir ?? 340) + 180) * rad; W.uWaveDir.value.set(Math.sin(wd), -Math.cos(wd));
    // Wind (direction is where it comes from)
    this.windKmh = e.windKmh || 0;
    const to = ((e.windDir || 0) + 180) * rad; this.windVec.set(Math.sin(to), -Math.cos(to));
    U.uDrift.value.x += 0; this._drift = this.windVec.clone().multiplyScalar(this.windKmh / 9000);
    // Night dressing
    this.bUniforms.uNight.value = night; this.bUniforms.uLit.value = e.lit ?? 0.3;
    this.lamps.visible = night > 0.02 && this.layers.roads; this.lamps.material.opacity = night * 0.9;
  }

  // ------------------------------------------------------------------ layers
  setLayer(name, on) {
    this.layers[name] = on;
    const L = this.layers;
    this.buildings.visible = L.buildings;
    this.roadMesh.visible = L.roads;
    this.cars.visible = this.headlights.visible = L.traffic;
    this.grid.visible = this.facilities.visible = L.community;
    this.places.visible = L.places;
    this.pinGroup.visible = L.readings;
  }

  // ------------------------------------------------------------------ camera
  _pose(v) {
    const b = v.bearing * rad, t = v.tilt * rad;
    const target = new THREE.Vector3(v.x, 0, -v.y);
    const pos = new THREE.Vector3(v.x + Math.sin(b) * Math.sin(t) * v.dist, Math.cos(t) * v.dist, -v.y - Math.cos(b) * Math.sin(t) * v.dist);
    return { target, pos };
  }

  setView(name) {
    const { target, pos } = this._pose(VIEWS[name]);
    this.controls.target.copy(target); this.camera.position.copy(pos); this.controls.update();
  }

  /** Glide to a view (or any {x, y, dist, bearing, tilt}). */
  flyTo(view, ms = 2600) {
    const v = typeof view === 'string' ? VIEWS[view] : view;
    if (REDUCED) ms = 0;
    const T0 = this.controls.target.clone(), off = this.camera.position.clone().sub(T0);
    const s0 = new THREE.Spherical().setFromVector3(off);
    const to = this._pose(v), s1 = new THREE.Spherical().setFromVector3(to.pos.clone().sub(to.target));
    let dTheta = s1.theta - s0.theta; dTheta = ((dTheta + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    if (!ms) { this.controls.target.copy(to.target); this.camera.position.copy(to.pos); this.controls.update(); return; }
    this.tween = { t: 0, ms, T0, T1: to.target, s0, s1, dTheta };
  }

  _stepTween(dt) {
    const w = this.tween; if (!w) return;
    w.t = Math.min(1, w.t + dt * 1000 / w.ms);
    const k = w.t < 0.5 ? 4 * w.t ** 3 : 1 - (-2 * w.t + 2) ** 3 / 2;
    const T = w.T0.clone().lerp(w.T1, k);
    // Rise a little in the middle of long moves so the camera does not skim the roofs.
    const r = Math.exp(lerp(Math.log(w.s0.radius), Math.log(w.s1.radius), k)) * (1 + 0.25 * Math.sin(Math.PI * k) * clamp(w.T0.distanceTo(w.T1) / 6000));
    const s = new THREE.Spherical(r, lerp(w.s0.phi, w.s1.phi, k), w.s0.theta + w.dTheta * k);
    this.controls.target.copy(T); this.camera.position.setFromSpherical(s).add(T);
    if (w.t >= 1) this.tween = null;
  }

  // ------------------------------------------------------------------ picking and highlight
  pick(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const dist = this.camera.position.distanceTo(this.controls.target);
    // Points first: they are drawn on top.
    const near = (mesh, list) => {
      if (!mesh.visible) return null;
      const pos = mesh.geometry.attributes.position, v = new THREE.Vector3(); let best = null, bd = 14 * 14;
      for (let i = 0; i < list.length; i++) {
        v.fromBufferAttribute(pos, i).project(this.camera);
        if (v.z > 1) continue;
        const dx = (v.x - ndc.x) * rect.width / 2, dy = (v.y - ndc.y) * rect.height / 2, d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = i; }
      }
      return best;
    };
    let i = near(this.facilities, this.facList); if (i != null) return { type: 'facility', item: this.facList[i] };
    i = near(this.places, this.placeList); if (i != null) return { type: 'place', item: this.placeList[i] };
    const hits = [];
    if (this.layers.buildings) { const h = this.ray.intersectObject(this.buildings, false)[0]; if (h) hits.push({ d: h.distance, type: 'building', face: h.faceIndex }); }
    if (this.grid.visible) { const h = this.ray.intersectObject(this.grid, false)[0]; if (h) hits.push({ d: h.distance, type: 'cell', index: h.instanceId }); }
    hits.sort((a, b) => a.d - b.d);
    if (hits[0]?.type === 'building') {
      let lo = 0, hi = this.bTri.length - 1; const f = hits[0].face;
      while (lo < hi - 1) { const m = (lo + hi) >> 1; if (this.bTri[m] <= f) lo = m; else hi = m; }
      return { type: 'building', index: lo, item: this.data.buildings.items[lo] };
    }
    if (hits[0]?.type === 'cell') return { type: 'cell', index: hits[0].index, item: this.data.grid[hits[0].index] };
    // Ground point -> nearest street
    const g = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), g)) return null;
    const x = g.x, y = -g.z, tol = Math.max(14, dist / 120);
    if (this.layers.roads) {
      let best = -1, bd = tol * tol; const E = this.data.roads.edges;
      for (let e = 0; e < E.length; e++) {
        const p = E[e].p;
        for (let k = 2; k < p.length; k += 2) {
          const ax = p[k - 2], ay = p[k - 1], bx = p[k], by = p[k + 1], dx = bx - ax, dy = by - ay;
          const t = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1));
          const d = (ax + dx * t - x) ** 2 + (ay + dy * t - y) ** 2;
          if (d < bd) { bd = d; best = e; }
        }
      }
      if (best >= 0) return { type: 'street', index: best, item: E[best] };
    }
    return { type: 'ground', x, y };
  }

  highlight(sel) {
    this.selected = sel;
    this.hi.clear();
    if (!sel) return;
    const mat = new THREE.MeshBasicMaterial({ color: 0x3fd0bb, transparent: true, opacity: 0.55, depthTest: false, fog: false, side: THREE.DoubleSide });
    if (sel.type === 'building') {
      const b = sel.item, sh = new THREE.Shape();
      for (let i = 0; i < b.p.length; i += 2) (i ? sh.lineTo(b.p[i], b.p[i + 1]) : sh.moveTo(b.p[i], b.p[i + 1]));
      const g = new THREE.ExtrudeGeometry(sh, { depth: b.h * this.exag + 1.5, bevelEnabled: false }).rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(g, mat); m.renderOrder = 30; this.hi.add(m);
      const ed = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color: 0xeafffb, depthTest: false, fog: false })); ed.renderOrder = 31; this.hi.add(ed);
    } else if (sel.type === 'cell') {
      const c = sel.item, g = this.gridG, h = Math.max(2, this.gridHeight ? this.gridHeight(c) : 4);
      const box = new THREE.BoxGeometry(g, h + 3, g).translate(c.x + g / 2, (h + 3) / 2, -(c.y + g / 2));
      const ed = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, fog: false })); ed.renderOrder = 31; this.hi.add(ed);
    } else if (sel.type === 'street') {
      const out = { pos: [], col: [], idx: [] }, name = sel.item.n;
      const E = this.data.roads.edges, cls = this.data.roads.classes;
      for (const e of (name >= 0 ? E.filter(x => x.n === name) : [sel.item])) this._ribbon(e.p, C.roadWidth[cls[e.c]] + 8, [1, 1, 1], out, 0.5);
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(out.pos, 3)); g.setIndex(out.idx);
      const m = new THREE.Mesh(g, mat); m.renderOrder = 4; this.hi.add(m);
    } else if (sel.type === 'facility' || sel.type === 'place') {
      const m = new THREE.Mesh(new THREE.RingGeometry(26, 34, 40).rotateX(-Math.PI / 2).translate(sel.item.x, 1, -sel.item.y), mat); m.renderOrder = 30; this.hi.add(m);
    }
  }

  // ------------------------------------------------------------------ frame
  /** Step the rendering cost down once: called by the page when frames are slow. Returns false when nothing is left to drop. */
  degrade() {
    this.quality = (this.quality ?? 0) + 1;
    if (this.quality === 1) { this.renderer.setPixelRatio(1); this.resize(); return true; }
    if (this.quality === 2) { this.sun.shadow.mapSize.set(1024, 1024); this.sun.shadow.map?.dispose(); this.sun.shadow.map = null; return true; }
    if (this.quality === 3) { this.noShadows = true; this.sun.castShadow = false; this.windN = 200; return true; }
    return false;
  }

  resize() {
    const w = this.stage.clientWidth, h = this.stage.clientHeight;
    this.renderer.setSize(w, h); this.css.setSize(w, h);
    this.camera.aspect = w / h;
    const wide = w > 820, ox = wide ? (this.pad.right - this.pad.left) / 2 : 0, oy = wide ? -this.pad.bottom / 2 : -h * 0.08;
    this.camera.setViewOffset(w, h, ox, oy, w, h);
    this.camera.updateProjectionMatrix();
  }

  render(dt) {
    this.clock += dt;
    this._stepTween(dt);
    this.controls.update();
    const cam = this.camera, T = this.controls.target, dist = cam.position.distanceTo(T);
    T.y = 0;
    this.sky.position.copy(cam.position);
    // From far away the haze is thinned, or the whole peninsula would vanish in it.
    this.scene.fog.density = Math.min(this.fogDensity || 3e-5, 0.62 / dist);
    // Shadow box follows the look-at point and grows with distance.
    const half = clamp(dist * 0.55, 500, 3600), sc = this.sun.shadow.camera;
    this.sun.target.position.copy(T); this.sun.position.copy(T).addScaledVector(this.lightDir || this.sunDir, 3000);
    if (sc.right !== half) { sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.near = 100; sc.far = 6500; sc.updateProjectionMatrix(); }
    if (!REDUCED) {
      this.waterMat.uniforms.uTime.value = this.clock;
      if (this._drift) { const d = this.skyMat.uniforms.uDrift.value; d.x += this._drift.x * dt; d.y += this._drift.y * dt; }
    }
    this._stepWind(dt);
    // Labels thin out with distance.
    const showL = this.layers.labels;
    for (const o of this.labelObjs) {
      const k = o.userData.k;
      o.visible = showL && !o.userData.hidden && (k === 'sea' ? dist > 4200 : k === 'district' ? dist < 6500 : dist < 16000);
    }
    if (showL && (this._lf = (this._lf || 0) + 1) % 5 === 0) this._declutter();
    const ps = clamp(dist / 2600, 0.45, 9);
    for (const g of this.pins.values()) { const u = g.userData;
      const show = this.layers.readings && !(u.kind === 'sim' && dist > 9500);
      g.visible = show; u.lab.element.style.display = show ? '' : 'none'; u.head.scale.setScalar(ps); u.stem.scale.set(ps, u.height * clamp(ps, 0.6, 5), ps); u.head.position.y = u.lab.position.y = u.height * clamp(ps, 0.6, 5); }
    this.renderer.render(this.scene, cam);
    this.css.render(this.scene, cam);
  }
}
