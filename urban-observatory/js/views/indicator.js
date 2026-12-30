/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Indicator detail: page head (actions: add to a city, show on the map), the formula
   as the hero panel, the definition as body text, the required-variables table,
   a quiet profile list, and "In cities" — the latest value, trend and change in
   every city whose program includes the indicator. */

import { t, pick, getLang, fmtNum, nnbsp } from "../core/i18n.js";
import { indicator, variable, owner, framework, domain, unitLabel, isComputable } from "../core/data.js";
import { h, chip, codeTag, pageHead, num, icon, openModal, toast, emptyState } from "../ui/dom.js";
import { cities, addIndicators, periodLabel, cityView } from "../core/store.js";
import { computeIndicator } from "../core/engine.js";
import { seriesFor, computedPoints, changeAt } from "../core/series.js";
import { cityHref } from "../core/router.js";
import { CITY_AREA } from "../core/migrate.js";
import { sparkline, deltaBadge } from "../ui/charts.js";
import { indicatorOrigin, comparisonNotes } from "../core/sources.js";
import { originTag, originText, compareNote, sourcesHref, nearUn } from "../ui/provenance.js";
import { altName } from "./catalog.js";
import { isShowcase } from "./story.js";

export function renderIndicator(id) {
  const ind = indicator(id);
  const root = h("div", { class: "screen stagger det-screen" });
  if (!ind) {
    root.appendChild(emptyState({
      icon: "catalog", title: t("det_not_found"), sub: t("det_not_found_sub", { id }),
      action: h("a", { class: "btn", href: "#/catalog" }, icon("arrow-start"), t("det_back")),
    }));
    return root;
  }
  const lang = getLang();
  const alt = altName(ind);
  const inCities = cityRows(ind);
  const mapCity = inCities.find((r) => r.mappable);

  /* header: breadcrumb eyebrow, title, code tag (status dot) + in Arabic the English name */
  root.appendChild(pageHead({
    eyebrow: [{ label: t("nav_catalog"), href: "#/catalog" }, pick(domain(ind.domain)), pick(framework(ind.framework))],
    title: pick(ind),
    cls: pick(ind).length > 70 ? "long-title" : null,
    sub: h("span", { class: "det-sub" },
      codeTag(ind.code || ind.id, ind.status),
      alt ? h("span", { class: "det-alt", lang: "en" }, alt) : null),
    actions: [
      mapCity ? h("a", { class: "btn", href: cityHref(mapCity.c.id, "map", { ind: ind.id }) }, icon("map"), t("show_on_map")) : null,
      h("button", { class: "btn primary", type: "button", onclick: () => pickCityModal(ind) }, icon("plus"), t("add_to_city")),
    ],
  }));

  const main = h("div", { class: "det-main" });
  const side = h("div", { class: "det-side" });
  root.appendChild(h("div", { class: "detail-layout" }, main, side));

  main.appendChild(formulaPanel(ind, lang));

  /* definition — Arabic translation preferred in Arabic mode, the official English under it */
  const defAr = ind.definition_ar || "";
  const defText = nnbsp(lang === "ar" && defAr ? defAr : ind.definition_en);
  if (defText) {
    const enOnly = lang === "ar" && !defAr;
    main.appendChild(h("section", { class: "det-def" },
      h("div", { class: "det-section-head" },
        h("h2", { class: "det-h2" }, t("det_definition")),
        enOnly ? h("span", { class: "panel-hint" }, t("det_definition_en_note")) : null),
      h("p", { class: "det-def-text", dir: enOnly ? "ltr" : null, lang: enOnly ? "en" : null }, defText),
      lang === "ar" && defAr && ind.definition_en
        ? h("p", { class: "det-def-alt", dir: "ltr", lang: "en" }, ind.definition_en) : null));
  }

  /* required variables */
  if (ind.variables.length) {
    main.appendChild(h("section", { class: "det-vars" },
      h("div", { class: "det-section-head" },
        h("h2", { class: "det-h2" }, t("det_variables")),
        h("span", { class: "panel-hint" }, h("span", { class: "num" }, fmtNum(ind.variables.length)), " ", t("cat_vars"))),
      h("div", { class: "table-wrap" },
        h("table", { class: "tbl" },
          h("thead", {}, h("tr", {},
            h("th", {}, t("det_var_name")),
            h("th", {}, t("det_var_unit")),
            h("th", {}, t("det_var_role")),
            h("th", {}, t("det_var_owner")))),
          h("tbody", {}, ind.variables.map((vid) => {
            const v = variable(vid);
            return h("tr", {},
              h("td", { class: "key" },
                h("div", {}, pick(v) || vid),
                h("bdi", { class: "var-id", dir: "ltr" }, vid)),
              h("td", {}, unitLabel(v?.unit, lang)),
              h("td", {}, chip(t(`role_${v?.var_type || "measure"}`), "var(--peri)", { dot: false })),
              h("td", { class: "ink-dim" }, pick(owner(v?.owner_id))));
          }))))));
  }

  /* disaggregation */
  if (ind.disaggregation?.length) {
    const items = lang === "ar" && ind.disaggregation_ar?.length === ind.disaggregation.length
      ? ind.disaggregation_ar
      : ind.disaggregation;
    main.appendChild(h("section", { class: "det-disagg" },
      h("div", { class: "det-section-head" }, h("h2", { class: "det-h2" }, t("det_disagg"))),
      h("div", { class: "chip-row" }, items.map((d) => chip(d, "var(--peri)", { dot: false })))));
  }

  side.appendChild(inCitiesPanel(ind, inCities, lang));
  side.appendChild(profilePanel(ind, lang));
  return root;
}

/* ---------- formula: the hero panel ---------- */

function formulaPanel(ind, lang) {
  const unit = unitLabel(ind.formula?.output_unit || ind.unit, lang);
  const panel = h("section", { class: "card formula-hero" },
    h("div", { class: "fh-head" },
      h("h2", { class: "fh-title" }, t("det_formula")),
      unit ? h("span", { class: "fh-unit" }, t("det_unit"), h("b", {}, unit)) : null));

  if (!isComputable(ind)) {
    panel.appendChild(h("div", { class: "fh-none" },
      h("span", { class: "sdot", style: "--sc:var(--st-indexed)" }),
      h("div", {},
        h("div", { class: "fh-none-title" }, t("st_indexed")),
        h("p", {}, t("det_formula_none")))));
    return panel;
  }

  panel.appendChild(h("div", { class: "formula-eq" }, renderExpr(ind.formula.expression, true)));

  const descAr = ind.formula.description_ar || "";
  const desc = nnbsp(lang === "ar" && descAr ? descAr : ind.formula.description_en);
  if (desc) {
    const en = lang === "ar" && !descAr;
    panel.appendChild(h("p", { class: "fh-desc", dir: en ? "ltr" : null, lang: en ? "en" : null }, desc));
  }
  const arMode = lang === "ar" && ind.formula.assumptions_ar?.length;
  const assum = arMode ? ind.formula.assumptions_ar : ind.formula.assumptions;
  if (assum?.length) {
    const en = lang === "ar" && !arMode;
    panel.appendChild(h("div", { class: "fh-assum" },
      h("h3", {}, t("det_assumptions")),
      h("ul", { dir: en ? "ltr" : null, lang: en ? "en" : null }, assum.map((a) => h("li", {}, nnbsp(a))))));
  }
  /* the Observatory's own formula says so, and how it differs from the UN indicator it resembles */
  if (ind.evidence === "observatory") panel.appendChild(h("div", { class: "fh-assum" },
    h("h3", {}, t("det_whose")),
    h("p", {}, t("ev_observatory"), "."),
    ind.near_un ? h("p", {}, nearUn(ind)) : null,
    ind.near_un ? h("a", { class: "fh-doc", href: ind.near_un.document, target: "_blank", rel: "noopener" }, t("near_un_doc"), icon("external")) : null));
  return panel;
}

/* ---------- in cities ---------- */

/* every real city whose program has the indicator (the fictional sandbox city's numbers never sit
   beside real ones): its city-wide series, the latest computed point, the change from the
   previous computed period, and whether the map can show it */
function cityRows(ind) {
  if (!isComputable(ind)) return [];
  return cities().filter((c) => isShowcase(c) && c.program.includes(ind.id)).map((c) => {
    const points = seriesFor(c, ind, CITY_AREA);
    const done = computedPoints(points);
    const last = done[done.length - 1] || null;
    return {
      c, points, last,
      ch: last ? changeAt(points, last.period) : null,
      origin: last ? indicatorOrigin(c, ind, CITY_AREA, { values: cityView(c, last.period).values, period: last.period }) : null,
      now: last ? null : computeIndicator(ind, cityView(c).values),
      mappable: Boolean(last) && mappable(c, ind),
    };
  });
}

/* the workspace map lists an indicator once most districts compute in some period (map.js rule) */
function mappable(c, ind) {
  if (!c.areas?.length || JSON.stringify(ind.formula.expression).includes("completeness_pct")) return false;
  return c.periods.some((p) => {
    let n = 0;
    for (const a of c.areas) if (computeIndicator(ind, cityView(c, p, a.id).values).status === "computed") n += 1;
    return n >= c.areas.length * 0.6;
  });
}

function inCitiesPanel(ind, rows, lang) {
  const unit = unitLabel(ind.formula?.output_unit || ind.unit, lang);
  const panel = h("section", { class: "card det-cities" },
    h("div", { class: "card-head" },
      h("div", {},
        h("h2", { class: "card-title" }, t("det_in_cities")),
        rows.length ? h("p", { class: "card-sub" }, t("det_in_cities_sub")) : null)));

  if (!rows.length) {
    panel.appendChild(h("p", { class: "dc-none" }, t("det_in_cities_none")));
    return panel;
  }

  panel.appendChild(h("ul", { class: "dc-list" }, rows.map((r) => {
    const { c, last } = r;
    const head = h("div", { class: "dc-head" },
      h("a", { class: "dc-name", href: cityHref(c.id, "dashboard") }, pick(c)),
      last ? h("bdi", { class: "dc-period num", dir: "ltr" }, last.period) : null);

    if (!last) {
      const miss = (r.now?.missing || []).map((m) => pick(variable(m)) || m);
      return h("li", { class: "dc-row waiting" }, head,
        h("p", { class: "dc-wait" }, miss.length ? t("waiting_for", { v: miss.join(lang === "ar" ? "، " : ", ") }) : t("db_blocked")),
        h("a", { class: "dc-link", href: cityHref(c.id, "data") }, t("enter_value"), icon("arrow-end")));
    }

    return h("li", { class: "dc-row" }, head,
      h("div", { class: "dc-body" },
        h("div", { class: "dc-figure" },
          num(last.value, unit, { cls: "dc-val" }),
          r.ch ? deltaBadge(r.ch, ind.direction, { title: t("tr_vs_prev", { p: r.ch.from.period }) }) : null,
          r.ch ? compareNote(comparisonNotes(c, ind, r.ch.from.period, r.ch.to.period, CITY_AREA)) : null),
        computedPoints(r.points).length >= 2
          ? h("div", { class: "dc-spark", dir: "ltr" }, sparkline(r.points, { width: 88, height: 28 }))
          : null),
      r.origin ? h("p", { class: "dc-origin" }, originTag(r.origin, ind), originText(r.origin, ind)) : null,
      h("div", { class: "dc-links" },
        r.origin ? h("a", { class: "dc-link", href: sourcesHref(ind.id) }, icon("info"), t("src_link")) : null,
        h("a", { class: "dc-link", href: cityHref(c.id, "dashboard") }, t("open_dashboard"), icon("arrow-end")),
        r.mappable ? h("a", { class: "dc-link", href: cityHref(c.id, "map", { ind: ind.id }) }, icon("map"), t("show_on_map")) : null));
  })));
  return panel;
}

/* ---------- profile: a quiet definition list ---------- */

function profilePanel(ind, lang) {
  const profile = [
    [t("det_framework"), pick(framework(ind.framework))],
    [t("det_unit"), unitLabel(ind.unit, lang)],
    ind.goal ? [t("det_goal"), h("bdi", { class: "num", dir: "ltr" }, `SDG ${ind.goal}`)] : null,
    ind.sdg_target ? [t("det_target"), h("bdi", { class: "num", dir: "ltr" }, ind.sdg_target)] : null,
    ind.difficulty && ["low", "medium", "hard"].includes(ind.difficulty) ? [t("det_difficulty"), t(`diff_${ind.difficulty}`)] : null,
    ind.availability && ["high", "medium", "low"].includes(ind.availability) ? [t("det_availability"), t(`avail_${ind.availability}`)] : null,
    [t("det_owner"), pick(owner(ind.owner_id))],
    ind.evidence ? [t("det_evidence"), t(`ev_${ind.evidence}`)] : null,
    ind.methodology_url ? [t(ind.classification === "proxy" ? "det_reference" : "det_methodology"),
      h("a", { href: ind.methodology_url, target: "_blank", rel: "noopener" }, t("det_method_link"), icon("external"))] : null,
  ].filter(Boolean);

  return h("section", { class: "det-profile" },
    h("h2", { class: "dp-title" }, t("det_props")),
    h("dl", {}, profile.map(([k, v]) => h("div", { class: "dp-item" }, h("dt", {}, k), h("dd", {}, v)))));
}

/* ---------- add to a city ---------- */

export function pickCityModal(ind) {
  const list = cities();
  const body = h("div", { class: "pick-city" });
  if (!list.length) {
    body.appendChild(emptyState({
      icon: "cities", title: t("det_no_cities"),
      action: h("a", { class: "btn primary", href: "#/cities", onclick: () => modal.close() }, t("ov_cta_city")),
    }));
  } else {
    for (const c of list) {
      const inProgram = c.program.includes(ind.id);
      body.appendChild(h("button", {
        class: "pick-city-row", type: "button",
        disabled: inProgram,
        onclick: () => {
          addIndicators(c.id, [ind.id], indicator);
          modal.close();
          toast(`${t("det_added")} ${pick(c)}`);
        },
      },
        h("div", { class: "pc-main" },
          h("div", { class: "pc-name" }, pick(c)),
          h("div", { class: "pc-meta" },
            h("bdi", { class: "num", dir: "ltr" }, periodLabel(c)), " · ",
            h("span", { class: "num" }, fmtNum(c.program.length)), " ", t("cities_indicators"))),
        inProgram ? chip(t("pr_in_program"), "var(--sage)") : h("span", { class: "pc-add" }, icon("plus"))));
    }
  }
  const modal = openModal({ eyebrow: pick(ind), title: t("det_pick_city"), body });
}

/* ---------- formula expression renderer ---------- */

export function renderExpr(node, isRoot = false) {
  const out = [];
  walk(node, out, isRoot);
  return out;
}

function varChip(ref, cls = "") {
  const v = variable(ref);
  return h("span", { class: `fr-var${cls}` }, v ? pick(v) : ref);
}

function walk(node, out, isRoot = false) {
  if (typeof node === "number") { out.push(h("span", { class: "fr-num num" }, fmtNum(node))); return; }
  if (typeof node === "string") { out.push(varChip(node)); return; }
  if (!node || typeof node !== "object") return;
  const { op, args = [] } = node;

  if (op === "round") { walk(args[0], out, isRoot); return; }
  if (op === "value") { walk(args[0], out); return; }

  if (op === "completeness_pct") {
    const ar = getLang() === "ar";
    out.push(h("span", { class: "fr-frac" },
      h("span", { class: "fr-top" }, h("span", { class: "fr-var" }, ar ? "عدد المتغيرات المتوفرة" : "available variables")),
      h("span", { class: "fr-bot" }, h("span", { class: "fr-var total" },
        ar ? "إجمالي المتغيرات" : "total variables", " ", h("span", { class: "num" }, `(${args.length})`)))));
    out.push(h("span", { class: "fr-op" }, "×"));
    out.push(h("span", { class: "fr-num num" }, "100"));
    return;
  }

  if (op === "divide") {
    const top = [];
    const bot = [];
    walk(args[0], top);
    walk(args[1], bot);
    out.push(h("span", { class: "fr-frac" },
      h("span", { class: "fr-top" }, top),
      h("span", { class: "fr-bot" }, bot)));
    return;
  }

  const sym = { add: "+", subtract: "−", multiply: "×" }[op] || op;
  const needsParens = !isRoot && (op === "add" || op === "subtract");
  if (needsParens) out.push(h("span", { class: "fr-op" }, "("));
  args.forEach((a, i) => {
    if (i > 0) out.push(h("span", { class: "fr-op" }, sym));
    walk(a, out);
  });
  if (needsParens) out.push(h("span", { class: "fr-op" }, ")"));
}
