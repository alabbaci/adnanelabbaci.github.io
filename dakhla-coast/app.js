/* Dakhla Coast Monitor: viewer.
 * Static page. Reads data/index.json and the per-pass files written by the pipeline
 * (pipeline/dcm), plus live wind and sea state from Open-Meteo in the browser. */
const TZ = 'Africa/El_Aaiun';
const DATA = 'data/';
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const HOME = [[-17.0, 22.8], [-15.2, 24.6]];
const BAY = [[-16.15, 23.5], [-15.6, 24.0]];
const TILT = { pitch: 56, bearing: 24 };     // the tilted "scene" view
const SEA_BOX_KM2 = 25200;                   // sea inside the study box (pipeline/static/masks/mask_provenance.json)
const LO = 3, HI = 12;                       // wind range (m/s) in which radar can assess slicks
const C = { vessel: '#8fdcd6', slick: '#ff7a3d', recur: '#b79a8f', calm: '#8e9dc6', fixed: '#a9bccb', accent: '#ff7a3d', aqua: '#8fdcd6', teal: '#45bdb5', warn: '#f2b45a',
  ink: '#eef5f5', ink2: 'rgba(224,238,240,0.74)', ink3: 'rgba(198,220,224,0.5)', line: 'rgba(255,255,255,0.09)' };
const kindOf = (p) => p.kind || (p.recurring ? 'recurring' : 'candidate');
const KIND = { candidate: { c: C.slick, t: 'Slick candidate', s: 'not confirmed oil' }, recurring: { c: C.recur, t: 'Recurring dark area', s: 'dark here in several passes' }, calm: { c: C.calm, t: 'Calm-water patch', s: 'light wind around it' } };
const BINS = [{ max: LO, c: '#6c8490', t: `< ${LO}` }, { max: 8, c: '#8fdcd6', t: `${LO}–8` }, { max: HI, c: '#45bdb5', t: `8–${HI}` }, { max: Infinity, c: '#ff8a4c', t: `> ${HI} m/s` }];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const el = (tag, attrs = {}, html = '') => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); e.innerHTML = html; return e; };
const ic = (name) => `<svg class="ic"><use href="#i-${name}"/></svg>`;
const fmt = (v, n = 1) => (v == null || Number.isNaN(+v) ? '—' : (+v).toFixed(n));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const compass = (deg) => (deg == null ? '—' : ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(((deg % 360) + 360) % 360 / 22.5) % 16]);
const kn = (ms) => ms * 1.94384;
const dLocal = (d, o) => new Date(d).toLocaleString('en-GB', { timeZone: TZ, ...o });
const dayLabel = (d) => dLocal(d, { weekday: 'short', day: '2-digit', month: 'short' });
const dateLabel = (d) => dLocal(d, { day: '2-digit', month: 'short' });
const timeLabel = (d) => dLocal(d, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const lonlat = (lon, lat) => `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? 'E' : 'W'}`;
const ago = (ms) => { const m = Math.round(Math.abs(ms) / 60000); return m >= 2880 ? `${Math.round(m / 1440)} d` : m >= 60 ? `${Math.round(m / 60)} h` : `${m} min`; };
const span = (ms) => {
  const m = Math.round(Math.abs(ms) / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m % 60} min` : `${m} min`;
};
const SAT = { S1A: 'Sentinel-1A', S1C: 'Sentinel-1C', S1D: 'Sentinel-1D' };
const modeLabel = (p) => `${p.mode} · ${Math.round(p.resolution_m)} m`;
const above = (p) => p.peak_vv_db - p.bg_vv_db;      // how far a target stands above the sea around it, dB
const verdict = (ms) => (ms == null ? null : ms < LO ? { t: 'too calm for slicks', s: 'too calm', c: 'warn' } : ms > HI ? { t: 'too rough for slicks', s: 'too rough', c: 'hot' } : { t: 'good for slicks', s: 'good wind', c: '' });
const wide = () => window.innerWidth > 900;

const state = { index: null, passes: [], pid: null, pass: null, data: null, cache: new Map(), selected: null, fixedInfo: new Map(),
  live: null, hours: null, next: [], history: null, popup: null, callout: null, tab: 'overview', find: 'slicks', more: false, tilt: wide(), sat: false };

const LAYERS = [
  { id: 'radar', label: 'Radar image', color: '#dfe9e9', on: true, ids: ['radar'] },
  { id: 'vessels', label: 'Radar vessels', color: C.vessel, on: true, ids: ['vessel-ring', 'vessels'] },
  { id: 'fixed', label: 'Fixed objects', color: C.fixed, on: true, ids: ['fixed'] },
  { id: 'slicks', label: 'Slick candidates', color: C.slick, on: true, ids: ['slicks-fill', 'slicks-line', 'links'] },
  { id: 'wind', label: 'Wind at pass time', color: C.warn, on: false, ids: ['wind'] },
  { id: 'footprint', label: 'Pass coverage', color: '#9db3ae', on: true, ids: ['footprint'] },
  { id: 'history', label: 'Vessels, all passes', color: C.teal, on: false, ids: ['history'] },
  { id: 'truecolor', label: 'Satellite photo, same day', color: '#9bcf8f', on: false, ids: ['gibs-true'] },
  { id: 'chl', label: 'Chlorophyll, same day', color: '#6fdb9a', on: false, ids: ['gibs-chl'] },
];
const TABS = {       // what each tab switches on
  overview: { vessels: true, fixed: true, slicks: true, wind: false, history: false },
  vessels: { vessels: true, fixed: true, slicks: false, wind: false, history: true },
  slicks: { vessels: true, fixed: true, slicks: true, wind: false, history: false },      // vessels narrowed to possible sources
  wind: { vessels: false, fixed: false, slicks: true, wind: true, history: false },
};
const GIBS = {
  'gibs-true': { layer: 'VIIRS_NOAA20_CorrectedReflectance_TrueColor', set: 'GoogleMapsCompatible_Level9', ext: 'jpg', maxzoom: 9, opacity: 1 },
  'gibs-chl': { layer: 'VIIRS_NOAA20_Chlorophyll_a', set: 'GoogleMapsCompatible_Level7', ext: 'png', maxzoom: 7, opacity: 0.8 },
};
const gibsTiles = (g, day) => [`https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${g.layer}/default/${day}/${g.set}/{z}/{y}/{x}.${g.ext}`];
const EMPTY = { type: 'FeatureCollection', features: [] };
const today = new Date().toISOString().slice(0, 10);

/* ------------------------------------------------------------------ map */
function pad() {
  return wide() ? { top: 84, bottom: 246, left: 84, right: 346 } : { top: 150, bottom: Math.round(window.innerHeight * 0.38), left: 16, right: 16 };
}
const rZoom = (a, b) => ['interpolate', ['linear'], ['zoom'], 6, a, 11, b];
const map = new maplibregl.Map({
  container: 'map', attributionControl: { compact: true }, maxZoom: 14, minZoom: 5, maxPitch: 75,
  center: [-16.1, 23.7], zoom: 7.6, pitch: wide() ? TILT.pitch : 0, bearing: wide() ? TILT.bearing : 0,
  style: {
    version: 8,
    sky: { 'sky-color': '#f0a878', 'horizon-color': '#ffd9b0', 'fog-color': '#35525b', 'sky-horizon-blend': 0.7, 'horizon-fog-blend': 0.8, 'fog-ground-blend': 0.55, 'atmosphere-blend': 0 },
    sources: {
      'bm-night': { type: 'raster', tiles: [`${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 16, attribution: '© Esri, TomTom, Garmin, © OpenStreetMap' },
      'bm-sat': { type: 'raster', tiles: [`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
      ...Object.fromEntries(Object.entries(GIBS).map(([k, g]) => [k, { type: 'raster', tiles: gibsTiles(g, today), tileSize: 256, maxzoom: g.maxzoom, attribution: 'NASA GIBS' }])),
      ...Object.fromEntries(['coast', 'footprint', 'slicks', 'links', 'vessels', 'wind', 'history', 'sel'].map((k) => [k, { type: 'geojson', data: EMPTY }])),
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#1b3f48' } },
      { id: 'bm-sat', type: 'raster', source: 'bm-sat', layout: { visibility: 'none' } },
      { id: 'bm-night', type: 'raster', source: 'bm-night', paint: { 'raster-opacity': 0.62, 'raster-brightness-min': 0.1 } },
      { id: 'gibs-true', type: 'raster', source: 'gibs-true', layout: { visibility: 'none' } },
      { id: 'gibs-chl', type: 'raster', source: 'gibs-chl', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.8 } },
      { id: 'footprint', type: 'line', source: 'footprint', paint: { 'line-color': '#cfe3e3', 'line-width': 1, 'line-dasharray': [3, 3], 'line-opacity': 0.4 } },
      { id: 'coast', type: 'line', source: 'coast', paint: { 'line-color': '#ffc79c', 'line-width': rZoom(0.6, 1.2), 'line-opacity': 0.6 } },
      { id: 'slicks-fill', type: 'fill', source: 'slicks', paint: { 'fill-color': ['match', ['get', 'kind'], 'recurring', C.recur, 'calm', C.calm, C.slick], 'fill-opacity': ['match', ['get', 'kind'], 'candidate', 0.3, 0.12] } },
      { id: 'slicks-line', type: 'line', source: 'slicks', paint: { 'line-color': ['match', ['get', 'kind'], 'recurring', C.recur, 'calm', C.calm, C.slick], 'line-width': ['match', ['get', 'kind'], 'candidate', 1.7, 1] } },
      { id: 'links', type: 'line', source: 'links', paint: { 'line-color': '#ffb48a', 'line-width': 1.1, 'line-dasharray': [2, 2], 'line-opacity': 0.9 } },
      { id: 'wind', type: 'symbol', source: 'wind', layout: { visibility: 'none', 'icon-image': 'arrow', 'icon-rotate': ['get', 'to'], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-allow-overlap': true,
          'icon-size': ['interpolate', ['linear'], ['get', 'ms'], 0, 0.35, 6, 0.6, 15, 1] }, paint: { 'icon-opacity': 0.92 } },
      { id: 'history', type: 'circle', source: 'history', layout: { visibility: 'none' }, paint: { 'circle-color': C.teal, 'circle-opacity': 0.4, 'circle-radius': rZoom(1.6, 3.5), 'circle-pitch-alignment': 'map' } },
      { id: 'fixed', type: 'circle', source: 'vessels', filter: ['==', ['get', 'static'], true],
        paint: { 'circle-color': 'rgba(169,188,203,0.18)', 'circle-stroke-color': C.fixed, 'circle-stroke-width': 1.5, 'circle-radius': rZoom(3, 6), 'circle-pitch-alignment': 'map' } },
      { id: 'vessel-ring', type: 'circle', source: 'vessels', filter: ['!=', ['get', 'static'], true],
        paint: { 'circle-color': 'rgba(143,220,214,0.10)', 'circle-stroke-color': 'rgba(238,245,245,0.78)', 'circle-stroke-width': 1.2, 'circle-radius': rZoom(5.5, 12), 'circle-pitch-alignment': 'map' } },
      { id: 'vessels', type: 'circle', source: 'vessels', filter: ['!=', ['get', 'static'], true],
        paint: { 'circle-color': C.vessel, 'circle-stroke-color': '#0f2027', 'circle-stroke-width': 1,
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, ['interpolate', ['linear'], ['get', 'length_m'], 40, 2.2, 300, 3.6], 11, ['interpolate', ['linear'], ['get', 'length_m'], 40, 4, 300, 7.5]] } },
      { id: 'sel-ring', type: 'circle', source: 'sel', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': 'rgba(255,122,61,0.18)', 'circle-stroke-color': C.accent, 'circle-stroke-width': 2.2, 'circle-radius': 15, 'circle-pitch-alignment': 'map' } },
      { id: 'sel-line', type: 'line', source: 'sel', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': '#fff', 'line-width': 2.2 } },
    ],
  },
});
const zoomClass = () => document.body.classList.toggle('zoom-far', map.getZoom() < 8.6);
map.on('zoom', zoomClass); zoomClass();
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'nautical' }), 'bottom-right');
function arrowImage() {
  const s = 48, c = Object.assign(document.createElement('canvas'), { width: s, height: s }), x = c.getContext('2d');
  x.translate(s / 2, s / 2); x.strokeStyle = '#10222a'; x.fillStyle = '#ffd9a6'; x.lineWidth = 2; x.lineJoin = 'round';
  x.beginPath(); x.moveTo(0, -20); x.lineTo(9, -6); x.lineTo(3, -6); x.lineTo(3, 20); x.lineTo(-3, 20); x.lineTo(-3, -6); x.lineTo(-9, -6); x.closePath();
  x.stroke(); x.fill();
  return x.getImageData(0, 0, s, s);
}
const ready = new Promise((res) => map.on('load', () => { map.addImage('arrow', arrowImage()); res(); }));
const view = () => (state.tilt ? TILT : { pitch: 0, bearing: 0 });
// The panels cover the edges of the map: a standing padding keeps the scene centred in what is left free.
function fit(b, duration = 700) {
  const cam = map.cameraForBounds(b, { bearing: 0 });
  if (cam) map.easeTo({ center: cam.center, zoom: cam.zoom + (state.tilt ? 0.35 : 0), ...view(), duration });
}
map.setPadding(pad());
fit(HOME, 0);
const fitPass = () => { const b = state.pass && state.pass.bounds; if (b) fit([[b.west, b.south], [b.east, b.north]]); };

/* ------------------------------------------------------------------ data */
async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}
const passUrl = (p, file) => `${DATA}${p.pass_id}/${file}?v=${p.rev}`;
async function loadPass(p) {
  if (state.cache.has(p.pass_id)) return state.cache.get(p.pass_id);
  const opt = (f) => getJSON(passUrl(p, f)).catch(() => null);
  const [vessels, slicks, wind, footprint] = await Promise.all([opt('vessels.geojson'), opt('slicks.geojson'), opt('wind.json'), opt('footprint.geojson')]);
  const d = { vessels: vessels || EMPTY, slicks: slicks || EMPTY, wind, footprint: footprint || EMPTY };
  state.cache.set(p.pass_id, d);
  return d;
}
function windCells(w) {       // [{lon, lat, u, v, radar}] of the pass wind grid
  const g = w && w.grid, out = [];
  if (!g || !g.u) return out;
  for (let r = 0; r < g.ny; r++) for (let c = 0; c < g.nx; c++) {
    const u = g.u[r][c], v = g.v[r][c];
    if (u == null || v == null) continue;
    out.push({ r, c, u, v, lon: g.west + (c + 0.5) * (g.east - g.west) / g.nx, lat: g.north - (r + 0.5) * (g.north - g.south) / g.ny, radar: g.radar_speed ? g.radar_speed[r][c] : null });
  }
  return out;
}
const dirFrom = (u, v) => (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360;
function windPoints(w) {
  return { type: 'FeatureCollection', features: windCells(w).filter((k) => k.r % 3 === 1 && k.c % 3 === 1).map((k) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [k.lon, k.lat] },
    properties: { ms: +Math.hypot(k.u, k.v).toFixed(1), to: (Math.atan2(k.u, k.v) * 180 / Math.PI + 360) % 360, from: dirFrom(k.u, k.v), radar: k.radar } })) };
}
function linkLines(slicks) {
  const f = [];
  for (const s of slicks.features) {
    const p = s.properties, src = p.likely_source;
    if (src && src.lon != null && kindOf(p) === 'candidate') f.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[p.lon, p.lat], [src.lon, src.lat]] }, properties: {} });
  }
  return { type: 'FeatureCollection', features: f };
}
const hasSource = (p) => kindOf(p) === 'candidate' && p.likely_source && p.likely_source.level !== 'none';
const slickList = (d) => { const rank = { candidate: 0, calm: 1, recurring: 2 }; return [...d.slicks.features].sort((a, b) => rank[kindOf(a.properties)] - rank[kindOf(b.properties)] || b.properties.area_km2 - a.properties.area_km2); };
const vesselList = (d) => d.vessels.features.filter((f) => !f.properties.static).sort((a, b) => above(b.properties) - above(a.properties));
const fixedList = (d) => d.vessels.features.filter((f) => f.properties.static);

/* ------------------------------------------------------------------ pass selection */
async function selectPass(pid, { fitTo = false } = {}) {
  const p = state.passes.find((x) => x.pass_id === pid) || state.passes[state.passes.length - 1];
  if (!p) return;
  state.pid = p.pass_id; state.pass = p; state.more = false;
  select(null);
  renderPassList(); renderDetail(); renderTimeline();
  history.replaceState(null, '', `#${p.pass_id}`);
  const d = await loadPass(p);
  if (state.pid !== p.pass_id) return;                 // a newer selection won the race
  state.data = d;
  await ready;
  const b = p.bounds, coords = [[b.west, b.north], [b.east, b.north], [b.east, b.south], [b.west, b.south]];
  const url = passUrl(p, 'radar.webp');
  if (map.getSource('radar')) map.getSource('radar').updateImage({ url, coordinates: coords });
  else {
    map.addSource('radar', { type: 'image', url, coordinates: coords });
    map.addLayer({ id: 'radar', type: 'raster', source: 'radar', paint: { 'raster-opacity': $('#radar-opacity').value / 100, 'raster-fade-duration': 0, 'raster-resampling': 'linear' },
      layout: { visibility: LAYERS[0].on ? 'visible' : 'none' } }, 'footprint');
  }
  map.getSource('footprint').setData(d.footprint);
  map.getSource('slicks').setData(d.slicks);
  map.getSource('links').setData(linkLines(d.slicks));
  map.getSource('vessels').setData(d.vessels);
  map.getSource('wind').setData(windPoints(d.wind));
  const day = p.date_utc.slice(0, 10);
  for (const [k, g] of Object.entries(GIBS)) map.getSource(k).setTiles(gibsTiles(g, day));
  applyFilters();
  renderDetail(); renderFindings(); renderLayers(); renderWindCard(); renderRose();
  if (fitTo) fitPass();
}
function stepPass(dir) {
  const i = state.passes.findIndex((x) => x.pass_id === state.pid) + dir;
  if (i >= 0 && i < state.passes.length) selectPass(state.passes[i].pass_id);
}

/* ------------------------------------------------------------------ tabs, layers, popovers */
function applyFilters() {
  const notStatic = ['!=', ['get', 'static'], true], isStatic = ['==', ['get', 'static'], true];
  let only = null;
  if (state.tab === 'slicks' && state.data) {
    const ids = state.data.slicks.features.filter((f) => hasSource(f.properties)).map((f) => f.properties.likely_source.id);
    only = ['any', ['in', ['get', 'id'], ['literal', ids]], ['in', ['coalesce', ['get', 'static_id'], ''], ['literal', ids]]];
  }
  const f = (base) => (only ? ['all', base, only] : base);
  for (const id of ['vessel-ring', 'vessels']) map.setFilter(id, f(notStatic));
  map.setFilter('fixed', f(isStatic));
}
async function showLayer(l, on) {
  l.on = on;
  if (l.id === 'history' && on && !state.history) await loadHistory();
  await ready;
  for (const id of l.ids) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
}
async function setTab(tab) {
  state.tab = tab;
  for (const b of $('#tabs').children) { const on = b.dataset.tab === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }
  await Promise.all(Object.entries(TABS[tab]).map(([id, on]) => showLayer(LAYERS.find((l) => l.id === id), on)));
  await ready; applyFilters();
  setFind(tab === 'vessels' ? 'vessels' : 'slicks');
  renderLayers();
}
function renderLayers() {
  const box = $('#layer-list'); box.innerHTML = '';
  const c = (state.pass && state.pass.counts) || {};
  const counts = { vessels: c.vessels, fixed: c.fixed, slicks: c.slicks, history: state.history ? state.history.features.length : null };
  for (const l of LAYERS) {
    const b = el('button', { class: `layer${l.on ? ' on' : ''}`, style: `--c:${l.color}`, 'aria-pressed': l.on }, `<i class="sw"></i><span>${esc(l.label)}</span><em>${counts[l.id] ?? ''}</em>`);
    b.onclick = async () => { await showLayer(l, !l.on); renderLayers(); };
    box.append(b);
  }
  $('#tab-slicks').textContent = c.slicks ? c.slicks : '';
}
async function loadHistory() {
  const all = await Promise.all(state.passes.map((p) => loadPass(p).catch(() => null)));
  const f = [];
  all.forEach((d, i) => d && d.vessels.features.forEach((v) => { if (!v.properties.static) f.push({ type: 'Feature', geometry: v.geometry, properties: { pass_id: state.passes[i].pass_id } }); }));
  state.history = { type: 'FeatureCollection', features: f };
  map.getSource('history').setData(state.history);
}
function renderLegend() {
  const dot = (c, t, cls = '') => `<span><i class="${cls}" style="background:${c}"></i>${t}</span>`;
  $('#legend').innerHTML = `<span>Sea surface: smooth <i class="ramp"></i> rough</span>${dot(C.vessel, 'vessel')}${dot(C.fixed, 'fixed')}${dot(C.slick, 'slick candidate', 'sq')}${dot(C.calm, 'calm', 'sq')}${dot(C.recur, 'recurring', 'sq')}<span class="cursor" id="cursor"></span>`;
}
const POPS = { passes: ['#pop-passes', '#btn-passes'], layers: ['#pop-layers', '#btn-layers'] };
function togglePop(which) {
  for (const [k, [pop, btn]] of Object.entries(POPS)) {
    const on = k === which && $(pop).hidden;
    $(pop).hidden = !on; $(btn).classList.toggle('on', on);
    if (k === 'passes') $('#pass-pill').setAttribute('aria-expanded', on);
    if (on && k === 'passes') { const cur = $('#pass-list .pass.on'); if (cur) cur.scrollIntoView({ block: 'center' }); }
  }
}
function renderPassList() {
  const list = $('#pass-list'); list.innerHTML = '';
  for (const p of [...state.passes].reverse()) {
    const c = p.counts || {};
    const b = el('button', { class: `pass${p.pass_id === state.pid ? ' on' : ''}`, role: 'option', 'aria-selected': p.pass_id === state.pid },
      `<b>${dayLabel(p.date_utc)} · ${timeLabel(p.date_utc)}</b><i>${modeLabel(p)}</i>
       <u><span style="--c:${C.vessel}" class="${c.vessels ? '' : 'z'}">${c.vessels ?? '—'} vessels</span><span style="--c:${C.slick}" class="${c.slicks ? '' : 'z'}">${c.slicks ?? 0} slick${c.slicks === 1 ? '' : 's'}</span>${p.wind_available ? '' : `<span style="--c:${C.warn}">radar wind only</span>`}</u>`);
    b.onclick = () => { selectPass(p.pass_id); togglePop(null); };
    list.append(b);
  }
  const p = state.pass;
  $('#pass-label').textContent = p ? `${dayLabel(p.date_utc)} · ${timeLabel(p.date_utc)}` : '—';
  $('#pass-sub').textContent = p ? `${p.mode} ${Math.round(p.resolution_m)} m` : '';
  $('#pass-total').textContent = `${state.passes.length} on the map`;
}

/* ------------------------------------------------------------------ small drawings */
function gauge({ value, min = 0, max, band, tone = '', minLabel, maxLabel }) {
  const cx = 100, cy = 96, r = 76, a0 = 150, a1 = 390, rad = (a) => a * Math.PI / 180;
  const at = (v) => a0 + clamp((v - min) / (max - min), 0, 1) * (a1 - a0);
  const pt = (a, rr = r) => [cx + rr * Math.cos(rad(a)), cy + rr * Math.sin(rad(a))];
  const arc = (from, to, rr = r) => { const [x0, y0] = pt(from, rr), [x1, y1] = pt(to, rr); return `M${x0.toFixed(1)} ${y0.toFixed(1)}A${rr} ${rr} 0 ${to - from > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`; };
  const cols = { '': ['#bff0ec', '#45bdb5'], warn: ['#ffe2ad', '#f2b45a'], hot: ['#ffc09a', '#ff7a3d'], dim: ['#c3cfdc', '#8e9dc6'] }[tone];
  const av = value == null ? a0 : at(value), [kx, ky] = pt(av);
  let ticks = '';
  for (let i = 0; i <= 32; i++) { const a = a0 + i * (a1 - a0) / 32, [x0, y0] = pt(a, r + 9), [x1, y1] = pt(a, r + (i % 4 ? 12 : 14)); ticks += `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)}L${x1.toFixed(1)} ${y1.toFixed(1)}"/>`; }
  const [lx, ly] = pt(a0, r), [rx, ry] = pt(a1, r), gid = `g${tone || 'ok'}`;
  return `<svg viewBox="0 0 200 150" role="img" aria-hidden="true">
    <defs><linearGradient id="${gid}" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="${cols[1]}"/><stop offset="1" stop-color="${cols[0]}"/></linearGradient></defs>
    <g stroke="rgba(255,255,255,0.22)" stroke-width="1">${ticks}</g>
    <path d="${arc(a0, a1)}" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="9" stroke-linecap="round"/>
    ${band ? `<path d="${arc(at(band[0]), at(band[1]), r - 9)}" fill="none" stroke="rgba(143,220,214,0.5)" stroke-width="1.6" stroke-dasharray="2 3"/>` : ''}
    ${value == null ? '' : `<path d="${arc(a0, Math.max(av, a0 + 0.5))}" fill="none" stroke="url(#${gid})" stroke-width="9" stroke-linecap="round"/>
    <circle cx="${kx.toFixed(1)}" cy="${ky.toFixed(1)}" r="7" fill="#10222a" stroke="#fff" stroke-width="3"/>`}
    <text x="${lx + 2}" y="${ly + 16}" text-anchor="middle">${minLabel ?? min}</text><text x="${rx - 2}" y="${ry + 16}" text-anchor="middle">${maxLabel ?? max}</text>
  </svg>`;
}
function sparkline(values, current) {
  const w = 282, h = 30, n = values.length, max = Math.max(1, ...values);
  if (n < 2) return '';
  const X = (i) => 3 + i * (w - 6) / (n - 1), Y = (v) => h - 4 - (v / max) * (h - 9);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="spk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgba(143,220,214,0.3)"/><stop offset="1" stop-color="rgba(143,220,214,0)"/></linearGradient></defs>
    <path d="${line}L${X(n - 1)} ${h}L${X(0)} ${h}Z" fill="url(#spk)"/><path d="${line}" fill="none" stroke="${C.aqua}" stroke-width="1.5" stroke-linejoin="round"/>
    ${current >= 0 ? `<circle cx="${X(current).toFixed(1)}" cy="${Y(values[current]).toFixed(1)}" r="3.5" fill="#10222a" stroke="#fff" stroke-width="2"/>` : ''}</svg>`;
}
const bar = (label, pct, text) => { const n = pct == null ? 0 : Math.round(clamp(pct, 0, 100) / 100 * 18); return `<div><span>${label}</span><i class="segs${pct != null && pct < 50 ? ' low' : ''}">${Array.from({ length: 18 }, (_, i) => `<i class="${i < n ? 'f' : ''}"></i>`).join('')}</i><b>${text ?? (pct == null ? '—' : Math.round(pct))}</b></div>`; };
const stat = (label, value, unit = '') => `<div><i>${label}</i><b>${value}${unit ? `<small>${unit}</small>` : ''}</b></div>`;

/* ------------------------------------------------------------------ detail card */
function renderDetail() {
  const box = $('#detail'), sel = state.selected;
  if (!state.pass) return;
  box.innerHTML = sel ? (sel.kind === 'slick' ? slickCard(sel.f.properties) : vesselCard(sel.f.properties)) : passCard(state.pass);
  box.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => ACT[b.dataset.act](b)));
  box.scrollTop = 0;
}
const ACT = {
  prev: () => (state.selected ? stepSel(-1) : stepPass(-1)),
  next: () => (state.selected ? stepSel(1) : stepPass(1)),
  back: () => select(null),
  fit: fitPass,
  more: () => { state.more = !state.more; renderDetail(); },
  zoom: () => flyTo(state.selected, 12),
  source: (b) => {
    const f = state.data.vessels.features.find((v) => v.properties.id === b.dataset.src || v.properties.static_id === b.dataset.src);
    if (f) select({ kind: f.properties.static ? 'fixed' : 'vessel', f }, true);
  },
};
const navBtns = (prevOff, nextOff, a, b) => `<span class="nav"><button data-act="prev" aria-label="${a}" title="${a}" ${prevOff ? 'disabled' : ''}>${ic('left')}</button><button data-act="next" aria-label="${b}" title="${b}" ${nextOff ? 'disabled' : ''}>${ic('right')}</button></span>`;
function passCard(p) {
  const c = p.counts || {}, w = p.wind || {}, ms = p.wind_available ? w.model_ms : w.radar_ms, v = verdict(ms);
  const i = state.passes.findIndex((x) => x.pass_id === p.pass_id), aside = (c.slicks_recurring || 0) + (c.slicks_calm || 0);
  const series = state.passes.map((x) => (x.counts.vessels || 0) + (x.counts.fixed || 0));
  const match = w.model_ms != null && w.radar_ms != null && Math.max(w.model_ms, w.radar_ms) > 0 ? 100 * Math.min(w.model_ms, w.radar_ms) / Math.max(w.model_ms, w.radar_ms) : null;
  return `<div class="d-head"><div><h2>${dayLabel(p.date_utc)} <em class="state ${v ? v.c : 'dim'}">${v ? v.s : 'no wind data'}</em></h2>
      <p>${esc(SAT[p.platform] || p.platform)} · orbit ${p.relative_orbit} ${p.orbit_direction === 'ASCENDING' ? '↑' : '↓'} · ${modeLabel(p)} · ${timeLabel(p.date_utc)} local</p></div>
      ${navBtns(i <= 0, i >= state.passes.length - 1, 'Older pass', 'Newer pass')}</div>
    <div class="gauge">${gauge({ value: ms, max: 16, band: [LO, HI], tone: v ? v.c : 'dim' })}
      <div class="g-c"><div class="g-num">${fmt(ms)}<small>m/s</small></div><div class="g-sub">wind at pass · ${p.wind_available ? `radar says ${fmt(w.radar_ms)}` : 'from the radar only'}</div></div></div>
    <div class="spark"><div class="sp-l"><span>Targets per pass · ${state.passes.length} passes</span><span>peak ${Math.max(...series)}</span></div>${sparkline(series, i)}</div>
    <div class="stats4">${stat('Vessels', p.vessels_detected ? c.vessels : '—')}${stat('Slicks', c.slicks ?? 0)}${stat('Fixed', c.fixed ?? 0)}${stat('Set aside', aside)}</div>
    <div class="bars">${bar('Assessable', p.assessable_pct)}${bar('Sea covered', 100 * p.sea_km2 / SEA_BOX_KM2)}${bar('Wind match', match)}</div>
    ${state.more ? `<dl class="kvs">
      <dt>Sea imaged</dt><dd>${Number(p.sea_km2).toLocaleString('en')} km²</dd>
      <dt>Wind, model</dt><dd>${p.wind_available ? `${fmt(w.model_ms)} m/s · 6 h mean ${fmt(w.model_mean6h_ms)}` : 'not available'}</dd>
      <dt>Wind, from radar</dt><dd>${fmt(w.radar_ms)} m/s</dd>
      <dt>Slicks assessable on</dt><dd>${fmt(p.assessable_pct, 0)} % of the sea</dd>
      <dt>Dark patches set aside</dt><dd>${c.slicks_calm || 0} calm · ${c.slicks_recurring || 0} recurring</dd>
      <dt>Time</dt><dd>${new Date(p.date_utc).toISOString().slice(0, 16).replace('T', ' ')} UTC</dd>
    </dl><p class="d-note">Assessable: share of the sea where the wind allowed slicks to be seen. Sea covered: share of the study box in the image. Wind match: radar-derived against model wind.</p>` : ''}
    ${p.wind_note ? `<p class="d-warn">${esc(p.wind_note)}</p>` : ''}
    ${p.mode === 'EW' && state.more ? '<p class="d-note">Wide-swath pass: covers the whole box, but at 40 m only larger vessels show and sizes are not reliable.</p>' : ''}
    <div class="d-actions"><button class="btn ghost" data-act="more">${state.more ? 'Less' : 'Details'} ${ic('chev')}</button><button class="btn primary" data-act="fit">${ic('frame')} Fit this pass</button></div>`;
}
function selList(kind) { return !state.data ? [] : kind === 'slick' ? slickList(state.data) : kind === 'fixed' ? fixedList(state.data) : vesselList(state.data); }
function stepSel(dir) {
  const s = state.selected, list = selList(s.kind), i = list.indexOf(s.f) + dir;
  if (i >= 0 && i < list.length) select({ kind: s.kind, f: list[i] }, true);
}
function selNav(kind, f, what) { const list = selList(kind), i = list.indexOf(f); return navBtns(i <= 0, i >= list.length - 1, `Previous ${what}`, `Next ${what}`); }
function slickCard(p) {
  const k = kindOf(p), src = p.likely_source, alt = p.alternate_source, f = state.selected.f;
  const srcLine = (s, lead) => (s && s.level !== 'none' ? `<p class="d-note">${lead}: ${esc(s.label)}${s.level === 'high' ? '' : ' (within 10 km, upwind)'}.</p>` : '');
  return `<div class="d-head"><div><h2>${k === 'candidate' ? 'Slick candidate' : KIND[k].t}</h2><p><em class="state ${k === 'candidate' ? 'hot' : 'dim'}">${p.recurring ? `dark here in ${p.recurring_passes} passes` : KIND[k].s}</em></p></div>${selNav('slick', f, 'dark patch')}</div>
    <div class="gauge">${gauge({ value: p.contrast_db, max: 12, tone: k === 'candidate' ? 'hot' : 'dim' })}
      <div class="g-c"><div class="g-num">${fmt(p.contrast_db)}<small>dB</small></div><div class="g-sub">darker than the sea around it</div></div></div>
    <div class="stats4">${stat('Area', fmt(p.area_km2, p.area_km2 < 10 ? 1 : 0), 'km²')}${stat('Wind', fmt(p.wind_ms), 'm/s')}${stat('Radar wind', fmt(p.radar_wind_ms), 'm/s')}${stat('6 h mean', fmt(p.wind_mean6h_ms), 'm/s')}</div>
    <dl class="kvs"><dt>Centre</dt><dd>${lonlat(p.lon, p.lat)}</dd><dt>Wind from</dt><dd>${p.wind_from_deg != null ? compass(p.wind_from_deg) : '—'}</dd></dl>
    ${k === 'recurring' ? '<p class="d-warn">This spot is dark in several passes, so it is almost certainly not a spill: more likely a shoal, a tidal flat or sheltered water.</p>' : ''}
    ${k === 'calm' ? '<p class="d-warn">The wind around this patch was light, so the sea was smooth and dark by itself. Most likely calm water, not a film.</p>' : ''}
    ${k !== 'candidate' ? '' : (srcLine(src, 'Possible source') || '<p class="d-note">No vessel or fixed object nearby or upwind. Not confirmed oil: most dark patches on this coast are natural.</p>') + srcLine(alt, 'Also near')}
    <div class="d-actions"><button class="btn ghost" data-act="back">Back to pass</button>${hasSource(p) ? `<button class="btn primary" data-act="source" data-src="${esc(src.id)}">${ic('vessel')} Show the source</button>` : `<button class="btn primary" data-act="zoom">${ic('zoom')} Zoom in</button>`}</div>`;
}
function vesselCard(p) {
  const pass = state.pass, ch = state.data.vessels.properties && state.data.vessels.properties.chips, k = 2, f = state.selected.f;
  const chip = ch && p.chip != null ? `<div class="chipimg" data-scale="${Math.round(ch.px * ch.m_per_px)} m across" style="background-image:url(${passUrl(pass, 'chips.webp')});background-size:${ch.cols * ch.px * k}px ${ch.rows * ch.px * k}px;background-position:-${(p.chip % ch.cols) * ch.px * k}px -${Math.floor(p.chip / ch.cols) * ch.px * k}px"></div>` : '';
  const fx = p.static ? state.fixedInfo.get(p.static_id) : null, sized = p.size_reliable !== false;
  return `<div class="d-head"><div><h2>${p.static ? `Fixed object${p.static_id ? ` ${esc(p.static_id)}` : ''}` : 'Radar vessel'}</h2><p><em class="state ${p.static ? 'dim' : ''}">${p.static ? 'same place in several passes' : 'AIS not checked'}</em></p></div>${selNav(p.static ? 'fixed' : 'vessel', f, p.static ? 'fixed object' : 'vessel')}</div>
    <div class="gauge">${gauge({ value: above(p), max: 45, tone: p.static ? 'dim' : '' })}
      <div class="g-c"><div class="g-num">+${fmt(above(p), 0)}<small>dB</small></div><div class="g-sub">brighter than the sea around it</div></div></div>
    <div class="stats4">${stat('Length', sized ? `~${p.length_m}` : '—', sized ? 'm' : '')}${stat('Width', sized ? `~${p.width_m}` : '—', sized ? 'm' : '')}${stat('Peak VV', fmt(p.peak_vv_db, 0), 'dB')}${stat('Peak VH', fmt(p.peak_vh_db, 0), 'dB')}</div>
    <div class="selrow">${chip}<dl class="kvs">
      <dt>Position</dt><dd>${lonlat(p.lon, p.lat).replace(' ', '<br>')}</dd>
      <dt>Channels</dt><dd>${esc(p.detected_in)}</dd>
      ${fx ? `<dt>Seen in</dt><dd>${fx.n_passes} passes</dd><dt>Since</dt><dd>${esc(fx.first_seen)}</dd>` : ''}
    </dl></div>
    <p class="d-note">${p.static ? 'A target at this spot in several passes: a buoy, cage, wreck, jetty head or a hull moored for weeks.' : sized ? 'Radar size is rough: a bright hull smears across pixels, so small boats look larger than they are.' : 'Sizes are not reliable on 40 m wide-swath passes.'}</p>
    <div class="d-actions"><button class="btn ghost" data-act="back">Back to pass</button><button class="btn primary" data-act="zoom">${ic('zoom')} Zoom in</button></div>`;
}

/* ------------------------------------------------------------------ selection */
const selCentre = (sel) => (sel.kind === 'slick' ? [sel.f.properties.lon, sel.f.properties.lat] : sel.f.geometry.coordinates);
function flyTo(sel, zoom) { if (sel) map.easeTo({ center: selCentre(sel), zoom: Math.max(map.getZoom(), zoom), duration: 700 }); }
function select(sel, fly = false) {
  state.selected = sel;
  if (state.callout) { state.callout.remove(); state.callout = null; }
  if (map.style && map.getSource('sel')) map.getSource('sel').setData(sel ? { type: 'FeatureCollection', features: [sel.f] } : EMPTY);
  renderDetail();
  if (!sel) return;
  const p = sel.f.properties;
  const text = sel.kind === 'slick' ? `<b>${kindOf(p) === 'candidate' ? 'Slick' : kindOf(p) === 'calm' ? 'Calm water' : 'Recurring'}</b><i>${fmt(p.area_km2, p.area_km2 < 10 ? 1 : 0)} km²</i>`
    : `<b>${p.static ? esc(p.static_id || 'Fixed') : 'Vessel'}</b><i>+${fmt(above(p), 0)} dB</i>`;
  state.callout = new maplibregl.Marker({ element: el('div', { class: 'callout on' }, text), anchor: 'bottom', offset: [0, -20] }).setLngLat(selCentre(sel)).addTo(map);
  if (fly) flyTo(sel, sel.kind === 'slick' ? 10 : 11);
  if (!wide()) $('#detail').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
const HIT = ['vessels', 'vessel-ring', 'fixed', 'slicks-fill'];
function hit(e) {
  const b = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
  const layers = HIT.filter((id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none');
  const fs = map.queryRenderedFeatures(b, { layers });
  for (const id of HIT) { const f = fs.find((x) => x.layer.id === id); if (f) return f; }
  return null;
}
function original(f) {
  if (f.layer.id === 'slicks-fill') return { kind: 'slick', f: state.data.slicks.features.find((s) => s.properties.detection_id === f.properties.detection_id) };
  const v = state.data.vessels.features.find((s) => s.properties.id === f.properties.id);
  return { kind: v && v.properties.static ? 'fixed' : 'vessel', f: v };
}
map.on('click', (e) => { const f = hit(e); if (!f) return select(null); const s = original(f); if (s.f) select(s); });
map.on('mousemove', (e) => {
  const cur = $('#cursor'); if (cur) cur.textContent = lonlat(e.lngLat.lng, e.lngLat.lat);
  const f = hit(e);
  map.getCanvas().style.cursor = f ? 'pointer' : '';
  if (state.popup) { state.popup.remove(); state.popup = null; }
  let html = null;
  if (f) {
    const p = f.properties;
    html = f.layer.id === 'slicks-fill' ? `<div class="callout"><b>${KIND[kindOf(p)].t}</b><i>${fmt(p.area_km2)} km² · ${fmt(p.contrast_db)} dB</i></div>`
      : `<div class="callout"><b>${p.static ? 'Fixed object' : 'Radar vessel'}</b><i>${p.size_reliable === false ? '' : `~${p.length_m} m · `}+${fmt(above(p), 0)} dB</i></div>`;
  } else if (map.getLayer('wind') && map.getLayoutProperty('wind', 'visibility') !== 'none') {
    const w = map.queryRenderedFeatures(e.point, { layers: ['wind'] })[0];
    if (w) html = `<div class="callout"><b>Wind at pass</b><i>${fmt(w.properties.ms)} m/s from ${compass(w.properties.from)}</i></div>`;
  }
  if (html) state.popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14 }).setLngLat(e.lngLat).setHTML(html).addTo(map);
});

/* ------------------------------------------------------------------ findings */
function setFind(which) {
  state.find = which;
  for (const b of $('#find-seg').children) b.classList.toggle('on', b.dataset.f === which);
  renderFindings();
}
function renderFindings() {
  const box = $('#findings'), d = state.data, p = state.pass;
  if (!d || !p) return;
  box.innerHTML = '';
  const row = (cls, icon, color, title, sub, meta, onclick) => {
    const e = el(onclick ? 'button' : 'div', { class: `find ${cls}`, style: `--c:${color}` }, `${ic(icon)}<span><b>${title}</b><i>${sub}</i></span><em>${meta}</em>`);
    if (onclick) e.onclick = onclick;
    box.append(e);
  };
  const c = p.counts || {};
  $('#find-count').hidden = !c.slicks; $('#find-count').textContent = c.slicks || '';
  if (state.find === 'slicks') {
    if (p.assessable_pct != null && p.assessable_pct < 50) row('note', 'note', C.warn, 'Wind outside the 3–12 m/s window', `Slicks could be assessed on ${fmt(p.assessable_pct, 0)} % of the sea only.`, '');
    const sl = slickList(d);
    if (!sl.length) row('quiet', 'slick', C.ink3, 'No dark patch in this pass', 'Nothing passed the detector.', '');
    else if (!c.slicks) row('quiet', 'slick', C.ink3, 'No slick candidate', `${sl.length} dark patch${sl.length === 1 ? '' : 'es'} set aside below.`, '');
    for (const f of sl) {
      const q = f.properties, k = kindOf(q), src = hasSource(q) ? q.likely_source : null;
      row(k === 'candidate' ? '' : 'quiet', k === 'candidate' ? 'slick' : 'note', KIND[k].c, `${KIND[k].t} · ${fmt(q.area_km2, q.area_km2 < 10 ? 1 : 0)} km²`,
        k === 'candidate' ? `${fmt(q.contrast_db)} dB darker · ${src ? `possible source ${src.level === 'high' ? 'beside it' : 'upwind'}` : 'no source nearby'}` : k === 'calm' ? `radar wind ${fmt(q.radar_wind_ms)} m/s around it` : `dark here in ${q.recurring_passes} passes`,
        q.wind_ms != null ? `${fmt(q.wind_ms)} m/s` : '', () => select({ kind: 'slick', f }, true));
    }
  } else {
    if (!p.vessels_detected) row('quiet', 'vessel', C.ink3, 'Vessel detection was not run on this pass', '', '');
    if (p.mode === 'EW') row('note', 'note', C.warn, 'Wide-swath pass, 40 m pixels', 'Only larger vessels show; sizes are not given.', '');
    const ves = vesselList(d), fix = fixedList(d);
    if (p.vessels_detected && !ves.length && !fix.length) row('quiet', 'vessel', C.ink3, 'No radar target in this pass', '', '');
    for (const f of ves) {
      const q = f.properties;
      row('', 'vessel', C.vessel, lonlat(q.lon, q.lat), q.size_reliable === false ? `radar vessel · ${esc(q.detected_in)}` : `about ${q.length_m} m · ${esc(q.detected_in)}`, `+${fmt(above(q), 0)} dB`, () => select({ kind: 'vessel', f }, true));
    }
    for (const f of fix) {
      const q = f.properties, fx = state.fixedInfo.get(q.static_id);
      row('quiet', 'bay', C.fixed, `Fixed object ${esc(q.static_id || '')}`, fx ? `seen in ${fx.n_passes} passes since ${esc(fx.first_seen)}` : 'same place in several passes', `+${fmt(above(q), 0)} dB`, () => select({ kind: 'fixed', f }, true));
    }
  }
}

/* ------------------------------------------------------------------ live sea state + forecast */
async function loadLive() {
  const pt = (state.index && state.index.study.live_point) || { lon: -16.2, lat: 23.7 };
  const q = `latitude=${pt.lat}&longitude=${pt.lon}&timezone=GMT`;
  const [fc, sea] = await Promise.allSettled([
    getJSON(`https://api.open-meteo.com/v1/forecast?${q}&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m&hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=ms&past_days=2&forecast_days=14`),
    getJSON(`https://marine-api.open-meteo.com/v1/marine?${q}&current=wave_height,wave_direction,wave_period,swell_wave_height,sea_surface_temperature`),
  ]);
  feed('Wind forecast', fc.status === 'fulfilled'); feed('Sea state', sea.status === 'fulfilled');
  if (fc.status === 'fulfilled') {
    const h = fc.value.hourly;
    state.hours = { t: h.time.map((s) => Date.parse(`${s}Z`)), ms: h.wind_speed_10m, dir: h.wind_direction_10m };
    state.live = { ...(state.live || {}), wind: fc.value.current };
  }
  if (sea.status === 'fulfilled') state.live = { ...(state.live || {}), sea: sea.value.current };
  renderNow(); renderNext(); renderWindCard(); renderRose(); renderTimeline();
}
function renderNow() {
  const w = state.live && state.live.wind, s = state.live && state.live.sea;
  $('#now-wind').hidden = !w; $('#now-hs').hidden = !s;
  $('#now-wind b').textContent = w ? fmt(w.wind_speed_10m) : '—';
  $('#now-wind span').textContent = w ? `m/s ${compass(w.wind_direction_10m)}` : 'm/s';
  $('#now-arrow').style.transform = w ? `rotate(${w.wind_direction_10m + 180}deg)` : '';
  $('#now-wind').title = w ? `Model wind now on the shelf west of Dakhla: ${fmt(w.wind_speed_10m)} m/s (${fmt(kn(w.wind_speed_10m), 0)} kn) from ${compass(w.wind_direction_10m)}, gusts ${fmt(w.wind_gusts_10m)} m/s` : 'Live wind is not reachable right now';
  $('#now-hs b').textContent = s ? `${fmt(s.wave_height)} m` : '—';
  $('#now-hs').title = s ? `Waves now: ${fmt(s.wave_height)} m, ${fmt(s.wave_period, 0)} s from ${compass(s.wave_direction)} · swell ${fmt(s.swell_wave_height)} m · sea ${fmt(s.sea_surface_temperature)} °C` : 'Live sea state is not reachable right now';
}
function windAt(t) {
  const H = state.hours; if (!H) return null;
  const i = H.t.findIndex((x) => x >= t);
  if (i <= 0) return null;
  const a = (t - H.t[i - 1]) / (H.t[i] - H.t[i - 1]);
  return H.ms[i - 1] == null || H.ms[i] == null ? null : H.ms[i - 1] * (1 - a) + H.ms[i] * a;
}
function computeNext() {
  const now = Date.now(), out = [];
  for (const o of (state.index && state.index.orbits) || []) {
    const rep = o.repeat_days * 86400000;
    let t = Date.parse(o.last_utc);
    const lastSeen = t;
    while (t <= now) t += rep;
    const prev = t - rep;                     // a pass that has flown but is not on the map yet
    if (prev > lastSeen && now - prev < 36 * 3600000) out.push({ o, t: prev, awaited: true });
    out.push({ o, t, awaited: false });
  }
  state.next = out.sort((a, b) => a.t - b.t);
}
function renderNext() {
  computeNext();
  const chip = $('#next-chip'), tag = $('#timeline-tag'), aw = state.next.find((n) => n.awaited), nx = state.next.find((n) => !n.awaited);
  if (aw) { chip.className = 'pill next wait'; chip.textContent = `Pass flown ${ago(Date.now() - aw.t)} ago · awaited`; tag.className = 'tag wait'; tag.textContent = 'data awaited'; }
  else if (nx) { chip.className = 'pill next'; chip.textContent = `Next pass in ${span(nx.t - Date.now())}`; tag.className = 'tag'; tag.textContent = `next in ${span(nx.t - Date.now())}`; }
  if (nx) chip.title = `Next pass: ${dayLabel(nx.t)} ${timeLabel(nx.t)} local, ${nx.o.mode} ${Math.round(nx.o.resolution_m)} m${windAt(nx.t) != null ? ` · forecast wind ${fmt(windAt(nx.t))} m/s` : ''}`;
}

/* ------------------------------------------------------------------ wind card */
function canvas(id) {
  const c = $(id), dpr = window.devicePixelRatio || 1, w = c.clientWidth || 300, h = +(c.dataset.h || (c.dataset.h = c.getAttribute('height')));
  c.width = w * dpr; c.height = h * dpr; c.style.height = `${h}px`;
  const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h);
  x.font = '10px Outfit, system-ui, sans-serif';
  return { x, w, h };
}
function renderWindCard() {
  const H = state.hours, w = state.live && state.live.wind, p = state.pass;
  const key = (cls, col, t) => `<span style="color:${col}"><i class="${cls}"></i><span style="color:${C.ink3}">${t}</span></span>`;
  let ms, sub;
  if (H && w) { ms = w.wind_speed_10m; sub = `m/s now · from ${compass(w.wind_direction_10m)} · ${fmt(kn(ms), 0)} kn`; $('#card-wind h3').textContent = 'Wind off Dakhla'; }
  else if (p) { const pw = p.wind || {}; ms = p.wind_available ? pw.model_ms : pw.radar_ms; sub = `m/s at this pass · radar ${fmt(pw.radar_ms)}`; $('#card-wind h3').textContent = 'Wind at pass time'; }
  $('#wind-big').textContent = fmt(ms); $('#wind-sub').textContent = sub || '';
  const v = verdict(ms), chip = $('#wind-chip');
  chip.hidden = !v; if (v) { chip.textContent = v.t; chip.className = v.c ? 'warn' : ''; }
  $('#wind-keys').innerHTML = H ? `${key('', C.ink, 'model')}${key('sq', 'rgba(143,220,214,0.45)', `${LO}–${HI} m/s`)}${key('', C.accent, 'passes')}` : `${key('', C.ink, 'model')}${key('sq', C.aqua, 'radar')}${key('sq', 'rgba(143,220,214,0.45)', `${LO}–${HI}`)}`;
  H ? drawForecast() : drawPassWinds();
}
function axes(x, w, h, L, R, T, B, max) {
  const Y = (v) => T + (1 - v / max) * (h - T - B);
  x.fillStyle = 'rgba(143,220,214,0.07)'; x.fillRect(L, Y(HI), w - L - R, Y(LO) - Y(HI));
  x.lineWidth = 1; x.textAlign = 'right'; x.textBaseline = 'middle';
  for (const v of [0, LO, HI]) {
    x.strokeStyle = v ? 'rgba(143,220,214,0.3)' : C.line; x.setLineDash(v ? [3, 4] : []);
    x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(w - R, Y(v)); x.stroke(); x.setLineDash([]);
    x.fillStyle = C.ink3; x.fillText(v, L - 6, Y(v));
  }
  x.textBaseline = 'alphabetic';
  return Y;
}
function area(x, pts, base, top, c0, c1) {
  if (pts.length < 2) return;
  const g = x.createLinearGradient(0, top, 0, base); g.addColorStop(0, c0); g.addColorStop(1, c1);
  x.fillStyle = g; x.beginPath(); x.moveTo(pts[0][0], base); for (const [px, py] of pts) x.lineTo(px, py); x.lineTo(pts[pts.length - 1][0], base); x.closePath(); x.fill();
}
function stroke(x, pts, color, width, dash = []) {
  if (pts.length < 2) return;
  x.strokeStyle = color; x.lineWidth = width; x.lineJoin = 'round'; x.setLineDash(dash);
  x.beginPath(); pts.forEach(([px, py], i) => (i ? x.lineTo(px, py) : x.moveTo(px, py))); x.stroke(); x.setLineDash([]);
}
function drawForecast() {
  const { x, w, h } = canvas('#chart-wind'), H = state.hours;
  const now = Date.now(), t0 = now - 36 * 3600000, t1 = now + 7.5 * 86400000;
  const L = 24, R = 6, T = 10, B = 17, max = Math.max(15, ...H.ms.filter((v, i) => H.t[i] >= t0 && H.t[i] <= t1 && v != null)) + 1;
  const X = (t) => L + (t - t0) / (t1 - t0) * (w - L - R), Y = axes(x, w, h, L, R, T, B, max);
  x.textAlign = 'center'; x.fillStyle = C.ink3;
  const d0 = new Date(t0); d0.setUTCHours(0, 0, 0, 0);
  for (let t = +d0 + 86400000; t < t1; t += 86400000) if (X(t + 43200000) < w - 8) x.fillText(new Date(t).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }), X(t + 43200000), h - 4);
  const pts = []; H.t.forEach((t, i) => { if (t >= t0 && t <= t1 && H.ms[i] != null) pts.push([X(t), Y(H.ms[i]), t]); });
  const past = pts.filter((p) => p[2] <= now), fut = pts.filter((p) => p[2] >= now - 3600000);
  area(x, past, h - B, T, 'rgba(255,138,76,0.42)', 'rgba(255,138,76,0)');
  area(x, fut, h - B, T, 'rgba(143,220,214,0.16)', 'rgba(143,220,214,0)');
  stroke(x, past, C.ink, 1.7); stroke(x, fut, 'rgba(238,245,245,0.72)', 1.5, [1, 0]);
  for (const n of state.next) if (n.t > t0 && n.t < t1) { stroke(x, [[X(n.t), T], [X(n.t), h - B]], n.awaited ? C.warn : 'rgba(255,164,102,0.75)', 1.2, [2, 3]); x.fillStyle = C.ink2; x.fillText(n.o.mode, X(n.t), T - 2); }
  for (const p of state.passes) { const t = Date.parse(p.date_utc), v = windAt(t); if (t > t0 && t < now && v != null) { x.fillStyle = C.accent; x.beginPath(); x.arc(X(t), Y(v), 3, 0, 7); x.fill(); } }
  const vn = windAt(now);
  stroke(x, [[X(now), T], [X(now), h - B]], C.accent, 1, [3, 3]);
  if (vn != null) { x.fillStyle = '#10222a'; x.strokeStyle = C.accent; x.lineWidth = 2; x.beginPath(); x.arc(X(now), Y(vn), 4, 0, 7); x.fill(); x.stroke(); }
}
function drawPassWinds() {            // fallback when the live forecast is not reachable: wind at the time of each pass
  const { x, w, h } = canvas('#chart-wind'), P = state.passes.filter((p) => p.wind);
  if (P.length < 2) return;
  const L = 24, R = 8, T = 10, B = 17, t0 = Date.parse(P[0].date_utc), t1 = Date.parse(P[P.length - 1].date_utc);
  const val = (p) => (p.wind_available ? p.wind.model_ms : null), max = Math.max(15, ...P.map((p) => Math.max(val(p) || 0, p.wind.radar_ms || 0))) + 1;
  const X = (t) => L + (t - t0) / Math.max(1, t1 - t0) * (w - L - R), Y = axes(x, w, h, L, R, T, B, max);
  const pts = P.filter((p) => val(p) != null).map((p) => [X(Date.parse(p.date_utc)), Y(val(p))]);
  area(x, pts, h - B, T, 'rgba(255,138,76,0.36)', 'rgba(255,138,76,0)'); stroke(x, pts, C.ink, 1.6);
  for (const p of P) if (p.wind.radar_ms != null) { x.fillStyle = C.aqua; x.fillRect(X(Date.parse(p.date_utc)) - 2, Y(p.wind.radar_ms) - 2, 4, 4); }
  const cur = state.pass && P.includes(state.pass) ? state.pass : null;
  if (cur) { const cx = X(Date.parse(cur.date_utc)), v = val(cur) ?? cur.wind.radar_ms; stroke(x, [[cx, T], [cx, h - B]], C.accent, 1, [3, 3]); x.fillStyle = '#10222a'; x.strokeStyle = C.accent; x.lineWidth = 2; x.beginPath(); x.arc(cx, Y(v), 4, 0, 7); x.fill(); x.stroke(); }
  x.fillStyle = C.ink3; x.textAlign = 'left'; x.fillText(dateLabel(P[0].date_utc), L, h - 4); x.textAlign = 'right'; x.fillText(dateLabel(P[P.length - 1].date_utc), w - R, h - 4);
}

/* ------------------------------------------------------------------ wind rose */
function renderRose() {
  const H = state.hours;
  let samples, label;
  if (H) { samples = H.t.map((t, i) => [H.dir[i], H.ms[i]]).filter(([d, m]) => d != null && m != null); label = `${Math.round(samples.length / 24)} days · shelf`; }
  else if (state.data && state.data.wind) { samples = windCells(state.data.wind).map((k) => [dirFrom(k.u, k.v), Math.hypot(k.u, k.v)]); label = 'this pass · whole box'; }
  $('#rose-span').textContent = samples && samples.length ? label : '';
  $('#rose-keys').innerHTML = BINS.map((b) => `<span><i class="sq" style="background:${b.c}"></i>${b.t}</span>`).join('');
  if (!samples || !samples.length) { $('#rose').innerHTML = '<div class="skeleton">No wind data.</div>'; return; }
  const N = 16, sect = Array.from({ length: N }, () => BINS.map(() => 0));
  for (const [d, m] of samples) sect[Math.round(d / (360 / N)) % N][BINS.findIndex((b) => m < b.max)]++;
  const tot = sect.map((s) => s.reduce((a, b) => a + b, 0)), top = Math.max(...tot), dom = tot.indexOf(top);
  const R0 = 13, R = 60, rad = (a) => (a - 90) * Math.PI / 180, P = (a, r) => `${(r * Math.cos(rad(a))).toFixed(1)} ${(r * Math.sin(rad(a))).toFixed(1)}`;
  let wedges = '';
  sect.forEach((s, i) => {
    let cum = 0;
    const a0 = i * 360 / N - 9, a1 = i * 360 / N + 9;
    s.forEach((n, k) => {
      if (!n) return;
      const r0 = R0 + (R - R0) * cum / top, r1 = R0 + (R - R0) * (cum + n) / top; cum += n;
      wedges += `<path d="M${P(a0, r0)}L${P(a0, r1)}A${r1.toFixed(1)} ${r1.toFixed(1)} 0 0 1 ${P(a1, r1)}L${P(a1, r0)}A${r0.toFixed(1)} ${r0.toFixed(1)} 0 0 0 ${P(a0, r0)}Z" fill="${BINS[k].c}" stroke="#12252c" stroke-width="0.7"/>`;
    });
  });
  const rings = [1 / 3, 2 / 3, 1].map((f) => `<circle r="${(R0 + (R - R0) * f).toFixed(1)}" fill="none" stroke="rgba(255,255,255,0.09)"/>`).join('');
  const marks = [['N', 0], ['E', 90], ['S', 180], ['W', 270]].map(([t, a]) => `<text x="${(72 * Math.cos(rad(a))).toFixed(1)}" y="${(72 * Math.sin(rad(a)) + 3).toFixed(1)}" text-anchor="middle">${t}</text>`).join('');
  $('#rose').innerHTML = `<svg viewBox="-80 -80 160 160" role="img" aria-label="Wind rose: wind mostly from ${compass(dom * 22.5)}">${rings}<path d="M-64 0H64M0 -64V64" stroke="rgba(255,255,255,0.07)"/>${wedges}
    <circle r="${R0 - 1.5}" fill="#eef5f5"/><text class="ctr" y="3.8" text-anchor="middle">${compass(dom * 22.5)}</text>${marks}</svg>`;
}

/* ------------------------------------------------------------------ pass timeline */
function renderTimeline() {
  const box = $('#timeline'), idx = state.index;
  if (!idx) return;
  const now = Date.now(), t0 = now - 34 * 86400000, t1 = now + 13 * 86400000, X = (t) => `${(100 * (t - t0) / (t1 - t0)).toFixed(2)}%`;
  box.innerHTML = '';
  for (const o of idx.orbits) {
    const track = el('div', { class: 'tl-track' });
    for (const p of state.passes) {
      const t = Date.parse(p.date_utc);
      if (p.orbit_code !== o.code || t < t0) continue;
      const c = p.counts || {};
      const b = el('button', { class: `tl-pass${p.mode === 'EW' ? ' ew' : ''}${c.slicks ? ' slick' : ''}${p.pass_id === state.pid ? ' on' : ''}`, style: `left:${X(t)}`,
        title: `${dayLabel(t)} ${timeLabel(t)} · ${c.vessels ?? 0} vessels · ${c.slicks ?? 0} slick candidate${c.slicks === 1 ? '' : 's'}`, 'aria-label': `Open the pass of ${dayLabel(t)}` });
      b.onclick = () => selectPass(p.pass_id);
      track.append(b);
    }
    const rep = o.repeat_days * 86400000;
    for (let t = Date.parse(o.last_utc) + rep; t < t1; t += rep) {
      const flown = t <= now;
      track.append(el('span', { class: `tl-pass ${flown ? 'awaited' : 'future'}`, style: `left:${X(t)}`, title: flown ? `${dayLabel(t)} ${timeLabel(t)} · flown, not on the map yet` : `${dayLabel(t)} ${timeLabel(t)} · expected${windAt(t) != null ? ` · forecast wind ${fmt(windAt(t))} m/s` : ''}` }));
    }
    const row = el('div', { class: 'tl-row' }, `<span class="tl-name"><b>${o.code.slice(0, 4)} ${o.direction === 'ASCENDING' ? '↑' : '↓'}</b><i>${o.mode} ${Math.round(o.resolution_m)} m · ${o.repeat_days} d</i></span>`);
    row.append(track); box.append(row);
  }
  const axis = el('div', { class: 'tl-axis' });
  const d = new Date(t0); d.setUTCHours(0, 0, 0, 0);
  const pxDay = Math.max(1, (box.clientWidth - 86) / 47);   // keep date labels clear of the "now" pill
  for (let t = +d + 86400000; t < t1 - 2 * 86400000; t += 86400000) if (new Date(t).getUTCDay() === 1 && Math.abs(t - now) / 86400000 * pxDay > 42) axis.append(el('span', { style: `left:${X(t)}` }, dLocal(t, { day: '2-digit', month: 'short' })));
  box.append(axis);
  box.append(el('i', { class: 'tl-now', style: `left:calc(var(--name) + (100% - var(--name)) * ${((now - t0) / (t1 - t0)).toFixed(4)})` }));
  const shown = state.passes.filter((p) => Date.parse(p.date_utc) >= t0).length;
  $('#timeline-sub').textContent = `${idx.orbits.length} tracks · ${shown} passes in the last 34 days · ${state.passes.length} on the map`;
}

/* ------------------------------------------------------------------ search */
function searchHits(q) {
  q = q.trim().toLowerCase(); if (!q) return [];
  const hits = [];
  for (const p of [...state.passes].reverse()) {
    const hay = `${p.pass_id} ${dayLabel(p.date_utc)} ${dLocal(p.date_utc, { day: 'numeric', month: 'long' })} ${p.orbit_code} ${p.mode} ${SAT[p.platform] || ''} pass`.toLowerCase();
    if (hay.includes(q)) hits.push({ icon: 'passes', title: `${dayLabel(p.date_utc)} · ${timeLabel(p.date_utc)}`, sub: `Pass · ${p.orbit_code.replace('_', ' ')} · ${modeLabel(p)} · ${p.counts.vessels ?? 0} vessels`, go: () => selectPass(p.pass_id, { fitTo: true }) });
  }
  for (const [id, fx] of state.fixedInfo) {
    if (!`${id} fixed object`.toLowerCase().includes(q)) continue;
    hits.push({ icon: 'bay', title: `Fixed object ${id}`, sub: `${lonlat(fx.lon, fx.lat)} · seen in ${fx.n_passes} passes`, go: () => {
      const f = state.data && state.data.vessels.features.find((v) => v.properties.static_id === id);
      if (f) select({ kind: 'fixed', f }, true); else map.easeTo({ center: [fx.lon, fx.lat], zoom: 11.5 });
    } });
  }
  if (state.data) vesselList(state.data).forEach((f, i) => {
    const p = f.properties;
    if (`${p.id} vessel ${i + 1} ${lonlat(p.lon, p.lat)}`.toLowerCase().includes(q)) hits.push({ icon: 'vessel', title: `Vessel ${i + 1} of this pass`, sub: `${lonlat(p.lon, p.lat)} · +${fmt(above(p), 0)} dB`, go: () => select({ kind: 'vessel', f }, true) });
  });
  return hits.slice(0, 8);
}
function renderSearch() {
  const box = $('#search-results'), q = $('#search').value, hits = searchHits(q);
  box.hidden = !q.trim();
  if (box.hidden) return [];
  const r = $('#search-box').getBoundingClientRect(); box.style.left = `${r.left}px`; box.style.width = `${Math.max(300, r.width)}px`;
  box.innerHTML = hits.length ? '' : '<div class="skeleton">Nothing matches. Try a date (“4 Dec”), a track (“R023”) or a fixed object (“F0011”).</div>';
  hits.forEach((h, i) => { const b = el('button', { class: `hit${i ? '' : ' first'}` }, `${ic(h.icon)}<span><b>${esc(h.title)}</b><i>${esc(h.sub)}</i></span>`); b.onclick = () => { h.go(); closeSearch(); }; box.append(b); });
  return hits;
}
function closeSearch() { $('#search').value = ''; $('#search-results').hidden = true; $('#search').blur(); }

/* ------------------------------------------------------------------ furniture */
function feed(name, ok) {
  let f = [...$('#feeds').children].find((c) => c.dataset.n === name);
  if (!f) { f = el('i', { 'data-n': name }); $('#feeds').append(f); }
  f.className = `feed ${ok ? 'ok' : 'err'}`; f.title = `${name}: ${ok ? 'ok' : 'not reachable'}`;
  $('#feeds').title = [...$('#feeds').children].map((c) => c.title).join(' · ');
}
function clocks() {
  const now = new Date(), t = (tz) => now.toLocaleTimeString('en-GB', { timeZone: tz, hour12: false });
  $('#clock-utc').textContent = t('UTC'); $('#clock').title = `Dakhla local time ${t(TZ)}`;
}
function setTilt(on) {
  state.tilt = on; $('#btn-3d').setAttribute('aria-pressed', on);
  map.easeTo({ ...view(), duration: 800 });
}
$('#pass-pill').onclick = () => togglePop('passes');
$('#btn-passes').onclick = () => togglePop('passes');
$('#btn-layers').onclick = () => togglePop('layers');
$('#btn-home').onclick = () => fit(HOME);
$('#btn-bay').onclick = () => fit(BAY);
$('#btn-pass').onclick = fitPass;
$('#btn-3d').onclick = () => setTilt(!state.tilt);
$('#btn-sat').onclick = () => {
  state.sat = !state.sat; $('#btn-sat').setAttribute('aria-pressed', state.sat);
  map.setLayoutProperty('bm-night', 'visibility', state.sat ? 'none' : 'visible');
  map.setLayoutProperty('bm-sat', 'visibility', state.sat ? 'visible' : 'none');
};
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); });
$('#find-seg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setFind(b.dataset.f); });
$('#btn-about').onclick = () => $('#about').showModal();
$('#about-close').onclick = () => $('#about').close();
$('#about').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$('#next-chip').onclick = () => $('#card-passes').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
$('#radar-opacity').oninput = (e) => { if (map.getLayer('radar')) map.setPaintProperty('radar', 'raster-opacity', e.target.value / 100); };
$('#search').addEventListener('input', renderSearch);
$('#search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { const h = searchHits($('#search').value)[0]; if (h) { h.go(); closeSearch(); } }
  if (e.key === 'Escape') closeSearch();
});
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.pop, #pass-pill, .rail, #search-box')) { togglePop(null); if (!$('#search-results').hidden) closeSearch(); }
});
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea') || $('#about').open) return;
  if (e.key === 'ArrowLeft') stepPass(-1); else if (e.key === 'ArrowRight') stepPass(1);
  else if (e.key === 'Escape') { togglePop(null); select(null); }
  else if (e.key === '/') { e.preventDefault(); $('#search').focus(); }
});
window.addEventListener('resize', () => { map.setPadding(pad()); renderWindCard(); renderTimeline(); });

/* ------------------------------------------------------------------ boot */
async function loadIndex() {
  const idx = await getJSON(`${DATA}index.json?t=${Math.floor(Date.now() / 60000)}`);
  state.index = idx; state.passes = idx.passes || [];
  feed('Radar passes', true);
  return idx;
}
async function boot() {
  clocks(); setInterval(clocks, 1000);
  $('#btn-3d').setAttribute('aria-pressed', state.tilt);
  renderLayers(); renderLegend();
  let idx;
  try { idx = await loadIndex(); } catch (err) { feed('Radar passes', false); $('#detail').innerHTML = '<div class="skeleton">The pass index could not be loaded.</div>'; console.error(err); loadLive(); return; }
  Promise.all([getJSON(`${DATA}coast.geojson`), ready]).then(([g]) => map.getSource('coast').setData(g)).catch(() => {});
  getJSON(`${DATA}${idx.fixed_objects.file}?t=${Date.parse(idx.generated_utc)}`).then((g) => { g.features.forEach((f) => state.fixedInfo.set(f.properties.static_id, f.properties)); renderFindings(); }).catch(() => {});
  for (const p of idx.study.places || []) {
    new maplibregl.Marker({ element: el('div', { class: `place-label${p.key ? ' key' : ' minor'}${p.water ? ' water' : ''}` }, esc(p.name)), anchor: 'bottom' }).setLngLat([p.lon, p.lat]).addTo(map);
  }
  $('#about-minpass').textContent = idx.fixed_objects.min_passes; $('#about-span').textContent = idx.fixed_objects.min_span_days;
  $('#about-orbits').innerHTML = `<tr><th>Orbit</th><th>Image</th><th>Local time</th><th>Every</th></tr>` + idx.orbits.map((o) =>
    `<tr><td>${o.code.replace('_', ' ')}<br><span class="muted">${esc(o.note || '')}</span></td><td>${o.mode} ${Math.round(o.resolution_m)} m</td><td>${timeLabel(o.last_utc)}</td><td>${o.repeat_days} days</td></tr>`).join('');
  const want = decodeURIComponent(location.hash.slice(1));
  await selectPass(state.passes.some((p) => p.pass_id === want) ? want : idx.default_pass);
  renderNext(); renderWindCard(); renderRose(); renderTimeline();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(renderWindCard);
  loadLive(); setInterval(loadLive, 15 * 60000);
  setInterval(() => { renderNext(); renderTimeline(); }, 60000);
  // pick up a newly published pass without a reload
  setInterval(async () => {
    const before = state.passes.length ? state.passes[state.passes.length - 1].pass_id : null, onLatest = state.pid === before;
    try { await loadIndex(); } catch { feed('Radar passes', false); return; }
    const latest = state.passes.length ? state.passes[state.passes.length - 1].pass_id : null;
    if (latest !== before && onLatest) selectPass(latest); else { state.pass = state.passes.find((p) => p.pass_id === state.pid) || state.pass; renderPassList(); renderTimeline(); }
  }, 10 * 60000);
}
boot();
