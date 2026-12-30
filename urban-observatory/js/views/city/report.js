/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* City workspace — observatory report: a print-ready A4 document generated from the
   same slice the dashboard uses (period/area from the URL). Paper-white in both
   themes; window.print() turns it into a PDF.

   Above the sheet: a sticky glass toolbar (print, copy link). The sheet:
   cover (city still band + facts) · executive summary · key results by domain ·
   districts · data gaps & follow-up · method & sources. */

import { t, pick, fmtNum, getLang } from "../../core/i18n.js";
import { indicator, variable, unitLabel, domain, framework } from "../../core/data.js";
import { computeIndicator, targetProgress } from "../../core/engine.js";
import { cityView } from "../../core/store.js";
import { seriesFor, changeAt } from "../../core/series.js";
import { sourcesFor, sourceInput, sourceLicense, indicatorOrigin, comparisonNotes } from "../../core/sources.js";
import { h, toast, icon } from "../../ui/dom.js";
import { originTag, nearUn } from "../../ui/provenance.js";

const isMeta = (ind) => JSON.stringify(ind.formula?.expression || "").includes("completeness_pct");
const unitOf = (ind) => ind.formula?.output_unit || ind.unit;

/* one precision rule per figure, so a column never mixes 23,373.96 with 265.08:
   percentages 1 decimal; otherwise by magnitude of `scale` (a block's largest value) */
function digitsFor(unit, scale) {
  if (unit === "percent") return 1;
  const a = Math.abs(scale);
  return a >= 1000 ? 0 : a >= 10 ? 1 : 2;
}

/* a figure as one LTR run; "%" glued to it, any other unit after it in small dim type */
function fig(value, unit, scale = value) {
  const v = h("bdi", { class: "num", dir: "ltr" }, fmtNum(value, digitsFor(unit, scale)), unit === "percent" ? "%" : null);
  return unit && unit !== "percent" ? [v, h("span", { class: "rp-unit" }, " ", unitLabel(unit, getLang()))] : v;
}

/* change colour follows the indicator's direction; an amount with none stays neutral */
function tone(delta, ind) {
  const dir = ind.direction === "higher_is_better" ? 1 : ind.direction === "lower_is_better" ? -1 : 0;
  const g = Math.sign(delta) * dir;
  return g > 0 ? "good" : g < 0 ? "bad" : "flat";
}

export function reportTab(c, summary) {
  const lang = getLang();
  const district = c.area !== "city" ? c.areas.find((a) => a.id === c.area) : null;
  const today = new Date().toISOString().slice(0, 10);
  const place = district ? `${pick(district)} — ${pick(c)}` : pick(c);

  const sheet = h("article", { class: "report-sheet", lang, dir: lang === "ar" ? "rtl" : "ltr" },
    cover(c, place, today),
    sectionSummary(c, summary),
    sectionResults(c, summary),
    !district && c.areas.length ? sectionDistricts(c) : null,
    sectionGaps(c, summary),
    sectionMethod(c, summary),
    h("footer", { class: "rp-foot" }, ...withDate(t("rp_footer", { date: "{date}" }), today)));

  return h("div", { class: "report-wrap" }, toolbar(c, place), sheet);
}

/* sticky glass bar: what this document is, and what you can do with it (primary last) */
function toolbar(c, place) {
  return h("div", { class: "report-actions", role: "toolbar", "aria-label": t("rp_title") },
    h("div", { class: "ra-doc" },
      h("span", { class: "ra-ico" }, icon("report")),
      h("div", { class: "ra-text" },
        h("b", {}, t("rp_title")),
        h("span", {}, place, " · ", h("bdi", { class: "num", dir: "ltr" }, String(c.period)), " · A4"))),
    h("span", { class: "ra-hint" }, t("rp_print_hint")),
    h("button", {
      class: "btn", onclick: async () => {
        try { await navigator.clipboard.writeText(location.href); toast(t("rp_link_copied")); } catch { toast(location.href); }
      },
    }, t("rp_copy_link")),
    h("button", { class: "btn primary", onclick: () => window.print() }, icon("download"), t("rp_print")));
}

/* split a sentence around {date} so the date can sit in its own LTR <bdi> */
function withDate(sentence, date) {
  const [a, b = ""] = sentence.split("{date}");
  return [a, h("bdi", {}, date), b];
}

/* ---------------- sections ---------------- */

/* the cover: the city's stage still as a band (deep-ink survey plate when there is
   none yet), then the document facts on hairlines */
function cover(c, place, today) {
  return h("header", { class: "rp-cover" },
    h("div", { class: "rp-band", style: `--still: url("${stillURL(c.id)}")` },
      h("div", { class: "rp-brand" }, h("span", { class: "rp-mark", html: MARK }), t("rp_title")),
      h("h1", { class: "rp-city" }, place)),
    h("dl", { class: "rp-meta" },
      meta(t("cities_period"), c.period),
      meta(t("rp_country"), pick(c, "country") || "—", false),
      c.population ? meta(t("rp_population"), fmtNum(c.population)) : null,
      meta(t("rp_generated"), today)));
}

/* the observatory mark as vector, so it prints crisply (the shell's CSS gradient mark does not) */
const MARK = `<svg viewBox="0 0 26 26" aria-hidden="true"><defs><linearGradient id="rpMarkG" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2d3f7a"/><stop offset="1" stop-color="#1b2a55"/></linearGradient></defs><rect width="26" height="26" rx="7.5" fill="url(#rpMarkG)"/><circle cx="13" cy="13" r="2.4" fill="#fff"/><circle cx="13" cy="13" r="5.8" fill="none" stroke="#fff" stroke-opacity=".78" stroke-width="1.2"/><circle cx="13" cy="13" r="9.2" fill="none" stroke="#fff" stroke-opacity=".36" stroke-width="0.9"/></svg>`;

/* absolute, because a url() inside a custom property resolves against the sheet that uses it */
const stillURL = (id) => new URL(`assets/stage/${encodeURIComponent(id)}.jpg`, document.baseURI).href;

const meta = (k, v, isNum = true) => h("div", {}, h("dt", {}, k), h("dd", { class: isNum ? "num" : null }, v));

function section(n, title, ...body) {
  return h("section", { class: "rp-section" },
    h("h2", { class: "rp-h" }, h("span", { class: "rp-n num" }, String(n).padStart(2, "0")), title),
    ...body);
}

function sectionSummary(c, s) {
  const q = s.qualityCounts;
  const qTotal = q.validated + q.estimated + q.pending + q.missing;
  const weak = q.estimated + q.pending;
  let rb = "rb_not_ready";
  if (s.completeness >= 80) rb = weak > 0 ? "rb_caveats" : "rb_ready";
  else if (s.completeness >= 30) rb = "rb_partial";
  return section(1, t("rp_s_summary"),
    h("div", { class: `rp-verdict ${rb}` },
      h("b", {}, t(rb)), h("span", {}, t(`${rb}_sub`))),
    h("div", { class: "rp-kpis" },
      kpi(fmtNum(c.program.length), t("db_kpi_program")),
      // "5/10" as one LTR run: the denominator recedes, the count leads
      kpi([fmtNum(s.computed), h("small", {}, `/${fmtNum(s.computable)}`)], t("db_kpi_computed")),
      kpi([String(s.completeness), h("small", {}, "%")], t("db_kpi_completeness")),
      kpi([String(qTotal ? Math.round((q.validated / qTotal) * 100) : 0), h("small", {}, "%")], t("rp_validated_share"))));
}

const kpi = (v, label) => h("div", { class: "rp-kpi" }, h("bdi", { class: "num", dir: "ltr" }, v), h("span", {}, label));

function sectionResults(c, s) {
  const byDomain = new Map();
  for (const res of s.results) {
    if (isMeta(res.indicator)) continue;
    const d = res.indicator.domain;
    if (!byDomain.has(d)) byDomain.set(d, []);
    byDomain.get(d).push(res);
  }
  const multi = c.periods.length > 1;
  const cols = [t("rp_col_indicator"), t("rp_col_value"), multi ? t("rp_col_change") : null, t("de_quality"), t("rp_col_target")].filter(Boolean);
  // data-label repeats the column name for the stacked (phone) layout
  const cell = (i, content, cls) => h("td", { class: [cls, content === null ? "nil" : null].filter(Boolean).join(" ") || null, "data-label": cols[i] },
    content ?? "—");
  const rows = [];
  const notes = [];   // why a change is not a plain one: numbered in the table, spelled out under it
  const refs = (ind, ch) => comparisonNotes(c, ind, ch.from.period, ch.to.period, c.area).map((n) => {
    if (!notes.includes(n)) notes.push(n);
    return notes.indexOf(n) + 1;
  }).sort((a, b) => a - b).map((k) => h("sup", { class: "rp-ref num" }, String(k)));
  for (const [d, list] of byDomain) {
    rows.push(h("tr", { class: "rp-group" }, h("td", { colspan: multi ? 5 : 4 }, pick(domain(d)))));
    for (const res of list) {
      const ind = res.indicator;
      const ok = res.status === "computed";
      const ch = multi && ok ? changeAt(seriesFor(c.city, ind, c.area), c.period) : null;
      const prog = ok ? targetProgress(c.targets?.[ind.id], res.value) : null;
      rows.push(h("tr", {},
        h("td", { class: "rp-ind" }, h("span", { class: "rp-name" }, pick(ind)), ok ? originTag(indicatorOrigin(c, ind, c.area, { values: c.values, period: c.period }), ind) : null),
        cell(1, ok ? fig(res.value, unitOf(ind)) : null, "rp-val"),
        multi ? cell(2, ch && ch.pct !== null ? [change(ch, ind), ...refs(ind, ch)] : null) : null,
        cell(multi ? 3 : 2, ok
          ? h("span", { class: "rp-q", "data-q": res.quality }, t(`q_${res.quality}`))
          : h("span", { class: "rp-q", "data-q": "blocked" }, t("db_blocked"))),
        cell(multi ? 4 : 3, prog !== null ? h("bdi", { class: "num", dir: "ltr" }, `${Math.round(prog * 100)}%`) : null)));
    }
  }
  return section(2, t("rp_s_results"),
    h("div", { class: "rp-scroll" },
      h("table", { class: "rp-table rp-results" },
        h("thead", {}, h("tr", {}, cols.map((label) => h("th", {}, label)))),
        h("tbody", {}, rows))),
    notes.length ? h("ol", { class: "rp-notes" }, notes.map((n) => h("li", {}, pick(n, "note")))) : null);
}

/* ▲/▼ and the % change, coloured by the indicator's direction; "±0%" when it rounds away */
function change(ch, ind) {
  const pct = Math.round(Math.abs(ch.pct) * 10) / 10;
  if (!pct) return h("bdi", { class: "num rp-flat", dir: "ltr" }, "±0%");
  return h("bdi", { class: `num rp-${tone(ch.abs, ind)}`, dir: "ltr" }, `${ch.abs > 0 ? "▲" : "▼"} ${fmtNum(pct, 1)}%`);
}

/* top & bottom districts for the first two district-level indicators.
   Bars are neutral accent: a ranking is not an alarm. */
function sectionDistricts(c) {
  const lang = getLang();
  const blocks = [];
  for (const pid of c.program) {
    const ind = indicator(pid);
    if (!ind?.formula?.expression || isMeta(ind)) continue;
    const vals = c.areas
      .map((a) => ({ a, values: cityView(c.city, c.period, a.id).values }))
      .map(({ a, values }) => ({ a, r: computeIndicator(ind, values), o: indicatorOrigin(c, ind, a.id, { values, period: c.period }) }))
      .filter((x) => x.r.status === "computed")
      .sort((x, y) => y.r.value - x.r.value);
    if (vals.length < c.areas.length * 0.6) continue;
    const max = vals[0].r.value || 1;
    const unit = unitOf(ind);
    const row = ({ a, r }, i, rank) => h("div", { class: "rp-bar-row" },
      h("span", { class: "rk num" }, String(rank ?? i + 1)),
      h("span", { class: "rn" }, pick(a)),
      h("span", { class: "rb" }, h("i", { style: `width:${Math.max(1.5, (r.value / max) * 100)}%` })),
      h("span", { class: "rv" }, h("bdi", { class: "num", dir: "ltr" }, fmtNum(r.value, digitsFor(unit, max)), unit === "percent" ? "%" : null)));
    blocks.push(h("div", { class: "rp-dist" },
      h("h3", {}, pick(ind), unit !== "percent" ? h("span", { class: "rp-unit" }, ` · ${unitLabel(unit, lang)}`) : null,
        originTag((vals.find((x) => x.o?.kind === "edited") || vals[0]).o, ind)),   // one typed value and the ranking is no longer the provider's
      h("div", { class: "rp-dist-cols" },
        h("div", {}, h("div", { class: "rp-sub" }, t("rp_highest")), vals.slice(0, 5).map((x, i) => row(x, i))),
        h("div", { class: "rp-low" }, h("div", { class: "rp-sub" }, t("rp_lowest")),
          vals.slice(-5).reverse().map((x, i) => row(x, i, vals.length - i))))));
    if (blocks.length === 2) break;
  }
  if (!blocks.length) return null;
  return section(3, t("rp_s_districts", { n: c.areas.length }), ...blocks);
}

function sectionGaps(c, s) {
  const blocks = new Map();
  for (const res of s.results) for (const m of res.missing) blocks.set(m, (blocks.get(m) || 0) + 1);
  const items = [...blocks.entries()].sort((a, b) => b[1] - a[1]);
  const n = c.areas.length && c.area === "city" ? 4 : 3;
  if (!items.length) return section(n, t("rp_s_gaps"), h("p", { class: "rp-ok" }, t("db_no_followup")));
  return section(n, t("rp_s_gaps"),
    h("p", { class: "rp-lead" }, t("rp_gaps_lead", { n: items.length })),
    h("div", { class: "rp-scroll" },
      h("table", { class: "rp-table rp-gaps" },
        h("thead", {}, h("tr", {}, h("th", {}, t("as_col_variable")), h("th", {}, t("as_col_agency")), h("th", { class: "end" }, t("rp_col_blocks")))),
        h("tbody", {}, items.map(([vid, k]) => {
          const asg = c.assignments[vid];
          const agency = c.agencies.find((a) => a.id === asg?.agency_id);
          return h("tr", {},
            h("td", { class: "rp-ind" }, pick(variable(vid))),
            h("td", {}, agency ? pick(agency) : h("span", { class: "rp-dim" }, t("as_unassigned"))),
            h("td", { class: "num end" }, String(k)));
        })))));
}

/* a name that may be English inside Arabic prose: isolated, and tagged when it is Latin */
const name = (s) => h("bdi", { lang: /[؀-ۿ]/.test(s) ? null : "en" }, s);

function joined(items, sep) {
  return items.flatMap((x, i) => (i ? [sep, ...[x].flat()] : [x].flat()));
}

function sectionMethod(c, s) {
  const ar = getLang() === "ar";
  const fws = new Map();
  const ev = { observatory: [], official_metadata: [], proxy: [], title_derived: [] };   // whose formula each indicator uses
  for (const pid of c.program) {
    const ind = indicator(pid);
    if (!ind) continue;
    fws.set(ind.framework, (fws.get(ind.framework) || 0) + 1);
    if (ind.evidence in ev) ev[ind.evidence].push(ind);
  }
  // each formula's owner names its indicators; the largest group, last, is the rest of the program
  const owners = Object.entries(ev).filter(([, list]) => list.length).sort((a, b) => a[1].length - b[1].length);
  const named = (list, k) => (k < owners.length - 1 ? joined(list.map((i) => name(pick(i))), ar ? "؛ " : "; ") : t(k ? "rp_rest_ind" : "rp_all_ind"));
  const reg = sourcesFor(c);
  const sources = new Set();
  if (!reg) for (const rec of Object.values(c.values)) if (rec?.source && rec.value !== null) sources.add(rec.source);
  const n = c.areas.length && c.area === "city" ? 5 : 4;
  const count = (k) => h("bdi", { class: "num", dir: "ltr" }, String(k));
  return section(n, t("rp_s_method"),
    h("ul", { class: "rp-list" },
      h("li", {}, h("b", {}, t("rp_frameworks")),
        joined([...fws.entries()].map(([f, k]) => [name(pick(framework(f))), " (", count(k), ")"]), ar ? "، " : ", ")),
      owners.length ? h("li", {}, h("b", {}, t("rp_whose")), h("ul", { class: "rp-src" },
        owners.map(([owner, list], k) => h("li", {}, t(`ev_${owner}`), ": ", named(list, k), " (", count(list.length), ")")),
        ev.observatory.filter((i) => i.near_un).map((i) => h("li", { class: "rp-near" }, name(pick(i)), " · ", nearUn(i, c.id))))) : null,
      h("li", {}, h("b", {}, t("rp_rules")), t("rp_rules_text")),
      sources.size ? h("li", {}, h("b", {}, t("rp_sources")), joined([...sources].slice(0, 8).map(name), ar ? "؛ " : "; ")) : null,
      reg ? h("li", {}, h("b", {}, t("rp_sources")), h("ul", { class: "rp-src" }, inputLines(c, reg))) : null,
      reg ? h("li", {}, h("b", {}, t("rp_sources_at")), h("bdi", { dir: "ltr" }, sourcesUrl())) : null));
}

// printed on paper, so the public address, in the report's own language
const sourcesUrl = () => `${location.origin}${location.pathname}?lang=${getLang()}#/sources`;

/* the datasets behind this report's values: provider, dataset with its codes, license */
function inputLines(c, reg) {
  const used = new Set(Object.keys(c.values).filter((v) => c.values[v]?.value != null && reg.values[v])
    .flatMap((v) => reg.values[v][c.area === "city" ? "city" : "area"].inputs || reg.values[v].inputs));
  const sets = new Map();
  for (const i of [...used].map(sourceInput)) {
    const key = `${i.provider_en}|${i.dataset}|${i.license}`;
    sets.set(key, [...(sets.get(key) || []), i]);
  }
  return [...sets.values()].map((list) => {
    const [i] = list;
    const lic = sourceLicense(i.license);
    return h("li", {}, pick(i, "provider"), " · ", name(i.dataset), " ", h("bdi", { dir: "ltr" }, `(${list.map((x) => x.code).join(", ")})`), " · ",
      lic.name ? name(lic.name) : pick(lic), i.license_scope_en ? [" · ", pick(i, "license_scope")] : null);
  });
}
