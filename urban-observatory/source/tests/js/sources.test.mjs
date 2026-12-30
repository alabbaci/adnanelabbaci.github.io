/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

// Where a value comes from: published, computed or edited, and which years do not compare plainly.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { setSources, variableOrigin, indicatorOrigin, comparisonNotes } from "../../../js/core/sources.js";
import { parseHash, formatHash } from "../../../js/core/router.js";

const data = (f) => new URL(`../../../data/${f}`, import.meta.url);
const reg = JSON.parse(fs.readFileSync(data("sources.json"), "utf8"));
const seed = JSON.parse(fs.readFileSync(data("seed_workspace.json"), "utf8"));
const catalog = JSON.parse(fs.readFileSync(data("catalog.json"), "utf8"));
const ams = seed.cities.find((c) => c.id === "dakhla");
const ind = (id) => catalog.indicators.find((i) => i.id === id);
setSources(reg);

test("sources: a census year is published for the city; the years between and the districts are computed", () => {
  assert.equal(variableOrigin("dakhla", "VAR_POP_TOTAL", "city", { period: "2024" }).kind, "published");
  assert.equal(variableOrigin("dakhla", "VAR_POP_TOTAL", "city", { period: "2023" }).kind, "computed");
  assert.equal(variableOrigin("dakhla", "VAR_POP_TOTAL", "DK01", { period: "2024" }).kind, "computed");
  assert.equal(indicatorOrigin("dakhla", ind("ind_obs_pop_001"), "city", { period: "2024" }).kind, "published");
  assert.equal(indicatorOrigin("dakhla", ind("ind_obs_pop_002"), "city", { period: "2024" }).kind, "computed");
  assert.equal(variableOrigin("dakhla", "VAR_TRAFFIC_FATALITIES", "city").kind, "published");
  assert.equal(variableOrigin("dakhla", "VAR_PM25_ANNUAL", "DK01").kind, "computed");
  assert.equal(indicatorOrigin("dakhla", ind("ind_obs_wat_001"), "DK01").kind, "none");   // no district figure exists
});

test("sources: nothing is claimed for a city the registry does not describe", () => {
  assert.equal(variableOrigin("demo_city", "VAR_POP_TOTAL", "city"), null);
  assert.deepEqual(comparisonNotes("demo_city", ind("ind_obs_air_001"), "2024", "2025", "city"), []);
});

test("sources: every shipped value is covered and reads as the provider's or ours, never as edited", () => {
  for (const [period, areas] of Object.entries(ams.values)) for (const [area, vals] of Object.entries(areas)) {
    for (const [vid, rec] of Object.entries(vals)) {
      if (rec.value === null || rec.value === undefined) continue;
      const o = variableOrigin("dakhla", vid, area, { rec, period });
      assert.ok(o && o.kind !== "edited" && o.inputs.length, `${vid} ${area} ${period}: ${o?.kind}`);
    }
  }
});

test("sources: every Dakhla indicator with a result says who made it, completeness included", () => {
  for (const id of ["ind_obs_pop_001", "ind_obs_pop_002", "ind_obs_grn_001", "ind_obs_air_001", "ind_obs_gov_001"]) {
    for (const area of ["city", "DK01"]) {
      const o = indicatorOrigin("dakhla", ind(id), area, { values: ams.values["2024"][area], period: "2024" });
      assert.equal(o?.kind, id === "ind_obs_pop_001" && area === "city" ? "published" : "computed", `${id} ${area}`);
    }
  }
});

test("sources: a value typed in the browser stops being the provider's", () => {
  const rec = { value: 5, updated: "2026-12-26" };
  assert.equal(variableOrigin("dakhla", "VAR_POP_TOTAL", "DK01", { rec, period: "2024" }).kind, "edited");
  assert.equal(indicatorOrigin("dakhla", ind("ind_obs_pop_002"), "DK01", { values: { VAR_POP_TOTAL: rec }, period: "2024" }).kind, "edited");
});

test("sources: a figure typed where the city had none is marked as the reader's own", () => {
  const rec = { value: 10, updated: "2026-12-26" };
  assert.equal(reg.values.VAR_HOUSEHOLDS_BASIC_SERVICES, undefined);
  assert.equal(variableOrigin("dakhla", "VAR_HOUSEHOLDS_BASIC_SERVICES", "city", { rec, period: "2024" }).kind, "edited");
  assert.equal(indicatorOrigin("dakhla", ind("ind_obs_hsg_001"), "city",
    { values: { ...ams.values["2024"].city, VAR_HOUSEHOLDS_BASIC_SERVICES: rec }, period: "2024" }).kind, "edited");
  assert.equal(indicatorOrigin("demo_city", ind("ind_obs_hsg_001"), "city", { values: { VAR_HOUSEHOLDS_BASIC_SERVICES: rec }, period: "2024" }), null);
});

test("sources: a copy of Dakhla still says where its figures come from", () => {
  const copy = { ...ams, id: "city_x1", source_city: "dakhla" };
  assert.equal(variableOrigin(copy, "VAR_POP_TOTAL", "DK01").kind, "computed");
  assert.equal(variableOrigin({ ...copy, source_city: undefined }, "VAR_POP_TOTAL", "DK01"), null);
});

test("sources: an estimate says how it was made", () => {
  const o = indicatorOrigin("dakhla", ind("ind_obs_pop_002"), "DK01");
  assert.match(o.how.how_en, /split by dwelling floor area/);
  assert.equal(indicatorOrigin("dakhla", ind("ind_obs_mob_001"), "city", { period: "2024" }).how, null);
});

test("sources: which changes carry a note", () => {
  const ids = (i, a, b, area) => comparisonNotes("dakhla", ind(i), a, b, area).map((n) => n.id);
  assert.deepEqual(ids("ind_obs_air_001", "2023", "2024", "DK01"), ["pm-uncertain"]);
  assert.deepEqual(ids("ind_obs_pop_001", "2023", "2024", "city"), ["census-interpolated"]);
  assert.deepEqual(ids("ind_obs_grn_001", "2020", "2024", "DK01"), ["census-interpolated", "map-fixed"]);
  assert.deepEqual(ids("ind_obs_wat_001", "2024", "2024", "city"), []);
});

test("sources: every input names a provider, an address, a license and says when it was retrieved or that nobody recorded it", () => {
  for (const i of reg.inputs) {
    for (const k of ["provider_ar", "provider_en", "dataset", "code", "address", "license_page"]) assert.ok(i[k], `${i.id}.${k}`);
    assert.ok(reg.licenses[i.license]?.url, `${i.id}: license`);
    assert.ok("retrieved" in i, `${i.id}: retrieved`);
  }
});

test("router: the Sources page, opened at a value", () => {
  assert.deepEqual(parseHash("#/sources"), { name: "sources", query: {} });
  assert.equal(parseHash("#/sources/VAR_PM25_ANNUAL").id, "VAR_PM25_ANNUAL");
  assert.equal(formatHash(parseHash("#/sources/VAR_PM25_ANNUAL")), "#/sources/VAR_PM25_ANNUAL");
});

test("license: the site keeps the original's text", () => {
  const root = fs.readFileSync(new URL("../../../LICENSE.txt", import.meta.url), "utf8");
  assert.match(root, /^MIT License\n\nCopyright \(c\) 2026 Mohamed Abdelrahman Ebrahim\n/);
  assert.match(root, /indicators, the ones whose codes begin\nwith OBS-: their names, definitions and formulas/);
});
