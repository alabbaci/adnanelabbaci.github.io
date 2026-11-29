// One week in a city.
// A Three.js scene that plays a period hour by hour: every building with its shadow, outdoor comfort
// at the named places, model weather, the swell at sea, the air, and the sun from its true position.
// One engine for several pages: each page (../alexandria, ../rabat, ../dakhla) is an index.html
// rendered from template.html plus its own data/ folder, both built by pipeline/01_build_scene.py
// from cities/<city>.json. Weather, sea and air are read live from Open-Meteo, with
// data/snapshot.json as the fallback when that request fails.
// Layout and idea after Tomaž Berčič's "One week in Triglav National Park", by way of ../toubkal.

import * as THREE from 'three';
import { OrbitControls } from '../vendor/three/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from '../vendor/three/CSS2DRenderer.js';

// ---------- constants ----------
const DAY = 864e5, HOUR = 36e5;
const FLOOR = 3.2;              // metres per storey, for the bands of lit windows
const RATE = 2.4;               // hours of city time per second at 1x
const MAX_DAYS = 31, PAST_DAYS = 88, AHEAD_DAYS = 7;
const GOOD = 70, FAIR = 40;     // comfort index thresholds
const AWAKE = [7, 23];          // hours of the day that are counted
const WEATHER = 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index';
const MARINE = 'wave_height,wave_direction,wave_period,sea_surface_temperature';
const AIR = 'pm2_5,pm10,dust';
const WHO_PM25 = 15;            // µg/m³, WHO 24 hour guideline
const COL = { good: '#6EE7B7', fair: '#FFB648', poor: '#FF6B6B', off: '#51606E', water: '#5AB0FF', cold: '#9FD0FF', warm: '#FFD08A' };
const SOURCES = ['OpenStreetMap height', 'OpenStreetMap floor count', 'Open Buildings 2.5D raster', 'one storey by default'];

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (v, a, b) => { const k = clamp((v - a) / (b - a)); return k * k * (3 - 2 * k); };
const rad = Math.PI / 180;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = {
  get(k, d) { try { const v = localStorage.getItem(S.store + '.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(S.store + '.' + k, JSON.stringify(v)); } catch (e) { /* private window */ } },
  del(k) { try { localStorage.removeItem(S.store + '.' + k); } catch (e) { /* private window */ } },
};
const setText = (el, s) => { if (el && el._t !== s) { el._t = s; el.textContent = s; } };
const num = (v, d = 0) => (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const deg = v => v == null ? '–' : num(Math.abs(v) < 0.05 ? 0 : v, 1) + ' °C';
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const AR = s => `<span class="ar" lang="ar" dir="rtl">${s}</span>`;
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compass = d => COMPASS[Math.round(((d % 360) + 360) % 360 / 22.5) % 16];

// Local dates are handled as the UTC midnight of the same calendar date, so Intl can format them with timeZone UTC.
const fmtD = (ms, loc, opt) => new Intl.DateTimeFormat(loc, { timeZone: 'UTC', ...opt }).format(ms);

// ---------- sun position (NOAA low-precision formulas) ----------
function sunPos(ms, lat, lon) {
  const d = ms / DAY - 10957.5;
  const g = (357.529 + 0.98560028 * d) * rad, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad, e = (23.439 - 0.00000036 * d) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ha = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * rad - ra, la = lat * rad;
  const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(ha));
  return [el / rad, ((az / rad) + 360) % 360];
}

// ---------- load the static scene ----------
const msg = (en, ar) => { $('#loadmsg').innerHTML = `${esc(en)} · ${AR(ar)}`; };
let started = false;
const fail = e => { if (started) return; console.error(e); $('.spin').hidden = true; msg('The city could not be drawn here. This page needs WebGL 2 and a recent browser.', 'تعذّر عرض المدينة: الصفحة تحتاج إلى WebGL ومتصفح حديث.'); };
addEventListener('error', e => fail(e.error || e.message)); addEventListener('unhandledrejection', e => fail(e.reason));

const S = await (await fetch('data/scene.json')).json();
const [WKM, HKM] = S.km, [LON0, LAT0] = S.center;
const PTS = S.points, SCORED = PTS.filter(p => p.score), SEA = S.marine;
const V = (x, y, lift = 0) => new THREE.Vector3(x, lift, -y);        // scene km (x east, y north) -> three
const EX = S.ex;                // buildings are drawn this many times their height
const yOf = m => m / 1000 * EX;

// Local time moves (summer time in Egypt, Ramadan in Morocco), so the offset is asked of the browser, day by day.
const tzFmt = (() => { try { return new Intl.DateTimeFormat('en-US', { timeZone: S.tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch (e) { return null; } })();
function tzOffset(ms) {
  if (S.tz_fixed && ms >= Date.parse(S.tz_fixed[0])) return S.tz_fixed[1];      // a change of clock too recent for every browser to know
  if (!tzFmt) return S.tz_fallback;
  const p = Object.fromEntries(tzFmt.formatToParts(ms).map(x => [x.type, x.value]));
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000) / HOUR * 4) / 4;
}
const today = Math.floor((Date.now() + tzOffset(Date.now()) * HOUR) / DAY) * DAY;

// ---------- period: the last 7 full days, or #from=YYYY-MM-DD&to=YYYY-MM-DD ----------
function readPeriod() {
  const q = new URLSearchParams(location.hash.slice(1));
  const parse = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') ? Date.parse(s + 'T00:00:00Z') : NaN;
  let from = parse(q.get('from')), to = parse(q.get('to'));
  const lo = today - PAST_DAYS * DAY, hi = today + AHEAD_DAYS * DAY;
  if (!(from <= to) || from < lo || to > hi) { to = today - DAY; from = to - 6 * DAY; }
  if ((to - from) / DAY + 1 > MAX_DAYS) from = to - (MAX_DAYS - 1) * DAY;
  return { from, to };
}
let { from: FROM, to: TO } = readPeriod();
let DAYS, HOURS;

// ---------- weather, sea and air ----------
async function getJSON(url, ms = 15000) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms);
  try { const r = await fetch(url, { signal: ac.signal }); if (!r.ok) throw new Error(r.status); const j = await r.json(); return Array.isArray(j) ? j : [j]; }
  finally { clearTimeout(t); }
}
async function loadLive() {
  const span = `&timezone=GMT&start_date=${iso(FROM - DAY)}&end_date=${iso(TO)}`;
  const w = `https://api.open-meteo.com/v1/forecast?latitude=${PTS.map(p => p.lat)}&longitude=${PTS.map(p => p.lon)}` +
    // a flat city is read at one height, so that two places in one model cell do not differ by an artefact of the elevation model
    // on a narrow peninsula the default choice of cell (a land cell) lands on the mainland: there the nearest one is asked for
    `${S.elev == null ? '' : `&elevation=${PTS.map(() => S.elev)}`}${S.cell_selection ? '&cell_selection=' + S.cell_selection : ''}&hourly=${WEATHER}&wind_speed_unit=ms${span}`;
  const m = `https://marine-api.open-meteo.com/v1/marine?latitude=${SEA.map(p => p.lat)}&longitude=${SEA.map(p => p.lon)}&hourly=${MARINE}${span}`;
  const a = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${S.air.lat}&longitude=${S.air.lon}&hourly=${AIR}${span}`;
  const [weather, marine, air] = await Promise.all([getJSON(w), getJSON(m).catch(() => null), getJSON(a).catch(() => null)]);
  if (weather.length !== PTS.length || !weather[0].hourly) throw new Error('weather response');
  return { weather, marine: marine && marine.length === SEA.length && marine[0].hourly ? marine : null, air: air && air[0]?.hourly ? air : null, live: true };
}
let DATA, sourceNote = '';
msg('Reading the weather model', 'قراءة نموذج الطقس');
try { DATA = await loadLive(); }
catch (e) {
  const snap = await (await fetch('data/snapshot.json')).json();
  FROM = Date.parse(snap.from + 'T00:00:00Z'); TO = Date.parse(snap.to + 'T00:00:00Z');
  DATA = { weather: snap.weather, marine: snap.marine, air: snap.air, live: false, fetched: snap.fetched };
  sourceNote = `Live data could not be reached, so this is the saved week of ${fmtD(FROM, 'en-GB', { day: 'numeric', month: 'short' })} to ${fmtD(TO, 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.`;
}
DAYS = Math.round((TO - FROM) / DAY) + 1; HOURS = DAYS * 24;
const OFF = [...Array(DAYS)].map((_, d) => tzOffset(FROM + d * DAY + 10 * HOUR));
const msAt = h => FROM + (h - OFF[clamp(Math.floor(h / 24), 0, DAYS - 1)]) * HOUR;   // UTC instant of local hour h of the period
const isForecast = TO >= today;

// hourly series, in local hours of the period
function series(w, key) {
  const out = new Array(HOURS).fill(null);
  if (!w?.hourly?.time) return out;
  const t0 = Date.parse(w.hourly.time[0] + ':00Z'), src = w.hourly[key] || [];
  for (let i = 0; i < HOURS; i++) { const v = src[Math.round((msAt(i) - t0) / HOUR)]; out[i] = v == null ? null : v; }
  return out;
}
const sunH = new Float32Array(HOURS);                 // sun elevation at mid-hour, centre of the map
for (let i = 0; i < HOURS; i++) sunH[i] = sunPos(msAt(i + .5), LAT0, LON0)[0];
const isDay = i => sunH[i] > 0;
const counted = i => { const h = i % 24; return h >= AWAKE[0] && h < AWAKE[1]; };

function comfort(feels, w, rr, pm) {
  if (feels == null || w == null) return null;
  const fT = feels < 20 ? 1 - clamp((20 - feels) / 18) : feels > 26 ? 1 - clamp((feels - 26) / 14) : 1;
  const fW = 1 - clamp((w - 6) / 12);
  const fP = 1 - Math.min(1, Math.sqrt((rr || 0) / 4));
  const fA = pm == null ? 1 : 1 - .5 * clamp((pm - WHO_PM25) / 60);
  return 100 * fT * fW * fP * fA;
}
const air = { pm: series(DATA.air?.[0], 'pm2_5'), pm10: series(DATA.air?.[0], 'pm10'), dust: series(DATA.air?.[0], 'dust') };
const hasAir = air.pm.some(v => v != null);
SEA.forEach((s, k) => {
  const m = DATA.marine?.[k];
  s.hs = series(m, 'wave_height'); s.dir = series(m, 'wave_direction'); s.per = series(m, 'wave_period'); s.sst = series(m, 'sea_surface_temperature');
});
const hasSea = SEA[0].hs.some(v => v != null);
PTS.forEach((p, k) => {
  const w = DATA.weather[k];
  p.T = series(w, 'temperature_2m'); p.feel = series(w, 'apparent_temperature'); p.rh = series(w, 'relative_humidity_2m');
  p.rr = series(w, 'precipitation'); p.cc = series(w, 'cloud_cover'); p.uv = series(w, 'uv_index');
  p.ws = series(w, 'wind_speed_10m'); p.wd = series(w, 'wind_direction_10m'); p.gust = series(w, 'wind_gusts_10m');
  // wind as the two components of where the air goes, so that it can be blended between hours and places
  p.u = p.ws.map((v, i) => v == null || p.wd[i] == null ? 0 : -v * Math.sin(p.wd[i] * rad));
  p.v = p.ws.map((v, i) => v == null || p.wd[i] == null ? 0 : -v * Math.cos(p.wd[i] * rad));
  p.S = p.feel.map((f, i) => comfort(f, p.ws[i], p.rr[i], air.pm[i]));
  p.good = p.S.map((s, i) => counted(i) && s != null && s >= GOOD ? 1 : 0);
  p.cum = new Float32Array(HOURS + 1); p.good.forEach((g, i) => { p.cum[i + 1] = p.cum[i] + g; });
  p.dayMean = []; p.dayGood = [];
  for (let d = 0; d < DAYS; d++) {
    let s = 0, n = 0, g = 0;
    for (let i = d * 24; i < d * 24 + 24; i++) { if (counted(i) && p.S[i] != null) { s += p.S[i]; n++; } g += p.good[i]; }
    p.dayMean.push(n ? s / n : 0); p.dayGood.push(g);
  }
  p.total = p.cum[HOURS];
  p.cell = w.cell ? w.cell.join(',') : `${(+w.latitude).toFixed(3)},${(+w.longitude).toFixed(3)}`;
});
const CELLS = new Set(PTS.map(p => p.cell)).size;
const TOTAL = SCORED.reduce((s, p) => s + p.total, 0);
const dayGood = [...Array(DAYS)].map((_, d) => SCORED.reduce((s, p) => s + p.dayGood[d], 0));
const meanRain = [...Array(HOURS)].map((_, i) => PTS.reduce((s, p) => s + (p.rr[i] || 0), 0) / PTS.length);
const meanScore = [...Array(HOURS)].map((_, i) => { let s = 0, n = 0; SCORED.forEach(p => { if (p.S[i] != null) { s += p.S[i]; n++; } }); return n ? s / n : null; });
const hv = (a, h) => {          // value of an hourly series at fractional hour h (values sit at the top of the hour)
  const i = Math.floor(h), k = h - i, v0 = a[clamp(i, 0, HOURS - 1)], v1 = a[clamp(i + 1, 0, HOURS - 1)];
  return v0 == null ? v1 : v1 == null ? v0 : lerp(v0, v1, k);
};
const statusOf = s => s == null ? 'off' : s >= GOOD ? 'good' : s >= FAIR ? 'fair' : 'poor';
const WORD = { good: 'comfortable', fair: 'fair', poor: 'poor', off: '' }, WORD_AR = { good: 'مريح', fair: 'مقبول', poor: 'سيئ', off: '' };
const colOf = st => COL[st];

// sunrise and sunset of each day, to the minute
const sunTimes = [...Array(DAYS)].map((_, d) => {
  let rise = null, set = null, prev = sunPos(msAt(d * 24), LAT0, LON0)[0];
  for (let m = 2; m <= 1440; m += 2) {
    const e = sunPos(msAt(d * 24 + m / 60), LAT0, LON0)[0];
    if (prev <= 0 && e > 0) rise = m; if (prev > 0 && e <= 0) set = m; prev = e;
  }
  return { rise, set };
});
const hm = m => m == null ? '–' : Math.floor(m / 60) + ':' + String(Math.round(m % 60)).padStart(2, '0');

// ---------- three ----------
msg('Laying out the ground', 'رسم الأرض والبحر');
const host = $('#stage');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
host.appendChild(renderer.domElement);
const labelRenderer = new CSS2DRenderer({ element: $('#labels') });
const scene = new THREE.Scene();
const nightC = new THREE.Color('#050A13'), dayC = new THREE.Color('#14304A');
scene.background = nightC.clone(); scene.fog = new THREE.Fog(nightC.clone(), 45, 130);
const camera = new THREE.PerspectiveCamera(34, 1, 0.05, 400);
const HOME = { target: new THREE.Vector3(...S.home.target), pos: new THREE.Vector3(...S.home.pos) };
camera.position.copy(HOME.pos);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(HOME.target); controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = .7; controls.maxDistance = 70; controls.zoomToCursor = true;
controls.autoRotate = !reduce && store.get('orbit', true); controls.autoRotateSpeed = 0.3;
$('#tgOrbit').setAttribute('aria-pressed', String(controls.autoRotate));
renderer.domElement.addEventListener('pointerdown', () => { controls.autoRotate = false; $('#tgOrbit').setAttribute('aria-pressed', 'false'); fly = null; });

const layers = {};            // name -> THREE.Group switched from the legend
const layer = name => { if (!layers[name]) { layers[name] = new THREE.Group(); scene.add(layers[name]); } return layers[name]; };
const U = {                   // uniforms shared by the ground and the buildings
  uTime: { value: 0 }, uNight: { value: 0 }, uLit: { value: .5 }, uLights: { value: 1 }, uSwell: { value: 1 },
  uWaveDir: { value: new THREE.Vector2(1, 0) }, uWaveAmp: { value: .2 },
};

// ground: one flat plane; the sea, the streets and the night lights are drawn in its shader
const texLoad = new THREE.TextureLoader();
const [groundTex, linesTex, waterTex] = await Promise.all(['data/ground.jpg', 'data/lines.webp', 'data/water.png'].map(u => texLoad.loadAsync(u)));
groundTex.colorSpace = THREE.SRGBColorSpace;
for (const t of [groundTex, linesTex, waterTex]) t.anisotropy = 8;
U.uLines = { value: linesTex }; U.uWater = { value: waterTex };
const groundGeo = new THREE.PlaneGeometry(WKM, HKM); groundGeo.rotateX(-Math.PI / 2);
const groundMat = new THREE.MeshStandardMaterial({ map: groundTex, roughness: .96, metalness: 0, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
groundMat.onBeforeCompile = sh => {
  Object.assign(sh.uniforms, U);
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWorld;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWorld = (modelMatrix * vec4(transformed, 1.)).xyz;');
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
      varying vec3 vWorld; uniform sampler2D uLines; uniform sampler2D uWater;
      uniform float uTime; uniform float uNight; uniform float uLights; uniform float uSwell; uniform vec2 uWaveDir; uniform float uWaveAmp;
      float gStreet; float gSea; float gWet;`)
    .replace('#include <map_fragment>', `#include <map_fragment>
      vec4 wat = texture2D(uWater, vMapUv);
      gSea = wat.r; gWet = max(wat.r, wat.b);
      gStreet = texture2D(uLines, vMapUv).r * (1. - gSea);
      diffuseColor.rgb += gStreet * vec3(.2, .205, .21) * (1. - .7 * uNight);
      // swell: crests travel along uWaveDir and grow with the wave height of the model
      vec2 wp = vWorld.xz; vec2 ac = vec2(-uWaveDir.y, uWaveDir.x);
      float along = dot(wp, uWaveDir), across = dot(wp, ac);
      float ph = along * 16. - uTime * 1.25 + 1.3 * sin(across * 2.1 + along * .6) + .5 * sin(across * 6.7 - uTime * .2);
      float crest = pow(.5 + .5 * sin(ph), 7.) * (.55 + .45 * sin(across * 3.3 + along * 1.7 + 1.));
      float chop = .5 + .5 * sin(across * 41. + uTime * .9) * sin(along * 33. - uTime * 1.6);
      float open = gSea * (1. - .75 * wat.g);                    // crests fade where the water is sheltered or shallow
      diffuseColor.rgb += uSwell * open * (crest * (.012 + .14 * uWaveAmp) + chop * .01) * vec3(.5, .72, 1.);
      float run = fract(wat.g * 3.2 - uTime * .2 + .15 * sin(across * 9.));
      float foam = smoothstep(.45, 1., wat.g) * smoothstep(.0, .3, run) * (1. - smoothstep(.5, 1., run));
      diffuseColor.rgb += uSwell * gSea * foam * (.02 + .34 * uWaveAmp) * vec3(.78, .88, 1.);
`)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, .7, gWet);')
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += gStreet * uNight * uLights * vec3(1., .66, .34) * .75;');
};
const ground = new THREE.Mesh(groundGeo, groundMat); ground.receiveShadow = true; scene.add(ground);

// the slab the city stands on, and a floor grid
const BASE = -0.28;
{
  const slab = new THREE.Mesh(new THREE.BoxGeometry(WKM, -BASE, HKM), new THREE.MeshBasicMaterial({ color: 0x0B1626, polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 4 }));
  slab.position.y = BASE / 2 - .03; scene.add(slab);      // kept clear of the ground plane, which would otherwise lose the depth test to it
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(WKM, HKM).rotateX(-Math.PI / 2)), new THREE.LineBasicMaterial({ color: 0x2A4A66, transparent: true, opacity: .8 }));
  edge.position.y = .002; scene.add(edge);
  const grid = new THREE.GridHelper(120, 120, 0x1E4A66, 0x10283A); grid.position.y = BASE - .2;
  grid.material.transparent = true; grid.material.opacity = .3; scene.add(grid);
}

// lights
const sunL = new THREE.DirectionalLight(0xFFF1DC, 2.4); sunL.castShadow = true;
const shadowSize = renderer.capabilities.maxTextureSize >= 4096 && innerWidth > 900 ? 4096 : 2048;
sunL.shadow.mapSize.set(shadowSize, shadowSize);
sunL.shadow.bias = -0.00012;
scene.add(sunL, sunL.target);
const moonL = new THREE.DirectionalLight(0x8FB4FF, .35); moonL.position.set(-30, 40, -20); scene.add(moonL);
const hemi = new THREE.HemisphereLight(0xA8CCFF, 0x22303C, .55); scene.add(hemi);

// ---------- buildings: every footprint raised to its height, in one mesh ----------
msg(`Raising ${num(S.stats.buildings)} buildings`, 'تشييد المباني');
await new Promise(r => setTimeout(r, 0));
const hRamp = [[4, [51, 66, 122]], [10, [47, 143, 157]], [20, [127, 214, 160]], [35, [255, 209, 102]], [60, [255, 138, 92]]];
function rampColor(m, out) {
  let i = 0; while (i < hRamp.length - 2 && m > hRamp[i + 1][0]) i++;
  const [a, ca] = hRamp[i], [b, cb] = hRamp[i + 1], k = clamp((m - a) / (b - a));
  out[0] = lerp(ca[0], cb[0], k); out[1] = lerp(ca[1], cb[1], k); out[2] = lerp(ca[2], cb[2], k);
}
const buildings = await (async () => {
  const buf = await (await fetch('data/buildings.bin')).arrayBuffer(), dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x31584C41) throw new Error('buildings.bin');           // "ALX1"
  const N = dv.getUint32(4, true), NV = dv.getUint32(8, true);
  let o = 12; const bh = new Uint16Array(buf, o, N); o += 2 * N; const bn = new Uint8Array(buf, o, N); o += N; o += N;
  const xy = new Uint16Array(buf, o, NV * 2);
  const pos = new Float32Array(NV * 6), plain = new Uint8Array(NV * 6), byH = new Uint8Array(NV * 6), hb = new Float32Array(NV * 2), rnd = new Float32Array(NV * 2);
  const idx = new Uint32Array((NV * 3 - N * 2) * 3);
  const c = [0, 0, 0], light = [196, 188, 174], dark = [160, 155, 146];
  let v = 0, t = 0, q = 0;
  for (let b = 0; b < N; b++) {
    const n = bn[b], h = bh[b] / 10, top = yOf(h), r = Math.abs(Math.sin(b * 12.9898) * 43758.5453) % 1, base = v;
    rampColor(h, c);
    let convex = true;
    for (let i = 0; i < n; i++, q += 2, v += 2) {
      const x = (xy[q] / 65535 - .5) * WKM, z = -(xy[q + 1] / 65535 - .5) * HKM, k = v * 3;
      pos[k] = x; pos[k + 1] = 0; pos[k + 2] = z; pos[k + 3] = x; pos[k + 4] = top; pos[k + 5] = z;
      hb[v] = 0; hb[v + 1] = h; rnd[v] = r; rnd[v + 1] = r;
      for (let j = 0; j < 3; j++) {
        const pl = lerp(dark[j], light[j], r);
        plain[k + j] = pl * .56; plain[k + 3 + j] = pl; byH[k + j] = c[j] * .5; byH[k + 3 + j] = c[j];
      }
      const a = base + 2 * i, nb = base + 2 * ((i + 1) % n);
      idx[t++] = a; idx[t++] = nb; idx[t++] = nb + 1; idx[t++] = a; idx[t++] = nb + 1; idx[t++] = a + 1;
    }
    // roof: a fan when the footprint is convex, ear clipping otherwise
    const X = i => pos[(base + 2 * i) * 3], Y = i => -pos[(base + 2 * i) * 3 + 2];
    for (let i = 0; i < n && convex; i++) {
      const j = (i + 1) % n, l = (i + 2) % n;
      if ((X(j) - X(i)) * (Y(l) - Y(j)) - (Y(j) - Y(i)) * (X(l) - X(j)) < -1e-9) convex = false;
    }
    if (convex) for (let i = 1; i < n - 1; i++) { idx[t++] = base + 1; idx[t++] = base + 2 * i + 1; idx[t++] = base + 2 * i + 3; }
    else {
      const ring = []; for (let i = 0; i < n; i++) ring.push(new THREE.Vector2(X(i), Y(i)));
      for (const f of THREE.ShapeUtils.triangulateShape(ring, [])) {
        const [i0, i1, i2] = f, ccw = (X(i1) - X(i0)) * (Y(i2) - Y(i0)) - (Y(i1) - Y(i0)) * (X(i2) - X(i0)) > 0;
        idx[t++] = base + 2 * i0 + 1; idx[t++] = base + 2 * (ccw ? i1 : i2) + 1; idx[t++] = base + 2 * (ccw ? i2 : i1) + 1;
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const colPlain = new THREE.BufferAttribute(plain, 3, true), colH = new THREE.BufferAttribute(byH, 3, true);
  g.setAttribute('color', colPlain);
  g.setAttribute('hb', new THREE.BufferAttribute(hb, 1)); g.setAttribute('rnd', new THREE.BufferAttribute(rnd, 1));
  g.setIndex(new THREE.BufferAttribute(idx.subarray(0, t), 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Math.hypot(WKM, HKM) / 2 + 1);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: .92, metalness: 0 });
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float hb; attribute float rnd; varying float vHb; varying float vRnd;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHb = hb; vRnd = rnd;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vHb; varying float vRnd; uniform float uNight; uniform float uLit; uniform float uLights;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float up = abs(inverseTransformDirection(normal, viewMatrix).y);
          float f = vHb / ${FLOOR.toFixed(1)}, fw = fwidth(f);
          float band = smoothstep(.16, .3, fract(f)) * (1. - smoothstep(.68, .82, fract(f)));
          band = mix(.4, band, clamp(1. - fw * 1.6, 0., 1.));
          float on = step(vRnd, uLit) * (1. - step(.6, up));
          vec3 glow = mix(vec3(1., .72, .4), vec3(.86, .92, 1.), step(.85, fract(vRnd * 7.31)));
          totalEmissiveRadiance += glow * on * band * uNight * uLights * .9;
        }`);
  };
  const mesh = new THREE.Mesh(g, mat); mesh.castShadow = true; mesh.receiveShadow = true; mesh.frustumCulled = false;
  layer('buildings').add(mesh);
  return { mesh, g, colPlain, colH, N, tris: t / 3 };
})();

// ---------- lines on the ground ----------
function lineSet(polys, color, opacity, lift, opt = {}) {
  const v = [];
  for (const p of polys) for (let i = 0; i < p.length - 1; i++) v.push(p[i][0], lift, -p[i][1], p[i + 1][0], lift, -p[i + 1][1]);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  const m = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false, ...opt }));
  m.renderOrder = 2; return m;
}
const roadMain = lineSet(S.roads.main, 0xD4DCE4, .5, .006), roadSecond = lineSet(S.roads.second, 0x9FB0BF, .22, .005);
layer('roads').add(roadSecond, roadMain);
layer('tram').add(lineSet(S.tram, 0xFFD08A, .9, .008));
layer('rail').add(lineSet(S.rail, 0xC9A7FF, .7, .007));

// ---------- dots that travel along lines: cars, trams, trains ----------
const dotMat = (color, size, min = 1.5, max = 9) => new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  uniforms: { c: { value: new THREE.Color(color) }, s: { value: size }, px: { value: 1 }, mn: { value: min }, mx: { value: max } },
  vertexShader: 'attribute float a; varying float vA; uniform float s; uniform float px; uniform float mn; uniform float mx; void main(){ vA = a; vec4 mv = modelViewMatrix * vec4(position, 1.); gl_PointSize = clamp(s * px / -mv.z, mn * px, mx * px); gl_Position = projectionMatrix * mv; }',
  fragmentShader: 'uniform vec3 c; varying float vA; void main(){ float r = length(gl_PointCoord - .5); float k = smoothstep(.5, .1, r); gl_FragColor = vec4(c, k * vA); }',
});
class Movers {
  constructor(polys, perKm, color, size, lift, bounce, min) {
    this.paths = polys.map(p => { const pts = p.map(q => V(q[0], q[1], lift)), cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1])); return { pts, cum, len: cum[cum.length - 1] }; }).filter(p => p.len > .25);
    this.parts = [];
    this.paths.forEach((p, k) => { const n = Math.max(1, Math.round(p.len * perKm)); for (let i = 0; i < n; i++) this.parts.push({ k, s: Math.random() * p.len, dir: bounce && Math.random() < .5 ? -1 : 1, rank: (i + Math.random()) / n, a: 0, v: .7 + .6 * Math.random(), seg: 0 }); });
    this.bounce = bounce;
    const n = this.parts.length;
    this.pos = new Float32Array(n * 3); this.al = new Float32Array(n);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('a', new THREE.BufferAttribute(this.al, 1));
    this.obj = new THREE.Points(g, dotMat(color, size, min)); this.obj.frustumCulled = false; this.obj.renderOrder = 3;
  }
  step(dt, speed, density, real) {  // density in 0..1: the share of the dots that show; real: wall-clock dt for fading
    const tmp = Movers.tmp;
    this.parts.forEach((q, i) => {
      const p = this.paths[q.k];
      q.s += q.dir * q.v * speed * dt;
      if (q.s > p.len) { if (this.bounce) { q.s = p.len; q.dir = -1; } else { q.s = 0; q.seg = 0; } }
      if (q.s < 0) { q.s = 0; q.dir = 1; }
      while (q.seg < p.cum.length - 2 && p.cum[q.seg + 1] < q.s) q.seg++;
      while (q.seg > 0 && p.cum[q.seg] > q.s) q.seg--;
      const a = p.pts[q.seg], b = p.pts[q.seg + 1], k = clamp((q.s - p.cum[q.seg]) / (p.cum[q.seg + 1] - p.cum[q.seg] || 1));
      tmp.lerpVectors(a, b, k); this.pos[i * 3] = tmp.x; this.pos[i * 3 + 1] = tmp.y; this.pos[i * 3 + 2] = tmp.z;
      const want = q.rank < density ? 1 : 0; q.a += (want - q.a) * Math.min(1, real * 3); this.al[i] = q.a;
    });
    this.obj.geometry.attributes.position.needsUpdate = true; this.obj.geometry.attributes.a.needsUpdate = true;
  }
}
Movers.tmp = new THREE.Vector3();
const carDots = new Movers(S.roads.main, 4.2, '#FFF3C4', 26, .012, true, 1.8);
const tramDots = new Movers(S.tram, 1.3, '#FFD08A', 60, .016, true, 3.2);
const trainDots = new Movers(S.rail.filter(l => l.length > 6), .22, '#E3D2FF', 70, .016, true, 3.6);
layer('roads').add(carDots.obj); layer('tram').add(tramDots.obj); layer('rail').add(trainDots.obj);
// a plausible weekday rhythm, 0..1 by hour of the day; drawn, not counted
const TRAFFIC = [.14, .08, .05, .04, .05, .1, .26, .55, .82, .86, .78, .76, .8, .86, .92, .9, .88, .92, .96, .9, .78, .62, .44, .26];
const rhythm = hod => { const i = Math.floor(hod) % 24; return lerp(TRAFFIC[i], TRAFFIC[(i + 1) % 24], hod - Math.floor(hod)); };

// ---------- particles: sparks, rain, cloud ----------
class Pool {
  constructor(n, color, size, blend, soft) {
    this.n = n; this.i = 0;
    this.pos = new Float32Array(n * 3).fill(-999); this.vel = new Float32Array(n * 3); this.life = new Float32Array(n); this.max = new Float32Array(n).fill(1); this.floor = new Float32Array(n); this.al = new Float32Array(n);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('a', new THREE.BufferAttribute(this.al, 1));
    const m = dotMat(color, size, 1.5, soft ? 170 : 9); m.blending = blend;
    if (soft) m.fragmentShader = 'uniform vec3 c; varying float vA; void main(){ float r = length(gl_PointCoord - .5); float k = smoothstep(.5, 0., r); gl_FragColor = vec4(c, k * k * vA); }';
    this.obj = new THREE.Points(g, m); this.obj.frustumCulled = false; this.obj.renderOrder = 5; this.peak = soft ? .2 : 1;
  }
  emit(x, y, z, vx, vy, vz, life, floor) {
    const i = this.i; this.i = (i + 1) % this.n;
    this.pos.set([x, y, z], i * 3); this.vel.set([vx, vy, vz], i * 3); this.life[i] = life; this.max[i] = life; this.floor[i] = floor;
  }
  step(dt) {
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { this.al[i] = 0; continue; }
      this.life[i] -= dt; const k = i * 3;
      this.pos[k] += this.vel[k] * dt; this.pos[k + 1] += this.vel[k + 1] * dt; this.pos[k + 2] += this.vel[k + 2] * dt;
      const u = this.life[i] / this.max[i];
      this.al[i] = this.peak * Math.min(1, u * 4, (1 - u) * 6);
      if (this.life[i] <= 0 || this.pos[k + 1] < this.floor[i]) { this.life[i] = 0; this.al[i] = 0; this.pos[k + 1] = -999; }
    }
    this.obj.geometry.attributes.position.needsUpdate = true; this.obj.geometry.attributes.a.needsUpdate = true;
  }
}
const sparks = new Pool(700, '#FFE6BD', 18, THREE.AdditiveBlending), rain = new Pool(3000, '#7DBDFF', 12, THREE.AdditiveBlending),
  clouds = new Pool(420, '#B9C6D6', 1100, THREE.NormalBlending, true);
layer('beacons').add(sparks.obj); layer('precip').add(rain.obj, clouds.obj);

// ---------- wind: streaks that drift with the model wind, blended between the points ----------
const NW = 620, windPos = new Float32Array(NW * 6), windAl = new Float32Array(NW * 2), windP = [];
for (let i = 0; i < NW; i++) windP.push({ x: (Math.random() - .5) * WKM, y: (Math.random() - .5) * HKM, z: .22 + Math.random() * .5, life: Math.random() * 6, max: 4 + Math.random() * 4 });
const windObj = (() => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(windPos, 3)); g.setAttribute('a', new THREE.BufferAttribute(windAl, 1));
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { c: { value: new THREE.Color('#CFE4FF') } },
    vertexShader: 'attribute float a; varying float vA; void main(){ vA = a; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: 'uniform vec3 c; varying float vA; void main(){ gl_FragColor = vec4(c, vA); }',
  });
  const o = new THREE.LineSegments(g, m); o.frustumCulled = false; o.renderOrder = 4; return o;
})();
layer('wind').add(windObj);
const windNow = PTS.map(() => [0, 0]);
function windAt(x, y) {       // inverse-distance blend of the model points, m/s east and north
  let u = 0, v = 0, w = 0;
  for (let k = 0; k < PTS.length; k++) { const p = PTS[k], d2 = (p.x - x) ** 2 + (p.y - y) ** 2 + .6, a = 1 / (d2 * d2); u += windNow[k][0] * a; v += windNow[k][1] * a; w += a; }
  return [u / w, v / w];
}

// ---------- labels ----------
const allLabels = [];
function label(html, cls, pos, prio, onClick) {
  const d = document.createElement('div'); d.className = 'lbl ' + cls; d.innerHTML = html;
  const o = new CSS2DObject(d); o.position.copy(pos); layer('labels').add(o);
  const L = { o, el: d, prio }; allLabels.push(L);
  if (onClick) d.addEventListener('click', onClick);
  return L;
}
function leader(from, to, color, opacity) {
  const g = new THREE.BufferGeometry().setFromPoints([from, to]);
  const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false })); l.renderOrder = 4; return l;
}
const ARROW = '<svg class="arrow" viewBox="-6 -6 12 12" aria-hidden="true"><path d="M-5 0H4M1-3.2 4.2 0 1 3.2" stroke="currentColor" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// which way a label hangs off its point (CSS2D centre: 0 = starts at the point, 1 = ends at it), so the
// places that stand close together do not pile up in the opening view
const ANCHOR = S.anchors;

// outdoor comfort: a beam, pulse rings and a callout at each scored place
const beamGeo = new THREE.CylinderGeometry(.07, .07, 1, 24, 1, true); beamGeo.translate(0, .5, 0);
const ringGeo = new THREE.RingGeometry(.82, 1, 40).rotateX(-Math.PI / 2);
const beacons = SCORED.map(p => {
  const base = V(p.x, p.y), grp = new THREE.Group(); grp.position.copy(base); layer('beacons').add(grp);
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { c: { value: new THREE.Color(COL.good) }, o: { value: 1 } },
    vertexShader: 'varying float v; varying vec3 vN; varying vec3 vV; void main(){ v = uv.y; vN = normalMatrix * normal; vec4 mv = modelViewMatrix * vec4(position, 1.); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: 'uniform vec3 c; uniform float o; varying float v; varying vec3 vN; varying vec3 vV; void main(){ float f = abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(c, o * (.1 + .9 * pow(1. - v, 1.6)) * (.12 + .88 * f * f)); }',
  });
  const beam = new THREE.Mesh(beamGeo, mat); beam.renderOrder = 3; grp.add(beam);
  const rings = [0, .5].map(ph => { const r = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: COL.good, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide })); r.position.y = yOf(p.roof) + .012; r.userData.ph = ph; r.renderOrder = 3; grp.add(r); return r; });
  const html = p.callout
    ? `<div class="box"><div class="t">${esc(p.name)}${AR(p.ar)}</div><div class="v"><b class="sc">–</b><small class="st"></small></div><div class="w"><span class="tt"></span>${ARROW}<span class="ws"></span></div>${barsSVG(p)}</div>`
    : `${esc(p.name)} <b class="sc">–</b> <span class="tt"></span>`;
  const L = label(html, p.callout ? 'call' : 'pill', base, p.callout ? 100 : 80, () => flyTo(p));
  if (ANCHOR[p.id]) L.o.center.set(...ANCHOR[p.id]);
  const q = s => L.el.querySelector(s);
  return { p, base, grp, beam, mat, rings, L, sc: q('.sc'), st: q('.st'), tt: q('.tt'), ws: q('.ws'), ar: q('.arrow'), rects: [...L.el.querySelectorAll('rect')], extra: ANCHOR[p.id] ? .05 : p.callout ? .4 : .2, acc: 0 };
});
function barsSVG(p) {
  const w = Math.max(3, Math.min(8, 62 / DAYS - 2)), gap = DAYS > 14 ? 1 : 2, W = DAYS * (w + gap) - gap;
  const r = p.dayMean.map((m, d) => { const h = Math.max(1.5, 20 * m / 100); return `<rect x="${(d * (w + gap)).toFixed(1)}" y="${(22 - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="1.2"/>`; }).join('');
  return `<svg class="bars" width="${W}" height="22" aria-hidden="true">${r}</svg>`;
}

// weather-only points: a pill with temperature and wind
const wxOnly = PTS.filter(p => !p.score).map(p => {
  const base = V(p.x, p.y), top = base.clone(); top.y += .55;
  layer('weather').add(leader(base, top, 0x9FB0BF, .45));
  const L = label(`${esc(p.name)} <b class="tt"></b>${ARROW}<span class="ws"></span>`, 'pill', top, 75, () => flyTo(p));
  L.group = 'weather';
  return { p, base, L, tt: L.el.querySelector('.tt'), ws: L.el.querySelector('.ws'), ar: L.el.querySelector('.arrow') };
});

// sea model points: a buoy that rides the modelled waves
const buoys = SEA.map(s => {
  const base = V(s.x, s.y), grp = new THREE.Group(); grp.position.copy(base); layer('buoys').add(grp);
  const body = new THREE.Mesh(new THREE.SphereGeometry(.07, 20, 12), new THREE.MeshStandardMaterial({ color: 0xFF5D5D, emissive: 0x551515, roughness: .5 })); grp.add(body);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(.008, .008, .2, 6), new THREE.MeshBasicMaterial({ color: 0xF4F7FA })); mast.position.y = .13; body.add(mast);
  const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0x5AB0FF, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide })); ring.position.y = .01; grp.add(ring);
  const top = base.clone(); top.y += .6; layer('buoys').add(leader(base.clone().setY(.2), top, 0x5AB0FF, .5));
  const L = label(`${esc(s.name)} <b class="q">–</b>${ARROW}<span class="ws"></span>`, 'pill', top, 70, () => flyTo(s));
  L.group = 'buoys';
  return { s, body, ring, L, q: L.el.querySelector('.q'), ws: L.el.querySelector('.ws'), ar: L.el.querySelector('.arrow') };
});

// districts and waters
for (const k of S.districts) label(esc(k.name), 'vil', V(k.x, k.y, .2), 20);
for (const k of S.waters) label(`${esc(k.name)}${AR(k.ar)}`, 'wat', V(k.x, k.y, .02), 30);

// ---------- sky ----------
const sky = layer('sky');
{
  const n = 1500, p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const u = Math.random() * 6.283, v = Math.acos(Math.random() * .94); p.set([Math.sin(v) * Math.cos(u) * 150, Math.cos(v) * 150 + 2, Math.sin(v) * Math.sin(u) * 150], i * 3); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  sky.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xDDE8FF, size: 1.5, sizeAttenuation: false, transparent: true, opacity: .8, depthWrite: false, fog: false })));
}
const sunDisc = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3)),
  new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { o: { value: 1 }, px: { value: 1 } },
    vertexShader: 'uniform float px; void main(){ gl_PointSize = 90. * px; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: 'uniform float o; void main(){ float r = length(gl_PointCoord - .5); float a = smoothstep(.5, .0, r); a = a * a * .9 + smoothstep(.12, .08, r); gl_FragColor = vec4(1., .86, .6, a * o); }',
  }));
sunDisc.frustumCulled = false; sky.add(sunDisc);

// ---------- fly to a place ----------
let fly = null;
function flyTo(o) {
  const b = V(o.x, o.y, .1), dir = camera.position.clone().sub(controls.target).setY(0).normalize();
  fly = { t0: performance.now(), a: controls.target.clone(), b, ca: camera.position.clone(), cb: b.clone().addScaledVector(dir, 4.6).add(new THREE.Vector3(0, 2.8, 0)) };
  controls.autoRotate = false; $('#tgOrbit').setAttribute('aria-pressed', 'false');
  const hot = beacons.find(x => x.p === o)?.L.el || buoys.find(x => x.s === o)?.L.el || wxOnly.find(x => x.p === o)?.L.el;
  allLabels.forEach(L => L.el.classList.toggle('hot', L.el === hot));
}

// ---------- panels ----------
const EN_DAY = ms => fmtD(ms, 'en-GB', { weekday: 'short' }), AR_DAY = ms => fmtD(ms, 'ar-EG', { weekday: 'short' });
const longEN = ms => fmtD(ms, 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).replace(',', '');
const rangeEN = () => {
  const a = fmtD(FROM, 'en-GB', { weekday: 'long', day: 'numeric', ...(fmtD(FROM, 'en-GB', { month: 'long', year: 'numeric' }) !== fmtD(TO, 'en-GB', { month: 'long', year: 'numeric' }) ? { month: 'long' } : {}) }).replace(',', '');
  return `${a} to ${fmtD(TO, 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).replace(',', '')}`;
};
const rangeAR = () => `من ${fmtD(FROM, 'ar-EG', { weekday: 'long', day: 'numeric', month: 'long' })} إلى ${fmtD(TO, 'ar-EG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
const daysAR = n => n === 1 ? 'يوم واحد' : n === 2 ? 'يومان' : n <= 10 ? `${n} أيام` : `${n} يومًا`;
const what = isForecast ? 'forecast' : 'weather';
$('#lede').textContent = `${rangeEN()}, hour by hour: ${num(buildings.N)} buildings and their shadows, outdoor comfort at ${SCORED.length} places, ${what} at ${PTS.length} model points${hasSea ? ', ' + S.sea_phrase : ''}${hasAir ? ' and the air' : ''}. The sun shines from its true position.`;
$('#ledeAr').textContent = `${rangeAR()}، ساعة بساعة: مباني المدينة وظلالها، ومؤشر الراحة في الهواء الطلق في ${SCORED.length} موقعًا، و${isForecast ? 'توقعات الطقس' : 'الطقس'} في ${PTS.length} نقطة من النموذج${hasSea ? '، ' + S.sea_phrase_ar : ''}${hasAir ? '، وجودة الهواء' : ''}. الشمس تضيء من موقعها الحقيقي.`;
if (sourceNote) { $('#notice').textContent = sourceNote; $('#notice').hidden = false; }
document.title = DAYS === 7 ? `One week in ${S.name}` : `${DAYS} days in ${S.name}`;
if (DAYS !== 7) { $('#title h1').textContent = `${DAYS} days in ${S.name}`; $('#title .sub span').textContent = `${daysAR(DAYS)} في ${S.name_ar}`; }
{
  const st = S.stats, [oh, of, ras, def] = st.by_source, ck = st.check;
  const tail = `Median height ${num(st.median_m)} m, one building in ten above ${num(st.p90_m)} m, the tallest ${num(st.max_m)} m; together about ${num(st.floor_km2)} km² of floor on ${num(st.footprint_km2)} km² of ground.`;
  $('#nBld').textContent = S.heights.source === 'open_buildings'
    ? `${num(st.buildings)} footprints of 20 m² or more from Overture Maps. Overture carries a height for only ${num(oh)} of them and a floor count for ${num(of)} more (taken at ${FLOOR} m a storey), so ${num(ras)} heights are read from Google's Open Buildings 2.5D raster for ${S.heights.epoch}, itself a model run on Sentinel-2 imagery: the height kept is the 90th percentile of the 2 m cells under the footprint. ` +
      (ck.n ? `Against the ${num(ck.n)} buildings where OpenStreetMap gives a height or a floor count, that raster is off by ${num(ck.mae, 1)} m on average, with a bias of ${num(ck.bias, 1)} m. ` : '') +
      `The ${num(def)} footprints the raster does not see as built, most of them small, are drawn one storey high. ${tail}`
    : `${num(st.buildings)} footprints of 20 m² or more from Overture Maps. OpenStreetMap gives a height for ${num(oh)} of them and a floor count for ${num(of)} more (taken at ${FLOOR} m a storey). Google's height raster has no tiles here, so the other ${num(ras)} take the average building height of their 90 m cell in GHSL (GHS-BUILT-H ${S.heights.epoch}, a European Commission model run on satellite imagery): neighbours in one cell stand equally tall, and towers are flattened into the average. ` +
      (ck.n ? `Against the ${num(ck.n)} buildings where OpenStreetMap gives a value, GHSL is off by ${num(ck.mae, 1)} m on average, with a bias of ${num(ck.bias, 1)} m; one flat guess for every building would be off by ${num(ck.flat_mae, 1)} m, so GHSL ${ck.mae < ck.flat_mae ? 'adds little' : 'does no better than a guess here'}. ` : '') +
      `The ${num(def)} footprints GHSL does not see as built are drawn one storey high. ${tail}`;
  $('#nElev').textContent = S.elev == null ? ', at the height of the ground there' : `, at ${S.elev} m above sea level`;
  $('#nCells').textContent = String(CELLS);
}
$('#nRel').textContent = S.overture_release;
$('#nData').textContent = DATA.live ? `Data for ${iso(FROM)} to ${iso(TO)}, read from Open-Meteo at ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. Past days are the model archive; days from today on are forecast.`
  : `Showing the saved snapshot for ${iso(FROM)} to ${iso(TO)} (fetched ${DATA.fetched.replace('T', ' ').replace('Z', ' UTC')}).`;
$('#cumSub').innerHTML = `Hours from ${AWAKE[0]}:00 to ${AWAKE[1]}:00 with a comfort index of ${GOOD} or more, summed over ${SCORED.length} places${AR(`ساعات بين ${AWAKE[0]}:00 و${AWAKE[1]}:00 بمؤشر راحة لا يقل عن ${GOOD}، في ${SCORED.length} موقعًا`)}`;
$('#cumOf').textContent = `of ${num(TOTAL)}`;

const dayBars = $('#dayBars'); dayBars.classList.toggle('dense', DAYS > 10);
const maxDayGood = Math.max(1, ...dayGood);
const dayEls = dayGood.map((v, d) => {
  const el = document.createElement('div'); el.className = 'd'; const ms = FROM + d * DAY;
  el.innerHTML = `<i style="height:${(4 + 50 * v / maxDayGood).toFixed(1)}px"><u></u></i><span>${EN_DAY(ms)}</span><em class="ar" lang="ar">${AR_DAY(ms)}</em>`;
  el.title = `${longEN(ms)}: ${v} comfortable hours`; dayBars.appendChild(el);
  return { el, u: el.querySelector('u') };
});

const race = $('#race'); race.style.height = SCORED.length * 25 + 'px';
const raceEls = SCORED.map(p => {
  const li = document.createElement('li');
  li.innerHTML = `<span class="n"></span><i class="bar"></i><span class="nm">${esc(p.name)}</span><span class="v">0</span>`;
  li.addEventListener('click', () => flyTo(p)); race.appendChild(li);
  return { p, li, n: li.querySelector('.n'), v: li.querySelector('.v'), bar: li.querySelector('.bar') };
});
const maxTotal = Math.max(1, ...SCORED.map(p => p.total));

const pHi = PTS.find(p => p.id === S.hi), pLo = PTS.find(p => p.id === S.lo), sMain = SEA[0];
if (!hasSea) $('[data-win="sea"] .body').innerHTML = `<p class="hint">Wave model not reachable right now.${AR('نموذج الأمواج غير متاح الآن.')}</p>`;
if (!hasAir) $('[data-win="air"] .body').innerHTML = `<p class="hint">Air quality model not reachable right now.${AR('نموذج جودة الهواء غير متاح الآن.')}</p>`;

// charts: drawn once per period, a cursor line moves over them
function canvas2d(cv) {
  const r = cv?.getBoundingClientRect(), d = Math.min(devicePixelRatio, 2);
  if (!r || !r.width) return null;
  cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d);
  const g = cv.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); return { g, w: r.width, h: r.height };
}
function drawLine(g, a, w, h, lo, hi, color, fill) {
  g.beginPath(); let on = false;
  a.forEach((v, i) => { if (v == null) return; const x = i / (HOURS - 1) * w, y = h - 2 - (v - lo) / (hi - lo || 1) * (h - 5); on ? g.lineTo(x, y) : g.moveTo(x, y); on = true; });
  g.strokeStyle = color; g.lineWidth = 1.5; g.lineJoin = 'round'; g.stroke();
  if (fill) { g.lineTo(w, h); g.lineTo(0, h); g.closePath(); g.fillStyle = fill; g.fill(); }
}
function dayBands(g, w, h) {
  g.fillStyle = 'rgba(159,176,191,.07)';
  for (let i = 0; i < HOURS; i++) if (isDay(i)) g.fillRect(i / HOURS * w, 0, w / HOURS + .5, h);
}
function refLine(g, w, y) { g.setLineDash([3, 3]); g.strokeStyle = 'rgba(159,176,191,.5)'; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); g.setLineDash([]); }
function makeCharts() {
  let c = canvas2d($('#chTemp'));
  if (c) {
    const all = [...pHi.T, ...pLo.T].filter(v => v != null), lo = Math.min(...all) - 1, hi = Math.max(...all) + 1;
    dayBands(c.g, c.w, c.h);
    drawLine(c.g, pLo.T, c.w, c.h, lo, hi, COL.warm); drawLine(c.g, pHi.T, c.w, c.h, lo, hi, COL.cold);
  }
  c = canvas2d($('#chRain'));
  if (c) {
    const mx = Math.max(.5, ...meanRain), bw = Math.max(1, c.w / HOURS - .4);
    c.g.fillStyle = COL.water;
    meanRain.forEach((v, i) => { if (v <= 0) return; const hgt = Math.max(1, v / mx * (c.h - 3)); c.g.fillRect(i / HOURS * c.w, c.h - hgt, bw, hgt); });
  }
  c = hasSea && canvas2d($('#chSea'));
  if (c) {
    const hi = Math.max(1, ...sMain.hs.filter(v => v != null)) * 1.1;
    dayBands(c.g, c.w, c.h);
    drawLine(c.g, sMain.hs, c.w, c.h, 0, hi, COL.water, 'rgba(90,176,255,.16)');
  }
  c = hasAir && canvas2d($('#chAir'));
  if (c) {
    const hi = Math.max(WHO_PM25 * 1.6, ...air.pm.filter(v => v != null)) * 1.08;
    dayBands(c.g, c.w, c.h);
    drawLine(c.g, air.dust, c.w, c.h, 0, hi, 'rgba(255,182,72,.55)');
    drawLine(c.g, air.pm, c.w, c.h, 0, hi, '#EAF2F8', 'rgba(234,242,248,.1)');
    refLine(c.g, c.w, c.h - 2 - WHO_PM25 / hi * (c.h - 5));
  }
}
// timeline: day blocks with the mean comfort index by hour and the rain on top
function makeTimeline() {
  const c = canvas2d($('#tl')); if (!c) return;
  const { g, w, h } = c, mx = Math.max(.5, ...meanRain);
  for (let d = 0; d < DAYS; d++) {
    const x = d / DAYS * w, ms = FROM + d * DAY;
    g.fillStyle = 'rgba(159,176,191,.28)'; g.fillRect(x, 0, 1, h);
    if (w / DAYS > 52) { g.fillStyle = '#C6D2DD'; g.font = '11px Inter, system-ui, sans-serif'; g.fillText(`${EN_DAY(ms)} ${fmtD(ms, 'en-GB', { day: 'numeric', month: 'short' })}`, x + 5, 11); }
    else if (w / DAYS > 20 || d % 7 === 0) { g.fillStyle = '#9FB0BF'; g.font = '10px Inter, system-ui, sans-serif'; g.fillText(fmtD(ms, 'en-GB', { day: 'numeric' }), x + 3, 11); }
  }
  for (let i = 0; i < HOURS; i++) {
    const x = i / HOURS * w, bw = w / HOURS + .3, s = meanScore[i];
    if (s != null) { const hgt = 3 + 13 * s / 100, a = counted(i) ? .78 : .28; g.fillStyle = s >= GOOD ? `rgba(110,231,183,${a})` : s >= FAIR ? `rgba(255,182,72,${a})` : `rgba(255,107,107,${a})`; g.fillRect(x, h - hgt, bw, hgt); }
    if (meanRain[i] > 0) { g.fillStyle = 'rgba(90,176,255,.9)'; g.fillRect(x, 19, bw, Math.max(1, 9 * meanRain[i] / mx)); }
  }
}
const cursors = $$('.chart .cur'), tlHead = $('#tlHead');

// what stands out in the period, shown above the timeline as it passes
const beats = [];
{
  const arg = (a, f) => a.reduce((b, v, i) => v != null && (b < 0 || f(v, a[b])) ? i : b, -1);
  let i = arg(pHi.feel, (a, b) => a > b);
  if (i >= 0) beats.push({ h: i, t: `Warmest hour at ${pHi.name}: feels like ${deg(pHi.feel[i])}` });
  i = arg(pLo.T, (a, b) => a < b);
  if (i >= 0) beats.push({ h: i, t: `Coolest hour at ${pLo.name}: ${deg(pLo.T[i])}` });
  i = arg(pHi.gust, (a, b) => a > b);
  if (i >= 0 && pHi.gust[i] >= 12) beats.push({ h: i, t: `Strongest gust at ${pHi.name}: ${num(pHi.gust[i])} m/s, ${num(pHi.gust[i] * 3.6)} km/h` });
  i = arg(meanRain, (a, b) => a > b);
  if (i >= 0 && meanRain[i] >= .3) beats.push({ h: i, t: `Wettest hour: ${num(meanRain[i], 1)} mm on average over the city` });
  if (hasSea) { i = arg(sMain.hs, (a, b) => a > b); if (i >= 0 && sMain.hs[i] >= 1) beats.push({ h: i, t: `Highest sea: ${num(sMain.hs[i], 1)} m waves from the ${compass(sMain.dir[i] ?? 0)}` }); }
  if (hasAir) { i = arg(air.pm, (a, b) => a > b); if (i >= 0 && air.pm[i] >= 25) beats.push({ h: i, t: `Most fine particles: ${num(air.pm[i])} µg/m³ of PM2.5` }); }
}

// ---------- controls ----------
let t = 0, playing = !reduce, speed = 1;
const SPEEDS = [1, 2, 4, .5];
const playBtn = $('#play');
const setPlaying = v => { playing = v; playBtn.textContent = v ? 'Pause' : 'Play'; };
setPlaying(playing);
playBtn.addEventListener('click', () => setPlaying(!playing));
$('#speed').addEventListener('click', e => { speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; e.currentTarget.textContent = (speed === .5 ? '½' : speed) + '×'; });
addEventListener('keydown', e => {
  if (e.target.matches('input, button, [role="slider"]') && e.code === 'Space') return;
  if (e.code === 'Space') { e.preventDefault(); setPlaying(!playing); }
  if (e.code === 'Escape') { $('#notes').hidden = true; $('#pickerBox').hidden = true; }
});
const tlEl = $('#timeline');
const scrub = e => { const r = tlEl.getBoundingClientRect(); t = clamp((e.clientX - r.left) / r.width) * (HOURS - .01); };
tlEl.addEventListener('pointerdown', e => { tlEl.setPointerCapture(e.pointerId); scrub(e); tlEl.onpointermove = scrub; });
tlEl.addEventListener('pointerup', () => { tlEl.onpointermove = null; });
tlEl.addEventListener('keydown', e => {
  const step = e.shiftKey ? 24 : 1;
  if (e.key === 'ArrowRight') { t = Math.min(HOURS - .01, t + step); e.preventDefault(); }
  if (e.key === 'ArrowLeft') { t = Math.max(0, t - step); e.preventDefault(); }
  if (e.key === ' ') { setPlaying(!playing); e.preventDefault(); }
});
tlEl.setAttribute('aria-valuemax', String(HOURS));

// legend rows switch layers; "colour by height" starts off; a city without tramway or railway does not list them
for (const [k, lines] of [['tram', S.tram], ['rail', S.rail]]) if (!lines.length) $(`.lay[data-layer="${k}"]`).hidden = true;
const hidden = new Set(store.get('hidden', ['heightcol']));
function applyLayers() {
  for (const b of $$('.lay')) {
    const k = b.dataset.layer, on = !hidden.has(k); b.setAttribute('aria-pressed', String(on));
    if (k === 'labels') document.body.classList.toggle('nolabels', !on);
    else if (k === 'heightcol') { const want = on ? buildings.colH : buildings.colPlain; if (buildings.g.getAttribute('color') !== want) buildings.g.setAttribute('color', want); }
    else if (k === 'lights') U.uLights.value = on ? 1 : 0;
    else if (k === 'swell') U.uSwell.value = on ? 1 : 0;
    else if (layers[k]) layers[k].visible = on;
  }
  beacons.forEach(b => { b.L.off = hidden.has('beacons'); });
  allLabels.forEach(L => { if (L.group) L.off = hidden.has(L.group); });
  beacons.forEach(b => { b.tt.style.display = hidden.has('weather') ? 'none' : ''; if (b.ws) b.ws.parentElement.style.display = hidden.has('weather') ? 'none' : ''; });
}
$$('.lay').forEach(b => b.addEventListener('click', () => { const k = b.dataset.layer; hidden.has(k) ? hidden.delete(k) : hidden.add(k); store.set('hidden', [...hidden]); applyLayers(); }));
applyLayers();

// period picker: presets and a from/to range, applied by reloading with #from=…&to=…
const pickerBox = $('#pickerBox'), periodBtn = $('#period');
const shortRange = (a, b) => {
  const sameM = fmtD(a, 'en-GB', { month: 'short', year: 'numeric' }) === fmtD(b, 'en-GB', { month: 'short', year: 'numeric' });
  return `${fmtD(a, 'en-GB', sameM ? { day: 'numeric' } : { day: 'numeric', month: 'short' })}–${fmtD(b, 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
};
periodBtn.textContent = shortRange(FROM, TO) + ' ▾';
periodBtn.addEventListener('click', () => { pickerBox.hidden = !pickerBox.hidden; periodBtn.setAttribute('aria-expanded', String(!pickerBox.hidden)); });
const dFrom = $('#dFrom'), dTo = $('#dTo');
dFrom.value = iso(FROM); dTo.value = iso(TO);
dFrom.min = dTo.min = iso(today - PAST_DAYS * DAY); dFrom.max = dTo.max = iso(today + AHEAD_DAYS * DAY);
$('#pickHint').textContent = `From ${fmtD(today - PAST_DAYS * DAY, 'en-GB', { day: 'numeric', month: 'short' })} to ${fmtD(today + AHEAD_DAYS * DAY, 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, up to ${MAX_DAYS} days at a time. Days from today on are forecast.`;
const go = (a, b) => { location.hash = `from=${iso(a)}&to=${iso(b)}`; location.reload(); };
addEventListener('hashchange', () => location.reload());      // a period typed into the address bar is applied too
$$('[data-preset]').forEach(b => b.addEventListener('click', () => {
  const p = b.dataset.preset; p === 'next' ? go(today, today + 6 * DAY) : go(today - p * DAY, today - DAY);
}));
$('#apply').addEventListener('click', () => {
  let a = Date.parse(dFrom.value + 'T00:00:00Z'), b = Date.parse(dTo.value + 'T00:00:00Z');
  if (!(a <= b)) return; if ((b - a) / DAY + 1 > MAX_DAYS) b = a + (MAX_DAYS - 1) * DAY; go(a, b);
});

// notes, orbit
const notes = $('#notes');
$('#tgNotes').addEventListener('click', () => { notes.hidden = !notes.hidden; });
$('#tgLegend').addEventListener('click', () => { const w = $('#legend'); w._setMin(!w.classList.contains('is-min')); saveWins(); });
notes.querySelector('.close').addEventListener('click', () => { notes.hidden = true; });
$('#tgOrbit').addEventListener('click', e => { controls.autoRotate = !controls.autoRotate; e.currentTarget.setAttribute('aria-pressed', String(controls.autoRotate)); store.set('orbit', controls.autoRotate); });

// windows: minimise, drag by the header, double-click to send one home (state remembered per viewer)
const wins = $$('.win'), winState = store.get('win', {});
const narrow = innerWidth < 760;
const startMin = w => w.dataset.start === 'min' || (w.dataset.win === 'air' && innerHeight < 1150) || (w.dataset.win === 'sea' && innerHeight < 780) || (w.dataset.win === 'rank' && innerHeight < 700);
function saveWins() { const o = {}; wins.forEach(w => { o[w.dataset.win] = { min: w.classList.contains('is-min'), x: w.style.left || null, y: w.style.top || null }; }); store.set('win', o); }
wins.forEach(w => {
  const st = winState[w.dataset.win], btn = w.querySelector('.min');
  const setMin = v => { w.classList.toggle('is-min', v); if (w.id === 'legend') $('#tgLegend').setAttribute('aria-expanded', String(!v)); btn.textContent = v ? '+' : '−'; btn.setAttribute('aria-expanded', String(!v)); btn.setAttribute('aria-label', v ? 'Expand' : 'Minimize'); };
  w._setMin = setMin;
  setMin(narrow ? w.dataset.win !== 'score' : st ? st.min : startMin(w));
  if (st?.x && !narrow) { w.classList.add('moved'); w.style.left = st.x; w.style.top = st.y; }
  btn.addEventListener('click', e => { e.stopPropagation(); setMin(!w.classList.contains('is-min')); saveWins(); requestAnimationFrame(() => { layoutCols(); makeCharts(); }); });
  const ph = w.querySelector('.ph'); if (!ph) return;
  ph.addEventListener('pointerdown', e => {
    if (e.target.closest('button') || narrow) return;
    const r = w.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top; let moved = false;
    ph.setPointerCapture(e.pointerId);
    ph.onpointermove = ev => {
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
      if (!moved) { moved = true; w.style.width = r.width + 'px'; w.classList.add('moved'); }
      w.style.left = clamp(ev.clientX - dx, 0, innerWidth - 80) + 'px'; w.style.top = clamp(ev.clientY - dy, 0, innerHeight - 40) + 'px'; w.style.bottom = 'auto'; w.style.right = 'auto';
    };
    ph.onpointerup = () => { ph.onpointermove = ph.onpointerup = null; if (moved) saveWins(); };
  });
  ph.addEventListener('dblclick', e => { if (e.target.closest('button')) return; homeWin(w); saveWins(); });
});
function homeWin(w) { w.classList.remove('moved'); ['left', 'top', 'bottom', 'right', 'width'].forEach(k => { w.style[k] = ''; }); }
$('#tgReset').addEventListener('click', () => { wins.forEach(w => { homeWin(w); w._setMin(startMin(w)); }); store.del('win'); fly = { t0: performance.now(), a: controls.target.clone(), b: HOME.target.clone(), ca: camera.position.clone(), cb: HOME.pos.clone() }; requestAnimationFrame(() => { layoutCols(); makeCharts(); }); });
$('#tgMin').addEventListener('click', () => { const any = wins.some(w => !w.classList.contains('is-min')); wins.forEach(w => w._setMin(any)); saveWins(); requestAnimationFrame(() => { layoutCols(); makeCharts(); }); });

// the side columns start under the title and the clock, whatever height those take
function layoutCols() {
  const wide = innerWidth >= 760;
  $('.col.left').style.top = wide ? Math.round($('#title').getBoundingClientRect().bottom + 16) + 'px' : '';
  $('.col.right').style.top = wide ? Math.round($('#clock').getBoundingClientRect().bottom + 16) + 'px' : '';
}

// ---------- frame ----------
function resize() {
  const w = innerWidth, h = innerHeight; renderer.setSize(w, h); labelRenderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
  const px = renderer.getPixelRatio() * h / 900;
  [carDots, tramDots, trainDots, sparks, rain, clouds].forEach(o => { o.obj.material.uniforms.px.value = px; });
  sunDisc.material.uniforms.px.value = renderer.getPixelRatio();
}
addEventListener('resize', resize); resize();
let rsT; addEventListener('resize', () => { clearTimeout(rsT); rsT = setTimeout(() => { layoutCols(); makeCharts(); makeTimeline(); }, 150); });
layoutCols(); makeCharts(); makeTimeline();
document.fonts?.ready.then(() => { layoutCols(); makeCharts(); makeTimeline(); });

const sunCv = $('#sunarc'), sunG = sunCv.getContext('2d');
{ const d = Math.min(devicePixelRatio, 2); sunCv.width = 220 * d; sunCv.height = 46 * d; sunG.setTransform(d, 0, 0, d, 0, 0); }
function drawSunArc(d, hourOfDay) {
  const w = 220, h = 46, y0 = 36, g = sunG, yOfEl = e => y0 - e / 85 * 32; g.clearRect(0, 0, w, h);
  g.strokeStyle = 'rgba(159,176,191,.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, y0 + .5); g.lineTo(w, y0 + .5); g.stroke();
  g.save(); g.beginPath(); g.rect(0, 0, w, y0); g.clip(); g.beginPath();
  for (let m = 0; m <= 1440; m += 20) { const e = sunPos(msAt(d * 24 + m / 60), LAT0, LON0)[0], x = m / 1440 * w, y = yOfEl(e); m ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.strokeStyle = '#E8B76A'; g.lineWidth = 1.5; g.stroke(); g.restore();
  const e = sunPos(msAt(d * 24 + hourOfDay), LAT0, LON0)[0], x = hourOfDay / 24 * w, y = yOfEl(e);
  g.beginPath(); g.arc(x, clamp(y, 3, h - 3), 3.5, 0, 7); g.fillStyle = e > 0 ? '#FFD98A' : '#51606E'; g.fill();
}

const vA = new THREE.Vector3(), vB = new THREE.Vector3(), sunDir = new THREE.Vector3();
function screenAngle(base, lift, toDeg) {       // screen angle of a compass bearing at a point of the scene
  const th = toDeg * rad; vA.copy(base); vA.y += lift; vB.set(vA.x + Math.sin(th) * .3, vA.y, vA.z - Math.cos(th) * .3);
  vA.project(camera); vB.project(camera);
  return Math.atan2(-(vB.y - vA.y) * innerHeight, (vB.x - vA.x) * innerWidth);
}
// share of the buildings with a light on, by hour of the day; drawn, not counted
const LIT = [.3, .2, .12, .08, .07, .12, .2, .14, .06, .04, .04, .04, .04, .04, .04, .05, .1, .3, .52, .62, .64, .6, .52, .42];
const litAt = hod => { const i = Math.floor(hod) % 24; return lerp(LIT[i], LIT[(i + 1) % 24], hod - Math.floor(hod)); };

let last = performance.now(), raceT = 0, clutterT = 0, shownBeat = null, shadowS = 0, waveDir = null;
// a machine that cannot keep up gets a lighter picture: first fewer pixels and a smaller shadow map, then no shadows
const pace = { n: 0, sum: 0, level: 0 };
function lighten(raw) {
  if (pace.level > 1 || document.visibilityState !== 'visible' || raw > 1000) return;
  pace.sum += raw; if (++pace.n < 90) return;
  const mean = pace.sum / pace.n; pace.n = 0; pace.sum = 0;
  if (mean < 45) return;
  if (++pace.level === 1) { renderer.setPixelRatio(1); sunL.shadow.mapSize.set(2048, 2048); sunL.shadow.map?.dispose(); sunL.shadow.map = null; resize(); }
  else { sunL.castShadow = false; }
}
function frame(now) {
  requestAnimationFrame(frame);
  lighten(now - last);
  const dt = clamp((now - last) / 1000, 0, .05); last = now;
  if (playing) { t += dt * RATE * speed; if (t >= HOURS) t = 0; }
  tick(dt, now);
  controls.update();
  renderer.render(scene, camera); labelRenderer.render(scene, camera);
}

function tick(dt, now) {
  const h = Math.min(t, HOURS - .001), hi = Math.floor(h), d = Math.floor(h / 24), hod = h - d * 24, sec = now / 1000;
  const run = playing && !reduce, step = run ? dt * speed : 0;

  // sun and sky
  const [el, az] = sunPos(msAt(h), LAT0, LON0), day = smooth(el, -4, 12), er = el * rad, ar = az * rad;
  sunDir.set(Math.sin(ar) * Math.cos(er), Math.max(.02, Math.sin(er)), -Math.cos(ar) * Math.cos(er)).normalize();
  // the shadow map follows what the camera looks at and tightens as it comes closer
  const dist = camera.position.distanceTo(controls.target), s = clamp(dist * .45, 1.4, 14), sc = sunL.shadow.camera;
  sunL.target.position.set(controls.target.x, 0, controls.target.z);
  sunL.position.copy(sunL.target.position).addScaledVector(sunDir, 50);
  if (Math.abs(s - shadowS) > .02) { shadowS = s; Object.assign(sc, { left: -s, right: s, top: s, bottom: -s, near: 50 - 3 * s - 2, far: 50 + 3 * s + 2 }); sc.updateProjectionMatrix(); }
  sunL.intensity = 3.1 * smooth(el, -1, 8); sunL.color.setHSL(.09, .6, .5 + .4 * smooth(el, 0, 20));
  hemi.intensity = .5 + .4 * day; moonL.intensity = 1.0 * (1 - day);
  scene.background.copy(nightC).lerp(dayC, day); scene.fog.color.copy(scene.background);
  sky.children[0].material.opacity = .85 * (1 - day);
  sunDisc.position.set(Math.sin(ar) * Math.cos(er) * 140, Math.sin(er) * 140, -Math.cos(ar) * Math.cos(er) * 140);
  sunDisc.material.uniforms.o.value = smooth(el, -3, 2);
  renderer.toneMappingExposure = .9 + .35 * day;
  U.uTime.value = run ? U.uTime.value + dt * (.5 + .5 * speed) : U.uTime.value;
  U.uNight.value = 1 - smooth(el, -6, 5); U.uLit.value = litAt(hod);
  roadMain.material.color.setRGB(lerp(.83, 1, U.uNight.value), lerp(.86, .74, U.uNight.value), lerp(.9, .44, U.uNight.value));
  roadMain.material.opacity = lerp(.5, .85, U.uNight.value * U.uLights.value);
  if (fly) { const u = Math.min(1, (performance.now() - fly.t0) / 1400), e = u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; controls.target.lerpVectors(fly.a, fly.b, e); camera.position.lerpVectors(fly.ca, fly.cb, e); if (u >= 1) fly = null; }

  // sea: the swell travels the way the wave model says and grows with its wave height
  const hs = hasSea ? hv(sMain.hs, h) : null, wdir = hasSea ? sMain.dir[hi] : null;
  if (wdir != null) {
    const want = (wdir + 180) * rad;                // waves come from wdir, so they travel towards wdir + 180
    waveDir = waveDir == null ? want : waveDir + Math.atan2(Math.sin(want - waveDir), Math.cos(want - waveDir)) * Math.min(1, dt * 2);
    U.uWaveDir.value.set(Math.sin(waveDir), -Math.cos(waveDir));
  }
  U.uWaveAmp.value += (clamp((hs ?? .4) / 2.5) - U.uWaveAmp.value) * Math.min(1, dt * 3);
  for (const b of buoys) {
    const v = hv(b.s.hs, h), sst = hv(b.s.sst, h), dir = b.s.dir[hi], per = b.s.per[hi] || 6;
    b.body.position.y = .035 + Math.min(.12, (v ?? 0) * .03) * (.5 + .5 * Math.sin(sec * 6.283 / Math.max(2.5, per * .6)));
    b.body.rotation.z = .12 * (v ?? 0) * Math.sin(sec * 6.283 / Math.max(2.5, per * .6) + 1);
    const ph = (sec * .5) % 1, k = clamp(dist / 28, .3, 1.3) * (.12 + .5 * ph); b.ring.scale.set(k, 1, k); b.ring.material.opacity = (1 - ph) * .6 * clamp((v ?? 0) / 1.5, .2, 1);
    setText(b.q, v == null ? '–' : num(v, 1) + ' m'); setText(b.ws, sst == null ? '' : num(sst, 1) + ' °C');
    if (dir != null) b.ar.style.transform = `rotate(${screenAngle(b.L.o.position, 0, dir + 180)}rad)`;
  }

  // outdoor comfort
  const awake = counted(hi), zoom = clamp(dist / 28, .2, 1.3);      // beams and rings keep their size on screen
  for (const b of beacons) {
    const p = b.p, sv = hv(p.S, h), st = statusOf(sv), c = colOf(st), hgt = .1 + .75 * (p.dayMean[d] / 100);
    b.beam.scale.set(zoom, hgt, zoom); b.mat.uniforms.c.value.set(c); b.mat.uniforms.o.value = awake ? .8 : .35;
    b.L.o.position.y = b.base.y + hgt + b.extra;
    const pulse = awake && sv != null ? sv / 100 : 0;
    b.rings.forEach(r => { const ph = (sec * (.3 + .5 * pulse) + r.userData.ph) % 1, k = zoom * (.1 + .5 * ph * (.4 + pulse)); r.scale.set(k, 1, k); r.material.opacity = (1 - ph) * .6 * pulse; r.material.color.set(c); });
    setText(b.sc, sv == null ? '–' : String(Math.round(sv))); if (b.sc._c !== st) { b.sc._c = st; b.sc.className = 'sc ' + st; }
    if (b.st) setText(b.st, WORD[st] + (WORD_AR[st] ? ' · ' + WORD_AR[st] : ''));
    const T = hv(p.T, h); setText(b.tt, deg(T));
    if (b.ws) { const w = hv(p.ws, h); setText(b.ws, w == null ? '' : num(w, w < 10 ? 1 : 0) + ' m/s'); const wd = p.wd[hi]; if (wd != null) b.ar.style.transform = `rotate(${screenAngle(b.base, hgt, wd + 180)}rad)`; }
    b.rects.forEach((r, i) => { const dst = i > d ? 'rgba(159,176,191,.25)' : colOf(statusOf(p.dayMean[i])); if (r._f !== dst + (i === d)) { r._f = dst + (i === d); r.setAttribute('fill', dst); r.setAttribute('opacity', i === d ? 1 : i < d ? .5 : 1); } });
    if (run && awake && sv != null) { b.acc += sv / 100 * dt * speed * 7; while (b.acc >= 1) { b.acc -= 1; const th = Math.random() * 6.283, rr = Math.random() * .08; sparks.emit(b.base.x + Math.cos(th) * rr, yOf(p.roof) + .02, b.base.z + Math.sin(th) * rr, (Math.random() - .5) * .05, .2 + Math.random() * .22, (Math.random() - .5) * .05, 2.2 + Math.random(), -99); } }
  }
  sparks.step(run ? dt : 0);

  // weather: pills, wind streaks, rain and cloud over every model point
  for (const c of wxOnly) {
    const p = c.p, T = hv(p.T, h), w = hv(p.ws, h); setText(c.tt, deg(T)); setText(c.ws, w == null ? '' : num(w, w < 10 ? 1 : 0) + ' m/s');
    const wd = p.wd[hi]; if (wd != null) c.ar.style.transform = `rotate(${screenAngle(c.base, .55, wd + 180)}rad)`;
  }
  PTS.forEach((p, k) => { windNow[k][0] = hv(p.u, h) ?? 0; windNow[k][1] = hv(p.v, h) ?? 0; });
  if (layers.wind.visible) {
    for (let i = 0; i < NW; i++) {
      const q = windP[i], [u, v] = windAt(q.x, q.y), sp = Math.hypot(u, v), K = .16;
      q.x += u * K * step; q.y += v * K * step; q.life += step;
      if (q.life > q.max || Math.abs(q.x) > WKM / 2 || Math.abs(q.y) > HKM / 2) { q.x = (Math.random() - .5) * WKM; q.y = (Math.random() - .5) * HKM; q.life = 0; q.max = 4 + Math.random() * 4; }
      const k = i * 6, tail = (.16 + .07 * sp) / (sp || 1), a = Math.sin(Math.PI * clamp(q.life / q.max)) * clamp(sp / 6, .22, .55) * smooth(Math.hypot(q.x - camera.position.x, q.z - camera.position.y, -q.y - camera.position.z), 1.5, 7);      // streaks close to the eye fade out
      windPos[k] = q.x; windPos[k + 1] = q.z; windPos[k + 2] = -q.y; windPos[k + 3] = q.x - u * tail; windPos[k + 4] = q.z; windPos[k + 5] = -(q.y - v * tail);
      windAl[i * 2] = a; windAl[i * 2 + 1] = 0;
    }
    windObj.geometry.attributes.position.needsUpdate = true; windObj.geometry.attributes.a.needsUpdate = true;
  }
  if (run) for (const p of PTS) {
    const r = p.rr[hi] || 0, cc = p.cc[hi] || 0; if (r <= 0 && cc < 85) continue;
    const base = p._b || (p._b = V(p.x, p.y)), [u, v] = windAt(p.x, p.y);
    if (Math.random() < (r > 0 ? Math.min(1, .25 + r) : .08) * step * 9) { const th = Math.random() * 6.283, q = Math.sqrt(Math.random()) * 2.4; clouds.emit(base.x + Math.cos(th) * q, 1.5 + Math.random() * .5, base.z + Math.sin(th) * q, u * .03, 0, -v * .03, 5, -99); }
    if (r <= 0) continue;
    const n = Math.min(34, r * 60 * step), nn = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0);
    for (let k = 0; k < nn; k++) {
      const th = Math.random() * 6.283, q = Math.sqrt(Math.random()) * 2.5;
      rain.emit(base.x + Math.cos(th) * q, 1.3 + Math.random() * .6, base.z + Math.sin(th) * q, u * .04, -2.3 - Math.random() * .6, -v * .04, 1.2, 0);
    }
  }
  rain.step(run ? dt * speed : 0); clouds.step(run ? dt * speed : 0);

  // getting around: drawn, not counted
  const busy = rhythm(hod);
  carDots.step(step, 1.1, .12 + .88 * busy, dt);
  tramDots.step(step, .55, hod >= 5.5 || hod < 1 ? .35 + .65 * busy : 0, dt);
  trainDots.step(step, 1.4, hod >= 4.5 && hod < 23.5 ? .5 + .5 * busy : .15, dt);

  // clock
  const ms = FROM + d * DAY, hh = Math.floor(hod), mm = Math.floor((hod - hh) * 60 / 10) * 10, tm = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  setText($('#cDay'), fmtD(ms, 'en-GB', { weekday: 'long' })); setText($('#cDate'), fmtD(ms, 'en-GB', { day: 'numeric', month: 'short' }));
  setText($('#cDateAr'), fmtD(ms, 'ar-EG', { weekday: 'long', day: 'numeric', month: 'long' }));
  const phase = el > 6 ? 'day' : el > -6 ? (hod < 12 ? 'dawn' : 'dusk') : 'night';
  setText($('#cTime'), `${tm} · ${phase}${ms >= today ? ' · forecast' : ''} · UTC+${OFF[d]}`);
  const sn = sunTimes[d], len = sn.rise != null && sn.set != null ? sn.set - sn.rise : null, e0 = Math.round(el);
  setText($('#cSun'), `sunrise ${hm(sn.rise)}, sunset ${hm(sn.set)}, daylight ${len == null ? '–' : hm(len) + ' h'}, sun now ${num(e0)}°`);
  setText($('#cSunAr'), `الشروق ${hm(sn.rise)}، الغروب ${hm(sn.set)}`);
  drawSunArc(d, hod);
  const bt = beats.reduce((b, x) => Math.abs(x.h - h) < 5 && (!b || Math.abs(x.h - h) < Math.abs(b.h - h)) ? x : b, null);
  if (bt !== shownBeat) { shownBeat = bt; const be = $('#beat'); be.hidden = !bt; if (bt) { be.textContent = bt.t; be.style.animation = 'none'; void be.offsetWidth; be.style.animation = ''; } }

  // panels
  const frac = h - hi; let cum = 0;
  SCORED.forEach(p => { p.now = p.cum[hi] + p.good[hi] * frac; cum += p.now; });
  setText($('#cum'), num(Math.round(cum)));
  dayEls.forEach((x, i) => { const k = i < d ? 1 : i > d ? 0 : (() => { let g = 0, n = 0; SCORED.forEach(p => { n += p.dayGood[i]; for (let j = i * 24; j < hi; j++) g += p.good[j]; g += p.good[hi] * frac; }); return n ? g / n : 0; })(); const pc = (k * 100).toFixed(0) + '%'; if (x.u._h !== pc) { x.u._h = pc; x.u.style.height = pc; } if (x.el._n !== (i === d)) { x.el._n = i === d; x.el.classList.toggle('now', i === d); } });
  if (now - raceT > 300) {
    raceT = now;
    const order = [...raceEls].sort((a, b) => b.p.now - a.p.now || b.p.total - a.p.total);
    order.forEach((r, i) => { const y = `translateY(${i * 25}px)`; if (r.li._y !== y) { r.li._y = y; r.li.style.transform = y; } setText(r.n, String(i + 1)); setText(r.v, num(Math.round(r.p.now)) + ' h'); const w = `calc(${(r.p.now / maxTotal * 100).toFixed(1)}% - 26px)`; if (r.bar._w !== w) { r.bar._w = w; r.bar.style.width = `max(0px, ${w})`; } });
  }
  const tH = hv(pHi.T, h), tL = hv(pLo.T, h), fl = hv(pHi.feel, h), rh = hv(pHi.rh, h);
  setText($('#tHi'), tH == null ? '–' : num(tH, 1) + '°'); setText($('#tLo'), tL == null ? '–' : num(tL, 1) + '°');
  setText($('#feel'), fl == null ? '–' : `${deg(fl)} · ${rh == null ? '–' : num(rh)} %`);
  if (hasSea) {
    const sst = hv(sMain.sst, h), per = hv(sMain.per, h);
    setText($('#hsMain'), hs == null ? '–' : num(hs, 1)); setText($('#sst'), deg(sst));
    setText($('#wvFrom'), wdir == null ? '–' : `${compass(wdir)}, ${per == null ? '–' : num(per) + ' s'}`);
  }
  if (hasAir) {
    const pm = hv(air.pm, h), du = hv(air.dust, h), uv = hv(pHi.uv, h);
    setText($('#pmMain'), pm == null ? '–' : num(pm)); setText($('#dust'), du == null ? '–' : num(du) + ' µg/m³'); setText($('#uv'), uv == null ? '–' : num(uv, 1));
  }
  const pc = (h / HOURS * 100).toFixed(3) + '%'; cursors.forEach(c => { c.style.left = pc; }); tlHead.style.left = pc;
  if (tlEl._v !== hi) { tlEl._v = hi; tlEl.setAttribute('aria-valuenow', String(hi)); tlEl.setAttribute('aria-valuetext', `${fmtD(ms, 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}, ${tm}`); }

  // north arrow, scale bar and label clutter
  if (now - clutterT > 240) {
    clutterT = now;
    $('#needle').setAttribute('transform', `rotate(${90 - screenAngle(controls.target, 0, 0) / rad})`);
    const pxPerKm = innerHeight / (2 * Math.tan(camera.fov * rad / 2) * dist);
    const nice = [.1, .2, .5, 1, 2, 5, 10].find(k => k * pxPerKm >= 46) || 10;
    $('#scale i').style.width = (nice * pxPerKm).toFixed(0) + 'px'; setText($('#scale span'), nice < 1 ? nice * 1000 + ' m' : nice + ' km');
    declutter();
  }
}

// hide the labels that would sit on top of a more important one
function declutter() {
  if (hidden.has('labels')) return;
  const kept = [$('#title'), $('#clock')].map(e => e.getBoundingClientRect());
  for (const L of [...allLabels].sort((a, b) => b.prio - a.prio)) {
    if (L.off || L.el.style.display === 'none') { L.el.classList.add('hide'); continue; }
    const r = L.el.getBoundingClientRect();
    const clash = r.width === 0 || kept.some(k => r.left < k.right + 4 && r.right > k.left - 4 && r.top < k.bottom + 3 && r.bottom > k.top - 3);
    L.el.classList.toggle('hide', clash); if (!clash) kept.push(r);
  }
}

tick(0, performance.now());
started = true;
$('#loading').classList.add('done');
requestAnimationFrame(frame);
window.__city = { seek: h => { t = clamp(h, 0, HOURS - .01); }, play: setPlaying, get t() { return t; }, HOURS, camera, controls, renderer, live: DATA.live, cells: CELLS, tris: buildings.tris, flyTo: id => flyTo(PTS.find(p => p.id === id) || SEA.find(p => p.id === id)) };
