/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* City workspace shell: the city masthead (stage register: a still of the city, its name,
   the period switcher, three hero numbers, the readiness line, actions) + workspace tabs.
   Period / area / dashboard sub-tab come from the URL query, so every screen is
   linkable: #/city/<id>/<tab>?period=2025&sub=results */

import { t, pick, getLang } from "../../core/i18n.js";
import { indicator, unitLabel } from "../../core/data.js";
import { city, cityView, deleteCity, exportCity, programVariables, area } from "../../core/store.js";
import { computeCity } from "../../core/engine.js";
import { cityHref, setQuery } from "../../core/router.js";
import { h, confirmModal, toast, icon, menu, num, fmtRange, emptyState } from "../../ui/dom.js";
import { countUp } from "../../ui/charts.js";
import { startPresentation } from "../present.js";
import { cityStill, readiness } from "./shared.js";
import { dashboardTab } from "./dashboard.js";
import { programTab } from "./program.js";
import { assignTab } from "./assign.js";
import { dataTab } from "./data-entry.js";
import { mapTab } from "./map.js";
import { reportTab } from "./report.js";
import { sourcesFor } from "../../core/sources.js";
import { sourcesHref } from "../../ui/provenance.js";

const TABS = { dashboard: dashboardTab, map: mapTab, report: reportTab, program: programTab, assign: assignTab, data: dataTab };

/* Returns a Node, or — when the tab is a live view (the 3D map) — a live view
   { el, update, destroy } so query/data changes animate instead of remounting. */
export function renderCity(cityId, tab = "dashboard", query = {}) {
  const root = h("div", { class: "screen ws-screen" });
  const base = city(cityId);
  if (!base) {
    root.appendChild(emptyState({ icon: "cities", title: t("na"), action: h("a", { class: "btn", href: "#/cities" }, t("cities_title")) }));
    return root;
  }

  // a period / sub-view switch re-renders the same city in place: the frame holds still
  // (no screen rise, no count-up); a fresh arrival plays both once
  const fresh = !document.querySelector(`.city-mast[data-city="${CSS.escape(cityId)}"]`);
  if (!fresh) root.classList.add("is-inplace");

  const isMap = tab === "map";
  // the map handles districts itself; other tabs show the selected area's slice
  const build = (q) => {
    const c = cityView(base, q.period, isMap ? null : q.area);
    return { c, summary: computeCity(c, indicator), varsMap: programVariables(c, indicator) };
  };
  let { c, summary, varsMap } = build(query);

  const head = h("div", { class: "ws-head" }, masthead(c, summary, tab, fresh));
  const tabs = workspaceTabs(c, tab, varsMap);
  root.append(head, tabs);
  requestAnimationFrame(() => settleTabs(tabs));

  const content = isMap ? mapTab(c, summary, varsMap, query)
    : (TABS[tab] || dashboardTab)(c, summary, varsMap, query.sub, { fresh });
  if (content instanceof Node) {
    root.appendChild(content);
    return root;
  }
  root.appendChild(content.el);
  return {
    el: root,
    update(route) {
      if (!city(cityId)) return;
      ({ c, summary, varsMap } = build(route.query));
      head.replaceChildren(masthead(c, summary, tab, false));
      content.update(c, route.query);
    },
    destroy: () => content.destroy?.(),
  };
}

/* ---------- workspace tabs ---------- */

function workspaceTabs(c, tab, varsMap) {
  const tabs = [
    ["dashboard", t("ws_tab_dashboard"), null],
    ["map", t("ws_tab_map"), c.areas.length || null],
    ["report", t("ws_tab_report"), null],
    ["program", t("ws_tab_program"), c.program.length],
    ["assign", t("ws_tab_assign"), varsMap.size],
    ["data", t("ws_tab_data"), null],
  ];
  return h("div", { class: "ws-tabs-wrap" },
    h("nav", { class: "tabs ws-tabs", "aria-label": pick(c) },
      tabs.map(([key, label, count]) =>
        h("a", {
          class: `tab-btn${tab === key ? " active" : ""}${key === "map" ? " tab-map" : ""}`,
          href: cityHref(c.id, key), "aria-current": tab === key ? "page" : null,
        },
        key === "map" ? h("span", { class: "tab-spark", "aria-hidden": "true" }) : null,
        label, count !== null ? h("span", { class: "count num" }, String(count)) : null))));
}

/* the active tab is always on screen (it can sit off the edge of the scrolling row on a
   phone), and on a phone the row pins under the top bar */
function settleTabs(wrap) {
  const row = wrap.querySelector(".tabs");
  const active = row?.querySelector(".tab-btn.active");
  if (active && row.scrollWidth > row.clientWidth) {
    const r = row.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    row.scrollLeft += (a.left + a.width / 2) - (r.left + r.width / 2);
  }
  const bar = document.querySelector(".top-bar");
  const pinned = bar && getComputedStyle(bar).position === "sticky" ? bar.offsetHeight : 0;
  wrap.style.setProperty("--ws-pin", `${pinned}px`);
}

/* ---------- masthead ---------- */

function masthead(c, summary, tab, animate) {
  const lang = getLang();
  const isMap = tab === "map";
  const still = cityStill(c);
  const district = !isMap && c.area !== "city" ? area(c, c.area) : null;
  const country = pick(c, "country");

  const eyebrow = h("nav", { class: "cm-eyebrow", "aria-label": t("cities_title") },
    h("a", { class: "cm-back", href: "#/cities" }, icon("arrow-start"), t("cities_title")),
    country ? [h("span", { class: "sep", "aria-hidden": "true" }, "·"), h("span", {}, country)] : null,
    c.population ? h("span", { class: "cm-pop" }, h("span", { class: "sep", "aria-hidden": "true" }, "·"), 
      sourcesFor(c) ? h("a", { href: sourcesHref("VAR_POP_TOTAL"), title: t("src_link") }, num(c.population, unitLabel("people", lang)))
        : num(c.population, unitLabel("people", lang))) : null);

  return h("header", {
    class: `city-head city-mast${tab === "dashboard" ? "" : " is-compact"}${still ? "" : " no-still"}`,
    "data-city": c.id,
  },
  still ? h("img", { class: "cm-still", src: still, alt: "", decoding: "async", "aria-hidden": "true" }) : blueprint(c, lang),
  h("div", { class: "cm-scrim", "aria-hidden": "true" }),
  h("div", { class: "cm-top" }, eyebrow, actions(c)),
  h("div", { class: "cm-body" },
    h("div", { class: "cm-id" },
      h("h1", { class: `cm-name${pick(c).length > 14 ? " is-long" : ""}` }, pick(c)),
      h("div", { class: "cm-controls" },
        // on the map the timeline owns the period; elsewhere the masthead switches it
        isMap ? h("span", { class: "cm-chip" }, icon("calendar"), t("cities_period"), fmtRange(c.periods[0], c.periods[c.periods.length - 1]))
          : c.periods.length > 1 ? periodSwitch(c)
            : h("span", { class: "cm-chip" }, icon("calendar"), t("cities_period"), fmtRange(c.period)),
        district ? areaChip(district) : null),
      c.program.length ? statusLine(c, summary) : null),
    heroFacts(c, summary, animate)));
}

/* ▶ present (only a city with districts has a presentation), export, ⋯ (export · delete) */
function actions(c) {
  const doExport = () => { exportCity(c.id); toast(t("ws_exported")); };
  const doDelete = async () => {
    if (await confirmModal(t("ws_delete_confirm"))) {
      deleteCity(c.id);
      toast(t("ws_deleted"));
      location.hash = "#/cities";
    }
  };
  return h("div", { class: "cm-actions" },
    c.areas.length ? h("button", { class: "btn on-stage cm-present", type: "button", onclick: () => startPresentation(c.id), title: t("present_city") },
      icon("play"), h("span", { class: "cm-act-label" }, t("present_city"))) : null,
    h("button", { class: "btn glass cm-export", type: "button", onclick: doExport }, icon("download"), t("ws_export_short")),
    menu([
      { label: t("export_json"), icon: "download", onSelect: doExport },
      "-",
      { label: t("ws_delete_city"), icon: "trash", danger: true, onSelect: doDelete },
    ], { trigger: h("button", { class: "btn glass cm-more", type: "button", title: t("more_actions"), "aria-label": t("more_actions") }, icon("more")) }));
}

/* three numbers written on the city: computed n/m, completeness, variables still awaited */
function heroFacts(c, summary, animate) {
  const has = c.program.length > 0;
  const facts = [
    { value: summary.computed, of: summary.computable, label: t("fact_computed") },
    { value: summary.completeness, unit: "%", label: t("fact_completeness") },
    { value: summary.missingVars.length, label: t("fact_missing_vars") },
  ];
  return h("dl", { class: "cm-facts" },
    facts.map((f) => {
      const n = h("span", { class: "cm-n" }, has ? String(f.value) : "—");
      if (has && animate && f.value > 0) countUp(n, f.value, { duration: 700 });
      return h("div", { class: "cm-fact" },
        h("dt", { class: "cm-val" },
          h("bdi", { class: "num", dir: "ltr" }, n,
            has && f.of !== undefined ? h("span", { class: "cm-of" }, `/${f.of}`) : null,
            has && f.unit ? h("span", { class: "cm-unit" }, f.unit) : null)),
        h("dd", { class: "cm-label" }, f.label));
    }));
}

/* the readiness verdict as one line on glass, leading to the follow-up */
function statusLine(c, summary) {
  const [verdict, color] = readiness(summary);
  const late = summary.agencyStats.filter((a) => a.total && a.done < a.total).length;
  return h("a", { class: "cm-status", href: cityHref(c.id, "dashboard", { sub: "agencies" }) },
    h("span", { class: "sdot", style: `--sc:${color}` }),
    h("b", {}, t(verdict)),
    h("span", { class: "cm-status-sub" }, late ? t("mast_awaiting", { n: late }) : t(`${verdict}_sub`)),
    late ? h("span", { class: "cm-status-go" }, t("db_followup_title"), icon("arrow-end")) : null);
}

/* the district this dashboard is scoped to, with a way back to city-wide */
function areaChip(district) {
  return h("span", { class: "area-chip cm-area" },
    h("span", { class: "ac-label" }, t("area_chip")),
    h("b", {}, pick(district)),
    h("button", { class: "ac-x", type: "button", title: t("area_clear"), "aria-label": t("area_clear"), onclick: () => setQuery({ area: null }) }, icon("close")));
}

/* reporting-period switcher (only when the city has more than one cycle) */
function periodSwitch(c) {
  const latest = c.periods[c.periods.length - 1];
  return h("div", { class: "seg cm-period", role: "group", "aria-label": t("cities_period") },
    c.periods.map((p) =>
      h("button", {
        type: "button",
        class: p === c.period ? "on" : "",
        "aria-pressed": p === c.period ? "true" : "false",
        onclick: () => setQuery({ period: p === latest ? null : p }),
      }, h("bdi", { class: "num" }, p))));
}

/* the stage for a city without a still: a survey drawing — a measured grid, range rings and
   blocks scattered around a centre (seeded by the city id, so each city keeps its drawing),
   set opposite the name */
function blueprint(c, lang) {
  let s = [...c.id].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const cx = lang === "ar" ? 430 : 1010;
  const cy = 190;
  let blocks = "";
  for (let i = 0; i < 120; i += 1) {
    const a = rnd() * Math.PI * 2;
    const d = 24 + Math.pow(rnd(), 0.8) * 260;
    const w = 5 + rnd() * 16;
    const hh = 4 + rnd() * 9;
    blocks += `<rect x="${(cx + Math.cos(a) * d * 1.5 - w / 2).toFixed(1)}" y="${(cy + Math.sin(a) * d * 0.55 - hh / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${hh.toFixed(1)}" rx="1.5"/>`;
  }
  const rings = [90, 170, 250, 330].map((r, i) =>
    `<ellipse cx="${cx}" cy="${cy}" rx="${r * 1.5}" ry="${r * 0.55}"${i % 2 ? ' stroke-dasharray="3 7"' : ""}/>`).join("");
  return h("div", {
    class: "cm-blueprint", "aria-hidden": "true",
    html: `<svg viewBox="0 0 1440 300" preserveAspectRatio="xMidYMid slice">
      <defs><pattern id="cm-grid-${c.id}" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M32 0H0V32" fill="none" class="bp-grid"/></pattern></defs>
      <rect width="1440" height="300" fill="url(#cm-grid-${c.id})"/>
      <g class="bp-rings">${rings}</g>
      <path class="bp-axis" d="M${cx - 560} ${cy}H${cx + 560}M${cx} ${cy - 200}V${cy + 200}"/>
      <g class="bp-blocks">${blocks}</g>
    </svg>`,
  });
}
