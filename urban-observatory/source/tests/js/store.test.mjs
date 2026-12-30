/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

// The workspace and the origin of its figures: an edit, a quality mark, an export brought back, and
// a workspace saved by an earlier release.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const file = (f) => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), "utf8");
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
globalThis.window ??= { dispatchEvent() {} };
globalThis.fetch = async (url) => ({ ok: true, json: async () => JSON.parse(file(String(url))) });

const { loadWorkspace, resetWorkspace, city, setValue, importCity } = await import("../../../js/core/store.js");
const { setSources, sourcesFor, variableOrigin } = await import("../../../js/core/sources.js");
setSources(JSON.parse(file("data/sources.json")));

const at = (c, vid, area = "DK01") => c.values["2024"][area][vid];
const kind = (c, vid, area = "DK01") => variableOrigin(c, vid, area, { rec: at(c, vid, area), period: "2024" })?.kind;
const exported = () => JSON.parse(JSON.stringify({ ...city("dakhla"), sources: sourcesFor("dakhla") }));

beforeEach(async () => { await resetWorkspace(); });

test("store: a new number is the reader's own and drops the provider's label", () => {
  setValue("dakhla", "VAR_POP_TOTAL", { value: 5, quality: "pending" }, { period: "2024", area: "DK01" });
  const c = city("dakhla");
  assert.equal(kind(c, "VAR_POP_TOTAL"), "edited");
  assert.equal(at(c, "VAR_POP_TOTAL").source, "");
});

test("store: a quality mark on the same number leaves it the provider's", () => {
  const before = { ...at(city("dakhla"), "VAR_POP_TOTAL") };
  setValue("dakhla", "VAR_POP_TOTAL", { value: before.value, quality: "estimated" }, { period: "2024", area: "DK01" });
  const rec = at(city("dakhla"), "VAR_POP_TOTAL");
  assert.equal(kind(city("dakhla"), "VAR_POP_TOTAL"), "computed");
  assert.deepEqual([rec.quality, rec.updated, rec.source], ["estimated", before.updated, before.source]);
  assert.ok(rec.quality_updated);
});

test("store: an exported Dakhla brought back in keeps its sources", () => {
  const copy = importCity(exported());
  assert.notEqual(copy.id, "dakhla");
  assert.equal(copy.sources, undefined);
  assert.equal(kind(copy, "VAR_POP_TOTAL"), "computed");
  // and a copy of the copy
  const again = importCity(JSON.parse(JSON.stringify({ ...copy, sources: sourcesFor(copy) })));
  assert.equal(kind(again, "VAR_POP_TOTAL"), "computed");
});

test("store: a number changed inside the file is not credited to the provider", () => {
  const data = exported();
  data.values["2024"].DK01.VAR_POP_TOTAL.value += 1;
  const copy = importCity(data);
  assert.equal(kind(copy, "VAR_POP_TOTAL"), "edited");
  assert.equal(kind(copy, "VAR_POP_TOTAL", "DK02"), "computed");
});

test("store: a file that names no known city claims no source", () => {
  const data = exported();
  delete data.sources;
  data.source_city = "somewhere";
  const copy = importCity(data);
  assert.equal(copy.source_city, undefined);
  assert.equal(sourcesFor(copy), null);
});

test("store: a workspace edited under an earlier release gets the current source wording, its own edits get none", async () => {
  const old = JSON.parse(file("data/seed_workspace.json"));
  old.seedRevision = "earlier";
  const c = old.cities.find((x) => x.id === "dakhla");
  c.edited = true; c.seeded = true;
  const vals = c.values["2024"].DK01;
  const wording = vals.VAR_GREEN_SPACE_SQM.source;
  vals.VAR_GREEN_SPACE_SQM.source = "An earlier wording";
  Object.assign(vals.VAR_POP_TOTAL, { value: 7, updated: "2026-12-01" });            // typed, but still labelled
  Object.assign(vals.VAR_URBAN_AREA_SQKM, { quality: "estimated", updated: "2026-12-01" });   // only its quality mark
  localStorage.setItem("uo_workspace", JSON.stringify(old));
  const fresh = await import("../../../js/core/store.js?earlier");
  await fresh.loadWorkspace();
  const now = fresh.city("dakhla");
  assert.equal(at(now, "VAR_GREEN_SPACE_SQM").source, wording);
  assert.deepEqual([at(now, "VAR_POP_TOTAL").value, at(now, "VAR_POP_TOTAL").source, kind(now, "VAR_POP_TOTAL")], [7, "", "edited"]);
  assert.deepEqual([at(now, "VAR_URBAN_AREA_SQKM").quality, kind(now, "VAR_URBAN_AREA_SQKM")], ["estimated", "computed"]);
});
