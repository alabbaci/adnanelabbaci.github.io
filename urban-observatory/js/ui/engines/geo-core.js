/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* What the three.js engines share: the lon/lat → scene projection, polygon helpers, the
   colour ramp, the easing curve, and one loader for the city's layer files.

   One cache for every engine and lens: a district's buildings fetched by the simulation
   are the same parsed object the model's lens reuses (nothing mutates it). clearGeoCache()
   lets the parsed layers go when the city view closes; a later visit refetches them from
   the browser's HTTP cache. (maplibre-engine.js keeps its own easing: it runs without
   three.js, which this module imports.) */

import * as THREE from "three";

export const UNIT = 100;   // 1 scene unit = 100 m, the plane every engine and lens draws on

export const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

/* a (multi)polygon's polygons, each a list of rings */
export function polys(geom) {
  return geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
}

/* lon/lat → local metric plane (scene units), centred on the collection's bounding box */
export function projector(fc) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const f of fc.features) for (const poly of polys(f.geometry)) for (const [x, y] of poly[0]) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  const lon0 = (x0 + x1) / 2;
  const lat0 = (y0 + y1) / 2;
  const kx = (Math.cos((lat0 * Math.PI) / 180) * 111320) / UNIT;
  const ky = 110574 / UNIT;
  const fn = ([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * ky];
  fn.params = { lon0, lat0, kx, ky };   // the ground's basemap maps scene units back to lon/lat with these
  return fn;
}

/* area centroid of a ring (falls back to its first point when the ring has no area) */
export function ringCentroid(ring) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f; cx += (ring[j][0] + ring[i][0]) * f; cy += (ring[j][1] + ring[i][1]) * f;
  }
  return a ? { x: cx / (3 * a), y: cy / (3 * a), area: Math.abs(a / 2) } : { x: ring[0][0], y: ring[0][1], area: 0 };
}

/* a colour along a ramp of hex stops, t in [0, 1] */
export function rampColor(ramp, t) {
  const n = ramp.length - 1;
  const x = Math.min(n, Math.max(0, t * n));
  const i = Math.min(n - 1, Math.floor(x));
  return new THREE.Color(ramp[i]).lerp(new THREE.Color(ramp[i + 1]), x - i);
}

/* ---------- layer files: fetched and parsed once, shared ---------- */
const cache = new Map();

/* the parsed JSON at url (a failed fetch is forgotten, so the next call tries again);
   low: fetch at low priority (a layer that can arrive after the city) */
export function getJSON(url, low = false) {
  if (!cache.has(url)) {
    cache.set(url, fetch(url, low ? { priority: "low" } : undefined)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${url} ${r.status}`))))
      .catch((e) => { cache.delete(url); throw e; }));
  }
  return cache.get(url);
}

export function clearGeoCache() {
  cache.clear();
}
