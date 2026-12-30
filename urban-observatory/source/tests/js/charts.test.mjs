/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Unit tests for the pure scale helpers in js/ui/charts.js (no DOM needed).
   Run: node --test tests/js/ */

import { test } from "node:test";
import assert from "node:assert/strict";

// charts.js → dom.js → i18n.js reads the saved language at load; give it a minimal browser shell
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
globalThis.document ??= { documentElement: {}, title: "" };
const { niceTicks, deltaTone } = await import("../../../js/ui/charts.js");

test("niceTicks: round 1-2-5 steps that cover the data, at most n", () => {
  assert.deepEqual(niceTicks(863318, 941613), [850000, 900000, 950000]);
  assert.deepEqual(niceTicks(98.2, 99), [98, 98.5, 99]);
  assert.deepEqual(niceTicks(5640, 6294), [5500, 6000, 6500]);
  assert.deepEqual(niceTicks(51.4, 54.1), [50, 52, 54, 56]);
  for (const [lo, hi, n] of [[0, 1, 4], [-3.2, 7.9, 4], [0.0012, 0.0049, 3], [1830, 932579, 5], [12, 12.4, 4]]) {
    const t = niceTicks(lo, hi, n);
    assert.ok(t.length >= 2 && t.length <= n, `${lo}..${hi}: ${t}`);
    assert.ok(t[0] <= lo && t[t.length - 1] >= hi, `${lo}..${hi} covered by ${t}`);
    const step = t[1] - t[0];
    const m = step / Math.pow(10, Math.floor(Math.log10(step) + 1e-9));
    assert.ok([1, 2, 5].some((k) => Math.abs(m - k) < 1e-6), `step ${step} is 1-2-5`);
  }
});

test("niceTicks: flat and reversed input", () => {
  assert.deepEqual(niceTicks(5, 5), [4.5, 5, 5.5]);
  assert.deepEqual(niceTicks(0, 0), [-1, 0, 1]);
  assert.deepEqual(niceTicks(10, 0), niceTicks(0, 10));
  assert.deepEqual(niceTicks(NaN, 3), []);
});

test("deltaTone: goodness = sign(delta) × direction", () => {
  assert.equal(deltaTone(2, "higher_is_better"), "good");
  assert.equal(deltaTone(-2, "higher_is_better"), "bad");
  assert.equal(deltaTone(2, "lower_is_better"), "bad");
  assert.equal(deltaTone(-0.4, "lower_is_better"), "good");
  assert.equal(deltaTone(3, "target_band"), "neutral");
  assert.equal(deltaTone(3, undefined), "neutral");
  assert.equal(deltaTone(0, "higher_is_better"), "neutral");
  assert.equal(deltaTone(null, "higher_is_better"), "neutral");
  assert.equal(deltaTone(5, -1), "bad");
  assert.equal(deltaTone(5, 1), "good");
});
