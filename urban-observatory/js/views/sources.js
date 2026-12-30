/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Sources and license: for each Dakhla value whether the provider published it or the
   Observatory computed it, from what and how; for each input the provider, dataset, the
   provider's code, address, retrieval date and license; which years do not compare plainly;
   and what the application's own license covers. Everything is read from data/sources.json.
   #/sources/<id> opens the page at a value, an input or "license". */

import { t, pick } from "../core/i18n.js";
import { indicator, variable, getCatalog } from "../core/data.js";
import { isMeta } from "../core/engine.js";
import { getSources, sourceInput, sourceLicense, variableOrigin, indicatorOrigin } from "../core/sources.js";
import { h, pageHead, icon, emptyState } from "../ui/dom.js";
import { originTag, originText, sourcesHref } from "../ui/provenance.js";

const ext = (href, label, cls = "") => h("a", { class: `src-ext${cls ? ` ${cls}` : ""}`, href, target: "_blank", rel: "noopener" },
  h("span", {}, label), icon("external"));
const url = (href) => ext(href, h("bdi", { dir: "ltr" }, href.replace(/^https?:\/\//, "")), "src-url");
const latin = (s) => h("bdi", { dir: "ltr", lang: "en" }, s);
const date = (d) => h("bdi", { class: "num", dir: "ltr" }, d);
const licenseName = (l) => (l.name ? latin(l.name) : pick(l));

export function renderSources(id, { arrive = true } = {}) {
  const src = getSources();
  const root = h("div", { class: "screen stagger src-screen" });
  root.appendChild(pageHead({ title: t("src_title"), sub: t("src_sub") }));
  if (src) root.append(valuesSection(src), inputsSection(src), compareSection(src));
  else root.appendChild(emptyState({ icon: "info", title: t("src_missing"), action: ext("data/SOURCES.txt", t("src_txt")) }));
  root.appendChild(licenseSection());

  if (id) requestAnimationFrame(() => {
    const target = root.querySelector(`[data-src="${CSS.escape(id)}"]`);
    if (!target) return;
    target.classList.add("is-target");
    if (arrive) target.scrollIntoView({ block: "start" });   // a redraw (language, theme) keeps the reader's place
  });
  return root;
}

/* ---------- published or computed ---------- */

function valuesSection(src) {
  const known = (ind) => ind.formula?.expression && ind.variables.length && (isMeta(ind) || ind.variables.every((v) => src.values[v]));
  const inds = getCatalog().indicators.filter((i) => known(i) && indicatorOrigin(src.city, i, "city"));
  const row = (id, name, area, city, inputs, ind) => h("tr", { "data-src": id },
    h("td", { class: "key" }, name),
    originCell(area, ind, t("src_col_area")), originCell(city, ind, t("src_col_city")),
    h("td", { "data-label": t("src_col_from") }, inputs.length ? h("div", { class: "src-inputs" }, inputs.map((i) => inputLink(i))) : "—"));

  return h("section", { class: "src-section" },
    sectionHead(t("src_values"), t("src_values_sub")),
    h("div", { class: "table-wrap" }, h("table", { class: "tbl src-values" },
      h("thead", {}, h("tr", {},
        h("th", {}, t("src_col_value")), h("th", {}, t("src_col_area")),
        h("th", {}, t("src_col_city")), h("th", {}, t("src_col_from")))),
      h("tbody", {},
        groupRow(t("src_variables")),
        Object.keys(src.values).map((vid) => {
          const [a, whole] = [variableOrigin(src.city, vid, "area"), variableOrigin(src.city, vid, "city")];
          return row(vid, pick(variable(vid)), a, whole, [...new Set([...a.inputs, ...whole.inputs])]);
        }),
        groupRow(t("src_indicators")),
        inds.map((ind) => {
          const [a, whole] = [indicatorOrigin(src.city, ind, "area"), indicatorOrigin(src.city, ind, "city")];
          return row(ind.id, h("a", { href: `#/indicator/${ind.id}` }, pick(ind)), a, whole, [...new Set([...a.inputs, ...whole.inputs])], ind);
        })))));
}

const groupRow = (label) => h("tr", { class: "group" }, h("td", { colspan: "4" }, label));

function originCell(o, ind, label) {
  const how = originText(o, ind) || (o.kind === "published" ? t("src_as_published") : "");
  return h("td", { "data-label": label }, originTag(o, ind), how ? h("p", { class: "src-how" }, how) : null);
}

function inputLink(id) {
  const i = sourceInput(id);
  return h("a", { class: "src-input", href: sourcesHref(id) }, pick(i));
}

/* ---------- inputs, grouped by dataset ---------- */

function inputsSection(src) {
  const groups = new Map();
  for (const i of src.inputs) {
    const key = [i.dataset, i.license, i.page].join("|");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  }
  return h("section", { class: "src-section" },
    sectionHead(t("src_inputs"), t("src_inputs_sub", { d: `\u2066${src.checked}\u2069` })),
    h("div", { class: "src-cards" }, [...groups.values()].map((items) => inputCard(src, items))));
}

function inputCard(src, items) {
  const g = items[0];
  const lic = sourceLicense(g.license);
  return h("article", { class: "card panel src-card" },
    h("header", {},
      h("h3", { class: "card-title" }, latin(g.dataset)),
      h("p", { class: "card-sub" }, pick(g, "provider"))),
    facts([
      [t("src_license"), [ext(lic.url, licenseName(lic)), g.license_scope_en ? h("p", { class: "src-how" }, pick(g, "license_scope")) : null]],
      [t("src_license_page"), url(g.license_page)],
      [t("src_page"), url(g.page)],
      [t("src_retrieved"), g.retrieved ? date(g.retrieved) : t("src_not_recorded")],
    ]),
    h("ul", { class: "src-items" }, items.map((i) => h("li", { "data-src": i.id },
      h("h4", {}, pick(i)),
      facts([
        [t("src_code"), h("bdi", { class: "src-code", dir: "ltr" }, i.code)],
        i.years ? [t("src_years"), date(i.years)] : null,
        [t("src_address"), url(i.address)],
        i.files ? [t("src_files"), h("bdi", { class: "src-code", dir: "ltr" }, i.files.join(" · "))] : null,
        i.compared_en ? [t("src_compared"), h("span", {}, pick(i, "compared"), " · ", date(src.checked))] : null,
      ]),
      h("p", { class: "src-note" }, pick(i, "note"))))));
}

const facts = (rows) => h("dl", { class: "src-facts" },
  rows.filter(Boolean).map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, v))));

/* ---------- comparing years ---------- */

function compareSection(src) {
  return h("section", { class: "src-section" },
    sectionHead(t("src_compare")),
    h("div", { class: "src-cards" }, src.comparisons.map((n) => h("article", { class: "card panel src-card", "data-src": n.id },
      h("h3", { class: "card-title" }, pick(n, "short")),
      h("p", { class: "src-note" }, pick(n, "note")),
      n.page ? facts([[t("src_compare_page"), url(n.page)]]) : null))));
}

/* ---------- the application's license ---------- */

function licenseSection() {
  const file = (href, label) => ext(href, label);
  const part = (name, ...body) => h("div", {}, h("dt", {}, name), h("dd", {}, ...body));
  return h("section", { class: "src-section", "data-src": "license" },
    sectionHead(t("src_app")),
    h("div", { class: "card panel src-card" },
      h("p", { class: "src-lead" }, t("src_app_body")),
      h("p", { class: "src-note" }, t("src_edition")),
      h("p", { class: "src-note" }, ext("https://github.com/mohamed-a-ebrahim/urban-observatory", t("src_code_link"))),
      h("p", { class: "src-note" }, t("src_app_own")),
      h("ul", { class: "src-own" }, getCatalog().indicators.filter((i) => i.evidence === "observatory").map((i) =>
        h("li", {}, h("a", { href: `#/indicator/${i.id}` }, pick(i)), " ", h("bdi", { class: "src-code", dir: "ltr" }, i.code)))),
      h("div", { class: "row src-files" },
        file("LICENSE.txt", t("src_full")), file("THIRD-PARTY-NOTICES.txt", t("src_notices")), file("data/SOURCES.txt", t("src_txt"))),
      h("p", { class: "src-note" }, t("src_app_scope")),
      h("dl", { class: "src-facts" },
        part(t("src_x_data"), t("src_x_data_d")),
        part(t("src_x_map"), ext("https://www.openstreetmap.org/copyright", t("src_x_map_d"))),
        part(t("src_x_un"), t("src_x_un_d")),
        part(t("src_x_fonts"), file("assets/fonts/Cairo-OFL.txt", latin("Cairo · OFL 1.1")), file("assets/fonts/Inter-OFL.txt", latin("Inter · OFL 1.1"))),
        part(t("src_x_libs"), file("vendor/three/LICENSE", latin("three.js · MIT")), file("vendor/maplibre-gl/LICENSE.txt", latin("MapLibre GL JS · BSD 3-Clause"))))));
}

const sectionHead = (title, sub) => h("div", { class: "src-head" },
  h("h2", { class: "section-title" }, title), sub ? h("p", { class: "card-sub" }, sub) : null);
