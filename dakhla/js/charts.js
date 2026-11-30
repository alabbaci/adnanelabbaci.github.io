// Small canvas charts: time series over the 48-hour window, and the timeline strip.

import { HOUR, clamp, keyed, localClock, sunPosition, rad, n0, n1, toHex } from './geo.js';

const INK = '#f3ecdc', MUTED = 'rgba(243,236,220,.62)', LINE = 'rgba(243,236,220,.16)';
const FONT = (px, w = 500) => `${w} ${px}px Archivo, system-ui, sans-serif`;

function prep(canvas) {
  const dpr = Math.min(devicePixelRatio || 1, 2), w = canvas.clientWidth, h = canvas.clientHeight || +canvas.getAttribute('height');
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  return { c, w, h };
}

/** Local six-hour marks inside [t0, t1]: [{t, hour, weekday}] */
function marks(t0, t1, every = 6) {
  const out = [];
  let t = Math.ceil(t0 / HOUR) * HOUR;
  for (; t <= t1; t += HOUR) { const k = localClock(t); if (Math.round(k.hour) % every === 0) out.push({ t, hour: Math.round(k.hour) % 24, weekday: k.weekday }); }
  return out;
}

function valueAt(pts, t) {
  if (!pts.length) return null;
  if (t <= pts[0].t) return pts[0].v;
  for (let i = 1; i < pts.length; i++) if (t <= pts[i].t) { const k = (t - pts[i - 1].t) / (pts[i].t - pts[i - 1].t); return pts[i - 1].v + (pts[i].v - pts[i - 1].v) * k; }
  return pts[pts.length - 1].v;
}

export function drawChart(canvas, o) {
  if (!canvas || !canvas.clientWidth) return;
  const { c, w, h } = prep(canvas), padL = 4, padR = 6, padT = 14, padB = 16;
  const all = o.series.flatMap(s => s.pts.map(p => p.v));
  if (!all.length) { c.fillStyle = MUTED; c.font = FONT(12); c.fillText('No data for this period', padL, h / 2); return; }
  let lo = o.min ?? Math.min(...all), hi = Math.max(...all, o.rule ? o.rule.v * 1.15 : -1e9);
  if (o.zero) { const m = Math.max(Math.abs(lo), Math.abs(hi)); lo = -m; hi = m; }
  if (hi - lo < 1e-6) hi = lo + 1;
  hi += (hi - lo) * 0.08;
  const X = t => padL + (t - o.t0) / (o.t1 - o.t0) * (w - padL - padR), Y = v => padT + (1 - (v - lo) / (hi - lo)) * (h - padT - padB);

  // hours ahead of now are forecast: a slightly lighter ground
  if (o.now > o.t0 && o.now < o.t1) { c.fillStyle = 'rgba(243,236,220,.045)'; c.fillRect(X(o.now), padT - 4, w - padR - X(o.now), h - padT - padB + 4); }
  c.strokeStyle = LINE; c.lineWidth = 1; c.fillStyle = MUTED; c.font = FONT(10.5); c.textBaseline = 'alphabetic';
  for (const m of marks(o.t0, o.t1)) {
    const x = Math.round(X(m.t)) + 0.5;
    c.globalAlpha = m.hour === 0 ? 1 : 0.5; c.beginPath(); c.moveTo(x, padT - 4); c.lineTo(x, h - padB); c.stroke(); c.globalAlpha = 1;
    const label = m.hour === 0 ? m.weekday : String(m.hour).padStart(2, '0');
    c.textAlign = 'center'; if (x > 12 && x < w - 12) c.fillText(label, x, h - 3);
  }
  c.beginPath(); c.moveTo(padL, Math.round(Y(o.zero ? 0 : lo)) + 0.5); c.lineTo(w - padR, Math.round(Y(o.zero ? 0 : lo)) + 0.5); c.stroke();
  if (o.rule) {
    const y = Math.round(Y(o.rule.v)) + 0.5;
    c.setLineDash([2, 3]); c.strokeStyle = 'rgba(243,236,220,.5)'; c.beginPath(); c.moveTo(padL, y); c.lineTo(w - padR, y); c.stroke(); c.setLineDash([]);
    c.textAlign = 'left'; c.fillStyle = MUTED; c.fillText(o.rule.label, padL + 2, y - 3);
  }
  for (const s of o.series) {
    if (!s.pts.length) continue;
    c.beginPath(); s.pts.forEach((p, i) => (i ? c.lineTo(X(p.t), Y(p.v)) : c.moveTo(X(p.t), Y(p.v))));
    if (s.fill) {
      c.save(); const base = Y(o.zero ? 0 : lo);
      c.lineTo(X(s.pts[s.pts.length - 1].t), base); c.lineTo(X(s.pts[0].t), base); c.closePath();
      const g = c.createLinearGradient(0, padT, 0, h - padB); g.addColorStop(0, s.color + '66'); g.addColorStop(1, s.color + '08');
      c.fillStyle = g; c.fill(); c.restore();
      c.beginPath(); s.pts.forEach((p, i) => (i ? c.lineTo(X(p.t), Y(p.v)) : c.moveTo(X(p.t), Y(p.v))));
    }
    c.strokeStyle = s.color; c.lineWidth = s.dash ? 1.3 : 1.8; c.setLineDash(s.dash || []); c.lineJoin = 'round'; c.stroke(); c.setLineDash([]);
  }
  // direct labels at the right end, kept apart
  const labelled = o.series.filter(s => s.label && s.pts.length).map(s => ({ s, y: Y(s.pts[s.pts.length - 1].v) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < labelled.length; i++) if (labelled[i].y - labelled[i - 1].y < 12) labelled[i].y = labelled[i - 1].y + 12;
  c.font = FONT(10.5, 600); c.textAlign = 'right';
  for (const L of labelled) { c.fillStyle = L.s.color; c.fillText(L.s.label, w - padR - 2, clamp(L.y - 4, padT + 6, h - padB - 2)); }
  // scale: the top value, written once
  c.font = FONT(10.5); c.textAlign = 'left'; c.fillStyle = MUTED;
  const top = Math.max(...all); c.fillText((top >= 20 ? n0(top) : n1(top)) + ' max', padL + 2, 10);
  // cursor
  if (o.cursor >= o.t0 && o.cursor <= o.t1) {
    const x = X(o.cursor), s0 = o.series[0], v = valueAt(s0.pts, o.cursor);
    c.strokeStyle = INK; c.lineWidth = 1; c.beginPath(); c.moveTo(Math.round(x) + 0.5, padT - 4); c.lineTo(Math.round(x) + 0.5, h - padB); c.stroke();
    if (v != null) {
      c.fillStyle = '#0a2732'; c.strokeStyle = INK; c.lineWidth = 1.6; c.beginPath(); c.arc(x, Y(v), 3.6, 0, 7); c.fill(); c.stroke();
      c.font = FONT(11.5, 700); c.fillStyle = INK; const txt = Math.abs(v) >= 20 ? n0(v) : n1(v), right = x > w - 44;
      c.textAlign = right ? 'right' : 'left'; c.fillText(txt, x + (right ? -7 : 7), clamp(Y(v) - 7, 11, h - padB - 2));
    }
  }
}

const dayColor = keyed([[-14, '#081522'], [-6, '#2b2f55'], [-1, '#c9755a'], [4, '#ecc08c'], [14, '#74b6e0'], [60, '#4c9bd6']]);

export function drawTimeline(canvas, o) {
  if (!canvas || !canvas.clientWidth) return;
  const { c, w, h } = prep(canvas), top = 0, band = h - 15;
  // the sky through the 48 hours, from the real altitude of the sun
  for (let x = 0; x < w; x += 2) {
    const t = o.t0 + (x + 1) / w * (o.t1 - o.t0);
    c.fillStyle = toHex(dayColor(sunPosition(t).altitude / rad)); c.fillRect(x, top, 2, band);
  }
  const X = t => (t - o.t0) / (o.t1 - o.t0) * w;
  let pts = o.overlay;
  if (o.trafficProfile) { pts = []; for (let t = o.t0; t <= o.t1; t += HOUR / 4) pts.push({ t, v: o.trafficProfile(t) }); }
  if (pts && pts.length) {
    const mx = Math.max(...pts.map(p => p.v)) || 1;
    c.beginPath(); c.moveTo(X(pts[0].t), band);
    for (const p of pts) c.lineTo(X(p.t), band - 3 - (p.v / mx) * (band - 9));
    c.lineTo(X(pts[pts.length - 1].t), band); c.closePath();
    c.fillStyle = 'rgba(7,29,38,.34)'; c.fill();
    c.beginPath(); pts.forEach((p, i) => { const y = band - 3 - (p.v / mx) * (band - 9); i ? c.lineTo(X(p.t), y) : c.moveTo(X(p.t), y); });
    c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = 1.4; c.stroke();
  }
  c.font = FONT(10.5, 500); c.textBaseline = 'alphabetic';
  for (const m of marks(o.t0, o.t1, 3)) {
    const x = Math.round(X(m.t)) + 0.5, major = m.hour % 6 === 0;
    c.strokeStyle = m.hour === 0 ? 'rgba(255,255,255,.75)' : 'rgba(255,255,255,.3)'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(x, m.hour === 0 ? 0 : band - (major ? 7 : 4)); c.lineTo(x, band); c.stroke();
    if (major && x > 14 && x < w - 14) { c.fillStyle = m.hour === 0 ? INK : MUTED; c.textAlign = 'center'; c.fillText(m.hour === 0 ? m.weekday : String(m.hour).padStart(2, '0'), x, h - 2); }
  }
  const xn = Math.round(X(o.now)) + 0.5;
  c.strokeStyle = 'rgba(255,255,255,.95)'; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(xn, 0); c.lineTo(xn, band); c.stroke(); c.setLineDash([]);
}
