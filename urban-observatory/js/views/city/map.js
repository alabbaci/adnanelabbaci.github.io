/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* City workspace — district view (the demo's showpiece).

   ONE place, and the data beside it. The stage is the real city (the simulation, or the
   geographic map) and it never turns into a chart. The data lives in linked panels next
   to it: a small clay data model (heights, colours, lenses, the ranking race), the
   ranking list, the district card. Hover and selection travel between all of them.
   - main engine: "twin" (three.js simulation, default) or "map" (MapLibre),
   - side engine: the data model (three.js, model-engine.js) in its own small panel.
   The engines only draw; this file owns the data, the story and the UI.

   Encoding rules (from the research pass): one indicator at a time; colour = rank on
   one ramp; height only for amount-like indicators (people, density) — rates
   (%, per capita, concentrations) stay flat so height never misleads; the selected
   district stays lit while the rest dim; names/values are written on the model.

   Live view: returns { el, api, update, destroy } so data edits and period/indicator
   changes animate the existing scene instead of rebuilding it. */

import { t, pick, fmtNum, getLang } from "../../core/i18n.js";
import { indicator, unitLabel } from "../../core/data.js";
import { cityView } from "../../core/store.js";
import { computeIndicator } from "../../core/engine.js";
import { cityHref, replaceQuery } from "../../core/router.js";
import { h, fill, getTheme } from "../../ui/dom.js";
import { rampFor, rampAt, classBreaks, classColors, fixedScale, fixedClasses, AMOUNT_UNITS, unitOfInd } from "../../ui/ramps.js";
import { sparkline } from "../../ui/charts.js";
import { startPresentation } from "../present.js";
import { seriesFor, computedPoints, change } from "../../core/series.js";
import { indicatorOrigin, comparisonNotes } from "../../core/sources.js";
import { originTag, originText, compareNote, sourcesHref } from "../../ui/provenance.js";

const MIN_SHARE = 0.06;    // lowest district still shows as a low block
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const GLOBE_SEEN = new Set(); // cities whose globe fly-in (map engine) already played this session
/* per-capita indicators: a tiny population makes the ratio unstable — flagged, never hidden */
const PER_CAPITA_UNITS = new Set(["sqm_per_person", "per_100k_people", "percent"]);
const LOW_BASE_POP = 5000;
const POP_VAR = "VAR_POP_TOTAL";
/* the real-city layer each indicator brings onto the model (see ui/engines/lenses.js) */
const LENS_BY_INDICATOR = {
  ind_obs_pop_001: "buildings", ind_obs_pop_002: "buildings",
  ind_obs_grn_001: "parks", ind_obs_trn_001: "transit", ind_obs_air_001: "air",
};

const geoCache = new Map(); // url -> Promise<FeatureCollection>
function loadAreas(url) {
  if (!geoCache.has(url)) {
    geoCache.set(url, fetch(url).then((r) => {
      if (!r.ok) throw new Error(`areas ${r.status}`);
      return r.json();
    }).catch((err) => { geoCache.delete(url); throw err; }));
  }
  return geoCache.get(url);
}

/* ---------------- data helpers ---------------- */

/* `c` everywhere below is a cityView; c.city is the full record (all periods/areas). */

/* program indicators worth mapping: computable for most districts in some period */
function mappableIndicators(c) {
  const out = [];
  for (const pid of c.program) {
    const ind = indicator(pid);
    if (!ind?.formula?.expression) continue;
    if (JSON.stringify(ind.formula.expression).includes("completeness_pct")) continue; // meta-indicator
    const ok = c.periods.some((p) => {
      let n = 0;
      for (const a of c.areas) if (computeIndicator(ind, cityView(c.city, p, a.id).values).status === "computed") n += 1;
      return n >= c.areas.length * 0.6;
    });
    if (ok) out.push(ind);
  }
  return out;
}

function districtResults(c, period, ind) {
  const byArea = {};
  const perCapita = PER_CAPITA_UNITS.has(unitOfInd(ind)) && ind.variables?.includes(POP_VAR);
  const lowBase = {};      // areaId → population, when the ratio stands on a small base
  let estimated = 0;       // computed districts whose inputs are not all validated
  for (const a of c.areas) {
    const values = cityView(c.city, period, a.id).values;
    const r = computeIndicator(ind, values);
    byArea[a.id] = r;
    if (r.status !== "computed") continue;
    if (r.quality && r.quality !== "validated") estimated += 1;
    const pop = values[POP_VAR]?.value;
    if (perCapita && Number.isFinite(pop) && pop < LOW_BASE_POP) lowBase[a.id] = pop;
  }
  const city = computeIndicator(ind, cityView(c.city, period).values);
  const vals = Object.values(byArea).filter((r) => r.status === "computed").map((r) => r.value);
  const ranked = Object.entries(byArea)
    .filter(([, r]) => r.status === "computed")
    .sort((a, b) => b[1].value - a[1].value)
    .map(([id]) => id);
  // colour = equal-count class of the value — or, for an indicator with a health reference
  // (PM2.5), the reference level it reaches
  const scale = fixedScale(ind);
  const classes = scale ? fixedClasses(scale) : classBreaks(vals);
  return {
    byArea, city, ranked, classes, estimated, lowBase,
    min: vals.length ? Math.min(...vals) : 0,
    max: vals.length ? Math.max(...vals) : 0,
  };
}

/* colour position of a computed value: its class, spread over the ramp */
function classT(d, value) {
  const k = d.classes.k;
  return k > 1 ? d.classes.classOf(value) / (k - 1) : 1;
}

/* a value written on the city: as many digits as the eye can use at a glance */
function fmtVal(v) {
  const a = Math.abs(v);
  return fmtNum(v, a >= 100 ? 0 : a >= 10 ? 1 : 2);
}

/* compact figure for a legend break: three significant digits, the same for every bound
   (23,400 · 8,990 · 265 — never 23,400 next to 8,989) */
function fmtBreak(v) {
  if (!v) return fmtNum(0, 0);
  const a = Math.abs(v);
  const mag = Math.floor(Math.log10(a));
  const step = Math.pow(10, mag - 2);
  const r = Math.round(v / step) * step;
  return fmtNum(r, Math.max(0, 2 - mag));
}

function unitOf(ind) {
  return unitLabel(ind.formula?.output_unit || ind.unit, getLang());
}


/* ================================================================ */

/* opts.present: chrome-less stage for the guided presentation (panels hidden, URL left
   alone); opts.story: the same, as the home page's scroll-driven backdrop (no
   interaction, room for the chapter cards); opts.onLive(api) fires once, when the
   first scene is up, handing the story/presentation a remote control. In both modes
   the simulation and the model engines are kept alive once built, so chapters can
   cut between them instantly.
   query.view = (default: the city with the data model beside it) | "rank" (the data model
   lined up as a ranking) | "map" (the geographic map on the stage). */
export function mapTab(c, summary, varsMap, query = {}, opts = {}) {
  const geo = c.geo;
  if (!geo?.areas_url || !c.areas?.length) {
    return h("div", { class: "empty", style: "padding:80px 24px" },
      h("div", { class: "empty-ico" }, "◎"),
      h("div", { class: "empty-title" }, t("map_no_spatial")),
      h("div", {}, t("map_no_spatial_sub")));
  }

  const lang = getLang();
  const theme = getTheme();
  const dark = theme === "dark";
  const story = Boolean(opts.story);
  const present = Boolean(opts.present) || story;
  const keep = present;                 // keep built engines (story / presentation)
  const hosts = new Map();              // kind → { engine, host }
  let liveOnce = false;
  let readyOnce = false;
  const S = {
    c, period: c.period, inds: mappableIndicators(c), ind: null, data: null,
    selected: null, hover: null, engine: null,
    kind: present ? (opts.startView || "twin") : (query.view === "map" ? "map" : "twin"),   // the stage: the city, or the map
    time: opts.startTime || null,   // simulation: "day" | "golden" | "night" | "cycle" (null = from the theme)
    arranged: query.view === "rank" ? "rank" : "map",   // the data model beside it: the map, or the districts lined up by rank
    mini: null, miniLive: false, miniOn: !present,     // the overview panel beside the stage (workspace only)
    lastView: null,                                    // what the stage's camera covers (the overview draws it)
    labelMode: present ? "none" : "auto",   // names on the stage: "auto" (top 3 + selection) | "all" | "none" (the story cues it)
    neutral: present,                          // the real city without an indicator on it (the story opens that way)
    live: false, orbitOn: !REDUCED, idleTimer: 0, playTimer: 0, playing: false, alive: true,
  };
  S.ind = S.inds.find((i) => i.id === query.ind) || S.inds.find((i) => i.id === "ind_obs_pop_002") || S.inds[0];
  /* an indicator measured only in some years opens on its latest year with district data,
     never on an empty map (a year asked for in the link is kept as it is) */
  const periodWithData = (ind, p) => {
    const enough = (q) => districtResults(c, q, ind).ranked.length >= c.areas.length * 0.6;
    if (enough(p)) return p;
    return [...c.periods].reverse().find(enough) || p;
  };
  if (!query.period) S.period = periodWithData(S.ind, S.period);
  const syncUrl = (patch) => { if (!present) replaceQuery(patch); };

  /* ---------- DOM ---------- */
  const canvas = h("div", { class: "map-canvas", dir: "ltr" });
  const ui = h("div", { class: "map-ui", dir: lang === "ar" ? "rtl" : "ltr" });
  // while the city builds: its districts drawn as a blueprint (the outlines arrive in a
  // moment, the 3D a little later), then the model fades up over it
  const blueprint = h("div", { class: "map-blueprint" });
  const loading = h("div", { class: "map-loading" }, blueprint, h("div", { class: "boot-mark" }), h("span", {}, t("map_loading")));
  loadAreas(geo.areas_url).then((fc) => { if (S.alive) blueprint.replaceChildren(blueprintSvg(fc)); }).catch(() => {});
  // the city is drawn from OpenStreetMap: where the foot that says so is hidden (the story, the
  // presentation, full screen) the credit stands on the stage
  const mapCredit = h("a", { class: "stage-osm", href: "https://www.openstreetmap.org/copyright", target: "_blank", rel: "noopener" },
    t("src_x_osm"), " · ", h("bdi", {}, "Overture Maps · Copernicus Sentinel"));
  const stage = h("div", { class: `map-stage${dark ? " is-dark" : ""}${present ? " is-present" : ""}${story ? " is-story" : ""}` }, canvas, ui, loading, mapCredit);
  const tooltip = h("div", { class: "map-tip", hidden: true });
  const headline = h("div", { class: "map-headline" });
  const indPanel = h("div", { class: "map-panel map-ind glass" });
  const sidePanel = h("div", { class: "map-panel map-side glass" });
  const timeline = h("div", { class: "map-panel map-time glass" });
  const notice = h("div", { class: "map-notice glass", hidden: true });
  const controls = h("div", { class: "map-controls" });
  const key = h("div", { class: "map-key", hidden: true });         // the story's colour key: what the glass's colours mean
  // the data model: a small clay model of the districts beside the city, linked to it
  const miniHead = h("div", { class: "mini-head" });
  const miniHost = h("div", { class: "mini-host", dir: "ltr" });
  const miniPanel = h("div", { class: "map-panel map-mini glass" }, miniHost, miniHead);
  // map navigation: zoom, turn, and a compass that points north and turns the view back to it
  const steer = (fn) => () => { if (!S.engine || !S.live) return; pauseOrbit(); fn(S.engine); scheduleOrbit(); };
  const navBtn = (icon, label, fn) => h("button", { class: "nav-ctl", type: "button", title: label, "aria-label": label, onclick: steer(fn), html: icon });
  const needle = h("span", { class: "compass-needle", html: ICON_NEEDLE });
  const navCtl = h("div", { class: "map-nav", role: "group", "aria-label": t("map_nav") },
    h("div", { class: "nav-pair" },
      navBtn(ICON_PLUS, t("map_zoom_in"), (e) => e.zoomBy?.(0.62)),
      navBtn(ICON_MINUS, t("map_zoom_out"), (e) => e.zoomBy?.(1.6))),
    h("div", { class: "nav-pair" },
      navBtn(ICON_TURN_L, t("map_turn_l"), (e) => e.turnBy?.(-Math.PI / 6)),
      h("button", {
        class: "nav-ctl compass", type: "button", title: t("map_north"), "aria-label": t("map_north"),
        onclick: steer((e) => { const hd = S.lastView?.heading || 0; e.turnBy?.(Math.atan2(Math.sin(hd), Math.cos(hd))); }),
      }, needle),
      navBtn(ICON_TURN_R, t("map_turn_r"), (e) => e.turnBy?.(Math.PI / 6))));
  const pointNorth = (hd) => { needle.style.transform = `rotate(${-hd}rad)`; };
  // one bar along the foot of the stage: navigation · time · view and tools
  const dock = h("div", { class: "map-dock" }, navCtl, timeline, controls);
  ui.append(headline, indPanel, miniPanel, sidePanel, dock, notice, key, tooltip);
  stage.classList.toggle("has-mini", S.miniOn);

  // under the stage: where the value on the city comes from, then whose data and map these are
  const footValue = h("p", { class: "mf-value" });
  const el = h("div", { class: "stack map-tab" }, stage,
    h("div", { class: "map-foot tiny muted" }, footValue,
      h("p", {}, t("map_source_note"), " ",
        h("a", { href: "https://www.openstreetmap.org/copyright", target: "_blank", rel: "noopener" }, t("src_x_osm")), " · ",
        h("bdi", {}, "OpenFreeMap"), " · ", h("bdi", {}, "OpenMapTiles"))));

  /* the place the panel speaks of: the chosen district, or the city */
  const originAt = (area) => indicatorOrigin(c, S.ind, area, { values: cityView(c.city, S.period, area).values, period: S.period });
  function renderFoot() {
    const o = originAt(S.selected || "city");
    fill(footValue, o ? [originTag(o, S.ind), " ", h("b", {}, pick(S.ind)), ": ", originText(o, S.ind) || t("src_as_published"), " ",
      h("a", { href: sourcesHref(S.ind.id) }, t("src_link"))] : []);
  }

  const isAmount = (ind) => AMOUNT_UNITS.has(ind.formula?.output_unit || ind.unit);
  const areaName = (id) => pick(c.areas.find((a) => a.id === id));

  /* ---------- panels ---------- */

  /* what the scene shows right now: indicator, one plain sentence, the colour scale */
  function renderHeadline() {
    const d = S.data;
    if (!d?.ranked.length) { fill(headline); return; }
    // the headline names a district people live in: a ratio on a small base stays on the map, flagged
    const top = d.ranked.find((id) => !(id in d.lowBase)) ?? d.ranked[0];
    fill(headline,
      // the indicator title doubles as the switcher (one card instead of a bar + a card)
      h("button", {
        class: `mh-switch${S.pickerOpen ? " open" : ""}`, "aria-expanded": S.pickerOpen ? "true" : "false",
        onclick: () => { S.pickerOpen = !S.pickerOpen; renderHeadline(); },
      }, h("span", { class: "dot", style: `background:${rampFor(S.ind)[3]}` }), pick(S.ind),
        h("span", { class: "num mh-year" }, S.period), h("span", { class: "mh-chev", "aria-hidden": "true" }, "▾")),
      S.pickerOpen ? h("div", { class: "map-ind-list", role: "radiogroup", "aria-label": t("map_pick_indicator") },
        S.inds.map((ind) => h("button", {
          class: `map-ind-btn${ind.id === S.ind.id ? " on" : ""}`,
          role: "radio", "aria-checked": ind.id === S.ind.id ? "true" : "false",
          onclick: () => { S.pickerOpen = false; setIndicator(ind.id); },
        }, h("span", { class: "dot", style: `background:${rampFor(ind)[3]}` }), pick(ind)))) : null,
      h("div", { class: "mh-line" }, t("map_headline", {
        top: areaName(top), v: fmtVal(d.byArea[top].value), unit: unitOf(S.ind),
      })),
      legend(d));
  }

  /* the colour key: one swatch per class, the class bounds between them */
  function legend(d) {
    const ramp = rampFor(S.ind);
    const k = d.classes.k;
    const cols = classColors(ramp, k);
    const bounds = d.classes.bounds || [d.min, ...d.classes.breaks, d.max];
    return h("div", { class: "map-legend" },
      h("div", { class: "ml-classes" }, cols.map((col) => h("span", { style: `background:${col}` }))),
      h("div", { class: "ml-breaks num", style: `--n:${bounds.length}` }, bounds.map((b, i) => h("span", { style: `--i:${i}` }, fmtBreak(b)))),
      d.city?.status === "computed"
        ? h("div", { class: "ml-city" }, h("span", {}, t("map_city_value")),
            h("b", { class: "num" }, `${fmtVal(d.city.value)} ${unitOf(S.ind)}`))
        : null);
  }

  function renderIndPanel() {
    fill(indPanel, 
      h("div", { class: "map-kicker" }, `${pick(c)} · ${t("map_districts", { n: c.areas.length })}`),
      h("div", { class: "map-ind-list", role: "radiogroup", "aria-label": t("map_pick_indicator") },
        S.inds.map((ind) => h("button", {
          class: `map-ind-btn${ind.id === S.ind.id ? " on" : ""}`,
          role: "radio", "aria-checked": ind.id === S.ind.id ? "true" : "false",
          onclick: () => setIndicator(ind.id),
        }, h("span", { class: "dot", style: `background:${rampFor(ind)[3]}` }), pick(ind)))));
  }

  function renderSide() {
    const d = S.data;
    if (S.selected && d) return renderDetail(S.selected);
    const max = d?.max || 1;
    fill(sidePanel, 
      h("div", { class: "map-side-head" },
        h("div", { class: "map-kicker" }, t("map_rank_title")),
        h("div", { class: "map-side-sub" }, pick(S.ind))),
      h("div", { class: "map-rank" },
        (d?.ranked || []).map((id, i) => {
          const r = d.byArea[id];
          return h("button", {
            class: `rank-row${S.hover === id ? " hot" : ""}`, "data-id": id,
            onmouseenter: () => setHover(id), onmouseleave: () => setHover(null),
            onclick: () => select(id),
          },
            h("span", { class: "rk num" }, String(i + 1)),
            h("span", { class: "rn" }, areaName(id)),
            h("span", { class: "rv num" }, fmtVal(r.value)),
            h("span", { class: "rb" }, h("i", { style: `width:${Math.max(3, (r.value / max) * 100)}%; background:${colorOf(r.value)}` })));
        })));
  }

  /* the class colour of a value (what the model shows) */
  function colorOf(value) {
    return rampAt(rampFor(S.ind), classT(S.data, value));
  }

  function renderDetail(id) {
    const a = c.areas.find((x) => x.id === id);
    const d = S.data;
    const r = d.byArea[id];
    const rank = d.ranked.indexOf(id) + 1;
    const cityVal = d.city.status === "computed" ? d.city.value : null;
    const delta = r.status === "computed" && cityVal ? ((r.value - cityVal) / cityVal) * 100 : null;
    const rows = S.inds.map((ind) => {
      const dd = districtResults(c, S.period, ind);
      const rr = dd.byArea[id];
      const ok = rr.status === "computed";
      return h("button", { class: `det-ind${ind.id === S.ind.id ? " on" : ""}`, onclick: () => setIndicator(ind.id) },
        h("span", { class: "di-name" }, pick(ind)),
        h("span", { class: "di-val num" }, ok ? fmtVal(rr.value) : "—"),
        h("span", { class: "di-bar" }, h("i", { style: `width:${ok && dd.max ? Math.max(3, (rr.value / dd.max) * 100) : 0}%; background:${rampFor(ind)[3]}` })),
        ok ? h("span", { class: "di-rank num" }, `#${dd.ranked.indexOf(id) + 1}`) : h("span", {}));
    });
    fill(sidePanel, 
      h("button", { class: "det-back", onclick: () => select(null) },
        h("span", { html: getLang() === "ar" ? "&#8594;" : "&#8592;" }), t("map_all_districts")),
      h("div", { class: "det-name" }, pick(a)),
      h("div", { class: "det-borough" }, `${pick(a, "borough")} · ${S.period}`),
      h("div", { class: "det-hero" },
        h("div", { class: "det-value num" }, r.status === "computed" ? fmtVal(r.value) : "—"),
        h("div", { class: "det-unit" }, unitOf(S.ind)),
        h("div", { class: "det-meta" },
          rank ? h("span", { class: "det-rank" }, t("map_rank_of", { r: rank, n: d.ranked.length })) : null,
          delta !== null ? h("span", { class: `det-delta ${delta >= 0 ? "up" : "down"}` },
            `${delta >= 0 ? "▲" : "▼"} ${fmtNum(Math.abs(delta), 1)}% ${t("map_vs_city")}`) : null,
          r.status === "computed" ? originTag(originAt(id), S.ind) : null),
        districtTrend(id)),
      h("div", { class: "map-kicker", style: "margin-top:14px" }, t("map_district_indicators")),
      h("div", { class: "det-list" }, rows),
      h("a", { class: "btn primary sm det-cta", href: cityHref(c.id, "dashboard", { area: id, period: S.period }) },
        t("map_open_dashboard")));
  }

  /* the district's path through the years for the selected indicator */
  function districtTrend(id) {
    const pts = seriesFor(c.city, S.ind, id);
    if (computedPoints(pts).length < 2) return null;
    const ch = change(pts);
    return h("div", { class: "det-trend" },
      sparkline(pts, { width: 150, height: 34, color: rampFor(S.ind)[2] }),
      ch.pct !== null ? h("span", { class: `det-delta ${ch.abs >= 0 ? "up" : "down"}` },
        `${ch.abs >= 0 ? "▲" : "▼"} ${fmtNum(Math.abs(ch.pct), 1)}% ${t("tr_since", { p: ch.from.period })}`) : null,
      ch.pct !== null ? compareNote(comparisonNotes(c, S.ind, ch.from.period, ch.to.period, id)) : null);
  }

  function renderTimeline() {
    if (c.periods.length < 2) { timeline.hidden = true; return; }
    timeline.hidden = false;
    fill(timeline, 
      h("button", {
        class: `play-btn${S.playing ? " on" : ""}`, "aria-label": S.playing ? t("map_pause") : t("map_play"), title: S.playing ? t("map_pause") : t("map_play"),
        onclick: () => (S.playing ? stopPlay() : startPlay()),
      }, S.playing ? "❚❚" : "▶"),
      h("div", { class: "years", dir: "ltr" },
        c.periods.map((p) => h("button", {
          class: `yr${p === S.period ? " on" : ""}`, onclick: () => { stopPlay(); setPeriod(p); },
        }, h("span", { class: "yr-dot" }), h("span", { class: "yr-txt num" }, p)))));
  }

  /* the overview draws its own header (title, map ↔ distribution); nothing here */
  function renderMiniHead() {
    miniHead.replaceChildren();
  }

  function renderControls() {
    const btn = (icon, label, fn, on = false) =>
      h("button", { class: `map-ctl${on ? " on" : ""}`, type: "button", title: label, "aria-label": label, onclick: fn, html: icon });
    fill(controls, 
      h("div", { class: "view-switch", role: "group", "aria-label": t("map_view") },
        h("button", { class: S.kind === "twin" ? "on" : "", title: t("map_view_twin_hint"), onclick: () => showView("twin") }, t("map_view_twin")),
        h("button", { class: S.kind === "map" ? "on" : "", title: t("map_view_map_hint"), onclick: () => showView("map") }, t("map_view_map"))),
      h("div", { class: "map-tools", role: "group" },
        S.kind === "twin" ? btn(S.time === "night" ? ICON_MOON : ICON_SUN, `${t("map_time")}: ${t(`map_time_${S.time || (dark ? "night" : "day")}`)}`, nextTime, S.time === "cycle") : null,
        // reset: no district, the opening view, the slow turn resumes — even when nothing was selected
        btn(ICON_RESET, t("map_reset"), () => { select(null); S.engine?.home?.(); scheduleOrbit(3000); }),
        btn(ICON_ORBIT, t("map_orbit"), () => { S.orbitOn = !S.orbitOn; S.engine?.orbit(S.orbitOn); renderControls(); }, S.orbitOn),
        btn(ICON_FULL, t("map_fullscreen"), toggleFullscreen),
        present ? null : btn(ICON_PLAY, t("ov_cta_present"), () => startPresentation(c.id))));
  }

  function renderNotice() {
    const hasData = S.data && S.data.ranked.length > 0;
    notice.hidden = hasData;
    if (!hasData) notice.textContent = t("map_no_data_year", { p: S.period });
  }


  /* the colour key written on the city (story / presentation): the indicator, one swatch per
     class with the bounds between them, and what height means */
  function renderKey() {
    const d = S.data;
    if (!present || !d?.ranked.length || S.neutral) { key.hidden = true; return; }
    key.hidden = false;
    const ramp = rampFor(S.ind);
    const k = d.classes.k;
    const cols = classColors(ramp, k);
    const bounds = d.classes.bounds || [d.min, ...d.classes.breaks, d.max];
    fill(key,
      h("div", { class: "mk-name" }, pick(S.ind)),
      h("div", { class: "mk-unit" }, `${unitOf(S.ind)} · ${S.period}`),
      h("div", { class: "mk-bar" }, cols.map((col) => h("span", { style: `background:${col}` }))),
      h("div", { class: "mk-bounds num", style: `--n:${k + 1}` }, bounds.map((b) => h("span", {}, fmtBreak(b)))));
  }

  function renderAll() {
    renderKey();
    renderHeadline();
    renderMiniHead();
    renderIndPanel();
    renderSide();
    renderTimeline();
    renderControls();
    renderNotice();
    renderFoot();
  }

  /* ---------- what the engine should show ---------- */

  /* colour = the value's class (equal-count classes, see ramps.js); height = value
     stretched over min..max, but only for amount indicators — rates stay flat. Focus:
     the selected district keeps its height, the rest settle low and dim. */
  function targets({ keepHeights = false } = {}) {
    const d = S.data;
    const out = {};
    const amount = isAmount(S.ind);
    const span = d.max - d.min;
    for (const a of c.areas) {
      const r = d.byArea[a.id];
      if (r.status === "computed") {
        out[a.id] = {
          t: classT(d, r.value),
          h: amount ? MIN_SHARE + (1 - MIN_SHARE) * (span > 0 ? (r.value - d.min) / span : 1) : 0,
          na: false,
        };
      } else out[a.id] = { t: 0, h: 0, na: true };
      // focus: the rest steps back — lower on the city; on the data model only dimmed, so the
      // comparison it exists for survives a selection
      if (S.selected && a.id !== S.selected) { if (!keepHeights) out[a.id].h *= 0.3; out[a.id].dim = true; }
    }
    return out;
  }

  /* labels written on the stage: the top 3, plus whatever is hovered or selected. The
     story can show every name (the opening reveal) or none (the closing flight). */
  function labels() {
    const d = S.data;
    if (!d) return [];
    if (S.labelMode === "none") return [];
    if (Array.isArray(S.labelMode)) {
      // the story names the districts its caption speaks of, each with its value (the first one leads)
      return S.labelMode.filter((id) => d.byArea[id]).map((id, i) => {
        const r = d.byArea[id];
        return {
          id, title: areaName(id),
          value: !S.neutral && r.status === "computed" ? `${fmtVal(r.value)} ${unitOf(S.ind)}` : undefined,
          strong: i === 0,
        };
      });
    }
    if (S.labelMode === "all") {
      // every district by name; with an indicator on the city, its value too, so the whole picture reads
      return c.areas.map((a) => {
        const r = d.byArea[a.id];
        const withValue = !S.neutral && r?.status === "computed";
        return { id: a.id, title: pick(a), value: withValue ? `${fmtVal(r.value)} ${unitOf(S.ind)}` : undefined, all: true };
      });
    }
    if (S.engine?.kind === "model") return modelLabels();
    return labelItems(S.selected ? [S.selected] : d.ranked.slice(0, 3));
  }

  /* the data model on the stage: the ranking's place numbers, or the top 3 + selection
     (nothing while a district's real buildings stand in for its block) */
  function modelLabels() {
    const d = S.data;
    if (S.arranged === "rank") return rankLabels();
    if (S.selected && LENS_BY_INDICATOR[S.ind.id] === "buildings") return [];
    return labelItems(S.selected ? [S.selected] : d.ranked.slice(0, 3));
  }

  /* ranking: every bar carries its place; the leader and the selection their names and values */
  function rankLabels() {
    const d = S.data;
    const full = new Set(S.selected ? [S.selected] : d.ranked.slice(0, 1));
    if (S.hover) full.add(S.hover);
    return d.ranked.map((id, i) => (full.has(id) ? {
      id, title: `${i + 1}. ${areaName(id)}`,
      value: `${fmtVal(d.byArea[id].value)} ${unitOf(S.ind)}`,
      strong: id === S.selected || id === S.hover,
    } : { id, title: String(i + 1), compact: true }));
  }

  function labelItems(base) {
    const d = S.data;
    const ids = new Set(base);
    if (S.hover) ids.add(S.hover);
    return [...ids].map((id) => {
      const strong = id === S.selected || id === S.hover;
      const rank = d.ranked.indexOf(id) + 1;
      const r = d.byArea[id];
      return {
        id,
        title: areaName(id),
        value: r?.status === "computed" ? `${fmtVal(r.value)} ${unitOf(S.ind)}` : t("na"),
        meta: strong && rank ? t("map_rank_of", { r: rank, n: d.ranked.length }) : "",
        strong,
      };
    });
  }

  /* which lens fits the current indicator (buildings only once a district is in focus) */
  function lens(tg) {
    if (S.arranged === "rank") return { name: null };
    const name = LENS_BY_INDICATOR[S.ind.id] || null;
    if (name === "buildings") return { name: S.selected ? "buildings" : null, selected: S.selected };
    if (name === "air") {
      const values = Object.fromEntries(Object.entries(tg).filter(([, v]) => !v.na).map(([id, v]) => [id, v.t]));
      return { name: Object.keys(values).length ? "air" : null, values };
    }
    return { name };
  }

  /* ranking mode: order best → worst, bars as share of the maximum (true zero), city line */
  function rankInfo() {
    const d = S.data;
    // the city line only when the city value lives on the districts' scale (a rate or a
    // density — not a total, which is the sum of all bars)
    const cityOk = d.city?.status === "computed" && d.city.value <= d.max * 1.05;
    const max = Math.max(d.max, cityOk ? d.city.value : 0) || 1;
    const heights = {};
    for (const id of d.ranked) heights[id] = Math.max(0.02, d.byArea[id].value / max);
    return {
      order: d.ranked, heights,
      level: cityOk ? d.city.value / max : null,
      levelText: cityOk ? `${t("map_city_value")} ${fmtVal(d.city.value)} ${unitOf(S.ind)}` : "",
    };
  }

  /* the data model: a map of blocks ↔ a ranking (the districts fly) */
  function setArrange(mode) {
    if (mode === S.arranged) return;
    S.arranged = mode;
    S.selected = null;
    syncUrl({ view: mode === "rank" ? "rank" : S.kind === "map" ? "map" : null, area: null });
    S.engine?.setSelected(null);
    S.mini?.setSelected(null);
    renderSide();
    renderMiniHead();
    push({ duration: 1200 });
  }

  /* the data model beside the city: show / hide (the story cues it chapter by chapter) */
  function setMini(on) {
    on = Boolean(on);
    if (on === S.miniOn) { if (on) ensureMini(); return; }
    S.miniOn = on;
    stage.classList.toggle("has-mini", on);
    S.engine?.setPadding(sidePad());
    if (on) { ensureMini(); if (S.miniLive) { S.mini.refit?.(); pushMini({ duration: 1100, stagger: 45 }); } }
    if (!S.selected) S.engine?.refit?.();
  }

  /* everything the engines should show now: the city (tints, labels) and the data model
     (heights, colours, lens, arrangement) */
  function push(how = {}) {
    const a = pushMain(how);
    const b = pushMini(how);
    return Promise.all([a, b]);
  }
  function pushMain({ duration = 900, stagger = 0, sweep = false } = {}) {
    if (!S.engine || !S.live) return Promise.resolve();
    const tg = targets();
    const l = lens(tg);
    if (S.engine.kind === "model") {
      // the data model on the stage (story / presentation): lenses and the ranking apply to it
      S.engine.setLens?.(l.name, l);
      S.engine.arrange?.(S.arranged, rankInfo());
    } else { S.engine.setNeutral?.(S.neutral); S.engine.setAir?.(l.name === "air" ? l.values : null); }   // the real city: borders, hems, the haze
    S.engine.setLabels(labels());
    return S.engine.setTargets(tg, { ramp: rampFor(S.ind), duration, stagger, sweep });
  }
  function pushMini({ duration = 900 } = {}) {
    if (!S.mini || !S.miniLive || !S.miniOn) return Promise.resolve();
    return S.mini.update(insetState(), { duration }) || Promise.resolve();
  }

  /* everything the overview shows, in plain values (ui/inset.js draws it) */
  function insetState() {
    const d = S.data;
    const ind = S.ind;
    const ramp = rampFor(ind);
    const pi = c.periods.indexOf(S.period);
    const prevPeriod = pi > 0 ? c.periods[pi - 1] : null;
    const prev = prevPeriod ? districtResults(c, prevPeriod, ind) : null;
    const scale = fixedScale(ind);
    return {
      ind: { id: ind.id, name: pick(ind), unit: unitOf(ind) },
      period: S.period, prevPeriod, periods: [...c.periods],
      // why the two years do not compare plainly, for one district (the panel compares districts only)
      compareNote: (area) => comparisonNotes(c, ind, prevPeriod, S.period, area).map((n) => pick(n, "short")).join(" · "),
      ramp, classColors: classColors(ramp, d.classes.k),
      bounds: d.classes.bounds || [d.min, ...d.classes.breaks, d.max], fixed: Boolean(d.classes.fixed),
      min: d.min, max: d.max, n: d.ranked.length,
      city: d.city?.status === "computed" ? d.city.value : null,
      reference: scale ? { value: scale.breaks[0], label: t("ref_who") } : null,   // a health line the values are read against
      amount: isAmount(ind),
      areas: c.areas.map((a) => {
        const r = d.byArea[a.id];
        const ok = r?.status === "computed";
        const pr = prev?.byArea[a.id];
        return {
          id: a.id, name: pick(a),
          value: ok ? r.value : null,
          prev: pr?.status === "computed" ? pr.value : null,
          t: ok ? classT(d, r.value) : null,
          color: ok ? rampAt(ramp, classT(d, r.value)) : null,
          rank: ok ? d.ranked.indexOf(a.id) + 1 : null,
          lowBase: d.lowBase[a.id] ?? null,                       // the population, when the ratio stands on a small base
          estimated: ok && r.quality && r.quality !== "validated",
        };
      }),
      selected: S.selected, hover: S.hover,
      fmt: fmtVal,
      fmtBreak,
    };
  }

  function refreshData(how = {}) {
    S.data = districtResults(c, S.period, S.ind);
    if (S.selected && S.data.byArea[S.selected] === undefined) S.selected = null;
    renderAll();
    return push(how);
  }

  function setIndicator(id) {
    if (id === S.ind.id) return;
    S.ind = S.inds.find((i) => i.id === id) || S.ind;
    syncUrl({ ind: S.ind.id });
    if (!present) {   // the story sets its own years
      const p = periodWithData(S.ind, S.period);
      if (p !== S.period) { S.period = p; syncUrl({ period: p === c.periods[c.periods.length - 1] ? null : p }); opts.onPeriod?.(p); }
    }
    refreshData({ sweep: true, duration: 800 });
  }

  function setPeriod(p) {
    if (p === S.period) return;
    S.period = p;
    syncUrl({ period: p === c.periods[c.periods.length - 1] ? null : p });
    opts.onPeriod?.(p);
    refreshData({ duration: 900 });
  }

  function startPlay() {
    S.playing = true;
    let i = c.periods.indexOf(S.period);
    if (i >= c.periods.length - 1) i = -1; // restart from the first year
    const tick = () => {
      i += 1;
      if (i >= c.periods.length) { stopPlay(); return; }
      setPeriod(c.periods[i]);
      renderTimeline();
      S.playTimer = setTimeout(tick, 1700);
    };
    tick();
  }

  function stopPlay() {
    S.playing = false;
    clearTimeout(S.playTimer);
    renderTimeline();
  }

  function setHover(id) {
    if (S.hover === id) return;
    S.hover = id;
    S.engine?.setHover(id);
    S.engine?.setLabels(labels());
    if (S.miniLive) S.mini.setHover(id);
    sidePanel.querySelectorAll(".rank-row").forEach((row) => row.classList.toggle("hot", row.dataset.id === id));
  }

  function select(id) {
    if (!id && !S.selected) { if (!S.engine || !S.live) return; S.engine.setSelected(null); return; }   // nothing selected, nothing to leave: the camera keeps its motion
    S.selected = id;
    S.labelMode = "auto";
    syncUrl({ area: id });
    renderSide();
    renderFoot();
    if (S.miniLive) S.mini.setSelected(id);
    if (!S.engine || !S.live) return;
    pauseOrbit();
    S.engine.setSelected(id);
    push({ duration: 900 });
    S.engine.focus(id).then(() => {
      if (!id) scheduleOrbit();
      // the presentation never holds still: once there, the camera circles the district and leans in
      else if (present && S.orbitOn && S.selected === id && S.engine) { S.engine.orbit(true); S.engine.drift?.(-0.01); }
    });
  }

  /* ---------- camera & engine lifecycle ---------- */

  const sidePad = () => {
    // story: the chapter cards sit at the inline start (a 460px column on wide screens)
    if (story) {
      const wide = stage.clientWidth > 900;
      const start = wide ? Math.min(560, stage.clientWidth * 0.48) : 0;   // card (460) + its gutters
      // small screens: the colour key holds the top, the card the lower half, the city the band between
      return { top: wide ? 40 : 200, bottom: wide ? 40 : Math.round(stage.clientHeight * 0.5), left: lang === "ar" ? 0 : start, right: lang === "ar" ? start : 0 };
    }
    if (present) {
      // a phone held upright: the colour key takes the top of the frame and the caption its
      // lower part — the city is framed in the band between them
      if (stage.clientWidth <= 760 && stage.clientHeight > stage.clientWidth) {
        return { top: 200, bottom: Math.round(stage.clientHeight * 0.36), left: 0, right: 0 };
      }
      // a phone on its side: the caption holds the inline-start half, the key the far top corner
      if (stage.clientHeight <= 500 && stage.clientWidth > stage.clientHeight) {
        const side = Math.round(stage.clientWidth * 0.42);
        return { top: 70, bottom: 30, left: lang === "ar" ? 0 : side, right: lang === "ar" ? side : 0 };
      }
      // the data model, when the chapter shows it, sits in the top corner at the inline end
      const end = S.miniOn && stage.clientWidth > 760 ? Math.min(440, Math.round(stage.clientWidth * 0.36)) : 0;
      return { top: 40, bottom: 220, left: lang === "ar" ? end : 0, right: lang === "ar" ? 0 : end };
    }
    // layout: one card at the inline start, the data model + ranking column at the inline end
    const wide = stage.clientWidth > 900;
    const end = wide ? 362 : 0;
    return { top: wide ? 30 : 160, bottom: 70, left: lang === "ar" ? end : 0, right: lang === "ar" ? 0 : end };
  };

  function pauseOrbit() {
    clearTimeout(S.idleTimer);
    S.engine?.orbit(false);
    S.engine?.drift?.(0);
    S.engine?.tour?.(false);
  }
  function scheduleOrbit(ms = 9000) {
    clearTimeout(S.idleTimer);
    if (S.orbitOn && !S.selected && S.arranged !== "rank") S.idleTimer = setTimeout(() => S.engine?.orbit(true), ms);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else stage.requestFullscreen?.();
  }

  function showError() {
    stage.classList.add("is-error");
    const msg = loading.querySelector("span");
    if (msg) msg.textContent = t("map_error");
  }

  async function createEngine(kind, host, { intro = true } = {}) {
    const fc = await loadAreas(geo.areas_url);
    const land = kind !== "map" && geo.land_url ? await loadAreas(geo.land_url).catch(() => null) : null;
    if (!S.alive) return null;
    const common = {
      fc, land, geo, theme, lang,
      interactive: !story,         // the story backdrop never takes the page's scroll or clicks
      fit: story ? 1.22 : undefined,   // the story's model orbits: leave room for its widest angle
      padding: sidePad(),          // framing must be known before the intro is planned
      layers: geo.layers,          // real-city detail for the model's lenses
      names: Object.fromEntries(c.areas.map((a) => [a.id, pick(a)])),
      // the glass panels on the stage: the engines keep their labels out from under them
      avoid: () => [headline, sidePanel, timeline, controls, key]
        .filter((el) => el.isConnected && !el.hidden && el.offsetParent !== null && el.childElementCount)
        .map((el) => el.getBoundingClientRect())
        .concat(opts.avoid?.() || []),   // the presentation's caption
      onHover: (id, point) => {
        setHover(id);
        // the model writes the hovered district on itself — a cursor tooltip would repeat it
        if (S.kind !== "map" || !id || !point || !S.data) { tooltip.hidden = true; return; }
        const r = S.data.byArea[id];
        const rank = S.data.ranked.indexOf(id) + 1;
        tooltip.hidden = false;
        fill(tooltip, 
          h("div", { class: "tip-name" }, areaName(id)),
          h("div", { class: "tip-val num" }, r?.status === "computed" ? `${fmtVal(r.value)} ` : "—",
            h("span", {}, r?.status === "computed" ? unitOf(S.ind) : t("na"))),
          rank ? h("div", { class: "tip-rank" }, t("map_rank_of", { r: rank, n: S.data.ranked.length })) : null);
        tooltip.style.transform = `translate(${Math.round(point.x + 16)}px, ${Math.round(point.y + 16)}px)`;
      },
      onClick: (id) => select(id),
      onUserInteract: () => { pauseOrbit(); scheduleOrbit(); },
      // what the camera covers, for the overview (only the engine on stage reports)
      onView: (fp) => { if (S.engine?.kind && S.engine.kind !== kind) return; S.lastView = fp; pointNorth(fp.heading || 0); if (S.miniLive) S.mini.setView(fp); },
    };
    if (kind === "twin") {
      const { createTwinEngine } = await import("../../ui/engines/twin-engine.js");
      // the story: the tints must read from the air, and stay hidden until the opening reveal
      const eng = createTwinEngine(host, { ...common, intro, time: S.time && S.time !== "cycle" ? S.time : null, strongData: present, quietData: present, neutral: S.neutral, preload: Boolean(opts.present) && !story });
      if (S.time === "cycle") eng.cycle(true);
      return eng;
    }
    if (kind === "model") {
      // the data model as the stage itself (story / presentation): dark glass, like the caption
      const { createModelEngine } = await import("../../ui/engines/model-engine.js");
      return createModelEngine(host, { ...common, theme: present ? "dark" : theme, intro, fit: story ? 1.1 : 1 });
    }
    const { createMapLibreEngine } = await import("../../ui/engines/maplibre-engine.js");
    const globe = intro && !GLOBE_SEEN.has(c.id);
    GLOBE_SEEN.add(c.id);
    return createMapLibreEngine(host, { ...common, intro: globe });
  }

  /* the data model beside the city: built once, kept for the life of the view */
  let miniBuilding = false;
  async function ensureMini() {
    if (S.mini || miniBuilding || !S.alive) return;
    miniBuilding = true;
    try {
      const fc = await loadAreas(geo.areas_url);
      const land = geo.land_url ? await loadAreas(geo.land_url).catch(() => null) : null;
      if (!S.alive) return;
      const { createInset } = await import("../../ui/inset.js");
      const mini = createInset(miniHost, {
        fc, land, lang, theme: present ? "dark" : theme,
        basemap: geo.layers?.basemap || null,     // the baked land round the city (optional)
        tab: query.inset === "dist" ? "dist" : "map",
        onHover: (id) => setHover(id),
        onSelect: (id) => select(id),
        // the overview steers the stage: the camera glides over the point, then the slow turn resumes
        onLook: (lonlat) => { pauseOrbit(); S.engine?.lookAt?.(lonlat); scheduleOrbit(); },
        onTab: (tab) => syncUrl({ inset: tab === "dist" ? "dist" : null }),
      });
      S.mini = mini;
      await mini.ready;
      if (!S.alive) { mini.destroy(); return; }
      S.miniLive = true;
      miniPanel.classList.add("is-live");
      pushMini({ duration: 0 });
      const fp = S.lastView || S.engine?.footprint?.();
      if (fp) mini.setView(fp);
    } catch (err) {
      console.warn("overview:", err);
    } finally {
      miniBuilding = false;
    }
  }

  /* kept engines cross-fade: the one leaving dissolves over the one arriving */
  function showHost(kind) {
    for (const [k, x] of hosts) {
      clearTimeout(x.hideT);
      if (k === kind) {
        x.host.hidden = false;
        requestAnimationFrame(() => x.host.classList.remove("is-off"));
      } else if (!x.host.hidden) {
        x.host.classList.add("is-off");
        x.hideT = setTimeout(() => { if (x.host.classList.contains("is-off")) x.host.hidden = true; }, 900);
      }
    }
  }

  async function mountEngine(kind, { intro = true } = {}) {
    S.live = false;
    const cached = keep && hosts.get(kind);
    if (cached) {
      showHost(kind);
      // already built (story / presentation): cut to it and bring it up to date
      S.engine = cached.engine;
      S.kind = kind;
      stage.dataset.engine = kind;
      cached.engine.setPadding(sidePad());
      cached.engine.setSelected(S.selected);
      if (kind === "twin" && S.time) S.time === "cycle" ? cached.engine.cycle(true) : cached.engine.setTime(S.time);
      if (kind === "twin") cached.engine.reveal?.({ fast: true });   // whatever the opening left hidden
      S.live = true;
      stage.classList.add("is-ready", "is-live");
      renderAll();
      pushMain({ duration: 900 });
      if (S.selected) cached.engine.focus(S.selected);
      else cached.engine.home();
      return;
    }
    const over = keep && hosts.size > 0;   // another engine is on screen: build behind it, then fade up
    if (!over) stage.classList.remove("is-live", "is-ready", "is-error");
    if (!keep) canvas.replaceChildren();
    const host = h("div", { class: `engine-host${over ? " is-off" : ""}` });
    canvas.append(host);
    let engine;
    try {
      engine = await createEngine(kind, host, { intro });
    } catch (err) {
      console.warn("district view:", err);
      showError();
      return;
    }
    if (!engine || !S.alive) { engine?.destroy(); return; }
    if (keep) hosts.set(kind, { engine, host });
    if (S.kind !== kind) { host.classList.add("is-off"); host.hidden = true; return; }   // the story moved on while this was loading
    S.engine = engine;
    S.kind = kind;
    stage.dataset.engine = kind;
    engine.setPadding(sidePad());
    await engine.ready;
    stage.classList.add("is-ready");
    if (present && !readyOnce) { readyOnce = true; opts.onReady?.(); }   // the title can open over the fly-in
    S.data = S.data || districtResults(c, S.period, S.ind);
    if (S.selected) engine.setSelected(S.selected);
    if (over) showHost(kind);
    await engine.introDone;
    if (!S.alive || S.engine !== engine) return;
    S.live = true;
    stage.classList.add("is-live");
    renderAll();
    const rise = pushMain({ duration: 1100, stagger: kind === "model" ? 45 : 0 });   // the blocks rise one by one
    if (S.miniOn) ensureMini();
    if (S.selected) engine.focus(S.selected);
    else if (query.area && c.areas.some((a) => a.id === query.area) && !present) setTimeout(() => select(query.area), 600);
    else scheduleOrbit(2600);
    if (present && !liveOnce) { liveOnce = true; opts.onLive?.(api); }   // at once: the drone takes over the moment the fly-in lands, no hold
  }

  /* simulation: day → sunset → night → a full day on loop → day */
  function nextTime() {
    const order = ["day", "golden", "night", "cycle"];
    const now = S.time || (dark ? "night" : "day");
    S.time = order[(order.indexOf(now) + 1) % order.length];
    if (S.time === "cycle") S.engine?.cycle?.(true);
    else S.engine?.setTime?.(S.time);
    renderControls();
  }

  /* the views: "twin" | "map" change the stage; "model" | "rank" show the data model
     beside it (in the workspace it is always there; the story cues it per chapter) */
  function showView(v) {
    S.labelMode = "auto";
    if (v === "map" || v === "twin") { if (present) setMini(false); switchEngine(v); return; }
    if (present) {
      // story / presentation: the data model takes the whole stage (the city dissolves into it)
      setMini(false);
      const mode = v === "rank" ? "rank" : "map";
      if (S.kind === "model" && S.engine) { setArrange(mode); return; }
      S.arranged = mode;
      switchEngine("model");
      return;
    }
    setMini(true);
    setArrange(v === "rank" ? "rank" : "map");
  }

  function switchEngine(kind) {
    if (kind === S.kind && S.engine) return;
    pauseOrbit();
    if (keep) S.engine?.orbit(false);
    else S.engine?.destroy();
    S.engine = null;
    syncUrl({ view: kind === "map" ? "map" : S.arranged === "rank" ? "rank" : null });
    S.kind = kind;
    renderControls();
    mountEngine(kind, { intro: false });
  }

  const onResize = () => { S.engine?.setPadding(sidePad()); if (!S.selected) { S.engine?.refit?.(); S.mini?.refit?.(); } };
  window.addEventListener("resize", onResize);
  const onFsChange = () => stage.classList.toggle("is-full", document.fullscreenElement === stage);
  document.addEventListener("fullscreenchange", onFsChange);

  S.data = districtResults(c, S.period, S.ind);
  renderAll();
  mountEngine(S.kind, { intro: true });

  /* remote control for the guided presentation */
  const api = {
    inds: () => S.inds,
    setIndicator: (id) => setIndicator(id),
    setPeriod: (p) => setPeriod(p),
    play: () => startPlay(),
    stop: () => stopPlay(),
    select: (id) => select(id),
    home: () => { select(null); },
    arrange: (mode) => setArrange(mode),
    /* "twin" | "model" | "rank" | "map" */
    view: (v) => showView(v),
    /* simulation light: "day" | "golden" | "night" | "cycle" */
    setTime: (name) => {
      S.time = name;
      if (name === "cycle") S.engine?.cycle?.(true);
      else S.engine?.setTime?.(name);
    },
    orbit: (on) => { S.orbitOn = on; on ? scheduleOrbit(1200) : pauseOrbit(); },
    /* a slow cinematic push-in (true, or a negative rate) or pull-back (a positive rate) */
    drift: (rate) => { S.engine?.drift?.(rate === true ? -0.012 : rate || 0); },
    /* the whole city in frame, from where the camera already looks (no swing back to a fixed angle) */
    frame: () => { if (!S.selected) S.engine?.frameAll?.(); },
    /* simulation only: a low drone flight around the city core */
    tour: (on) => { clearTimeout(S.idleTimer); S.engine?.tour?.(on); },
    /* simulation only: the districts light up one by one, each with its name */
    reveal: () => { S.labelMode = "all"; S.engine?.setLabels(labels()); return S.engine?.reveal?.({ onLit: opts.onReveal }) ?? Promise.resolve(); },
    /* names on the stage: "auto" | "all" | "none" | [district ids] (named with their values) */
    labels: (mode) => { S.labelMode = mode; S.engine?.setLabels(labels()); },
    /* simulation only: no indicator on the city (borders and hems in the opening's light) */
    neutral: (on) => { S.neutral = Boolean(on); S.engine?.setNeutral?.(S.neutral); renderKey(); },
    period: () => S.period,
  };

  return {
    el,
    api,
    /* data edits or URL period/indicator/view changes → animate in place */
    update(next, nextQuery = {}) {
      Object.assign(c, next); // keep the closure's city view current
      const indId = nextQuery.ind;
      if (indId && indId !== S.ind.id) S.ind = S.inds.find((i) => i.id === indId) || S.ind;
      S.period = next.period;
      const kind = nextQuery.view === "map" ? "map" : "twin";
      const arranged = nextQuery.view === "rank" ? "rank" : "map";
      if (!present && kind !== S.kind) { S.arranged = arranged; switchEngine(kind); }
      else if (!present && arranged !== S.arranged) setArrange(arranged);
      else refreshData();
    },
    destroy() {
      S.alive = false;
      clearTimeout(S.playTimer);
      pauseOrbit();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("fullscreenchange", onFsChange);
      const hadEngines = Boolean(S.engine || S.mini || hosts.size);
      if (keep) for (const x of hosts.values()) x.engine.destroy();
      else S.engine?.destroy();
      S.mini?.destroy();
      // the city's parsed layers go with the view (the engines loaded them through geo-core)
      if (hadEngines) import("../../ui/engines/geo-core.js").then((m) => m.clearGeoCache());
    },
  };
}

/* the districts as a line drawing (SVG) — the stage's loading state */
function blueprintSvg(fc) {
  const NS = "http://www.w3.org/2000/svg";
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);
  for (const f of fc.features) for (const poly of polys(f.geometry)) for (const [x, y] of poly[0]) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  const kx = Math.cos(((y0 + y1) / 2) * Math.PI / 180);
  const W = 1000, H = Math.max(1, Math.round((W * (y1 - y0)) / ((x1 - x0) * kx)));
  const px = (x) => (((x - x0) / (x1 - x0)) * W).toFixed(1);
  const py = (y) => (((y1 - y) / (y1 - y0)) * H).toFixed(1);
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `-8 -8 ${W + 16} ${H + 16}`);
  svg.setAttribute("aria-hidden", "true");
  fc.features.forEach((f, i) => {
    let d = "";
    for (const poly of polys(f.geometry)) for (const ring of poly) {
      d += ring.map(([x, y], j) => `${j ? "L" : "M"}${px(x)} ${py(y)}`).join("") + "Z";
    }
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    path.style.animationDelay = `${(i % 9) * 90}ms`;
    svg.appendChild(path);
  });
  return svg;
}

const ICON_RESET = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>`;
const ICON_ORBIT = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><ellipse cx="12" cy="12" rx="9.5" ry="4.5"/><circle cx="12" cy="12" r="2.2"/><path d="M19 8.5l2.2-.6-.5 2.2"/></svg>`;
const ICON_SUN = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>`;
const ICON_MOON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>`;
const ICON_RANK = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 20V10M10 20V4M15 20v-7M20 20v-4"/></svg>`;
const ICON_PLAY = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5.5v13l10.5-6.5z"/></svg>`;
const ICON_FULL = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>`;
const ICON_PLUS = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`;
const ICON_MINUS = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/></svg>`;
const ICON_TURN_L = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 9.5a8 8 0 1 1-.5 6"/><path d="M4 4.5v5h5"/></svg>`;
const ICON_TURN_R = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 9.5a8 8 0 1 0 .5 6"/><path d="M20 4.5v5h-5"/></svg>`;
const ICON_NEEDLE = `<svg viewBox="0 0 24 24" width="20" height="20"><path d="M12 3l3.2 9H8.8z" fill="#e5484d"/><path d="M12 21l-3.2-9h6.4z" fill="currentColor" opacity=".55"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/></svg>`;
