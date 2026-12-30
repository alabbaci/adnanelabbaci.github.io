/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* The small marks that say where a figure comes from (core/sources.js decides, these draw).
     originTag(o)       "Published" / "Computed" / "Edited in your browser", the method as its title
     originText(o, ind) the method in a sentence: from what and how
     compareNote(notes) beside a change between two years that do not compare plainly
     sourcesHref(id?)   the Sources page, opened at a value
     nearUn(ind, city?)  the UN indicator one of the Observatory's own follows closely, and how they differ:
                        in the formula, then in the city's figure (every city's, unless one is named) */

import { t, pick } from "../core/i18n.js";
import { h, icon } from "./dom.js";

export const sourcesHref = (id) => (id ? `#/sources/${encodeURIComponent(id)}` : "#/sources");

export function originText(o, ind) {
  if (!o) return "";
  if (o.formula) return [pick(ind?.formula, "description"), o.how ? pick(o.how, "how") : null].filter(Boolean).join(" ");
  return o.how ? pick(o.how, "how") : "";
}

export function originTag(o, ind, label) {
  if (!o) return null;
  return h("span", { class: "origin", "data-o": o.kind, title: originText(o, ind) || null }, label || t(`o_${o.kind}`));
}

export function compareNote(notes) {
  if (!notes?.length) return null;
  return h("span", { class: "yr-notes" }, notes.map((n) =>
    h("span", { class: "yr-note", title: pick(n, "note") }, icon("info"), h("span", {}, pick(n, "short")))));
}

export function nearUn(ind, city) {
  const u = ind.near_un;
  if (!u) return null;
  const name = h("bdi", { dir: "ltr" }, u.name);
  return [`${t("near_un")} `, u.indicator ? h("a", { href: `#/indicator/${u.indicator}` }, name) : name, ". ", pick(u, "differs"),
    Object.entries(u.cities || {}).filter(([id]) => !city || id === city).map(([, n]) => ` ${pick(n, "note")}`)].flat();
}
