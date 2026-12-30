/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Value ramps for district maps (shared by the map tab, the report and the landing scene).
   Three semantics, so the colour never implies a judgement the indicator does not carry:
   - "good":    more is better (indigo → aqua → pale lime)
   - "bad":     more is worse (violet → amber)
   - "neutral": an amount with no direction — people, density, households
                (pale sand → ember → plum: the classic density ramp, judgement-free)
   - "green":   green space — the colour of what it measures (dusk slate → leaf → spring)
   - "air":     fine particles against the WHO 2021 annual PM2.5 levels, one colour per
                level (guideline 5 · interim targets 10 / 15 / 25 µg/m³): a value is read
                against health, never stretched over the city's own spread

   Colour = class. The district view cuts the values into CLASSES equal-count classes
   (quantiles) and samples the ramp at the class positions; see classBreaks(). */

export const RAMPS = {
  good: ["#1c2470", "#3348c4", "#3b8fe6", "#2bc9c0", "#9cefb2", "#f2f7a8"],
  bad: ["#1d1550", "#5a2a8c", "#ad3a7c", "#e3554b", "#f6914a", "#ffd56b"],
  neutral: ["#fbe9c8", "#f3b97b", "#e2814f", "#bf4f45", "#7e2f54", "#3a1a4d"],
  green: ["#272d45", "#2c4a46", "#2f6a47", "#378a47", "#45a849", "#6cc456"],   // ends saturated: much green must never read as a pale sheet
  air: ["#3fc1ad", "#d8d36a", "#f2a144", "#e2583f", "#a3284e"],
};

/* indicators read against a fixed reference instead of against each other:
   class bounds, and the top of the scale for the key */
const PM25_WHO = { breaks: [5, 10, 15, 25], top: 35 };
const FIXED_SCALES = { ind_obs_air_001: PM25_WHO, OKB_SDG_11_06_02: PM25_WHO };
export function fixedScale(ind) {
  return FIXED_SCALES[ind?.id] || null;
}

export const CLASSES = 5;

const BAD_UNITS = new Set(["ug_m3", "per_100k_people"]);
/* indicators whose value is an amount of something → may be shown as height, colour is neutral */
export const AMOUNT_UNITS = new Set(["people", "people_per_sqkm", "households"]);

export function unitOfInd(ind) {
  return ind.formula?.output_unit || ind.unit;
}

export function rampFor(ind) {
  if (fixedScale(ind)) return RAMPS.air;
  const u = unitOfInd(ind);
  if (u === "sqm_per_person") return RAMPS.green;
  if (BAD_UNITS.has(u)) return RAMPS.bad;
  if (AMOUNT_UNITS.has(u)) return RAMPS.neutral;
  return RAMPS.good;
}

/* MapLibre interpolate stops over t ∈ [0,1] */
export function rampStops(ramp) {
  return ramp.flatMap((col, i) => [i / (ramp.length - 1), col]);
}

/* colour at t ∈ [0,1] as a CSS hex (linear mix between the ramp's stops) */
export function rampAt(ramp, t) {
  const n = ramp.length - 1;
  const x = Math.min(n, Math.max(0, t * n));
  const i = Math.min(n - 1, Math.floor(x));
  const k = x - i;
  const a = hex(ramp[i]), b = hex(ramp[i + 1]);
  const c = a.map((v, j) => Math.round(v + (b[j] - v) * k));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}
function hex(s) {
  return [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
}

/* the class colours (lowest → highest) */
export function classColors(ramp, k = CLASSES) {
  return Array.from({ length: k }, (_, i) => rampAt(ramp, k > 1 ? i / (k - 1) : 1));
}

/* equal-count (quantile) class breaks for a list of values → k−1 upper bounds of
   classes 0..k−2; classOf(v) gives the class index 0 (lowest) … k−1 (highest).
   Ties share a class; fewer distinct values than classes collapse gracefully. */
export function classBreaks(values, k = CLASSES) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { breaks: [], classOf: () => 0, k: 1 };
  const distinct = [...new Set(v)];
  const kk = Math.max(1, Math.min(k, distinct.length));
  let breaks = [];
  for (let i = 1; i < kk; i += 1) {
    const q = (i / kk) * (v.length - 1);
    const lo = Math.floor(q), hi = Math.ceil(q);
    breaks.push(v[lo] + (v[hi] - v[lo]) * (q - lo));
  }
  // heavy ties (e.g. many districts at 100 %) make quantile breaks coincide: merge them,
  // so the legend never repeats a bound and every class is a real interval
  breaks = [...new Set(breaks.map((b) => Math.round(b * 1e6) / 1e6))].filter((b) => b > v[0] && b < v[v.length - 1]);
  const classOf = (x) => {
    let c = 0;
    while (c < breaks.length && x > breaks[c]) c += 1;
    return c;
  };
  return { breaks, classOf, k: breaks.length + 1, min: v[0], max: v[v.length - 1] };
}

/* classes on a fixed scale (see fixedScale): every bound is a reference level, whatever
   the city's own values; the key runs from 0 to the scale's top */
export function fixedClasses(scale) {
  const breaks = scale.breaks;
  const classOf = (x) => {
    let c = 0;
    while (c < breaks.length && x > breaks[c]) c += 1;
    return c;
  };
  return { breaks, classOf, k: breaks.length + 1, bounds: [0, ...breaks, scale.top], fixed: true };
}
