/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Catalog loading + lookup helpers. The catalog is immutable reference data
   compiled by tools/build_app_catalog.py. */

let catalog = null;
const idx = { indicators: new Map(), variables: new Map(), owners: new Map(), frameworks: new Map(), domains: new Map() };

/* The catalog ships gzip-compressed (data/catalog.bin) instead of a plain .json,
   so the raw knowledge base is not served as a directly-readable URL. It is decoded
   in the browser via the native DecompressionStream API — no library, and the
   payload is smaller and faster to load too. */
async function fetchPacked(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`catalog fetch failed: ${res.status}`);
  const stream = res.body.pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text());
}

export async function loadCatalog() {
  if (catalog) return catalog;
  catalog = await fetchPacked("data/catalog.bin");
  for (const i of catalog.indicators) idx.indicators.set(i.id, i);
  for (const v of catalog.variables) idx.variables.set(v.id, v);
  for (const o of catalog.owners) idx.owners.set(o.id, o);
  for (const f of catalog.frameworks) idx.frameworks.set(f.id, f);
  for (const d of catalog.domains) idx.domains.set(d.id, d);
  return catalog;
}

export function getCatalog() { return catalog; }
export function indicator(id) { return idx.indicators.get(id); }
export function variable(id) { return idx.variables.get(id); }
export function owner(id) { return idx.owners.get(id); }
export function framework(id) { return idx.frameworks.get(id); }
export function domain(id) { return idx.domains.get(id); }

export function unitLabel(unitId, lang) {
  const u = catalog?.units?.[unitId];
  if (!u) return unitId || "";
  return lang === "ar" ? u.ar : u.en;
}

/* indicators that can actually be computed (have an executable formula) */
export function isComputable(ind) {
  return Boolean(ind && ind.formula && ind.formula.expression);
}
