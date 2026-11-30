// Live feeds: weather, air quality and sea state from Open-Meteo, read by the browser at view time.
// When a request fails the twin falls back to data/snapshot.json (written by pipeline/03_snapshot.py)
// and says so. Custom sensors listed in data/sensors.json are read the same way.

import { LAT, LON, HOUR, clamp, lerp } from './geo.js';

const OCEAN = { lat: 23.705, lon: -16.03 };   // open Atlantic, 8 km west of the city
const BAY = { lat: 23.700, lon: -15.885 };    // Dakhla Bay, east of the city

const Q = 'past_days=1&forecast_days=3&timeformat=unixtime&timezone=GMT';
export const FEEDS = {
  weather: {
    url: `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}` +
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m' +
      '&hourly=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,cloud_cover,pressure_msl,visibility,wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index' +
      `&wind_speed_unit=kmh&${Q}`,
  },
  air: {
    url: `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${LAT}&longitude=${LON}` +
      '&current=european_aqi,pm10,pm2_5,nitrogen_dioxide,ozone,sulphur_dioxide,dust,aerosol_optical_depth' +
      '&hourly=european_aqi,pm10,pm2_5,nitrogen_dioxide,ozone,sulphur_dioxide,dust,aerosol_optical_depth' +
      `&${Q}`,
  },
  ocean: {
    url: `https://marine-api.open-meteo.com/v1/marine?latitude=${OCEAN.lat}&longitude=${OCEAN.lon}` +
      '&current=wave_height,wave_direction,wave_period,sea_surface_temperature,sea_level_height_msl' +
      '&hourly=wave_height,wave_direction,wave_period,sea_surface_temperature,sea_level_height_msl' +
      `&${Q}`,
  },
  bay: {
    url: `https://marine-api.open-meteo.com/v1/marine?latitude=${BAY.lat}&longitude=${BAY.lon}` +
      `&current=wave_height,sea_level_height_msl&hourly=wave_height,sea_level_height_msl&${Q}`,
  },
};
export const POINTS = { OCEAN, BAY };

const CIRCULAR = new Set(['wind_direction_10m', 'wave_direction']);

export const live = {
  mode: 'loading',        // 'live' | 'snapshot' | 'offline'
  fetchedAt: null,        // ms: when the data in use was read
  feeds: {},              // name -> { t: Float64Array (ms), h: {var: array}, current: {...}, units, grid: {lat, lon} }
  custom: [],             // readings from data/sensors.json
  failed: [],
};

function parse(json) {
  const t = Float64Array.from(json.hourly.time, s => s * 1000);
  const h = {};
  for (const [k, v] of Object.entries(json.hourly)) if (k !== 'time') h[k] = v;
  const current = json.current ? { ...json.current, time: json.current.time * 1000 } : null;
  return { t, h, current, units: json.hourly_units || {}, grid: { lat: json.latitude, lon: json.longitude, elevation: json.elevation } };
}

async function getJSON(url, ms = 9000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(timer); }
}

/** Read every feed. Returns true when at least the weather came from the network. */
export async function refresh() {
  const names = Object.keys(FEEDS);
  // ?snapshot shows the saved snapshot without calling the feeds (for demos without a network, and for tests)
  const skip = new URLSearchParams(location.search).has('snapshot');
  const res = await Promise.allSettled(names.map(n => (skip ? Promise.reject(new Error('snapshot requested')) : getJSON(FEEDS[n].url))));
  const got = {};
  live.failed = [];
  res.forEach((r, i) => { if (r.status === 'fulfilled' && r.value.hourly) got[names[i]] = parse(r.value); else live.failed.push(names[i]); });
  if (got.weather && got.air) {
    Object.assign(live.feeds, got);
    live.mode = 'live';
    live.fetchedAt = Date.now();
    return true;
  }
  if (live.mode === 'live') return false;             // keep the last good live data on screen
  try {
    const snap = await getJSON('data/snapshot.json', 6000);
    for (const n of names) if (snap.feeds[n]) live.feeds[n] = parse(snap.feeds[n]);
    live.mode = 'snapshot';
    live.fetchedAt = Date.parse(snap.fetched);
  } catch { live.mode = 'offline'; }
  return false;
}

/** Sensors you host yourself: { id, name, lon, lat, unit, url, path, source, kind }. */
export async function loadCustomSensors() {
  try {
    const cfg = await getJSON('data/sensors.json', 5000);
    const list = (cfg.sensors || []).filter(s => s.url && s.name);
    const out = await Promise.all(list.map(async s => {
      try {
        const j = await getJSON(s.url, 7000);
        const value = (s.path || '').split('.').filter(Boolean).reduce((o, k) => (o == null ? o : o[k]), j);
        return { ...s, value: typeof value === 'number' ? value : Number(value), ok: Number.isFinite(Number(value)), readAt: Date.now() };
      } catch { return { ...s, ok: false }; }
    }));
    live.custom = out;
  } catch { live.custom = []; }
  return live.custom;
}

/** Value of one variable at time t (ms), linear between the hourly steps. */
export function at(feed, key, t) {
  const f = live.feeds[feed];
  if (!f || !f.h[key]) return null;
  const a = f.h[key], x = (t - f.t[0]) / HOUR;
  const i = clamp(Math.floor(x), 0, a.length - 2), k = clamp(x - i);
  const v0 = a[i], v1 = a[i + 1];
  if (v0 == null) return v1 ?? null;
  if (v1 == null) return v0;
  if (CIRCULAR.has(key)) { const d = ((v1 - v0 + 540) % 360) - 180; return (v0 + d * k + 360) % 360; }
  return lerp(v0, v1, k);
}

/** The reading to show: the feed's own "current" block when the twin is live, otherwise the hourly series. */
export function reading(feed, key, t, isLive) {
  const f = live.feeds[feed];
  if (!f) return null;
  if (isLive && live.mode === 'live' && f.current && f.current[key] != null) return f.current[key];
  return at(feed, key, t);
}

/** Hourly series clipped to [from, to] as [{t, v}]. */
export function series(feed, key, from, to) {
  const f = live.feeds[feed];
  if (!f || !f.h[key]) return [];
  const out = [];
  for (let i = 0; i < f.t.length; i++) if (f.t[i] >= from - HOUR && f.t[i] <= to + HOUR && f.h[key][i] != null) out.push({ t: f.t[i], v: f.h[key][i] });
  return out;
}

/** Time span covered by the weather feed. */
export function coverage() {
  const f = live.feeds.weather;
  return f ? [f.t[0], f.t[f.t.length - 1]] : null;
}
