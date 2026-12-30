/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* The Observatory is an independent project: one line that says so and leads to the other
   experiments at GeoVya Lab, in the language and theme on screen (the hub reads ?lang= and ?theme=).
   Built at render time: the shell and the views are rebuilt when either changes. */

import { t, getLang } from "../core/i18n.js";
import { h, icon, getTheme } from "./dom.js";

export const labHref = () => `https://lab.geovya.com/?lang=${getLang()}&theme=${getTheme() === "dark" ? "dark" : "light"}`;

export function labLine(cls = "") {
  return h("span", { class: `lab-line${cls ? ` ${cls}` : ""}` }, t("lab_line"), " ",
    h("a", { href: labHref(), target: "_blank", rel: "noopener" }, h("bdi", {}, "GeoVya Lab"), icon("external")));
}
