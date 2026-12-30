/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Constants + helpers shared by the city workspace tabs. */

export const REQUEST_STATUSES = ["not_started", "requested", "received", "validated", "approved"];
export const QUALITIES = ["validated", "estimated", "pending", "missing"];
export const AGENCY_TYPES = ["national_statistics", "municipal_department", "sector_authority", "utility", "ministry", "other"];

/* does the city view hold a usable value for this variable? */
export function hasVal(c, vid) {
  const rec = c.values[vid];
  return Boolean(rec && rec.value !== null && rec.value !== undefined && rec.quality !== "missing");
}

/* Stage stills: a picture of the city captured once from its 3D twin (labels hidden),
   2880×600, in assets/stage/<id>.jpg. Listed here so cities without one fall back to the
   drawn stage without a 404. Add the id when a new still is captured. */
const STAGE_STILLS = new Set(["dakhla"]);

export function cityStill(c) {
  return c && STAGE_STILLS.has(c.id) ? `assets/stage/${c.id}.jpg` : null;
}

/* the readiness verdict: [i18n key, status colour] from completeness + weak values */
export function readiness(summary) {
  const pct = summary.completeness;
  const weak = summary.qualityCounts.estimated + summary.qualityCounts.pending;
  if (pct >= 80) return weak > 0 ? ["rb_caveats", "var(--gold)"] : ["rb_ready", "var(--sage)"];
  if (pct >= 30) return ["rb_partial", "var(--gold)"];   // a work in progress, not a failure
  return ["rb_not_ready", "var(--coral)"];
}

/* which way is better for an indicator: its own direction, else the city's target */
export function directionOf(c, ind) {
  return ind.direction || c.targets?.[ind.id]?.direction || "";
}
