/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Workspace state: cities, programs, agencies, assignments, values.
   Persisted in localStorage; first run seeds from data/seed_workspace.json.
   File-first compatible: every city can be exported/imported as JSON.

   Shape (v2 — see core/migrate.js): values are keyed period → area → variable,
   assignments period → variable. Views never read those maps directly; they work
   on a cityView(c, period, area) slice, which is what the engine computes on. */

import { migrateWorkspace, migrateCity, isCityV2, CITY_AREA } from "./migrate.js";
import { indicator } from "./data.js";
import { isMeta, setRequired } from "./engine.js";
import { sourcesFor } from "./sources.js";

const KEY = "uo_workspace";
const LEGACY_KEYS = ["uo_workspace_v1"];

let state = null;
let shipped = null;   // the seed as this visit fetched it: tells a provider's figure from a changed one
const listeners = new Set();

export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of listeners) fn(state); }

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (err) { // quota exceeded / storage blocked: keep working in memory, tell the shell
    window.dispatchEvent(new CustomEvent("uo:storage-error", { detail: err }));
  }
}

function persist() {
  save();
  emit();
}

function readStored() {
  for (const key of [KEY, ...LEGACY_KEYS]) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const ws = JSON.parse(raw);
      if (ws && Array.isArray(ws.cities)) return ws;
    } catch { /* corrupted or blocked → try next / reseed */ }
  }
  return null;
}

async function fetchSeed() {
  try {
    const res = await fetch("data/seed_workspace.json", { cache: "no-cache" });
    return res.ok ? migrateWorkspace(await res.json()) : null;
  } catch { return null; } // offline: keep whatever is stored
}

function eachValue(c, fn) {
  for (const [period, areas] of Object.entries(c.values)) for (const [area, vals] of Object.entries(areas)) {
    for (const [vid, rec] of Object.entries(vals)) if (rec) fn(rec, period, area, vid);
  }
}

/* When the shipped demo data changes (seed revision), refresh the demo cities this
   browser has not edited; cities the user touched (or created) are never replaced. */
function mergeSeed(ws, seed) {
  if (!seed || ws.seedRevision === seed.revision) return ws;
  for (const fresh of seed.cities) {
    const i = ws.cities.findIndex((c) => c.id === fresh.id);
    if (i < 0) ws.cities.push(fresh);
    else if (ws.cities[i].seeded && !ws.cities[i].edited) ws.cities[i] = fresh;
    // map setup is shipped data, not the user's: edited demo cities still get new layers,
    // and the current wording of where each shipped figure comes from
    else if (ws.cities[i].seeded) {
      if (fresh.geo) ws.cities[i].geo = fresh.geo;
      eachValue(ws.cities[i], (rec, period, area, vid) => {
        const f = fresh.values[period]?.[area]?.[vid];
        if (f && rec.value === f.value) {   // the shipped figure, whatever became of its quality mark
          if (rec.updated !== f.updated) rec.quality_updated = rec.updated;
          rec.updated = f.updated;
          rec.source = f.source;
        } else if (rec.updated !== `${period}-12-31`) rec.source = "";   // typed here, before an edit dropped the old credit
      });
    }
  }
  ws.seedRevision = seed.revision;
  return ws;
}

export async function loadWorkspace() {
  if (state) return state;
  const stored = readStored();
  const seed = await fetchSeed();
  shipped = seed && structuredClone(seed.cities);
  state = stored
    ? mergeSeed(migrateWorkspace(stored), seed)
    : { ...(seed || migrateWorkspace(null)), seedRevision: seed?.revision };
  save();
  for (const key of LEGACY_KEYS) try { localStorage.removeItem(key); } catch { /* ignore */ }
  return state;
}

/* Discard all local edits in this browser and restore the seeded demo workspace. */
export async function resetWorkspace() {
  for (const key of [KEY, ...LEGACY_KEYS]) try { localStorage.removeItem(key); } catch { /* ignore */ }
  state = null;
  await loadWorkspace();
  emit();
}

export function getState() { return state; }
export function cities() { return state.cities; }
export function city(id) { return state.cities.find((c) => c.id === id); }

/* ---------------- period / area slices ---------------- */

export function latestPeriod(c) {
  return c.periods[c.periods.length - 1];
}

/* requested period if the city has it, else the latest one */
export function resolvePeriod(c, requested) {
  return c.periods.includes(String(requested)) ? String(requested) : latestPeriod(c);
}

/* requested area if the city has it, else city-wide */
export function resolveArea(c, requested) {
  return c.areas.some((a) => a.id === requested) ? requested : CITY_AREA;
}

/* "2026", or "2025–2026" when the city has several reporting periods */
export function periodLabel(c) {
  return c.periods.length > 1 ? `${c.periods[0]}–${latestPeriod(c)}` : c.periods[0];
}

export function area(c, areaId) {
  return c.areas.find((a) => a.id === areaId) || null;
}

/* A read-only view of one city for one period + area. Has every city field
   (id, program, agencies, targets…) plus the sliced `values` / `assignments`, so the
   engine and the views stay unaware of the period/area dimensions. */
export function cityView(c, period, areaId = CITY_AREA) {
  const p = resolvePeriod(c, period);
  const a = resolveArea(c, areaId);
  const values = c.values[p]?.[a] || {};
  setRequired(values, new Set(programVariables(c, indicator).keys()));   // what completeness counts
  return {
    ...c,
    city: c,
    period: p,
    area: a,
    scope: { period: p, area: a },
    values,
    assignments: c.assignments[p] || {},
  };
}

/* any user edit marks the city, so seed refreshes never overwrite it */
function touch(c) {
  c.edited = true;
  return c;
}

function valuesSlot(c, period, areaId = CITY_AREA) {
  c.values[period] ||= {};
  c.values[period][areaId] ||= {};
  return c.values[period][areaId];
}

function assignmentsSlot(c, period) {
  c.assignments[period] ||= {};
  return c.assignments[period];
}

const emptyAssignment = () => ({ agency_id: "", status: "not_started", due: "", note: "" });
const emptyValue = () => ({ value: null, quality: "missing", source: "", updated: "" });

/* ---------------- cities ---------------- */

export function createCity({ name_ar, name_en, country_ar, country_en, period, population }) {
  const id = "city_" + Math.random().toString(36).slice(2, 9);
  const p = String(period || new Date().getFullYear());
  const c = {
    id,
    name_ar, name_en, country_ar, country_en,
    population: population || null,
    targets: {},
    program: [],
    agencies: [],
    periods: [p],
    areas: [],
    assignments: { [p]: {} },
    values: { [p]: { [CITY_AREA]: {} } },
    seeded: false,
  };
  state.cities.push(c);
  persist();
  return c;
}

export function deleteCity(cityId) {
  state.cities = state.cities.filter((c) => c.id !== cityId);
  persist();
}

export function updateCity(cityId, patch) {
  Object.assign(touch(city(cityId)), patch);
  persist();
}

/* ---------------- program ---------------- */

export function addIndicators(cityId, indicatorIds, catalogIndex) {
  const c = touch(city(cityId));
  let added = 0;
  for (const id of indicatorIds) {
    if (c.program.includes(id)) continue;
    c.program.push(id);
    added += 1;
    const ind = catalogIndex(id);
    if (!ind) continue;
    for (const p of c.periods) {
      const asg = assignmentsSlot(c, p);
      const vals = valuesSlot(c, p);
      for (const vid of ind.variables) {
        asg[vid] ||= emptyAssignment();
        vals[vid] ||= emptyValue();
      }
    }
  }
  if (added) persist();
  return added;
}

export function removeIndicator(cityId, indicatorId, catalogIndex) {
  const c = touch(city(cityId));
  c.program = c.program.filter((id) => id !== indicatorId);
  // drop variables no longer required by any program indicator — in every period & area
  const stillNeeded = new Set();
  for (const pid of c.program) {
    const ind = catalogIndex(pid);
    if (ind) for (const vid of ind.variables) stillNeeded.add(vid);
  }
  for (const p of c.periods) {
    const asg = c.assignments[p] || {};
    for (const vid of Object.keys(asg)) if (!stillNeeded.has(vid)) delete asg[vid];
    for (const vals of Object.values(c.values[p] || {})) {
      for (const vid of Object.keys(vals)) if (!stillNeeded.has(vid)) delete vals[vid];
    }
  }
  persist();
}

/* required variables for the city program, deduplicated */
/* the variables the program's indicators compute on (vid → the indicators using it); a meta
   indicator's inputs are not requirements of their own — it measures the others' */
export function programVariables(c, catalogIndex) {
  const map = new Map(); // vid -> usedBy[]
  const add = (ind) => {
    for (const vid of ind.variables) {
      if (!map.has(vid)) map.set(vid, []);
      map.get(vid).push(ind.id);
    }
  };
  const meta = [];
  for (const pid of c.program) {
    const ind = catalogIndex(pid);
    if (!ind) continue;
    if (isMeta(ind)) meta.push(ind);
    else add(ind);
  }
  if (!map.size) meta.forEach(add);   // a program of meta indicators only still asks for their inputs
  return map;
}

/* ---------------- agencies ---------------- */

export function saveAgency(cityId, agency) {
  const c = touch(city(cityId));
  if (agency.id) {
    const i = c.agencies.findIndex((a) => a.id === agency.id);
    if (i >= 0) c.agencies[i] = { ...c.agencies[i], ...agency };
    else c.agencies.push(agency);
  } else {
    agency.id = "agency_" + Math.random().toString(36).slice(2, 9);
    c.agencies.push(agency);
  }
  persist();
  return agency;
}

export function deleteAgency(cityId, agencyId) {
  const c = touch(city(cityId));
  c.agencies = c.agencies.filter((a) => a.id !== agencyId);
  for (const byVar of Object.values(c.assignments)) {
    for (const asg of Object.values(byVar)) if (asg.agency_id === agencyId) asg.agency_id = "";
  }
  persist();
}

/* ---------------- assignments + values (scoped to a period / area) ---------------- */

export function assignVariable(cityId, variableId, agencyId, { period }) {
  const asgs = assignmentsSlot(touch(city(cityId)), period);
  asgs[variableId] ||= emptyAssignment();
  asgs[variableId].agency_id = agencyId;
  if (agencyId && asgs[variableId].status === "not_started") asgs[variableId].status = "requested";
  persist();
}

export function setRequestStatus(cityId, variableId, status, { period }) {
  const asgs = assignmentsSlot(touch(city(cityId)), period);
  asgs[variableId] ||= emptyAssignment();
  asgs[variableId].status = status;
  persist();
}

export function setValue(cityId, variableId, { value, quality, source }, { period, area: areaId = CITY_AREA }) {
  const c = touch(city(cityId));
  const vals = valuesSlot(c, period, areaId);
  const before = vals[variableId] || {};
  const today = new Date().toISOString().slice(0, 10);
  // `updated` dates the figure itself: a new quality mark on the same figure leaves it the provider's
  const same = before.updated && value === before.value;
  vals[variableId] = { ...before, value, quality, updated: same ? before.updated : today };
  if (same) vals[variableId].quality_updated = today;
  // a number typed here no longer comes from the provider the old one was credited to
  if (source !== undefined) vals[variableId].source = source;
  else if (before.source && value !== before.value) vals[variableId].source = "";
  // request status follows city-wide submissions only (districts are breakdowns)
  const asg = areaId === CITY_AREA ? c.assignments[period]?.[variableId] : null;
  if (asg) {
    if (value !== null && (asg.status === "not_started" || asg.status === "requested")) asg.status = "received";
    if (value === null && quality === "missing") asg.status = asg.agency_id ? "requested" : "not_started";
  }
  persist();
}

/* ---------------- import / export ---------------- */

/* Import a city exported by exportCity() (current or legacy v1 file). Returns the
   added city, or null if the payload isn't a city record. An id clash imports as a
   copy (never overwrites). */
export function importCity(data) {
  if (!data || typeof data !== "object" || typeof data.id !== "string") return null;
  const c = migrateCity(structuredClone(data));
  // an export's own source list is dropped, the app reads its shipped one; a copy of a city the
  // registry describes remembers which, so its figures still say where they come from
  const origin = [data.sources?.city, data.source_city].find((id) => id && sourcesFor(id));
  delete c.sources;
  delete c.source_city;
  const ok = isCityV2(c) && c.periods.length
    && Array.isArray(c.program) && Array.isArray(c.agencies)
    && c.assignments && typeof c.assignments === "object";
  if (!ok) return null;
  c.targets ||= {};
  c.seeded = false;
  if (origin) {
    const orig = shipped?.find((x) => x.id === origin);
    const today = new Date().toISOString().slice(0, 10);
    // a figure changed in the file is not the provider's: it is dated to the day it came in
    eachValue(c, (rec, period, area, vid) => {
      if (rec.value !== null && rec.updated === `${period}-12-31` && rec.value !== orig?.values[period]?.[area]?.[vid]?.value) rec.updated = today;
    });
    c.source_city = origin;
  }
  if (city(c.id)) c.id = "city_" + Math.random().toString(36).slice(2, 9);
  state.cities.push(c);
  persist();
  return c;
}

export function exportCity(cityId) {
  const c = city(cityId);
  // the file carries where its figures come from: provider, code, address, license, method
  const sources = sourcesFor(c);
  const blob = new Blob([JSON.stringify(sources ? { ...c, sources } : c, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `city_${c.id}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}
