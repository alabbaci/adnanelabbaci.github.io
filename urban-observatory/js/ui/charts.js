/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* This module draws charts directly with SVG and DOM elements, without a chart library. Styles: css/dataviz.css; API: css/DESIGN.md "Charts API".
   scales   : niceTicks() · deltaTone() · deltaBadge()
   parts    : ring() · donut() + legendTable() · gauge() · stackedBar() · hbars() · domainMatrix() · heatTiles() · dotBar()
   time     : sparkline() · lineChart()
   numerals : countUp()
   Conventions: every colour is a token (var(--…)) except the official SDG palette; time axes and
   sparklines always run left-to-right (svg direction: ltr), whatever the page direction; part-to-whole
   sweeps (ring, donut, gauge) and bars follow the reading direction. */

import { esc, fmtFrac } from "./dom.js";
import { fmtNum } from "../core/i18n.js";

const NS = "http://www.w3.org/2000/svg";

/* SVG presentation attributes can't resolve CSS custom properties, so any
   paint/font value written as var(--token) is routed through inline style
   (keeps chart colors on the design tokens). */
const STYLE_PROPS = new Set(["fill", "stroke", "stop-color", "font-family"]);

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(NS, tag);
  // `style` goes first: written later it would replace the var() paints set below
  if (attrs.style) el.setAttribute("style", attrs.style);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "style" || v === null || v === undefined) continue;
    if (STYLE_PROPS.has(k) && typeof v === "string" && v.includes("var(")) el.style.setProperty(k, v);
    else el.setAttribute(k, v);
  }
  return el;
}

const rtl = () => document.documentElement.dir === "rtl";
const nextFrame = (fn) => requestAnimationFrame(() => requestAnimationFrame(fn));
const uid = (p) => p + Math.random().toString(36).slice(2, 8);

/* text width for layout (pills, axis gutters) without touching the DOM */
let measureCtx = null;
function textW(s, size = 11, weight = 600) {
  measureCtx ||= document.createElement("canvas").getContext("2d");
  measureCtx.font = `${weight} ${size}px Inter, Cairo, system-ui, sans-serif`;
  return measureCtx.measureText(String(s)).width;
}

/* mirror a part-to-whole sweep so it runs in the reading direction (RTL: anticlockwise from 12) */
function sweepGroup(size) {
  return svgEl("g", rtl() ? { transform: `matrix(-1 0 0 1 ${size} 0)` } : {});
}

/* ---------------- scales & deltas ---------------- */

/* niceTicks(min, max, n = 4) → ascending round ticks (1-2-5 steps) that cover [min, max] with at most n
   values (≥ 2). The first/last tick is the chart domain. niceTicks(863318, 941613) → [850000, 900000, 950000] */
export function niceTicks(min, max, n = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min > max) [min, max] = [max, min];
  if (min === max) { const d = Math.abs(min) * 0.1 || 1; min -= d; max += d; }
  const count = Math.max(2, Math.floor(n));
  let base = Math.pow(10, Math.floor(Math.log10((max - min) / count)) - 1);
  for (;;) {
    for (const m of [1, 2, 5]) {
      const step = m * base;
      const lo = Math.floor(min / step + 1e-9) * step;
      const hi = Math.max(Math.ceil(max / step - 1e-9) * step, lo + step);
      const k = Math.round((hi - lo) / step) + 1;
      if (k <= count) {
        const dec = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
        return Array.from({ length: k }, (_, i) => Number((lo + i * step).toFixed(dec)));
      }
    }
    base *= 10;
  }
}

/* compact tick labels sharing one unit: 850k · 900k · 950k, 98 · 98.5 · 99 (full figures below 10,000) */
function tickFormatter(ticks) {
  const step = ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) : 1;
  const top = Math.max(...ticks.map(Math.abs));
  const [div, suf] = top >= 1e9 ? [1e9, "B"] : top >= 1e6 ? [1e6, "M"] : top >= 1e4 ? [1e3, "k"] : [1, ""];
  const dec = Math.min(3, Math.max(0, -Math.floor(Math.log10(step / div) + 1e-9)));
  const nf = new Intl.NumberFormat("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  return (v) => (v === 0 ? "0" : nf.format(v / div) + suf);
}

const DIRECTION = { higher_is_better: 1, lower_is_better: -1 };

/* deltaTone(delta, direction) → "good" | "bad" | "neutral"
   goodness = sign(delta) × direction; direction: "higher_is_better" | "lower_is_better" | 1 | -1
   (anything else — "target_band", undefined, 0 — reads as neutral; so does a zero or missing delta) */
export function deltaTone(delta, direction) {
  const d = typeof direction === "number" ? Math.sign(direction) : DIRECTION[direction] || 0;
  const g = Math.sign(Number(delta) || 0) * d;
  return g > 0 ? "good" : g < 0 ? "bad" : "neutral";
}

/* deltaBadge(change, direction, { suffix, title, digits = 1 }) → <span class="delta-badge good|bad|neutral">▲ 6.9%</span>
   change: series.js change()/changeAt() result {abs, pct} (pct preferred, abs when pct is null) or a plain % number;
   null → null. suffix is plain text after the figure (e.g. t("tr_since", {p})). */
export function deltaBadge(change, direction, { suffix = "", title, digits = 1 } = {}) {
  if (change === null || change === undefined) return null;
  const isObj = typeof change === "object";
  const pct = isObj ? change.pct : change;
  const v = pct !== null && pct !== undefined ? pct : isObj ? change.abs : null;
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  const tone = deltaTone(v, direction);
  const el = document.createElement("span");
  el.className = `delta-badge ${tone}`;
  if (title) el.title = title;
  const arrow = v > 0 ? "▲" : v < 0 ? "▼" : "■";
  const fig = fmtNum(Math.abs(v), digits) + (pct !== null && pct !== undefined ? "%" : "");
  el.innerHTML = `<span class="db-arrow" aria-hidden="true">${arrow}</span><bdi class="num" dir="ltr">${esc(fig)}</bdi>${suffix ? ` <span class="db-suffix">${esc(suffix)}</span>` : ""}`;
  return el;
}

/* ---------------- part-to-whole ---------------- */

/* ring({ value, max = 100, size = 56, stroke = 6, color = "var(--accent)", label, sub, textColor })
   → <span class="ring-chart"> svg + optional .ring-sub caption *outside* the ring (≥ 12px).
   label (e.g. "5/10") sits inside, LTR-isolated; the arc starts at 12 o'clock and runs in the reading direction. */
export function ring({ value, max = 100, size = 56, stroke = 6, color = "var(--accent)", label = "", sub = "", textColor = "var(--ink-hi)" }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = max ? Math.max(0, Math.min(1, value / max)) : 0;
  const mid = size / 2;

  const wrap = document.createElement("span");
  wrap.className = "ring-chart";
  const svg = svgEl("svg", {
    width: size, height: size, viewBox: `0 0 ${size} ${size}`, class: "chart-svg",
    role: "img", "aria-label": [label, sub].filter(Boolean).join(" "),
  });
  svg.appendChild(svgEl("circle", { cx: mid, cy: mid, r, fill: "none", stroke: "var(--track)", "stroke-width": stroke }));
  const g = sweepGroup(size);
  const arc = svgEl("circle", {
    cx: mid, cy: mid, r, fill: "none", stroke: color, "stroke-width": stroke,
    "stroke-linecap": pct > 0 ? "round" : "butt",
    "stroke-dasharray": `${c}`, "stroke-dashoffset": `${c}`,
    transform: `rotate(-90 ${mid} ${mid})`,
    style: "transition: stroke-dashoffset 900ms var(--ease-out)",
  });
  g.appendChild(arc);
  svg.appendChild(g);

  if (label !== "") {
    const s = String(label);
    const room = size - 2 * stroke - 8;
    const fs = Math.max(11, Math.min(size * 0.27, room / (Math.max(s.length, 2) * 0.6)));
    const txt = svgEl("text", {
      x: mid, y: mid, "text-anchor": "middle", "dominant-baseline": "central", direction: "ltr",
      fill: textColor, "font-family": "var(--f-num)", "font-size": fs.toFixed(1), "font-weight": "650",
      class: "ring-label",
    });
    txt.textContent = s;
    svg.appendChild(txt);
  }
  wrap.appendChild(svg);
  if (sub) {
    const cap = document.createElement("span");
    cap.className = "ring-sub";
    cap.textContent = sub;
    wrap.appendChild(cap);
  }
  nextFrame(() => arc.setAttribute("stroke-dashoffset", `${c * (1 - pct)}`));
  return wrap;
}

/* donut({ segments: [{value, color, label?}], size = 140, stroke = 14, centerLabel, centerSub }) → svg
   2px gaps between segments, centre figure at --fs-num-l; pair it with legendTable(segments). */
export function donut({ segments, size = 140, stroke = 14, centerLabel = "", centerSub = "" }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const mid = size / 2;
  const live = segments.filter((s) => s.value > 0);
  const total = live.reduce((a, s) => a + s.value, 0) || 1;
  const gap = live.length > 1 ? 2 : 0;

  const svg = svgEl("svg", {
    width: size, height: size, viewBox: `0 0 ${size} ${size}`, class: "chart-svg donut",
    role: "img", "aria-label": [centerLabel, centerSub].filter(Boolean).join(" "),
  });
  svg.appendChild(svgEl("circle", { cx: mid, cy: mid, r, fill: "none", stroke: "var(--track)", "stroke-width": stroke }));
  const g = sweepGroup(size);
  let offset = 0;
  for (const seg of live) {
    const len = Math.max((seg.value / total) * c - gap, 1);
    const arc = svgEl("circle", {
      cx: mid, cy: mid, r, fill: "none", stroke: seg.color, "stroke-width": stroke,
      "stroke-dasharray": `0 ${c}`, "stroke-dashoffset": `${-offset}`,
      transform: `rotate(-90 ${mid} ${mid})`,
      style: "transition: stroke-dasharray 800ms var(--ease-out)",
    });
    if (seg.label) {
      const tip = svgEl("title");
      tip.textContent = `${seg.label}: ${fmtNum(seg.value)}`;
      arc.appendChild(tip);
    }
    g.appendChild(arc);
    nextFrame(() => arc.setAttribute("stroke-dasharray", `${len} ${c}`));
    offset += (seg.value / total) * c;
  }
  svg.appendChild(g);

  const fs = Math.round(size * 0.186);
  const txt = svgEl("text", {
    x: mid, y: centerSub ? mid - fs * 0.22 : mid, "text-anchor": "middle", "dominant-baseline": "central", direction: "ltr",
    fill: "var(--ink-hi)", "font-family": "var(--f-num)", "font-size": fs, "font-weight": "650",
  });
  txt.textContent = centerLabel;
  svg.appendChild(txt);
  if (centerSub) {
    const st = svgEl("text", {
      x: mid, y: mid + fs * 0.62, "text-anchor": "middle", "dominant-baseline": "central",
      fill: "var(--ink-dim)", "font-size": Math.max(12, Math.round(size * 0.086)), "font-weight": "600",
    });
    st.textContent = centerSub;
    svg.appendChild(st);
  }
  return svg;
}

/* legendTable(segs, { total, format = fmtNum }) → <table class="legend-table">: dot · label · value · share %
   segs: [{label, value, color}] (the donut's segments); zero rows stay, dimmed — absence is information. */
export function legendTable(segs, { total, format = (v) => fmtNum(v) } = {}) {
  const sum = total ?? segs.reduce((a, s) => a + (s.value || 0), 0);
  const table = document.createElement("table");
  table.className = "legend-table";
  const body = document.createElement("tbody");
  for (const s of segs) {
    const tr = document.createElement("tr");
    if (!s.value) tr.className = "zero";
    const share = sum ? Math.round(((s.value || 0) / sum) * 100) : 0;
    tr.innerHTML = `
      <td class="lt-dot"><i style="background:${s.color}"></i></td>
      <td class="lt-label">${esc(s.label ?? "")}</td>
      <td class="lt-val num">${esc(format(s.value || 0))}</td>
      <td class="lt-pct num"><bdi dir="ltr">${share}%</bdi></td>`;
    body.appendChild(tr);
  }
  table.appendChild(body);
  return table;
}

/* official UN SDG goal colors */
export const SDG_COLORS = {
  "1": "#E5243B", "2": "#DDA63A", "3": "#4C9F38", "4": "#C5192D", "5": "#FF3A21",
  "6": "#26BDE2", "7": "#FCC30B", "8": "#A21942", "9": "#FD6925", "10": "#DD1367",
  "11": "#FD9D24", "12": "#BF8B2E", "13": "#3F7E44", "14": "#0A97D9", "15": "#56C02B",
  "16": "#00689D", "17": "#19486A",
};

/* gauge({ value, max = 100, size = 190, stroke = 16, label, caption }) → .gauge-wrap
   semicircle in --accent (no traffic-light ramp), filling from the inline-start. */
export function gauge({ value, max = 100, size = 190, stroke = 16, label = "", caption = "" }) {
  const r = (size - stroke) / 2;
  const half = Math.PI * r;
  const pct = max ? Math.max(0, Math.min(1, value / max)) : 0;
  const height = size / 2 + stroke;

  const wrap = document.createElement("div");
  wrap.className = "gauge-wrap";
  const svg = svgEl("svg", { width: size, height, viewBox: `0 0 ${size} ${height}`, class: "chart-svg", role: "img", "aria-label": label });

  const d = `M ${stroke / 2} ${size / 2 + stroke / 2} A ${r} ${r} 0 0 1 ${size - stroke / 2} ${size / 2 + stroke / 2}`;
  svg.appendChild(svgEl("path", { d, fill: "none", stroke: "var(--track)", "stroke-width": stroke, "stroke-linecap": "round" }));
  const g = sweepGroup(size);
  const arc = svgEl("path", {
    d, fill: "none", stroke: "var(--accent)", "stroke-width": stroke, "stroke-linecap": pct > 0 ? "round" : "butt",
    "stroke-dasharray": `${half}`, "stroke-dashoffset": `${half}`,
    style: "transition: stroke-dashoffset 950ms var(--ease-out)",
  });
  g.appendChild(arc);
  svg.appendChild(g);

  const txt = svgEl("text", {
    x: size / 2, y: size / 2 - 2, "text-anchor": "middle", direction: "ltr",
    fill: "var(--ink-hi)", "font-family": "var(--f-num)", "font-size": Math.round(size * 0.18), "font-weight": "650",
  });
  txt.textContent = label;
  svg.appendChild(txt);
  nextFrame(() => arc.setAttribute("stroke-dashoffset", `${half * (1 - pct)}`));

  wrap.appendChild(svg);
  if (caption) {
    const cap = document.createElement("div");
    cap.className = "gauge-caption";
    cap.textContent = caption;
    wrap.appendChild(cap);
  }
  return wrap;
}

/* stackedBar(segments, { legend = true }) → bar (10px, 2px gaps) + a one-line legend with values
   segments: [{label, value, color}] */
export function stackedBar(segments, { legend = true } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "stacked";
  const total = segments.reduce((a, s) => a + s.value, 0) || 1;
  const bar = document.createElement("div");
  bar.className = "stacked-bar";
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", segments.map((s) => `${s.label ?? ""} ${s.value}`).join(" · "));
  for (const s of segments) {
    if (!s.value) continue;
    const span = document.createElement("span");
    span.style.background = s.color;
    span.style.flexGrow = "0";
    span.style.flexBasis = "0%";
    if (s.label) span.title = `${s.label}: ${fmtNum(s.value)}`;
    bar.appendChild(span);
    nextFrame(() => { span.style.flexBasis = (s.value / total) * 100 + "%"; span.style.flexGrow = "1"; });
  }
  wrap.appendChild(bar);
  if (legend) {
    const lg = document.createElement("div");
    lg.className = "stacked-legend";
    for (const s of segments) {
      const item = document.createElement("span");
      item.className = "sl-item";
      item.innerHTML = `<span class="sw" style="background:${s.color}"></span>${esc(s.label)} <b class="num">${esc(fmtNum(s.value))}</b>`;
      lg.appendChild(item);
    }
    wrap.appendChild(lg);
  }
  return wrap;
}

/* hbars(items, { showValue = true }) → ranking bars growing from the inline-start
   items: [{label, value, max?, color?, displayValue?}]; default colour --accent (ranks never use coral) */
export function hbars(items, { showValue = true } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "hbar-stack";
  const max = Math.max(...items.map((i) => i.max ?? i.value), 1);
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "hbar-row";
    const pct = Math.max(0, Math.min(100, ((item.value || 0) / (item.max ?? max)) * 100));
    row.innerHTML = `
      <div class="hbar-label" title="${esc(item.label)}">${esc(item.label)}</div>
      <div class="hbar-track"><div class="hbar-fill" style="--hb:${item.color || "var(--accent)"}; width:0%"></div></div>
      ${showValue ? `<div class="hbar-val num">${esc(item.displayValue ?? fmtNum(item.value))}</div>` : ""}
    `;
    wrap.appendChild(row);
    const fill = row.querySelector(".hbar-fill");
    nextFrame(() => { fill.style.width = pct + "%"; });
  }
  return wrap;
}

/* domainMatrix(items) → .domain-matrix: one row per domain = name · 6px accent meter · "2/3"
   items: [{label, done?, total?, ratio?, display?, href?}] — the heatTiles() shape works as is
   (ratio + display); done/total render as an LTR fraction. ratio null = not measurable (neutral "—"). */
export function domainMatrix(items) {
  const wrap = document.createElement("div");
  wrap.className = "domain-matrix";
  wrap.setAttribute("role", "list");
  for (const item of items) {
    const ratio = item.ratio ?? (item.total ? item.done / item.total : null);
    const row = document.createElement(item.href ? "a" : "div");
    row.className = `dm-row${ratio === null ? " na" : ratio >= 1 ? " full" : ""}`;
    row.setAttribute("role", "listitem");
    if (item.href) row.href = item.href;
    const label = document.createElement("span");
    label.className = "dm-label";
    label.textContent = item.label;
    label.title = item.label;
    const meter = document.createElement("span");
    meter.className = "dm-meter";
    const fillEl = document.createElement("i");
    meter.appendChild(fillEl);
    const val = document.createElement("span");
    val.className = "dm-val num";
    if (item.done !== undefined && item.total !== undefined) val.appendChild(fmtFrac(item.done, item.total));
    else val.innerHTML = `<bdi dir="ltr">${esc(item.display ?? (ratio === null ? "—" : Math.round(ratio * 100) + "%"))}</bdi>`;
    row.append(label, meter, val);
    wrap.appendChild(row);
    if (ratio !== null) nextFrame(() => { fillEl.style.width = Math.max(0, Math.min(1, ratio)) * 100 + "%"; });
  }
  return wrap;
}

/* heatTiles(items) — compact tiles (mobile / legacy); items: [{label, ratio (0..1|null), display}].
   On desktop prefer domainMatrix(items) with the same items. */
export function heatTiles(items) {
  const grid = document.createElement("div");
  grid.className = "heat-grid";
  for (const item of items) {
    const tile = document.createElement("div");
    const r = item.ratio;
    tile.className = `heat-tile ${r === null || r === undefined ? "na" : r >= 0.8 ? "hi" : r >= 0.5 ? "mid" : "lo"}`;
    tile.innerHTML = `<div class="ht-label">${esc(item.label)}</div><div class="ht-val num"><bdi dir="ltr">${esc(item.display)}</bdi></div>`;
    grid.appendChild(tile);
  }
  return grid;
}

/* dotBar(rows, { max, log = false, format = fmtNum }) → .dot-bar for comparing places on one shared 0→max axis
   rows: [{label, value|null, display?, color?, kind?: "city"|"district", flag?: string, href?}]
   - bar + marker grow from the inline-start; the value sits right after the marker
   - kind "city" = filled marker, "district" = hollow marker (classes .db-mark.city/.district for a legend)
   - flag: a tooltip text → a "!" badge after the label (e.g. small-population caution)
   - log: log10 scale from 1 (for 1,830 next to 932,579); the caller says so in its own legend */
export function dotBar(rows, { max, log = false, format = (v) => fmtNum(v) } = {}) {
  const vals = rows.map((r) => r.value).filter((v) => v !== null && v !== undefined && Number.isFinite(v));
  const top = max ?? Math.max(...vals, 0);
  const scale = (v) => {
    if (!(v > 0) || !(top > 0)) return 0;
    if (!log) return Math.min(1, v / top);
    const lt = Math.log10(Math.max(top, 10));
    return Math.min(1, Math.log10(Math.max(v, 1)) / lt);
  };
  const wrap = document.createElement("div");
  wrap.className = `dot-bar${log ? " log" : ""}`;
  wrap.setAttribute("role", "list");
  // room after the longest bar for its marker + value
  const widest = Math.max(...rows.map((r) => textW(r.value === null || r.value === undefined ? "—" : r.display ?? format(r.value), 12.5, 650)), 10);
  wrap.style.setProperty("--db-reserve", `${Math.ceil(widest) + 22}px`);
  for (const r of rows) {
    const na = r.value === null || r.value === undefined || !Number.isFinite(r.value);
    const row = document.createElement(r.href ? "a" : "div");
    row.className = `db-row ${r.kind === "district" ? "district" : "city"}${na ? " na" : ""}`;
    row.setAttribute("role", "listitem");
    if (r.href) row.href = r.href;
    row.style.setProperty("--c", r.color || "var(--accent)");
    row.innerHTML = `
      <span class="db-label"><span class="db-mark ${r.kind === "district" ? "district" : "city"}" aria-hidden="true"></span><span class="db-name" title="${esc(r.label)}">${esc(r.label)}</span>${r.flag ? `<span class="db-flag" title="${esc(r.flag)}" aria-label="${esc(r.flag)}">!</span>` : ""}</span>
      <span class="db-track">
        <span class="db-bar"></span><span class="db-dot"></span>
        <span class="db-val num"><bdi dir="ltr">${esc(na ? "—" : r.display ?? format(r.value))}</bdi></span>
      </span>`;
    wrap.appendChild(row);
    if (!na) nextFrame(() => row.style.setProperty("--p", scale(r.value)));
  }
  return wrap;
}

/* animated count-up for KPI numerals */
export function countUp(el, target, { duration = 850, suffix = "", prefix = "", decimals = 0 } = {}) {
  if (target === null || target === undefined || Number.isNaN(target)) { el.textContent = "—"; return; }
  const start = performance.now();
  const fmt = new Intl.NumberFormat("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  function frame(now) {
    const p = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = prefix + fmt.format(target * eased) + suffix;
    if (p < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

/* ---------------- time series ---------------- */

/* sparkline(points, { width = 64, height = 22, color = "var(--ink-dim)", area = true }) → svg.spark
   points: [{period, value|null}] — gaps are skipped; end dot; area = 10% fill (pass area:false in tables).
   The delta badge next to it carries the meaning, so the line stays quiet. Always left-to-right. */
export function sparkline(points, { width = 64, height = 22, color = "var(--ink-dim)", area = true } = {}) {
  const pts = points.map((p, i) => ({ ...p, i })).filter((p) => p.value !== null && p.value !== undefined);
  const svg = svgEl("svg", { width, height, viewBox: `0 0 ${width} ${height}`, class: "spark chart-svg", "aria-hidden": "true" });
  if (pts.length < 2) return svg;
  const vals = pts.map((p) => p.value);
  const lo = Math.min(...vals);
  const span = Math.max(...vals) - lo || 1;
  const n = points.length - 1 || 1;
  const x = (i) => 3 + (i / n) * (width - 6);
  const y = (v) => height - 3 - ((v - lo) / span) * (height - 6);
  const d = pts.map((p, k) => `${k ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  if (area) {
    const a = `${d} L${x(pts[pts.length - 1].i).toFixed(1)},${height} L${x(pts[0].i).toFixed(1)},${height} Z`;
    svg.appendChild(svgEl("path", { d: a, fill: color, opacity: "0.1" }));
  }
  svg.appendChild(svgEl("path", { d, fill: "none", stroke: color, "stroke-width": 1.75, "stroke-linejoin": "round", "stroke-linecap": "round" }));
  const last = pts[pts.length - 1];
  svg.appendChild(svgEl("circle", { cx: x(last.i), cy: y(last.value), r: 2.25, fill: color }));
  return svg;
}

/* lineChart({ periods, series, markers, height = 170, format, tickFormat, endLabels = true, ticks = 4 }) → .line-chart
   series:  [{label, color, points:[{period, value|null}], dashed?}] — the first solid series gets the area fill
   markers: [{period, label, note}] — an event between `period` and the one before (gold dotted rule + pill)
   format:  value → text for the end pills and the hover read-out; tickFormat defaults to compact round ticks.
   Drawn at its real pixel width (re-drawn on resize) so type stays 11–12px; the time axis is always LTR. */
export function lineChart({ periods, series, markers = [], height = 170, format = (v) => fmtNum(v), tickFormat, endLabels = true, ticks = 4 }) {
  const wrap = document.createElement("div");
  wrap.className = "line-chart";
  wrap.dir = "ltr";
  const all = series.flatMap((s) => s.points.map((p) => p.value)).filter((v) => v !== null && v !== undefined);
  if (!all.length) return wrap;
  const yt = niceTicks(Math.min(...all), Math.max(...all), ticks);
  const tf = tickFormat || tickFormatter(yt);
  const lo = yt[0];
  const hi = yt[yt.length - 1];
  const pageDir = rtl() ? "rtl" : "ltr";
  let lastW = 0;
  let drawn = false;

  const draw = (W, animate) => {
    lastW = W;
    const H = height;
    const gutter = Math.ceil(Math.max(...yt.map((v) => textW(tf(v), 11, 500))));
    const pad = { l: gutter + 12, r: 8, t: markers.length ? 32 : 14, b: 26 };
    const x0 = pad.l + 12;
    const x1 = W - pad.r - 10;
    const n = Math.max(periods.length - 1, 1);
    const x = (i) => (periods.length === 1 ? (x0 + x1) / 2 : x0 + (i / n) * (x1 - x0));
    const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);

    const svg = svgEl("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "chart-svg", role: "img" });
    const defs = svgEl("defs");
    svg.appendChild(defs);

    /* y grid: round ticks, dashed hairlines, no y-axis line; the floor is a solid baseline */
    for (const v of yt) {
      const floor = v === lo;
      svg.appendChild(svgEl("line", {
        x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: floor ? "lc-base" : "lc-grid",
      }));
      const lbl = svgEl("text", { x: pad.l - 8, y: y(v), "text-anchor": "end", "dominant-baseline": "central", class: "lc-tick" });
      lbl.textContent = tf(v);
      svg.appendChild(lbl);
    }
    /* x axis: periods, thinned when crowded (the last one always shows) */
    const every = Math.max(1, Math.ceil(periods.length / Math.max(2, Math.floor((x1 - x0) / 44))));
    periods.forEach((p, i) => {
      if (i % every && i !== periods.length - 1) return;
      const lbl = svgEl("text", { x: x(i), y: H - 7, "text-anchor": "middle", class: "lc-period" });
      lbl.textContent = p;
      svg.appendChild(lbl);
    });

    /* events that explain a break in the series (e.g. a boundary change) */
    for (const m of markers) {
      const i = periods.indexOf(m.period);
      if (i < 0) continue;
      const mx = (x(i) + x(Math.max(0, i - 1))) / 2; // between the two periods it separates
      const pw = Math.ceil(textW(m.label, 11, 700)) + 18;
      const px = Math.max(pad.l, Math.min(W - pad.r - pw, mx - pw / 2));
      const g = svgEl("g", { class: "lc-marker" });
      g.appendChild(svgEl("line", { x1: mx, x2: mx, y1: 22, y2: H - pad.b, stroke: "var(--gold)", "stroke-width": 1.5, "stroke-dasharray": "0.1 4", "stroke-linecap": "round" }));
      g.appendChild(svgEl("rect", { x: px, y: 2, width: pw, height: 20, rx: 10, class: "lc-marker-pill" }));
      const t = svgEl("text", { x: px + pw / 2, y: 12, "text-anchor": "middle", "dominant-baseline": "central", direction: pageDir, class: "lc-marker-text" });
      t.textContent = m.label;
      g.appendChild(t);
      const tip = svgEl("title");
      tip.textContent = m.note || m.label;
      g.appendChild(tip);
      svg.appendChild(g);
    }

    /* series: area (first solid series), line, quiet period dots, filled end dot + value pill */
    const late = svgEl("g", { class: "lc-late" });
    const pills = [];
    let areaDone = false;
    for (const s of series) {
      const pts = s.points.map((p, i) => ({ ...p, i })).filter((p) => p.value !== null && p.value !== undefined);
      if (!pts.length) continue;
      const d = pts.map((p, k) => `${k ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
      if (!s.dashed && !areaDone && pts.length > 1) {
        areaDone = true;
        const gid = uid("lca");
        const grad = svgEl("linearGradient", { id: gid, x1: "0", y1: "0", x2: "0", y2: "1" });
        grad.appendChild(svgEl("stop", { offset: "0", "stop-color": s.color, "stop-opacity": "0.16" }));
        grad.appendChild(svgEl("stop", { offset: "1", "stop-color": s.color, "stop-opacity": "0" }));
        defs.appendChild(grad);
        const base = y(lo).toFixed(1);
        late.appendChild(svgEl("path", { d: `${d} L${x(pts[pts.length - 1].i).toFixed(1)},${base} L${x(pts[0].i).toFixed(1)},${base} Z`, fill: `url(#${gid})` }));
      }
      const line = svgEl("path", {
        d, fill: "none", stroke: s.color, "stroke-width": s.dashed ? 1.75 : 2.25,
        "stroke-dasharray": s.dashed ? "4 4" : null, "stroke-linejoin": "round", "stroke-linecap": "round",
      });
      if (animate && !s.dashed) {
        line.setAttribute("pathLength", "1");
        line.style.strokeDasharray = "1";
        line.style.strokeDashoffset = "1";
        nextFrame(() => { line.style.transition = "stroke-dashoffset 600ms var(--ease-out)"; line.style.strokeDashoffset = "0"; });
      }
      svg.appendChild(line);
      pts.forEach((p, k) => {
        const end = k === pts.length - 1;
        const dot = svgEl("circle", end
          ? { cx: x(p.i), cy: y(p.value), r: 4, fill: s.color, stroke: "var(--surface)", "stroke-width": 2 }
          : { cx: x(p.i), cy: y(p.value), r: s.dashed ? 2 : 2.5, fill: "var(--surface)", stroke: s.color, "stroke-width": 1.5 });
        const tip = svgEl("title");
        tip.textContent = `${s.label} · ${p.period}: ${format(p.value)}`;
        dot.appendChild(tip);
        late.appendChild(dot);
      });
      if (endLabels) {
        const last = pts[pts.length - 1];
        const prev = pts[pts.length - 2];
        const text = format(last.value);
        const pw = Math.ceil(textW(text, 11, 650)) + 14;
        const ly = y(last.value);
        // the line arrives from below when rising: the pill goes above, and the other way round,
        // unless that side has no room left in the plot
        let above = !prev || prev.value <= last.value;
        if (above && ly - 29 < pad.t - 4) above = false;
        else if (!above && ly + 29 > H - pad.b - 2) above = true;
        pills.push({ s, text, pw, cx: x(last.i), cy: above ? ly - 19 : ly + 19 });
      }
    }
    svg.appendChild(late);

    /* end pills: keep them inside the plot and apart from each other */
    const PH = 20;
    pills.sort((a, b) => a.cy - b.cy);
    pills.forEach((p, k) => {
      p.cy = Math.max(pad.t - 4 + PH / 2, Math.min(H - pad.b - PH / 2 - 2, p.cy));
      if (k && p.cy - pills[k - 1].cy < PH + 3) p.cy = pills[k - 1].cy + PH + 3;
    });
    for (const p of pills) {
      const px = Math.min(W - 2 - p.pw, p.cx + 8 - p.pw);
      const g = svgEl("g", { class: `lc-pill${p.s.dashed ? " alt" : ""}` });
      g.appendChild(svgEl("rect", { x: px, y: p.cy - PH / 2, width: p.pw, height: PH, rx: PH / 2, fill: p.s.dashed ? "var(--surface)" : p.s.color }));
      const t = svgEl("text", { x: px + p.pw / 2, y: p.cy, "text-anchor": "middle", "dominant-baseline": "central", direction: "ltr" });
      t.textContent = p.text;
      g.appendChild(t);
      late.appendChild(g);
    }
    if (animate) {
      late.style.opacity = "0";
      nextFrame(() => { late.style.transition = "opacity 360ms ease 380ms"; late.style.opacity = "1"; });
    }

    /* hover: a crosshair on the nearest period + a read-out of every series there */
    const guide = svgEl("line", { y1: pad.t, y2: H - pad.b, class: "lc-guide" });
    guide.style.visibility = "hidden";
    svg.appendChild(guide);
    const hit = svgEl("rect", { x: pad.l, y: 0, width: Math.max(0, W - pad.l - pad.r), height: H, fill: "transparent" });
    svg.appendChild(hit);
    const tipEl = document.createElement("div");
    tipEl.className = "lc-tip";
    tipEl.hidden = true;
    hit.addEventListener("pointermove", (e) => {
      const bx = svg.getBoundingClientRect();
      const px = ((e.clientX - bx.left) / bx.width) * W;
      const i = Math.max(0, Math.min(periods.length - 1, Math.round(((px - x0) / Math.max(1, x1 - x0)) * n)));
      const rows = series.map((s) => ({ s, v: s.points[i]?.value })).filter((r) => r.v !== null && r.v !== undefined);
      if (!rows.length) { guide.style.visibility = "hidden"; tipEl.hidden = true; return; }
      guide.setAttribute("x1", x(i));
      guide.setAttribute("x2", x(i));
      guide.style.visibility = "visible";
      tipEl.innerHTML = `<b class="num">${esc(periods[i])}</b>${rows.map((r) =>
        `<span><i style="background:${r.s.color}"></i>${series.length > 1 ? `<em dir="auto">${esc(r.s.label)}</em>` : ""}<bdi class="num" dir="ltr">${esc(format(r.v))}</bdi></span>`).join("")}`;
      tipEl.hidden = false;
      const tw = tipEl.offsetWidth;
      // beside the crosshair (after it when there is room), at the top of the plot
      tipEl.style.left = `${x(i) + 10 + tw <= W ? x(i) + 10 : Math.max(0, x(i) - 10 - tw)}px`;
      tipEl.style.top = `${pad.t}px`;
    });
    hit.addEventListener("pointerleave", () => { guide.style.visibility = "hidden"; tipEl.hidden = true; });

    const legend = wrap.querySelector(".lc-legend");
    wrap.replaceChildren(svg, tipEl);
    if (legend) wrap.appendChild(legend);
  };

  draw(380, false);
  lastW = 0;
  if (series.length > 1) {
    const legend = document.createElement("div");
    legend.className = "lc-legend";
    legend.dir = pageDir;
    for (const s of series) {
      const item = document.createElement("span");
      item.innerHTML = `<i style="border-color:${s.color}; border-style:${s.dashed ? "dashed" : "solid"}"></i>${esc(s.label)}`;
      legend.appendChild(item);
    }
    wrap.appendChild(legend);
  }
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(([e]) => {
      const w = Math.round(e.contentRect.width);
      if (!w || Math.abs(w - lastW) < 2) return;
      draw(w, !drawn);
      drawn = true;
    }).observe(wrap);
  }
  return wrap;
}
