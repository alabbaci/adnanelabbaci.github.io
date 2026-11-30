// Small shared helpers: maths, local time, the sun, colour ramps.

export const TZ = 'Africa/El_Aaiun';
export const LAT = 23.705, LON = -15.945;
export const HOUR = 36e5, DAY = 864e5;
export const rad = Math.PI / 180;

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, k) => a + (b - a) * k;
export const smooth = (v, a, b) => { const k = clamp((v - a) / (b - a)); return k * k * (3 - 2 * k); };
export const el = (tag, attrs = {}, html) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') n.className = v; else n.setAttribute(k, v === true ? '' : v);
  }
  if (html != null) n.innerHTML = html;
  return n;
};
export const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- local time ----------
const fTime = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fDate = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
const fShort = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fStamp = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fParts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', minute: 'numeric', weekday: 'short', hourCycle: 'h23' });
export const timeStr = t => fTime.format(t);
export const dateStr = t => fDate.format(t);
export const shortStr = t => fShort.format(t);
export const stampStr = t => fStamp.format(t);
/** Local hour of day as a decimal (13.5 = 13:30) and the weekday. */
export function localClock(t) {
  const p = Object.fromEntries(fParts.formatToParts(t).map(x => [x.type, x.value]));
  return { hour: (+p.hour % 24) + +p.minute / 60, weekday: p.weekday };
}

// ---------- numbers ----------
const nf0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const n0 = v => (v == null || Number.isNaN(v) ? '–' : nf0.format(v));
export const n1 = v => (v == null || Number.isNaN(v) ? '–' : nf1.format(v));
export const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = deg => (deg == null ? '–' : COMPASS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16]);
const BEAUFORT = [[1, 'Calm'], [6, 'Light air'], [12, 'Light breeze'], [20, 'Gentle breeze'], [29, 'Moderate breeze'],
  [39, 'Fresh breeze'], [50, 'Strong breeze'], [62, 'Near gale'], [75, 'Gale'], [89, 'Strong gale'], [1e9, 'Storm']];
export const beaufort = kmh => BEAUFORT.find(b => kmh < b[0])[1];

// ---------- the sun (NOAA solar position, good to a fraction of a degree) ----------
export function sunPosition(t, lat = LAT, lon = LON) {
  const d = t / DAY - 10957.5;                       // days since J2000.0
  const L = (280.460 + 0.9856474 * d) % 360;
  const g = ((357.528 + 0.9856003 * d) % 360) * rad;
  const lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 4e-7 * d) * rad;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const ha = (gmst * 15 + lon) * rad - ra;
  const p = lat * rad;
  const alt = Math.asin(Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(p) - Math.sin(p) * Math.cos(ha));
  return { altitude: alt, azimuth: (az + 2 * Math.PI) % (2 * Math.PI) };  // azimuth clockwise from north
}

/** Sunrise and sunset (ms) within [from, to], found by stepping the altitude. */
export function sunEvents(from, to) {
  const out = [];
  let prev = sunPosition(from).altitude;
  const h0 = -0.833 * rad;
  for (let t = from + 12e4; t <= to; t += 12e4) {
    const a = sunPosition(t).altitude;
    if ((prev - h0) * (a - h0) < 0) out.push({ t: t - 12e4 * (a - h0) / (a - prev), rise: a > prev });
    prev = a;
  }
  return out;
}

// ---------- colour ----------
export const hex = h => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
export const toHex = c => '#' + c.map(v => Math.round(clamp(v) * 255).toString(16).padStart(2, '0')).join('');
/** Piecewise-linear ramp over [0,1] from a list of hex stops. */
export function ramp(stops) {
  const cs = stops.map(hex);
  return k => {
    const x = clamp(k) * (cs.length - 1), i = Math.min(cs.length - 2, Math.floor(x)), f = x - i;
    return [lerp(cs[i][0], cs[i + 1][0], f), lerp(cs[i][1], cs[i + 1][1], f), lerp(cs[i][2], cs[i + 1][2], f)];
  };
}
/** Colour keyed on a value with explicit breakpoints: keys [[x, '#hex'], ...]. */
export function keyed(keys) {
  const xs = keys.map(k => k[0]), cs = keys.map(k => hex(k[1]));
  return v => {
    if (v <= xs[0]) return cs[0];
    for (let i = 1; i < xs.length; i++) if (v <= xs[i]) {
      const f = (v - xs[i - 1]) / (xs[i] - xs[i - 1]);
      return cs[i - 1].map((c, j) => lerp(c, cs[i][j], f));
    }
    return cs[cs.length - 1];
  };
}

// European Air Quality Index bands (EEA): the index value Open-Meteo returns falls in 0-20, 20-40 ...
export const EAQI = [
  { max: 20, word: 'Good', color: '#4fc9b4' }, { max: 40, word: 'Fair', color: '#93cf63' },
  { max: 60, word: 'Moderate', color: '#f1c740' }, { max: 80, word: 'Poor', color: '#f28b3b' },
  { max: 100, word: 'Very poor', color: '#e5523f' }, { max: 1e9, word: 'Extremely poor', color: '#b05ccb' }];
export const eaqiBand = v => EAQI.find(b => v <= b.max) || EAQI[5];
