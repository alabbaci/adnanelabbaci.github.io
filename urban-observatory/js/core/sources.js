/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Where a value comes from: which provider, under which license, and whether the provider
   published the figure or the Observatory computed it. The registry (data/sources.json) is
   shipped data, built from source/city_workspaces/dakhla/sources.json, and never lives in the
   visitor's workspace: an edited city still says where its original figures came from.
   Pure lookups (no DOM, no language), testable in node. */

let reg = null;

export async function loadSources() {
  // the app stands without it (the labels simply stay away), so a failed load is not fatal
  try {
    const res = await fetch("data/sources.json", { cache: "no-cache" });
    if (res.ok) reg = await res.json();
  } catch { /* offline or blocked */ }
  return reg;
}

export function setSources(registry) { reg = registry; }   // tests
export function getSources() { return reg; }

/* the registry, when it describes this city (the record itself, or its id). A copy imported from
   an export keeps the id of the city its figures came from in `source_city` */
export function sourcesFor(city) {
  const id = typeof city === "object" ? city?.source_city || city?.id : city;
  return reg && reg.city === id ? reg : null;
}

export function sourceInput(id) { return reg?.inputs.find((i) => i.id === id) || null; }
export function sourceLicense(id) { return reg?.licenses[id] || null; }

const levelOf = (area) => (area === "city" ? "city" : "area");
const isMeta = (ind) => JSON.stringify(ind?.formula?.expression || "").includes("completeness_pct");

/* the seed dates a figure to the end of its period; an edit in the browser dates it to the day */
export function isEdited(rec, period) {
  return Boolean(rec && rec.value !== null && rec.value !== undefined && rec.updated && rec.updated !== `${period}-12-31`);
}

/* one variable at one place: { kind: "published" | "computed" | "edited" | "none" (no figure exists at this level), how (bilingual record), inputs } */
export function variableOrigin(city, vid, area, { rec, period } = {}) {
  const r = sourcesFor(city);
  if (!r) return null;
  // before the registry: a figure typed where the city had none has no entry there
  if (isEdited(rec, period)) return { kind: "edited", how: null, inputs: [] };
  const v = r.values[vid];
  if (!v) return null;
  const o = v[levelOf(area)];
  // a computed series can rest on published years (a census): those stay the provider's
  if (period && o.published_periods?.includes(String(period))) return { kind: "published", how: null, inputs: o.inputs || v.inputs };
  return { kind: o.origin, how: o.how_en ? o : null, inputs: o.inputs || v.inputs };
}

/* one indicator at one place. A formula that only passes a variable through keeps that variable's
   origin; any other formula is the Observatory's own arithmetic, and says how an estimated input
   was made (`explain` in the registry). `values` = the place's records */
export function indicatorOrigin(city, ind, area, { values = {}, period } = {}) {
  if (!sourcesFor(city) || !ind?.formula?.expression) return null;
  // completeness counts which inputs have arrived: the Observatory's own count, not from any provider's figure
  if (isMeta(ind)) return { kind: "computed", formula: true, how: null, inputs: [] };
  const parts = ind.variables.map((vid) => variableOrigin(city, vid, area, { rec: values[vid], period }));
  if (parts.some((p) => p?.kind === "edited")) return { kind: "edited", how: null, inputs: [] };
  if (!parts.length || parts.some((p) => !p)) return null;
  const none = parts.find((p) => p.kind === "none");
  if (none) return none;
  if (ind.formula.expression.op === "value") return parts[0];
  const how = parts.find((p, i) => sourcesFor(city).values[ind.variables[i]].explain)?.how || null;
  return { kind: "computed", formula: true, how, inputs: [...new Set(parts.flatMap((p) => p.inputs))] };
}

/* why a change from one period to another is not a plain change in the city:
   the notes to show beside it ([] when the two years compare safely) */
export function comparisonNotes(city, ind, from, to, area) {
  const r = sourcesFor(city);
  if (!r || !ind || isMeta(ind) || !from || !to || from === to) return [];
  const [a, b] = [String(from), String(to)].sort();
  return r.comparisons.filter((n) => {
    if (n.values !== "*" && !ind.variables.some((vid) => n.values.includes(vid))) return false;
    if (n.areas && !n.areas.includes(area)) return false;
    if (n.except?.[area]?.some((vid) => ind.variables.includes(vid))) return false;
    return n.any_two_years || (n.crosses && a < n.crosses && b >= n.crosses);
  });
}
