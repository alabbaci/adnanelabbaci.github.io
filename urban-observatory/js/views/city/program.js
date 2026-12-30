/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* City workspace — indicator program + catalog picker.
   `c` is a cityView(): the city plus the selected period/area slice
   (c.values, c.assignments, c.scope). Edits are scoped with c.scope.
   Rows show the exception, not the rule: status lives in the code-tag dot,
   and only an indicator that cannot compute carries a tag. */

import { t, pick } from "../../core/i18n.js";
import { getCatalog, indicator, isComputable, domain } from "../../core/data.js";
import { addIndicators, removeIndicator } from "../../core/store.js";
import { h, fill, chip, codeTag, menu, icon, emptyState, openModal, confirmModal, toast, STATUS_COLOR } from "../../ui/dom.js";

const STATUSES = ["operational", "ready", "indexed"];

const trackingTag = (ind) => (isComputable(ind) ? null : chip(t("pr_tracking_only"), "", { dot: false }));

export function programTab(c) {
  const wrap = h("div", { class: "stack" });
  const inds = c.program.map((pid) => indicator(pid)).filter(Boolean);

  // status legend: what the code-tag dots mean, with counts
  const legend = STATUSES.map((s) => [s, inds.filter((ind) => ind.status === s).length]).filter(([, n]) => n);
  wrap.appendChild(h("div", { class: "panel-head" },
    h("div", {},
      h("h2", { class: "panel-title" }, t("pr_title")),
      h("div", { class: "panel-hint" }, t("pr_sub"))),
    h("button", { class: "btn primary", type: "button", onclick: () => pickerModal(c) }, icon("plus"), t("pr_add"))));

  if (!inds.length) {
    wrap.appendChild(emptyState({
      icon: "catalog", title: t("pr_empty"), sub: t("pr_picker_hint"),
      action: h("button", { class: "btn primary", type: "button", onclick: () => pickerModal(c) }, icon("plus"), t("pr_add")),
    }));
    return wrap;
  }

  wrap.appendChild(h("div", { class: "prog-legend" },
    legend.map(([s, n]) => h("span", { class: "pl-item" },
      h("span", { class: "sdot", style: `--sc:${STATUS_COLOR[s]}` }), t(`st_${s}_short`), h("span", { class: "num" }, String(n))))));

  wrap.appendChild(h("div", { class: "card prog-list", role: "list" },
    inds.map((ind) => h("div", { class: "prog-row", role: "listitem" },
      codeTag(ind.code, ind.status),
      h("a", { class: "prog-name", href: `#/indicator/${ind.id}` },
        h("span", { class: "pn" }, pick(ind)),
        h("span", { class: "ps" }, `${ind.variables.length} ${t("cat_vars")} · ${pick(domain(ind.domain))}`)),
      h("span", { class: "prog-flag" }, trackingTag(ind)),
      menu([{
        label: t("pr_remove"), icon: "trash", danger: true,
        onSelect: async () => {
          if (!(await confirmModal(t("pr_remove_confirm")))) return;
          removeIndicator(c.id, ind.id, indicator);
          toast(t("pr_removed"));
        },
      }], { label: `${t("more_actions")}: ${ind.code}` })))));
  return wrap;
}

function pickerModal(c) {
  const cat = getCatalog();
  const selected = new Set();
  let q = "";
  let statusFilter = "";

  const listWrap = h("div", { class: "pick-list", role: "group", "aria-label": t("pr_picker_title") });
  const counter = h("span", { class: "num pick-count" });
  const addBtn = h("button", {
    class: "btn primary", type: "button", disabled: true,
    onclick: () => {
      if (!selected.size) return;
      const n = addIndicators(c.id, [...selected], indicator);
      close();
      toast(t("pr_added_n", { n }));
    },
  }, icon("plus"), t("pr_picker_add"), counter);

  const syncCount = () => {
    counter.textContent = selected.size ? String(selected.size) : "";
    addBtn.disabled = !selected.size;
  };

  // toggles in place (no re-render) so keyboard focus stays on the row
  const pickRow = (ind) => h("button", {
    class: "pick-row", type: "button", "aria-pressed": selected.has(ind.id) ? "true" : "false",
    onclick: (e) => {
      const on = !selected.has(ind.id);
      on ? selected.add(ind.id) : selected.delete(ind.id);
      e.currentTarget.setAttribute("aria-pressed", String(on));
      e.currentTarget.querySelector(".check").setAttribute("aria-checked", String(on));
      syncCount();
    },
  },
    h("span", { class: "check", "aria-checked": selected.has(ind.id) ? "true" : "false" }),
    codeTag(ind.code, ind.status),
    h("span", { class: "pick-name" },
      h("span", { class: "pn" }, pick(ind)),
      h("span", { class: "ps" }, pick(domain(ind.domain)))),
    trackingTag(ind));

  function update() {
    const rank = { operational: 0, ready: 1, indexed: 2 };
    const items = cat.indicators
      .filter((ind) => !c.program.includes(ind.id))
      .filter((ind) => !statusFilter || ind.status === statusFilter)
      .filter((ind) => !q || `${ind.name_ar} ${ind.name_en} ${ind.code}`.toLowerCase().includes(q))
      .sort((a, b) => (rank[a.status] - rank[b.status]) || a.code.localeCompare(b.code, undefined, { numeric: true }))
      .slice(0, 80);
    fill(listWrap, items.length ? items.map(pickRow) : emptyState({ icon: "search", title: t("cat_no_results"), sub: t("cat_no_results_sub") }));
  }

  const search = h("input", {
    class: "input", type: "search", placeholder: t("cat_search"), "aria-label": t("cat_search"),
    oninput: (e) => { q = e.target.value.trim().toLowerCase(); update(); },
  });

  const seg = h("div", { class: "seg", role: "group" },
    ["", "operational", "ready", "indexed"].map((s) =>
      h("button", {
        type: "button", "aria-pressed": statusFilter === s ? "true" : "false",
        onclick: (e) => {
          statusFilter = s;
          seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
          update();
        },
      }, s ? h("span", { class: "sdot", style: `--sc:${STATUS_COLOR[s]}` }) : null, s ? t(`st_${s}_short`) : t("cat_all_status"))));

  const { close } = openModal({
    eyebrow: pick(c),
    title: t("pr_picker_title"),
    desc: t("pr_picker_hint"),
    wide: true,
    body: h("div", { class: "pick" },
      h("div", { class: "pick-bar" }, h("div", { class: "search-wrap" }, search), seg),
      listWrap),
    footer: [
      h("button", { class: "btn ghost", type: "button", onclick: () => close() }, t("cancel")),
      addBtn,
    ],
  });
  update();
  search.focus();
}
