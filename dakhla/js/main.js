// Dakhla city twin: wiring between the scene, the live feeds, the traffic model and the panels.

import { $, $$, el, esc, clamp, lerp, rad, HOUR, DAY, n0, n1, compass, beaufort, timeStr, dateStr, shortStr, stampStr, localClock,
  sunPosition, sunEvents, ramp, keyed, toHex, eaqiBand, EAQI } from './geo.js';
import { live, refresh, loadCustomSensors, at, reading, series, POINTS } from './live.js';
import { Traffic, ASSUME, profileAt } from './traffic.js';
import { World, VIEWS } from './world.js';
import { drawChart, drawTimeline } from './charts.js';

const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const params = new URLSearchParams(location.search);
const PLAY_RATE = 1200;            // seconds of city time per second while the timeline plays (1 h in 3 s)

const state = { t: Date.now(), live: true, playing: false, tab: params.get('tab') || 'traffic', metric: 'pop', tour: false, sel: null };
let scene, census, world, traffic;

// ---------------------------------------------------------------------------- sources
// Every figure on screen carries one of these keys.
const KIND = { census: 'Census count', model: 'Model', sim: 'Simulation', computed: 'Computed here', assumed: 'Assumption', open: 'Open map data', own: 'Your sensor' };
const SOURCES = {
  geometry: { kind: 'open', title: 'Streets, buildings, coast, land use, places',
    body: m => `Overture Maps release ${m.overture_release}: OpenStreetMap contributors and Microsoft ML Buildings. ${n0(m.counts.buildings)} footprints (${n0(m.counts.buildings_osm)} drawn by mappers, ${n0(m.counts.buildings_ml)} detected from imagery), ${n0(m.counts.road_km)} km of streets and paths, ${n0(m.counts.places)} named places. Places with a confidence below 0.5, or geocoded to the town centroid, are left out.`,
    licence: 'ODbL 1.0 (OpenStreetMap), CDLA Permissive 2.0 (Microsoft, Meta places)', link: 'https://overturemaps.org/', when: m => 'built ' + m.generated.replace('T', ' ').replace('Z', ' UTC') },
  heights: { kind: 'assumed', title: 'Building heights',
    body: m => `${n0(m.counts.heights_known)} of ${n0(m.counts.buildings)} footprints carry a floor count or a height; those use ${m.assumptions.storey_m} m per storey. The rest are drawn at ${m.assumptions.default_height_m} m (two storeys, by far the most common label in Dakhla), light structures at ${m.assumptions.low_height_m} m. The height slider only stretches the drawing.`,
    licence: 'Assumption stated by this twin', when: () => 'fixed' },
  census: { kind: 'census', title: 'Population, households, work and housing',
    body: () => `${census.source}. Reference date 1 September 2024. Read through the ${census.via}.`,
    licence: 'Haut-Commissariat au Plan, official statistics', link: () => census.url, when: () => 'RGPH 2024' },
  popgrid: { kind: 'computed', title: 'Population by 200 m cell',
    body: m => `The municipal population (${n0(census.population_municipal)}) is spread over ${n0(m.access.cells)} cells in proportion to residential building volume (footprint × height, leaving out mapped schools, mosques, hotels, industry and light structures). Where footprints are missing from the map, people are missing from the cell: read it as a pattern, not a head count.`,
    licence: 'Derived from RGPH 2024 and Overture Maps', when: m => 'built ' + m.generated.slice(0, 10) },
  access: { kind: 'computed', title: 'Distance to schools, health care, green space and mosques',
    body: m => `Straight-line distance from the centre of each 200 m cell to the nearest mapped facility: ${m.access.school.n} schools, ${m.access.health.n} health facilities, ${m.access.green.n} parks and gardens, ${m.access.worship.n} mosques. Only what is on the map counts, so real access is at least this good; walking distance along streets is longer than the straight line.`,
    licence: 'Derived from Overture Maps', when: m => 'built ' + m.generated.slice(0, 10) },
  traffic: { kind: 'sim', title: 'Traffic',
    body: () => { const d = traffic.demand, o = ASSUME.occupancy;
      return `Simulated, not measured: Dakhla publishes no traffic counts. The census gives ${n0(census.employed)} employed people and how they travel to work. Assuming ${o.private_car} people per car, ${o.taxi} per taxi, ${o.employer_transport} per staff bus and ${o.bike_or_motorcycle} per motorcycle, that is about ${n0(d.commuteVehicles)} vehicles each way. With commuting taken as ${ASSUME.commuteShareOfTrips * 100}% of vehicle trips, ${ASSUME.peakHourShare * 100}% of trips in the busiest hour and ${ASSUME.tripMinutes} minutes per trip, about ${n0(d.peakVehicles)} vehicles are on the road at the peak. An assumed weekday curve scales that through the day. Each vehicle takes the quickest route on the mapped street network between a home-weighted and an activity-weighted point; speeds are the posted limit where mapped, otherwise a default per street class.`; },
    licence: 'Model of this twin; inputs RGPH 2024 and Overture Maps', when: () => 'runs in your browser' },
  weather: { kind: 'model', title: 'Weather',
    body: () => { const g = live.feeds.weather?.grid; return `Open-Meteo forecast API, best available weather model for the grid cell containing the city${g ? ` (${n1(g.lat)}° N, ${n1(-g.lon)}° W)` : ''}. Past hours are the model's analysis, not a weather station. Your browser asks Open-Meteo directly, every ten minutes.`; },
    licence: 'CC BY 4.0, open-meteo.com; the free service is for non-commercial use', link: 'https://open-meteo.com/en/docs', when: () => fetchedLabel() },
  air: { kind: 'model', title: 'Air quality',
    body: () => 'CAMS global atmospheric composition forecast (Copernicus / ECMWF) through the Open-Meteo air quality API. One value for a grid cell of roughly 40 km: it shows dust episodes and regional pollution well, and cannot show a busy junction. The index is the European Air Quality Index; guideline marks are the WHO 2021 24-hour values. There is no public monitoring station in Dakhla.',
    licence: 'CC BY 4.0; contains modified Copernicus Atmosphere Monitoring Service information', link: 'https://open-meteo.com/en/docs/air-quality-api', when: () => fetchedLabel() },
  sea: { kind: 'model', title: 'Sea state and sea level',
    body: () => `Open-Meteo marine API: wave models and a global ocean model, read for one point on the Atlantic side (${n1(POINTS.OCEAN.lat)}° N, ${n1(-POINTS.OCEAN.lon)}° W) and one in Dakhla Bay. Sea level includes the tide. Coarse near the coast and not for navigation.`,
    licence: 'CC BY 4.0, open-meteo.com', link: 'https://open-meteo.com/en/docs/marine-weather-api', when: () => fetchedLabel() },
  sun: { kind: 'computed', title: 'Sun position, sunrise and sunset',
    body: () => 'Computed from the date, time and the city\'s coordinates (23.705° N, 15.945° W) with the standard solar position formulas. The light and the shadows in the scene follow it.',
    licence: 'Astronomy', when: () => 'continuous' },
  own: { kind: 'own', title: 'Your own sensors',
    body: () => (live.custom.length ? `${live.custom.length} feed(s) listed in data/sensors.json, read directly by your browser from the address you gave.` : 'None connected. List a feed in data/sensors.json (name, position, unit, address, field) and it appears in the scene as a reading. The browser reads it directly: nothing is sent to a third party.'),
    licence: 'Yours', when: () => (live.custom.length ? 'read at load' : 'not configured') },
};
const link = s => (typeof s.link === 'function' ? s.link() : s.link);
function fetchedLabel() {
  if (!live.fetchedAt) return 'not available';
  return (live.mode === 'live' ? 'read ' : 'snapshot of ') + stampStr(live.fetchedAt);
}
/** Many names are written twice, in French and in Arabic: keep the first form where space is short. */
const brief = n => { const m = String(n).match(/^([^\u0600-\u06FF]*[A-Za-zÀ-ÿ0-9][^\u0600-\u06FF]*?)\s+[\u0600-\u06FF]/); return m ? m[1].trim() : n; };
const srcTag = (key, extra) => `<button type="button" class="src" data-src="${key}"><i class="k k-${SOURCES[key].kind}"></i><span>${KIND[SOURCES[key].kind]}</span>${extra ? ` <em>${extra}</em>` : ''}</button>`;

// ---------------------------------------------------------------------------- time
const refNow = () => (live.mode === 'snapshot' && live.fetchedAt ? live.fetchedAt : Date.now());
const domain = () => { const n = refNow(); return [n - DAY, n + DAY]; };

function envAt(t) {
  const sun = sunPosition(t);
  const pm10 = at('air', 'pm10', t) ?? 30, dust = at('air', 'dust', t) ?? 0;
  const { hour } = localClock(t);
  // Share of windows lit: evenings bright, small hours dark.
  const lit = hour >= 18 ? lerp(0.62, 0.3, clamp((hour - 21) / 3)) : hour < 6 ? lerp(0.12, 0.05, clamp(hour / 4)) : 0.3;
  return {
    sunAlt: sun.altitude, sunAz: sun.azimuth,
    cloud: (at('weather', 'cloud_cover', t) ?? 15) / 100,
    windKmh: at('weather', 'wind_speed_10m', t) ?? 0, windDir: at('weather', 'wind_direction_10m', t) ?? 0,
    dust: clamp((Math.max(pm10, dust) - 50) / 380), visibility: at('weather', 'visibility', t) ?? 30000,
    wave: at('ocean', 'wave_height', t) ?? 1, waveDir: at('ocean', 'wave_direction', t) ?? 340, lit,
  };
}

// ---------------------------------------------------------------------------- panels
const TABS = [
  { id: 'traffic', name: 'Traffic' }, { id: 'air', name: 'Air' }, { id: 'weather', name: 'Weather and sea' }, { id: 'community', name: 'Community' }];

function buildPanels() {
  const tabs = $('#tabs'), panels = $('#panels');
  for (const t of TABS) {
    const b = el('button', { type: 'button', role: 'tab', id: 'tab-' + t.id, 'aria-controls': 'panel-' + t.id, 'aria-selected': 'false', tabindex: '-1' },
      `<span class="tn">${t.name}</span><b class="tv" id="tv-${t.id}">–</b><span class="tu" id="tu-${t.id}"></span>`);
    b.addEventListener('click', () => {
      const narrow = matchMedia('(max-width: 820px)').matches;
      if (narrow && state.tab === t.id && document.body.classList.contains('sheet-open')) document.body.classList.remove('sheet-open');
      else setTab(t.id, true);
    });
    tabs.append(b);
  }
  tabs.addEventListener('keydown', e => {
    const i = TABS.findIndex(t => t.id === state.tab);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const n = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]; setTab(n.id, true); $('#tab-' + n.id).focus(); e.preventDefault(); }
  });

  panels.append(el('section', { id: 'panel-traffic', class: 'panel', role: 'tabpanel', 'aria-labelledby': 'tab-traffic', hidden: true }, `
    <div class="head"><p class="big"><b id="trN">–</b> vehicles on the road</p>
      <p class="sub" id="trSub"></p></div>
    <div class="pair">
      <div><b id="trSpeed">–</b><span>km/h average speed</span></div>
      <div><b id="trDelay">–</b><span>of free-flow speed</span></div>
    </div>
    <h3>Vehicles through the day</h3>
    <div class="chart"><canvas id="chTraffic" height="96"></canvas></div>
    <h3>Busiest streets now</h3>
    <ol class="bars" id="trCorr"></ol>
    <h3>Virtual counters</h3>
    <ul class="rows" id="trCount"></ul>
    <p class="note">A simulation sized from the 2024 census, on the real street network. No counts exist to check it against.</p>
    ${srcTag('traffic')}`));

  panels.append(el('section', { id: 'panel-air', class: 'panel', role: 'tabpanel', 'aria-labelledby': 'tab-air', hidden: true }, `
    <div class="head"><p class="big"><b id="aqWord">–</b> <span class="chip" id="aqChip"></span></p>
      <p class="sub" id="aqSub"></p></div>
    <div class="scale" id="aqScale" aria-hidden="true"></div>
    <h3>Pollutants against the WHO daily guideline</h3>
    <ul class="poll" id="aqPoll"></ul>
    <h3>Particles in the air, µg/m³ <span class="keyline"><i class="ln" style="--c:var(--ochre)"></i>PM10 <i class="ln dash"></i>desert dust, all sizes</span></h3>
    <div class="chart"><canvas id="chAir" height="110"></canvas></div>
    <p class="note" id="aqNote"></p>
    ${srcTag('air')}`));

  panels.append(el('section', { id: 'panel-weather', class: 'panel', role: 'tabpanel', 'aria-labelledby': 'tab-weather', hidden: true }, `
    <div class="wx">
      <svg id="rose" viewBox="0 0 120 120" role="img" aria-labelledby="roseT"><title id="roseT">Wind direction</title>
        <circle cx="60" cy="60" r="46" class="ring"/><g class="ticks"></g>
        <text x="60" y="13" class="card">N</text><text x="110" y="64" class="card">E</text><text x="60" y="116" class="card">S</text><text x="10" y="64" class="card">W</text>
        <g id="roseArrow"><path d="M60 22 L69 58 L60 51 L51 58 Z" class="arrow"/><path d="M60 51 L60 96" class="tail"/></g>
      </svg>
      <div class="head"><p class="big"><b id="wxWind">–</b> km/h</p><p class="sub" id="wxWindSub"></p></div>
    </div>
    <div class="grid3">
      <div><b id="wxTemp">–</b><span>air temperature</span></div>
      <div><b id="wxHum">–</b><span>humidity</span></div>
      <div><b id="wxCloud">–</b><span>cloud cover</span></div>
      <div><b id="wxGust">–</b><span>gusts, km/h</span></div>
      <div><b id="wxUv">–</b><span>UV index</span></div>
      <div><b id="wxPres">–</b><span>pressure, hPa</span></div>
    </div>
    <h3>Wind, km/h <span class="keyline"><i class="ln" style="--c:var(--sky)"></i>mean <i class="ln dash"></i>gusts</span></h3>
    <div class="chart"><canvas id="chWind" height="92"></canvas></div>
    ${srcTag('weather')}
    <h3 class="gap">Sea</h3>
    <div class="grid3">
      <div><b id="seaWave">–</b><span>waves, Atlantic side</span></div>
      <div><b id="seaPer">–</b><span>wave period</span></div>
      <div><b id="seaTemp">–</b><span>sea surface</span></div>
    </div>
    <h3>Sea level in the bay, metres</h3>
    <div class="chart"><canvas id="chTide" height="78"></canvas></div>
    <p class="note" id="seaNote"></p>
    ${srcTag('sea')}
    <h3 class="gap">Sun</h3>
    <p class="sunline" id="sunLine"></p>
    ${srcTag('sun')}`));

  panels.append(el('section', { id: 'panel-community', class: 'panel', role: 'tabpanel', 'aria-labelledby': 'tab-community', hidden: true }, `
    <div class="head"><p class="big"><b>${n0(census.population_legal)}</b> residents</p>
      <p class="sub">${n0(census.households)} households of ${census.household_size} people on average. ${n0(Math.round((census.population_legal / census.population_2014 - 1) * 100))}% more people than in 2014.</p></div>
    ${srcTag('census')}
    <h3 class="gap">Show on the map</h3>
    <div class="seg" id="metricSeg" role="radiogroup" aria-label="Indicator drawn on the 200 m grid"></div>
    <div class="legend" id="gridLegend"></div>
    <p class="note" id="gridNote"></p>
    <span id="gridSrc"></span>
    <h3 class="gap">People living within 500 m</h3>
    <ul class="bars" id="accBars"></ul>
    ${srcTag('access')}
    <h3 class="gap">How people get to work</h3>
    <div class="stack" id="commute"></div>
    <ul class="key" id="commuteKey"></ul>
    <h3>Living conditions</h3>
    <dl class="facts" id="facts"></dl>
    ${srcTag('census')}`));

  panels.addEventListener('click', e => { const b = e.target.closest('.src'); if (b) openSources(b.dataset.src); });
  $('#inspector').addEventListener('click', e => { const b = e.target.closest('.src'); if (b) openSources(b.dataset.src); });
  buildCommunityStatics();
}

function setTab(id, user) {
  state.tab = id;
  for (const t of TABS) {
    const on = t.id === id;
    $('#tab-' + t.id).setAttribute('aria-selected', on); $('#tab-' + t.id).tabIndex = on ? 0 : -1;
    $('#panel-' + t.id).hidden = !on;
  }
  document.body.dataset.tab = id;
  if (user) document.body.classList.add('sheet-open');
  lastSlow = 0;
}

// ---------------------------------------------------------------------------- community
const METRICS = {
  pop: { name: 'Residents', unit: 'people per cell', src: 'popgrid', color: ramp(['#f0e6c8', '#9fd6c4', '#3aa9a2', '#136a78', '#0b3f57']),
    v: c => c.pop, max: () => Math.max(...scene.grid.map(c => c.pop)), scale: v => Math.pow(v, 0.6), lo: '0', hi: m => n0(m),
    note: 'Height and colour both show people. Estimated from building volume, so blocks missing from the map look empty.' },
  d_school: { name: 'School', unit: 'm to nearest', far: true, src: 'access' },
  d_health: { name: 'Health care', unit: 'm to nearest', far: true, src: 'access' },
  d_green: { name: 'Green space', unit: 'm to nearest', far: true, src: 'access' },
  d_worship: { name: 'Mosque', unit: 'm to nearest', far: true, src: 'access' },
  bu: { name: 'Built-up', unit: '% of cell built on', src: 'geometry', color: ramp(['#efe6cc', '#e6b96f', '#c9743d', '#8a3a2a']),
    v: c => c.bu, max: () => 70, scale: v => v, lo: '0%', hi: () => '70%+', note: 'Share of each cell covered by mapped building footprints. Height shows residents.' },
};
const farRamp = keyed([[0, '#3fd0bb'], [400, '#bfe0a0'], [800, '#f1c740'], [1300, '#f28b3b'], [2200, '#d8443b']]);

function buildCommunityStatics() {
  const seg = $('#metricSeg');
  for (const [k, m] of Object.entries(METRICS)) {
    const b = el('button', { type: 'button', role: 'radio', 'aria-checked': k === state.metric, 'data-m': k }, m.name);
    b.addEventListener('click', () => { setMetric(k); setLayer('community', true); });
    seg.append(b);
  }
  const A = scene.meta.access, names = { school: 'a school', health: 'health care', green: 'a park or garden', worship: 'a mosque' };
  $('#accBars').innerHTML = Object.entries(names).map(([k, n]) => `<li><span>${n}</span><i style="--w:${A[k].within_500}%"></i><b>${n0(A[k].within_500)}%</b></li>`).join('');
  const C = census.commute, mode = [['walking', 'On foot', '#3fd0bb'], ['taxi', 'Taxi', '#f1c740'], ['employer_transport', 'Staff transport', '#f28b3b'],
    ['private_car', 'Private car', '#ef6a4e'], ['bike_or_motorcycle', 'Bike or motorcycle', '#b9a5f0'], ['no_travel', 'No travel', '#7d9299'], ['bus', 'Bus', '#7fc4ea'], ['other', 'Other', '#55707a']];
  $('#commute').innerHTML = mode.map(([k, n, c]) => `<i style="flex:${C[k]};background:${c}" title="${n} ${C[k]}%"></i>`).join('');
  $('#commuteKey').innerHTML = mode.filter(m => C[m[0]] >= 1).map(([k, n, c]) => `<li><i style="background:${c}"></i>${n} <b>${n1(C[k])}%</b></li>`).join('');
  const f = [['Unemployment', census.unemployment + '%', `${census.unemployment_women}% among women`], ['Cannot read or write', census.illiteracy_10plus + '%', 'aged 10 and over'],
    ['Children 6 to 11 at school', census.schooling_6_11 + '%', ''], ['Homes with running water', census.running_water + '%', ''],
    ['Homes on the sewer', census.public_sewer + '%', ''], ['Households renting', census.tenant + '%', `${census.owner}% own`]];
  $('#facts').innerHTML = f.map(([a, b, c]) => `<div><dt>${a}</dt><dd><b>${b}</b>${c ? ` <span>${c}</span>` : ''}</dd></div>`).join('');
}

function setMetric(k) {
  state.metric = k;
  const m = METRICS[k], maxPop = METRICS.pop.max();
  $$('#metricSeg button').forEach(b => b.setAttribute('aria-checked', b.dataset.m === k));
  const hPop = c => Math.pow(c.pop / maxPop, 0.7) * 320;
  let stops;
  if (m.far) { world.paintGrid(c => farRamp(c[k]), hPop); stops = [0, 400, 800, 1300, 2200].map(v => toHex(farRamp(v))); }
  else { const mx = m.max(); world.paintGrid(c => m.color(m.scale(m.v(c)) / m.scale(mx)), hPop); stops = [0, .25, .5, .75, 1].map(v => toHex(m.color(v))); }
  $('#gridLegend').innerHTML = `<i style="background:linear-gradient(90deg,${stops.join(',')})"></i><span>${m.far ? 'next door' : m.lo}</span><span>${m.unit}</span><span>${m.far ? '2 km+' : m.hi(m.max())}</span>`;
  $('#gridNote').textContent = m.far ? 'Colour is the straight-line distance to the nearest mapped facility; height is the number of residents. Tall and red is where many people live far away.' : m.note;
  $('#gridSrc').innerHTML = srcTag(m.src);
  if (state.sel?.type === 'cell') inspect(state.sel);
}

// ---------------------------------------------------------------------------- layers, views
const LAYERS = [['buildings', 'Buildings'], ['roads', 'Streets'], ['traffic', 'Traffic, simulated'], ['wind', 'Wind'], ['readings', 'Readings'],
  ['community', 'Community grid'], ['places', 'Named places'], ['labels', 'Names']];
function setLayer(name, on) {
  world.setLayer(name, on);
  const cb = $(`#layers input[data-l="${name}"]`); if (cb) cb.checked = on;
  if (name === 'traffic' || name === 'roads') world.paintTraffic(traffic);
}
function buildControls() {
  const box = $('#layers');
  for (const [k, n] of LAYERS) {
    const l = el('label', {}, `<input type="checkbox" data-l="${k}" ${world.layers[k] ? 'checked' : ''}><span class="sw" aria-hidden="true"></span><span>${n}</span>`);
    l.firstChild.addEventListener('change', e => setLayer(k, e.target.checked));
    box.append(l);
  }
  const vs = $('#views');
  for (const [k, v] of Object.entries(VIEWS)) {
    const b = el('button', { type: 'button', class: 'chipbtn' }, v.name);
    b.addEventListener('click', () => { stopTour(); world.flyTo(k); });
    vs.append(b);
  }
  $('#exag').addEventListener('input', e => { world.setExag(+e.target.value); $('#exagOut').textContent = '×' + (+e.target.value).toFixed(2).replace(/\.?0+$/, ''); });
  $('#tourBtn').addEventListener('click', () => (state.tour ? stopTour() : startTour()));
  $('#leftToggle').addEventListener('click', e => { const open = document.body.classList.toggle('left-open'); e.currentTarget.setAttribute('aria-expanded', open); });
}

const TOUR = [['city', 'traffic'], ['centre', 'traffic'], ['bay', 'weather'], ['airport', 'air'], ['atlantic', 'weather'], ['peninsula', 'community']];
let tourI = 0, tourTimer = 0;
function startTour() {
  state.tour = true; $('#tourBtn').setAttribute('aria-pressed', 'true'); $('#tourBtn').textContent = 'Stop the tour';
  world.controls.autoRotate = !REDUCED; world.controls.autoRotateSpeed = 0.35;
  const step = () => { const [v, tab] = TOUR[tourI++ % TOUR.length]; world.flyTo(v, 4200); setTab(tab); tourTimer = setTimeout(step, 11000); };
  step();
}
function stopTour() {
  if (!state.tour) return;
  state.tour = false; clearTimeout(tourTimer); world.controls.autoRotate = false;
  $('#tourBtn').setAttribute('aria-pressed', 'false'); $('#tourBtn').textContent = 'Play the tour';
}

// ---------------------------------------------------------------------------- readings (pins)
const pins = [];
function buildPins() {
  const m = scene.meta, xy = (lon, lat) => [(lon - m.origin.lon) * m.m_per_deg.lon, (lat - m.origin.lat) * m.m_per_deg.lat];
  const add = (id, name, x, y, kind, h, src, text, tab) => { const node = world.addPin(id, x, y, kind, h); pins.push({ id, name, x, y, kind, node, src, text, tab }); };
  add('weather', 'Weather', 250, -700, 'model', 240, 'weather', t => `${n0(reading('weather', 'temperature_2m', t, state.live))}° · ${compass(reading('weather', 'wind_direction_10m', t, state.live))} ${n0(reading('weather', 'wind_speed_10m', t, state.live))} km/h`, 'weather');
  add('air', 'Air quality', 1500, -1700, 'model', 200, 'air', t => { const v = reading('air', 'european_aqi', t, state.live); return v == null ? '–' : `${eaqiBand(v).word} · PM10 ${n0(reading('air', 'pm10', t, state.live))}`; }, 'air');
  add('ocean', 'Atlantic', ...xy(-15.985, 23.705), 'sea', 200, 'sea', t => `Waves ${n1(reading('ocean', 'wave_height', t, state.live))} m · ${n0(reading('ocean', 'sea_surface_temperature', t, state.live))}°`, 'weather');
  add('bay', 'Dakhla Bay', ...xy(-15.905, 23.698), 'sea', 200, 'sea', t => { const v = reading('bay', 'sea_level_height_msl', t, state.live); return v == null ? '–' : `Sea level ${v >= 0 ? '+' : '−'}${n1(Math.abs(v))} m`; }, 'weather');
  // Virtual traffic counters on the main streets that exist under these names.
  const names = scene.roads.names, want = ['Route du Port', 'Boulevard Al Walaa', 'Boulevard Mohammed V'];
  for (const w of want) {
    const ni = names.findIndex(n => n.startsWith(w)); if (ni < 0) continue;
    const es = traffic.edges.filter(E => E.name === ni); if (!es.length) continue;
    const mid = es[es.length >> 1], k = (mid.p.length >> 2) << 1;
    const c = traffic.addCounter('c-' + ni, w, mid.p[k], mid.p[k + 1]);
    add(c.id, w, c.x, c.y, 'sim', 120, 'traffic', () => `${n0(Math.round(traffic.counterRate(c) / 10) * 10)} veh/h`, 'traffic');
    pins[pins.length - 1].counter = c;
  }
  if (traffic.gate >= 0) {
    const c = traffic.addCounter('c-gate', 'N1, north gate', traffic.nodeX[traffic.gate], traffic.nodeY[traffic.gate] - 900);
    add(c.id, 'N1, road north', c.x, c.y, 'sim', 120, 'traffic', () => `${n0(Math.round(traffic.counterRate(c) / 10) * 10)} veh/h`, 'traffic');
    pins[pins.length - 1].counter = c;
  }
  for (const s of live.custom) {
    const [x, y] = xy(s.lon, s.lat);
    add('own-' + s.id, s.name, x, y, 'own', 160, 'own', () => (s.ok ? `${n1(s.value)} ${s.unit || ''}` : 'no answer'), null);
    pins[pins.length - 1].own = s;
  }
  for (const p of pins) p.node.addEventListener('click', e => { e.stopPropagation(); select({ type: 'reading', pin: p }); if (p.tab) setTab(p.tab, true); });
}
function refreshPins(t) {
  for (const p of pins) { const h = `<b>${esc(p.name)}</b><span>${esc(p.text(t))}</span>`; if (p.html !== h) { p.html = h; p.node.innerHTML = h; } }
}

// ---------------------------------------------------------------------------- inspector
function select(sel) {
  state.sel = sel;
  world.highlight(sel && sel.type !== 'reading' && sel.type !== 'ground' ? sel : null);
  inspect(sel);
  document.body.classList.toggle('has-sel', !!sel);
}
const row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
const lonlat = (x, y) => { const m = scene.meta; const lat = m.origin.lat + y / m.m_per_deg.lat, lon = m.origin.lon + x / m.m_per_deg.lon; return `${lat.toFixed(4)}° N, ${(-lon).toFixed(4)}° W`; };
const BUSE = { home: 'Housing or mixed use', commerce: 'Hotel or shop', industry: 'Industry', civic: 'School or public building', worship: 'Place of worship', light: 'Light structure' };
function inspect(sel) {
  const box = $('#inspBody');
  if (!sel) { box._html = null; box.innerHTML = '<p class="hint">Click a building, street, grid cell or reading in the scene.</p>'; return; }
  const m = scene.meta; let h = '';
  if (sel.type === 'building') {
    const b = sel.item, p = b.p; let area = 0, cx = 0, cy = 0; const n = p.length / 2;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += p[2 * i] * p[2 * j + 1] - p[2 * j] * p[2 * i + 1]; cx += p[2 * i]; cy += p[2 * i + 1]; }
    const how = ['recorded height', 'from the recorded floor count', 'assumed, no height recorded'][b.f];
    h = `<h3>${esc(b.n || 'Building')}</h3><dl class="kv">${row('Use', b.c ? esc(b.c.replace(/_/g, ' ')) + ' (mapped)' : BUSE[scene.buildings.styles[b.t]] + ', not specified')}
      ${row('Height', `${n1(b.h)} m <span>${how}</span>`)}${row('Footprint', `${n0(Math.abs(area) / 2)} m²`)}
      ${row('Outline', b.s ? 'detected from imagery (Microsoft)' : 'drawn by OpenStreetMap mappers')}${row('Position', lonlat(cx / n, cy / n))}</dl>${srcTag('geometry')} ${srcTag('heights')}`;
  } else if (sel.type === 'street') {
    const e = sel.item, R = scene.roads, cls = R.classes[e.c], name = e.n >= 0 ? R.names[e.n] : null;
    const same = name ? R.edges.filter(x => x.n === e.n) : [e], len = same.reduce((s, x) => s + x.l, 0);
    const T = same.map(x => traffic.byIdx.get(R.edges.indexOf(x))).filter(i => i != null).map(i => traffic.edges[i]);
    const veh = T.reduce((s, E) => s + E.count, 0);
    h = `<h3>${esc(name || 'Unnamed ' + cls.replace('_', ' ') + ' street')}</h3><dl class="kv">${row('Class', cls.replace('_', ' '))}${row('Length', len > 950 ? n1(len / 1000) + ' km' : n0(len) + ' m')}
      ${row('Speed used', e.d ? `${e.s} km/h` : 'not open to vehicles')}${e.d ? row('Vehicles on it now', `${veh} <span>simulated</span>`) : ''}</dl>${srcTag('geometry')}${e.d ? ' ' + srcTag('traffic') : ''}`;
  } else if (sel.type === 'cell') {
    const c = sel.item, g = m.grid_m, d = v => (v > 950 ? n1(v / 1000) + ' km' : n0(Math.round(v / 10) * 10) + ' m');
    h = `<h3>Cell of ${g} m</h3><dl class="kv">${row('Residents', `about ${n0(Math.round(c.pop / 10) * 10)} <span>estimated</span>`)}${row('Built-up', c.bu + '%')}${row('Buildings', `${c.nb}, mean height ${n1(c.h)} m`)}
      ${row('Nearest school', d(c.d_school))}${row('Nearest health care', d(c.d_health))}${row('Nearest green space', d(c.d_green))}${row('Nearest mosque', d(c.d_worship))}
      ${row('Position', lonlat(c.x + g / 2, c.y + g / 2))}</dl>${srcTag('popgrid')} ${srcTag('access')}`;
  } else if (sel.type === 'facility' || sel.type === 'place') {
    const f = sel.item, kind = { school: 'School', health: 'Health care', green: 'Park or garden', worship: 'Mosque' }[f.kind] || (f.c || 'place').replace(/_/g, ' ');
    h = `<h3>${esc(f.n || kind)}</h3><dl class="kv">${row('Kind', kind)}${f.q ? row('Map confidence', n0(f.q * 100) + '%') : ''}${row('Position', lonlat(f.x, f.y))}</dl>${srcTag('geometry')}`;
  } else if (sel.type === 'reading') {
    const p = sel.pin, t = state.t;
    let rows = '';
    if (p.id === 'weather') rows = row('Air temperature', n1(reading('weather', 'temperature_2m', t, state.live)) + ' °C') + row('Wind', `${compass(reading('weather', 'wind_direction_10m', t, state.live))}, ${n0(reading('weather', 'wind_speed_10m', t, state.live))} km/h`) + row('Humidity', n0(reading('weather', 'relative_humidity_2m', t, state.live)) + '%');
    else if (p.id === 'air') rows = ['pm10', 'pm2_5', 'dust', 'nitrogen_dioxide', 'ozone'].map(k => row(POLL[k]?.name || 'Desert dust, all sizes', n0(reading('air', k, t, state.live)) + ' µg/m³')).join('');
    else if (p.id === 'ocean') rows = row('Wave height', n1(reading('ocean', 'wave_height', t, state.live)) + ' m') + row('Wave period', n0(reading('ocean', 'wave_period', t, state.live)) + ' s') + row('From', compass(reading('ocean', 'wave_direction', t, state.live))) + row('Sea surface', n1(reading('ocean', 'sea_surface_temperature', t, state.live)) + ' °C');
    else if (p.id === 'bay') rows = row('Sea level', n1(reading('bay', 'sea_level_height_msl', t, state.live)) + ' m above mean') + row('Wave height', n1(reading('bay', 'wave_height', t, state.live)) + ' m');
    else if (p.counter) rows = row('Flow', `${n0(Math.round(traffic.counterRate(p.counter) / 10) * 10)} vehicles an hour`) + row('Measured over', 'the last 5 simulated minutes');
    else if (p.own) rows = row('Value', p.own.ok ? `${n1(p.own.value)} ${esc(p.own.unit || '')}` : 'no answer') + row('Feed', esc(p.own.source || p.own.url));
    h = `<h3>${esc(p.name)}</h3><dl class="kv">${rows}${row('Position', lonlat(p.x, p.y))}</dl>${srcTag(p.src)}`;
  } else if (sel.type === 'ground') {
    h = `<h3>Open ground or water</h3><dl class="kv">${row('Position', lonlat(sel.x, sel.y))}</dl>`;
  }
  if (box._html === h) return;                 // unchanged: leave the DOM (and keyboard focus) alone
  box._html = h;
  box.innerHTML = h + '<button type="button" class="link" id="clearSel">Clear selection</button>';
  $('#clearSel').addEventListener('click', () => select(null));
}

// ---------------------------------------------------------------------------- air helpers
const POLL = {
  pm10: { name: 'PM10, coarse particles', who: 45 }, pm2_5: { name: 'PM2.5, fine particles', who: 15 },
  nitrogen_dioxide: { name: 'Nitrogen dioxide', who: 25 }, ozone: { name: 'Ozone', who: 100, whoNote: '8-hour' },
  sulphur_dioxide: { name: 'Sulphur dioxide', who: 40 },
};

// ---------------------------------------------------------------------------- periodic UI refresh
let lastSlow = 0, lastChart = 0, lastPaint = 0;
function refreshUI(now) {
  const t = state.t, L = state.live;
  $('#cTime').textContent = timeStr(t); $('#cDate').textContent = dateStr(t);
  const sTxt = $('#statusTxt'), pill = $('#statusBtn');
  if (live.mode === 'offline') { sTxt.textContent = 'Live feeds unreachable'; pill.dataset.s = 'off'; }
  else if (!L) { sTxt.textContent = 'Viewing ' + shortStr(t) + ' · back to now'; pill.dataset.s = 'scrub'; }
  else if (live.mode === 'snapshot') { sTxt.textContent = 'Snapshot of ' + stampStr(live.fetchedAt); pill.dataset.s = 'snap'; }
  else { sTxt.textContent = 'Live · read ' + timeStr(live.fetchedAt); pill.dataset.s = 'live'; }

  // tabs' headline figures
  const S = traffic.stats, aqi = reading('air', 'european_aqi', t, L), band = aqi == null ? null : eaqiBand(aqi);
  $('#tv-traffic').textContent = n0(S.moving); $('#tu-traffic').textContent = 'vehicles';
  $('#tv-air').textContent = aqi == null ? '–' : n0(aqi); $('#tu-air').textContent = band ? band.word : '';
  $('#tv-air').style.color = band ? band.color : '';
  const wind = reading('weather', 'wind_speed_10m', t, L), wdir = reading('weather', 'wind_direction_10m', t, L);
  $('#tv-weather').textContent = `${n0(reading('weather', 'temperature_2m', t, L))}°`; $('#tu-weather').textContent = wind == null ? '' : `${compass(wdir)} ${n0(wind)} km/h`;
  $('#tv-community').textContent = n0(census.population_legal); $('#tu-community').textContent = 'residents';
  refreshPins(t);
  if (state.sel?.type === 'reading' || state.sel?.type === 'street') inspect(state.sel);

  const [d0, d1] = domain();
  const tab = state.tab;
  if (tab === 'traffic') {
    $('#trN').textContent = n0(S.moving);
    const { hour, weekday } = localClock(t), share = profileAt(hour, weekday);
    $('#trSub').textContent = `${n0(share * 100)}% of the weekday peak of ${n0(traffic.demand.peakVehicles)}. About ${n0(Math.round(traffic.demand.tripsPerDay / 1000) * 1000)} vehicle trips a day.`;
    $('#trSpeed').textContent = S.moving ? n0(S.meanKmh) : '–';
    $('#trDelay').textContent = S.moving ? n0(clamp(S.meanKmh / S.freeKmh) * 100) + '%' : '–';
    const cor = traffic.corridors(scene.roads.names), mx = Math.max(1, ...cor.map(c => c.vehicles));
    $('#trCorr').innerHTML = cor.length ? cor.map(c => `<li><span title="${esc(c.name)}">${esc(brief(c.name))}</span><i style="--w:${c.vehicles / mx * 100}%"></i><b>${c.vehicles}</b></li>`).join('') : '<li class="hint">Almost nobody on the named streets at this hour.</li>';
    $('#trCount').innerHTML = pins.filter(p => p.counter).map(p => `<li><span>${esc(p.name)}</span><b>${n0(Math.round(traffic.counterRate(p.counter) / 10) * 10)}</b><em>veh/h</em></li>`).join('');
  } else if (tab === 'air') {
    $('#aqWord').textContent = band ? band.word : 'No data'; $('#aqWord').style.color = band ? band.color : '';
    $('#aqChip').textContent = aqi == null ? '' : 'European index ' + n0(aqi);
    const vals = Object.fromEntries(Object.keys(POLL).map(k => [k, reading('air', k, t, L)]));
    const dust = reading('air', 'dust', t, L);
    const worst = Object.entries(vals).filter(e => e[1] != null).sort((a, b) => b[1] / POLL[b[0]].who - a[1] / POLL[a[0]].who)[0];
    $('#aqSub').textContent = worst ? (worst[1] > POLL[worst[0]].who ? `${POLL[worst[0]].name.split(',')[0]} is ${n1(worst[1] / POLL[worst[0]].who)} times the WHO daily guideline.` : 'Every pollutant is under its WHO daily guideline.') : '';
    $('#aqScale').innerHTML = EAQI.map(b => `<i style="background:${b.color}" class="${band === b ? 'on' : ''}"><span>${b.word}</span></i>`).join('');
    $('#aqPoll').innerHTML = Object.entries(POLL).map(([k, p]) => { const v = vals[k], r = v == null ? 0 : v / p.who;
      return `<li><span>${p.name}</span><div class="meter ${r > 1 ? 'over' : ''}"><i style="--w:${clamp(r / 2) * 100}%"></i><u></u></div><b>${v != null && v < 10 ? n1(v) : n0(v)}</b><em>of ${p.who}${p.whoNote ? ' (' + p.whoNote + ')' : ''}</em></li>`; }).join('');
    $('#aqNote').textContent = dust == null ? '' : dust > 50 ? `The model puts about ${n0(dust)} µg/m³ of desert dust in the air, counting every particle size: a dust episode, not local traffic or industry.` : `Little desert dust in the air, about ${n0(dust)} µg/m³.`;
  } else if (tab === 'weather') {
    $('#wxWind').textContent = n0(wind);
    $('#wxWindSub').textContent = wind == null ? '' : `${beaufort(wind)} from the ${compass(wdir)}`;
    $('#roseArrow').setAttribute('transform', `rotate(${(wdir ?? 0) + 180} 60 60)`);
    $('#roseT').textContent = wind == null ? 'Wind direction' : `Wind from the ${compass(wdir)}, blowing towards the ${compass((wdir + 180) % 360)}`;
    $('#wxTemp').textContent = n1(reading('weather', 'temperature_2m', t, L)) + '°';
    $('#wxHum').textContent = n0(reading('weather', 'relative_humidity_2m', t, L)) + '%';
    $('#wxCloud').textContent = n0(reading('weather', 'cloud_cover', t, L)) + '%';
    $('#wxGust').textContent = n0(reading('weather', 'wind_gusts_10m', t, L));
    $('#wxUv').textContent = n1(at('weather', 'uv_index', t));
    $('#wxPres').textContent = n0(reading('weather', 'pressure_msl', t, L));
    $('#seaWave').textContent = n1(reading('ocean', 'wave_height', t, L)) + ' m';
    $('#seaPer').textContent = n0(reading('ocean', 'wave_period', t, L)) + ' s';
    $('#seaTemp').textContent = n1(reading('ocean', 'sea_surface_temperature', t, L)) + '°';
    const bayW = reading('bay', 'wave_height', t, L);
    $('#seaNote').textContent = `Swell from the ${compass(reading('ocean', 'wave_direction', t, L))} on the Atlantic side${bayW == null ? '' : `; ${n1(bayW)} m in the bay`}.`;
    const sp = sunPosition(t), ev = sunEvents(t - 14 * HOUR, t + 14 * HOUR);
    const rise = ev.filter(e => e.rise).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0], set = ev.filter(e => !e.rise).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
    $('#sunLine').innerHTML = `${sp.altitude > 0 ? `Sun <b>${n0(sp.altitude / rad)}°</b> above the horizon, to the ${compass(sp.azimuth / rad)}` : `Sun <b>${n0(-sp.altitude / rad)}°</b> below the horizon`}. Sunrise <b>${rise ? timeStr(rise.t) : '–'}</b>, sunset <b>${set ? timeStr(set.t) : '–'}</b>.`;
  }

  // charts and timeline: a little less often
  if (now - lastChart > 900 || !lastChart) {
    lastChart = now;
    const base = { t0: d0, t1: d1, cursor: t, now: refNow() };
    if (tab === 'traffic') {
      const pts = []; for (let x = d0; x <= d1; x += HOUR / 4) { const c = localClock(x); pts.push({ t: x, v: profileAt(c.hour, c.weekday) * traffic.demand.peakVehicles }); }
      drawChart($('#chTraffic'), { ...base, series: [{ pts, color: '#eaa63f', fill: true }], min: 0 });
    } else if (tab === 'air') {
      drawChart($('#chAir'), { ...base, min: 0, series: [{ pts: series('air', 'pm10', d0, d1), color: '#eaa63f', fill: true },
        { pts: series('air', 'dust', d0, d1), color: '#f3ecdc', dash: [3, 3] }], rule: { v: 45, label: 'WHO 45' } });
    } else if (tab === 'weather') {
      drawChart($('#chWind'), { ...base, min: 0, series: [{ pts: series('weather', 'wind_speed_10m', d0, d1), color: '#7fc4ea', fill: true },
        { pts: series('weather', 'wind_gusts_10m', d0, d1), color: '#f3ecdc', dash: [3, 3] }] });
      drawChart($('#chTide'), { ...base, series: [{ pts: series('bay', 'sea_level_height_msl', d0, d1), color: '#3fd0bb', fill: true }], zero: true });
    }
    const tl = tab === 'traffic' ? null : tab === 'air' ? series('air', 'pm10', d0, d1) : tab === 'weather' ? series('weather', 'wind_speed_10m', d0, d1) : null;
    drawTimeline($('#tlCanvas'), { t0: d0, t1: d1, now: refNow(), overlay: tl, trafficProfile: tab === 'traffic' ? x => { const c = localClock(x); return profileAt(c.hour, c.weekday); } : null });
  }
  // playhead
  const k = clamp((t - d0) / (d1 - d0));
  $('#tlHead').style.left = (k * 100) + '%';
  $('#tlLabel').textContent = L ? 'now' : shortStr(t);
  const rng = $('#tlRange'); if (document.activeElement !== rng || state.playing) rng.value = Math.round(k * 2880);
  rng.setAttribute('aria-valuetext', shortStr(t));
}

// ---------------------------------------------------------------------------- sources dialog
function openSources(key) {
  const list = $('#sourcesList'), m = scene.meta;
  list.innerHTML = Object.entries(SOURCES).map(([k, s]) => `<article id="src-${k}" class="${k === key ? 'hit' : ''}">
    <header><span class="tag"><i class="k k-${s.kind}"></i>${KIND[s.kind]}</span><h3>${s.title}</h3><span class="when">${esc(s.when(m))}</span></header>
    <p>${esc(s.body(m))}</p><p class="lic">${esc(s.licence)}${link(s) ? ` · <a href="${link(s)}" target="_blank" rel="noopener">${link(s).replace(/^https?:\/\//, '').replace(/\/$/, '')}</a>` : ''}</p></article>`).join('');
  const dlg = $('#sourcesDlg'); if (!dlg.open) dlg.showModal();
  if (key) $('#src-' + key).scrollIntoView({ block: 'center' });
}

// ---------------------------------------------------------------------------- timeline controls
function goLive() { state.live = true; state.playing = false; state.t = refNow(); syncPlay(); warm(); }
function syncPlay() { $('#playBtn').setAttribute('aria-pressed', state.playing); $('#playBtn').setAttribute('aria-label', state.playing ? 'Pause' : 'Play 48 hours'); document.body.classList.toggle('playing', state.playing); }
function warm() { const c = localClock(state.t); for (let i = 0; i < 260; i++) traffic.step(1.5, c.hour, c.weekday); world.paintTraffic(traffic); }
function bindTimeline() {
  const rng = $('#tlRange');
  rng.addEventListener('input', () => { const [d0, d1] = domain(); state.t = d0 + (rng.value / 2880) * (d1 - d0); state.live = false; state.playing = false; syncPlay(); lastSlow = 0; });
  rng.addEventListener('change', warm);
  $('#playBtn').addEventListener('click', () => {
    state.playing = !state.playing;
    if (state.playing) { state.live = false; const [d0, d1] = domain(); if (state.t > d1 - HOUR) state.t = d0; }
    syncPlay();
  });
  $('#nowBtn').addEventListener('click', goLive);
  $('#statusBtn').addEventListener('click', () => { if (!state.live) goLive(); else openSources('weather'); });
  $('#sourcesBtn').addEventListener('click', () => openSources());
  $('#aboutBtn').addEventListener('click', () => $('#aboutDlg').showModal());
  for (const d of $$('dialog')) d.addEventListener('click', e => { if (e.target === d) d.close(); });
}

// ---------------------------------------------------------------------------- start
function toast(msg, ms = 5000) { const tEl = $('#toast'); tEl.textContent = msg; tEl.classList.add('on'); setTimeout(() => tEl.classList.remove('on'), ms); }

async function start() {
  const msg = $('#loadmsg');
  try {
    [scene, census] = await Promise.all([fetch('data/scene.json').then(r => r.json()), fetch('data/census.json').then(r => r.json())]);
  } catch (e) { msg.textContent = 'The city data did not load. Serve this folder over http and reload.'; return; }
  msg.textContent = 'Reading the weather, the air and the sea';
  await Promise.all([refresh(), loadCustomSensors()]);
  msg.textContent = 'Putting traffic on the streets';
  try { world = new World($('#stage'), $('#labels'), scene); }
  catch (e) { console.error(e); msg.textContent = 'This browser could not start WebGL, which the 3D view needs.'; return; }
  world.pad = { left: 260, right: 400, bottom: 90 }; world.resize();
  traffic = new Traffic(scene, census);
  window.twin = { world, traffic, state, live, scene };

  state.t = refNow();
  if (params.get('t')) {                      // ?t=HH:MM shows that local time today
    const [hh, mm] = params.get('t').split(':').map(Number), c = localClock(state.t);
    state.t += ((hh + (mm || 0) / 60) - c.hour) * HOUR; state.live = false;
  }
  buildPanels(); buildControls(); buildPins(); bindTimeline();
  setMetric('pop'); setTab(TABS.some(t => t.id === state.tab) ? state.tab : 'traffic');
  for (const l of (params.get('layers') || '').split(',').filter(Boolean)) setLayer(l.replace('-', ''), !l.startsWith('-'));
  warm();
  world.setEnv(envAt(state.t));
  $('#aboutMeta').textContent = `Geometry: Overture Maps ${scene.meta.overture_release}, built ${scene.meta.generated.slice(0, 10)}. ${n0(scene.meta.counts.buildings)} buildings, ${n0(scene.meta.counts.drivable_km)} km of streets open to vehicles.`;

  // picking: a click that is not the end of a drag
  let down = null;
  const cv = world.renderer.domElement;
  cv.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY }; stopTour(); });
  cv.addEventListener('pointerup', e => { if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) select(world.pick(e.clientX, e.clientY)); down = null; });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !$('dialog[open]')) select(null); });

  document.body.classList.add('ready');
  $('#loading').classList.add('gone');
  const view = params.get('view');
  if (view && VIEWS[view]) world.setView(view); else world.flyTo('city', REDUCED ? 0 : 5200);
  if (live.mode === 'snapshot' && !params.has('snapshot')) toast('Live feeds did not answer. Showing the saved snapshot of ' + stampStr(live.fetchedAt) + '.', 8000);
  if (live.mode === 'offline') toast('Weather, air and sea feeds are unreachable. The city, the census figures and the traffic model still work.', 9000);
  setInterval(async () => { const ok = await refresh(); if (ok) lastChart = 0; }, 10 * 60 * 1000);

  let last = performance.now(), slow = 0, slowSince = 0;
  const frame = now => {
    const raw = (now - last) / 1000, dt = Math.min(0.1, raw); last = now;
    // Slow device: after two seconds of frames longer than 45 ms, drop one notch of rendering quality.
    slow += (raw - slow) * 0.05;
    if (slow > 0.045 && document.visibilityState === 'visible') { if (!slowSince) slowSince = now; else if (now - slowSince > 2000) { world.degrade(); slowSince = 0; slow = 0.03; } } else slowSince = 0;
    const [d0, d1] = domain();
    if (state.playing) { state.t += dt * PLAY_RATE * 1000; if (state.t > d1) state.t = d0; }
    else if (state.live) state.t = refNow();
    world.setEnv(envAt(state.t));
    const c = localClock(state.t);
    traffic.step(dt * (state.playing ? 8 : 1), c.hour, c.weekday);
    world.updateVehicles(traffic);
    if (now - lastPaint > 500) { lastPaint = now; world.paintTraffic(traffic); }
    if (now - lastSlow > (state.playing ? 120 : 500)) { lastSlow = now; refreshUI(now); }
    world.render(dt);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

start();
