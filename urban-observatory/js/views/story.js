/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* The story — one definition of the city's chapters, told three ways:
     - the home page reads it on scroll (views/overview.js),
     - the presentation plays it full screen (views/present.js),
     - each chapter links into the workspace at exactly that view ("explore it yourself").

   A chapter = { id, title, body, stat?, extra?(), cta[], ms, stage(m) → cancel? }
   stat = { value, decimals?, prefix?, unit, sub?, byPeriod?, reveal? } — the one number the
     chapter is about; byPeriod: the number follows the playing year; reveal: it counts the
     districts as they light up (the presentation's opening)
   bare = the presentation's title card has already said the chapter's title
   stage(m) drives the 3D stage through the district view's remote control
   (views/city/map.js api). Every chapter sets the whole stage — light, indicator, year,
   names, framing, motion — so it looks the same however it is reached (forward, back, a
   jump). Every caption is computed from the data; captions carry numbers, not explanations.
   year = true: the playing year is written large on the stage. */

import { t, pick, fmtNum, getLang } from "../core/i18n.js";
import { indicator, unitLabel } from "../core/data.js";
import { cities, cityView, latestPeriod } from "../core/store.js";
import { computeIndicator } from "../core/engine.js";
import { h } from "../ui/dom.js";
import { sourcesHref } from "../ui/provenance.js";

export const IND = { density: "ind_obs_pop_002", pop: "ind_obs_pop_001", green: "ind_obs_grn_001", transit: "ind_obs_trn_001", air: "ind_obs_air_001" };

/* the demo's real cities (the sandbox city stays out of the story and the menus) */
export function isShowcase(c) {
  return !c.sandbox && c.id !== "demo_city";
}
export function showcaseCities() {
  return cities().filter(isShowcase);
}
/* the city the story is told about: the first showcase city with a 3D district map */
export function storyCity() {
  return showcaseCities().find((c) => c.geo && c.areas?.length) || null;
}

/* districts ranked by an indicator in one period */
function ranked(c, indId, period) {
  const ind = indicator(indId);
  if (!ind) return [];
  return c.areas
    .map((a) => ({ a, r: computeIndicator(ind, cityView(c, period, a.id).values) }))
    .filter((x) => x.r.status === "computed")
    .sort((x, y) => y.r.value - x.r.value);
}
const unit = (indId) => {
  const ind = indicator(indId);
  return ind ? unitLabel(ind.formula?.output_unit || ind.unit, getLang()) : "";
};
const LOW_BASE_POP = 5000;   // a per-capita figure on fewer people than this is flagged (views/city/map.js)
const popOf = (c, areaId, period) => cityView(c, period, areaId).values.VAR_POP_TOTAL?.value;
/* a signed figure inside Arabic text keeps its sign on the left: "+4.0%", never "4.0%+" */
const ltr = (s) => `⁦${s}⁩`;
const signed = (v, dec = 1) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(dec)}`;

/* the whole stage for a data chapter: the city in golden light (or the chapter's own), one
   indicator in one year, the names the caption speaks of, the whole city in frame, turning */
function dataStage(m, { ind, period, time = "golden", labels = [], neutral = false }) {
  m.tour(false);
  m.view("twin");
  m.setTime(time);
  m.select(null);
  // the data comes back on before the indicator changes: the engine's colour sweep is the last
  // animation started, so nothing supersedes it half way (a jump from the neutral opening or
  // close would otherwise leave the previous indicator's colours on the city)
  m.neutral(neutral);
  m.setIndicator(ind);
  m.setPeriod(period);
  m.labels(labels);
  m.frame();
  m.orbit(true);
}

export function buildChapters(c) {
  const last = latestPeriod(c);
  const first = c.periods[0];
  const span = Number(last) - Number(first);
  const years = Number.isFinite(span) && span > 0 ? span : c.periods.length - 1;
  const resident = (p) => (x) => (popOf(c, x.a.id, p) ?? Infinity) >= LOW_BASE_POP;   // a district people live in
  const dens = ranked(c, IND.density, last);
  const densRes = dens.filter(resident(last));
  const green = ranked(c, IND.green, last);
  const greenRes = green.filter(resident(last));
  const cityVal = (id, p) => computeIndicator(indicator(id), cityView(c, p).values).value;
  const pop0 = cityVal(IND.pop, first);
  const pop1 = cityVal(IND.pop, last);
  const cityDens = cityVal(IND.density, last);
  const popUnit = unit(IND.pop);
  // growth on fixed borders: the districts a boundary change brought in are left out at both ends
  const event = (c.events || [])[0];
  const moved = new Set((c.events || []).filter((e) => e.kind === "boundary").flatMap((e) => e.areas || []));
  const popIn = (p) => (cityVal(IND.pop, p) ?? 0) - [...moved].reduce((s, id) => s + (popOf(c, id, p) ?? 0), 0);
  const growth = popIn(first) ? ((popIn(last) - popIn(first)) / popIn(first)) * 100 : 0;
  // what the boundary change itself added: the moved districts' jump in the year it shows
  const evIdx = event ? c.periods.indexOf(event.period) : -1;
  const jump = evIdx > 0 && event.areas?.length
    ? event.areas.reduce((s, id) => s + (popOf(c, id, event.period) ?? 0) - (popOf(c, id, c.periods[evIdx - 1]) ?? 0), 0) : null;
  const byPeriod = Object.fromEntries(c.periods.map((p) => [p, cityVal(IND.pop, p)]));
  // air: the latest period with PM2.5 for (most of) the districts
  const airPeriod = [...c.periods].reverse().find((p) => ranked(c, IND.air, p).length >= c.areas.length * 0.6) || null;
  const air = airPeriod ? ranked(c, IND.air, airPeriod) : [];
  const map = (q) => `#/city/${c.id}/map${q ? `?${q}` : ""}`;
  const ids = (list) => [...new Set(list.filter(Boolean).map((x) => x.a.id))];

  const out = [];
  out.push({
    id: "city",
    title: pick(c),
    bare: true,
    body: "",
    // the districts, counted as they light up; under them, the people
    stat: { value: c.areas.length, unit: t("stat_districts"), sub: `${fmtNum(pop1)} ${popUnit} · ${last}`, reveal: true },
    ms: 12000,   // counted from the title's close: the names finish, a breath, then the city turns to data
    cta: [{ label: t("ch_open_twin"), href: map("view=twin") }],
    // under the title: a low drone flight over the core; then the camera climbs to the whole
    // city, the districts draw themselves one by one, each with its name, and a slow turn
    // carries on into the next chapter
    stage: (m) => {
      m.select(null); m.view("twin"); m.setTime("golden"); m.neutral(true); m.orbit(false); m.labels("none"); m.tour(true);
      const t1 = setTimeout(() => { m.tour(false); m.reveal(); }, 4600);
      const t2 = setTimeout(() => m.orbit(true), 9000);   // the slow turn begins as the climb lands: the camera never rests
      return () => { clearTimeout(t1); clearTimeout(t2); };
    },
  });
  out.push({
    id: "measure",
    title: pick(indicator(IND.density)),
    body: "",
    stat: { value: Math.round(cityDens || 0), unit: unit(IND.density), sub: `${t("map_city_value")} · ${last}` },
    ms: 12000,
    cta: [{ label: t("ch_open_view"), href: map(`ind=${IND.density}`) }],
    source: IND.density,
    // the city becomes data: a glass volume rises from every district, core outward
    stage: (m) => dataStage(m, { ind: IND.density, period: last, labels: ids([densRes[0], densRes[1], densRes[2]]) }),
  });
  if (densRes.length > 1) {
    const top = densRes[0];
    const low = densRes[densRes.length - 1];
    out.push({
      id: "density",
      title: t("pr2_t"),
      body: t("pr2_b", {
        top: pick(top.a), topV: fmtNum(Math.round(top.r.value)), low: pick(low.a),
        lowV: fmtNum(Math.round(low.r.value)), unit: unit(IND.density),
      }),
      stat: { value: Math.round(top.r.value), unit: unit(IND.density), sub: pick(top.a) },
      ms: 16000,
      cta: [{ label: t("ch_open_view"), href: map(`ind=${IND.density}&area=${top.a.id}`) }],
      source: IND.density,
      // the glass by density; then down into the densest district: its real buildings inside
      // its glass, the rest of the city stepping back into the dark, the camera circling it
      stage: (m) => {
        dataStage(m, { ind: IND.density, period: last, labels: ids([top, low]) });
        const t1 = setTimeout(() => m.select(top.a.id), 3200);
        return () => clearTimeout(t1);
      },
    });
  }
  if (greenRes.length > 1) {
    const end = greenRes[greenRes.length - 1];
    const line = (x, dec = 0) => `${pick(x.a)}: ${fmtNum(dec ? x.r.value : Math.round(x.r.value), dec)}`;
    const lowBase = green.filter((x) => !resident(last)(x));
    out.push({
      id: "green",
      title: t("pr3_t"),
      // people's districts only: an industrial district with a few hundred residents would lead
      // any per-person ranking (it stays on the map, flagged)
      body: [line(greenRes[0]), line(greenRes[1]), line(end, 1)].join(" · ") + ` ${unit(IND.green)}`,
      stat: { value: Math.round(greenRes[0].r.value), unit: unit(IND.green), sub: pick(greenRes[0].a) },
      ms: 12000,
      cta: [{ label: t("ch_open_view"), href: map(`ind=${IND.green}`) }],
      source: IND.green,
      stage: (m) => dataStage(m, { ind: IND.green, period: last, labels: ids([greenRes[0], greenRes[1], end, ...lowBase]) }),
    });
  }
  if (c.periods.length > 2) {
    const evLabel = event ? pick(event, "label") : "";
    out.push({
      id: "time",
      title: t("pr4_t", { n: years }),
      body: [
        t("pr4_b", { first, last, p0: fmtNum(pop0), p1: fmtNum(pop1) }),
        event && jump ? `${evLabel} ${event.year || event.period}: ${ltr(`+${fmtNum(jump)}`)}` : event ? `${event.year || event.period}: ${evLabel}` : null,
      ].filter(Boolean).join(" · "),
      // the people of the city, counted year by year as the years play; the growth on fixed borders under it
      stat: {
        value: pop1, unit: popUnit, byPeriod,
        sub: `${ltr(`${signed(growth)}%`)} · ${moved.size ? t("stat_growth_lfl", { a: first, b: last }) : t("stat_growth", { a: first, b: last })}`,
      },
      year: true,
      ms: 1700 * c.periods.length + 5600,
      cta: [{ label: t("ch_open_view"), href: map(`ind=${IND.pop}`) }],
      source: IND.pop,
      // the glass by population, year by year, the year written large: a district that joins
      // the city rises out of its edge, its name on it
      stage: (m) => {
        const lead = ranked(c, IND.pop, last);
        dataStage(m, { ind: IND.pop, period: first, labels: [...new Set([...ids(lead.slice(0, 2)), ...moved])] });
        const timer = setTimeout(() => m.play(), 3400);
        return () => { clearTimeout(timer); m.stop(); };
      },
    });
  }
  if (air.length > 1) {
    const unitAir = unit(IND.air);
    const r1 = (v) => Math.round(v * 10) / 10;
    const topV = r1(air[0].r.value);
    const ties = air.filter((x) => r1(x.r.value) === topV);
    const low = air[air.length - 1];
    const WHO = 5;   // WHO 2021 annual PM2.5 guideline (µg/m³) — the scale the colours use (ui/ramps.js)
    out.push({
      id: "air",
      title: t("ch_air_t"),
      body: t("ch_air_b", { who: WHO, low: pick(low.a), lowV: fmtNum(low.r.value, 1), unit: unitAir }),
      stat: {
        value: air[0].r.value, decimals: 1, unit: unitAir,
        sub: `${pick(air[0].a)}${ties.length > 1 ? ` ${ltr(`+${ties.length - 1}`)}` : ""} · ${airPeriod}`,
      },
      ms: 12000,
      source: IND.air,
      cta: [{ label: t("ch_open_view"), href: map(`ind=${IND.air}&period=${airPeriod}`) },
        ...(c.id === "dakhla" ? [{ label: t("story_air"), href: `stories/air/?lang=${getLang()}` }] : [])],
      // night over the real city: a haze on every district, read against the WHO levels
      stage: (m) => dataStage(m, { ind: IND.air, period: airPeriod, time: "night", labels: ids([air[0], low]) }),
    });
  }
  const nInd = (c.program || []).length;
  out.push({
    id: "decision",
    title: t("pr7_t"),
    body: t("pr7_b", { n: c.areas.length, k: nInd, ki: t(nInd >= 3 && nInd <= 10 ? "stat_ind_few" : "stat_indicators"), a: first, b: last }),
    ms: 0,
    final: true,
    cta: [
      { label: t("ws_tab_dashboard"), href: `#/city/${c.id}`, primary: true },
      { label: t("ws_tab_report"), href: `#/city/${c.id}/report` },
      { label: t("nav_compare"), href: "#/compare" },
    ],
    // the close mirrors the opening: the whole city at night, its borders as lines of light,
    // no data on it, turning slowly while the eye draws back
    stage: (m) => {
      dataStage(m, { ind: IND.density, period: last, time: "night", labels: "none", neutral: true });
      const t1 = setTimeout(() => m.drift(0.008), 2600);
      return () => { clearTimeout(t1); m.drift(0); };
    },
  });
  return out;
}

/* the chapter's number, counted up as the chapter lands (shared by the scroll story and the
   presentation). run(v?) counts from zero to v (default: the chapter's value); set(v) counts
   on from whatever is showing — for a number that follows the years */
export function chapterStat(ch, cls = "pc-stat") {
  const st = ch.stat;
  if (!st || !Number.isFinite(st.value)) return null;
  const dec = st.decimals ?? 0;
  const fmt = new Intl.NumberFormat("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const pct = st.unit === "%";
  // the figure is one left-to-right run (sign, digits, a percent sign), whatever the page direction
  const num = h("span", {}, "0");
  const b = h("b", { class: "num", dir: "ltr" }, st.prefix ? st.prefix : null, num, pct ? h("small", {}, "%") : null);
  const el = h("div", { class: cls },
    b, st.unit && !pct ? h("span", { class: "su" }, st.unit) : null, st.sub ? h("span", { class: "ss" }, st.sub) : null);
  let shown = 0, tok = 0;
  const animate = (from, to, duration) => {
    const my = ++tok;
    const t0 = performance.now();
    const frame = (now) => {
      if (my !== tok) return;
      const p = Math.min(1, (now - t0) / duration);
      shown = from + (to - from) * (1 - Math.pow(1 - p, 3));
      num.textContent = fmt.format(shown);
      if (p < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  return {
    el,
    run: (v = st.value) => animate(0, v, 1100),
    set: (v, duration = 900) => { if (Number.isFinite(v)) animate(shown, v, duration); },
  };
}

/* the chapter's links (shared by the scroll story and the presentation) */
export function chapterLinks(ch, { onNavigate } = {}) {
  const links = (ch.cta || []).map((x) => h("a", {
    class: `btn${x.primary ? " primary" : ""}`, href: x.href,
    onclick: () => onNavigate?.(),
  }, x.label));
  const src = sourceLink(ch, onNavigate);
  return src ? [...links, src] : links;
}

/* where the chapter's number comes from and how it was made */
export function sourceLink(ch, onNavigate) {
  return ch.source ? h("a", { class: "ch-src", href: sourcesHref(ch.source), onclick: () => onNavigate?.() }, t("src_link")) : null;
}
