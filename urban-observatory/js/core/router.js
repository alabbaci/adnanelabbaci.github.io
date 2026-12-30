/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Hash router. Screen state that matters for sharing lives in the URL:
     #/city/<id>/<tab>?period=2023&area=centrum&sub=results
   so any view can be linked, bookmarked, or opened straight into a report.
   Pure parse/format helpers (testable in node) + thin browser wrappers. */

export function parseHash(hash) {
  const raw = String(hash || "").replace(/^#\/?/, "");
  const [path, qs = ""] = raw.split("?");
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  const query = Object.fromEntries(new URLSearchParams(qs));

  let route = { name: "overview" };
  if (parts[0] === "catalog") route = { name: "catalog" };
  else if (parts[0] === "indicator" && parts[1]) route = { name: "indicator", id: parts[1] };
  else if (parts[0] === "cities") route = { name: "cities" };
  else if (parts[0] === "compare") route = { name: "compare" };
  else if (parts[0] === "sources") route = parts[1] ? { name: "sources", id: parts[1] } : { name: "sources" };
  else if (parts[0] === "present" && parts[1]) route = { name: "present", id: parts[1] };
  else if (parts[0] === "city" && parts[1]) route = { name: "city", id: parts[1], tab: parts[2] || "dashboard" };
  return { ...route, query };
}

/* Identity of the *screen* (ignores query) — used to decide whether a hash change
   is navigation (scroll to top) or an in-place state change (keep scroll). */
export function screenKey(route) {
  return [route.name, route.id || "", route.tab || ""].join("/");
}

export function formatHash(route) {
  let path = "/";
  if (route.name === "catalog") path = "/catalog";
  else if (route.name === "indicator") path = `/indicator/${encodeURIComponent(route.id)}`;
  else if (route.name === "cities") path = "/cities";
  else if (route.name === "compare") path = "/compare";
  else if (route.name === "sources") path = route.id ? `/sources/${encodeURIComponent(route.id)}` : "/sources";
  else if (route.name === "present") path = `/present/${encodeURIComponent(route.id)}`;
  else if (route.name === "city") path = `/city/${encodeURIComponent(route.id)}/${route.tab || "dashboard"}`;
  const q = new URLSearchParams(
    Object.entries(route.query || {}).filter(([, v]) => v !== undefined && v !== null && v !== ""),
  ).toString();
  return `#${path}${q ? `?${q}` : ""}`;
}

/* ---------- browser wrappers ---------- */

export function currentRoute() {
  return parseHash(location.hash);
}

/* Link to a city screen, carrying the current period/area (sub resets per tab). */
export function cityHref(cityId, tab = "dashboard", query = {}) {
  const cur = currentRoute();
  const keep = cur.name === "city" && cur.id === cityId
    ? { period: cur.query.period, area: cur.query.area }
    : {};
  return formatHash({ name: "city", id: cityId, tab, query: { ...keep, ...query } });
}

/* Same as setQuery but without a navigation: rewrites the URL in place (no history
   entry, no hashchange). For live views that already applied the change themselves. */
export function replaceQuery(patch) {
  const cur = currentRoute();
  history.replaceState(history.state, "", formatHash({ ...cur, query: { ...cur.query, ...patch } }));
}

/* Patch the current route's query (null/"" removes a key). */
export function setQuery(patch) {
  const cur = currentRoute();
  location.hash = formatHash({ ...cur, query: { ...cur.query, ...patch } });
}
