/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Home — the story, read on scroll.
   One sticky 3D stage fills the screen; the chapters (views/story.js — the same ones
   the presentation plays) scroll over it, and each chapter that reaches the middle of
   the screen cues the stage. Below the story: where to explore next, then the footer.
   Three ways into the same story: scroll (here), watch (presentation), explore (links). */

import { t, pick } from "../core/i18n.js";
import { getCatalog, indicator } from "../core/data.js";
import { cityView, programVariables, latestPeriod } from "../core/store.js";
import { computeCity } from "../core/engine.js";
import { h, icon, fmtRange, factRail } from "../ui/dom.js";
import { mapTab } from "./city/map.js";
import { startPresentation } from "./present.js";
import { buildChapters, chapterLinks, chapterStat, storyCity } from "./story.js";
import { basemapImage } from "../ui/ground-image.js";
import { labLine } from "../ui/lab.js";

export function renderOverview() {
  const cat = getCatalog();
  const c = storyCity();
  const root = h("div", { class: "screen story-screen" });
  if (!c) {
    root.append(h("section", { class: "story-after" }, introCopy(null)), explore(null), siteFooter(cat));
    return root;
  }

  const view = cityView(c);
  const chapters = buildChapters(c);
  // the intro shares the first chapter's stage (the city itself)
  const steps = [{ intro: true, stage: chapters[0].stage }, ...chapters];
  let remote = null;
  let current = -1;
  let lastStage = null;
  let cancel = null;

  const stageMap = mapTab(view, computeCity(view, indicator), programVariables(view, indicator), {}, {
    story: true,
    startView: "twin",
    startTime: "golden",
    onLive: (api) => { remote = api; const i = Math.max(0, current); current = -1; activate(i); },
  });

  const rail = h("nav", { class: "story-rail", "aria-label": t("nav_overview") },
    chapters.map((ch, i) => h("button", {
      class: "rail-dot", title: ch.title, "aria-label": ch.title,
      onclick: () => stepEls[i + 1].scrollIntoView({ behavior: "smooth", block: "center" }),
    })));

  const stats = {};   // step index → chapter stat (counted up when the step lands)
  const stepEls = steps.map((st, i) => {
    if (st.intro) {
      return h("section", { class: "story-step is-intro", "data-i": i },
        h("div", { class: "story-card is-intro" }, introCopy(c, () => stepEls[1].scrollIntoView({ behavior: "smooth", block: "center" }))));
    }
    const ch = st;
    const stat = chapterStat(ch, "sc-stat");
    stats[i] = stat;
    return h("article", { class: "story-step", "data-i": i },
      h("div", { class: "story-card" },
        h("div", { class: "sc-count num" }, t("story_chapter", { i, n: chapters.length })),
        h("h2", { class: "sc-title" }, ch.title),
        stat?.el,
        h("p", { class: "sc-body" }, ch.body),
        ch.extra ? ch.extra() : null,
        h("div", { class: "sc-links" }, chapterLinks(ch))));
  });

  function activate(i) {
    if (i === current) return;
    current = i;
    stats[i]?.run();
    stepEls.forEach((el, k) => el.classList.toggle("is-active", k === i));
    rail.querySelectorAll(".rail-dot").forEach((d, k) => d.classList.toggle("on", k === i - 1));
    if (!remote) return;   // the stage picks it up once it is live
    const stage = steps[i].stage;
    if (stage === lastStage) return;
    cancel?.();
    lastStage = stage;
    cancel = stage(remote) || null;
  }

  // a chapter is "on" while it crosses the middle line of the screen
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) activate(Number(e.target.dataset.i));
  }, { rootMargin: "-50% 0px -50% 0px", threshold: 0 });
  stepEls.forEach((el) => io.observe(el));
  activate(0);

  root.append(
    h("section", { class: "story" },
      h("div", { class: "story-stage" }, stageMap.el, rail),
      h("div", { class: "story-steps" }, stepEls)),
    explore(c, chapters),
    siteFooter(cat));

  return {
    el: root,
    destroy() {
      io.disconnect();
      cancel?.();
      stageMap.destroy();
    },
  };
}

function introCopy(c, onStart) {
  return h("div", { class: "intro-copy" },
    c ? h("div", { class: "sc-count" }, `${pick(c)} · ${t("map_districts", { n: c.areas.length })} · `, fmtRange(c.periods[0], c.periods[c.periods.length - 1])) : null,
    h("h1", { class: "hero-title" }, t("ov_title")),
    h("p", { class: "hero-sub" }, t("ov_sub")),
    h("div", { class: "hero-actions" },
      c ? h("button", { class: "btn primary lg", onclick: onStart }, t("story_start", { city: pick(c) }), h("span", { "aria-hidden": "true" }, " ↓")) : null,
      c ? h("button", { class: "btn lg", onclick: () => startPresentation(c.id) }, icon("play"), t("ov_cta_present")) : null,
      h("a", { class: "btn lg ghost", href: c ? `#/city/${c.id}/map?view=twin` : "#/catalog" }, c ? t("story_explore") : t("ov_cta_catalog"))));
}

/* after the story the stage runs on: the night under the city carries the numbers the story
   stood on, then every way into the workspace as glass over the city's own ground — the
   guided presentation first, each other card named by what it shows */
function explore(c, chapters = []) {
  const cat = getCatalog();
  const official = cat.frameworks.filter((f) => f.type?.startsWith("official") && cat.indicators.some((i) => i.framework === f.id)).length;
  // the catalog total and what of it runs on this city's data, side by side: never one read as the other
  const facts = c ? [
    { value: cat.stats.total, label: t("fact_in_catalog") },
    { value: computeCity(cityView(c, latestPeriod(c)), indicator).computed,
      label: t("fact_running_on", { n: c.program.length, city: pick(c), p: latestPeriod(c) }) },
    { value: c.areas.length, label: t("fact_districts") },
    { value: c.periods.length, label: t("fact_years") },
  ] : [
    { value: cat.stats.total, label: t("fact_indicators") },
    { value: cat.stats.domains, label: t("fact_domains") },
    { value: official, label: t("fact_frameworks") },
  ];
  const ways = [
    ...(c ? [
      ["map", t("map_view_twin"), t("map_view_twin_hint"), `#/city/${c.id}/map?view=twin`],
      ["layers", t("map_view_data"), t("map_view_data_hint"), `#/city/${c.id}/map`],
      ["chart", t("ws_tab_dashboard"), t("ex_dash_d"), `#/city/${c.id}`],
      ["report", t("ws_tab_report"), t("ex_report_d"), `#/city/${c.id}/report`],
    ] : []),
    ["catalog", t("nav_catalog"), t("ex_catalog_m"), "#/catalog"],
    ["compare", t("nav_compare"), t("ex_compare_d"), "#/compare"],
  ];
  const tour = c ? h("div", { class: "tail-card is-tour" },
    h("div", { class: "tl-eyebrow" }, t("ex_chapters", { n: chapters.length })),
    h("h3", { class: "tl-title" }, t("ex_tour")),
    h("p", { class: "tl-desc" }, t("explore_watch_sub")),
    chapters.length ? h("ol", { class: "tl-chapters" }, chapters.map((ch, i) => h("li", {},
      h("bdi", { class: "num", dir: "ltr" }, String(i + 1).padStart(2, "0")), h("span", {}, ch.title)))) : null,
    h("button", { class: "btn on-stage lg", onclick: () => startPresentation(c.id) }, icon("play"), t("explore_watch"))) : null;
  return h("section", { class: `stage-tail${c ? "" : " is-bare"}` },
    groundStill(c),
    h("div", { class: "st-inner" },
      h("header", { class: "st-head" },
        c ? h("div", { class: "eyebrow" }, pick(c), h("span", { class: "sep", "aria-hidden": "true" }, "·"), fmtRange(c.periods[0], c.periods[c.periods.length - 1])) : null,
        h("h2", { class: "st-title" }, t("story_explore")),
        h("p", { class: "st-sub" }, t("story_explore_sub"))),
      factRail(facts),
      h("div", { class: "st-grid" },
        tour,
        ways.map(([ico, title, desc, href]) => h("a", { class: "tail-card", href },
          h("span", { class: "tl-ico" }, icon(ico)),
          h("span", { class: "tl-text" },
            h("span", { class: "tl-name" }, title),
            h("span", { class: "tl-line" }, desc)),
          icon("arrow-end", { cls: "tl-go" }))))));
}

/* the ground under the story's stage (the baked basemap the 3D city stands on, already in the
   cache), centred on the city — the picture the glass cards sit over */
function groundStill(c) {
  const el = h("div", { class: "st-ground", "aria-hidden": "true" });
  const src = c?.geo?.layers?.basemap;
  const centre = c?.geo?.center || c?.geo?.focus;
  if (!src || !centre) return el;
  basemapImage(src).then(({ meta, img, url }) => {
    if (!meta?.bounds) return;
    const [w, s, e, n] = meta.bounds;
    const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
    const fx = (centre[0] - w) / (e - w);
    const fy = (merc(n) - merc(centre[1])) / (merc(n) - merc(s));
    el.append(h("div", { class: "st-ground-img", style: `--ground:url("${url}"); aspect-ratio:${img.naturalWidth} / ${img.naturalHeight}; --fx:${fx.toFixed(4)}; --fy:${fy.toFixed(4)}` }));
    requestAnimationFrame(() => el.classList.add("is-ready"));
  }).catch(() => { /* no ground: the night alone */ });
  return el;
}

/* ---------- footer ---------- */
function siteFooter(cat) {
  const ext = (href, label) => h("a", { class: "ext", href, target: "_blank", rel: "noopener" },
    h("span", {}, label), icon("external", { cls: "ext-ico" }));
  return h("footer", { class: "site-footer" },
    h("div", { class: "footer-inner" },
      h("div", { class: "footer-brand" },
        h("div", { class: "brand-mark" }),
        h("div", {},
          h("div", { class: "brand-name" }, t("app_name")),
          h("p", { class: "brand-sub" }, t("ft_tag")))),
      h("nav", { class: "footer-col", "aria-label": t("ft_product") },
        h("h4", {}, t("ft_product")),
        h("a", { href: "#/" }, t("nav_overview")),
        h("a", { href: "#/cities" }, t("nav_cities")),
        h("a", { href: "#/catalog" }, t("nav_catalog")),
        h("a", { href: "#/compare" }, t("nav_compare"))),
      h("div", { class: "footer-col" },
        h("h4", {}, t("ft_sources")),
        ext("https://unstats.un.org/sdgs/metadata/", t("ft_src_sdg")),
        ext("https://unhabitat.org/the-global-urban-monitoring-framework", t("ft_src_umf")),
        ext("https://www.openstreetmap.org/copyright", "OpenStreetMap"),
        h("a", { href: "#/sources" }, t("src_title")))),
    h("div", { class: "footer-base" },
      h("span", {}, `${t("app_name")} · `, h("bdi", { class: "num" }, cat.generated_at?.slice(0, 4) || ""), " · ",
        h("a", { class: "creator-link", href: "LICENSE.txt" }, t("ft_license"))),
      labLine(),
      h("a", { href: "https://www.linkedin.com/in/mohamedgis/", target: "_blank", rel: "noopener", class: "creator-link ext" },
        h("bdi", {}, t("ft_built")), icon("external", { cls: "ext-ico" }))));
}
