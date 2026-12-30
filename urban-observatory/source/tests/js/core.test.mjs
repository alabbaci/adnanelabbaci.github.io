/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Unit tests for the app's pure core modules (no DOM).
   Run: node --test tests/js/ */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { computeIndicator, computeCity, targetProgress, setRequired } from "../../../js/core/engine.js";
import { migrateCity, migrateWorkspace, isCityV2, CITY_AREA } from "../../../js/core/migrate.js";
import { parseHash, formatHash, screenKey } from "../../../js/core/router.js";

const seed = JSON.parse(readFileSync(new URL("../../../data/seed_workspace.json", import.meta.url)));

/* ---------------- engine ---------------- */

const density = {
  id: "ind_density",
  formula: { expression: { op: "round", args: [{ op: "divide", args: ["POP", "AREA"] }, 2] } },
};

test("engine: computes and takes worst-of quality", () => {
  const r = computeIndicator(density, {
    POP: { value: 1000, quality: "validated" },
    AREA: { value: 8, quality: "estimated" },
  });
  assert.equal(r.status, "computed");
  assert.equal(r.value, 125);
  assert.equal(r.quality, "estimated");
});

test("engine: a missing input blocks — never treated as zero", () => {
  const r = computeIndicator(density, { POP: { value: 1000, quality: "validated" } });
  assert.equal(r.status, "missing_variables");
  assert.deepEqual(r.missing, ["AREA"]);
});

test("engine: divide by zero yields no value", () => {
  const r = computeIndicator(density, {
    POP: { value: 1000, quality: "validated" },
    AREA: { value: 0, quality: "validated" },
  });
  assert.equal(r.status, "missing_variables");
});

test("engine: completeness counts only the variables the program asks for", () => {
  const meta = { id: "ind_meta", formula: { expression: { op: "round", args: [{ op: "completeness_pct", args: ["A", "B", "C", "D"] }, 1] } } };
  const values = { A: { value: 1, quality: "validated" }, B: { value: 2, quality: "validated" } };
  assert.equal(computeIndicator(meta, values).value, 50);          // nothing registered: every input counts
  setRequired(values, new Set(["A", "B"]));
  assert.equal(computeIndicator(meta, values).value, 100);         // C and D are not part of this program
  setRequired(values, new Set(["A", "C"]));
  assert.equal(computeIndicator(meta, values).value, 50);          // C is asked for and missing
  setRequired(values, new Set(["X"]));
  assert.equal(computeIndicator(meta, values).value, 50);          // no overlap: falls back to every input
});

test("engine: target progress directions", () => {
  assert.equal(targetProgress({ baseline_value: 10, target_value: 20, direction: "higher_is_better" }, 15), 0.5);
  assert.equal(targetProgress({ baseline_value: 20, target_value: 10, direction: "lower_is_better" }, 15), 0.5);
  assert.equal(targetProgress({ target_min: 5, target_max: 8, direction: "target_band", baseline_value: 2 }, 6), 1);
});

/* ---------------- migration ---------------- */

const v1City = {
  id: "x", name_en: "X", period: "2024", program: ["ind_density"], agencies: [], targets: {},
  values: { POP: { value: 1000, quality: "validated" }, AREA: { value: 8, quality: "validated" } },
  assignments: { POP: { agency_id: "", status: "received" } },
};

test("migrate: v1 city becomes period × area keyed", () => {
  const c = migrateCity(structuredClone(v1City));
  assert.ok(isCityV2(c));
  assert.deepEqual(c.periods, ["2024"]);
  assert.deepEqual(c.areas, []);
  assert.equal(c.values["2024"][CITY_AREA].POP.value, 1000);
  assert.equal(c.assignments["2024"].POP.status, "received");
  assert.ok(!("period" in c));
});

test("migrate: v2 city passes through untouched (idempotent)", () => {
  const once = migrateCity(structuredClone(v1City));
  const twice = migrateCity(structuredClone(once));
  assert.deepEqual(twice, once);
});

test("migrate: workspace gets version 2; bad input yields an empty workspace", () => {
  assert.equal(migrateWorkspace({ version: 1, cities: [v1City] }).version, 2);
  assert.deepEqual(migrateWorkspace(null).cities, []);
});

test("seed: ships as v2 and every city computes on its latest slice", () => {
  assert.equal(seed.version, 2);
  for (const c of seed.cities) {
    assert.ok(isCityV2(c), `${c.id} is not v2`);
    const p = c.periods[c.periods.length - 1];
    // the same slice shape the store's cityView() hands the engine
    const view = { ...c, values: c.values[p][CITY_AREA], assignments: c.assignments[p] };
    const s = computeCity(view, () => null);
    assert.equal(typeof s.completeness, "number");
  }
});

/* ---------------- router ---------------- */

test("router: parses screens and query", () => {
  const r = parseHash("#/city/dakhla/data?period=2023&area=centrum");
  assert.equal(r.name, "city");
  assert.equal(r.id, "dakhla");
  assert.equal(r.tab, "data");
  assert.deepEqual(r.query, { period: "2023", area: "centrum" });
  assert.equal(parseHash("").name, "overview");
  assert.equal(parseHash("#/city/dakhla").tab, "dashboard");
});

test("router: format round-trips and drops empty query values", () => {
  const hash = formatHash({ name: "city", id: "demo city", tab: "dashboard", query: { period: "2025", sub: "", area: null } });
  assert.equal(hash, "#/city/demo%20city/dashboard?period=2025");
  assert.deepEqual(parseHash(hash).query, { period: "2025" });
  assert.equal(parseHash(hash).id, "demo city");
});

test("router: screenKey ignores the query (in-place state vs navigation)", () => {
  assert.equal(
    screenKey(parseHash("#/city/a/dashboard?sub=results")),
    screenKey(parseHash("#/city/a/dashboard?period=2025")),
  );
  assert.notEqual(screenKey(parseHash("#/city/a/dashboard")), screenKey(parseHash("#/city/a/data")));
});

/* ---------------- series ---------------- */

import { seriesFor, change, changeAt } from "../../../js/core/series.js";

const popInd = { id: "pop", formula: { expression: { op: "value", args: ["POP"] } } };
const twoYears = {
  id: "t", program: [], agencies: [], targets: {}, areas: [{ id: "D1" }],
  periods: ["2024", "2025"],
  assignments: { 2024: {}, 2025: {} },
  values: {
    2024: { city: { POP: { value: 100, quality: "validated" } }, D1: { POP: { value: 40, quality: "validated" } } },
    2025: { city: { POP: { value: 110, quality: "validated" } }, D1: {} },
  },
};

test("series: one point per period, gaps stay null (district 2025 missing)", () => {
  assert.deepEqual(seriesFor(twoYears, popInd, "city").map((p) => p.value), [100, 110]);
  assert.deepEqual(seriesFor(twoYears, popInd, "D1").map((p) => p.value), [40, null]);
});

test("series: change over the computed span, and vs previous period", () => {
  const pts = seriesFor(twoYears, popInd, "city");
  assert.equal(change(pts).pct, 10);
  assert.equal(changeAt(pts, "2025").abs, 10);
  assert.equal(changeAt(pts, "2024"), null);
  assert.equal(change(seriesFor(twoYears, popInd, "D1")), null);
});

test("router: compare screen keeps its place list", () => {
  const r = parseHash("#/compare?p=dakhla:DK01,dakhla");
  assert.equal(r.name, "compare");
  assert.equal(r.query.p, "dakhla:DK01,dakhla");
  assert.equal(formatHash(r), "#/compare?p=dakhla%3ADK01%2Cdakhla");
});

test("router: presentation route", () => {
  const r = parseHash("#/present/dakhla");
  assert.equal(r.name, "present");
  assert.equal(r.id, "dakhla");
  assert.equal(formatHash(r), "#/present/dakhla");
});
