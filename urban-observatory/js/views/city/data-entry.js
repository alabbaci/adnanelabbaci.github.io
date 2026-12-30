/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* City workspace — data entry: one table grouped by agency, with quick filters.
   `c` is a cityView(): the city plus the selected period/area slice
   (c.values, c.assignments, c.scope). Edits are scoped with c.scope.
   Values read grouped and rounded at rest, raw while the field has focus. */

import { t, pick, getLang, fmtNum } from "../../core/i18n.js";
import { variable, unitLabel } from "../../core/data.js";
import { setValue } from "../../core/store.js";
import { cityHref, currentRoute } from "../../core/router.js";
import { h, fill, toast, icon, fmtFrac, emptyState, QUALITY_COLOR } from "../../ui/dom.js";
import { variableOrigin, isEdited } from "../../core/sources.js";
import { originTag, sourcesHref } from "../../ui/provenance.js";
import { QUALITIES, hasVal } from "./shared.js";

const deState = { q: "", mode: "all", agency: "", linked: "" };

/* counts are whole numbers; everything else keeps up to 2 decimals */
const COUNT_UNITS = new Set(["count", "people", "households", "incidents", "cities", "disruptions", "samples"]);
export function fmtValue(value, unit) {
  return fmtNum(value, COUNT_UNITS.has(unit) ? 0 : undefined);
}

/* typed text → number | null (empty) | NaN; accepts Arabic-Indic digits and grouping marks */
function parseValue(s) {
  const clean = String(s)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/٫/g, ".")
    .replace(/[,٬\s  ]/g, "");
  if (clean === "") return null;
  return Number.isFinite(Number(clean)) ? Number(clean) : NaN;
}

/* a native <select> dressed as a status pill: the dot carries the colour, the label stays ink */
export function dotSelect(select, color) {
  return h("span", { class: "dot-select", style: `--sc:${color}` }, select);
}

function fmtDay(iso) {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(getLang() === "ar" ? "ar-u-nu-latn" : "en-GB", { day: "numeric", month: "long", year: "numeric" }).format(d);
}

export function dataTab(c, summary, varsMap) {
  // a follow-up link names the variable to fill (?q=…): the table opens filtered to it
  const linked = currentRoute().query.q || "";
  if (linked && linked !== deState.linked) Object.assign(deState, { q: linked, mode: "all", agency: "", linked });
  // the control that had focus before this re-render (a store change re-mounts the view)
  const refocus = document.activeElement?.closest?.(".de-screen [data-key]")?.dataset.key || "";
  const wrap = h("div", { class: "stack de-screen" });
  const lang = getLang();

  if (!varsMap.size) {
    wrap.appendChild(emptyState({
      icon: "table", title: t("as_no_vars"),
      action: h("a", { class: "btn primary", href: cityHref(c.id, "program") }, icon("plus"), t("pr_add")),
    }));
    return wrap;
  }

  const vidsAll = [...varsMap.keys()];
  const agencyOf = (vid) => c.assignments[vid]?.agency_id || "";
  const nFilled = vidsAll.filter((vid) => hasVal(c, vid)).length;
  // an edit made here; the shipped values are dated to the end of their period, which nobody edited on
  const lastEdit = vidsAll.map((vid) => c.values[vid])
    .flatMap((rec) => [isEdited(rec, c.period) ? rec.updated : null, rec?.quality_updated]).filter(Boolean).sort().pop();

  wrap.appendChild(h("div", { class: "panel-head de-head" },
    h("div", {},
      h("h2", { class: "panel-title" }, t("de_title")),
      h("div", { class: "panel-hint" }, t("de_sub"))),
    h("div", { class: "de-summary" },
      h("span", { class: `meter${nFilled === vidsAll.length ? " full" : ""}` }, h("i", { style: `width:${Math.round((nFilled / vidsAll.length) * 100)}%` })),
      h("span", { class: "de-sum-text" }, t("received_of", { a: nFilled, b: vidsAll.length })),
      lastEdit ? h("span", { class: "de-sum-edit" }, t("last_edit", { d: fmtDay(lastEdit) })) : null)));

  /* toolbar: search · All / Missing / Received · agency */
  const searchInput = h("input", {
    class: "input", type: "search", placeholder: t("de_search"), value: deState.q, "aria-label": t("de_search"),
    oninput: (e) => { deState.q = e.target.value; redraw(); },
  });

  const seg = h("div", { class: "seg", role: "group" },
    [["all", t("de_f_all"), vidsAll.length], ["missing", t("de_f_missing"), vidsAll.length - nFilled], ["filled", t("de_f_filled"), nFilled]]
      .map(([key, label, count]) =>
        h("button", {
          type: "button", "aria-pressed": deState.mode === key ? "true" : "false",
          onclick: (e) => {
            deState.mode = key;
            seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
            redraw();
          },
        }, label, h("span", { class: "count" }, String(count)))));

  const agencySel = h("select", {
    class: "select", "aria-label": t("as_col_agency"),
    onchange: (e) => { deState.agency = e.target.value; redraw(); },
  },
    h("option", { value: "" }, t("de_agency_all")),
    c.agencies.map((a) => h("option", { value: a.id, selected: deState.agency === a.id }, pick(a))));

  // sticky; the inner bar takes the glass once it is stuck (scroll-state query in data.css)
  wrap.appendChild(h("div", { class: "de-toolbar" },
    h("div", { class: "de-bar", role: "search" },
      h("div", { class: "search-wrap" }, searchInput), seg, agencySel)));

  /* one table: agency group rows, then their variables */
  const tbody = h("tbody");
  const table = h("div", { class: "table-wrap de-wrap" },
    h("table", { class: "tbl de-table" },
      h("thead", {}, h("tr", {},
        h("th", { class: "de-var" }, t("as_col_variable")),
        h("th", { class: "de-unit" }, t("as_col_unit")),
        h("th", { class: "de-val num" }, t("as_col_value")),
        h("th", { class: "de-q" }, t("de_quality")),
        h("th", { class: "de-x" }, h("span", { class: "sr-only" }, t("de_clear"))))),
      tbody));
  const listZone = h("div", {});
  wrap.appendChild(listZone);

  // group progress counts every variable of the agency, whatever the filter shows
  const groupStats = new Map();
  for (const vid of vidsAll) {
    const g = groupStats.get(agencyOf(vid)) || { done: 0, total: 0 };
    g.total += 1;
    if (hasVal(c, vid)) g.done += 1;
    groupStats.set(agencyOf(vid), g);
  }

  function filteredVids() {
    const q = deState.q.trim().toLowerCase();
    return vidsAll.filter((vid) => {
      if (deState.agency && agencyOf(vid) !== deState.agency) return false;
      if (deState.mode === "missing" && hasVal(c, vid)) return false;
      if (deState.mode === "filled" && !hasVal(c, vid)) return false;
      if (q) {
        const v = variable(vid);
        if (!`${v?.name_ar || ""} ${v?.name_en || ""} ${vid}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }

  function redraw() {
    const vids = filteredVids();
    if (!vids.length) {
      fill(listZone, emptyState({ icon: "search", title: t("de_no_match") }));
      return;
    }
    const groups = new Map();
    for (const vid of vids) {
      if (!groups.has(agencyOf(vid))) groups.set(agencyOf(vid), []);
      groups.get(agencyOf(vid)).push(vid);
    }
    const ordered = [...groups.entries()].sort((a, b) => (a[0] === "" ? 1 : 0) - (b[0] === "" ? 1 : 0));
    fill(tbody, ordered.map(([aid, groupVids]) => [
      groupRow(c, aid, groupStats.get(aid)),
      groupVids.map((vid) => valueRow(c, vid, varsMap.get(vid), lang)),
    ]));
    if (listZone.firstChild !== table) fill(listZone, table);
  }

  redraw();
  if (refocus) {
    requestAnimationFrame(() => {
      const el = wrap.querySelector(`[data-key="${CSS.escape(refocus)}"]`);
      const target = el && !el.disabled ? el : wrap.querySelector(`[data-key="${CSS.escape(refocus.split(":")[0] + ":value")}"]`);
      target?.focus({ preventScroll: true });
    });
  }
  return wrap;
}

function groupRow(c, aid, { done, total }) {
  const agency = c.agencies.find((a) => a.id === aid);
  return h("tr", { class: "group" },
    h("td", { colspan: "5" },
      h("div", { class: "group-row" },
        h("span", { class: `gr-name${agency ? "" : " none"}` }, agency ? pick(agency) : t("as_unassigned")),
        h("span", { class: "gr-count" }, fmtFrac(done, total)),
        h("span", { class: `meter${done === total ? " full" : ""}` }, h("i", { style: `width:${total ? Math.round((done / total) * 100) : 0}%` })))));
}

function valueRow(c, vid, usedBy, lang) {
  const v = variable(vid);
  const rec = c.values[vid] || { value: null, quality: "missing" };
  const has = hasVal(c, vid);
  const unit = unitLabel(v?.unit, lang);
  let raw = has ? rec.value : null;
  const origin = has ? variableOrigin(c, vid, c.area, { rec, period: c.period }) : null;
  const shown = () => (raw === null ? "" : fmtValue(raw, v?.unit));

  const save = (value, quality) => {
    if (value === null) quality = "missing";
    else if (!quality || quality === "missing") quality = "pending";
    raw = value;
    setValue(c.id, vid, { value, quality }, c.scope);
    toast(t("de_value_saved"));
  };

  const input = h("input", {
    class: "input de-input", type: "text", inputmode: "decimal", dir: "ltr", autocomplete: "off", spellcheck: "false",
    value: shown(), placeholder: t("enter_value"), "aria-label": `${pick(v)} (${unit})`, "data-key": `${vid}:value`,
  });
  input.addEventListener("focus", () => { input.value = raw === null ? "" : String(raw); input.select(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
    else if (e.key === "Escape") { input.value = raw === null ? "" : String(raw); input.blur(); }
  });
  input.addEventListener("blur", () => {
    const next = parseValue(input.value);
    if (Number.isNaN(next)) { toast(t("de_invalid"), "warn"); input.value = shown(); return; }
    if (next !== raw) save(next, qualitySel.value);
    input.value = shown();
  });

  // quality applies to a value: without one the select is parked on "missing"
  const quality = has ? rec.quality : "missing";
  const qualitySel = h("select", {
    disabled: !has, "aria-label": `${t("de_quality")}: ${pick(v)}`, "data-key": `${vid}:quality`,
    onchange: (e) => {
      e.target.parentElement.style.setProperty("--sc", QUALITY_COLOR[e.target.value]);
      save(raw, e.target.value);
    },
  }, QUALITIES.filter((q) => !has || q !== "missing")
    .map((q) => h("option", { value: q, selected: quality === q }, t(`q_${q}`))));

  return h("tr", { class: has ? null : "attn" },
    h("td", { class: "de-var" },
      h("div", { class: "de-name" }, pick(v)),
      h("div", { class: "de-meta" }, `${usedBy.length} ${t("as_n_indicators")}`,
        origin ? [originTag(origin), h("a", { href: sourcesHref(vid) }, t("src_link"))] : null)),
    h("td", { class: "de-unit" }, unit),
    h("td", { class: "de-val", "data-label": unit ? `${t("as_col_value")} · ${unit}` : t("as_col_value") }, input),
    h("td", { class: "de-q", "data-label": t("de_quality") }, dotSelect(qualitySel, QUALITY_COLOR[quality])),
    h("td", { class: "de-x" },
      h("button", {
        class: "icon-btn de-clear", type: "button", disabled: !has, "data-key": `${vid}:clear`,
        title: t("de_clear"), "aria-label": `${t("de_clear")}: ${pick(v)}`,
        onclick: () => save(null),
      }, icon("close"))));
}
