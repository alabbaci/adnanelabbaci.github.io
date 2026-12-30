/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* City workspace — agencies, smart auto-assign, request matrix.
   `c` is a cityView(): the city plus the selected period/area slice
   (c.values, c.assignments, c.scope). Edits are scoped with c.scope.
   Layout: head (actions) · KPI strip · agency cards (⋯ edit/delete) · one matrix table grouped by agency. */

import { t, pick, getLang } from "../../core/i18n.js";
import { getCatalog, variable, unitLabel } from "../../core/data.js";
import { saveAgency, deleteAgency, assignVariable, setRequestStatus } from "../../core/store.js";
import { cityHref } from "../../core/router.js";
import { h, icon, menu, num, kpiStrip, fmtFrac, emptyState, openModal, confirmModal, toast, REQUEST_COLOR } from "../../ui/dom.js";
import { REQUEST_STATUSES, AGENCY_TYPES, hasVal } from "./shared.js";
import { fmtValue, dotSelect } from "./data-entry.js";

function autoAssign(c, varsMap) {
  const owners = getCatalog().owners;
  let n = 0;
  for (const vid of varsMap.keys()) {
    if (c.assignments[vid]?.agency_id) continue;
    const ownerId = variable(vid)?.owner_id;
    if (!ownerId) continue;
    let agency = c.agencies.find((a) => a.owner_id === ownerId);
    if (!agency) {
      const o = owners.find((x) => x.id === ownerId);
      if (!o) continue;
      agency = saveAgency(c.id, {
        id: "", owner_id: ownerId,
        name_ar: o.name_ar, name_en: o.name_en,
        type: o.type, contact_name: "", contact_email: "",
      });
    }
    assignVariable(c.id, vid, agency.id, c.scope);
    n += 1;
  }
  return n;
}

/* agency type in the reader's language, or nothing (never a machine id) */
function typeLabel(type) {
  const key = `at_${type}`;
  return type && t(key) !== key ? t(key) : "";
}

const meter = (done, total) =>
  h("span", { class: `meter${total && done === total ? " full" : ""}` }, h("i", { style: `width:${total ? Math.round((done / total) * 100) : 0}%` }));

export function assignTab(c, summary, varsMap) {
  const wrap = h("div", { class: "stack" });
  const lang = getLang();

  if (!varsMap.size) {
    wrap.appendChild(emptyState({
      icon: "agency", title: t("as_no_vars"),
      action: h("a", { class: "btn primary", href: cityHref(c.id, "program") }, icon("plus"), t("pr_add")),
    }));
    return wrap;
  }

  /* head + summary strip */
  let unassigned = 0;
  let received = 0;
  for (const vid of varsMap.keys()) {
    if (!c.assignments[vid]?.agency_id) unassigned += 1;
    if (hasVal(c, vid)) received += 1;
  }
  const receiptPct = Math.round((received / varsMap.size) * 100);

  wrap.appendChild(h("div", { class: "panel-head as-head" },
    h("div", {},
      h("h2", { class: "panel-title" }, t("as_agencies_title")),
      h("div", { class: "panel-hint" }, t("as_agencies_sub"))),
    h("div", { class: "as-actions" },
      h("button", { class: "btn", type: "button", onclick: () => agencyModal(c) }, icon("plus"), t("as_add_agency")),
      h("button", {
        class: "btn primary", type: "button",
        onclick: () => {
          const n = autoAssign(c, varsMap);
          toast(n ? t("as_auto_done", { n }) : t("as_auto_none"), n ? "ok" : "warn");
        },
      }, icon("assign"), t("as_auto")))));

  wrap.appendChild(kpiStrip([
    { label: t("as_sum_total"), value: varsMap.size },
    { label: t("as_sum_unassigned"), value: unassigned },
    { label: t("as_sum_received"), value: received, foot: [t("as_sum_pct"), " ", num(receiptPct, "%")] },
  ]));

  /* agency cards */
  if (c.agencies.length) {
    wrap.appendChild(h("div", { class: "agc-grid" }, c.agencies.map((a) => {
      const stat = summary.agencyStats.find((s) => s.agency.id === a.id);
      const total = stat?.total || 0;
      const done = stat?.done || 0;
      const type = typeLabel(a.type);
      return h("article", { class: "card agc-card" },
        h("div", { class: "agc-head" },
          h("div", { class: "agc-id" },
            h("h3", { class: "agc-name", title: pick(a) }, pick(a)),
            type ? h("div", { class: "agc-type" }, type) : null),
          menu([
            { label: t("edit"), icon: "edit", onSelect: () => agencyModal(c, a) },
            "-",
            {
              label: t("delete"), icon: "trash", danger: true,
              onSelect: async () => {
                if (await confirmModal(t("as_agency_delete_confirm"))) {
                  deleteAgency(c.id, a.id);
                  toast(t("as_agency_deleted"));
                }
              },
            },
          ], { label: `${t("more_actions")}: ${pick(a)}` })),
        a.contact_name || a.contact_email
          ? h("div", { class: "agc-contact" }, a.contact_name || null, a.contact_name && a.contact_email ? " · " : null,
            a.contact_email ? h("bdi", { dir: "ltr" }, a.contact_email) : null)
          : null,
        h("div", { class: "agc-load" },
          total ? meter(done, total) : null,
          h("span", { class: "agc-frac" }, total ? t("received_of", { a: done, b: total }) : `0 ${t("as_vars_assigned")}`)));
    })));
  }

  /* matrix: one table grouped by agency, unassigned first */
  wrap.appendChild(h("div", { class: "panel-head section-gap" },
    h("div", {},
      h("h2", { class: "panel-title" }, t("as_matrix_title")),
      h("div", { class: "panel-hint" }, t("as_matrix_sub")))));

  const groups = new Map(); // agencyId|"" -> [vid]
  for (const vid of varsMap.keys()) {
    const aid = c.assignments[vid]?.agency_id || "";
    if (!groups.has(aid)) groups.set(aid, []);
    groups.get(aid).push(vid);
  }
  const ordered = [...groups.entries()].sort((a, b) => (a[0] === "" ? -1 : 0) - (b[0] === "" ? -1 : 0));

  const rows = [];
  for (const [aid, vids] of ordered) {
    const agency = c.agencies.find((a) => a.id === aid);
    const done = vids.filter((vid) => hasVal(c, vid)).length;
    rows.push(h("tr", { class: "group" },
      h("td", { colspan: "4" },
        h("div", { class: "group-row" },
          h("span", { class: `gr-name${agency ? "" : " none"}` }, agency ? pick(agency) : t("as_unassigned")),
          h("span", { class: "gr-sub" }, `${vids.length} ${t("cat_vars")}`),
          h("span", { class: "gr-count" }, fmtFrac(done, vids.length)),
          meter(done, vids.length)))));

    for (const vid of vids) {
      const v = variable(vid);
      const asg = c.assignments[vid] || { agency_id: "", status: "not_started" };
      const rec = c.values[vid];

      const agencySel = h("select", {
        class: "select sm", "aria-label": `${t("as_col_agency")}: ${pick(v)}`,
        onchange: (e) => { assignVariable(c.id, vid, e.target.value, c.scope); toast(t("as_assigned")); },
      },
        h("option", { value: "" }, t("as_unassigned")),
        c.agencies.map((a) => h("option", { value: a.id, selected: asg.agency_id === a.id }, pick(a))));

      const statusSel = h("select", {
        "aria-label": `${t("as_col_status")}: ${pick(v)}`,
        onchange: (e) => {
          e.target.parentElement.style.setProperty("--sc", REQUEST_COLOR[e.target.value]);
          setRequestStatus(c.id, vid, e.target.value, c.scope);
          toast(t("as_status_changed"));
        },
      }, REQUEST_STATUSES.map((s) => h("option", { value: s, selected: asg.status === s }, t(`rs_${s}`))));

      rows.push(h("tr", { class: asg.agency_id ? null : "attn" },
        h("td", { class: "as-var" },
          h("div", { class: "de-name" }, pick(v)),
          h("div", { class: "de-meta" }, `${unitLabel(v?.unit, lang)} · ${varsMap.get(vid).length} ${t("as_n_indicators")}`)),
        h("td", { class: "as-agency", "data-label": t("as_col_agency") }, agencySel),
        h("td", { class: "as-status", "data-label": t("as_col_status") }, dotSelect(statusSel, REQUEST_COLOR[asg.status])),
        h("td", { class: "as-val num", "data-label": t("as_col_value") }, hasVal(c, vid)
          ? h("bdi", { class: "num", dir: "ltr" }, fmtValue(rec.value, v?.unit))
          : h("span", { class: "as-none" }, "—"))));
    }
  }

  wrap.appendChild(h("div", { class: "table-wrap as-wrap" },
    h("table", { class: "tbl as-table" },
      h("thead", {}, h("tr", {},
        h("th", { class: "as-var" }, t("as_col_variable")),
        h("th", { class: "as-agency" }, t("as_col_agency")),
        h("th", { class: "as-status" }, t("as_col_status")),
        h("th", { class: "as-val num" }, t("as_col_value")))),
      h("tbody", {}, rows))));

  return wrap;
}

function agencyModal(c, existing) {
  const f = {};
  const input = (key, labelKey, { dir, type = "text" } = {}) =>
    h("div", { class: "field" },
      h("label", { class: "field-label" }, t(labelKey)),
      f[key] = h("input", { class: "input", type, dir, value: existing?.[key] || "" }));

  // seeded agencies may carry a type outside the editable list: keep it selectable so a save doesn't reset it
  const types = existing?.type && !AGENCY_TYPES.includes(existing.type) ? [...AGENCY_TYPES, existing.type] : AGENCY_TYPES;
  const typeSel = h("select", { class: "select" },
    types.map((tp) => h("option", { value: tp, selected: existing?.type === tp }, typeLabel(tp) || tp)));

  const body = h("div", { class: "form-grid" },
    input("name_ar", "as_agency_name_ar", { dir: "rtl" }),
    input("name_en", "as_agency_name_en", { dir: "ltr" }),
    h("div", { class: "field" }, h("label", { class: "field-label" }, t("as_agency_type")), typeSel),
    input("contact_name", "as_contact_name"),
    h("div", { class: "field span2" },
      h("label", { class: "field-label" }, t("as_contact_email")),
      f.contact_email = h("input", { class: "input", type: "email", dir: "ltr", value: existing?.contact_email || "" })),
  );

  const { close } = openModal({
    eyebrow: pick(c),
    title: existing ? t("as_edit_agency") : t("as_add_agency"),
    desc: existing ? null : t("as_agencies_sub"),
    body,
    footer: [
      h("button", { class: "btn ghost", type: "button", onclick: () => close() }, t("cancel")),
      h("button", {
        class: "btn primary", type: "button",
        onclick: () => {
          const name_ar = f.name_ar.value.trim();
          const name_en = f.name_en.value.trim();
          if (!name_ar && !name_en) { toast(t("cc_required"), "warn"); return; }
          saveAgency(c.id, {
            id: existing?.id || "",
            name_ar: name_ar || name_en,
            name_en: name_en || name_ar,
            type: typeSel.value,
            contact_name: f.contact_name.value.trim(),
            contact_email: f.contact_email.value.trim(),
          });
          close();
          toast(t("as_agency_saved"));
        },
      }, t("as_save")),
    ],
  });
}
