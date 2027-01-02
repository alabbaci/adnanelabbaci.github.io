/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* City workspace — dashboard (sub-views: overview / results / trends / agencies / quality).
   `c` is a cityView(): the city plus the selected period/area slice
   (c.values, c.assignments, c.scope). Edits are scoped with c.scope.
   The masthead (index.js) says how much is computed; nothing here repeats it. */

import { t, pick, fmtNum, getLang } from "../../core/i18n.js";
import { indicator, variable, unitLabel, domain } from "../../core/data.js";
import { targetProgress } from "../../core/engine.js";
import { cityHref, setQuery } from "../../core/router.js";
import { cityView } from "../../core/store.js";
import { h, qualityChip, codeTag, num, fmtFrac, icon, emptyState, REQUEST_COLOR, QUALITY_COLOR } from "../../ui/dom.js";
import { donut, stackedBar, sparkline, lineChart, deltaBadge, domainMatrix, legendTable, SDG_COLORS } from "../../ui/charts.js";
import { seriesFor, computedPoints, change, changeAt } from "../../core/series.js";
import { comparisonNotes, indicatorOrigin, sourcesFor } from "../../core/sources.js";
import { originTag, compareNote, sourcesHref } from "../../ui/provenance.js";
import { REQUEST_STATUSES, QUALITIES, directionOf } from "./shared.js";

export function dashboardTab(c, summary, varsMap, sub = "overview", { fresh = true } = {}) {
  const wrap = h("div", { class: `dash stack${fresh ? " stagger" : ""}` });

  if (!c.program.length) {
    wrap.appendChild(emptyState({
      icon: "catalog", title: t("db_empty_title"), sub: t("db_empty_sub"),
      action: h("a", { class: "btn primary", href: cityHref(c.id, "program") }, icon("plus"), t("db_empty_cta")),
    }));
    return wrap;
  }

  /* sub-views: a segmented control, quieter than the workspace tabs above it */
  const subs = [
    ["overview", t("dbt_overview"), null],
    ["results", t("dbt_results"), summary.results.length],
    c.periods.length > 1 ? ["trends", t("dbt_trends"), null] : null,
    ["agencies", t("dbt_agencies"), c.agencies.length],
    ["quality", t("dbt_quality"), null],
  ].filter(Boolean);
  const current = subs.some(([key]) => key === sub) ? sub : "overview";
  const seg = h("div", { class: "seg dash-views", role: "group", "aria-label": t("db_views") },
    subs.map(([key, label, count]) =>
      h("button", {
        type: "button", class: current === key ? "on" : "", "aria-pressed": current === key ? "true" : "false",
        onclick: () => setQuery({ sub: key === "overview" ? null : key }),
      }, label, count !== null ? h("span", { class: "count" }, String(count)) : null)));
  wrap.appendChild(h("div", { class: "dash-bar" }, seg, sourcesFor(c) ? h("a", { class: "dash-more dash-src", href: sourcesHref() }, t("src_title"), icon("arrow-end")) : null));
  requestAnimationFrame(() => {
    const on = seg.querySelector("button.on");
    if (on && seg.scrollWidth > seg.clientWidth) {
      const r = seg.getBoundingClientRect();
      const a = on.getBoundingClientRect();
      seg.scrollLeft += (a.left + a.width / 2) - (r.left + r.width / 2);
    }
  });

  const subView = { overview: dashOverview, results: dashResults, trends: dashTrends, agencies: dashAgencies, quality: dashQuality }[current];
  wrap.appendChild(subView(c, summary, varsMap));
  return wrap;
}

/* ---------- shared bits ---------- */

const unitOf = (ind, lang) => unitLabel(ind.formula?.output_unit || ind.unit, lang);

/* a value with sensible precision: counts whole, rates to one or two decimals */
function valueEl(v, unit) {
  const a = Math.abs(v);
  return num(v, unit, { digits: a >= 1000 ? 0 : a >= 10 ? 1 : 2 });
}

/* published by the provider or computed here, for the place and period on screen */
const originOf = (c, ind) => indicatorOrigin(c, ind, c.area, { values: c.values, period: c.period });
const notesOn = (c, ind, ch, area = c.area) => (ch ? compareNote(comparisonNotes(c, ind, ch.from.period, ch.to.period, area)) : null);

/* sparkline + direction-aware change vs the previous reporting period, and why the two
   periods do not compare plainly, when they do not */
function trendStrip(c, ind, { width = 96, height = 26 } = {}) {
  if (c.periods.length < 2) return null;
  const points = seriesFor(c.city, ind, c.area);
  if (computedPoints(points).length < 2) return null;
  const ch = changeAt(points, c.period);
  return h("div", { class: "res-trend" },
    sparkline(points, { width, height }),
    ch ? deltaBadge(ch, directionOf(c, ind), { title: t("tr_vs_prev", { p: ch.from.period }) }) : null,
    notesOn(c, ind, ch));
}

const dataHref = (c, vid) => cityHref(c.id, "data", vid ? { q: pick(variable(vid)) } : {});

/* ---------- sub: overview ---------- */

function dashOverview(c, summary) {
  const wrap = h("div", { class: "dash-overview" });
  wrap.append(
    h("div", { class: "dash-main" }, resultsCard(c, summary), domainCard(summary)),
    h("div", { class: "dash-side" }, followUpCard(c, summary), qualityCard(c, summary)));
  const sdg = sdgCard(c);
  if (sdg) wrap.append(sdg);
  return wrap;
}

/* the computed results as one table: value, change, where the figure comes from. What a change
   does and does not show is said once, under the table, and marked beside each change it touches.
   The completeness of the programme is about the data, not the city: the masthead says it. */
function resultsCard(c, summary) {
  const lang = getLang();
  const rows = summary.results
    .filter((r) => r.status === "computed" && !JSON.stringify(r.indicator.formula?.expression || "").includes("completeness_pct"))
    .map((res) => {
      const points = c.periods.length > 1 ? seriesFor(c.city, res.indicator, c.area) : [];
      const ch = points.length ? changeAt(points, c.period) : null;
      return { res, ind: res.indicator, points, ch, notes: ch ? comparisonNotes(c, res.indicator, ch.from.period, ch.to.period, c.area) : [] };
    })
    .sort((a, b) => (a.ch ? 0 : 1) - (b.ch ? 0 : 1));
  const notes = [...new Set(rows.flatMap((r) => r.notes))];
  const withTrend = rows.some((r) => r.ch);

  return h("section", { class: "card panel results" },
    h("div", { class: "panel-head" },
      h("h2", { class: "card-title" }, t("db_results_in", { p: c.period })),
      rows.length ? h("a", { class: "dash-more", href: cityHref(c.id, "dashboard", { sub: "results" }) }, t("view_all"), icon("arrow-end")) : null),
    rows.length
      ? h("table", { class: `rs-table${withTrend ? "" : " no-trend"}` },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col" }, t("db_col_indicator")),
          h("th", { scope: "col" }, t("db_col_value")),
          withTrend ? h("th", { scope: "col", class: "rs-ch" }, t("db_col_change")) : null,
          h("th", { scope: "col", class: "rs-basis" }, t("db_col_basis")))),
        h("tbody", {}, rows.map(({ res, ind, points, ch, notes: own }) => h("tr", {},
          h("th", { scope: "row" }, h("a", { href: `#/indicator/${ind.id}` }, pick(ind))),
          h("td", { class: "rs-val" }, valueEl(res.value, unitOf(ind, lang))),
          withTrend ? h("td", { class: "rs-ch" }, ch ? h("span", { class: `rs-trend${own.length ? " is-noted" : ""}` },
            sparkline(points, { width: 64, height: 20, area: false }),
            deltaBadge(ch, directionOf(c, ind), { title: t("tr_vs_prev", { p: ch.from.period }) }),
            own.length ? h("sup", { class: "num" }, own.map((n) => notes.indexOf(n) + 1).sort().join(" ")) : null) : h("span", { class: "rs-none" }, "—")) : null,
          h("td", { class: "rs-basis" }, originTag(originOf(c, ind), ind), h("span", { class: "rs-q" }, t(`q_${res.quality}`)))))))
      : h("p", { class: "dash-none" }, t("db_glance_empty")),
    notes.length ? h("ol", { class: "rs-notes" }, notes.map((n) => h("li", {}, pick(n, "note")))) : null,
    // the air story: Dakhla's PM2.5 against three official limits (a page of its own, /stories/air/)
    c.id === "dakhla" && rows.some((r) => r.ind.id === "ind_obs_air_001")
      ? h("p", { class: "rs-story" }, h("a", { class: "dash-more", href: `stories/air/?lang=${lang}` }, t("story_air"), icon("arrow-end")))
      : null);
}

/* missing variables ranked by how many indicators they hold back; each one is a task */
function followUpCard(c, summary) {
  const blocks = new Map();
  for (const res of summary.results) {
    for (const m of res.missing) blocks.set(m, (blocks.get(m) || 0) + 1);
  }
  const items = [...blocks.entries()].sort((a, b) => b[1] - a[1]);
  const shown = items.slice(0, 4);

  return h("section", { class: "card flush followup" },
    h("div", { class: "panel-head fu-head" },
      h("div", {},
        h("h2", { class: "card-title" }, t("db_followup_title")),
        h("div", { class: "card-sub" }, t("db_followup_sub")))),
    items.length
      ? h("ol", { class: "fu-list" }, shown.map(([vid, n]) => {
        const asg = c.assignments[vid];
        const agency = c.agencies.find((a) => a.id === asg?.agency_id);
        return h("li", { class: "fu-row" },
          h("span", { class: "sdot", style: `--sc:${agency ? "var(--gold)" : "var(--coral)"}`, title: agency ? t(`rs_${asg?.status || "not_started"}`) : t("as_unassigned") }),
          h("div", { class: "fu-main" },
            h("div", { class: "fu-name" }, pick(variable(vid))),
            h("div", { class: "fu-meta" }, `${agency ? pick(agency) : t("as_unassigned")} · ${t(n === 1 ? "db_blocks_1" : "db_blocks_n", { n })}`)),
          h("a", { class: "fu-go", href: dataHref(c, vid) }, t("enter_value"), icon("arrow-end")));
      }),
      items.length > shown.length ? h("li", { class: "fu-rest" },
        h("a", { class: "dash-more", href: cityHref(c.id, "dashboard", { sub: "agencies" }) }, t("view_all"), " ", h("bdi", { class: "num" }, String(items.length)), icon("arrow-end"))) : null)
      : h("p", { class: "dash-none ok" }, icon("check"), t("db_no_followup")));
}

/* the requests sent to agencies, by status */
function requestCard(c, varsMap) {
  const counts = Object.fromEntries(REQUEST_STATUSES.map((s) => [s, 0]));
  for (const vid of varsMap.keys()) counts[c.assignments[vid]?.status || "not_started"] += 1;
  return h("section", { class: "card panel chart-card" },
    h("div", { class: "panel-head" },
      h("h2", { class: "card-title" }, t("db_status_dist")),
      h("span", { class: "card-sub" }, `${fmtNum(varsMap.size)} ${t("cat_vars")}`)),
    stackedBar(REQUEST_STATUSES
      .map((s) => ({ label: t(`rs_${s}`), value: counts[s], color: REQUEST_COLOR[s] }))
      .filter((s) => s.value > 0)));
}

/* how good the values are, all variables together */
function qualityCard(c, summary) {
  return h("section", { class: "card panel chart-card" },
    h("div", { class: "panel-head" },
      h("h2", { class: "card-title" }, t("db_quality_title")),
      h("a", { class: "dash-more", href: cityHref(c.id, "dashboard", { sub: "quality" }) }, t("view_all"), icon("arrow-end"))),
    stackedBar(QUALITIES
      .map((q) => ({ label: t(`q_${q}`), value: summary.qualityCounts[q], color: QUALITY_COLOR[q] }))
      .filter((s) => s.value > 0)));
}

function domainCard(summary) {
  const items = summary.domains
    .map((d) => ({ label: pick(domain(d.domain)), done: d.computed, total: d.total }))
    .sort((a, b) => b.done / (b.total || 1) - a.done / (a.total || 1) || b.total - a.total);
  return h("section", { class: "card panel chart-card" },
    h("div", { class: "panel-head" },
      h("div", {},
        h("h2", { class: "card-title" }, t("db_matrix_title")),
        h("div", { class: "card-sub" }, t("db_heat_sub")))),
    domainMatrix(items));
}

/* only when the program actually maps to SDG goals */
function sdgCard(c) {
  const goalCounts = new Map();
  for (const pid of c.program) {
    const g = indicator(pid)?.goal;
    if (g) goalCounts.set(g, (goalCounts.get(g) || 0) + 1);
  }
  if (!goalCounts.size) return null;
  const segs = [...goalCounts.entries()]
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([g, n]) => ({ label: `SDG ${g}`, value: n, color: SDG_COLORS[g] || "var(--peri)" }));
  return h("section", { class: "card panel dash-span-12 chart-card" },
    h("div", { class: "panel-head" },
      h("div", {},
        h("h2", { class: "card-title" }, t("db_sdg_title")),
        h("div", { class: "card-sub" }, t("db_sdg_sub")))),
    h("div", { class: "chart-flex" },
      donut({ segments: segs, size: 140, stroke: 14, centerLabel: fmtNum(c.program.length), centerSub: t("cities_indicators") }),
      legendTable(segs)));
}

/* ---------- sub: results ----------
   One grid. Each domain is a group (its header + its cards) spanning as many columns as it
   has cards, on a subgrid, so the cards of every domain line up and small domains pack
   side by side instead of leaving two-thirds of a row empty. */

function dashResults(c, summary) {
  const lang = getLang();
  const rank = { computed: 0, missing_variables: 1, not_computable: 2 };
  const byDomain = new Map();
  for (const res of summary.results) {
    const d = res.indicator.domain;
    if (!byDomain.has(d)) byDomain.set(d, []);
    byDomain.get(d).push(res);
  }
  return h("div", { class: "res-grid" },
    [...byDomain.entries()].sort((a, b) => b[1].length - a[1].length).map(([d, results]) => {
      results.sort((a, b) => rank[a.status] - rank[b.status]);
      const done = results.filter((r) => r.status === "computed").length;
      return h("section", { class: `res-group n${Math.min(results.length, 3)}` },
        h("div", { class: "res-domain" },
          h("h3", { class: "rd-name" }, pick(domain(d))),
          h("span", { class: "meter" }, h("i", { style: `width:${Math.round((done / results.length) * 100)}%` })),
          h("span", { class: "rd-count" }, fmtFrac(done, results.length))),
        results.map((res) => resultCard(c, res, lang)));
    }));
}

function resultCard(c, res, lang) {
  const ind = res.indicator;

  if (res.status === "computed") {
    const target = c.targets?.[ind.id];
    const prog = targetProgress(target, res.value);
    return h("a", { class: "card clickable res-card", href: `#/indicator/${ind.id}` },
      h("div", { class: "res-name" }, pick(ind)),
      h("div", { class: "res-value" }, valueEl(res.value, unitOf(ind, lang))),
      trendStrip(c, ind),
      target && prog !== null ? h("div", { class: "res-target" },
        h("div", { class: "rt-row" },
          h("span", {}, t("db_progress_label")),
          h("bdi", { class: "num" }, `${Math.round(prog * 100)}%`)),
        h("div", { class: "prog" }, h("span", { style: `--pc:${prog >= 1 ? "var(--sage)" : "var(--accent)"}; width:${Math.round(prog * 100)}%` })),
        h("div", { class: "rt-row" },
          h("span", {}, `${t("db_baseline_label")} `, h("bdi", { class: "num" }, fmtNum(target.baseline_value))),
          h("span", {}, `${t("db_target_label")} `, h("bdi", { class: "num" }, target.target_period), " · ",
            h("bdi", { class: "num" }, fmtNum(target.target_value ?? target.target_max))))) : null,
      h("div", { class: "res-foot" },
        codeTag(ind.code),
        originTag(originOf(c, ind), ind),
        h("span", { class: "res-q" }, h("span", { class: "sdot", style: `--sc:${QUALITY_COLOR[res.quality]}` }), t(`q_${res.quality}`))));
  }

  if (res.status === "missing_variables") {
    const names = res.missing.map((m) => pick(variable(m))).join(lang === "ar" ? "، " : ", ");
    return h("div", { class: "card res-card res-wait" },
      h("div", { class: "res-name" }, pick(ind)),
      h("p", { class: "res-waitline" }, names === pick(ind) ? t("db_no_value") : t("waiting_for", { v: names })),
      h("div", { class: "res-foot" },
        codeTag(ind.code),
        h("a", { class: "res-enter", href: dataHref(c, res.missing[0]) }, t("enter_value"), icon("arrow-end"))));
  }

  return h("a", { class: "card clickable res-card res-track", href: `#/indicator/${ind.id}` },
    h("div", { class: "res-name" }, pick(ind)),
    h("p", { class: "res-waitline" }, t("pr_tracking_only")),
    h("div", { class: "res-foot" }, codeTag(ind.code)));
}

/* ---------- sub: trends (city line, plus a district line when one is chosen) ---------- */

function dashTrends(c) {
  const lang = getLang();
  const wrap = h("div", { class: "stack" });
  const district = c.area !== "city" ? c.areas.find((a) => a.id === c.area) : null;

  const tools = [];
  if (c.areas.length) {
    tools.push(h("label", { class: "tr-pick" },
      h("span", { class: "panel-hint" }, t("tr_compare_area")),
      h("select", { class: "select sm", onchange: (e) => setQuery({ area: e.target.value || null }) },
        h("option", { value: "" }, t("tr_city_only")),
        c.areas.map((a) => h("option", { value: a.id, selected: a.id === c.area }, pick(a))))));
  }
  for (const e of c.events || []) {
    tools.push(h("p", { class: "trend-note" }, icon("info"), h("b", {}, pick(e, "label")), h("span", {}, pick(e, "note"))));
  }
  if (tools.length) wrap.appendChild(h("div", { class: "tr-tools" }, tools));

  const cards = [];
  for (const pid of c.program) {
    const ind = indicator(pid);
    if (!ind?.formula?.expression) continue;
    if (JSON.stringify(ind.formula.expression).includes("completeness_pct")) continue; // data-process meta, not a city trend
    const cityPts = seriesFor(c.city, ind, "city");
    const distPts = district ? seriesFor(c.city, ind, district.id) : null;
    const main = distPts && computedPoints(distPts).length >= 2 ? distPts : cityPts;
    if (computedPoints(main).length < 2) continue;
    const ch = change(main);
    const unit = unitOf(ind, lang);
    const place = main === distPts ? district.id : "city";   // whose figure the card shows
    const series = [{ label: district && main === distPts ? pick(district) : t("tr_city"), color: "var(--accent)", points: main }];
    if (main === distPts && comparableScale(distPts, cityPts)) series.push({ label: t("tr_city"), color: "var(--ink-faint)", points: cityPts, dashed: true });
    cards.push(h("section", { class: "card panel trend-card" },
      h("div", { class: "trend-top" },
        h("div", { class: "trend-id" },
          h("h3", { class: "card-title" }, pick(ind)),
          h("div", { class: "trend-tags" }, codeTag(ind.code),
            originTag(indicatorOrigin(c, ind, place, { values: cityView(c.city, ch.to.period, place).values, period: ch.to.period }), ind))),
        h("div", { class: "trend-head" },
          h("div", { class: "th-val" }, valueEl(ch.to.value, unit)),
          deltaBadge(ch, directionOf(c, ind), { suffix: t("tr_since", { p: ch.from.period }) }),
          notesOn(c, ind, ch, place))),
      lineChart({
        periods: c.periods, series,
        markers: (c.events || []).map((e) => ({ period: e.period, label: pick(e, "label"), note: pick(e, "note") })),
        format: (v) => fmtNum(Math.abs(v) >= 1000 ? Math.round(v) : Math.round(v * 10) / 10),
      })));
  }
  if (!cards.length) {
    wrap.appendChild(emptyState({ icon: "chart", title: t("tr_empty") }));
    return wrap;
  }
  wrap.appendChild(h("div", { class: "trend-grid" }, cards));
  return wrap;
}

/* overlay the city line only when it lives on the district's scale (rates, per-capita,
   density) — a city total next to a district total would flatten the district line */
function comparableScale(a, b) {
  const pa = computedPoints(a).map((p) => Math.abs(p.value));
  const pb = computedPoints(b).map((p) => Math.abs(p.value));
  if (pb.length < 2 || !pa.length) return false;
  const ma = Math.max(...pa) || 1;
  const mb = Math.max(...pb) || 1;
  return Math.max(ma, mb) / Math.min(ma, mb) < 5;
}

/* ---------- sub: agencies & follow-up (one row per agency) ---------- */

function dashAgencies(c, summary, varsMap) {
  const rows = summary.agencyStats.map(({ agency, total, done }) => {
    const missing = [];
    for (const [vid, asg] of Object.entries(c.assignments)) {
      if (asg.agency_id !== agency.id) continue;
      const rec = c.values[vid];
      if (!rec || rec.value === null || rec.value === undefined || rec.quality === "missing") missing.push(vid);
    }
    return { agency, total, done, missing };
  }).sort((a, b) => b.missing.length - a.missing.length || b.total - a.total);

  if (!rows.length) return emptyState({ icon: "agency", title: t("as_unassigned"), action: h("a", { class: "btn", href: cityHref(c.id, "assign") }, t("ws_tab_assign")) });

  return h("div", { class: "stack" },
    requestCard(c, varsMap),
    h("section", { class: "card flush ag-list" },
      h("div", { class: "ag-row ag-head", "aria-hidden": "true" },
        h("span", {}, t("as_col_agency")),
        h("span", {}, t("as_col_status")),
        h("span", {}, t("filter_received")),
        h("span", {}, t("ag_missing_vars"))),
      rows.map(({ agency, total, done, missing }) => {
        const complete = total > 0 && done === total;
        const contact = [agency.contact_name, agency.contact_email].filter(Boolean).join(" · ");
        return h("div", { class: "ag-row" },
          h("div", { class: "ag-id" },
            h("div", { class: "ag-name", title: pick(agency) }, pick(agency)),
            h("div", { class: "ag-contact" }, contact || t("ag_no_contact"))),
          h("div", { class: "ag-state" },
            h("span", { class: "sdot", style: `--sc:${complete ? "var(--sage)" : total ? "var(--gold)" : "var(--ink-faint)"}` }),
            complete ? t("ag_complete") : total ? t("ag_late") : t("ag_no_vars")),
          h("div", { class: "ag-load" },
            h("span", { class: "meter" }, h("i", { style: `width:${total ? Math.round((done / total) * 100) : 0}%` })),
            fmtFrac(done, total)),
          h("div", { class: "ag-missing" },
            missing.length
              ? [...missing.slice(0, 3).map((vid) => h("a", { href: dataHref(c, vid) }, pick(variable(vid)))),
                missing.length > 3 ? h("span", { class: "chip count" }, `+${missing.length - 3}`) : null]
              : h("span", { class: "ag-none" }, "—")));
      })),
    h("div", { class: "row" },
      h("a", { class: "btn", href: cityHref(c.id, "assign") }, icon("assign"), t("ws_tab_assign")),
      h("a", { class: "btn", href: cityHref(c.id, "data") }, icon("table"), t("ws_tab_data"))));
}

/* ---------- sub: data quality ---------- */

function dashQuality(c, summary, varsMap) {
  const wrap = h("div", { class: "stack" });
  const qc = summary.qualityCounts;
  const qualitySegs = QUALITIES.map((q) => ({ label: t(`q_${q}`), value: qc[q], color: QUALITY_COLOR[q] }));

  /* quality per domain (worst-of computed results; blocked ones count as missing) */
  const domRows = summary.domains.map((d) => {
    const counts = { validated: 0, estimated: 0, pending: 0, missing: 0 };
    for (const r of summary.results) {
      if (r.indicator.domain !== d.domain) continue;
      counts[r.status === "computed" ? r.quality : "missing"] += 1;
    }
    return { label: pick(domain(d.domain)), counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
  });

  wrap.appendChild(h("div", { class: "grid-2" },
    h("section", { class: "card panel chart-card" },
      h("div", { class: "panel-head" },
        h("div", {},
          h("h2", { class: "card-title" }, t("db_quality_title")),
          h("div", { class: "card-sub" }, t("db_quality_caption")))),
      h("div", { class: "chart-flex q-donut" },
        donut({ segments: qualitySegs, size: 140, stroke: 14, centerLabel: fmtNum(qualitySegs.reduce((a, s) => a + s.value, 0)), centerSub: t("cat_vars") }),
        legendTable(qualitySegs))),
    h("section", { class: "card panel chart-card" },
      h("div", { class: "panel-head" },
        h("h2", { class: "card-title" }, t("q_by_domain")),
        h("div", { class: "q-key" }, QUALITIES.map((q) =>
          h("span", {}, h("i", { class: `q-sw q-${q}`, style: `--qc:${QUALITY_COLOR[q]}` }), t(`q_${q}`))))),
      h("div", { class: "q-rows" }, domRows.map((row) =>
        h("div", { class: "q-row" },
          h("span", { class: "q-label", title: row.label }, row.label),
          h("span", { class: "q-bar" }, QUALITIES.filter((q) => row.counts[q]).map((q) =>
            h("i", { class: `q-${q}`, style: `--qc:${QUALITY_COLOR[q]}; width:${(row.counts[q] / (row.total || 1)) * 100}%`, title: `${t(`q_${q}`)} ${row.counts[q]}` }))),
          h("bdi", { class: "q-val num" }, String(row.total))))))));

  /* values needing attention: missing first */
  const order = { missing: 0, pending: 1, estimated: 2 };
  const weak = [...varsMap.keys()]
    .map((vid) => ({ vid, q: c.values[vid]?.quality || "missing" }))
    .filter((w) => w.q !== "validated")
    .sort((a, b) => (order[a.q] ?? 3) - (order[b.q] ?? 3));

  const card = h("section", { class: "card flush" },
    h("div", { class: "panel-head q-weak-head" },
      h("div", {},
        h("h2", { class: "card-title" }, t("q_weak_title")),
        h("div", { class: "card-sub" }, t("q_weak_sub"))),
      weak.length ? h("span", { class: "chip count" }, String(weak.length)) : null));

  if (!weak.length) {
    card.appendChild(h("p", { class: "dash-none ok" }, icon("check"), t("q_all_good")));
  } else {
    card.appendChild(h("div", { class: "table-wrap q-table" },
      h("table", { class: "tbl" },
        h("thead", {}, h("tr", {},
          h("th", {}, t("as_col_variable")),
          h("th", {}, t("as_col_agency")),
          h("th", {}, t("de_quality")),
          h("th", {}, t("as_col_status")))),
        h("tbody", {}, weak.map(({ vid, q }) => {
          const asg = c.assignments[vid];
          const agency = c.agencies.find((a) => a.id === asg?.agency_id);
          return h("tr", { class: q === "missing" ? "attn" : null },
            h("td", { class: "key" }, h("a", { href: dataHref(c, vid) }, pick(variable(vid)))),
            h("td", { class: "muted" }, agency ? pick(agency) : t("as_unassigned")),
            h("td", {}, qualityChip(q)),
            h("td", { class: "muted" }, t(`rs_${asg?.status || "not_started"}`)));
        })))));
  }
  wrap.appendChild(card);
  return wrap;
}
