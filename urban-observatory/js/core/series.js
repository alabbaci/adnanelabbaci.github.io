/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Time series over a city's reporting periods — pure, engine-backed.
   seriesFor(city, indicator, areaId) → [{ period, value, quality, status }]
   change(points) → { from, to, abs, pct } between the first and last computed points. */

import { computeIndicator } from "./engine.js";
import { cityView } from "./store.js";

export function seriesFor(city, ind, areaId) {
  return city.periods.map((period) => {
    const r = computeIndicator(ind, cityView(city, period, areaId).values);
    return { period, value: r.status === "computed" ? r.value : null, quality: r.quality, status: r.status };
  });
}

export function computedPoints(points) {
  return points.filter((p) => p.value !== null);
}

export function change(points) {
  const pts = computedPoints(points);
  if (pts.length < 2) return null;
  const from = pts[0];
  const to = pts[pts.length - 1];
  const abs = to.value - from.value;
  return { from, to, abs, pct: from.value ? (abs / Math.abs(from.value)) * 100 : null };
}

/* change from the previous computed period to `period` (for "vs last year" badges) */
export function changeAt(points, period) {
  const i = points.findIndex((p) => p.period === period);
  if (i < 1 || points[i].value === null) return null;
  for (let j = i - 1; j >= 0; j -= 1) {
    if (points[j].value !== null) {
      const abs = points[i].value - points[j].value;
      return { from: points[j], to: points[i], abs, pct: points[j].value ? (abs / Math.abs(points[j].value)) * 100 : null };
    }
  }
  return null;
}
