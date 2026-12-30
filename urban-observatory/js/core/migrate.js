/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Workspace schema migrations. Pure functions (no DOM, no storage) so they run
   in node tests too.

   v1 (single period, flat):
     city = { period, values: {varId: rec}, assignments: {varId: asg}, … }
   v2 (period × area keyed):
     city = { periods: [..], areas: [{id, level, name_ar, name_en, parent}],
              values: {period: {areaId: {varId: rec}}},   areaId "city" = city-wide
              assignments: {period: {varId: asg}}, … }
*/

export const WORKSPACE_VERSION = 2;
export const CITY_AREA = "city";

export function isCityV2(c) {
  return Boolean(c && Array.isArray(c.periods) && c.values && !("period" in c));
}

export function migrateCity(c) {
  if (!c || typeof c !== "object") return c;
  if (isCityV2(c)) {
    if (!Array.isArray(c.areas)) c.areas = [];
    return c;
  }
  const { period, values = {}, assignments = {}, ...rest } = c;
  const p = String(period || new Date().getFullYear());
  return {
    ...rest,
    targets: rest.targets || {},
    program: rest.program || [],
    agencies: rest.agencies || [],
    periods: [p],
    areas: [],
    assignments: { [p]: assignments },
    values: { [p]: { [CITY_AREA]: values } },
  };
}

export function migrateWorkspace(ws) {
  if (!ws || !Array.isArray(ws.cities)) return { version: WORKSPACE_VERSION, cities: [] };
  return { ...ws, version: WORKSPACE_VERSION, cities: ws.cities.map(migrateCity) };
}
