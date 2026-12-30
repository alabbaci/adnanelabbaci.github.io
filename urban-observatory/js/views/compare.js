/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Compare — 2 to 4 places side by side on the same indicators. A place is a whole
   city ("dakhla") or one of its districts ("dakhla:DK01"); each uses its own
   latest reporting period. Selection lives in the URL: #/compare?p=dakhla:DK01,dakhla
   Layout: page head + fact rail · the atlas (legend of places beside a locator map that
   also picks districts) · one dot-and-bar plot per shared indicator. */

import { t, pick, fmtNum, getLang } from "../core/i18n.js";
import { showcaseCities, storyCity } from "./story.js";
import { indicator, unitLabel } from "../core/data.js";
import { city, cityView, latestPeriod } from "../core/store.js";
import { computeIndicator } from "../core/engine.js";
import { currentRoute, setQuery } from "../core/router.js";
import { indicatorOrigin } from "../core/sources.js";
import { originTag, sourcesHref } from "../ui/provenance.js";
import { h, fill, pageHead, emptyState, codeTag, icon, num, fmtRange, toast } from "../ui/dom.js";

const MAX_PLACES = 4;

/* districts and the whole city can differ: a district's population is published, the city's is summed here */
function originTags(ind, cells) {
  const seen = new Map();
  for (const { p, value } of cells) {
    if (value === null) continue;
    const o = indicatorOrigin(p.c, ind, p.area ? p.area.id : "city", { values: p.view.values, period: p.period });
    if (o) seen.set(`${p.kind}|${o.kind}`, { kind: p.kind, o });
  }
  const all = [...seen.values()];
  const mixed = new Set(all.map((x) => x.o.kind)).size > 1;
  if (!mixed) return all.length ? [originTag(all[0].o, ind)] : [];
  return all.map(({ kind, o }) => originTag(o, ind, t(kind === "area" ? "o_in_area" : "o_in_city", { o: t(`o_${o.kind}`) })));
}

// a value more than OFF_SCALE× the next one runs off its axis (cut bar, value printed);
// the axis then ends at AXIS_END % of the track, leaving the cut zone beyond it
const OFF_SCALE = 6;
const AXIS_END = 86;

/* each place keeps its colour (--viz-1..4) while it stays in the comparison:
   removing one place never repaints the others */
const slots = new Map();
function assignSlots(keys) {
  for (const k of [...slots.keys()]) if (!keys.includes(k)) slots.delete(k);
  const used = new Set(slots.values());
  for (const k of keys) {
    if (slots.has(k)) continue;
    let s = 1;
    while (used.has(s)) s += 1;
    slots.set(k, s);
    used.add(s);
  }
}

function parsePlace(key) {
  const [cid, aid] = key.split(":");
  const c = city(cid);
  if (!c) return null;
  const area = aid ? c.areas.find((a) => a.id === aid) : null;
  if (aid && !area) return null;
  const period = latestPeriod(c);
  return {
    key, c, area, period,
    kind: area ? "area" : "city",
    name: area ? pick(area) : pick(c),
    view: cityView(c, period, area ? area.id : null),
  };
}

/* a meaningful first view: densest district, least dense district, and the city */
function defaultKeys() {
  const withAreas = showcaseCities().find((c) => c.areas?.length);
  if (!withAreas) return showcaseCities().slice(0, 3).map((c) => c.id);
  const ind = indicator("ind_obs_pop_002");
  const p = latestPeriod(withAreas);
  const ranked = withAreas.areas
    .map((a) => ({ a, r: ind ? computeIndicator(ind, cityView(withAreas, p, a.id).values) : null }))
    .filter((x) => x.r?.status === "computed")
    .sort((x, y) => y.r.value - x.r.value);
  if (ranked.length < 2) return [withAreas.id];
  return [`${withAreas.id}:${ranked[0].a.id}`, `${withAreas.id}:${ranked[ranked.length - 1].a.id}`, withAreas.id];
}

/* an emptied list stays empty ("none" parses to no place) instead of falling back to the default */
function setPlaces(keys) {
  setQuery({ p: keys.join(",") || "none" });
}

/* ---------------- the shared axis ---------------- */

/* a round domain [lo, hi] with 3–5 ticks (1-2-2.5-5 steps) */
function niceDomain(lo, hi) {
  if (hi === lo) hi = lo + 1;
  const raw = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  const a = Math.floor(lo / step) * step;
  const b = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let i = 0; a + i * step <= b + step / 2; i += 1) ticks.push(+(a + i * step).toPrecision(12));
  return { lo: a, hi: b, ticks };
}

/* One indicator's axis: 0 → a round maximum, shared by every place. When the top values sit far
   above the rest (×OFF_SCALE) the axis is set by the rest and those run off it, cut, with the value
   printed, so 1,830 and 72,298 stay readable beside a city total of 932,579. Never cuts the majority. */
function scaleFor(values) {
  const v = values.filter((x) => x !== null);
  let off = Infinity;   // values above this run off the axis
  if (!v.some((x) => x < 0)) {
    const s = [...v].sort((a, b) => b - a);
    const i = s.findIndex((x, j) => j < s.length - 1 && s[j + 1] > 0 && x > OFF_SCALE * s[j + 1]);
    if (i >= 0 && i + 1 <= s.length - i - 1) off = s[i + 1];
  }
  const inAxis = v.filter((x) => x <= off);
  const { lo, hi, ticks } = niceDomain(Math.min(0, ...inAxis), Math.max(0, ...inAxis));
  const end = off < Infinity ? AXIS_END : 100;
  return { off, end, hi, ticks, pos: (x) => (x > off ? 100 : ((x - lo) / (hi - lo)) * end) };
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const tickText = (x) => (Math.abs(x) >= 10000 ? compact.format(x) : fmtNum(x));

/* precision follows magnitude: 932,579 · 265.1 · 1.97; percentages keep one decimal */
function valueEl(v, unitId) {
  const a = Math.abs(v);
  if (unitId === "percent") return num(v, "%", { digits: 1 });
  return num(v, null, { digits: a >= 1000 ? 0 : a >= 10 ? 1 : 2 });
}

/* ---------------- indicator rows (the union of programs, kept when ≥ 2 places compute) ---------------- */

function indicatorRows(places) {
  const out = [];
  for (const id of new Set(places.flatMap((p) => p.c.program))) {
    const ind = indicator(id);
    if (!ind?.formula?.expression || JSON.stringify(ind.formula.expression).includes("completeness_pct")) continue;
    const unitId = ind.formula.output_unit || ind.unit;
    const cells = places.map((p) => {
      const r = p.c.program.includes(id) ? computeIndicator(ind, p.view.values) : null;
      if (r?.status !== "computed") return { p, value: null };
      return { p, value: r.value };
    });
    if (cells.filter((x) => x.value !== null).length < 2) continue;
    out.push({ ind, unitId, cells, scale: scaleFor(cells.map((x) => x.value)) });
  }
  return out;
}

/* ---------------- the dot-and-bar plot ---------------- */

const DIRS = { higher_is_better: "up", lower_is_better: "down", target_band: "band" };

function plotRow({ p, value }, sc, unitId) {
  const ok = value !== null;
  const at = ok ? sc.pos(value) : 0;
  const zero = sc.pos(0);
  const cut = ok && value > sc.off;
  return h("div", {
    class: `cc-row is-${p.kind}${cut ? " is-cut" : ""}${ok ? "" : " is-na"}`, style: `--pc:${p.color}`, role: "listitem",
  },
    h("span", { class: "cc-place", title: p.name }, p.name),
    h("div", { class: "cc-track" },
      sc.ticks.map((tk) => h("i", { class: `cc-tick${tk === 0 ? " is-zero" : ""}`, style: `--x:${sc.pos(tk)}%` })),
      ok ? h("i", { class: "cc-bar", style: `--a:${Math.min(zero, at)}%;--b:${Math.max(zero, at)}%` }) : null,
      cut ? h("i", { class: "cc-cut", style: `--x:${sc.end + (100 - sc.end) * 0.4}%` }) : null,
      ok ? h("i", { class: "cc-mark", style: `--x:${at}%` }) : null,
      h("span", {
        class: "cc-val", style: `--x:${at}%`,
        title: cut ? t("cmp_off_hint", { max: fmtNum(sc.hi) }) : ok ? null : t("cmp_na"),
      }, ok ? valueEl(value, unitId) : "—")));
}

function plotCard({ ind, unitId, cells, scale: sc }, lang) {
  const dir = DIRS[ind.direction];
  return h("article", { class: "card cmp-card" },
    h("header", { class: "cc-head" },
      h("div", { class: "cc-title" },
        h("a", { class: "cc-name", href: `#/indicator/${encodeURIComponent(ind.id)}` }, pick(ind)),
        h("div", { class: "cc-meta" },
          h("span", {}, unitId === "percent" ? t("cmp_unit_pct") : unitLabel(unitId, lang)),
          dir ? h("span", { class: `cc-dir is-${dir}` }, t(`cmp_dir_${dir}`)) : null,
          originTags(ind, cells))),
      ind.code ? codeTag(ind.code) : null),
    h("div", { class: "cc-plot", role: "list" },
      cells.map((x) => plotRow(x, sc, unitId)),
      h("div", { class: "cc-row cc-axis", "aria-hidden": "true" },
        h("span", { class: "cc-place" }),
        h("div", { class: "cc-track" },
          // the span (page direction) is positioned; the bdi inside keeps the figure LTR
          sc.ticks.map((tk) => h("span", { style: `--x:${sc.pos(tk)}%` }, h("bdi", { class: "num", dir: "ltr" }, tickText(tk))))))));
}

/* what the marks mean: marker shape = kind of place, cut bar, small-population flag */
function plotKey(rows) {
  const cells = rows.flatMap((r) => r.cells);
  const kinds = new Set(cells.map((x) => x.p.kind));
  return h("ul", { class: "cmp-key" },
    kinds.has("area") ? h("li", {}, h("i", { class: "ck-mark is-area" }), t("cmp_key_area")) : null,
    kinds.has("city") ? h("li", {}, h("i", { class: "ck-mark is-city" }), t("cmp_kind_city")) : null,
    rows.some((r) => r.cells.some((x) => x.value !== null && x.value > r.scale.off))
      ? h("li", {}, h("i", { class: "ck-cut" }), t("cmp_key_off")) : null);
}

/* ---------------- the atlas: legend of places + locator map ---------------- */

const geoCache = new Map();
function loadAreas(url) {
  if (!geoCache.has(url)) {
    geoCache.set(url, fetch(url).then((r) => {
      if (!r.ok) throw new Error(`areas ${r.status}`);
      return r.json();
    }).catch((err) => { geoCache.delete(url); throw err; }));
  }
  return geoCache.get(url);
}

const NS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

/* the districts of one city as SVG paths (equirectangular, cos-lat corrected) */
function districtPaths(fc) {
  const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const f of fc.features) for (const poly of polys(f.geometry)) for (const [x, y] of poly[0]) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  const kx = Math.cos(((y0 + y1) / 2) * Math.PI / 180);
  const W = 1000;
  const H = Math.max(1, Math.round((W * (y1 - y0)) / ((x1 - x0) * kx)));
  const px = (x) => (((x - x0) / (x1 - x0)) * W).toFixed(1);
  const py = (y) => (((y1 - y) / (y1 - y0)) * H).toFixed(1);
  const paths = fc.features.map((f) => ({
    id: f.properties?.id,
    d: polys(f.geometry).flatMap((poly) => poly.map((ring) => ring.map(([x, y], j) => `${j ? "L" : "M"}${px(x)} ${py(y)}`).join("") + "Z")).join(""),
  }));
  return { W, H, paths };
}

/* The locator map: one city's districts; the compared ones in their colour, the whole city as a halo.
   Persistent across in-place updates so fills cross-fade. Clicking a district toggles it. */
function locator(onPick) {
  const host = h("div", { class: "cmp-map" });
  let cityId;   // undefined until the first set(), so a first city without a map still marks .no-map
  let byId = new Map();
  let svg = null;
  let current = [];

  function paint() {
    if (!svg) return;
    const sel = new Map(current.filter((p) => p.c.id === cityId).map((p) => [p.area ? p.area.id : "*", p]));
    const whole = sel.get("*");
    svg.classList.toggle("has-city", Boolean(whole));
    if (whole) svg.style.setProperty("--city-c", whole.color);
    const top = svg.querySelector(".cm-areas");
    for (const [id, path] of byId) {
      const p = sel.get(id);
      path.classList.toggle("is-on", Boolean(p));
      if (p) { path.style.setProperty("--pc", p.color); top.appendChild(path); }   // the selection's outline draws on top
      else path.style.removeProperty("--pc");
    }
  }

  function build(c, fc) {
    const { W, H, paths } = districtPaths(fc);
    const names = new Map(c.areas.map((a) => [a.id, pick(a)]));
    svg = svgEl("svg", { viewBox: `-14 -14 ${W + 28} ${H + 28}`, "aria-hidden": "true" });
    const halo = svgEl("g", { class: "cm-halo" });
    const areas = svgEl("g", { class: "cm-areas" });
    byId = new Map();
    for (const { id, d } of paths) {
      halo.appendChild(svgEl("path", { d }));
      const path = svgEl("path", { d });
      if (names.has(id)) {
        const title = svgEl("title");
        title.textContent = names.get(id);
        path.appendChild(title);
        path.classList.add("is-pick");
        path.addEventListener("click", () => onPick(`${c.id}:${id}`));
        byId.set(id, path);
      }
      areas.appendChild(path);
    }
    svg.append(halo, areas);
    fill(host, svg, h("div", { class: "cm-caption" }, h("b", {}, pick(c)), " · ", num(c.areas.length), " ", t("fact_districts")));
    paint();
  }

  return {
    el: host,
    /* c: the city to show (null hides the map); places: the current selection */
    set(c, places) {
      current = places;
      const id = c?.geo?.areas_url ? c.id : null;
      if (id === cityId) { paint(); return; }
      cityId = id;
      svg = null;
      fill(host);
      host.closest(".cmp-atlas")?.classList.toggle("no-map", !id);
      if (!id) return;
      loadAreas(c.geo.areas_url)
        .then((fc) => { if (cityId === id) build(c, fc); })
        .catch(() => { if (cityId === id) host.closest(".cmp-atlas")?.classList.add("no-map"); });
    },
  };
}

function legendItem(p, onRemove) {
  return h("li", { class: `cmp-place is-${p.kind}`, style: `--pc:${p.color}` },
    h("i", { class: "cp-mark" }),
    h("div", { class: "cp-text" },
      h("b", {}, p.name),
      h("span", { class: "cp-meta" },
        p.area ? t("cmp_kind_area", { city: pick(p.c) }) : [t("cmp_kind_city"), pick(p.c, "country") ? ` · ${pick(p.c, "country")}` : ""].join(""),
        " · ", fmtRange(p.period))),
    h("button", {
      class: "icon-btn", type: "button", title: t("cmp_remove"), "aria-label": `${t("cmp_remove")}: ${p.name}`,
      onclick: () => onRemove(p.key),
    }, icon("close")));
}

function addChip(places, keys) {
  const full = places.length >= MAX_PLACES;
  return h("li", { class: `cmp-add chev${full ? " is-full" : ""}` },
    icon("plus"),
    h("select", {
      "aria-label": t("cmp_add"), disabled: full,
      onchange: (e) => { if (e.target.value) setPlaces([...places.map((p) => p.key), e.target.value]); },
    },
      h("option", { value: "" }, full ? t("cmp_max", { n: MAX_PLACES }) : t("cmp_add")),
      showcaseCities().map((c) => h("optgroup", { label: pick(c) },
        h("option", { value: c.id, disabled: keys.includes(c.id) }, `${pick(c)} — ${t("cmp_whole_city")}`),
        (c.areas || []).map((a) => h("option", { value: `${c.id}:${a.id}`, disabled: keys.includes(`${c.id}:${a.id}`) }, pick(a)))))));
}

/* ---------------- screen ---------------- */

export function renderCompare() {
  const root = h("div", { class: "screen stagger cmp-screen" });
  let shown = [];   // the keys on screen (the default selection has none in the URL)
  const toggle = (key) => {
    if (shown.includes(key)) setPlaces(shown.filter((k) => k !== key));
    else if (shown.length >= MAX_PLACES) toast(t("cmp_max", { n: MAX_PLACES }), "warn");
    else setPlaces([...shown, key]);
  };
  const map = locator(toggle);
  const legend = h("div", { class: "cmp-legend" });
  const atlas = h("section", { class: "card cmp-atlas" }, legend, h("div", { class: "cmp-well" }, map.el));

  function draw() {
    const lang = getLang();
    const q = currentRoute().query.p;
    const keys = [...new Set((q ? q.split(",") : defaultKeys()).filter(Boolean))].slice(0, MAX_PLACES);
    const places = keys.map(parsePlace).filter(Boolean);
    shown = places.map((p) => p.key);
    assignSlots(shown);
    for (const p of places) p.color = `var(--viz-${slots.get(p.key)})`;
    const rows = places.length >= 2 ? indicatorRows(places) : [];
    const cityNames = [...new Set(places.map((p) => pick(p.c)))];
    const periods = places.map((p) => Number(p.period)).filter(Number.isFinite);

    fill(legend,
      h("div", { class: "cl-head" },
        h("span", { class: "cl-title" }, t("cmp_places")),
        h("span", { class: "cl-count" }, t("of_n", { a: places.length, b: MAX_PLACES }))),
      h("ul", { class: "cl-list" },
        places.map((p) => legendItem(p, (key) => setPlaces(places.filter((x) => x.key !== key).map((x) => x.key)))),
        addChip(places, keys)),
      h("p", { class: "cl-hint" }, icon("info"), t("cmp_map_hint")));
    map.set(places.find((p) => p.c.geo)?.c || storyCity(), places);

    fill(root,
      pageHead({
        eyebrow: cityNames.length ? cityNames : t("nav_compare"),
        title: t("cmp_title"),
        sub: t("cmp_sub"),
        facts: places.length >= 2 ? [
          { value: places.length, label: t("fact_places") },
          { value: rows.length, label: t("fact_shared") },
          periods.length ? { value: fmtRange(Math.min(...periods), Math.max(...periods)), label: t("fact_latest") } : null,
        ] : null,
      }),
      atlas,
      places.length < 2
        ? emptyState({
          icon: "compare", title: t("cmp_empty"), sub: t("cmp_empty_sub"),
          action: h("button", { class: "btn primary", type: "button", onclick: () => setPlaces(defaultKeys()) }, t("cmp_suggest")),
        })
        : rows.length
          ? h("section", { class: "cmp-results" },
            h("div", { class: "cmp-sec-head" }, h("h2", { class: "section-title" }, t("cmp_shared")), plotKey(rows)),
            h("div", { class: "cmp-grid" }, rows.map((r) => plotCard(r, lang))),
            h("p", { class: "cmp-note" }, t("cmp_note"), " ", h("a", { href: sourcesHref() }, t("src_title"))))
          : emptyState({ icon: "chart", title: t("cmp_nothing") }));
  }

  draw();
  // a new selection redraws in place: no entrance motion, the map's fills cross-fade
  return { el: root, update: () => { root.classList.add("is-live"); draw(); } };
}
