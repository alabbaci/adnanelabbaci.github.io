/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* App bootstrap: persistent shell, hash router, view mounting.

   Shell: a sidebar on desktop; at ≤980px a slim top bar (brand + ⋯) and a bottom tab bar.
   The presentation route covers it (the stage is chrome-less).

   Rendering model
   - The shell is built once (rebuilt only on language/theme change); route changes and
     store changes only redraw its navigation.
   - Each route mounts a view into #view. A view is a Node, or an object
     { el, update?(route), destroy?() } for views that keep live state (e.g. a map).
   - Store changes refresh the mounted view (not the whole page): update() when it has one,
     otherwise a re-render in place — scroll position is kept.
   - Hash changes that only touch the query (?period=, ?sub=) keep scroll; real
     navigation to another screen goes to the top. */

import { t, getLang, setLang, pick } from "./core/i18n.js";
import { loadCatalog } from "./core/data.js";
import { loadWorkspace, subscribe, city } from "./core/store.js";
import { loadSources } from "./core/sources.js";
import { currentRoute, screenKey } from "./core/router.js";
import { h, ICONS, getTheme, setTheme, toast, icon, menu, openModal } from "./ui/dom.js";
import { renderOverview } from "./views/overview.js";
import { renderCatalog } from "./views/catalog.js";
import { renderIndicator } from "./views/indicator.js";
import { renderCities, confirmReset } from "./views/cities.js";
import { renderCity } from "./views/city/index.js";
import { renderCompare } from "./views/compare.js";
import { renderPresent, startPresentation } from "./views/present.js";
import { renderSources } from "./views/sources.js";
import { storyCity } from "./views/story.js";
import { labLine } from "./ui/lab.js";

const appEl = document.getElementById("app");
const shell = { sideNav: null, tabBar: null, viewEl: null };
let mounted = null; // { key, view }

/* the four destinations: [key = icon name, href, label, short label (bottom tab bar)] */
const NAV = [
  ["overview", "#/", "nav_overview", "nav_overview"],
  ["catalog", "#/catalog", "nav_catalog", "nav_catalog_short"],
  ["cities", "#/cities", "nav_cities", "nav_cities"],
  ["compare", "#/compare", "nav_compare", "nav_compare"],
];

function activeKey(route) {
  switch (route.name) {
    case "catalog": case "indicator": return "catalog";
    case "cities": case "city": return "cities";
    case "compare": return "compare";
    case "sources": return "";
    default: return "overview";
  }
}

/* the city whose workspace is open (null elsewhere, or when the id is unknown) */
const routeCity = (route) => (route.name === "city" ? city(route.id) : null) || null;

/* sidebar: under "Cities", a nested row for the city — the open city's workspace, or else the
   showcase city — and its presentation, always one click away. The row is the current page
   only inside that city's workspace (the workspace tabs stay in the view) */
function sideNavItems(route) {
  const cur = activeKey(route);
  const inCity = routeCity(route);
  const c = inCity || storyCity();
  return NAV.flatMap(([key, href, label]) => {
    const here = key === cur;
    const open = here && key === "cities" && inCity;
    const item = h("a", {
      class: `nav-item${here ? (open ? " open" : " active") : ""}`, href,
      "aria-current": here && !open ? "page" : null,
    }, icon(key), h("span", { class: "nav-label" }, t(label)));
    if (key !== "cities" || !c) return [item];
    return [item, h("div", { class: "nav-sub" },
      h("a", { class: `nav-sub-item${open ? " active" : ""}`, href: `#/city/${c.id}`, "aria-current": open ? "page" : null },
        h("span", { class: "nav-dot", "aria-hidden": "true" }), h("span", { class: "nav-sub-name" }, pick(c))),
      c.areas?.length
        ? h("button", { class: "nav-sub-item nav-present", type: "button", title: t("present_city"), onclick: () => startPresentation(c.id) },
          icon("play"), h("span", {}, t("nav_present")))
        : null)];
  });
}

function tabItems(route) {
  const cur = activeKey(route);
  return NAV.map(([key, href, , short]) => h("a", {
    class: `tab-item${key === cur ? " active" : ""}`, href, "aria-current": key === cur ? "page" : null,
  }, h("span", { class: "tab-ico" }, icon(key)), h("span", { class: "tab-label" }, t(short))));
}

const switchLang = (next, focus) => { setLang(next); redrawAll(focus); };
const switchTheme = (focus) => { setTheme(getTheme() === "dark" ? "light" : "dark"); redrawAll(focus); };

function langToggle() {
  const lang = getLang();
  const opt = (code, label) => h("button", {
    type: "button", lang: code, "aria-pressed": String(lang === code), "data-focus": `lang-${code}`,
    onclick: () => { if (lang !== code) switchLang(code, `[data-focus="lang-${code}"]`); },
  }, label);
  return h("div", { class: "lang-toggle", role: "group", "aria-label": t("lang_group") }, opt("ar", "عربي"), opt("en", "English"));
}

function themeToggle() {
  const label = getTheme() === "dark" ? t("theme_to_light") : t("theme_to_dark");
  return h("button", {
    class: "icon-btn bordered theme-toggle", type: "button", title: label, "aria-label": label, "data-focus": "theme",
    onclick: () => switchTheme('[data-focus="theme"]'),
  }, h("span", { html: getTheme() === "dark" ? ICONS.sun : ICONS.moon }));
}

/* ⋯ — the demo's housekeeping; on mobile it also carries language and theme
   (that menu stays text-only: those two have no glyph, and mixed rows would misalign) */
function shellMenu({ prefs = false } = {}) {
  const focus = prefs ? ".top-bar [aria-haspopup]" : ".nav-foot [aria-haspopup]";
  const trigger = h("button", { class: "icon-btn bordered", type: "button", title: t("nav_settings"), "aria-label": t("nav_settings") }, icon("more"));
  return menu([
    prefs && { label: getLang() === "ar" ? "English" : "العربية", onSelect: () => switchLang(getLang() === "ar" ? "en" : "ar", focus) },
    prefs && { label: getTheme() === "dark" ? t("theme_to_light") : t("theme_to_dark"), onSelect: () => switchTheme(focus) },
    prefs && "-",
    prefs && { label: t("src_title"), href: "#/sources" },
    { label: t("demo_reset"), icon: prefs ? null : "reset", onSelect: () => confirmReset() },
    { label: t("about_demo"), icon: prefs ? null : "info", onSelect: aboutDemo },
  ], { label: t("nav_settings"), trigger });
}

function aboutDemo() {
  const { close } = openModal({
    eyebrow: t("app_name"),
    title: t("about_demo"),
    body: [
      h("p", { class: "about-lead" }, t("about_demo_body")),
      h("p", { class: "about-note" }, t("demo_notice")),
      h("p", { class: "about-note about-links" },
        labLine(), h("a", { href: "#/sources", onclick: () => close() }, t("src_title"))),
    ],
    footer: [
      h("button", { class: "btn ghost", type: "button", onclick: () => { close(); confirmReset(); } }, icon("reset"), t("demo_reset")),
      h("button", { class: "btn primary", type: "button", onclick: () => close() }, t("close")),
    ],
  });
}

/* the demo notice: a toast the first time the workspace changes in this session, and a
   quiet line under the navigation — not a ribbon above the hero */
let demoNoticed = false;
function demoNoticeOnce() {
  if (demoNoticed) return;
  demoNoticed = true;
  try { if (sessionStorage.getItem("uo_demo_toasted") === "1") return; sessionStorage.setItem("uo_demo_toasted", "1"); } catch { /* storage blocked */ }
  toast(t("demo_notice_short"));
}

const brand = (cls) => h("a", { class: cls, href: "#/", "aria-label": t("app_name") },
  h("span", { class: "brand-mark", "aria-hidden": "true" }),
  h("span", { class: "brand-text" },
    h("span", { class: "brand-name" }, t("app_name")),
    cls === "brand" ? h("span", { class: "brand-sub" }, t("app_tag")) : null));

function buildShell(route) {
  document.querySelector('meta[name="description"]')?.setAttribute("content", t("app_desc"));
  shell.sideNav = h("nav", { class: "nav-list", "aria-label": t("nav_main") }, sideNavItems(route));
  shell.tabBar = h("nav", { class: "tab-bar", "aria-label": t("nav_main") }, tabItems(route));

  const sidebar = h("aside", { class: "side-nav" },
    brand("brand"),
    shell.sideNav,
    h("div", { class: "nav-foot" },
      h("div", { class: "foot-row" }, langToggle(), themeToggle(), shellMenu()),
      h("a", { class: "nav-src", href: "#/sources" }, t("src_title")),
      labLine("nav-lab"),
      h("p", { class: "nav-note", title: t("demo_notice") }, t("demo_note_line"))));

  const topbar = h("header", { class: "top-bar" }, brand("top-brand"), shellMenu({ prefs: true }));

  shell.viewEl = h("div", { id: "view" });
  const main = h("main", { class: "main-col" }, topbar, shell.viewEl);
  appEl.replaceChildren(h("div", { class: "shell-grid" }, sidebar, main), shell.tabBar);
}

function updateNav(route) {
  shell.sideNav.replaceChildren(...sideNavItems(route));
  shell.tabBar.replaceChildren(...tabItems(route));
}

/* `arrive`: the reader has just come to this screen, as against a redraw of it in place */
function renderView(route, arrive) {
  switch (route.name) {
    case "catalog": return renderCatalog();
    case "indicator": return renderIndicator(route.id);
    case "cities": return renderCities();
    case "compare": return renderCompare();
    case "sources": return renderSources(route.id, { arrive });
    case "present": return renderPresent(route.id);
    case "city": return renderCity(route.id, route.tab, route.query);
    default: return renderOverview();
  }
}

function mountView(route, { arrive = false } = {}) {
  mounted?.view.destroy?.();
  const out = renderView(route, arrive);
  const view = out instanceof Node ? { el: out } : out;
  shell.viewEl.replaceChildren(view.el);
  mounted = { key: screenKey(route), view };
}

function scrollAfter(fn, keep) {
  const y = window.scrollY;
  fn();
  window.scrollTo(0, keep ? y : 0);
}

/* navigation: new screen → top; same screen with a new query → stay put */
function onRoute() {
  const route = currentRoute();
  const sameScreen = mounted && mounted.key === screenKey(route);
  updateNav(route);
  if (sameScreen && mounted.view.update) { mounted.view.update(route); return; } // live view: animate in place
  scrollAfter(() => mountView(route, { arrive: true }), sameScreen);
}

/* language / theme: rebuild everything in place; focus returns to the control that asked */
function redrawAll(focusSel) {
  const route = currentRoute();
  scrollAfter(() => { buildShell(route); mountView(route); }, true);
  if (focusSel) appEl.querySelector(focusSel)?.focus({ preventScroll: true });
}

/* store mutation: refresh the navigation and the mounted view */
function refreshView() {
  const route = currentRoute();
  updateNav(route); // a renamed or deleted city
  if (mounted?.view.update && mounted.key === screenKey(route)) mounted.view.update(route);
  else scrollAfter(() => mountView(route), true);
}

let renderQueued = false;
function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    const active = document.activeElement;
    const isTyping = active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") && !document.querySelector(".modal-veil");
    if (isTyping) { // don't yank focus mid-typing; refresh once the field is left
      active.addEventListener("blur", queueRender, { once: true });
      return;
    }
    if (document.querySelector(".modal-veil")) return; // keep modals stable
    refreshView();
  });
}

async function boot() {
  try {
    await Promise.all([loadCatalog(), loadWorkspace(), loadSources()]);
  } catch (err) {
    appEl.innerHTML = `<div style="display:grid;place-content:center;min-height:100vh;color:var(--coral);font-size:15px;text-align:center;padding:20px">
      Failed to load data files.<br/><span style="color:var(--ink-dim);font-size:13px">${String(err)}<br/>Serve the project root with a local HTTP server.</span></div>`;
    return;
  }
  subscribe(queueRender);
  subscribe(demoNoticeOnce);
  window.addEventListener("hashchange", onRoute);
  window.addEventListener("uo:storage-error", () => toast(t("storage_error"), "warn"));
  const route = currentRoute();
  buildShell(route);
  mountView(route, { arrive: true });
}

boot();
