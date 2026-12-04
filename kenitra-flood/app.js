/* Kenitra Flood Simulator: the page.
 *
 * Loads the terrain built by pipeline/ (GEM-15 with the Sebou filled back
 * in), sets up the flow solver (sim-gpu.js, or sim-cpu-view.js without
 * WebGL2 float targets), and wires the scenario controls, the map and the
 * charts to it.
 */

import { decodeTerrain, buildGrid, buildModel, startDepth, inflowAt, seaAt, rainAt, scenarioEnd, KIND } from './sim-core.js';
import { FloodGPU } from './sim-gpu.js';
import { FloodCPUView } from './sim-cpu-view.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, text) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
};
const fmt = (v, d = 0) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const clock = (t) => { const m = Math.round(t / 60); return `T+${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const hrs = (h) => (h >= 48 && h % 24 === 0 ? `${h / 24} days` : `${h} h`);

/* ── scenarios ───────────────────────────────────────────────────────── */

const BASE = { base: 300, peak: 3500, lead: 3, rise: 12, hold: 24, fall: 24, tail: 12, sea: 0, tideRange: 0, tidePeriod: 12.42, rain: 0, rainStart: 3, rainHours: 3 };
const PRESETS = [
  { id: 'f2010', name: 'February 2010', tag: '3,500 m³/s', set: { peak: 3500, base: 300 },
    note: 'The peak measured at the Oulad Berjal bridge in February 2010 (Lebunetel et al., 2014). Here it enters 46 km of river further up, so the Gharb plain takes its share first: compare the two lines below.' },
  { id: 'tide', name: '2010 on a spring tide', tag: '3,500 m³/s · 3.4 m tide', set: { peak: 3500, base: 300, tideRange: 3.4 },
    note: 'The same flood meeting an exceptional spring tide at Mehdia (3.4 m range, 12 h 25 min).' },
  { id: 'bank', name: 'Bankfull test', tag: '1,500 m³/s', set: { peak: 1500, base: 300 },
    note: 'In the 2010 study the main overflows near Kenitra began below 1,500 m³/s. Does the river hold it here?' },
  { id: 'extreme', name: 'Extreme flood', tag: '6,000 m³/s', set: { peak: 6000, base: 500, hold: 36 },
    note: 'A flood well beyond 2010, to see where the water goes when the plain is full.' },
  { id: 'rain', name: 'Cloudburst', tag: '40 mm/h for 3 h', set: { peak: 300, base: 300, rise: 2, hold: 6, fall: 4, rain: 40, rainHours: 3, lead: 1, rainStart: 1 },
    note: 'No river flood: 120 mm of rain in three hours on the city and the plain, with nowhere to soak in.' },
  { id: 'sea', name: 'Sea 1 m higher', tag: '3,500 m³/s · sea +1 m', set: { peak: 3500, base: 300, sea: 1 },
    note: 'The 2010 flood against a sea standing one metre higher.' },
];

const S = { ...BASE, ...PRESETS[0].set };          // the scenario being run
const M = { dem: 'gem15', res: 30, depth: 6 };       // the model being run
const V = { mode: 0, base: 'terrain', speed: 0 };    // the view

const RAMPS = {
  blue: ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#1b64be', '#0e3d7e'],
  orange: ['#fde0cc', '#f9b58c', '#f58a52', '#e76624', '#b94a12', '#7d2f08'],
  aqua: ['#c9f2e7', '#8fe0cc', '#4fc7ad', '#00a888', '#007f68', '#00574a'],
};
const rampFloats = (name) => new Float32Array(RAMPS[name].flatMap((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)));
const MODES = [
  { ramp: 'blue', legend: () => rampLegend('blue', 'Water depth', ['0.1', '0.5', '1', '2', '4 m +'], [0.16, 0.35, 0.5, 0.71, 1]) },
  { ramp: 'blue', legend: () => rampLegend('blue', 'Deepest water so far', ['0.1', '0.5', '1', '2', '4 m +'], [0.16, 0.35, 0.5, 0.71, 1]) },
  { ramp: 'blue', legend: () => swatchLegend('Hazard', [['var(--haz-low)', 'Low: under 0.5 m and 0.5 m/s'], ['var(--haz-mid)', 'Moderate'], ['var(--haz-high)', 'High: over 1 m or 1 m/s']]) },
  { ramp: 'orange', legend: () => rampLegend('orange', 'Flow speed', ['0', '0.5', '1', '1.5', '2', '2.5 m/s +'], [0, 0.2, 0.4, 0.6, 0.8, 1]) },
  { ramp: 'aqua', legend: () => rampLegend('aqua', 'When the water arrived', ['just now', '', '', '', '', 'first'], [0, 0.2, 0.4, 0.6, 0.8, 1]) },
];

/* ── state ───────────────────────────────────────────────────────────── */

const state = {
  meta: null, ctx: null, src: null, grid: null, model: null, sim: null, map: null,
  running: false, end: scenarioEnd(S), stepsPerFrame: 8, simRate: 0,
  history: [], gauges: [], probe: null, lastStats: null, lastHist: -1e9, engine: 'gpu',
};
const canvases = { gpu: el('canvas'), cpu: el('canvas') };
// a graphics card that runs out of memory drops the context: come back on a coarser grid
canvases.gpu.addEventListener('webglcontextlost', (e) => { e.preventDefault(); state.running = false; });
canvases.gpu.addEventListener('webglcontextrestored', () => {
  if (M.res < 60) M.res *= 2;
  rebuild();
  $('#run-note').textContent = `The graphics card ran out of room. Restarted on the ${M.res} m grid.`;
});

/* ── loading ─────────────────────────────────────────────────────────── */

async function pixels(url) {
  const blob = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = el('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
  g.drawImage(bmp, 0, 0);
  return g.getImageData(0, 0, bmp.width, bmp.height).data;
}

function boot(msg) {
  let b = $('.boot');
  if (!msg) { b?.remove(); return; }
  if (!b) { b = el('div', { class: 'boot' }); document.body.append(b); }
  b.textContent = msg;
}

async function load() {
  boot('LOADING THE GEM-15 TERRAIN OF KENITRA …');
  const j = (u) => fetch(u).then((r) => r.json());
  const [meta, ctx, places, check, terrain, cover, glo] = await Promise.all([
    j('data/meta.json'), j('data/context.json'), j('data/places.geojson'), j('data/check_mrrpy.json').catch(() => null),
    pixels('data/terrain.png'), pixels('data/cover.png'), pixels('data/glo30.png'),
  ]);
  Object.assign(state, { meta, ctx, places, check });
  state.src = decodeTerrain(meta, terrain, cover, glo);
  // ?engine=cpu, ?res=60|30|15 and ?depth=… override the defaults
  const url = new URLSearchParams(location.search);
  state.engine = FloodGPU.supported() && url.get('engine') !== 'cpu' ? 'gpu' : 'cpu';
  if (state.engine === 'cpu') M.res = 60;
  if ([15, 30, 60].includes(+url.get('res'))) M.res = +url.get('res');
  if (url.has('depth') && +url.get('depth') >= 0) M.depth = Math.min(14, +url.get('depth'));
  initMap();
  initControls();
  initAbout();
  rebuild();
  if (state.engine === 'gpu' && !url.has('res') && M.res < 60 && msPerStep() > 2.5) {
    M.res = 60; rebuild();
    $('#run-note').textContent = 'Grid set to 60 m to keep the flood moving on this device. Finer grids are under Model.';
  }
  boot(null);
  requestAnimationFrame(frame);
}

/* ── model and solver ────────────────────────────────────────────────── */

function rebuild() {
  if (M.dem === 'glo30' && M.res === 15) M.res = 30;
  state.grid = buildGrid(state.meta, state.src, M);
  state.model = buildModel(state.meta, state.grid, M);
  state.h0 = startDepth(state.model, seaAt(S, 0));
  const g = state.grid, args = { nx: g.nx, ny: g.ny, dx: g.dx, z: state.model.z, n: g.n, code: state.model.code, h0: state.h0, bld: g.bld };
  state.sim?.dispose();
  state.sim = null;
  if (state.engine === 'gpu') {
    try { state.sim = new FloodGPU(canvases.gpu, args); }
    catch (e) {
      console.warn('GPU solver unavailable at this grid size:', e.message);
      if (M.res < 60) { M.res *= 2; return rebuild(); }
      state.engine = 'cpu';
    }
  }
  if (!state.sim) { if (M.res < 60) { M.res = 60; return rebuild(); } state.sim = new FloodCPUView(canvases.cpu, args); }
  state.gaugeCells = state.ctx.gauges.map((q) => Math.floor(q.row / g.factor) * g.nx + Math.floor(q.col / g.factor));
  const br = state.ctx.gauges.find((q) => q.id === 'bridge'), c = Math.floor(br.col / g.factor), k = Math.round(450 / g.dx);
  state.section = [Math.floor(br.row / g.factor), Math.max(0, c - k), Math.min(g.nx - 1, c + k)];   // the river and 450 m either side
  attachCanvas();
  resetRun();
  syncModelUI();
}

/** Milliseconds one step takes here (a short trial run, then back to the start). */
function msPerStep() {
  const sim = state.sim;
  sim.advance(1e9, forceAt, 6); sim.stats();                 // compile and warm up
  const t0 = performance.now();
  sim.advance(1e9, forceAt, 30); sim.stats();
  const ms = (performance.now() - t0) / 30;
  sim.reset(state.h0);
  seaTrack.level = null; seaTrack.t = 0;
  return ms;
}

function resetRun() {
  state.h0 = startDepth(state.model, seaAt(S, 0));
  state.sim.reset(state.h0);
  seaTrack.level = null; seaTrack.t = 0;
  state.restart = false;
  state.running = false;
  state.history = [];
  state.lastHist = -1e9;
  state.end = scenarioEnd(S);
  state.stepsPerFrame = 8;
  state.peakQb = 0;
  setRunning(false);
  applyView();
  state.sim.render();
  refresh(true);
}

// The sea follows its setting at no more than 1 m in 10 minutes, so that moving
// the slider in the middle of a run does not send a wall of water up the estuary.
const seaTrack = { level: null, t: 0 };
function forceAt(t) {
  const target = seaAt(S, t), k = seaTrack;
  if (k.level === null) k.level = target;
  else if (t > k.t) { const lim = (t - k.t) / 600; k.level += Math.max(-lim, Math.min(lim, target - k.level)); }
  k.t = Math.max(k.t, t);
  return { q: inflowAt(S, t), sea: k.level, rain: rainAt(S, t) };
}

function setRunning(on) {
  state.running = on;
  const b = $('#btn-run');
  b.setAttribute('aria-pressed', on);
  const t = state.sim.t;
  b.textContent = on ? '❚❚ Pause' : t <= 0 ? '▶ Run flood' : t >= state.end - 1 ? '▶ Run 12 h more' : '▶ Resume';
}

/* ── the frame loop ──────────────────────────────────────────────────── */

let lastFrame = 0, lastUi = 0, rateT = 0, rateSim = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const sim = state.sim;
  if (!sim) return;
  const dtFrame = Math.min(100, now - lastFrame || 16);
  lastFrame = now;
  if (state.running) {
    const t0 = performance.now(), s0 = sim.t;
    const cap = V.speed ? sim.t + (V.speed * dtFrame) / 1000 : Infinity;
    // never more than half an hour of flood between two looks at the deepest water (it sets the time step)
    const most = Math.max(1, Math.min(Math.round(state.stepsPerFrame), Math.floor(1800 / sim.timeStep())));
    const n = sim.advance(Math.min(state.end, cap), forceAt, most);
    state.lastStats = sim.stats();                // one small read-back: also waits for the GPU
    const ms = performance.now() - t0;
    // keep each frame near 24 ms of solver work
    if (n >= most) state.stepsPerFrame = Math.min(4000, Math.max(1, state.stepsPerFrame * Math.min(1.5, Math.max(0.5, 24 / Math.max(ms, 1)))));
    rateSim += sim.t - s0;
    if (now - rateT > 500) { state.simRate = rateSim / ((now - rateT) / 1000); rateT = now; rateSim = 0; }
    record();
    sim.render();
    if (sim.t >= state.end - 1e-6) { setRunning(false); $('#run-note').textContent = 'End of the scenario. Run 12 h more to watch the water drain, or reset.'; }
  }
  if (now - lastUi > 200) { lastUi = now; refresh(false); }
}

function record() {
  const sim = state.sim, st = state.lastStats;
  if (sim.t - state.lastHist < 300 && state.history.length) return;       // every 5 minutes of flood
  state.lastHist = sim.t;
  const stage = state.gaugeCells.map((i) => state.model.z[i] + sim.probe(i).h);
  const qb = sim.flowSouth(...state.section);
  state.peakQb = Math.max(state.peakQb, qb);
  state.history.push({ t: sim.t, area: st.area / 1e6, stage, qb });
}

/* ── map ─────────────────────────────────────────────────────────────── */

const BASEMAPS = {
  sat: { tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], maxzoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
  dark: { tiles: ['a', 'b', 'c', 'd'].map((s) => `https://${s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png`), maxzoom: 19, attribution: '© <a href="https://carto.com/attributions">CARTO</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' },
};

function initMap() {
  const c = state.meta.corners;                     // NW, NE, SE, SW
  const lons = c.map((p) => p[0]), lats = c.map((p) => p[1]);
  const bounds = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
  const map = (state.map = new maplibregl.Map({
    container: 'map',
    style: {
      version: 8,
      sources: Object.fromEntries(Object.entries(BASEMAPS).map(([k, b]) => [`bm-${k}`, { type: 'raster', tiles: b.tiles, tileSize: 256, maxzoom: b.maxzoom, attribution: b.attribution }])),
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#0b1112' } },
        { id: 'bm-sat', type: 'raster', source: 'bm-sat', layout: { visibility: 'none' }, paint: { 'raster-saturation': -0.25, 'raster-brightness-max': 0.8 } },
        { id: 'bm-dark', type: 'raster', source: 'bm-dark', layout: { visibility: 'none' } },
      ],
    },
    bounds, fitBoundsOptions: { padding: fitPadding() }, maxZoom: 16.5, minZoom: 9, dragRotate: false, pitchWithRotate: false,
    maxBounds: [[bounds[0][0] - 0.35, bounds[0][1] - 0.25], [bounds[1][0] + 0.35, bounds[1][1] + 0.25]],
    attributionControl: { compact: true, customAttribution: 'Terrain: GEM-15 © Google (CC BY 4.0) · Buildings, places: Overture Maps · Land cover: ESA WorldCover' },
  }));
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  map.on('click', (e) => probeAt(e.lngLat));
  map.getCanvas().style.cursor = 'crosshair';
  const far = () => document.body.classList.toggle('zoom-far', map.getZoom() < 12.2);
  map.on('zoom', far); far();

  // place names: towns always, neighbourhoods when zoomed in
  for (const f of state.places.features) {
    const p = f.properties, town = p.kind === 'locality';
    if (p.kind === 'localadmin' || p.kind === 'microhood') continue;
    const e = el('div', { class: `place ${town ? 'town' : 'hood'}` }, p.name);
    new maplibregl.Marker({ element: e }).setLngLat(f.geometry.coordinates).addTo(map);
  }
  // gauges on the river
  state.gaugeMarks = state.ctx.gauges.map((q) => {
    const e = el('div', { class: 'gmark' });
    e.append(el('i'), el('span', {}, '–'));
    new maplibregl.Marker({ element: e, anchor: 'top', offset: [0, -5] }).setLngLat([q.lon, q.lat]).addTo(map);
    return e.lastChild;
  });
  // where the river comes in
  const inf = state.meta.inflow, m = state.meta;
  const u = (inf.cols[0] + inf.cols[1]) / 2 / m.nx, v = (inf.rows[0] + inf.rows[1]) / 2 / m.ny;
  new maplibregl.Marker({ element: el('div', { class: 'inmark' }, 'Sebou inflow ↓'), anchor: 'bottom', offset: [0, 22] }).setLngLat(quad(u, v)).addTo(map);
  state.mapReady = new Promise((res) => map.once('load', res));
}

const fitPadding = () => (innerWidth > 860 ? { top: 64, bottom: 70, left: 300, right: 372 } : { top: 100, bottom: 100, left: 10, right: 10 });

/** Position (lon, lat) of grid fraction (u, v): the same four-corner mapping the map uses for the picture. */
function quad(u, v) {
  const [nw, ne, se, sw] = state.meta.corners.map((p) => maplibregl.MercatorCoordinate.fromLngLat(p));
  const x = (1 - u) * (1 - v) * nw.x + u * (1 - v) * ne.x + u * v * se.x + (1 - u) * v * sw.x;
  const y = (1 - u) * (1 - v) * nw.y + u * (1 - v) * ne.y + u * v * se.y + (1 - u) * v * sw.y;
  return new maplibregl.MercatorCoordinate(x, y).toLngLat();
}

/** Grid fraction (u, v) of a map position (inverse of quad, by Newton steps). */
function unquad(lngLat) {
  const [nw, ne, se, sw] = state.meta.corners.map((p) => maplibregl.MercatorCoordinate.fromLngLat(p));
  const p = maplibregl.MercatorCoordinate.fromLngLat(lngLat);
  let u = 0.5, v = 0.5;
  for (let k = 0; k < 6; k++) {
    const fx = (1 - u) * (1 - v) * nw.x + u * (1 - v) * ne.x + u * v * se.x + (1 - u) * v * sw.x - p.x;
    const fy = (1 - u) * (1 - v) * nw.y + u * (1 - v) * ne.y + u * v * se.y + (1 - u) * v * sw.y - p.y;
    const xu = (1 - v) * (ne.x - nw.x) + v * (se.x - sw.x), xv = (1 - u) * (sw.x - nw.x) + u * (se.x - ne.x);
    const yu = (1 - v) * (ne.y - nw.y) + v * (se.y - sw.y), yv = (1 - u) * (sw.y - nw.y) + u * (se.y - ne.y);
    const det = xu * yv - xv * yu;
    u -= (fx * yv - fy * xv) / det; v -= (fy * xu - fx * yu) / det;
  }
  return [u, v];
}

async function attachCanvas() {
  await state.mapReady;
  const map = state.map, canvas = canvases[state.sim.kindName];
  if (state.attached === canvas) return;
  if (map.getLayer('flood')) map.removeLayer('flood');
  if (map.getSource('flood')) map.removeSource('flood');
  map.addSource('flood', { type: 'canvas', canvas, coordinates: state.meta.corners, animate: true });
  map.addLayer({ id: 'flood', type: 'raster', source: 'flood', paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' } });
  state.attached = canvas;
}

function applyView() {
  const sim = state.sim;
  if (!sim) return;
  sim.view.mode = V.mode;
  sim.view.ramp = rampFloats(MODES[V.mode].ramp);
  sim.view.terrain = V.base === 'terrain' ? 1 : 0;
  sim.view.waterAlpha = V.base === 'terrain' ? 0.95 : 0.8;
  if (state.map?.getLayer('bm-sat')) for (const k of Object.keys(BASEMAPS)) state.map.setLayoutProperty(`bm-${k}`, 'visibility', V.base === k ? 'visible' : 'none');
  $('#legend').replaceChildren(...MODES[V.mode].legend());
  sim.render();
}

function rampLegend(name, title, ticks, pos) {
  const bar = el('div', { class: 'bar' });
  const r = el('div', { class: 'ramp' });
  r.style.background = `linear-gradient(90deg, ${RAMPS[name].join(',')})`;
  const t = el('div', { class: 'ticks' });
  t.style.position = 'relative'; t.style.height = '12px';
  ticks.forEach((s, i) => { const k = el('span', {}, s); k.style.cssText = `position:absolute;left:${pos[i] * 100}%;transform:translateX(${i === ticks.length - 1 ? '-100%' : i ? '-50%' : '0'})`; t.append(k); });
  bar.append(r, t);
  return [el('span', {}, title), bar];
}

function swatchLegend(title, items) {
  return [el('span', {}, title), ...items.map(([c, label]) => { const s = el('span', { class: 'sw' }); const i = el('i'); i.style.setProperty('--c', c); s.append(i, document.createTextNode(label)); return s; })];
}

/* ── probe ───────────────────────────────────────────────────────────── */

function probeAt(lngLat) {
  const [u, v] = unquad(lngLat), g = state.grid;
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return;
  const c = Math.floor(u * g.nx), r = Math.floor(v * g.ny);
  state.probe = { i: r * g.nx + c, lngLat };
  state.probeMark?.remove();
  state.probeMark = new maplibregl.Marker({ element: el('div', { class: 'pmark' }) }).setLngLat(lngLat).addTo(state.map);
  if (innerWidth <= 860) togglePanel('results', true);
  refresh(true);
}

function drawProbe() {
  const card = $('#card-probe');
  if (!state.probe) { card.hidden = true; return; }
  const g = state.grid, i = state.probe.i, p = state.sim.probe(i), kind = g.kind[i];
  const what = kind === KIND.SEA ? 'Sea' : kind === KIND.RIVER ? 'Oued Sebou' : kind === KIND.CANAL ? 'Canal' : kind === KIND.POND ? 'Pond or merja' : 'Land';
  const rows = [
    [kind === KIND.LAND ? 'Ground level' : 'Bed level', `${fmt(state.model.z[i], 2)} m`],
    ['Water depth now', `${fmt(p.h, 2)} m`],
    ['Water level now', p.h > 0.005 ? `${fmt(state.model.z[i] + p.h, 2)} m` : 'dry'],
    ['Deepest so far', `${fmt(p.hMax, 2)} m`],
    ['Fastest flow so far', `${fmt(p.vMax, 2)} m/s`],
    ['Water arrived', kind !== KIND.LAND ? 'always wet' : p.tWet >= 0 ? clock(p.tWet) : 'not reached'],
    ['Buildings in this cell', fmt(g.bld[i])],
  ];
  card.hidden = false;
  const h = el('h3', {}, `Point: ${what} `);
  const close = el('button', { 'aria-label': 'Clear the point' }, '✕');
  close.onclick = () => { state.probe = null; state.probeMark?.remove(); drawProbe(); };
  h.append(el('small', {}, `${state.probe.lngLat.lat.toFixed(4)}° N, ${Math.abs(state.probe.lngLat.lng).toFixed(4)}° W`), close);
  const kv = el('div', { class: 'kvs' });
  for (const [a, b] of rows) kv.append(el('span', {}, a), el('b', {}, b));
  card.replaceChildren(h, kv);
}

/* ── charts (2D canvas, one series each) ─────────────────────────────── */

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

function niceTicks(lo, hi, n = 4) {
  const span = hi - lo || 1, step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

/**
 * Line chart.  o: {x: [], series: [{y: [], color}], xmin, xmax, ymin, ymax, yfmt, xfmt, cursor, fill, xTicks}.
 * Registers hover on first draw.  Returns nothing.
 */
function lineChart(canvas, o) {
  if (!canvas.dataset.h) canvas.dataset.h = canvas.getAttribute('height');      // setting canvas.height rewrites the attribute
  const dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = +canvas.dataset.h;
  if (!w) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); canvas.style.height = `${h}px`; }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const pad = { l: o.padL ?? 38, r: o.padR ?? 8, t: 8, b: o.noX ? 4 : 18 };
  const X = (v) => pad.l + ((v - o.xmin) / (o.xmax - o.xmin || 1)) * (w - pad.l - pad.r);
  const Y = (v) => h - pad.b - ((v - o.ymin) / (o.ymax - o.ymin || 1)) * (h - pad.t - pad.b);
  g.font = `10px ${css('--mono')}`;
  g.textBaseline = 'middle';
  if (!o.bare) {
    for (const v of niceTicks(o.ymin, o.ymax, 3)) {
      g.strokeStyle = css('--grid'); g.lineWidth = 1;
      g.beginPath(); g.moveTo(pad.l, Math.round(Y(v)) + 0.5); g.lineTo(w - pad.r, Math.round(Y(v)) + 0.5); g.stroke();
      g.fillStyle = css('--ink-3'); g.textAlign = 'right';
      g.fillText(o.yfmt ? o.yfmt(v) : fmt(v), pad.l - 5, Y(v));
    }
    g.strokeStyle = css('--axis');
    g.beginPath(); g.moveTo(pad.l, h - pad.b + 0.5); g.lineTo(w - pad.r, h - pad.b + 0.5); g.stroke();
    if (!o.noX) {
      g.textBaseline = 'top';
      const ticks = (o.xTicks || niceTicks(o.xmin, o.xmax, 5)).filter((v) => X(v) <= w - 26);      // no label squeezed against the right edge
      ticks.forEach((v, i) => { g.textAlign = i === 0 ? 'left' : 'center'; g.fillStyle = css('--ink-3'); g.fillText(o.xfmt ? o.xfmt(v) : fmt(v), X(v), h - pad.b + 5); });
    }
  }
  for (const s of o.series) {
    if (!s.y.length) continue;
    g.beginPath();
    let pen = false;
    s.y.forEach((v, i) => { if (v == null) { pen = false; return; } if (pen) g.lineTo(X(o.x[i]), Y(v)); else { g.moveTo(X(o.x[i]), Y(v)); pen = true; } });
    g.strokeStyle = s.color; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
    if (o.fill) {
      g.lineTo(X(o.x[s.y.length - 1]), Y(o.ymin)); g.lineTo(X(o.x[0]), Y(o.ymin)); g.closePath();
      g.globalAlpha = 0.14; g.fillStyle = s.color; g.fill(); g.globalAlpha = 1;
    }
  }
  if (o.cursor != null && o.cursor >= o.xmin && o.cursor <= o.xmax) {
    g.strokeStyle = css('--gold'); g.lineWidth = 1;
    g.beginPath(); g.moveTo(Math.round(X(o.cursor)) + 0.5, pad.t - 4); g.lineTo(Math.round(X(o.cursor)) + 0.5, h - pad.b); g.stroke();
  }
  const hov = canvas._hover;
  if (hov != null && o.x.length) {
    g.strokeStyle = css('--axis'); g.lineWidth = 1;
    g.beginPath(); g.moveTo(Math.round(X(o.x[hov])) + 0.5, pad.t); g.lineTo(Math.round(X(o.x[hov])) + 0.5, h - pad.b); g.stroke();
    for (const s of o.series) if (s.y[hov] != null) { g.beginPath(); g.arc(X(o.x[hov]), Y(s.y[hov]), 4, 0, 7); g.fillStyle = s.color; g.fill(); g.strokeStyle = css('--panel-solid'); g.lineWidth = 2; g.stroke(); }
  }
  canvas._o = o; canvas._X = X;
  if (!canvas._wired && !o.bare) wireHover(canvas);
}

function wireHover(canvas) {
  canvas._wired = true;
  const tip = $('#tip');
  const show = (idx, cx, cy) => {
    const o = canvas._o;
    canvas._hover = idx;
    const head = el('div', { class: 'h' }, o.tipHead ? o.tipHead(o.x[idx]) : String(o.x[idx]));
    const rows = o.series.filter((s) => s.y[idx] != null).map((s) => { const r = el('div', { class: 'r' }); const k = el('i'); k.style.setProperty('--c', s.color); r.append(k, el('b', {}, s.tip ? s.tip(s.y[idx]) : fmt(s.y[idx], 2)), document.createTextNode(s.name || '')); return r; });
    tip.replaceChildren(head, ...rows);
    tip.hidden = false;
    const bw = tip.offsetWidth, bh = tip.offsetHeight;
    tip.style.left = `${Math.min(innerWidth - bw - 8, Math.max(8, cx + 12))}px`;
    tip.style.top = `${Math.max(8, cy - bh - 10)}px`;
    lineChart(canvas, o);
  };
  const hide = () => { canvas._hover = null; tip.hidden = true; if (canvas._o) lineChart(canvas, canvas._o); };
  const nearest = (px) => { const o = canvas._o; let best = 0, bd = Infinity; o.x.forEach((v, i) => { const d = Math.abs(canvas._X(v) - px); if (d < bd) { bd = d; best = i; } }); return best; };
  canvas.addEventListener('pointermove', (e) => { if (!canvas._o?.x.length) return; const r = canvas.getBoundingClientRect(); show(nearest(e.clientX - r.left), e.clientX, e.clientY); });
  canvas.addEventListener('pointerleave', hide);
  canvas.addEventListener('blur', hide);
  canvas.addEventListener('keydown', (e) => {
    const o = canvas._o;
    if (!o?.x.length || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const step = Math.max(1, Math.round(o.x.length / 40));
    const i = Math.min(o.x.length - 1, Math.max(0, (canvas._hover ?? 0) + (e.key === 'ArrowRight' ? step : -step)));
    const r = canvas.getBoundingClientRect();
    show(i, r.left + canvas._X(o.x[i]), r.top + 10);
  });
}

function drawHydro() {
  const n = 160, endH = state.end / 3600, x = [], y = [];
  for (let i = 0; i <= n; i++) { x.push((i / n) * endH); y.push(inflowAt(S, x[i] * 3600)); }
  // what has reached the Oulad Berjal bridge so far, on the same time grid
  const H = state.history, yb = [];
  for (let i = 0, k = 0; i <= n; i++) {
    const t = x[i] * 3600;
    if (!H.length || t > H[H.length - 1].t) { yb.push(null); continue; }
    while (k < H.length - 2 && H[k + 1].t < t) k++;
    const a = H[k], b = H[Math.min(k + 1, H.length - 1)], f = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
    yb.push(a.qb + (b.qb - a.qb) * f);
  }
  lineChart($('#chart-hydro'), {
    x, series: [{ y, color: css('--s1'), name: ' m³/s in at the north edge', tip: (v) => fmt(v) },
                { y: yb, color: css('--s2'), name: ' m³/s passing the bridge', tip: (v) => fmt(v) }],
    xmin: 0, xmax: endH, ymin: 0, ymax: Math.max(1000, Math.max(...y, state.peakQb || 0) * 1.08),
    xfmt: (v) => `${fmt(v)} h`, tipHead: (v) => clock(v * 3600), cursor: state.sim ? state.sim.t / 3600 : 0,
  });
}

function drawArea() {
  const hst = state.history, x = hst.map((p) => p.t / 3600), y = hst.map((p) => p.area);
  lineChart($('#chart-area'), {
    x, series: [{ y, color: css('--s1'), name: ' km² under water', tip: (v) => fmt(v, 1) }], fill: true,
    xmin: 0, xmax: state.end / 3600, ymin: 0, ymax: Math.max(5, Math.max(0, ...y) * 1.15),
    xfmt: (v) => `${fmt(v)} h`, tipHead: (v) => clock(v * 3600), yfmt: (v) => fmt(v),
  });
}

function drawGauges() {
  const wrap = $('#gauges'), G = state.ctx.gauges, sim = state.sim;
  if (!wrap.childElementCount) {
    G.forEach((q) => {
      const row = el('div', { class: 'gauge' });
      row.append(el('span', { class: 'nm' }, q.name), el('canvas', { height: '28', 'aria-hidden': 'true' }), el('span', { class: 'val' }), el('span', { class: 'km' }, `river km ${fmt(q.km, 1)}`));
      wrap.append(row);
    });
  }
  G.forEach((q, k) => {
    const row = wrap.children[k], i = state.gaugeCells[k];
    const stage = state.model.z[i] + sim.probe(i).h, low = state.model.z[i] + state.h0[i];
    const val = row.querySelector('.val');
    val.replaceChildren(document.createTextNode(`${fmt(stage, 2)} m`), el('small', {}, `${stage - low >= 0 ? '+' : '−'}${fmt(Math.abs(stage - low), 2)} m`));
    state.gaugeMarks[k].textContent = `${fmt(stage, 1)} m`;
    const y = state.history.map((p) => p.stage[k]);
    lineChart(row.querySelector('canvas'), {
      x: state.history.map((p) => p.t / 3600), series: [{ y, color: css('--s1') }], bare: true, noX: true, padL: 2, padR: 2,
      xmin: 0, xmax: state.end / 3600, ymin: Math.min(low, ...y) - 0.2, ymax: Math.max(low + 2, ...y) + 0.2,
    });
  });
}

/* ── UI refresh ──────────────────────────────────────────────────────── */

function refresh(force) {
  const sim = state.sim;
  if (!sim) return;
  if (force || !state.lastStats) state.lastStats = sim.stats();
  const st = state.lastStats, t = sim.t, f = forceAt(t);
  $('#clock').textContent = clock(t);
  $('#st-q').textContent = `${fmt(f.q)} m³/s`;
  $('#st-sea').textContent = `${f.sea >= 0 ? '+' : '−'}${fmt(Math.abs(f.sea), 2)} m`;
  $('#st-speed').textContent = state.running && state.simRate > 0 ? `×${fmt(state.simRate)}` : '–';
  $('#st-engine').textContent = `${sim.kindName === 'gpu' ? 'GPU' : 'CPU'} · ${M.res} m · ${fmt(sim.N)} cells`;
  $('#now-time').textContent = clock(t);
  $('#t-area').textContent = fmt(st.area / 1e6, st.area < 1e7 ? 2 : 1);
  $('#t-bld').textContent = fmt(st.buildings);
  $('#t-vol').textContent = fmt(st.volume / 1e6, st.volume < 1e7 ? 2 : 1);
  $('#t-deep').textContent = fmt(st.deepest, 1);
  $('#t-ever').textContent = `${fmt(st.everArea / 1e6, 1)} km² wet at some point · ${fmt(st.highArea / 1e6, 1)} km² reached high hazard`;
  const pct = Math.min(100, (100 * t) / state.end);
  $('#progress').setAttribute('aria-valuenow', Math.round(pct));
  $('#progress i').style.width = `${pct}%`;
  const qNow = state.history.length ? state.history[state.history.length - 1].qb : 0;
  $('#bridge-q').textContent = `${fmt(Math.max(0, qNow))} m³/s now · peak ${fmt(state.peakQb || 0)} m³/s`;
  drawHydro(); drawArea(); drawGauges(); drawProbe();
}

/* ── controls ────────────────────────────────────────────────────────── */

const SLIDERS = [
  ['peak', 'peak', (v) => `${fmt(v)} m³/s`], ['base', 'base', (v) => `${fmt(v)} m³/s`],
  ['rise', 'rise', hrs], ['hold', 'hold', hrs], ['fall', 'fall', hrs],
  ['sea', 'sea', (v) => `${v >= 0 ? '+' : '−'}${fmt(Math.abs(v), 2)} m`], ['tide', 'tideRange', (v) => (v ? `${fmt(v, 1)} m` : 'no tide')],
  ['rain', 'rain', (v) => (v ? `${fmt(v)} mm/h` : 'none')], ['rainh', 'rainHours', hrs],
];

function syncScenarioUI() {
  for (const [id, key, f] of SLIDERS) { $(`#i-${id}`).value = S[key]; $(`#o-${id}`).textContent = f(+S[key]); }
  state.end = Math.max(state.sim ? state.sim.t : 0, scenarioEnd(S));
}

function syncModelUI() {
  $('#i-depth').value = M.depth; $('#o-depth').textContent = M.depth ? `${fmt(M.depth, 1)} m` : 'none';
  for (const b of $('#seg-dem').children) b.classList.toggle('on', b.dataset.v === M.dem);
  for (const b of $('#seg-res').children) {
    b.classList.toggle('on', +b.dataset.v === M.res);
    b.disabled = (state.engine === 'cpu' && +b.dataset.v < 60) || (M.dem === 'glo30' && +b.dataset.v === 15);
  }
}

function seg(id, fn) {
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    for (const o of $(id).children) o.classList.toggle('on', o === b);
    fn(b.dataset.v);
  });
}

function togglePanel(id, open) {
  for (const p of ['scenario', 'results']) {
    const on = p === id ? (open ?? !$(`#${p}`).classList.contains('open')) : false;
    $(`#${p}`).classList.toggle('open', on);
    $(`#btn-${p}`).setAttribute('aria-expanded', on);
  }
}

function initControls() {
  const box = $('#presets');
  PRESETS.forEach((p, k) => {
    const b = el('button', { 'data-id': p.id });
    b.append(el('b', {}, p.name), el('i', {}, p.tag));
    if (k === 0) b.classList.add('on');
    b.onclick = () => {
      Object.assign(S, BASE, p.set);
      for (const o of box.children) o.classList.toggle('on', o === b);
      $('#preset-note').textContent = p.note;
      syncScenarioUI();
      resetRun();
    };
    box.append(b);
  });
  $('#preset-note').textContent = PRESETS[0].note;
  for (const [id, key, f] of SLIDERS) {
    $(`#i-${id}`).addEventListener('input', (e) => {
      S[key] = +e.target.value;
      if (key === 'base' && S.base > S.peak) S.peak = S.base;
      if (key === 'peak' && S.peak < S.base) S.base = S.peak;
      if (key === 'sea' && state.sim.t === 0) state.restart = true;       // the river must start level with the new sea
      for (const o of box.children) o.classList.remove('on');
      $('#preset-note').textContent = 'Your own scenario. Changes apply to the flood as it runs.';
      syncScenarioUI();
      $(`#o-${id}`).textContent = f(+e.target.value);
      refresh(false);
    });
  }
  $('#i-depth').addEventListener('input', (e) => { $('#o-depth').textContent = +e.target.value ? `${fmt(+e.target.value, 1)} m` : 'none'; });
  $('#i-depth').addEventListener('change', (e) => { M.depth = +e.target.value; rebuild(); });
  seg('#seg-dem', (v) => { M.dem = v; rebuild(); });
  seg('#seg-res', (v) => { M.res = +v; rebuild(); });
  seg('#seg-speed', (v) => { V.speed = +v; });
  seg('#seg-mode', (v) => { V.mode = +v; applyView(); });
  seg('#seg-base', (v) => { V.base = v; applyView(); });
  $('#c-places').addEventListener('change', (e) => document.body.classList.toggle('no-places', !e.target.checked));
  $('#btn-run').onclick = () => {
    if (!state.running && state.restart && state.sim.t === 0) resetRun();
    if (!state.running && state.sim.t >= state.end - 1) { S.tail = (S.tail ?? 12) + 12; state.end = scenarioEnd(S); }
    setRunning(!state.running);
    $('#run-note').textContent = state.running ? 'Running. Click the map to follow one point.' : 'Paused.';
  };
  $('#btn-reset').onclick = () => { S.tail = BASE.tail; resetRun(); $('#run-note').textContent = 'Back at the start.'; };
  $('#btn-about').onclick = () => $('#about').showModal();
  $('#btn-scenario').onclick = () => togglePanel('scenario');
  $('#btn-results').onclick = () => togglePanel('results');
  addEventListener('resize', () => refresh(false));
  syncScenarioUI();
}

/* ── method ──────────────────────────────────────────────────────────── */

function initAbout() {
  const m = state.meta, s = m.stats, c = state.check;
  $('#about-km').textContent = fmt(s.sebou_km, 0);
  $('#about-fill').textContent = `Here that fills ${fmt(s.water_cells)} cells: ${fmt(s.sebou_km, 0)} km of the Sebou (about ${fmt(s.sebou_width_m)} m wide), `
    + `${fmt(s.bridge_cells)} cells of bridge deck opened so the river is not dammed, and the merjas. The filled surface climbs from ${fmt(s.fill_level_m[0], 1)} m at Mehdia to `
    + `${fmt(m.profile.at(-1).fill, 1)} m at the north edge. Copernicus GLO-30, the usual 30 m model, keeps the same river flat at 0 m for most of that length: on average the fill stands ${fmt(s.fill_minus_glo30_m.mean, 2)} m above it. `
    + `There is no lidar here to say which is closer. The author's own test against USGS lidar reports the river height error falling from 1.58 m with a Copernicus fill to 0.99 m on the ten rivers not used to build the rule.`;
  $('#about-check').textContent = c
    ? `Same ground, same ${fmt(c.case.inflow_m3s)} m³/s for ${c.case.hours} hours on ${fmt(c.case.cells)} cells of 15 m: after ${fmt(c.steps.mrrpy)} steps the two differ by at most ${c.max_depth_difference_m.toExponential(0)} m and flood the same ${fmt(c.flooded_cells.mrrpy)} cells (MRRpy ${c.mrrpy_version}).`
    : 'The comparison file is missing from this copy.';
  const P = m.profile, x = P.map((p) => p.km);
  const draw = () => lineChart($('#chart-profile'), {
    x, xmin: 0, xmax: x.at(-1), ymin: -0.5, ymax: 4.5, padL: 34,
    series: [
      { y: P.map((p) => p.cap50), color: css('--s2'), name: ' m, median bank touched', tip: (v) => fmt(v, 2) },
      { y: P.map((p) => p.glo30), color: css('--s3'), name: ' m, Copernicus GLO-30', tip: (v) => fmt(v, 2) },
      { y: P.map((p) => p.fill), color: css('--s1'), name: ' m, filled from GEM-15 banks', tip: (v) => fmt(v, 2) },
    ],
    xfmt: (v) => `${fmt(v)} km`, yfmt: (v) => `${fmt(v)} m`, tipHead: (v) => `${fmt(v, 1)} km from the sea`,
  });
  $('#about').addEventListener('toggle', draw);
  new ResizeObserver(draw).observe($('#chart-profile'));
  const tb = el('table');
  const hr = el('tr'); ['km from sea', 'filled (m)', 'median bank (m)', 'GLO-30 (m)', 'width (m)'].forEach((t) => hr.append(el('th', {}, t)));
  tb.append(hr);
  for (const p of P) { const r = el('tr'); [fmt(p.km, 1), fmt(p.fill, 2), p.cap50 == null ? '–' : fmt(p.cap50, 2), fmt(p.glo30, 2), fmt(p.width)].forEach((t) => r.append(el('td', {}, t))); tb.append(r); }
  $('#profile-table').append(tb);
  const src = [
    ['GEM-15 v1.1.0 terrain (DTM), Google Research, CC BY 4.0', 'https://developers.google.com/earth-engine/datasets/catalog/projects_climate-and-sustainability_assets_gem-15_v1'],
    ['MRRpy, Saurav Bhattarai: the river-fill rule and the 2D flood scheme', 'https://github.com/SauravBhattarai19/MRRpy'],
    ['Lebunetel, Farnole & Lazrak (2014), Propagation de crue et aléa de submersion: l’Oued Sebou, Kénitra. XIIIèmes JNGCGC, Dunkerque', 'https://www.paralia.fr/jngcgc/13_47_lebunetel.pdf'],
    ['Bates, Horritt & Fewtrell (2010), a simple inertial formulation of the shallow water equations. J. Hydrol. 387', 'https://doi.org/10.1016/j.jhydrol.2010.03.027'],
    ['Copernicus DEM GLO-30, ESA and Airbus', 'https://registry.opendata.aws/copernicus-dem/'],
    ['ESA WorldCover 2021 (land cover, roughness)', 'https://esa-worldcover.org'],
    [`Overture Maps ${state.ctx.overture_release}: ${fmt(state.ctx.buildings)} buildings, places, bridges`, 'https://overturemaps.org'],
  ];
  for (const [t, u] of src) { const li = el('li'); li.append(el('a', { href: u, target: '_blank', rel: 'noopener' }, t)); $('#about-sources').append(li); }
}

load().catch((e) => { console.error(e); boot(`Could not start: ${e.message}`); });

// for tests and the curious
window.kenitra = { state, S, M, V, rebuild, resetRun, setRunning };
