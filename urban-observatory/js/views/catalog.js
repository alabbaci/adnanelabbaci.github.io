/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Indicator catalog — a directory built for fast scanning: a page head with the
   library's numbers, a sticky search toolbar, a one-line domain scroller (top domains
   + "More" menu), a status filter next to the count, and compact rows whose code tag
   carries the status dot. "Show more" appends in place (no scroll jump). */

import { t, pick, pickAlt, fmtNum, getLang } from "../core/i18n.js";
import { getCatalog, domain } from "../core/data.js";
import { h, pageHead, codeTag, menu, icon, emptyState } from "../ui/dom.js";
import { pickCityModal } from "./indicator.js";

const PAGE = 80;
const TOP_DOMAINS = 10;
const STATUSES = ["operational", "ready", "indexed"];
const NO_FILTER = { q: "", framework: "", domain: "", status: "", goal: "" };

/* filter state survives in-session navigation */
const fstate = { ...NO_FILTER, shown: PAGE };

/* allow other screens (e.g. the SDG strip) to deep-link into a filtered catalog */
export function presetCatalogFilter(patch) {
  Object.assign(fstate, NO_FILTER, patch, { shown: PAGE });
}

export function renderCatalog() {
  const cat = getCatalog();
  const root = h("div", { class: "screen stagger cat-screen" });

  const countBy = (key, list = cat.indicators) => {
    const m = new Map();
    for (const ind of list) m.set(ind[key], (m.get(ind[key]) || 0) + 1);
    return m;
  };
  const domainCounts = countBy("domain");
  const statusCounts = countBy("status");

  root.appendChild(pageHead({
    eyebrow: t("cat_eyebrow"),
    title: t("cat_title"),
    sub: t("cat_sub"),
    facts: [
      { value: cat.indicators.length, label: t("fact_indicators") },
      { value: domainCounts.size, label: t("fact_domains") },
      { value: new Set(cat.indicators.map((i) => i.framework).filter((f) => f !== "LOCAL")).size, label: t("fact_frameworks") },
      // every catalog indicator is computable, so "ready" would repeat the total; this is the live share
      { value: statusCounts.get("operational") || 0, label: t("fact_operational") },
    ],
  }));

  /* ---------- toolbar (sticky glass): search grows, two selects, clear ---------- */
  const goals = [...new Set(cat.indicators.map((i) => i.goal).filter(Boolean))]
    .sort((a, b) => Number(a) - Number(b));

  const searchInput = h("input", {
    class: "input", type: "search", placeholder: t("cat_search"), value: fstate.q, "aria-label": t("cat_search"),
    oninput: (e) => { fstate.q = e.target.value; resetAndUpdate(); },
  });

  const mkSelect = (key, options, allLabel) =>
    h("select", { class: "select", "aria-label": allLabel, onchange: (e) => { fstate[key] = e.target.value; resetAndUpdate(); } },
      h("option", { value: "" }, allLabel),
      options.map(([v, label]) => h("option", { value: v, selected: fstate[key] === v }, label)));

  const fwSel = mkSelect("framework", cat.frameworks.filter((f) => cat.indicators.some((i) => i.framework === f.id)).map((f) => [f.id, pick(f)]), t("cat_all_frameworks"));
  const goalSel = mkSelect("goal", goals.map((g) => [g, `${t("cat_goal")} ${g}`]), t("cat_all_goals"));
  const resetBtn = h("button", {
    class: "btn ghost sm cat-reset", type: "button",
    onclick: () => {
      Object.assign(fstate, NO_FILTER, { shown: PAGE });
      searchInput.value = ""; fwSel.value = ""; goalSel.value = "";
      update();
    },
  }, icon("reset"), t("cat_reset"));

  const toolbar = h("div", { class: "cat-toolbar", role: "search" },
    h("div", { class: "search-wrap" }, searchInput), fwSel, goalSel, resetBtn);
  /* the toolbar turns to glass with a shadow only once content scrolls under it */
  const sentinel = h("div", { class: "cat-sentinel", "aria-hidden": "true" });
  root.appendChild(sentinel);
  root.appendChild(toolbar);
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([e]) => toolbar.classList.toggle("stuck", !e.isIntersecting && e.boundingClientRect.top < 0))
      .observe(sentinel);
  }

  /* ---------- domains: one scrollable line, top N + "More" menu ---------- */
  const byCount = [...domainCounts.entries()].sort((a, b) => b[1] - a[1]);
  const scroller = h("div", { class: "dom-scroll", role: "toolbar", "aria-label": t("cat_domains") });
  const rtl = () => getLang() === "ar";
  const step = (dir) => scroller.scrollBy({ left: dir * scroller.clientWidth * 0.7 * (rtl() ? -1 : 1), behavior: "smooth" });
  const prevBtn = h("button", { class: "icon-btn dom-arrow prev", type: "button", "aria-label": t("cat_scroll_prev"), title: t("cat_scroll_prev"), onclick: () => step(-1) }, icon("chevron-start"));
  const nextBtn = h("button", { class: "icon-btn dom-arrow next", type: "button", "aria-label": t("cat_scroll_next"), title: t("cat_scroll_next"), onclick: () => step(1) }, icon("chevron-end"));
  const moreSlot = h("div", { class: "dom-more" });
  const domBar = h("div", { class: "dom-bar" }, prevBtn, scroller, nextBtn, moreSlot);
  root.appendChild(domBar);

  /* fade masks + arrows follow the scroll position (scrollLeft is ≤ 0 in RTL) */
  function syncEdges() {
    const max = scroller.scrollWidth - scroller.clientWidth;
    const pos = Math.abs(scroller.scrollLeft);
    domBar.classList.toggle("at-start", pos < 2);
    domBar.classList.toggle("at-end", pos > max - 2);
    domBar.classList.toggle("overflows", max > 2);
  }
  scroller.addEventListener("scroll", syncEdges, { passive: true });
  if ("ResizeObserver" in window) new ResizeObserver(syncEdges).observe(scroller);

  const setDomain = (d) => { fstate.domain = d; resetAndUpdate(); };
  const domBtn = (d, label, n) => h("button", {
    class: `dom-tab${fstate.domain === d ? " on" : ""}`, type: "button",
    "aria-pressed": fstate.domain === d ? "true" : "false",
    onclick: () => setDomain(fstate.domain === d && d ? "" : d),
  }, label, h("span", { class: "count num" }, fmtNum(n)));

  function buildDomains() {
    const top = byCount.slice(0, TOP_DOMAINS);
    const rest = byCount.slice(TOP_DOMAINS);
    const pinned = fstate.domain && !top.some(([d]) => d === fstate.domain)
      ? [[fstate.domain, domainCounts.get(fstate.domain) || 0]] : [];
    scroller.replaceChildren(
      domBtn("", t("cat_all_domains"), cat.indicators.length),
      ...[...pinned, ...top].map(([d, n]) => domBtn(d, pick(domain(d)), n)));
    moreSlot.replaceChildren(rest.length ? menu([
      { heading: t("cat_more_domains") },
      ...rest.map(([d, n]) => ({
        label: [pick(domain(d)), h("span", { class: "mi-count num" }, fmtNum(n))],
        icon: fstate.domain === d ? "check" : null,
        onSelect: () => setDomain(d),
      })),
    ], {
      label: t("cat_more_domains"),
      trigger: h("button", { class: `btn ghost sm dom-more-btn${pinned.length ? " has-active" : ""}`, type: "button" },
        t("cat_more"), h("span", { class: "count num" }, fmtNum(rest.length)), icon("chevron-down")),
    }) : "");
    requestAnimationFrame(() => {
      // bring the active domain into view horizontally only (scrollIntoView could move the page)
      const on = scroller.querySelector(".dom-tab.on");
      if (on) {
        const r = on.getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        if (r.left < s.left) scroller.scrollLeft -= s.left - r.left + 32;
        else if (r.right > s.right) scroller.scrollLeft += r.right - s.right + 32;
      }
      syncEdges();
    });
  }

  /* ---------- count + status filter ---------- */
  const countEl = h("div", { class: "result-count", "aria-live": "polite" });
  const seg = h("div", { class: "seg cat-seg", role: "group", "aria-label": t("cat_status") });
  root.appendChild(h("div", { class: "result-meta" }, countEl, seg));

  const list = h("div", { class: "ind-list" });
  const moreWrap = h("div", { class: "show-more-wrap" });
  root.appendChild(list);
  root.appendChild(moreWrap);

  let currentRows = [];

  function matches(ind, { ignoreStatus = false } = {}) {
    const q = fstate.q.trim().toLowerCase();
    if (fstate.framework && ind.framework !== fstate.framework) return false;
    if (fstate.domain && ind.domain !== fstate.domain) return false;
    if (!ignoreStatus && fstate.status && ind.status !== fstate.status) return false;
    if (fstate.goal && ind.goal !== fstate.goal) return false;
    if (q && !`${ind.name_ar} ${ind.name_en} ${ind.code}`.toLowerCase().includes(q)) return false;
    return true;
  }

  /* segment counts follow the other filters, so each one says what a click would show */
  function buildSeg() {
    const base = cat.indicators.filter((ind) => matches(ind, { ignoreStatus: true }));
    const counts = countBy("status", base);
    const opts = [["", t("filter_all"), base.length],
      ...STATUSES.filter((s) => statusCounts.get(s)).map((s) => [s, t(`st_${s}_short`), counts.get(s) || 0])];
    seg.replaceChildren(...opts.map(([s, label, n]) => h("button", {
      type: "button", "aria-pressed": fstate.status === s ? "true" : "false",
      onclick: () => { fstate.status = s; resetAndUpdate(); },
    }, s ? h("span", { class: "sdot", style: `--sc:var(--st-${s})` }) : null, label, h("span", { class: "count" }, fmtNum(n)))));
  }

  function refreshMoreButton() {
    moreWrap.replaceChildren();
    if (currentRows.length > fstate.shown) {
      moreWrap.appendChild(h("button", {
        class: "btn", type: "button",
        onclick: () => {
          // append in place — no rebuild, no scroll jump
          const next = currentRows.slice(fstate.shown, fstate.shown + PAGE);
          fstate.shown += PAGE;
          for (const ind of next) list.appendChild(indicatorRow(ind));
          refreshMoreButton();
        },
      }, t("cat_show_more"), h("span", { class: "count num" }, fmtNum(currentRows.length - fstate.shown))));
    }
  }

  function resetAndUpdate() { fstate.shown = PAGE; update(); }

  let builtFor = null;
  function update() {
    if (builtFor !== fstate.domain) { buildDomains(); builtFor = fstate.domain; }   // domain counts are global
    buildSeg();
    currentRows = cat.indicators.filter((ind) => matches(ind));
    const rank = { operational: 0, ready: 1, indexed: 2 };
    currentRows.sort((a, b) => (rank[a.status] - rank[b.status]) || a.code.localeCompare(b.code, undefined, { numeric: true }));

    const active = Object.keys(NO_FILTER).some((k) => fstate[k]);
    resetBtn.disabled = !active;
    countEl.replaceChildren(h("b", { class: "num" }, fmtNum(currentRows.length)), " ", t("cat_results"));

    list.replaceChildren();
    moreWrap.replaceChildren();
    list.hidden = !currentRows.length;
    if (!currentRows.length) {
      moreWrap.appendChild(emptyState({
        icon: "search", title: t("cat_no_results"), sub: t("cat_no_results_sub"),
        action: h("button", { class: "btn", type: "button", onclick: () => resetBtn.click() }, icon("reset"), t("cat_reset")),
      }));
      return;
    }
    for (const ind of currentRows.slice(0, fstate.shown)) list.appendChild(indicatorRow(ind));
    refreshMoreButton();
  }

  update();
  return root;
}

/* the English term under an Arabic name: practitioners look indicators up by it.
   The English view shows English only. */
export function altName(ind) {
  return getLang() === "ar" ? pickAlt(ind) : "";
}

/* one row: the whole row is a link (stretched), with "Add to a city" revealed on hover */
export function indicatorRow(ind) {
  const alt = altName(ind);
  return h("div", { class: "ind-row" },
    codeTag(ind.code || ind.id, ind.status),
    h("div", { class: "ind-row-name" },
      h("a", { class: "rn", href: `#/indicator/${ind.id}`, title: pick(ind) }, pick(ind)),
      alt ? h("div", { class: "ra", lang: "en" }, alt) : null),
    h("div", { class: "ind-row-side" },
      h("span", { class: "rv" }, h("span", { class: "num" }, fmtNum(ind.variables.length)), " ", t("cat_vars")),
      h("span", { class: "sep", "aria-hidden": "true" }, "·"),
      h("span", { class: "rd" }, pick(domain(ind.domain)))),
    h("button", { class: "btn sm ind-row-add", type: "button", onclick: () => pickCityModal(ind) }, icon("plus"), t("add_to_city")),
  );
}
