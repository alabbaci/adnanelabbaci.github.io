/* Dakhla Coast Monitor: viewer.
 * Static page. Reads data/index.json and the per-pass files written by the pipeline
 * (pipeline/dcm), plus live wind and sea state from Open-Meteo in the browser. */
const TZ = 'Africa/El_Aaiun';
const DATA = 'data/';
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const HOME = [[-17.0, 22.8], [-15.2, 24.6]];
const BAY = [[-16.15, 23.5], [-15.6, 24.0]];
const kindOf = (p) => p.kind || (p.recurring ? 'recurring' : 'candidate');
const KIND = { candidate: { c: '#ff8a5c', t: 'Slick candidate', s: 'not confirmed oil' }, recurring: { c: '#b79a8f', t: 'Recurring dark area' }, calm: { c: '#8e9dc6', t: 'Calm-water patch', s: 'light wind around it' } };
const C = { vessel: '#36d6c9', slick: '#ff8a5c', recur: '#b79a8f', calm: '#8e9dc6', fixed: '#8fa3b8', gold: '#e8b44c', ink3: '#6f827e', line: 'rgba(190,220,215,0.13)' };
const LO = 3, HI = 12;                       // wind range (m/s) in which radar can assess slicks
const LATENCY_H = 10;                        // typical delay between a pass and its data on the map

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const el = (tag, attrs = {}, html = '') => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); e.innerHTML = html; return e; };
const fmt = (v, n = 1) => (v == null || Number.isNaN(+v) ? '—' : (+v).toFixed(n));
const compass = (deg) => (deg == null ? '—' : ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(((deg % 360) + 360) % 360 / 22.5) % 16]);
const kn = (ms) => ms * 1.94384;
const dLocal = (d, o) => new Date(d).toLocaleString('en-GB', { timeZone: TZ, ...o });
const dayLabel = (d) => dLocal(d, { weekday: 'short', day: '2-digit', month: 'short' });
const timeLabel = (d) => dLocal(d, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const utcLabel = (d) => new Date(d).toISOString().slice(11, 16) + ' UTC';
const lonlat = (lon, lat) => `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? 'E' : 'W'}`;
const span = (ms) => {
  const m = Math.round(Math.abs(ms) / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m % 60} min` : `${m} min`;
};
const SAT = { S1A: 'Sentinel-1A', S1C: 'Sentinel-1C', S1D: 'Sentinel-1D' };
const modeLabel = (p) => `${p.mode} · ${Math.round(p.resolution_m)} m`;
const above = (p) => p.peak_vv_db - p.bg_vv_db;      // how far a target stands above the sea around it, dB
const verdict = (ms) => (ms == null ? null : ms < LO ? { t: 'too calm', c: 'lvl-1' } : ms > HI ? { t: 'too rough', c: 'lvl-2' } : { t: 'good', c: 'lvl-0' });

const state = { index: null, passes: [], pid: null, pass: null, data: {}, cache: new Map(), selected: null, fixedInfo: new Map(),
  live: null, hours: null, next: [], basemap: 'night', history: null, popup: null };

const LAYERS = [
  { id: 'radar', label: 'Radar image', color: '#cfd8d6', on: true, ids: ['radar'] },
  { id: 'vessels', label: 'Radar vessels', color: C.vessel, on: true, ids: ['vessels'] },
  { id: 'fixed', label: 'Fixed objects', color: C.fixed, on: true, ids: ['fixed'] },
  { id: 'slicks', label: 'Slick candidates', color: C.slick, on: true, ids: ['slicks-fill', 'slicks-line', 'links'] },
  { id: 'wind', label: 'Wind at pass time', color: C.gold, on: false, ids: ['wind'] },
  { id: 'footprint', label: 'Pass coverage', color: '#7b8f8b', on: true, ids: ['footprint'] },
  { id: 'history', label: 'Vessels, all passes', color: '#2f9c94', on: false, ids: ['history'] },
  { id: 'truecolor', label: 'Satellite photo, same day', color: '#7fb37a', on: false, ids: ['gibs-true'] },
  { id: 'chl', label: 'Chlorophyll, same day', color: '#5fd38d', on: false, ids: ['gibs-chl'] },
];
const GIBS = {
  'gibs-true': { layer: 'VIIRS_NOAA20_CorrectedReflectance_TrueColor', set: 'GoogleMapsCompatible_Level9', ext: 'jpg', maxzoom: 9, opacity: 1 },
  'gibs-chl': { layer: 'VIIRS_NOAA20_Chlorophyll_a', set: 'GoogleMapsCompatible_Level7', ext: 'png', maxzoom: 7, opacity: 0.8 },
};
const gibsTiles = (g, day) => [`https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${g.layer}/default/${day}/${g.set}/{z}/{y}/{x}.${g.ext}`];
const EMPTY = { type: 'FeatureCollection', features: [] };
const today = new Date().toISOString().slice(0, 10);

/* ------------------------------------------------------------------ map */
const map = new maplibregl.Map({
  container: 'map', attributionControl: { compact: true }, maxZoom: 14, minZoom: 5, dragRotate: false,
  bounds: HOME, fitBoundsOptions: { padding: pad() },
  style: {
    version: 8,
    sources: {
      'bm-night': { type: 'raster', tiles: [`${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 16, attribution: '© Esri, TomTom, Garmin, © OpenStreetMap' },
      'bm-sat': { type: 'raster', tiles: [`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
      ...Object.fromEntries(Object.entries(GIBS).map(([k, g]) => [k, { type: 'raster', tiles: gibsTiles(g, today), tileSize: 256, maxzoom: g.maxzoom, attribution: 'NASA GIBS' }])),
      ...Object.fromEntries(['coast', 'footprint', 'slicks', 'links', 'vessels', 'wind', 'history', 'sel'].map((k) => [k, { type: 'geojson', data: EMPTY }])),
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#06090a' } },
      { id: 'bm-sat', type: 'raster', source: 'bm-sat', layout: { visibility: 'none' } },
      { id: 'bm-night', type: 'raster', source: 'bm-night' },
      { id: 'gibs-true', type: 'raster', source: 'gibs-true', layout: { visibility: 'none' } },
      { id: 'gibs-chl', type: 'raster', source: 'gibs-chl', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.8 } },
      { id: 'footprint', type: 'line', source: 'footprint', paint: { 'line-color': '#9db3ae', 'line-width': 1, 'line-dasharray': [3, 3], 'line-opacity': 0.55 } },
      { id: 'coast', type: 'line', source: 'coast', paint: { 'line-color': '#e8b44c', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.5, 11, 1.1], 'line-opacity': 0.55 } },
      { id: 'slicks-fill', type: 'fill', source: 'slicks', paint: { 'fill-color': ['match', ['get', 'kind'], 'recurring', C.recur, 'calm', C.calm, C.slick], 'fill-opacity': ['match', ['get', 'kind'], 'candidate', 0.26, 0.12] } },
      { id: 'slicks-line', type: 'line', source: 'slicks', paint: { 'line-color': ['match', ['get', 'kind'], 'recurring', C.recur, 'calm', C.calm, C.slick], 'line-width': ['match', ['get', 'kind'], 'candidate', 1.6, 1] } },
      { id: 'links', type: 'line', source: 'links', paint: { 'line-color': C.slick, 'line-width': 1, 'line-dasharray': [2, 2], 'line-opacity': 0.9 } },
      { id: 'wind', type: 'symbol', source: 'wind', layout: { visibility: 'none', 'icon-image': 'arrow', 'icon-rotate': ['get', 'to'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true,
          'icon-size': ['interpolate', ['linear'], ['get', 'ms'], 0, 0.35, 6, 0.6, 15, 1] }, paint: { 'icon-opacity': 0.9 } },
      { id: 'history', type: 'circle', source: 'history', layout: { visibility: 'none' }, paint: { 'circle-color': '#36d6c9', 'circle-opacity': 0.35, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 1.6, 11, 3.5] } },
      { id: 'fixed', type: 'circle', source: 'vessels', filter: ['==', ['get', 'static'], true],
        paint: { 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': C.fixed, 'circle-stroke-width': 1.4, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 2.5, 11, 5.5] } },
      { id: 'vessels', type: 'circle', source: 'vessels', filter: ['!=', ['get', 'static'], true],
        paint: { 'circle-color': C.vessel, 'circle-stroke-color': '#04201e', 'circle-stroke-width': 1,
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, ['interpolate', ['linear'], ['get', 'length_m'], 40, 2.4, 300, 4.2], 11, ['interpolate', ['linear'], ['get', 'length_m'], 40, 4.5, 300, 8.5]] } },
      { id: 'sel-ring', type: 'circle', source: 'sel', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2, 'circle-radius': 13 } },
      { id: 'sel-line', type: 'line', source: 'sel', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': '#fff', 'line-width': 2.2 } },
    ],
  },
});
const zoomClass = () => document.body.classList.toggle('zoom-mid', map.getZoom() < 9.2);
map.on('zoom', zoomClass); zoomClass();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'nautical' }), 'bottom-right');
function pad() {
  const wide = window.innerWidth > 900;
  return wide ? { top: 70, bottom: 60, left: 300, right: 370 } : { top: 110, bottom: 90, left: 16, right: 16 };
}
function arrowImage() {
  const s = 48, c = Object.assign(document.createElement('canvas'), { width: s, height: s }), x = c.getContext('2d');
  x.translate(s / 2, s / 2); x.strokeStyle = '#06090a'; x.fillStyle = C.gold; x.lineWidth = 2; x.lineJoin = 'round';
  x.beginPath(); x.moveTo(0, -20); x.lineTo(9, -6); x.lineTo(3, -6); x.lineTo(3, 20); x.lineTo(-3, 20); x.lineTo(-3, -6); x.lineTo(-9, -6); x.closePath();
  x.stroke(); x.fill();
  return x.getImageData(0, 0, s, s);
}
const ready = new Promise((res) => map.on('load', () => { map.addImage('arrow', arrowImage()); res(); }));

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
function windPoints(w) {
  const g = w && w.grid;
  if (!g || !g.u) return EMPTY;
  const step = 3, f = [];
  for (let r = 1; r < g.ny; r += step) for (let c = 1; c < g.nx; c += step) {
    const u = g.u[r][c], v = g.v[r][c];
    if (u == null || v == null) continue;
    const lon = g.west + (c + 0.5) * (g.east - g.west) / g.nx, lat = g.north - (r + 0.5) * (g.north - g.south) / g.ny;
    const ms = Math.hypot(u, v);
    f.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: { ms: +ms.toFixed(1), to: (Math.atan2(u, v) * 180 / Math.PI + 360) % 360, from: (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360, radar: g.radar_speed ? g.radar_speed[r][c] : null } });
  }
  return { type: 'FeatureCollection', features: f };
}
function linkLines(slicks) {
  const f = [];
  for (const s of slicks.features) {
    const p = s.properties, src = p.likely_source;
    if (src && src.lon != null && kindOf(p) === 'candidate') f.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[p.lon, p.lat], [src.lon, src.lat]] }, properties: {} });
  }
  return { type: 'FeatureCollection', features: f };
}

/* ------------------------------------------------------------------ pass selection */
async function selectPass(pid, { fit = false } = {}) {
  const p = state.passes.find((x) => x.pass_id === pid) || state.passes[state.passes.length - 1];
  if (!p) return;
  state.pid = p.pass_id; state.pass = p;
  select(null);
  renderPassList(); renderPassCard(null);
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
  renderPassCard(d); renderLists(d); renderLayers(); drawActivity();
  if (fit) fitPass();
}
const fitPass = () => { const b = state.pass && state.pass.bounds; if (b) map.fitBounds([[b.west, b.south], [b.east, b.north]], { padding: pad(), duration: 600 }); };
function stepPass(dir) {
  const i = state.passes.findIndex((x) => x.pass_id === state.pid) + dir;
  if (i >= 0 && i < state.passes.length) selectPass(state.passes[i].pass_id);
}

/* ------------------------------------------------------------------ left panel */
function renderPassList() {
  const list = $('#pass-list'); list.innerHTML = '';
  for (const p of [...state.passes].reverse()) {
    const c = p.counts || {};
    const b = el('button', { class: `pass${p.pass_id === state.pid ? ' on' : ''}`, role: 'option', 'aria-selected': p.pass_id === state.pid, 'data-pid': p.pass_id },
      `<b>${dayLabel(p.date_utc)} · ${timeLabel(p.date_utc)}</b><i class="${p.mode === 'EW' ? 'ew' : ''}">${modeLabel(p)}</i>
       <u><span style="--c:${C.vessel}" class="${c.vessels ? '' : 'z'}">${c.vessels ?? '—'} vessels</span><span style="--c:${C.slick}" class="${c.slicks ? '' : 'z'}">${c.slicks ?? 0} slick${c.slicks === 1 ? '' : 's'}</span>${p.wind_available ? '' : '<span style="--c:#e8c84c">radar wind only</span>'}</u>`);
    b.onclick = () => selectPass(p.pass_id);
    list.append(b);
  }
  const i = state.passes.findIndex((x) => x.pass_id === state.pid);
  $('#pass-label').textContent = state.pass ? `${dayLabel(state.pass.date_utc)} ${timeLabel(state.pass.date_utc)}` : '—';
  $('#pass-prev').disabled = i <= 0; $('#pass-next').disabled = i >= state.passes.length - 1;
  $('#pass-total').textContent = state.passes.length;
  const on = list.querySelector('.pass.on');
  if (on) on.scrollIntoView({ block: 'nearest' });
}
function renderLayers() {
  const box = $('#layer-list'); box.innerHTML = '';
  const c = (state.pass && state.pass.counts) || {};
  const counts = { vessels: c.vessels, fixed: c.fixed, slicks: c.slicks, history: state.history ? state.history.features.length : null };
  for (const l of LAYERS) {
    const b = el('button', { class: `layer${l.on ? ' on' : ''}`, style: `--c:${l.color}`, 'aria-pressed': l.on }, `<i class="sw"></i><span>${esc(l.label)}</span><em>${counts[l.id] ?? ''}</em>`);
    b.onclick = () => toggleLayer(l);
    box.append(b);
  }
  const sw = (k) => `<div class="row"><i style="background:${KIND[k].c}55;border:1px solid ${KIND[k].c}"></i>${KIND[k].t}</div>`;
  $('#legend').innerHTML = `<div class="row"><i class="ramp"></i>Radar: smooth sea dark, rough sea bright</div>${sw('candidate')}${sw('calm')}${sw('recurring')}`;
}
async function toggleLayer(l) {
  l.on = !l.on;
  if (l.id === 'history' && l.on && !state.history) await loadHistory();
  await ready;
  for (const id of l.ids) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', l.on ? 'visible' : 'none');
  renderLayers();
}
async function loadHistory() {
  const all = await Promise.all(state.passes.map((p) => loadPass(p).catch(() => null)));
  const f = [];
  all.forEach((d, i) => d && d.vessels.features.forEach((v) => { if (!v.properties.static) f.push({ type: 'Feature', geometry: v.geometry, properties: { pass_id: state.passes[i].pass_id } }); }));
  state.history = { type: 'FeatureCollection', features: f };
  map.getSource('history').setData(state.history);
}

/* ------------------------------------------------------------------ right panel: pass */
function renderPassCard(d) {
  const p = state.pass; if (!p) return;
  const age = Date.now() - new Date(p.date_utc);
  $('#pass-age').textContent = `${span(age)} ago`;
  const c = p.counts || {}, w = p.wind || {}, v = verdict(w.model_ms ?? w.radar_ms);
  $('#pass-body').className = '';
  $('#pass-body').innerHTML = `
    <div class="big"><b>${timeLabel(p.date_utc)}</b><span>${dayLabel(p.date_utc)} · local time<br>${utcLabel(p.date_utc)}</span></div>
    <div class="hz" style="grid-template-columns:repeat(3,1fr)">
      <div class="lvl-0"><i>Vessels</i><b style="color:${C.vessel}">${p.vessels_detected ? c.vessels : '—'}</b><u>radar targets</u></div>
      <div class="lvl-0"><i>Slicks</i><b style="color:${C.slick}">${c.slicks ?? 0}</b><u>${(c.slicks_recurring || 0) + (c.slicks_calm || 0) ? `+ ${(c.slicks_recurring || 0) + (c.slicks_calm || 0)} set aside` : 'candidates'}</u></div>
      <div class="lvl-0"><i>Fixed</i><b style="color:${C.fixed}">${c.fixed ?? 0}</b><u>objects</u></div>
    </div>
    <dl class="kvs">
      <dt>Satellite</dt><dd>${esc(SAT[p.platform] || p.platform)} · orbit ${p.relative_orbit} ${p.orbit_direction === 'ASCENDING' ? '↑ north' : '↓ south'}</dd>
      <dt>Image</dt><dd>${p.mode === 'IW' ? 'IW, 20 m pixels' : 'EW wide swath, 40 m pixels'}</dd>
      <dt>Sea imaged</dt><dd>${Number(p.sea_km2).toLocaleString('en')} km²</dd>
      <dt>Wind, model</dt><dd>${p.wind_available ? `${fmt(w.model_ms)} m/s · 6 h mean ${fmt(w.model_mean6h_ms)}` : 'not available'}</dd>
      <dt>Wind, from radar</dt><dd>${fmt(w.radar_ms)} m/s</dd>
      <dt>Slicks assessable on</dt><dd>${fmt(p.assessable_pct, 0)} % of the sea${v ? ` · <span class="${v.c}">${v.t}</span>` : ''}</dd>
    </dl>
    ${p.wind_note ? `<p class="warn">${esc(p.wind_note)}</p>` : ''}
    ${p.mode === 'EW' ? '<p class="note">Wide-swath pass: covers the whole box, but at 40 m only larger vessels show and sizes are not reliable.</p>' : ''}`;
}
function renderLists(d) {
  const rank = { candidate: 0, calm: 1, recurring: 2 };
  const sl = [...d.slicks.features].sort((a, b) => rank[kindOf(a.properties)] - rank[kindOf(b.properties)] || b.properties.area_km2 - a.properties.area_km2);
  const nk = (k) => sl.filter((f) => kindOf(f.properties) === k).length;
  $('#slick-count').textContent = sl.length ? [`${nk('candidate')} new`, nk('calm') && `${nk('calm')} calm`, nk('recurring') && `${nk('recurring')} recurring`].filter(Boolean).join(' · ') : '';
  const sbox = $('#slick-list'); sbox.className = ''; sbox.innerHTML = '';
  if (!sl.length) sbox.innerHTML = '<div class="empty">None in this pass.</div>';
  for (const f of sl.slice(0, 8)) {
    const p = f.properties, src = p.likely_source && p.likely_source.level !== 'none';
    const b = el('button', { class: 'row3', style: `--c:${KIND[kindOf(p)].c}` }, `<i class="sq"></i><span>${fmt(p.area_km2)} km² ${kindOf(p) === 'recurring' ? '· recurring dark area' : kindOf(p) === 'calm' ? '· calm water' : src ? '· possible source' : ''}</span><em>${fmt(p.contrast_db)} dB</em><u>${p.wind_ms != null ? `${fmt(p.wind_ms)} m/s` : ''}</u>`);
    b.onclick = () => select({ kind: 'slick', f }, true);
    sbox.append(b);
  }
  if (sl.length > 8) sbox.append(el('div', { class: 'more' }, `+ ${sl.length - 8} more on the map`));

  const ves = d.vessels.features.filter((f) => !f.properties.static).sort((a, b) => above(b.properties) - above(a.properties));
  const nfix = d.vessels.features.length - ves.length;
  $('#vessel-count').textContent = state.pass.vessels_detected ? `${ves.length} moving · ${nfix} fixed` : '';
  const vbox = $('#vessel-list'); vbox.className = ''; vbox.innerHTML = '';
  if (!ves.length) vbox.innerHTML = `<div class="empty">${state.pass.vessels_detected ? 'None in this pass.' : 'Not run on this pass.'}</div>`;
  for (const f of ves.slice(0, 8)) {
    const p = f.properties;
    const b = el('button', { class: 'row3', style: `--c:${C.vessel}` }, `<i></i><span>${lonlat(p.lon, p.lat)}</span><em>${p.size_reliable === false ? '' : `~${p.length_m} m`}</em><u>+${fmt(above(p), 0)} dB</u>`);
    b.onclick = () => select({ kind: 'vessel', f }, true);
    vbox.append(b);
  }
  if (ves.length > 8) vbox.append(el('div', { class: 'more' }, `+ ${ves.length - 8} more on the map · brightest first`));
}

/* ------------------------------------------------------------------ selection */
function select(sel, fly = false) {
  state.selected = sel;
  const card = $('#card-selected');
  if (!sel) { card.hidden = true; if (map.getSource('sel')) map.getSource('sel').setData(EMPTY); return; }
  map.getSource('sel').setData({ type: 'FeatureCollection', features: [sel.f] });
  const p = sel.f.properties, pass = state.pass;
  card.hidden = false; card.className = `card selected ${sel.kind}`;
  if (sel.kind === 'slick') {
    const src = p.likely_source, alt = p.alternate_source;
    const srcHtml = (s, lead) => (s && s.level !== 'none' ? `<p class="src">${lead}: ${esc(s.label)}${s.level === 'high' ? '' : ' (within 10 km)'} · <button data-src="${esc(s.id)}">show</button></p>` : '');
    card.innerHTML = `<button class="x" aria-label="Close">×</button><h3>${KIND[kindOf(p)].t} <small>${p.recurring ? `dark here in ${p.recurring_passes} passes` : KIND[kindOf(p)].s}</small></h3>
      ${kindOf(p) === 'recurring' ? '<p class="warn">This spot is dark in several passes, so it is almost certainly not a spill: more likely a shoal, a tidal flat or sheltered water.</p>' : ''}
      ${kindOf(p) === 'calm' ? '<p class="warn">The wind around this patch was light, so the sea was smooth and dark by itself. Most likely calm water, not a film.</p>' : ''}
      <dl class="kvs">
        <dt>Area</dt><dd>${fmt(p.area_km2, 2)} km²</dd>
        <dt>Darker than surroundings by</dt><dd>${fmt(p.contrast_db)} dB</dd>
        <dt>Centre</dt><dd>${lonlat(p.lon, p.lat)}</dd>
        <dt>Wind at pass</dt><dd>${p.wind_ms != null ? `${fmt(p.wind_ms)} m/s from ${compass(p.wind_from_deg)}` : 'model wind not available'}</dd>
        ${p.wind_mean6h_ms != null ? `<dt>Wind, 6 h mean</dt><dd>${fmt(p.wind_mean6h_ms)} m/s</dd>` : ''}
        ${p.radar_wind_ms != null ? `<dt>Wind, from radar</dt><dd>${fmt(p.radar_wind_ms)} m/s</dd>` : ''}
      </dl>
      ${kindOf(p) !== 'candidate' ? '' : (srcHtml(src, 'Possible source') || '<p class="src">No vessel or fixed object nearby or upwind.</p>') + srcHtml(alt, 'Also near')}`;
    card.querySelectorAll('[data-src]').forEach((b) => (b.onclick = () => {
      const f = state.data.vessels.features.find((v) => v.properties.id === b.dataset.src || v.properties.static_id === b.dataset.src);
      if (f) select({ kind: f.properties.static ? 'fixed' : 'vessel', f }, true);
    }));
  } else {
    const ch = state.data.vessels.properties && state.data.vessels.properties.chips, k = 3;
    const chip = ch && p.chip != null ? `<div class="chipimg" data-scale="${Math.round(ch.px * ch.m_per_px)} m across" style="background-image:url(${passUrl(pass, 'chips.webp')});background-size:${ch.cols * ch.px * k}px ${ch.rows * ch.px * k}px;background-position:-${(p.chip % ch.cols) * ch.px * k}px -${Math.floor(p.chip / ch.cols) * ch.px * k}px"></div>` : '';
    const fx = p.static ? state.fixedInfo.get(p.static_id) : null;
    card.innerHTML = `<button class="x" aria-label="Close">×</button><h3>${p.static ? 'Fixed object' : 'Radar vessel'} <small>${p.static ? 'same place in several passes' : 'AIS not checked'}</small></h3>
      <div class="selrow">${chip}<dl class="kvs">
        <dt>Position</dt><dd>${lonlat(p.lon, p.lat)}</dd>
        <dt>Size</dt><dd>${p.size_reliable === false ? 'not reliable at 40 m' : `about ${p.length_m} × ${p.width_m} m`}</dd>
        <dt>Brighter than the sea by</dt><dd>${fmt(above(p), 0)} dB</dd>
        <dt>Channels</dt><dd>${esc(p.detected_in)}</dd>
        ${fx ? `<dt>Seen in</dt><dd>${fx.n_passes} passes</dd><dt>Since</dt><dd>${fx.first_seen}</dd>` : ''}
      </dl></div>
      <p class="note">${p.static ? 'A target at this spot in several passes: a buoy, cage, wreck, jetty head or a hull moored for weeks.' : 'Radar size is rough: a bright hull smears across pixels, so small boats look larger than they are.'}</p>`;
  }
  card.querySelector('.x').onclick = () => select(null);
  if (fly) {
    const [lon, lat] = sel.kind === 'slick' ? [p.lon, p.lat] : sel.f.geometry.coordinates;
    map.easeTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), sel.kind === 'slick' ? 10 : 11), padding: pad(), duration: 700 });
  }
  if (window.innerWidth <= 900) openDrawer('intel');
  card.scrollIntoView({ block: 'nearest' });
}
const HIT = ['vessels', 'fixed', 'slicks-fill'];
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
  $('#cursor').textContent = lonlat(e.lngLat.lng, e.lngLat.lat);
  const f = hit(e);
  map.getCanvas().style.cursor = f ? 'pointer' : '';
  if (state.popup) { state.popup.remove(); state.popup = null; }
  let html = null;
  if (f) {
    const p = f.properties;
    html = f.layer.id === 'slicks-fill' ? `<div class="pop"><h4 style="color:${KIND[kindOf(p)].c}">${KIND[kindOf(p)].t}</h4>${fmt(p.area_km2)} km² · ${fmt(p.contrast_db)} dB darker</div>`
      : `<div class="pop"><h4 style="color:${p.static ? C.fixed : C.vessel}">${p.static ? 'Fixed object' : 'Radar vessel'}</h4>${p.size_reliable === false ? '' : `about ${p.length_m} m · `}+${fmt(above(p), 0)} dB above the sea</div>`;
  } else if (map.getLayer('wind') && map.getLayoutProperty('wind', 'visibility') !== 'none') {
    const w = map.queryRenderedFeatures(e.point, { layers: ['wind'] })[0];
    if (w) html = `<div class="pop"><h4>Wind at pass time</h4>${fmt(w.properties.ms)} m/s from ${compass(w.properties.from)}</div>`;
  }
  if (html) state.popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12 }).setLngLat(e.lngLat).setHTML(html).addTo(map);
});

/* ------------------------------------------------------------------ live sea state + forecast */
async function loadLive() {
  const pt = (state.index && state.index.study.live_point) || { lon: -16.2, lat: 23.7 };
  const q = `latitude=${pt.lat}&longitude=${pt.lon}&timezone=GMT`;
  const [fc, sea] = await Promise.allSettled([
    getJSON(`https://api.open-meteo.com/v1/forecast?${q}&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m&hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=ms&past_days=2&forecast_days=14`),
    getJSON(`https://marine-api.open-meteo.com/v1/marine?${q}&current=wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_period,swell_wave_direction,sea_surface_temperature`),
  ]);
  feed('WIND', fc.status === 'fulfilled'); feed('SEA', sea.status === 'fulfilled');
  if (fc.status === 'fulfilled') {
    const h = fc.value.hourly;
    state.hours = { t: h.time.map((s) => Date.parse(`${s}Z`)), ms: h.wind_speed_10m, dir: h.wind_direction_10m };
    state.live = { ...(state.live || {}), wind: fc.value.current };
  }
  if (sea.status === 'fulfilled') state.live = { ...(state.live || {}), sea: sea.value.current };
  renderNow(); renderNext(); drawWind(); renderTicker();
}
function renderNow() {
  const L = state.live, box = $('#now-body');
  if (!L) { box.className = 'skeleton'; box.textContent = 'Live conditions are not reachable right now.'; return; }
  const w = L.wind, s = L.sea, v = w ? verdict(w.wind_speed_10m) : null;
  const pt = (state.index && state.index.study.live_point) || {};
  $('#now-time').textContent = w ? `${timeLabel(`${w.time}Z`)} local` : '';
  box.className = '';
  box.innerHTML = `<div class="grid3">
      <div class="tile"><i>Wind</i><b>${w ? fmt(w.wind_speed_10m) : '—'}<small> m/s</small></b><u>${w ? `from ${compass(w.wind_direction_10m)} · ${fmt(kn(w.wind_speed_10m), 0)} kn` : ''}</u></div>
      <div class="tile"><i>Gusts</i><b>${w ? fmt(w.wind_gusts_10m) : '—'}<small> m/s</small></b><u>${w ? `${fmt(kn(w.wind_gusts_10m), 0)} kn` : ''}</u></div>
      <div class="tile"><i>Waves</i><b>${s ? fmt(s.wave_height) : '—'}<small> m</small></b><u>${s ? `${fmt(s.wave_period, 0)} s from ${compass(s.wave_direction)}` : ''}</u></div>
      <div class="tile"><i>Swell</i><b>${s ? fmt(s.swell_wave_height) : '—'}<small> m</small></b><u>${s ? `${fmt(s.swell_wave_period, 0)} s from ${compass(s.swell_wave_direction)}` : ''}</u></div>
      <div class="tile"><i>Sea temp</i><b>${s ? fmt(s.sea_surface_temperature) : '—'}<small> °C</small></b><u>surface</u></div>
      <div class="tile"><i>Radar sees slicks</i><b class="${v ? v.c : ''}" style="font-size:13px;line-height:1.7">${v ? v.t.toUpperCase() : '—'}</b><u>if a pass came now</u></div>
    </div><p class="note">Model values for the ${esc(pt.name || 'shelf off Dakhla')}, refreshed every 15 minutes.</p>`;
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
  const box = $('#next-list'); box.innerHTML = '';
  for (const n of state.next) {
    const ms = windAt(n.t), v = verdict(ms);
    const when = `${dayLabel(n.t)} ${timeLabel(n.t)}`;
    const right = n.awaited ? '<em class="lvl-1">flown · data awaited</em>' : v ? `<em class="${v.c}">${fmt(ms)} m/s · ${v.t}</em>` : '<em class="muted">beyond forecast</em>';
    box.append(el('div', { class: 'nextrow' }, `<b>${when}</b><span>${n.o.mode} ${Math.round(n.o.resolution_m)} m · ${n.awaited ? `${span(Date.now() - n.t)} ago` : `in ${span(n.t - Date.now())}`}</span>${right}`));
  }
  const chip = $('#next-chip'), aw = state.next.find((n) => n.awaited), nx = state.next.find((n) => !n.awaited);
  if (aw) { chip.className = 'chip lvl-1'; chip.innerHTML = `PASS FLOWN ${span(Date.now() - aw.t).toUpperCase()} AGO<span class="lg"> · DATA AWAITED</span>`; }
  else if (nx) { chip.className = 'chip lvl-0'; chip.innerHTML = `NEXT<span class="lg"> PASS IN</span> ${span(nx.t - Date.now()).toUpperCase()}`; }
}

/* ------------------------------------------------------------------ charts */
function canvas(id) {
  const c = $(id), dpr = window.devicePixelRatio || 1, w = c.clientWidth || 300, h = +c.getAttribute('height');
  c.width = w * dpr; c.height = h * dpr; c.style.height = `${h}px`;
  const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h);
  x.font = '10px ui-monospace, Menlo, Consolas, monospace';
  return { x, w, h };
}
function drawWind() {
  const { x, w, h } = canvas('#chart-wind'), H = state.hours;
  if (!H) { x.fillStyle = C.ink3; x.fillText('Wind forecast not reachable.', 4, 16); return; }
  const now = Date.now(), t0 = now - 36 * 3600000, t1 = now + 8.5 * 86400000;
  const L = 26, R = 6, T = 8, B = 18, max = Math.max(16, ...H.ms.filter((v, i) => H.t[i] >= t0 && H.t[i] <= t1 && v != null)) + 1;
  const X = (t) => L + (t - t0) / (t1 - t0) * (w - L - R), Y = (v) => T + (1 - v / max) * (h - T - B);
  x.fillStyle = 'rgba(79,191,139,0.10)'; x.fillRect(L, Y(HI), w - L - R, Y(LO) - Y(HI));
  x.strokeStyle = C.line; x.fillStyle = C.ink3; x.lineWidth = 1; x.textAlign = 'right';
  for (const v of [0, LO, HI, Math.floor(max / 5) * 5].filter((v, i, a) => a.indexOf(v) === i)) { x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(w - R, Y(v)); x.stroke(); x.fillText(v, L - 4, Y(v) + 3); }
  x.textAlign = 'center';
  const d0 = new Date(t0); d0.setUTCHours(0, 0, 0, 0);
  for (let t = +d0 + 86400000; t < t1; t += 86400000) { x.strokeStyle = C.line; x.beginPath(); x.moveTo(X(t), T); x.lineTo(X(t), h - B); x.stroke(); x.fillText(new Date(t).toLocaleDateString('en-GB', { weekday: 'narrow', timeZone: 'UTC' }), X(t + 43200000), h - 5); }
  for (const n of state.next) if (n.t > t0 && n.t < t1) {
    x.strokeStyle = n.o.mode === 'IW' ? C.vessel : '#9fb4d8'; x.setLineDash(n.awaited ? [2, 3] : []); x.lineWidth = 1.4;
    x.beginPath(); x.moveTo(X(n.t), T); x.lineTo(X(n.t), h - B); x.stroke(); x.setLineDash([]);
    x.fillStyle = x.strokeStyle; x.fillText(n.o.mode, X(n.t), T + 1);
  }
  for (const p of state.passes) { const t = Date.parse(p.date_utc); if (t > t0 && t < now) { x.fillStyle = C.gold; x.beginPath(); x.arc(X(t), Y(windAt(t) ?? 0), 2.6, 0, 7); x.fill(); } }
  x.strokeStyle = '#e9f1ef'; x.lineWidth = 1.5; x.beginPath();
  let pen = false;
  H.t.forEach((t, i) => { if (t < t0 || t > t1 || H.ms[i] == null) return; pen ? x.lineTo(X(t), Y(H.ms[i])) : x.moveTo(X(t), Y(H.ms[i])); pen = true; });
  x.stroke();
  x.strokeStyle = C.gold; x.lineWidth = 1; x.beginPath(); x.moveTo(X(now), T); x.lineTo(X(now), h - B); x.stroke();
  x.fillStyle = C.gold; x.textAlign = 'left'; x.fillText('now', X(now) + 3, h - B - 3);
}
let actBars = [];
function drawActivity() {
  const { x, w, h } = canvas('#chart-activity'), P = state.passes;
  if (!P.length) return;
  const L = 22, R = 4, T = 8, B = 16, n = P.length, bw = (w - L - R) / n;
  const max = Math.max(5, ...P.map((p) => (p.counts.vessels || 0) + (p.counts.fixed || 0)));
  const Y = (v) => T + (1 - v / max) * (h - T - B);
  x.strokeStyle = C.line; x.fillStyle = C.ink3; x.textAlign = 'right';
  for (const v of [0, Math.round(max / 2), max]) { x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(w - R, Y(v)); x.stroke(); x.fillText(v, L - 4, Y(v) + 3); }
  actBars = [];
  P.forEach((p, i) => {
    const x0 = L + i * bw + 1, bwid = Math.max(2, bw - 2), v = p.counts.vessels || 0, f = p.counts.fixed || 0, on = p.pass_id === state.pid;
    x.globalAlpha = p.mode === 'EW' ? 0.5 : 1;
    x.fillStyle = C.fixed; x.fillRect(x0, Y(f), bwid, Y(0) - Y(f));
    x.fillStyle = C.vessel; x.fillRect(x0, Y(f + v), bwid, Y(f) - Y(f + v));
    x.globalAlpha = 1;
    if (p.counts.slicks) { x.fillStyle = C.slick; x.beginPath(); x.arc(x0 + bwid / 2, T + 3, Math.min(4, 1.6 + p.counts.slicks * 0.5), 0, 7); x.fill(); }
    if (on) { x.strokeStyle = '#fff'; x.lineWidth = 1.2; x.strokeRect(x0 - 0.5, T - 2, bwid + 1, h - T - B + 4); }
    actBars.push({ x0: L + i * bw, x1: L + (i + 1) * bw, pid: p.pass_id });
  });
  x.fillStyle = C.ink3; x.textAlign = 'left'; x.fillText(dLocal(P[0].date_utc, { day: '2-digit', month: 'short' }), L, h - 4);
  x.textAlign = 'right'; x.fillText(dLocal(P[n - 1].date_utc, { day: '2-digit', month: 'short' }), w - R, h - 4);
  $('#activity-note').innerHTML = `<span style="color:${C.vessel}">■</span> vessels <span style="color:${C.fixed}">■</span> fixed objects <span style="color:${C.slick}">●</span> slick candidates. Pale bars are 40 m wide-swath passes: more sea, larger vessels only. Click a bar to open that pass.`;
}
$('#chart-activity').addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect(), px = e.clientX - r.left, b = actBars.find((a) => px >= a.x0 && px < a.x1);
  if (b) selectPass(b.pid);
});

/* ------------------------------------------------------------------ furniture */
function feed(name, ok) {
  let f = [...$('#feeds').children].find((c) => c.dataset.n === name);
  if (!f) { f = el('span', { 'data-n': name }, name); $('#feeds').append(f); }
  f.className = `feed ${ok ? 'ok' : 'err'}`;
}
function renderTicker() {
  const items = [], P = state.passes, last = P[P.length - 1];
  if (last) {
    items.push([C.gold, `Latest pass ${dayLabel(last.date_utc)} ${timeLabel(last.date_utc)} local · ${SAT[last.platform] || last.platform} ${modeLabel(last)}`]);
    items.push([C.vessel, `${last.counts.vessels} radar vessels · ${last.counts.fixed} fixed objects`]);
    items.push([C.slick, `${last.counts.slicks} slick candidates (not confirmed oil)`]);
  }
  const nx = state.next.find((n) => !n.awaited);
  if (nx) items.push(['#4fbf8b', `Next pass ${dayLabel(nx.t)} ${timeLabel(nx.t)} local · ${nx.o.mode}`]);
  const w = state.live && state.live.wind, s = state.live && state.live.sea;
  if (w) items.push(['#e9f1ef', `Wind now ${fmt(w.wind_speed_10m)} m/s from ${compass(w.wind_direction_10m)}`]);
  if (s) items.push(['#e9f1ef', `Waves ${fmt(s.wave_height)} m · sea ${fmt(s.sea_surface_temperature)} °C`]);
  items.push([C.ink3, `${P.length} passes on the map · AIS not checked · screening tool, not an official report`]);
  $('#ticker-items').innerHTML = items.map(([c, t]) => `<span style="--c:${c}">${esc(t)}</span>`).join('');
  if (last) $('#live-text').textContent = `LAST PASS ${span(Date.now() - Date.parse(last.date_utc)).toUpperCase()} AGO`;
}
function clocks() {
  const now = new Date(), t = (tz) => now.toLocaleTimeString('en-GB', { timeZone: tz, hour12: false });
  $('#clock-local').textContent = t(TZ); $('#clock-utc').textContent = t('UTC');
}
function openDrawer(which) {
  for (const id of ['layers', 'intel']) {
    const on = id === which && !$(`#${id}`).classList.contains('open');
    $(`#${id}`).classList.toggle('open', on); $(`#btn-${id}`).setAttribute('aria-expanded', on);
  }
}
$('#btn-layers').onclick = () => openDrawer('layers');
$('#btn-intel').onclick = () => openDrawer('intel');
$('#pass-prev').onclick = () => stepPass(-1);
$('#pass-next').onclick = () => stepPass(1);
$('#btn-home').onclick = () => map.fitBounds(HOME, { padding: pad(), duration: 600 });
$('#btn-bay').onclick = () => map.fitBounds(BAY, { padding: pad(), duration: 600 });
$('#btn-pass').onclick = fitPass;
$('#btn-about').onclick = () => $('#about').showModal();
$('#about-close').onclick = () => $('#about').close();
$('#about').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$('#next-chip').onclick = () => { if (window.innerWidth <= 900 && !$('#intel').classList.contains('open')) openDrawer('intel'); $('#chart-wind').scrollIntoView({ block: 'center', behavior: 'smooth' }); };
$('#radar-opacity').oninput = (e) => { if (map.getLayer('radar')) map.setPaintProperty('radar', 'raster-opacity', e.target.value / 100); };
$('#basemap').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  state.basemap = b.dataset.b;
  for (const x of $('#basemap').children) x.classList.toggle('on', x === b);
  map.setLayoutProperty('bm-night', 'visibility', state.basemap === 'night' ? 'visible' : 'none');
  map.setLayoutProperty('bm-sat', 'visibility', state.basemap === 'sat' ? 'visible' : 'none');
});
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea') || $('#about').open) return;
  if (e.key === 'ArrowLeft') stepPass(-1); else if (e.key === 'ArrowRight') stepPass(1); else if (e.key === 'Escape') select(null);
});
window.addEventListener('resize', () => { drawWind(); drawActivity(); });

/* ------------------------------------------------------------------ boot */
async function loadIndex() {
  const idx = await getJSON(`${DATA}index.json?t=${Math.floor(Date.now() / 60000)}`);
  state.index = idx; state.passes = idx.passes || [];
  feed('RADAR', true);
  return idx;
}
async function boot() {
  clocks(); setInterval(clocks, 1000);
  renderLayers();
  let idx;
  try { idx = await loadIndex(); } catch (err) { feed('RADAR', false); $('#pass-body').textContent = 'The pass index could not be loaded.'; console.error(err); loadLive(); return; }
  await ready;
  getJSON(`${DATA}coast.geojson`).then((g) => map.getSource('coast').setData(g)).catch(() => {});
  getJSON(`${DATA}${idx.fixed_objects.file}?t=${Date.parse(idx.generated_utc)}`).then((g) => g.features.forEach((f) => state.fixedInfo.set(f.properties.static_id, f.properties))).catch(() => {});
  for (const p of idx.study.places || []) {
    new maplibregl.Marker({ element: el('div', { class: `place-label${p.key ? ' key' : ' minor'}${p.water ? ' water' : ''}` }, esc(p.name)), anchor: 'bottom' }).setLngLat([p.lon, p.lat]).addTo(map);
  }
  $('#about-minpass').textContent = idx.fixed_objects.min_passes; $('#about-span').textContent = idx.fixed_objects.min_span_days;
  $('#about-orbits').innerHTML = `<tr><th>Orbit</th><th>Image</th><th>Local time</th><th>Every</th></tr>` + idx.orbits.map((o) =>
    `<tr><td>${o.code.replace('_', ' ')}<br><span class="muted">${esc(o.note || '')}</span></td><td>${o.mode} ${Math.round(o.resolution_m)} m</td><td>${timeLabel(o.last_utc)}</td><td>${o.repeat_days} days</td></tr>`).join('');
  const want = decodeURIComponent(location.hash.slice(1));
  await selectPass(state.passes.some((p) => p.pass_id === want) ? want : idx.default_pass);
  renderNext(); renderTicker();
  loadLive(); setInterval(loadLive, 15 * 60000);
  setInterval(() => { renderNext(); renderTicker(); if (state.pass) $('#pass-age').textContent = `${span(Date.now() - new Date(state.pass.date_utc))} ago`; }, 60000);
  // pick up a newly published pass without a reload
  setInterval(async () => {
    const before = state.passes.length ? state.passes[state.passes.length - 1].pass_id : null, onLatest = state.pid === before;
    try { await loadIndex(); } catch { feed('RADAR', false); return; }
    const latest = state.passes.length ? state.passes[state.passes.length - 1].pass_id : null;
    if (latest !== before && onLatest) selectPass(latest); else { state.pass = state.passes.find((p) => p.pass_id === state.pid) || state.pass; renderPassList(); drawActivity(); }
  }, 10 * 60000);
}
boot();
