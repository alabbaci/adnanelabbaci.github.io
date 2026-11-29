/* Dakhla Watch — live city and bay dashboard (static, no build step, no API keys).
 *
 * Static layers come from dakhla-watch/data/ (see dakhla-watch/pipeline/). Live feeds are
 * fetched straight from the browser: Open-Meteo (weather, marine and air
 * quality forecasts), USGS (earthquakes) and NASA GIBS (daily satellite tiles).
 */

const TZ = 'Africa/El_Aaiun';
const CENTER = [-15.9405, 23.6935];
const QUAKE_RADIUS_KM = 800;
const REFRESH = { wx: 15 * 60e3, sea: 60 * 60e3, air: 60 * 60e3, quakes: 5 * 60e3 };
const KT = 1.852;               // km/h in one knot
const KITE_KMH = 27.8;          // 15 knots, the usual floor for a kite session
const DAYLIGHT = [9, 19];       // local hours counted as a session day
const VERTICAL = 2;             // 3D: terrain and buildings are drawn this many times too tall

/* Screening thresholds over the next 48 h. `t` holds WATCH, ALERT, SEVERE. */
const LEVELS = [
  { name: 'LOW', color: '#4fbf8b' },
  { name: 'WATCH', color: '#e8c84c' },
  { name: 'ALERT', color: '#f08a3c' },
  { name: 'SEVERE', color: '#f0504a' },
];
const HAZARDS = [
  { id: 'gust', short: 'Wind', label: 'Wind gusts', unit: 'km/h', digits: 0, t: [60, 75, 90], say: (v) => `gusts of ${fmt(v)} km/h` },
  { id: 'wave', short: 'Sea', label: 'Waves, Atlantic side', unit: 'm', digits: 1, t: [2.5, 3.5, 5], say: (v) => `${fmt(v, 1)} m waves` },
  { id: 'heat', short: 'Heat', label: 'Felt temperature', unit: '°C', digits: 0, t: [32, 36, 40], say: (v) => `feels like ${fmt(v)} °C` },
  { id: 'dust', short: 'Dust', label: 'Dust, PM10', unit: 'µg/m³', digits: 0, t: [850, 1200, 1600], say: (v) => `PM10 at ${fmt(v)} µg/m³` },
  { id: 'rain1', short: 'Rain', label: 'Rain in 1 h', unit: 'mm', digits: 1, t: [5, 10, 20], say: (v) => `${fmt(v, 1)} mm of rain in 1 h` },
  { id: 'rain24', short: 'Rain', label: 'Rain in 24 h', unit: 'mm', digits: 0, t: [10, 20, 40], say: (v) => `${fmt(v)} mm of rain in 24 h` },
];
const GUST_RAMP = [[0, '#12302f'], [20, '#17525a'], [30, '#1f7f8c'], [40, '#36b3c9'], [50, '#7fd0f0'], [60, '#f0e27a'], [75, '#f08a3c'], [90, '#f0504a']];
const HEAT_RAMP = [[10, '#17525a'], [18, '#1f7f8c'], [22, '#36b3c9'], [26, '#4fbf8b'], [32, '#e8c84c'], [36, '#f08a3c'], [40, '#f0504a']];
const WAVE_RAMP = [[0, '#12302f'], [1, '#17525a'], [1.5, '#1f7f8c'], [2, '#36b3c9'], [2.5, '#f0e27a'], [3.5, '#f08a3c'], [5, '#f0504a']];
const ROSE_COLORS = ['#17525a', '#1f7f8c', '#36b3c9', '#9ff3ea', '#f0e27a'];
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, html = '') => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k === 'class' ? (n.className = v) : n.setAttribute(k, v);
  n.innerHTML = html;
  return n;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 0) => (v == null || Number.isNaN(v) ? '—' : Number(v).toFixed(d));
const sum = (a) => a.reduce((s, v) => s + (v || 0), 0);
const mean = (a) => (a.length ? sum(a) / a.length : null);
const isoDay = (d) => d.toISOString().slice(0, 10);
const compass = (deg) => (deg == null ? '—' : COMPASS[Math.round(deg / 22.5) % 16]);
const kt = (kmh) => (kmh == null ? null : kmh / KT);
const getJSON = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url.split('?')[0]}`);
  return r.json();
};
const km = (a, b) => {
  const R = 6371, p = Math.PI / 180;
  const h = Math.sin(((b[1] - a[1]) * p) / 2) ** 2 + Math.cos(a[1] * p) * Math.cos(b[1] * p) * Math.sin(((b[0] - a[0]) * p) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const ago = (t) => {
  const h = (Date.now() - t) / 3600e3;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min ago`;
  if (h < 48) return `${Math.round(h)} h ago`;
  if (h < 24 * 60) return `${Math.round(h / 24)} d ago`;
  return new Date(t).toISOString().slice(0, 10);
};

/* Open-Meteo answers in UTC for this zone, so every series is asked for in GMT
 * and turned into local wall-clock strings (YYYY-MM-DDTHH:MM) here. */
const localParts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const toLocal = (ms) => {
  const p = Object.fromEntries(localParts.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
const clockOf = (gmt) => {
  const ms = gmt.map((t) => Date.parse(`${t}:00Z`));
  let now = 0;
  while (now + 1 < ms.length && ms[now + 1] <= Date.now()) now++;
  return { ms, now, time: ms.map(toLocal) };
};
const weekday = (iso) => new Date(`${iso.slice(0, 10)}T12:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
const localTime = (iso) => `${weekday(iso)} ${iso.slice(11, 16)}`;

const state = {
  data: {}, wx: null, sea: null, air: null, quakes: null, historic: null,
  metric: 'watch', selected: null, basemap: 'night', dim: '2d',
  satDate: new Date(Date.now() - 86400e3),
  feeds: { WX: null, SEA: null, AIR: null, SEIS: null },
  labels: [],
};

/* ------------------------------------------------------------------ layers */
const count = (k) => () => state.data[k]?.features.length;
const LAYERS = [
  { id: 'area', group: 'Bay', label: 'Watch area', color: '#e8b44c', on: true, ids: ['area-glow', 'area-line'], count: () => `${fmt(state.data.bay?.area_km2)} km²` },
  { id: 'sectors', group: 'Bay', label: 'Sectors', color: '#4fbf8b', on: true, ids: ['sectors-fill', 'sectors-line'], count: count('sectors') },
  { id: 'shore', group: 'Bay', label: 'Shoreline', color: '#36d6c9', on: true, ids: ['shore-glow', 'shore'], count: () => `${fmt(sum(Object.values(state.data.bay?.shore_km || {})))} km` },
  { id: 'habitats', group: 'Bay', label: 'Beaches & wetlands', color: '#e3cf8f', on: true, ids: ['habitats-fill', 'habitats-line'], count: count('habitats') },
  { id: 'relief', group: 'Bay', label: 'Relief shading', color: '#9aa7a4', on: true, ids: ['hillshade'] },
  { id: 'places', group: 'City', label: 'Places', color: '#ffffff', on: true, ids: ['places'], count: count('places') },
  { id: 'roads', group: 'City', label: 'Roads & streets', color: '#c9b79a', on: true, ids: ['roads'], count: () => `${fmt(state.data.context?.road_km)} km` },
  { id: 'buildings', group: 'City', label: 'Buildings', color: '#8fa7b3', on: true, ids: ['buildings', 'buildings-3d'], count: count('buildings') },
  { id: 'exposure', group: 'City', label: 'Buildings near the shore', color: '#ff6b5e', on: true, ids: ['exposure'], count: count('exposure') },
  { id: 'infra', group: 'City', label: 'Port, airport, power', color: '#b9a2ff', on: true, ids: ['infra-line', 'infra-pt'], count: count('infra') },
  { id: 'pois', group: 'City', label: 'Points of interest', color: '#f29ac0', on: false, ids: ['pois'], count: count('pois') },
  { id: 'wind', group: 'Live', label: 'Wind now', color: '#e9f1ef', on: true, ids: ['wind'], count: () => (state.wx ? `${fmt(kt(state.wx.cityNow?.wind_speed_10m))} kt` : '') },
  { id: 'quakes', group: 'Live', label: 'Earthquakes · 365 d', color: '#f08a3c', on: true, ids: ['quakes'], count: () => state.quakes?.features.length },
  { id: 'historic', group: 'Live', label: 'Historic M5+ · since 1900', color: '#f0504a', on: true, ids: ['historic'], count: () => state.historic?.features.length },
  { id: 'truecolor', group: 'Satellite', label: 'True colour · VIIRS', color: '#7fb37a', on: false, ids: ['gibs-true'], gibs: true },
  { id: 'sst', group: 'Satellite', label: 'Sea surface temperature', color: '#f0a25a', on: false, ids: ['gibs-sst'], gibs: true },
  { id: 'chl', group: 'Satellite', label: 'Chlorophyll · upwelling', color: '#5fd38d', on: false, ids: ['gibs-chl'], gibs: true },
  { id: 'aod', group: 'Satellite', label: 'Aerosol · dust plumes', color: '#d9a066', on: false, ids: ['gibs-aod'], gibs: true },
];
const GIBS = {
  'gibs-true': { layer: 'VIIRS_NOAA20_CorrectedReflectance_TrueColor', set: 'GoogleMapsCompatible_Level9', ext: 'jpg', maxzoom: 9, opacity: 1 },
  'gibs-sst': { layer: 'GHRSST_L4_MUR_Sea_Surface_Temperature', set: 'GoogleMapsCompatible_Level7', ext: 'png', maxzoom: 7, opacity: 0.85 },
  'gibs-chl': { layer: 'VIIRS_NOAA20_Chlorophyll_a', set: 'GoogleMapsCompatible_Level7', ext: 'png', maxzoom: 7, opacity: 0.85 },
  'gibs-aod': { layer: 'MODIS_Combined_Value_Added_AOD', set: 'GoogleMapsCompatible_Level6', ext: 'png', maxzoom: 6, opacity: 0.75 },
};
const gibsTiles = (g) => [`https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${g.layer}/default/${isoDay(state.satDate)}/${g.set}/{z}/{y}/{x}.${g.ext}`];
const TERRAIN_TILES = ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'];
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const BASEMAPS = {
  night: { tiles: [`${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`], maxzoom: 16, attribution: '© Esri, TomTom, Garmin, © OpenStreetMap' },
  sat: { tiles: [`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`], maxzoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
  topo: { tiles: ['a', 'b', 'c'].map((s) => `https://${s}.tile.opentopomap.org/{z}/{x}/{y}.png`), maxzoom: 17, attribution: '© <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA) © OpenStreetMap' },
};
const GEOJSON_SOURCES = ['area', 'sectors', 'shore', 'habitats', 'places', 'roads', 'buildings', 'exposure', 'pois', 'infra', 'wind', 'quakes', 'historic', 'probe'];
const CLICKABLE = ['quakes', 'historic', 'wind', 'places', 'pois', 'infra-pt', 'buildings', 'buildings-3d', 'sectors-fill'];

const empty = { type: 'FeatureCollection', features: [] };
const height = ['*', VERTICAL, ['get', 'h']];
const style = {
  version: 8,
  sources: {
    ...Object.fromEntries(Object.entries(BASEMAPS).map(([k, b]) => [`bm-${k}`, { type: 'raster', tiles: b.tiles, tileSize: 256, maxzoom: b.maxzoom, attribution: b.attribution }])),
    'bm-night-ref': { type: 'raster', tiles: [`${ESRI}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 16 },
    dem: { type: 'raster-dem', tiles: TERRAIN_TILES, tileSize: 256, maxzoom: 14, encoding: 'terrarium', attribution: 'Terrain: Mapzen / AWS' },
    'dem-shade': { type: 'raster-dem', tiles: TERRAIN_TILES, tileSize: 256, maxzoom: 14, encoding: 'terrarium' },
    ...Object.fromEntries(Object.entries(GIBS).map(([k, g]) => [k, { type: 'raster', tiles: gibsTiles(g), tileSize: 256, maxzoom: g.maxzoom, attribution: 'NASA GIBS' }])),
    ...Object.fromEntries(GEOJSON_SOURCES.map((k) => [k, { type: 'geojson', data: empty, promoteId: k === 'sectors' ? 'id' : undefined }])),
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#06090a' } },
    { id: 'bm-night', type: 'raster', source: 'bm-night', paint: { 'raster-brightness-max': 0.8, 'raster-contrast': 0.1 } },
    { id: 'bm-sat', type: 'raster', source: 'bm-sat', layout: { visibility: 'none' }, paint: { 'raster-saturation': -0.15, 'raster-brightness-max': 0.85 } },
    { id: 'bm-topo', type: 'raster', source: 'bm-topo', layout: { visibility: 'none' }, paint: { 'raster-brightness-max': 0.75, 'raster-saturation': -0.3 } },
    { id: 'gibs-true', type: 'raster', source: 'gibs-true', layout: { visibility: 'none' } },
    { id: 'hillshade', type: 'hillshade', source: 'dem-shade', paint: { 'hillshade-exaggeration': 0.5, 'hillshade-shadow-color': '#000a0c', 'hillshade-highlight-color': '#d9efe9', 'hillshade-accent-color': '#0d2a2c' } },
    ...['gibs-sst', 'gibs-chl', 'gibs-aod'].map((id) => ({ id, type: 'raster', source: id, layout: { visibility: 'none' }, paint: { 'raster-opacity': GIBS[id].opacity } })),
    { id: 'habitats-fill', type: 'fill', source: 'habitats', paint: { 'fill-color': ['match', ['get', 'kind'], 'wetland', '#4fbf8b', 'reef', '#7fd0f0', '#e3cf8f'], 'fill-opacity': 0.32 } },
    { id: 'habitats-line', type: 'line', source: 'habitats', paint: { 'line-color': ['match', ['get', 'kind'], 'wetland', '#4fbf8b', 'reef', '#7fd0f0', '#e3cf8f'], 'line-width': 0.8, 'line-opacity': 0.8 } },
    { id: 'sectors-fill', type: 'fill', source: 'sectors', paint: { 'fill-color': ['coalesce', ['feature-state', 'color'], '#1b2a2a'], 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['boolean', ['feature-state', 'selected'], false], 0.5, ['boolean', ['feature-state', 'hover'], false], 0.4, 0.26], 13.5, ['case', ['boolean', ['feature-state', 'selected'], false], 0.2, 0.08]] } },
    { id: 'sectors-line', type: 'line', source: 'sectors', paint: { 'line-color': ['case', ['boolean', ['feature-state', 'selected'], false], '#36d6c9', 'rgba(255,255,255,0.28)'], 'line-width': ['case', ['boolean', ['feature-state', 'selected'], false], 2.2, 0.7] } },
    { id: 'area-glow', type: 'line', source: 'area', paint: { 'line-color': '#e8b44c', 'line-width': 9, 'line-blur': 8, 'line-opacity': 0.45 } },
    { id: 'area-line', type: 'line', source: 'area', paint: { 'line-color': '#e8b44c', 'line-width': 1.8, 'line-dasharray': [3, 1.5] } },
    { id: 'roads', type: 'line', source: 'roads', filter: ['any', ['!=', ['get', 'class'], 'residential'], ['>=', ['zoom'], 11.5]], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#c9b79a', 'line-opacity': ['match', ['get', 'class'], 'residential', 0.4, 0.75], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, ['match', ['get', 'class'], ['trunk', 'primary'], 1.6, 'secondary', 1.2, 'tertiary', 0.8, 0.4], 15, ['match', ['get', 'class'], ['trunk', 'primary'], 5, 'secondary', 4, 'tertiary', 3, 1.6]] } },
    { id: 'shore-glow', type: 'line', source: 'shore', filter: ['==', ['get', 'side'], 'lagoon'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#36d6c9', 'line-width': 8, 'line-blur': 7, 'line-opacity': 0.4 } },
    { id: 'shore', type: 'line', source: 'shore', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['match', ['get', 'side'], 'atlantic', '#9ff3ea', 'island', '#7fd0f0', '#36d6c9'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1, 14, 2.2], 'line-opacity': 0.9 } },
    { id: 'infra-line', type: 'line', source: 'infra', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#b9a2ff', 'line-opacity': ['match', ['get', 'kind'], 'power', 0.55, 0.9], 'line-width': ['match', ['get', 'class'], 'runway', 3.5, ['pier', 'breakwater'], 2.2, 0.9], 'line-dasharray': [1, 0] } },
    { id: 'buildings', type: 'fill', source: 'buildings', minzoom: 11, paint: { 'fill-color': ['case', ['boolean', ['get', 'exposed'], false], '#ff6b5e', '#8fa7b3'], 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0.35, 14, 0.7] } },
    { id: 'buildings-3d', type: 'fill-extrusion', source: 'buildings', minzoom: 11, layout: { visibility: 'none' }, paint: { 'fill-extrusion-color': ['case', ['boolean', ['get', 'exposed'], false], '#ff6b5e', '#8fa7b3'], 'fill-extrusion-height': height, 'fill-extrusion-opacity': 0.85 } },
    { id: 'exposure', type: 'circle', source: 'exposure', maxzoom: 13, paint: { 'circle-color': '#ff6b5e', 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 1, 13, 2.6], 'circle-opacity': 0.85 } },
    { id: 'infra-pt', type: 'circle', source: 'infra', filter: ['==', ['geometry-type'], 'Point'], minzoom: 10.5, paint: { 'circle-color': '#b9a2ff', 'circle-radius': ['case', ['has', 'name'], 4, 2.4], 'circle-stroke-color': '#06090a', 'circle-stroke-width': 1 } },
    { id: 'pois', type: 'circle', source: 'pois', layout: { visibility: 'none' }, paint: { 'circle-color': '#f29ac0', 'circle-radius': 3, 'circle-stroke-color': '#06090a', 'circle-stroke-width': 1 } },
    { id: 'places', type: 'circle', source: 'places', paint: { 'circle-color': '#ffffff', 'circle-radius': ['match', ['get', 'class'], 'town', 5, 'village', 3.4, 2.2], 'circle-stroke-color': '#06090a', 'circle-stroke-width': 1.2 } },
    { id: 'historic', type: 'circle', source: 'historic', paint: { 'circle-color': 'rgba(240,80,74,0.08)', 'circle-stroke-color': '#f0504a', 'circle-stroke-width': 1.4, 'circle-radius': ['interpolate', ['exponential', 1.6], ['get', 'mag'], 5, 7, 7, 26] } },
    { id: 'quakes', type: 'circle', source: 'quakes', paint: { 'circle-color': '#f08a3c', 'circle-opacity': 0.75, 'circle-stroke-color': '#06090a', 'circle-stroke-width': 1, 'circle-radius': ['interpolate', ['exponential', 1.6], ['get', 'mag'], 2.5, 3.5, 6, 18] } },
    /* country and sea names for the zoomed-out view; closer in, the page draws its own labels */
    { id: 'bm-night-ref', type: 'raster', source: 'bm-night-ref', maxzoom: 8.5, paint: { 'raster-opacity': 0.8 } },
    { id: 'probe', type: 'circle', source: 'probe', paint: { 'circle-radius': 6, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } },
  ],
};

const map = new maplibregl.Map({
  container: 'map', style, center: CENTER, zoom: 9.6, maxZoom: 17, minZoom: 3, maxPitch: 75,
  attributionControl: { compact: true }, hash: true,
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
window.__map = map;

const panelPadding = () => (innerWidth > 900 ? { top: 70, bottom: 60, left: 280, right: 370 } : { top: 110, bottom: 90, left: 20, right: 20 });
const fitBay = (animate = true) => {
  const b = state.data.bay?.bbox;
  if (b) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: panelPadding(), animate, pitch: map.getPitch(), bearing: map.getBearing() });
};

/* Wind arrows are drawn here so the page needs no sprite sheet. Each points north;
 * the layer turns it downwind. */
function addArrows() {
  [['calm', '#6f827e'], ['light', '#36b3c9'], ['fresh', '#e9f1ef'], ['strong', '#f0e27a'], ['gale', '#f0504a']].forEach(([name, color]) => {
    const s = 64, c = Object.assign(document.createElement('canvas'), { width: s, height: s }).getContext('2d');
    c.translate(s / 2, s / 2);
    c.beginPath(); c.moveTo(0, -26); c.lineTo(13, -4); c.lineTo(4, -7); c.lineTo(4, 26); c.lineTo(-4, 26); c.lineTo(-4, -7); c.lineTo(-13, -4); c.closePath();
    c.lineWidth = 5; c.strokeStyle = 'rgba(6,9,10,0.85)'; c.lineJoin = 'round'; c.stroke();
    c.fillStyle = color; c.fill();
    map.addImage(`arrow-${name}`, c.getImageData(0, 0, s, s), { pixelRatio: 2 });
  });
  map.addLayer({
    id: 'wind', type: 'symbol', source: 'wind',
    layout: {
      'icon-image': ['step', ['get', 'speed'], 'arrow-calm', 12, 'arrow-light', KITE_KMH, 'arrow-fresh', 45, 'arrow-strong', 60, 'arrow-gale'],
      'icon-rotate': ['+', ['get', 'dir'], 180], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true,
      'icon-size': ['interpolate', ['linear'], ['get', 'speed'], 0, 0.55, 30, 0.9, 70, 1.35],
    },
  }, 'historic');
}

/* ------------------------------------------------------------ static data */
async function loadStatic() {
  const names = { bay: 'bay.json', area: 'area.geojson', sectors: 'sectors.geojson', shore: 'shore.geojson', habitats: 'habitats.geojson', places: 'places.geojson', roads: 'roads.geojson', buildings: 'buildings.geojson', exposure: 'exposure.geojson', pois: 'pois.geojson', infra: 'infra.geojson', context: 'context.json', climate: 'climate.json' };
  await Promise.all(Object.entries(names).map(async ([k, f]) => {
    try { state.data[k] = await getJSON(`data/${f}`); } catch (e) { console.warn('missing', f, e.message); state.data[k] = f.endsWith('geojson') ? empty : null; }
  }));
  const d = state.data;
  for (const f of d.sectors.features) {
    const p = f.properties, c = d.context?.sectors?.[p.id] || {};
    Object.assign(p, { buildings: c.buildings || 0, exposed: c.exposed || 0, places: c.places || [], built_share: c.built_share || 0 });
    const fallback = p.side === 'lagoon' ? (p.band === 1 ? 'bay mouth' : `lagoon, km ${fmt(p.km_from)}–${fmt(p.km_to)}`) : `peninsula, km ${fmt(p.km_from)}–${fmt(p.km_to)}`;
    p.label = `${p.id} · ${c.name || fallback}`;
  }
  for (const k of ['area', 'sectors', 'shore', 'habitats', 'places', 'roads', 'buildings', 'exposure', 'pois', 'infra']) map.getSource(k).setData(d[k]);
  const pen = d.sectors.features.map((f) => f.properties).filter((p) => p.side === 'peninsula');
  const city = d.bay ? [d.bay.city.lon, d.bay.city.lat] : CENTER;
  state.cityId = [...pen].sort((a, b) => km(city, [a.pt_lon, a.pt_lat]) - km(city, [b.pt_lon, b.pt_lat]))[0]?.id;
  addLabels();
  renderLayers();
  renderTerrain();
  renderClimate();
  fillAbout();
  if (!location.hash) fitBay(false);
}

function addLabels() {
  const d = state.data;
  const mk = (lngLat, text, cls = '') => state.labels.push(new maplibregl.Marker({ element: el('div', { class: `place-label ${cls}` }, esc(text)), anchor: cls.includes('below') ? 'top' : 'bottom' }).setLngLat(lngLat).addTo(map));
  const seen = new Set();
  for (const f of d.places.features) {
    const p = f.properties, n = (p.name || '').trim();
    if (!n || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    mk(f.geometry.coordinates, n, ['town', 'village', 'hamlet', 'island'].includes(p.class) ? '' : 'minor');
  }
  if (d.bay) {
    const m = d.bay.mouth;
    mk([(m.west[0] + m.east[0]) / 2, (m.west[1] + m.east[1]) / 2], `◆ Bay mouth · ${fmt(m.width_km, 1)} km`, 'key below');
    mk([d.bay.summit.lon, d.bay.summit.lat], `▲ ${d.bay.elev_max} m`, 'key');
    mk([d.bay.city.lon, d.bay.city.lat], '◉ Dakhla', 'key far');
  }
  const z = () => { document.body.classList.toggle('zoom-far', map.getZoom() < 8.6); document.body.classList.toggle('zoom-mid', map.getZoom() < 11.2); };
  map.on('zoom', z); z();
}

/* -------------------------------------------------------------- layer UI */
function applyVisibility(l) {
  for (const id of l.ids) {
    if (!map.getLayer(id)) continue;
    let on = l.on;
    if (id === 'buildings') on = on && state.dim === '2d';
    if (id === 'buildings-3d') on = on && state.dim === '3d';
    map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  }
}
function setLayer(l, on) {
  l.on = on;
  applyVisibility(l);
  if (l.id === 'places') for (const m of state.labels) m.getElement().style.visibility = on ? '' : 'hidden';
}
function renderLayers() {
  const box = $('#layer-list');
  box.innerHTML = '';
  let group = '';
  for (const l of LAYERS) {
    if (l.group !== group) box.append(el('div', { class: 'group' }, (group = l.group)));
    const c = l.count?.();
    const b = el('button', { class: `layer${l.on ? ' on' : ''}`, style: `--c:${l.color}`, 'aria-pressed': l.on }, `<i class="sw"></i><span>${esc(l.label)}</span><em>${c ?? ''}</em>`);
    b.onclick = () => { setLayer(l, !l.on); renderLayers(); };
    box.append(b);
  }
  $('#layer-total').textContent = `${LAYERS.filter((l) => l.on).length}/${LAYERS.length}`;
  $('#sat-label').textContent = isoDay(state.satDate);
  $('#sat-next').disabled = isoDay(state.satDate) >= isoDay(new Date(Date.now() - 86400e3));
  $('#satdate').style.display = LAYERS.some((x) => x.gibs && x.on) ? 'flex' : 'none';
}
function shiftSat(days) {
  state.satDate = new Date(state.satDate.getTime() + days * 86400e3);
  for (const [k, g] of Object.entries(GIBS)) map.getSource(k).setTiles(gibsTiles(g));
  renderLayers();
}

/* ------------------------------------------------------------- forecasts */
const HOURLY = 'wind_speed_10m,wind_gusts_10m,wind_direction_10m,temperature_2m,apparent_temperature,precipitation';
const CURRENT = 'temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,relative_humidity_2m';
const MARINE = 'wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_period,sea_surface_temperature,sea_level_height_msl';
const AIR = 'pm10,pm2_5,dust,aerosol_optical_depth,uv_index';
const WMO = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Showers', 81: 'Heavy showers', 82: 'Violent showers', 85: 'Snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, hail' };

function maxWindow(values, from, to, w) {
  let best = 0, at = from;
  for (let i = from; i + w <= to; i++) {
    let s = 0;
    for (let j = 0; j < w; j++) s += values[i + j] || 0;
    if (s > best) { best = s; at = i; }
  }
  return { v: best, i: at };
}
const peak = (values, from, to) => {
  let v = null, i = from;
  for (let k = from; k < Math.min(to, values.length); k++) if (values[k] != null && (v == null || values[k] > v)) { v = values[k]; i = k; }
  return { v, i };
};
const levelOf = (h, v) => (v == null ? 0 : h.t.reduce((L, thr, i) => (v >= thr ? i + 1 : L), 0));

/* One sector over the next 48 h: the peak of every hazard and the level it reaches. */
function assess(u) {
  const wx = state.wx, h = u.hourly, n = wx.now, end = Math.min(wx.time.length, n + 48), vals = {};
  const put = (id, r, time) => { if (r.v != null) vals[id] = { v: r.v, t: time[r.i] }; };
  put('gust', peak(h.wind_gusts_10m, n, end), wx.time);
  put('heat', peak(h.apparent_temperature, n, end), wx.time);
  put('rain1', peak(h.precipitation, n, end), wx.time);
  put('rain24', maxWindow(h.precipitation, n, end, 24), wx.time);
  const sea = state.sea?.points[u.seaIdx];
  if (sea) put('wave', peak(sea.hourly.wave_height, state.sea.now, state.sea.now + 48), state.sea.time);
  if (state.air) put('dust', peak(state.air.hourly.pm10, state.air.now, state.air.now + 48), state.air.time);
  const flags = HAZARDS.map((hz) => ({ hz, ...vals[hz.id], level: levelOf(hz, vals[hz.id]?.v) })).filter((f) => f.level > 0).sort((a, b) => b.level - a.level);
  return {
    vals, flags, level: flags[0]?.level || 0,
    why: flags[0] ? flags[0].hz.say(flags[0].v) : '',
    r72: sum(h.precipitation.slice(n, n + 72)),
  };
}
function evaluate() {
  const wx = state.wx;
  if (!wx) return;
  for (const u of wx.units) u.a = assess(u);
  wx.level = Math.max(...wx.units.map((u) => u.a.level));
}

async function loadWeather() {
  const secs = state.data.sectors.features;
  if (!secs.length) return;
  const q = (k) => secs.map((f) => f.properties[k]).join(',');
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${q('pt_lat')}&longitude=${q('pt_lon')}&hourly=${HOURLY}&current=${CURRENT}&past_days=1&forecast_days=7&timezone=GMT`;
    let res = await getJSON(url);
    if (!Array.isArray(res)) res = [res];
    const clock = clockOf(res[0].hourly.time);
    let seaIdx = 0;
    const units = secs.map((f, i) => ({ id: f.properties.id, p: f.properties, hourly: res[i].hourly, current: res[i].current, seaIdx: f.properties.side === 'peninsula' ? seaIdx++ : -1 }));
    const lagoon = units.filter((u) => u.p.side === 'lagoon');
    const across = (set, key, fn) => clock.time.map((_, t) => fn(set.map((u) => u.hourly[key][t]).filter((v) => v != null)));
    state.wx = {
      ...clock, units, fetched: Date.now(),
      meanWind: across(units, 'wind_speed_10m', mean),
      maxGust: across(units, 'wind_gusts_10m', (a) => (a.length ? Math.max(...a) : null)),
      lagoonWind: across(lagoon.length ? lagoon : units, 'wind_speed_10m', mean),
      cityNow: (units.find((u) => u.id === state.cityId) || units[0]).current,
    };
    map.getSource('wind').setData({ type: 'FeatureCollection', features: units.map((u) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [u.p.pt_lon, u.p.pt_lat] }, properties: { id: u.id, label: u.p.label, dir: u.current.wind_direction_10m, speed: u.current.wind_speed_10m, gust: u.current.wind_gusts_10m } })) });
    state.feeds.WX = true;
  } catch (e) { console.warn(e); state.feeds.WX = false; }
  renderAll();
}

async function loadSea() {
  const pen = state.data.sectors.features.map((f) => f.properties).filter((p) => p.side === 'peninsula'), tide = state.data.bay?.tide_point;
  if (!pen.length || !tide) return;
  try {
    const lat = [...pen.map((p) => p.sea_lat), tide.lat].join(','), lon = [...pen.map((p) => p.sea_lon), tide.lon].join(',');
    let res = await getJSON(`https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}&hourly=${MARINE}&current=${MARINE}&past_days=1&forecast_days=7&timezone=GMT`);
    if (!Array.isArray(res)) res = [res];
    state.sea = { ...clockOf(res[0].hourly.time), points: res.slice(0, pen.length), tide: res[pen.length], fetched: Date.now() };
    state.feeds.SEA = true;
  } catch (e) { console.warn(e); state.feeds.SEA = false; }
  renderAll();
}

async function loadAir() {
  const c = state.data.bay?.city || { lon: CENTER[0], lat: CENTER[1] };
  try {
    const res = await getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${c.lat}&longitude=${c.lon}&hourly=${AIR}&current=${AIR}&past_days=1&forecast_days=5&timezone=GMT`);
    state.air = { ...clockOf(res.hourly.time), hourly: res.hourly, current: res.current, fetched: Date.now() };
    state.feeds.AIR = true;
  } catch (e) { console.warn(e); state.feeds.AIR = false; }
  renderAll();
}

/* ---------------------------------------------------------------- colours */
const rampColor = (ramp, v) => {
  for (let i = ramp.length - 1; i >= 0; i--) if (v >= ramp[i][0]) return ramp[i][1];
  return ramp[0][1];
};
const METRICS = {
  wind: { ramp: GUST_RAMP, key: 'gust', unit: 'km/h, peak gust in the next 48 h' },
  heat: { ramp: HEAT_RAMP, key: 'heat', unit: '°C, highest felt temperature in the next 48 h' },
  sea: { ramp: WAVE_RAMP, key: 'wave', unit: 'm, highest waves in the next 48 h · lagoon side not resolved' },
};
function paintSectors() {
  const m = state.metric;
  for (const f of state.data.sectors.features) {
    const u = state.wx?.units.find((x) => x.id === f.properties.id);
    let color = '#1b2a2a';
    if (u?.a) {
      if (m === 'watch') color = LEVELS[u.a.level].color;
      else if (u.a.vals[METRICS[m].key]) color = rampColor(METRICS[m].ramp, u.a.vals[METRICS[m].key].v);
    }
    map.setFeatureState({ source: 'sectors', id: f.properties.id }, { color });
  }
  const lg = $('#legend');
  if (m === 'watch') lg.innerHTML = `<div class="ramp">${LEVELS.map((l) => `<i style="background:${l.color}"></i>`).join('')}</div><div class="ticks">${LEVELS.map((l) => `<span>${l.name}</span>`).join('')}</div>`;
  else {
    const r = METRICS[m].ramp;
    lg.innerHTML = `<div class="ramp">${r.map((s) => `<i style="background:${s[1]}"></i>`).join('')}</div><div class="ticks">${r.map((s) => `<span>${s[0]}</span>`).join('')}</div><div style="margin-top:4px;color:var(--ink-3)">${METRICS[m].unit}</div>`;
  }
}

/* ----------------------------------------------------------------- charts */
function setup(canvas) {
  /* the design height is read once: setting canvas.height below rewrites the attribute */
  const dpr = devicePixelRatio || 1, w = canvas.clientWidth || 300, h = +(canvas.dataset.h ??= canvas.getAttribute('height'));
  canvas.width = w * dpr; canvas.height = h * dpr; canvas.style.height = `${h}px`;
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  c.font = '10px ui-monospace, Menlo, Consolas, monospace';
  return { c, w, h };
}
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const niceMax = (v, floor) => { const m = Math.max(v, floor); const p = 10 ** Math.floor(Math.log10(m)); return Math.ceil(m / p) * p; };
function axes(c, w, h, pad, ymin, ymax, yfmt = (v) => v) {
  c.strokeStyle = 'rgba(190,220,215,0.13)'; c.fillStyle = css('--ink-3'); c.lineWidth = 1; c.textAlign = 'right'; c.textBaseline = 'middle';
  for (const f of [0, 0.5, 1]) {
    const y = pad.t + (h - pad.t - pad.b) * (1 - f);
    c.beginPath(); c.moveTo(pad.l, y + 0.5); c.lineTo(w - pad.r, y + 0.5); c.stroke();
    c.fillText(yfmt(ymin + (ymax - ymin) * f), pad.l - 4, y);
  }
}
function dayTicks(c, time, x, h, pad) {
  c.fillStyle = css('--ink-3'); c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  time.forEach((t, i) => {
    if (!t.endsWith('T00:00')) return;
    c.fillRect(x(i), pad.t, 1, h - pad.t - pad.b + 3);
    c.fillText(weekday(t).toUpperCase(), x(i) + 3, h - 2);
  });
}
function nowLine(c, x, h, pad) {
  c.strokeStyle = css('--gold'); c.setLineDash([2, 2]); c.beginPath(); c.moveTo(x + 0.5, pad.t - 4); c.lineTo(x + 0.5, h - pad.b); c.stroke(); c.setLineDash([]);
  c.fillStyle = css('--gold'); c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.fillText('NOW', x, pad.t - 5);
}
function rule(c, w, pad, y, color, text) {
  c.strokeStyle = color; c.setLineDash([3, 3]); c.lineWidth = 1; c.beginPath(); c.moveTo(pad.l, y + 0.5); c.lineTo(w - pad.r, y + 0.5); c.stroke(); c.setLineDash([]);
  if (text) { c.fillStyle = color; c.textAlign = 'right'; c.textBaseline = 'alphabetic'; c.fillText(text, w - pad.r - 2, y - 3); }
}
/* Hourly bars with a lighter envelope behind them (wind with gusts). */
function barChart(canvas, time, now, bars, envelope, rules = []) {
  const { c, w, h } = setup(canvas), pad = { l: 26, r: 4, t: 16, b: 14 };
  const ymax = niceMax(Math.max(...(envelope || bars).map((v) => v || 0), ...rules.map((r) => r.v)), 2), n = time.length;
  const x = (i) => pad.l + ((w - pad.l - pad.r) * i) / n, y = (v) => pad.t + (h - pad.t - pad.b) * (1 - Math.min(v, ymax) / ymax);
  axes(c, w, h, pad, 0, ymax);
  dayTicks(c, time, x, h, pad);
  const bw = Math.max(1, (w - pad.l - pad.r) / n - 0.4);
  if (envelope) { c.fillStyle = 'rgba(54,214,201,0.22)'; envelope.forEach((v, i) => v > 0 && c.fillRect(x(i), y(v), bw, y(0) - y(v))); }
  bars.forEach((v, i) => { if (v > 0) { c.fillStyle = i < now ? 'rgba(54,214,201,0.45)' : css('--water'); c.fillRect(x(i), y(v), bw, y(0) - y(v)); } });
  for (const r of rules) rule(c, w, pad, y(r.v), r.color, r.text);
  nowLine(c, x(now), h, pad);
}
function lineChart(canvas, { xs, series, nowIdx, ymin = 0, ymax, yfmt, labels, band, time, rules = [] }) {
  const { c, w, h } = setup(canvas), pad = { l: 34, r: 4, t: 16, b: 14 };
  const n = xs.length, x = (i) => pad.l + ((w - pad.l - pad.r) * i) / Math.max(1, n - 1);
  const y = (v) => pad.t + (h - pad.t - pad.b) * (1 - (Math.max(ymin, Math.min(v, ymax)) - ymin) / (ymax - ymin));
  axes(c, w, h, pad, ymin, ymax, yfmt);
  if (time) dayTicks(c, time, x, h, pad);
  if (band) {
    c.fillStyle = 'rgba(54,214,201,0.16)'; c.beginPath();
    band.hi.forEach((v, i) => (i ? c.lineTo(x(i), y(v)) : c.moveTo(x(i), y(v))));
    for (let i = n - 1; i >= 0; i--) c.lineTo(x(i), y(band.lo[i]));
    c.fill();
  }
  for (const r of rules) rule(c, w, pad, y(r.v), r.color, r.text);
  for (const s of series) {
    c.strokeStyle = s.color; c.lineWidth = s.width || 1.6; c.setLineDash(s.dash || []); c.beginPath();
    let pen = false;
    s.values.forEach((v, i) => { if (v == null) { pen = false; return; } pen ? c.lineTo(x(i), y(v)) : c.moveTo(x(i), y(v)); pen = true; });
    c.stroke(); c.setLineDash([]);
  }
  c.fillStyle = css('--ink-3'); c.textBaseline = 'alphabetic';
  (labels || []).forEach(([i, text, align]) => { c.textAlign = align || 'center'; c.fillText(text, x(i), h - 2); });
  if (nowIdx != null && nowIdx >= 0) nowLine(c, x(nowIdx), h, pad);
}

/* ------------------------------------------------------------- rendering */
function renderAll() {
  renderFeeds();
  evaluate();
  renderWeather();
  renderSea();
  renderTide();
  renderDust();
  if (state.selected) renderSelected();
  renderTicker();
  renderLayers();
}

function renderWeather() {
  const wx = state.wx;
  if (!wx) {
    if (state.feeds.WX === false) { $('#status-body').textContent = 'Forecast feed unreachable — retrying.'; $('#now-body').textContent = '—'; }
    return;
  }
  paintSectors();
  const L = LEVELS[wx.level], gustOf = (u) => u.a.vals.gust?.v ?? 0;
  const worst = [...wx.units].sort((a, b) => b.a.level - a.a.level || gustOf(b) - gustOf(a));
  const chip = $('#alert-chip');
  chip.className = `chip lvl-${wx.level}`; chip.textContent = `CITY WATCH · ${L.name}`;
  const flagged = wx.units.filter((u) => u.a.level > 0).length, top = worst[0], lead = top.a.flags[0];
  /* one tile per hazard: the worst value over all sectors */
  const tiles = ['gust', 'wave', 'heat', 'dust', 'rain24'].map((id) => {
    const hz = HAZARDS.find((x) => x.id === id), vs = wx.units.map((u) => u.a.vals[id]?.v).filter((v) => v != null);
    const v = vs.length ? Math.max(...vs) : null;
    return `<div class="lvl-${levelOf(hz, v)}" title="${esc(hz.label)}: WATCH from ${hz.t[0]} ${hz.unit}"><i>${hz.short}</i><b>${fmt(v, hz.digits)}</b><u>${hz.unit}</u></div>`;
  }).join('');
  $('#status-body').className = '';
  $('#status-body').innerHTML = `
    <div class="big lvl-${wx.level}"><b>${L.name}</b><span>${wx.level ? `${flagged} of ${wx.units.length} sectors flagged` : 'no sector reaches a threshold'}</span></div>
    <p class="why">${wx.level
      ? `Strongest signal: <b>${esc(lead.hz.label.toLowerCase())}</b>, ${lead.hz.say(lead.v)} in ${esc(top.p.label)} around ${localTime(lead.t)}.`
      : `Windiest sector: ${esc(top.p.label)}, gusts to ${fmt(gustOf(top))} km/h around ${localTime(top.a.vals.gust.t)}.`}</p>
    <div class="hz">${tiles}</div>
    <div class="sblist">${worst.map((u) => `<button class="sbrow lvl-${u.a.level}" data-sb="${u.id}"><i></i><span>${esc(u.p.label)}</span><em>${fmt(gustOf(u))} km/h</em><u>${u.a.vals.wave ? `${fmt(u.a.vals.wave.v, 1)} m` : 'lagoon'}</u></button>`).join('')}</div>`;
  $('#status-body').querySelectorAll('[data-sb]').forEach((b) => (b.onclick = () => select(b.dataset.sb, true)));

  /* now: the city, the lagoon and the open sea */
  const city = wx.units.find((u) => u.id === state.cityId) || wx.units[0], cur = city.current;
  const lag = wx.units.filter((u) => u.p.side === 'lagoon').map((u) => u.current);
  const rad = Math.PI / 180, vx = mean(lag.map((c) => Math.sin(c.wind_direction_10m * rad))), vy = mean(lag.map((c) => Math.cos(c.wind_direction_10m * rad)));
  const lagDir = lag.length ? (Math.atan2(vx, vy) / rad + 360) % 360 : null, lagSpeed = mean(lag.map((c) => c.wind_speed_10m)), lagGust = lag.length ? Math.max(...lag.map((c) => c.wind_gusts_10m)) : null;
  const sea = state.sea?.points[city.seaIdx]?.current;
  $('#now-time').textContent = `${toLocal(Date.parse(`${cur.time}:00Z`)).slice(11)} local`;
  $('#now-body').className = 'grid3';
  $('#now-body').innerHTML = `
    <div class="tile"><i>City</i><b>${fmt(cur.temperature_2m, 1)}°</b><u>${WMO[cur.weather_code] || '—'}<br>feels ${fmt(cur.apparent_temperature)}° · RH ${fmt(cur.relative_humidity_2m)}%</u></div>
    <div class="tile"><i>Lagoon wind</i><b>${fmt(kt(lagSpeed))} kt</b><u>${compass(lagDir)} ${fmt(lagDir)}° · ${fmt(lagSpeed)} km/h<br>gusts ${fmt(kt(lagGust))} kt</u></div>
    <div class="tile"><i>Atlantic</i><b>${sea ? `${fmt(sea.wave_height, 1)} m` : '—'}</b><u>${sea ? `${fmt(sea.wave_period)} s from ${compass(sea.wave_direction)}<br>water ${fmt(sea.sea_surface_temperature, 1)}°` : 'sea feed loading'}</u></div>`;

  barChart($('#chart-wind'), wx.time, wx.now, wx.meanWind, wx.maxGust, [{ v: KITE_KMH, color: 'rgba(232,180,76,0.75)', text: '15 kt' }]);
  const days = {};
  wx.time.forEach((t, i) => {
    const hour = +t.slice(11, 13), v = wx.lagoonWind[i];
    if (t.slice(0, 10) < wx.time[wx.now].slice(0, 10) || hour < DAYLIGHT[0] || hour >= DAYLIGHT[1] || v == null) return;
    const d = (days[t.slice(0, 10)] ??= { peak: 0, hours: 0 });
    d.peak = Math.max(d.peak, v);
    if (v >= KITE_KMH) d.hours++;
  });
  $('#wind-days').innerHTML = Object.entries(days).slice(0, 7).map(([d, v]) => `<div class="${v.hours ? 'go' : ''}">${weekday(d)}<b>${fmt(kt(v.peak))} kt</b><u>${v.hours} h</u></div>`).join('');
  const cl = state.data.climate, mo = +wx.time[wx.now].slice(5, 7) - 1;
  $('#wind-note').innerHTML = `Bars: mean wind over the sectors; behind them, the strongest gust. Tiles: strongest daytime wind on the lagoon and, under it, the hours between ${DAYLIGHT[0]}:00 and ${DAYLIGHT[1]}:00 with 15 kt or more.` +
    (cl ? ` Usual for ${new Date(2000, mo, 1).toLocaleDateString('en-GB', { month: 'long' })}: ${fmt(cl.monthly.wind_kmh[mo])} km/h mean, 15 kt or more in ${fmt(cl.monthly.kite_pct[mo])}% of those hours.` : '');
}

function renderSea() {
  const s = state.sea;
  if (!s) { $('#sea-note').textContent = state.feeds.SEA === false ? 'Marine feed unreachable — retrying.' : 'Loading…'; return; }
  const city = state.wx?.units.find((u) => u.id === state.cityId), pt = s.points[city?.seaIdx ?? 0] || s.points[0], h = pt.hourly;
  const at = (i, k) => s.points.map((p) => p.hourly[k][i]).filter((v) => v != null);
  const hi = s.time.map((_, i) => Math.max(...at(i, 'wave_height'))), lo = s.time.map((_, i) => Math.min(...at(i, 'wave_height')));
  const wave = HAZARDS.find((x) => x.id === 'wave'), ymax = niceMax(Math.max(...hi), 2);
  lineChart($('#chart-sea'), {
    xs: s.time, time: s.time, ymax, yfmt: (v) => fmt(v, ymax < 10 ? 1 : 0), nowIdx: s.now, band: { hi, lo },
    series: [{ values: h.swell_wave_height, color: 'rgba(255,255,255,0.45)', dash: [3, 3], width: 1.2 }, { values: h.wave_height, color: css('--water'), width: 1.8 }],
    rules: wave.t[0] <= ymax ? [{ v: wave.t[0], color: 'rgba(232,200,76,0.7)', text: 'WATCH' }] : [],
  });
  const c = pt.current, pk = peak(hi, s.now, s.time.length);
  $('#sea-note').innerHTML = `Off the city now <b>${fmt(c.wave_height, 1)} m</b> every ${fmt(c.wave_period)} s from the ${compass(c.wave_direction)}, of which swell ${fmt(c.swell_wave_height, 1)} m at ${fmt(c.swell_wave_period)} s. Highest in the next 7 days: <b>${fmt(pk.v, 1)} m</b> around ${localTime(s.time[pk.i])}. Water ${fmt(c.sea_surface_temperature, 1)} °C. Band: range over the Atlantic sectors; dashed: swell. The lagoon is sheltered and the wave model does not resolve it.`;
}

/* Turning points of the modelled tide after `from`. */
function tideTurns(v, from, n = 4) {
  const out = [];
  for (let i = Math.max(1, from + 1); i < v.length - 1 && out.length < n; i++) {
    if (v[i] == null || v[i - 1] == null || v[i + 1] == null) continue;
    if (v[i] > v[i - 1] && v[i] >= v[i + 1]) out.push({ i, hi: true });
    else if (v[i] < v[i - 1] && v[i] <= v[i + 1]) out.push({ i, hi: false });
  }
  return out;
}
function renderTide() {
  const s = state.sea;
  if (!s?.tide) { $('#tide-note').textContent = state.feeds.SEA === false ? 'Marine feed unreachable — retrying.' : 'Loading…'; return; }
  const all = s.tide.hourly.sea_level_height_msl, from = Math.max(0, s.now - 12), to = Math.min(all.length, s.now + 73);
  const v = all.slice(from, to), time = s.time.slice(from, to), real = v.filter((x) => x != null);
  if (!real.length) { $('#tide-note').textContent = 'The marine model gives no sea level here right now.'; return; }
  const ext = Math.max(1, Math.ceil(Math.max(...real.map(Math.abs)) * 2) / 2);
  lineChart($('#chart-tide'), {
    xs: v, time, ymin: -ext, ymax: ext, yfmt: (x) => (x > 0 ? `+${fmt(x, 1)}` : fmt(x, 1)), nowIdx: s.now - from,
    series: [{ values: v.map(() => 0), color: 'rgba(255,255,255,0.25)', dash: [3, 3], width: 1 }, { values: v, color: '#7fd0f0', width: 1.8 }],
  });
  const turns = tideTurns(all, s.now), now = all[s.now], rising = all[s.now + 1] > now;
  const say = (t) => `${t.hi ? 'high' : 'low'} water <b>${all[t.i] > 0 ? '+' : ''}${fmt(all[t.i], 2)} m</b> around ${localTime(s.time[t.i])}`;
  const day = all.slice(s.now, s.now + 25).filter((x) => x != null);
  $('#tide-note').innerHTML = `Now <b>${now > 0 ? '+' : ''}${fmt(now, 2)} m</b> and ${rising ? 'rising' : 'falling'}. ` +
    (turns.length ? `Next ${say(turns[0])}${turns[1] ? `, then ${say(turns[1])}` : ''}. ` : '') +
    `Range over the next 24 h: ${fmt(Math.max(...day) - Math.min(...day), 1)} m. Heights are relative to mean sea level, from an ocean model on an 8 km grid: a guide to the rhythm of the tide, not a tide table.`;
}

function renderDust() {
  const a = state.air;
  if (!a) { $('#dust-note').textContent = state.feeds.AIR === false ? 'Air-quality feed unreachable — retrying.' : 'Loading…'; return; }
  const h = a.hourly, hz = HAZARDS.find((x) => x.id === 'dust'), ymax = niceMax(Math.max(...h.pm10.filter((v) => v != null), hz.t[0]), 50);
  lineChart($('#chart-dust'), {
    xs: a.time, time: a.time, ymax, yfmt: (v) => fmt(v), nowIdx: a.now,
    series: [{ values: h.pm2_5, color: 'rgba(255,255,255,0.45)', dash: [3, 3], width: 1.2 }, { values: h.pm10, color: '#d9a066', width: 1.8 }],
    rules: [{ v: hz.t[0], color: 'rgba(232,200,76,0.7)', text: 'WATCH' }],
  });
  const pk = peak(h.pm10, a.now, a.time.length), uv = peak(h.uv_index, a.now, a.now + 24), cl = state.data.climate, mo = +a.time[a.now].slice(5, 7) - 1;
  $('#dust-note').innerHTML = `PM10 now <b>${fmt(a.current.pm10)} µg/m³</b>, fine particles (PM2.5, dashed) ${fmt(a.current.pm2_5)} µg/m³, aerosol optical depth ${fmt(a.current.aerosol_optical_depth, 2)}. Peak ahead: <b>${fmt(pk.v)} µg/m³</b> around ${localTime(a.time[pk.i])}.` +
    (cl?.monthly.pm10 ? ` Usual for the month: ${fmt(cl.monthly.pm10[mo])} µg/m³.` : '') +
    ` UV index up to ${fmt(uv.v, 1)} in the next 24 h. One model value for the whole area (CAMS, 40 km cells).`;
}

async function loadQuakes() {
  const base = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&latitude=${CENTER[1]}&longitude=${CENTER[0]}&maxradiuskm=${QUAKE_RADIUS_KM}&orderby=time`;
  try {
    const start = isoDay(new Date(Date.now() - 365 * 86400e3));
    const [recent, hist] = await Promise.all([
      getJSON(`${base}&minmagnitude=2.5&starttime=${start}&limit=200`),
      state.historic ? Promise.resolve(state.historic) : getJSON(`${base}&minmagnitude=5&starttime=1900-01-01&limit=200`),
    ]);
    state.quakes = recent; state.historic = hist;
    map.getSource('quakes').setData(recent); map.getSource('historic').setData(hist);
    state.feeds.SEIS = true;
  } catch (e) { console.warn(e); state.feeds.SEIS = false; }
  renderQuakes();
}
function quakeRow(f) {
  const p = f.properties, c = f.geometry.coordinates;
  return `<button class="quake" data-q="${f.id}"><b class="${p.mag >= 5 ? 'm5' : ''}">M ${fmt(p.mag, 1)}</b><span title="${esc(p.place)}">${esc(p.place || 'Unnamed')}</span><em>${fmt(km(CENTER, c))} km · ${ago(p.time)}</em></button>`;
}
function renderQuakes() {
  renderFeeds(); renderLayers();
  const box = $('#quake-body');
  if (!state.quakes) { box.textContent = 'Earthquake feed unreachable — retrying.'; return; }
  box.className = '';
  const recent = state.quakes.features, hist = [...state.historic.features].sort((a, b) => b.properties.mag - a.properties.mag);
  box.innerHTML = `<div class="sub">Past 365 days · M 2.5+ · ${recent.length} event${recent.length === 1 ? '' : 's'}</div>` +
    (recent.length ? recent.slice(0, 6).map(quakeRow).join('') : '<p class="note">No catalogued events in the past year. This coast is seismically quiet; the nearest active zone is the Canary Islands.</p>') +
    `<div class="sub">Largest on record · M 5+ since 1900 · ${hist.length}</div>` + (hist.length ? hist.slice(0, 4).map(quakeRow).join('') : '<p class="note">None in the catalogue.</p>');
  box.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => {
    const f = [...recent, ...hist].find((x) => x.id === b.dataset.q);
    map.flyTo({ center: f.geometry.coordinates, zoom: 7 });
    quakePopup(f);
  }));
  renderTicker();
}
let popup;
const showPopup = (lngLat, html) => { popup?.remove(); popup = new maplibregl.Popup({ offset: 10, maxWidth: '260px' }).setLngLat(lngLat).setHTML(`<div class="pop">${html}</div>`).addTo(map); };
function quakePopup(f) {
  const p = f.properties, c = f.geometry.coordinates;
  showPopup(c, `<h4>M ${fmt(p.mag, 1)} earthquake</h4><div>${esc(p.place)}</div><dl><dt>Time (UTC)</dt><dd>${new Date(p.time).toISOString().slice(0, 16).replace('T', ' ')}</dd><dt>Depth</dt><dd>${fmt(c[2])} km</dd><dt>From Dakhla</dt><dd>${fmt(km(CENTER, c))} km</dd></dl><a href="${esc(p.url)}" target="_blank" rel="noopener">USGS event page ↗</a>`);
}

/* Wind rose and the kite calendar, from the local record. */
function renderClimate() {
  const cl = state.data.climate;
  if (!cl) { $('#climate-note').textContent = 'No local record in data/climate.json.'; return; }
  $('#climate-period').textContent = `${cl.periods.weather[0]}–${cl.periods.weather[1]} · reanalysis`;
  const { c, w, h } = setup($('#chart-rose')), R = Math.min(h / 2 - 16, w * 0.3), cx = R + 24, cy = h / 2;
  const rows = cl.rose.pct, totals = rows.map(sum), top = Math.max(...totals), step = top > 30 ? 10 : 5, rings = Math.ceil(top / step);
  const r = (pct) => (R * pct) / (rings * step), seg = (2 * Math.PI) / rows.length;
  c.strokeStyle = 'rgba(190,220,215,0.16)'; c.fillStyle = css('--ink-3'); c.textAlign = 'left'; c.textBaseline = 'middle';
  for (let k = 1; k <= rings; k++) { c.beginPath(); c.arc(cx, cy, r(k * step), 0, 2 * Math.PI); c.stroke(); }
  c.fillText(`${rings * step}%`, cx + R * 0.72 + 2, cy + R * 0.72 + 4);
  rows.forEach((row, d) => {
    let acc = 0;
    row.forEach((pct, k) => {
      if (pct <= 0) return;
      const a0 = d * seg - Math.PI / 2 - seg * 0.42, a1 = d * seg - Math.PI / 2 + seg * 0.42;
      c.beginPath(); c.arc(cx, cy, r(acc + pct), a0, a1); c.arc(cx, cy, r(acc), a1, a0, true); c.closePath();
      c.fillStyle = ROSE_COLORS[k]; c.fill();
      acc += pct;
    });
  });
  c.fillStyle = css('--ink-2'); c.textAlign = 'center';
  [['N', 0, -1], ['E', 1, 0], ['S', 0, 1], ['W', -1, 0]].forEach(([t, dx, dy]) => c.fillText(t, cx + dx * (R + 9), cy + dy * (R + 9)));
  const lx = cx + R + 30, e = cl.rose.speeds_kmh;
  c.textAlign = 'left';
  c.fillStyle = css('--ink-3'); c.fillText('km/h', lx, cy - 48);
  e.forEach((v, k) => {
    c.fillStyle = ROSE_COLORS[k]; c.fillRect(lx, cy - 36 + k * 16, 9, 9);
    c.fillStyle = css('--ink-2'); c.fillText(k === e.length - 1 ? `over ${v}` : `${v}–${e[k + 1]}`, lx + 14, cy - 31 + k * 16);
  });
  const best = totals.indexOf(top), sectorOf = (d) => COMPASS[(d * 16) / rows.length];
  const northerly = sum(totals.filter((_, d) => d <= 2 || d >= rows.length - 1));
  $('#climate-note').innerHTML = `Where the wind comes from at the city, share of hours. Most often from the <b>${sectorOf(best)}</b> (${fmt(top)}% of hours); NNW to NE together ${fmt(northerly)}%. Mean wind ${fmt(cl.wind.mean_kmh)} km/h; 15 kt or more in <b>${fmt(cl.wind.kite_pct)}%</b> of daytime hours. Bars below: that share month by month.`;

  const m = setup($('#chart-months')), vals = cl.monthly.kite_pct, mx = niceMax(Math.max(...vals), 10), bw = (m.w - 4) / 12, now = new Date().getMonth();
  vals.forEach((v, i) => {
    const bh = ((m.h - 28) * v) / mx;
    m.c.fillStyle = i === now ? css('--gold') : 'rgba(54,214,201,0.6)'; m.c.fillRect(2 + i * bw, m.h - 14 - bh, bw - 2, bh);
    m.c.fillStyle = i === now ? css('--gold') : css('--ink-3'); m.c.textAlign = 'center'; m.c.textBaseline = 'alphabetic';
    m.c.fillText('JFMAMJJASOND'[i], 2 + i * bw + bw / 2 - 1, m.h - 2);
    m.c.fillText(fmt(v), 2 + i * bw + bw / 2 - 1, m.h - 17 - bh);
  });
}

function renderTerrain() {
  const b = state.data.bay, x = state.data.context;
  if (!b) return;
  const n = (v) => (v == null ? '—' : v.toLocaleString('en'));
  $('#terrain-stats').innerHTML = [
    ['Population', x?.population ? n(x.population.value) : '—'], ['Census', x?.population ? `RGPH ${x.population.year}` : '—'],
    ['Peninsula', `${fmt(b.peninsula_km2)} km²`], ['Length', `${fmt(b.peninsula_km, 1)} km`],
    ['Bay water', `${fmt(b.bay_km2)} km²`], ['Mouth', `${fmt(b.mouth.width_km, 1)} km`],
    ['Highest', `${b.elev_max} m`], ['Below 5 m', `${fmt(b.low_ground_pct['5'])} %`],
    ['Buildings', x ? n(x.buildings) : '—'], ['Near shore', x ? n(x.exposed_buildings) : '—'],
  ].map(([k, v]) => `<div><i>${k}</i><b>${v}</b></div>`).join('');
  const pr = b.profile, crest = pr.map((p) => p[1]), top = niceMax(Math.max(...crest), 10);
  lineChart($('#chart-profile'), { xs: crest, ymax: top, yfmt: (v) => `${fmt(v)} m`, series: [{ values: crest, color: css('--gold'), width: 1.8 }], labels: [[0, 'tip', 'left'], [crest.length - 1, `${fmt(b.peninsula_km, 1)} km · neck`, 'right']] });
  const { c, w, h } = setup($('#chart-hyps')), hy = b.hypsometry, bands = hy.from_m.filter((_, i) => hy.area_km2[i] > 0.05).length, mx = Math.max(...hy.area_km2);
  const bw = (w - 4) / bands;
  hy.from_m.slice(0, bands).forEach((lo, i) => {
    const bh = ((h - 26) * hy.area_km2[i]) / mx;
    c.fillStyle = 'rgba(232,180,76,0.75)'; c.fillRect(2 + i * bw, h - 14 - bh, bw - 2, bh);
    c.fillStyle = css('--ink-3'); c.textAlign = 'center';
    c.fillText(`${lo}`, 2 + i * bw + bw / 2, h - 2);
    if (hy.area_km2[i] === mx) c.fillText(`${fmt(mx)} km²`, 2 + i * bw + bw / 2, h - 18 - bh);
  });
}

function renderFeeds() {
  $('#feeds').innerHTML = Object.entries(state.feeds).map(([k, v]) => `<span class="feed ${v == null ? '' : v ? 'ok' : 'err'}" title="${k} feed ${v == null ? 'loading' : v ? 'live' : 'unreachable'}">${k}</span>`).join('');
}
function renderTicker() {
  const items = [], wx = state.wx;
  if (wx?.units[0].a) {
    items.push([LEVELS[wx.level].color, `CITY WATCH ${LEVELS[wx.level].name}`]);
    for (const u of wx.units.filter((x) => x.a.level > 0)) items.push([LEVELS[u.a.level].color, `${u.p.label}: ${u.a.why}, ~${localTime(u.a.flags[0].t)}`]);
    const c = wx.cityNow;
    items.push(['#e9f1ef', `Wind at the city ${compass(c.wind_direction_10m)} ${fmt(kt(c.wind_speed_10m))} kt, gusts ${fmt(kt(c.wind_gusts_10m))} kt · ${fmt(c.temperature_2m, 1)} °C`]);
    items.push(['#36d6c9', `Rain next 72 h ${fmt(Math.max(...wx.units.map((u) => u.a.r72)), 1)} mm`]);
  }
  const s = state.sea;
  if (s) {
    const c = s.points[0].current, all = s.tide.hourly.sea_level_height_msl, t = tideTurns(all, s.now, 1)[0];
    items.push(['#36d6c9', `Atlantic ${fmt(c.wave_height, 1)} m at ${fmt(c.wave_period)} s · water ${fmt(c.sea_surface_temperature, 1)} °C`]);
    if (t) items.push(['#7fd0f0', `${t.hi ? 'High' : 'Low'} water ${all[t.i] > 0 ? '+' : ''}${fmt(all[t.i], 1)} m around ${localTime(s.time[t.i])}`]);
  }
  if (state.air) items.push(['#d9a066', `PM10 ${fmt(state.air.current.pm10)} µg/m³ · UV ${fmt(state.air.current.uv_index, 1)}`]);
  for (const f of state.quakes?.features.slice(0, 3) || []) items.push(['#f08a3c', `M${fmt(f.properties.mag, 1)} ${f.properties.place} · ${ago(f.properties.time)}`]);
  $('#ticker-items').innerHTML = items.map(([c, t]) => `<span style="--c:${c}">${esc(t)}</span>`).join('');
}

/* ---------------------------------------------------------- interactions */
function select(id, fly) {
  if (state.selected) map.setFeatureState({ source: 'sectors', id: state.selected }, { selected: false });
  state.selected = id;
  const card = $('#card-selected');
  if (!id) { card.hidden = true; return; }
  map.setFeatureState({ source: 'sectors', id }, { selected: true });
  renderSelected();
  $('#intel').scrollTo({ top: 0, behavior: 'smooth' });
  if (fly) {
    const f = state.data.sectors.features.find((x) => x.properties.id === id), xs = [], ys = [];
    (function walk(a) { typeof a[0] === 'number' ? (xs.push(a[0]), ys.push(a[1])) : a.forEach(walk); })(f.geometry.coordinates);
    map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: panelPadding(), maxZoom: 13 });
  }
}
function renderSelected() {
  const f = state.data.sectors.features.find((x) => x.properties.id === state.selected);
  if (!f) return;
  const p = f.properties, u = state.wx?.units.find((x) => x.id === p.id), a = u?.a, card = $('#card-selected'), n = (v) => v.toLocaleString('en');
  card.hidden = false;
  card.innerHTML = `<h3><span>${esc(p.label)}</span><button class="x" aria-label="Close">×</button></h3>
    <div class="grid3">
      <div class="tile"><i>Watch</i><b class="lvl-${a?.level ?? 0}">${a ? LEVELS[a.level].name : '—'}</b><u>${a?.why || 'below thresholds'}</u></div>
      <div class="tile"><i>Gusts 48 h</i><b>${fmt(a?.vals.gust?.v)} km/h</b><u>now ${u ? `${compass(u.current.wind_direction_10m)} ${fmt(kt(u.current.wind_speed_10m))} kt` : '—'}</u></div>
      <div class="tile"><i>${p.side === 'peninsula' ? 'Waves 48 h' : 'Felt max 48 h'}</i><b>${p.side === 'peninsula' ? `${fmt(a?.vals.wave?.v, 1)} m` : `${fmt(a?.vals.heat?.v)}°`}</b><u>${p.side === 'peninsula' ? `felt max ${fmt(a?.vals.heat?.v)}°` : 'sheltered water'}</u></div>
    </div>
    <canvas id="chart-sel" height="100" style="margin-top:8px"></canvas>
    <div class="stats" style="margin-top:8px">
      <div><i>Side</i><b>${p.side}</b></div><div><i>Along axis</i><b>km ${fmt(p.km_from)}–${fmt(p.km_to)}</b></div>
      <div><i>Area</i><b>${fmt(p.area_km2, 1)} km²</b></div><div><i>Land</i><b>${fmt(p.land_km2, 1)} km²</b></div>
      <div><i>Shoreline</i><b>${fmt(p.shore_km, 1)} km</b></div><div><i>Highest</i><b>${p.elev_max} m</b></div>
      <div><i>Buildings</i><b>${n(p.buildings)}</b></div><div><i>Near shore</i><b>${n(p.exposed)}</b></div>
      <div><i>Built share</i><b>${fmt(p.built_share * 100, 1)} %</b></div><div><i>Rain 72 h</i><b>${fmt(a?.r72, 1)} mm</b></div>
    </div>
    ${p.places.length ? `<p class="note">Mapped here: ${p.places.slice(0, 12).map(esc).join(', ')}${p.places.length > 12 ? '…' : ''}</p>` : ''}`;
  card.querySelector('.x').onclick = () => select(null);
  if (u) barChart($('#chart-sel'), state.wx.time, state.wx.now, u.hourly.wind_speed_10m, u.hourly.wind_gusts_10m, [{ v: KITE_KMH, color: 'rgba(232,180,76,0.75)', text: '15 kt' }]);
}

async function probe(lngLat) {
  map.getSource('probe').setData({ type: 'Feature', geometry: { type: 'Point', coordinates: [lngLat.lng, lngLat.lat] } });
  const head = `<h4>Point forecast</h4><div>${lngLat.lat.toFixed(4)}°N ${Math.abs(lngLat.lng).toFixed(4)}°${lngLat.lng < 0 ? 'W' : 'E'}</div>`;
  showPopup(lngLat, `${head}<div class="muted">Loading…</div>`);
  const mine = popup;
  mine.on('close', () => map.getSource('probe').setData(empty));
  const at = `latitude=${lngLat.lat.toFixed(4)}&longitude=${lngLat.lng.toFixed(4)}`;
  try {
    const [r, m] = await Promise.all([
      getJSON(`https://api.open-meteo.com/v1/forecast?${at}&current=${CURRENT}&hourly=precipitation,wind_gusts_10m&forecast_days=3&timezone=GMT`),
      getJSON(`https://marine-api.open-meteo.com/v1/marine?${at}&current=wave_height,wave_period,sea_surface_temperature&timezone=GMT`).catch(() => null),
    ]);
    const i = clockOf(r.hourly.time).now, c = r.current;
    /* the marine model answers from its nearest sea cell: only show it for a point at sea with a cell close by,
     * and never inside the lagoon, which that model does not resolve */
    const lagoon = map.queryRenderedFeatures(map.project(lngLat), { layers: live(['sectors-fill']) })[0]?.properties.side === 'lagoon';
    const sea = !lagoon && r.elevation <= 0 && m?.current?.wave_height != null && km([lngLat.lng, lngLat.lat], [m.longitude, m.latitude]) < 8 ? m.current : null;
    mine.setHTML(`<div class="pop">${head}<dl><dt>Elevation</dt><dd>${fmt(r.elevation)} m</dd><dt>Now</dt><dd>${fmt(c.temperature_2m, 1)} °C · ${WMO[c.weather_code] || ''}</dd><dt>Wind</dt><dd>${compass(c.wind_direction_10m)} ${fmt(kt(c.wind_speed_10m))} kt · ${fmt(c.wind_speed_10m)} km/h</dd><dt>Gusts now</dt><dd>${fmt(c.wind_gusts_10m)} km/h</dd><dt>Peak gust 48 h</dt><dd>${fmt(Math.max(...r.hourly.wind_gusts_10m.slice(i, i + 48)))} km/h</dd><dt>Rain next 48 h</dt><dd>${fmt(sum(r.hourly.precipitation.slice(i, i + 48)), 1)} mm</dd>${sea ? `<dt>Waves</dt><dd>${fmt(sea.wave_height, 1)} m · ${fmt(sea.wave_period)} s</dd><dt>Water</dt><dd>${fmt(sea.sea_surface_temperature, 1)} °C</dd>` : lagoon && r.elevation <= 0 ? '<dt>Waves</dt><dd>sheltered lagoon</dd>' : ''}</dl></div>`);
  } catch (e) { console.warn(e); mine.setHTML(`<div class="pop">${head}<div class="muted">Forecast feed unreachable.</div></div>`); }
}

const live = (ids) => ids.filter((id) => map.getLayer(id));
let hovered = null;
map.on('mousemove', (e) => {
  $('#cursor').textContent = `${e.lngLat.lat.toFixed(4)}°N  ${Math.abs(e.lngLat.lng).toFixed(4)}°${e.lngLat.lng < 0 ? 'W' : 'E'}  z${map.getZoom().toFixed(1)}`;
  const f = map.queryRenderedFeatures(e.point, { layers: live(['sectors-fill']) })[0];
  const id = f?.id ?? null;
  if (id !== hovered) {
    if (hovered) map.setFeatureState({ source: 'sectors', id: hovered }, { hover: false });
    if (id) map.setFeatureState({ source: 'sectors', id }, { hover: true });
    hovered = id;
  }
  map.getCanvas().style.cursor = map.queryRenderedFeatures(e.point, { layers: live(CLICKABLE) }).length ? 'pointer' : 'crosshair';
});
const title = (s) => esc(String(s || '').replace(/_/g, ' '));
map.on('click', (e) => {
  const f = map.queryRenderedFeatures(e.point, { layers: live(CLICKABLE) })[0];
  if (!f || e.originalEvent.shiftKey) return probe(e.lngLat);
  const p = f.properties, id = f.layer.id, at = f.geometry.type === 'Point' ? f.geometry.coordinates : e.lngLat;
  if (id === 'quakes' || id === 'historic') return quakePopup({ properties: p, geometry: f.geometry });
  if (id === 'wind') return showPopup(at, `<h4>Wind now</h4><div>${esc(p.label)}</div><dl><dt>From</dt><dd>${compass(p.dir)} ${fmt(p.dir)}°</dd><dt>Speed</dt><dd>${fmt(kt(p.speed))} kt · ${fmt(p.speed)} km/h</dd><dt>Gusts</dt><dd>${fmt(kt(p.gust))} kt · ${fmt(p.gust)} km/h</dd></dl>`);
  if (id === 'places') return showPopup(at, `<h4>${title(p.class || 'place')}</h4><div>${esc(p.name)}</div>${p.population ? `<dl><dt>Population (OSM)</dt><dd>${Number(p.population).toLocaleString('en')}</dd></dl>` : ''}`);
  if (id === 'pois') return showPopup(at, `<h4>${title(p.category || 'place')}</h4><div>${esc(p.name)}</div>`);
  if (id === 'infra-pt') return showPopup(at, `<h4>${title(p.kind)}</h4><div>${esc(p.name || title(p.class))}</div>`);
  if (id.startsWith('buildings') && map.getZoom() >= 13.5) {
    return showPopup(at, `<h4>${title(p.kind || 'building')}</h4>${p.name ? `<div>${esc(p.name)}</div>` : ''}<dl><dt>Height</dt><dd>${fmt(p.h, 1)} m</dd><dt>Height from</dt><dd>${{ height: 'mapped height', floors: 'floor count', default: 'low-rise default' }[p.h_src]}</dd><dt>Footprint</dt><dd>${p.src === 'osm' ? 'OpenStreetMap' : 'ML-detected'}</dd><dt>Shore</dt><dd>${p.exposed ? 'within the buffer' : 'outside the buffer'}</dd></dl>`);
  }
  const sec = id === 'sectors-fill' ? f : map.queryRenderedFeatures(e.point, { layers: live(['sectors-fill']) })[0];
  if (!sec) return probe(e.lngLat);
  select(sec.id === state.selected ? null : sec.id);
});
map.on('contextmenu', (e) => probe(e.lngLat));

const segment = (sel, attr, fn) => document.querySelectorAll(`${sel} button`).forEach((b) => (b.onclick = () => {
  document.querySelectorAll(`${sel} button`).forEach((x) => x.classList.toggle('on', x === b));
  fn(b.dataset[attr]);
}));
segment('#metric', 'm', (m) => { state.metric = m; paintSectors(); });
segment('#basemap', 'b', (b) => {
  state.basemap = b;
  for (const k of Object.keys(BASEMAPS)) map.setLayoutProperty(`bm-${k}`, 'visibility', k === b ? 'visible' : 'none');
  map.setLayoutProperty('bm-night-ref', 'visibility', b === 'night' ? 'visible' : 'none');
});
segment('#dim', 'd', (d) => {
  state.dim = d;
  applyVisibility(LAYERS.find((l) => l.id === 'buildings'));
  if (d === '3d') {
    map.setTerrain({ source: 'dem', exaggeration: VERTICAL });
    /* look up the peninsula from the tip: Atlantic on the left, lagoon on the right */
    map.easeTo({ pitch: 62, bearing: state.data.bay?.axis_bearing ?? 36, duration: 1200 });
  } else { map.easeTo({ pitch: 0, bearing: 0, duration: 800 }); map.once('moveend', () => map.setTerrain(null)); }
});
$('#btn-home').onclick = () => fitBay();
$('#btn-city').onclick = () => map.flyTo({ center: state.data.bay ? [state.data.bay.city.lon, state.data.bay.city.lat] : CENTER, zoom: 13.2, padding: panelPadding() });
$('#btn-region').onclick = () => map.easeTo({ center: CENTER, zoom: 4.7, pitch: 0, bearing: 0 });
$('#sat-prev').onclick = () => shiftSat(-1);
$('#sat-next').onclick = () => shiftSat(1);
$('#alert-chip').onclick = () => { $('#intel').classList.add('open'); $('#card-status').scrollIntoView({ behavior: 'smooth' }); };
$('#btn-about').onclick = () => $('#about').showModal();
$('#about-close').onclick = () => $('#about').close();
$('#about').addEventListener('click', (e) => e.target === e.currentTarget && e.currentTarget.close());
for (const [btn, panel, other] of [['#btn-layers', '#layers', '#intel'], ['#btn-intel', '#intel', '#layers']]) {
  $(btn).onclick = () => {
    const open = $(panel).classList.toggle('open');
    $(other).classList.remove('open');
    $('#btn-layers').setAttribute('aria-expanded', $('#layers').classList.contains('open'));
    $('#btn-intel').setAttribute('aria-expanded', $('#intel').classList.contains('open'));
    if (open) redraw();
  };
}

/* How many days a year a daily maximum reaches `thr`, read off the local record. */
function daysPerYear(d, thr) {
  if (!d) return '—';
  if (thr > d.max) return 'never on record';
  if (thr <= d.v[0]) return 'most days';
  const i = d.v.findIndex((v) => v >= thr), last = d.p.length - 1;
  if (i < 0) return `under ${fmt((1 - d.p[last]) * 365, 1)} days/yr`;
  const span = d.v[i] - d.v[i - 1], p = span > 0 ? d.p[i - 1] + ((thr - d.v[i - 1]) / span) * (d.p[i] - d.p[i - 1]) : d.p[i - 1];
  const days = (1 - p) * 365;
  return `${fmt(days, days < 10 ? 1 : 0)} days/yr`;
}
function fillAbout() {
  const x = state.data.context, cl = state.data.climate;
  $('#about-area').textContent = fmt(state.data.bay?.area_km2);
  $('#about-sectors').textContent = state.data.sectors.features.length;
  $('#about-buf').textContent = x?.shore_buffer_m ?? '100';
  $('#quake-radius').textContent = `within ${QUAKE_RADIUS_KM} km`;
  if (cl) $('#about-record').textContent = ` (${cl.periods.weather.join('–')} for weather, ${cl.periods.sea[0].slice(0, 4)}–${cl.periods.air[1]} for waves, ${cl.periods.air.join('–')} for dust, all at the city)`;
  $('#about-thresholds').innerHTML = '<tr><th>Rule</th><th>Watch</th><th>Alert</th><th>Severe</th><th>Watch reached</th></tr>' +
    HAZARDS.map((h) => `<tr><td>${h.label}</td>${h.t.map((v, i) => `<td style="color:${LEVELS[i + 1].color}">≥ ${v} ${h.unit}</td>`).join('')}<td>${daysPerYear(cl?.daily_max[h.id], h.t[0])}</td></tr>`).join('');
}
function clock() {
  const now = new Date(), t = (tz) => now.toLocaleTimeString('en-GB', { timeZone: tz, hour12: false });
  $('#clock-local').textContent = t(TZ); $('#clock-utc').textContent = t('UTC');
}
function redraw() { renderAll(); renderTerrain(); renderClimate(); }
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(redraw, 150); });

/* Refresh a feed on its interval; after a failure, come back sooner (30 s, 1 min, 2 min, ...). */
function poll(load, feed, every) {
  let failures = 0;
  const run = async () => {
    await load();
    failures = state.feeds[feed] ? 0 : failures + 1;
    setTimeout(run, failures ? Math.min(every, 30e3 * 2 ** (failures - 1)) : every);
  };
  run();
}

setInterval(clock, 1000); clock(); renderFeeds();
map.once('style.load', async () => {
  addArrows();
  await loadStatic();
  poll(loadWeather, 'WX', REFRESH.wx); poll(loadSea, 'SEA', REFRESH.sea); poll(loadAir, 'AIR', REFRESH.air); poll(loadQuakes, 'SEIS', REFRESH.quakes);
});
