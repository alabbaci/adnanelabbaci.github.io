/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Cities list (stage cards) + the create-city and import-city modals. */

import { t, pick, getLang } from "../core/i18n.js";
import { indicator } from "../core/data.js";
import { cities, createCity, resetWorkspace, importCity, exportCity, cityView, latestPeriod } from "../core/store.js";
import { computeCity } from "../core/engine.js";
import { h, openModal, toast, pageHead, menu, icon, fmtRange, emptyState } from "../ui/dom.js";
import { isShowcase } from "./story.js";
import { startPresentation } from "./present.js";

export function renderCities() {
  const root = h("div", { class: "screen stagger" });

  root.appendChild(pageHead({
    eyebrow: t("cities_eyebrow"),
    title: t("cities_title"),
    sub: t("cities_sub"),
    actions: [
      h("button", { class: "btn", type: "button", onclick: () => importCityModal() }, icon("upload"), t("cities_import")),
      h("button", { class: "btn primary", type: "button", onclick: () => createCityModal() }, icon("plus"), t("cities_new")),
    ],
  }));

  root.appendChild(h("div", { class: "city-grid" },
    cities().filter(isShowcase).map(cityCard),
    h("button", { class: "city-create", type: "button", onclick: () => createCityModal() },
      h("span", { class: "city-create-plus" }, icon("plus")),
      h("span", { class: "city-create-text" },
        h("span", { class: "city-create-title" }, t("cities_create")),
        h("span", { class: "city-create-sub" }, t("cities_create_sub"))))));

  // the fictional demo city: kept for trying data entry, out of the story's way
  const sandbox = cities().filter((c) => !isShowcase(c));
  if (sandbox.length) {
    root.appendChild(h("section", { class: "city-sandbox" },
      h("div", { class: "city-sandbox-head" },
        h("h2", { class: "city-sandbox-title" }, t("cities_sandbox")),
        h("p", { class: "city-sandbox-sub" }, t("cities_sandbox_sub"))),
      h("div", { class: "city-grid" }, sandbox.map(cityCard))));
  }

  return root;
}

/* ---------------- city card: the city on a stage band, the work on the desk ---------------- */

function cityCard(c) {
  const summary = computeCity(cityView(c), indicator);
  const done = summary.completeness >= 100;
  const progress = t("computed_of", { a: summary.computed, b: summary.computable });
  const stats = [
    [c.program.length, t("cities_indicators")],
    [c.agencies.length, t("cities_agencies")],
    c.areas?.length ? [c.areas.length, t("cities_districts")] : null,
  ].filter(Boolean);

  return h("article", { class: "card flush city-card" },
    cityStage(c),
    h("div", { class: "cy-body" },
      summary.computable
        ? h("div", { class: "cy-progress" },
          h("div", { class: "cy-progress-label" }, progress),
          h("div", {
            class: `cy-bar${done ? " done" : ""}`, role: "progressbar", "aria-label": progress,
            "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(summary.completeness),
          }, h("i", { style: `width:${summary.completeness}%` })))
        // a new city: nothing to compute yet — the next step, not an empty bar
        : h("div", { class: "cy-progress cy-todo" },
          h("span", {}, t("cities_no_program")),
          h("a", { href: `#/city/${c.id}/program` }, t("cities_pick_program"), icon("arrow-end"))),
      h("dl", { class: "cy-stats" }, stats.map(([n, label]) =>
        h("div", { class: "cy-stat" }, h("dt", { class: "num" }, String(n)), h("dd", {}, label)))),
      h("div", { class: "cy-actions" },
        h("a", { class: "btn primary", href: `#/city/${c.id}` }, t("open_dashboard")),
        c.areas?.length
          ? h("button", { class: "btn", type: "button", onclick: () => startPresentation(c.id) }, icon("play"), t("present_city"))
          : null,
        menu([
          { label: t("ws_tab_program"), icon: "sliders", href: `#/city/${c.id}/program` },
          { label: t("export_json"), icon: "download", onSelect: () => exportCity(c.id) },
        ]))));
}

/* The stage band: the city still under a scrim, the name and period written on it.
   Stills (assets/stage/<id>.jpg) are captured from the 3D twin, so only cities with a district
   map can have one. Without a still: --stage-bg + a survey grid + the districts as a line drawing
   (or the cities glyph when there is no district map). */
const stills = new Map(); // city id -> "ok" | "none" (so re-renders don't flash or refetch)

function cityStage(c) {
  const stage = h("div", { class: "cy-stage" });
  const showBlueprint = () => {
    blueprint(c.geo.areas_url).then((svg) => stage.prepend(h("div", { class: "cy-blueprint" }, svg))).catch(() => {});
  };

  if (!c.geo?.areas_url) stage.appendChild(h("div", { class: "cy-blueprint generic" }, icon("cities")));
  else if (stills.get(c.id) === "none") showBlueprint();
  else {
    const img = h("img", { class: "cy-still", src: `assets/stage/${c.id}.jpg`, alt: "", decoding: "async" });
    if (stills.get(c.id) === "ok") stage.classList.add("has-still", "is-cached");
    img.addEventListener("load", () => { stills.set(c.id, "ok"); stage.classList.add("has-still"); }, { once: true });
    img.addEventListener("error", () => { stills.set(c.id, "none"); img.remove(); showBlueprint(); }, { once: true });
    stage.appendChild(img);
  }

  stage.append(
    h("a", { class: "cy-hit", href: `#/city/${c.id}`, tabindex: "-1", "aria-hidden": "true" }),
    h("div", { class: "cy-caption" },
      h("div", { class: "cy-title" },
        pick(c, "country") ? h("div", { class: "cy-country" }, pick(c, "country")) : null,
        h("h3", { class: "cy-name" }, pick(c))),
      h("div", { class: "cy-period" },
        h("span", {}, t("cities_period")),
        fmtRange(c.periods[0], latestPeriod(c)))));
  return stage;
}

/* the districts as a line drawing, projected once per file */
const outlines = new Map(); // areas url -> Promise<{ w, h, paths: string[] }>

function blueprint(url) {
  if (!outlines.has(url)) {
    outlines.set(url, fetch(url).then((r) => {
      if (!r.ok) throw new Error(`areas ${r.status}`);
      return r.json();
    }).then(project).catch((err) => { outlines.delete(url); throw err; }));
  }
  return outlines.get(url).then(({ w, h: ht, paths }) => {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `-8 -8 ${w + 16} ${ht + 16}`);
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    }
    return svg;
  });
}

function project(fc) {
  const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const f of fc.features) for (const poly of polys(f.geometry)) for (const [x, y] of poly[0]) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  const kx = Math.cos(((y0 + y1) / 2) * Math.PI / 180);
  const w = 1000, ht = Math.max(1, Math.round((w * (y1 - y0)) / ((x1 - x0) * kx)));
  const px = (x) => (((x - x0) / (x1 - x0)) * w).toFixed(1);
  const py = (y) => (((y1 - y) / (y1 - y0)) * ht).toFixed(1);
  const paths = fc.features.map((f) => polys(f.geometry)
    .map((poly) => poly.map((ring) => ring.map(([x, y], j) => `${j ? "L" : "M"}${px(x)} ${py(y)}`).join("") + "Z").join(""))
    .join(""));
  return { w, h: ht, paths };
}

/* ---------------- import a city file ---------------- */

function importCityModal() {
  const file = h("input", { type: "file", accept: "application/json,.json", class: "sr-only", tabindex: "-1", "aria-hidden": "true" });
  const zone = emptyState({
    icon: "upload", title: t("ci_drop"), sub: t("ci_drop_sub"), drop: true,
    action: h("button", { class: "btn", type: "button", onclick: () => file.click() }, t("ci_pick")),
  });
  zone.classList.add("city-drop");

  const { close } = openModal({
    eyebrow: t("ci_eyebrow"),
    title: t("cities_import"),
    desc: t("ci_desc"),
    body: [zone, file],
    footer: [h("button", { class: "btn ghost", type: "button", onclick: () => close() }, t("cc_cancel"))],
  });

  async function take(f) {
    if (!f) return;
    let added = null;
    try { added = importCity(JSON.parse(await f.text())); } catch { /* not JSON */ }
    if (!added) { toast(t("cities_import_bad"), "warn"); return; }
    close();
    toast(t("cities_imported", { name: pick(added) || added.id }));
  }
  file.addEventListener("change", () => { take(file.files[0]); file.value = ""; });
  zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("is-over"); });
  zone.addEventListener("dragleave", (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove("is-over"); });
  zone.addEventListener("drop", (e) => { e.preventDefault(); zone.classList.remove("is-over"); take(e.dataTransfer.files[0]); });
}

/* ---------------- create a city ---------------- */

export function createCityModal(onCreated) {
  const f = {};
  const field = (key, labelKey, { required = false, type = "text", lang, ...attrs } = {}) =>
    h("div", { class: "field" },
      h("label", { class: "field-label", for: `cy-${key}` }, t(labelKey), required ? h("span", { class: "req" }, " *") : null),
      f[key] = h("input", {
        class: "input", id: `cy-${key}`, type, lang, autocomplete: "off",
        dir: lang === "ar" ? "rtl" : "ltr", required, ...attrs,
      }));
  // the interface language's field comes first in each pair
  const pair = (base) => {
    const fields = { ar: field(`${base}_ar`, "cc_ar", { lang: "ar", required: base === "name" }),
      en: field(`${base}_en`, "cc_en", { lang: "en", required: base === "name" }) };
    return getLang() === "en" ? [fields.en, fields.ar] : [fields.ar, fields.en];
  };
  const group = (titleKey, ...fields) =>
    h("div", { class: "field-group" },
      h("div", { class: "field-group-title" }, t(titleKey)),
      h("div", { class: "form-grid" }, fields.flat()));

  const formId = "cy-form";
  const form = h("form", { id: formId, class: "city-form", novalidate: true },
    group("cc_g_name", pair("name")),
    group("cc_g_country", pair("country")),
    group("cc_g_period",
      field("period", "cc_period", { required: true, inputmode: "numeric", maxlength: "9" }),
      field("population", "cc_population", { type: "number", min: "0", step: "1" })));
  f.period.value = String(new Date().getFullYear());

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const name_ar = f.name_ar.value.trim();
    const name_en = f.name_en.value.trim();
    const period = f.period.value.trim();
    if (!name_ar || !name_en || !period) {
      toast(t("cc_required"), "warn");
      [f.name_ar, f.name_en, f.period].find((el) => !el.value.trim())?.focus();
      return;
    }
    const c = createCity({
      name_ar, name_en,
      country_ar: f.country_ar.value.trim(),
      country_en: f.country_en.value.trim(),
      period,
      population: f.population.value ? Number(f.population.value) : null,
    });
    close();
    toast(t("cc_created"));
    if (onCreated) onCreated(c);
    else location.hash = `#/city/${c.id}/program`;
  });

  const { close } = openModal({
    eyebrow: t("cc_eyebrow"),
    title: t("cc_title"),
    desc: t("cc_desc"),
    body: form,
    footer: [
      h("button", { class: "btn ghost", type: "button", onclick: () => close() }, t("cc_cancel")),
      h("button", { class: "btn primary", type: "submit", form: formId }, t("cc_create")),
    ],
  });
  form.querySelector("input").focus();
}

/* also opened from the shell's menu */
export function confirmReset() {
  const { close } = openModal({
    eyebrow: t("about_demo"),
    title: t("demo_reset"),
    body: h("p", { class: "city-reset-text" }, t("demo_reset_confirm")),
    footer: [
      h("button", { class: "btn ghost", type: "button", onclick: () => close() }, t("cc_cancel")),
      h("button", {
        class: "btn danger", type: "button",
        onclick: async () => { await resetWorkspace(); close(); toast(t("demo_reset_done")); location.hash = "#/cities"; },
      }, icon("reset"), t("demo_reset")),
    ],
  });
}
