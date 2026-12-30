/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Guided presentation — the story (views/story.js) played full screen and on its own.
   #/present/<cityId>. Same chapters as the home page's scroll story: the 3D stage runs
   chrome-less underneath; a caption card walks through them, each chapter driving the
   stage through its remote control. Captions are computed from the data.

   Keys: → / ← (mirrored in Arabic), Space = next, P = pause/play, Esc = exit. */

import { t, getLang, pick } from "../core/i18n.js";
import { indicator } from "../core/data.js";
import { city, cityView, programVariables } from "../core/store.js";
import { computeCity } from "../core/engine.js";
import { h } from "../ui/dom.js";
import { mapTab } from "./city/map.js";
import { buildChapters, chapterLinks, chapterStat, sourceLink } from "./story.js";

export function renderPresent(cityId) {
  const c0 = city(cityId);
  const lang = getLang();
  if (!c0?.areas?.length) {
    location.hash = `#/city/${cityId}`;
    return h("div");
  }
  const view = cityView(c0);
  const scenes = buildChapters(c0);
  let cancel = null;   // a chapter's pending stage cue
  let step = -1;
  let auto = true;
  let timer = 0;
  let remote = null;

  const map = mapTab(view, computeCity(view, indicator), programVariables(view, indicator), {}, {
    present: true,
    startView: "twin",
    startTime: "golden",
    // the opening is one unbroken motion: the title opens over the fly-in as soon as the city
    // is on screen; the first chapter's drone flight takes over where the fly-in lands; the
    // caption follows once the title has had its moment
    onReady: () => openTitle(),
    onLive: (api) => { remote = api; cancel?.(); cancel = scenes[0].stage(remote) || null; if (titled) go(0, { staged: true }); },
    // the year, written large on the stage while a chapter plays the periods; a number that
    // follows the years counts on with it
    onPeriod: (p) => {
      year.textContent = p;
      const by = scenes[step]?.stat?.byPeriod;
      if (by && stat) stat.set(by[p]);
    },
    // names on the city keep clear of the words written over it
    // (the ink, not the boxes: a caption block spans the card's width, its words do not)
    avoid: () => [title, statSlot, body, extra, nav]
      .filter((x) => x.isConnected && x.childNodes.length)
      .map((x) => { const r = document.createRange(); r.selectNodeContents(x); return r.getBoundingClientRect(); })
      .filter((r) => r.width && r.height),
    // the opening: the caption counts the districts as their names rise
    onReveal: (lit, n) => {
      if (!scenes[step]?.stat?.reveal || !stat) return;
      statSlot.classList.add("is-on");
      stat.set(lit, lit === n ? 500 : 260);
    },
  });
  const year = h("div", { class: "pc-year num", "aria-hidden": "true" });   // the page direction places it opposite the key

  /* title card: the observatory's name holds the dark while the city builds; the curtain
     lifts on the fly-in and the city's name rises under it */
  const TITLE_MS = 6800;   // long enough for the fly-in to land and the drone to take over beneath it
  let titleT = 0;
  let titled = false;
  const p0 = c0.periods[0], p1 = c0.periods[c0.periods.length - 1];
  const titleCard = h("div", { class: "pc-titlecard is-pre", dir: lang === "ar" ? "rtl" : "ltr" },
    h("div", { class: "tc-kicker" }, t("app_name")),
    h("h1", { class: "tc-name" }, pick(c0)),
    h("div", { class: "tc-sub num", dir: "ltr" }, p0 === p1 ? p0 : `${p0} — ${p1}`));
  const curtain = h("div", { class: "pc-curtain", "aria-hidden": "true" });
  function openTitle() {
    if (!scenes.length) return;
    el.classList.add("is-titling");
    curtain.classList.add("is-up");
    requestAnimationFrame(() => titleCard.classList.add("is-in"));
    titleT = setTimeout(closeTitle, TITLE_MS);
  }
  function closeTitle() {
    clearTimeout(titleT);
    if (titled) return;
    titled = true;
    titleCard.classList.add("is-out");
    el.classList.remove("is-titling");
    if (remote) go(0, { staged: true });   // otherwise onLive picks it up when the stage is ready
  }

  /* caption card */
  const counter = h("span", { class: "pc-count num" });
  const title = h("h2", { class: "pc-title" });
  const body = h("p", { class: "pc-body" });
  const statSlot = h("div", { class: "pc-stat-slot" });
  const bar = h("i");
  const extra = h("div", { class: "pc-links" });
  const autoBtn = h("button", { class: "pc-btn", onclick: () => setAuto(!auto) });
  const prevBtn = h("button", { class: "pc-btn", "aria-label": t("pr_prev"), title: t("pr_prev"), onclick: () => go(step - 1) }, lang === "ar" ? "→" : "←");
  const nextBtn = h("button", { class: "pc-btn pc-next", "aria-label": t("pr_next"), title: t("pr_next"), onclick: () => go(step + 1) }, lang === "ar" ? "←" : "→");
  // the caption: words on the city, nothing else; the navigation lives apart, at the foot of the frame
  const card = h("div", { class: "pc-card", dir: lang === "ar" ? "rtl" : "ltr" }, title, statSlot, body, extra);
  const nav = h("div", { class: "pc-nav", dir: lang === "ar" ? "rtl" : "ltr" },
    counter,
    h("div", { class: "pc-dots" }, scenes.map((_, i) => h("button", { class: "pc-dot", "aria-label": String(i + 1), onclick: () => go(i) }))),
    h("div", { class: "pc-controls" }, prevBtn, autoBtn, nextBtn));
  const progress = h("div", { class: "pc-progress" }, bar);

  const exitBtn = h("button", { class: "pc-exit", title: t("pr_exit"), "aria-label": t("pr_exit"), onclick: exit }, "✕");
  const el = h("div", { class: "present is-titling" }, map.el, year, curtain, titleCard, card, nav, progress, exitBtn);
  let stat = null;   // the chapter's number on screen

  function setAuto(on) {
    auto = on;
    autoBtn.textContent = on ? t("pr_pause") : t("pr_play");
    schedule();
  }

  function schedule() {
    clearTimeout(timer);
    bar.style.transition = "none";
    bar.style.width = "0%";
    const sc = scenes[step];
    if (!auto || !sc || !sc.ms) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      bar.style.transition = `width ${sc.ms}ms linear`;
      bar.style.width = "100%";
    }));
    timer = setTimeout(() => go(step + 1), sc.ms);
  }

  function go(i, { staged = false } = {}) {
    if (!titled) { closeTitle(); if (i === 0) return; }   // any navigation ends the title card
    if (!remote || i < 0 || i >= scenes.length || i === step) return;
    step = i;
    const sc = scenes[i];
    card.classList.remove("is-in");
    void card.offsetWidth; // restart the caption entrance
    card.classList.add("is-in");
    counter.textContent = `${i + 1} / ${scenes.length}`;
    title.textContent = sc.bare ? "" : sc.title;   // the title card has already said it
    body.textContent = sc.body;
    if (!staged) {   // the opening chapter was already staged under the title card
      cancel?.();
      cancel = sc.stage(remote) || null;
    }
    // the number: counted up as the chapter lands — or with the years as they play, or with
    // the districts as their names rise (it shows from the first one)
    stat = chapterStat(sc);
    statSlot.replaceChildren(...(stat ? [stat.el] : []));
    statSlot.classList.toggle("is-on", !sc.stat?.reveal);
    if (sc.stat?.byPeriod) stat?.run(sc.stat.byPeriod[remote.period?.()] ?? sc.stat.value);
    else if (!sc.stat?.reveal) stat?.run();
    nav.querySelectorAll(".pc-dot").forEach((d, k) => d.classList.toggle("on", k === i));
    prevBtn.disabled = i === 0;
    nextBtn.disabled = i === scenes.length - 1;
    extra.replaceChildren(...(sc.final ? chapterLinks(sc) : [sourceLink(sc)].filter(Boolean)));
    year.textContent = remote.period?.() ?? "";
    el.classList.toggle("has-year", Boolean(sc.year));
    schedule();
  }

  function exit() {
    location.hash = `#/city/${c0.id}/map`;
  }

  const onKey = (e) => {
    const fwd = lang === "ar" ? "ArrowLeft" : "ArrowRight";
    const back = lang === "ar" ? "ArrowRight" : "ArrowLeft";
    if (e.key === fwd || e.key === " ") { e.preventDefault(); go(step + 1); }
    else if (e.key === back) { e.preventDefault(); go(step - 1); }
    else if (e.key === "p" || e.key === "P") setAuto(!auto);
    else if (e.key === "Escape") exit();
  };
  document.addEventListener("keydown", onKey);
  document.documentElement.classList.add("is-presenting");
  // the cursor and the chrome step back when the hand is still
  let idleT = 0;
  const wake = () => { el.classList.remove("is-idle"); clearTimeout(idleT); idleT = setTimeout(() => el.classList.add("is-idle"), 2800); };
  el.addEventListener("pointermove", wake);
  wake();
  setAuto(true);

  return {
    el,
    destroy() {
      clearTimeout(timer);
      clearTimeout(idleT);
      clearTimeout(titleT);
      cancel?.();
      document.removeEventListener("keydown", onKey);
      document.documentElement.classList.remove("is-presenting");
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      map.destroy();
    },
  };
}

/* start a presentation from a click (fullscreen needs the user's gesture) */
export function startPresentation(cityId) {
  document.documentElement.requestFullscreen?.().catch(() => {});
  location.hash = `#/present/${cityId}`;
}
