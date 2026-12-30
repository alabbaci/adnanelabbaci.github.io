/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* The overview beside the stage — two readings of the same districts, in one glass panel.

   «الخريطة» (map): the city seen from straight above, on the baked land around it (the same
   Web Mercator as the basemap, so the two align exactly). The districts in the indicator's
   class colours, water left open, hairline borders. The stage camera's view is drawn as a
   luminous footprint with the eye and the point it turns around; it follows the camera live,
   and dragging it (or clicking open ground) steers the camera.

   «التوزيع» (distribution): every district on one value axis, a dot each (a beeswarm over
   the class bands). The city value and the health reference (WHO) as labelled lines. When
   the previous period is known, each dot trails a comet tail from where it stood then —
   the change at a glance.

   Hover and selection travel both ways with the stage. Canvas2D for the land, SVG for
   everything that moves or is touched; no WebGL. Contract: see createInset(). */

import { t } from "../core/i18n.js";
import { basemapImage } from "./ground-image.js";

const NS = "http://www.w3.org/2000/svg";
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const EARTH_R = 6378137;
let UID = 0;

/* ---------- Web Mercator (unit sphere: x = λ, y = ln tan(π/4 + φ/2)) ---------- */
const RAD = Math.PI / 180;
const mercX = (lon) => lon * RAD;
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
const lonOf = (x) => x / RAD;
const latOf = (y) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / RAD;

/* ---------- small helpers ---------- */
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k === "html") e.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}
function sv(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v);
  for (const c of kids.flat()) if (c) e.append(c);
  return e;
}
const put = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;
const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
const smooth = (a, b, x) => { const k = clamp((x - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
function rgb(hex) {
  if (!hex) return null;
  const s = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
  return [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
}
const css = (c, a = 1) => (a >= 1 ? `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})` : `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`);
const mixC = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];

/* one animation clock for the whole panel: tweens + the footprint's glide */
function tween(duration, step) {
  if (!duration || REDUCED) { step(1); return { done: Promise.resolve(), cancel() {} }; }
  let raf = 0, cancelled = false, resolve;
  const done = new Promise((r) => { resolve = r; });
  const t0 = performance.now();
  const frame = (now) => {
    if (cancelled) return resolve();
    const k = clamp((now - t0) / duration, 0, 1);
    step(k);
    if (k < 1) raf = requestAnimationFrame(frame); else resolve();
  };
  raf = requestAnimationFrame(frame);
  return { done, cancel() { cancelled = true; cancelAnimationFrame(raf); resolve(); } };
}

/* geometry → rings of [lon, lat] */
function ringsOf(geom) {
  if (!geom) return [];
  if (geom.type === "Polygon") return geom.coordinates;
  if (geom.type === "MultiPolygon") return geom.coordinates.flat();
  return [];
}
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inRings(x, y, rings) {
  let n = 0;
  for (const r of rings) if (inRing(x, y, r)) n += 1;
  return n % 2 === 1;
}
/* a point to write a district's name at: the area-weighted centre of its largest ring */
function anchorOf(rings) {
  let best = null, bestA = 0;
  for (const r of rings) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
      a += f; cx += (r[j][0] + r[i][0]) * f; cy += (r[j][1] + r[i][1]) * f;
    }
    if (Math.abs(a) > bestA) { bestA = Math.abs(a); best = [cx / (3 * a), cy / (3 * a)]; }
  }
  return best || [0, 0];
}
function logTicks(lo, hi) {
  const out = [];
  const a = Math.floor(Math.log10(lo)), b = Math.ceil(Math.log10(hi));
  const mult = b - a <= 2 ? [1, 2, 5] : b - a <= 3 ? [1, 3] : [1];
  for (let e = a; e <= b; e++) for (const m of mult) out.push(+(m * 10 ** e).toPrecision(6));
  return out;
}
function niceTicks(lo, hi, count = 4) {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / count;
  const p = 10 ** Math.floor(Math.log10(raw));
  const e = raw / p;
  const step = (e >= 7.5 ? 10 : e >= 3.5 ? 5 : e >= 1.5 ? 2 : 1) * p;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toPrecision(12));
  return out;
}
const measureCtx = document.createElement("canvas").getContext("2d");
function textW(s, size = 10, weight = 700) {
  measureCtx.font = `${weight} ${size}px Inter, Cairo, system-ui, sans-serif`;
  return measureCtx.measureText(String(s)).width;
}

/* ---------- icons ---------- */
const ICON_MAP = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.8 4.2 5.6 2.6l4.8 1.8 3.8-1.6v9l-3.8 1.6-4.8-1.8-3.8 1.6z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M5.6 2.6v9M10.4 4.4v9" stroke="currentColor" stroke-width="1.4"/></svg>`;
const ICON_DIST = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 13.5h13" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="3.6" cy="10.2" r="1.5" fill="currentColor"/><circle cx="7" cy="10.2" r="1.5" fill="currentColor"/><circle cx="7" cy="6.6" r="1.5" fill="currentColor"/><circle cx="10.4" cy="10.2" r="1.5" fill="currentColor"/><circle cx="10.4" cy="6.6" r="1.5" fill="currentColor"/><circle cx="10.4" cy="3" r="1.5" fill="currentColor"/><circle cx="13.2" cy="10.2" r="1.5" fill="currentColor"/></svg>`;

/* ---------- the land under the city: the baked basemap, restyled for the panel ----------
   The photo-like basemap is recoloured pixel by pixel into a quiet cartographic ground:
   water found by its colour and given the theme's water, the land kept as a faint texture
   (fields, towns, roads) so the place stays recognisable without competing with the data. */
const WATER_SRC = [46, 74, 85];
const LAND_STYLE = {
  light: { land: [238, 240, 244], keep: 0.26, lift: 10, water: [190, 207, 226] },
  dark: { land: [34, 40, 62], keep: 0.18, lift: 6, water: [10, 14, 28] },
};
async function loadBasemap(url, bbox, theme) {
  const { meta, img } = await basemapImage(url);
  const [w0, s0, e0, n0] = meta.bounds;
  const W = img.naturalWidth, H = img.naturalHeight;
  const X0 = mercX(w0), X1 = mercX(e0), Y0 = mercY(n0), Y1 = mercY(s0);   // Y0 = top
  // a generous window round the city (the panel may be wider or taller than the city)
  const cw = bbox[2] - bbox[0], ch = bbox[3] - bbox[1];
  const win = [bbox[0] - cw * 0.9, bbox[1] - ch * 1.1, bbox[2] + cw * 0.9, bbox[3] + ch * 1.1];
  const px = (x) => ((x - X0) / (X1 - X0)) * W, py = (y) => ((Y0 - y) / (Y0 - Y1)) * H;
  const sx = clamp(Math.floor(px(win[0])), 0, W), ex = clamp(Math.ceil(px(win[2])), 0, W);
  const sy = clamp(Math.floor(py(win[3])), 0, H), ey = clamp(Math.ceil(py(win[1])), 0, H);
  const sw = ex - sx, sh = ey - sy;
  if (sw < 2 || sh < 2) throw new Error("basemap outside the city");
  const scale = Math.min(1, 1800 / sw);
  const cv = document.createElement("canvas");
  cv.width = Math.round(sw * scale); cv.height = Math.round(sh * scale);
  const g = cv.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  g.drawImage(img, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
  const st = LAND_STYLE[theme];
  const im = g.getImageData(0, 0, cv.width, cv.height);
  const d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], gg = d[i + 1], b = d[i + 2];
    const dist = Math.hypot(r - WATER_SRC[0], gg - WATER_SRC[1], b - WATER_SRC[2]);
    const w = 1 - smooth(16, 46, dist);
    // land: the theme's ground with a little of the original texture (luminance-weighted)
    const lum = (0.3 * r + 0.59 * gg + 0.11 * b) / 255;
    const k = st.keep;
    const lr = st.land[0] * (1 - k) + r * k + st.lift * (lum - 0.55);
    const lg = st.land[1] * (1 - k) + gg * k + st.lift * (lum - 0.55);
    const lb = st.land[2] * (1 - k) + b * k + st.lift * (lum - 0.55);
    d[i] = lr + (st.water[0] - lr) * w;
    d[i + 1] = lg + (st.water[1] - lg) * w;
    d[i + 2] = lb + (st.water[2] - lb) * w;
  }
  g.putImageData(im, 0, 0);
  // the window's own mercator extent (after the pixel snap)
  const ext = [X0 + (sx / W) * (X1 - X0), Y0 - (ey / H) * (Y0 - Y1), X0 + (ex / W) * (X1 - X0), Y0 - (sy / H) * (Y0 - Y1)];
  return { canvas: cv, ext, attribution: meta.attribution || "" };
}

/* ===================================================================== */

export function createInset(container, opts = {}) {
  const uid = `ins${++UID}`;
  const dark = opts.theme === "dark";
  const rtl = (opts.lang || "ar") === "ar";
  let tab = opts.tab === "dist" ? "dist" : "map";
  let S = null;                         // the latest state (insetState())
  let hover = null, selected = null;
  let alive = true;

  /* ---------- geometry ---------- */
  const feats = (opts.fc?.features || []).map((f) => ({ id: f.properties?.id, rings: ringsOf(f.geometry) }));
  const landById = new Map((opts.land?.features || []).map((f) => [f.properties?.id, ringsOf(f.geometry)]));
  const D = feats.filter((f) => f.id && f.rings.length).map((f) => {
    const m = f.rings.map((r) => r.map(([lon, lat]) => [mercX(lon), mercY(lat)]));
    const land = (landById.get(f.id) || f.rings).map((r) => r.map(([lon, lat]) => [mercX(lon), mercY(lat)]));
    const xs = m.flat().map((p) => p[0]), ys = m.flat().map((p) => p[1]);
    return { id: f.id, m, land, anchor: anchorOf(m), bb: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  });
  const byId = new Map(D.map((d) => [d.id, d]));
  const BB = D.length ? [Math.min(...D.map((d) => d.bb[0])), Math.min(...D.map((d) => d.bb[1])), Math.max(...D.map((d) => d.bb[2])), Math.max(...D.map((d) => d.bb[3]))] : [0, 0, 1, 1];
  const BBll = [lonOf(BB[0]), latOf(BB[1]), lonOf(BB[2]), latOf(BB[3])];

  /* ---------- DOM ---------- */
  const root = el("div", { class: `inset ${dark ? "is-dark" : "is-light"} tab-${tab}`, dir: rtl ? "rtl" : "ltr" });
  // header: title + what is shown, and the two views
  const hTitle = el("span", { class: "inset-kicker", text: t("inset_title") });
  const hPeriod = el("span", { class: "inset-period num", dir: "ltr" });
  const hInd = el("div", { class: "inset-ind" });
  const segThumb = el("span", { class: "inset-seg-thumb", "aria-hidden": "true" });
  const segBtn = (key, icon) => el("button", {
    class: "inset-seg-btn", type: "button", role: "tab", "data-tab": key,
    onclick: () => setTab(key, true),
  }, el("span", { class: "inset-seg-ico", html: icon }), el("span", { text: t(`inset_tab_${key}`) }));
  const segMap = segBtn("map", ICON_MAP), segDist = segBtn("dist", ICON_DIST);
  const seg = el("div", { class: "inset-seg", role: "tablist", "aria-label": t("inset_tabs") }, segThumb, segMap, segDist);
  const head = el("div", { class: "inset-head" }, el("div", { class: "inset-row" }, el("div", { class: "inset-line" }, hTitle, hPeriod), seg), hInd);

  // map pane
  const base = el("canvas", { class: "inset-base", "aria-hidden": "true" });
  const svg = sv("svg", { class: "inset-svg" });
  const tagSel = el("div", { class: "inset-tag is-sel", hidden: true });
  const tagHov = el("div", { class: "inset-tag is-hov", hidden: true });
  const legend = el("div", { class: "inset-legend" });
  const compass = el("div", { class: "inset-compass", "aria-hidden": "true" });
  const mapPane = el("div", { class: "inset-pane inset-map", role: "tabpanel" }, base, svg, tagSel, tagHov, compass, legend);
  // distribution pane
  const dsvg = sv("svg", { class: "inset-dsvg" });
  const dTip = el("div", { class: "inset-tip", hidden: true });
  const dNote = el("div", { class: "inset-note" });
  const distPane = el("div", { class: "inset-pane inset-dist", role: "tabpanel" }, dsvg, dTip, dNote);
  root.append(mapPane, distPane, head);
  container.replaceChildren(root);

  /* ---------- SVG scaffolding (map) ---------- */
  const id = (s) => `${uid}-${s}`;
  const accent = dark ? "#c4ccff" : "#3346c0";
  const defs = sv("defs", {},
    sv("filter", { id: id("glow"), x: "-50%", y: "-50%", width: "200%", height: "200%" },
      sv("feGaussianBlur", { stdDeviation: "2.4", result: "b" }),
      sv("feMerge", {}, sv("feMergeNode", { in: "b" }), sv("feMergeNode", { in: "SourceGraphic" }))),
    sv("filter", { id: id("lift"), x: "-10%", y: "-10%", width: "120%", height: "120%" },
      // the shadow alone, and only outside the shapes (the fills above may be translucent)
      sv("feGaussianBlur", { in: "SourceAlpha", stdDeviation: dark ? "3.2" : "2.6", result: "b" }),
      sv("feOffset", { in: "b", dy: dark ? "2" : "1.5", result: "o" }),
      sv("feFlood", { "flood-color": dark ? "#02040c" : "#1a2440", "flood-opacity": dark ? "0.7" : "0.24", result: "f" }),
      sv("feComposite", { in: "f", in2: "o", operator: "in", result: "s" }),
      sv("feComposite", { in: "s", in2: "SourceAlpha", operator: "out" })),
    sv("pattern", { id: id("nodata"), width: "5", height: "5", patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" },
      sv("rect", { width: "5", height: "5", fill: dark ? "#2a3048" : "#e4e7ef" }),
      sv("line", { x1: "0", y1: "0", x2: "0", y2: "5", stroke: dark ? "#3c4566" : "#c9cfdd", "stroke-width": "1.6" })),
    sv("linearGradient", { id: id("fpFill"), gradientUnits: "userSpaceOnUse" },
      sv("stop", { offset: "0", "stop-color": accent, "stop-opacity": dark ? "0.36" : "0.26" }),
      sv("stop", { offset: "0.7", "stop-color": accent, "stop-opacity": dark ? "0.1" : "0.07" }),
      sv("stop", { offset: "1", "stop-color": accent, "stop-opacity": "0" })),
    sv("linearGradient", { id: id("fpEdge"), gradientUnits: "userSpaceOnUse" },
      sv("stop", { offset: "0", "stop-color": accent, "stop-opacity": "1" }),
      sv("stop", { offset: "0.75", "stop-color": accent, "stop-opacity": "0.35" }),
      sv("stop", { offset: "1", "stop-color": accent, "stop-opacity": "0" })),
    sv("radialGradient", { id: id("vig"), cx: "50%", cy: "55%", r: "75%" },
      sv("stop", { offset: "0.55", "stop-color": dark ? "#0a0d1c" : "#ffffff", "stop-opacity": "0" }),
      sv("stop", { offset: "1", "stop-color": dark ? "#0a0d1c" : "#ffffff", "stop-opacity": dark ? "0.7" : "0.6" })),
  );
  const gShadow = sv("g", { class: "in-shadow", filter: `url(#${id("lift")})` });   // the city lifted off the land
  const gFill = sv("g", { class: "in-fills" });
  const gEdge = sv("g", { class: "in-edges" });
  const vig = sv("rect", { class: "in-vig", x: "0", y: "0", width: "100%", height: "100%", fill: `url(#${id("vig")})` });
  const selHalo = sv("path", { class: "in-sel-halo" });
  const selLine = sv("path", { class: "in-sel-line", filter: `url(#${id("glow")})` });
  const hovLine = sv("path", { class: "in-hov-line" });
  // the camera footprint
  const fpFill = sv("path", { class: "in-fp-fill", fill: `url(#${id("fpFill")})` });
  const fpSides = sv("path", { class: "in-fp-sides", stroke: `url(#${id("fpEdge")})` });
  const fpNear = sv("path", { class: "in-fp-near", filter: `url(#${id("glow")})` });
  const fpSight = sv("path", { class: "in-fp-sight" });
  const fpCenter = sv("g", { class: "in-fp-center" }, sv("circle", { class: "pulse", r: "7" }), sv("circle", { class: "ring", r: "4.2" }), sv("circle", { class: "dot", r: "1.6" }));
  const fpEye = sv("g", { class: "in-fp-eye" },
    sv("path", { class: "cone", d: "M0 0 L-9 -22 A23 23 0 0 1 9 -22 Z" }),
    sv("circle", { class: "body", r: "4.6" }),
    sv("circle", { class: "lens", r: "1.7" }));
  const gFoot = sv("g", { class: "in-foot", opacity: "0" }, fpFill, fpSides, fpSight, fpNear, fpCenter, fpEye);
  svg.append(defs, gShadow, gFill, gEdge, vig, selHalo, selLine, hovLine, gFoot);
  const paths = new Map();   // id → { fill, edge, shadow, col, target }
  for (const d of D) {
    const p = {
      shadow: sv("path", {}), fill: sv("path", { class: "in-d", "data-id": d.id, "fill-rule": "evenodd" }),
      edge: sv("path", { class: "in-e", "fill-rule": "evenodd" }),
      col: null, from: null, to: null,
    };
    gShadow.append(p.shadow); gFill.append(p.fill); gEdge.append(p.edge);
    paths.set(d.id, p);
  }

  /* ---------- the fit: city bounds → pane pixels (north up) ---------- */
  const F = { k: 1, ox: 0, oy: 0, w: 0, h: 0 };
  const HEAD = 56;
  const P = ([x, y]) => [F.ox + (x - BB[0]) * F.k, F.oy + (BB[3] - y) * F.k];     // mercator → px
  const PL = ([lon, lat]) => P([mercX(lon), mercY(lat)]);                       // lon/lat → px
  const inv = ([px, py]) => [BB[0] + (px - F.ox) / F.k, BB[3] - (py - F.oy) / F.k];
  const invLL = (pt) => { const [x, y] = inv(pt); return [lonOf(x), latOf(y)]; };
  function ringD(ring) {
    let s = "", lx = 1e9, ly = 1e9;
    for (let i = 0; i < ring.length; i++) {
      const [x, y] = P(ring[i]);
      if (i && i < ring.length - 1 && Math.abs(x - lx) < 0.45 && Math.abs(y - ly) < 0.45) continue;
      s += `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
      lx = x; ly = y;
    }
    return `${s}Z`;
  }
  const ringsD = (rings) => rings.map(ringD).join("");

  function fit() {
    const w = mapPane.clientWidth, h = mapPane.clientHeight;
    if (!w || !h) return false;
    F.w = w; F.h = h;
    const top = HEAD + 4, bottom = 50, side = 14;
    const dx = BB[2] - BB[0], dy = BB[3] - BB[1];
    F.k = Math.min((w - 2 * side) / dx, (h - top - bottom) / dy);
    F.ox = (w - dx * F.k) / 2;
    F.oy = top + (h - top - bottom - dy * F.k) / 2;
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svg.setAttribute("width", w); svg.setAttribute("height", h);
    for (const d of D) {
      const p = paths.get(d.id);
      const ld = ringsD(d.land);
      p.fill.setAttribute("d", ld);
      p.edge.setAttribute("d", ld);
      p.shadow.setAttribute("d", ld);
      d.anchorPx = P(d.anchor);
    }
    drawBase();
    drawCompass();
    paintEmphasis();
    drawFoot(true);
    placeTags();
    return true;
  }

  /* ---------- the land (canvas) ---------- */
  let bm = null;
  function drawBase() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    base.width = Math.round(F.w * dpr); base.height = Math.round(F.h * dpr);
    base.style.width = `${F.w}px`; base.style.height = `${F.h}px`;
    const g = base.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = dark ? "#151a2c" : "#eef0f5";
    g.fillRect(0, 0, F.w, F.h);
    if (bm) {
      const [x0, y0] = P([bm.ext[0], bm.ext[3]]);
      const [x1, y1] = P([bm.ext[2], bm.ext[1]]);
      g.imageSmoothingQuality = "high";
      g.drawImage(bm.canvas, x0, y0, x1 - x0, y1 - y0);
    }
  }

  /* ---------- north arrow + scale bar ---------- */
  function drawCompass() {
    // metres per pixel at the city's middle latitude
    const lat = (BBll[1] + BBll[3]) / 2;
    const mpp = (EARTH_R * Math.cos(lat * RAD)) / F.k;
    const target = 40 * mpp;
    const steps = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000];
    const m = steps.reduce((b, s) => (Math.abs(s - target) < Math.abs(b - target) ? s : b), steps[0]);
    const px = Math.round(m / mpp);
    const lab = m >= 1000 ? `${m / 1000} ${t("inset_km")}` : `${m} ${t("inset_m")}`;
    compass.innerHTML = `
      <svg class="north" viewBox="0 0 22 30" width="14" height="19"><path d="M11 3 16 21 11 17.6 6 21Z" class="n-fill"/><path d="M11 3 6 21 11 17.6Z" class="n-half"/><text x="11" y="29.5" text-anchor="middle">${t("inset_north")}</text></svg>
      <div class="scale"><span class="bar" style="width:${px}px"></span><span class="lab num">${lab}</span></div>`;
  }

  /* ---------- colours: the choropleth ---------- */
  const NODATA = `url(#${id("nodata")})`;
  let colourTween = null;
  function setColours(duration) {
    const areas = new Map((S?.areas || []).map((a) => [a.id, a]));
    // a sweep from the west: the new reading washes across the city
    const span = BB[2] - BB[0] || 1;
    for (const d of D) {
      const p = paths.get(d.id);
      const a = areas.get(d.id);
      p.to = a?.color ? rgb(a.color) : null;
      p.from = p.col;
      p.delay = ((d.anchor[0] - BB[0]) / span) * 0.35;
    }
    colourTween?.cancel();
    const step = (k) => {
      for (const p of paths.values()) {
        const kk = ease(clamp((k - p.delay) / (1 - 0.35), 0, 1));
        if (!p.to) { p.col = null; p.fill.setAttribute("fill", NODATA); continue; }
        p.col = p.from ? mixC(p.from, p.to, kk) : p.to;
        p.fill.setAttribute("fill", css(p.col));
      }
    };
    colourTween = tween(duration, step);
    return colourTween.done;
  }

  /* selection + hover on the map: the chosen district lit, the rest recede */
  function paintEmphasis() {
    const has = Boolean(selected && byId.has(selected));
    root.classList.toggle("has-sel", has);
    for (const [pid, p] of paths) {
      p.fill.classList.toggle("is-sel", pid === selected);
      p.fill.classList.toggle("is-hov", pid === hover);
    }
    const sd = has ? ringsD(byId.get(selected).m) : "";
    selHalo.setAttribute("d", sd); selLine.setAttribute("d", sd);
    const hd = hover && hover !== selected && byId.has(hover) ? ringsD(byId.get(hover).m) : "";
    hovLine.setAttribute("d", hd);
    paintLegendMark();
  }

  /* ---------- the names on the map (selected + hovered) ---------- */
  const areaOf = (aid) => S?.areas.find((a) => a.id === aid) || null;
  function tagHTML(a, tag) {
    const v = a?.value;
    const unit = S?.ind?.unit || "";
    put(tag,
      el("span", { class: "dot", style: a?.color ? `background:${a.color}` : "" }),
      el("b", { text: a?.name || "" }),
      el("span", { class: "val" }, el("span", { class: "num", dir: "ltr", text: v === null || v === undefined ? "—" : S.fmt(v) }), unit && v !== null ? el("small", { text: ` ${unit}` }) : null));
  }
  function placeTag(tag, aid) {
    const d = byId.get(aid);
    if (!d || !F.w || !S) { tag.hidden = true; return; }
    tagHTML(areaOf(aid), tag);
    tag.hidden = false;
    const [x, y] = d.anchorPx;
    const w = tag.offsetWidth, hgt = tag.offsetHeight;
    const left = clamp(x - w / 2, 8, F.w - w - 8);
    const top = clamp(y - hgt - 12, HEAD + 2, F.h - hgt - 56);
    tag.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    tag.style.setProperty("--px", `${Math.round(clamp(x - left, 10, w - 10))}px`);
    tag.classList.toggle("is-below", top > y - hgt);
  }
  function placeTags() {
    const other = Boolean(hover && hover !== selected);
    if (selected && !other) placeTag(tagSel, selected); else tagSel.hidden = true;
    if (other) placeTag(tagHov, hover); else tagHov.hidden = true;
  }

  /* ---------- legend (map) ---------- */
  let legendBar = null, legendMark = null;
  function drawLegend() {
    if (!S) return;
    const cols = S.classColors || [];
    const bounds = S.bounds || [];
    const k = cols.length;
    legendBar = el("div", { class: "lg-bar" }, cols.map((c) => el("i", { style: `background:${c}` })));
    legendMark = el("span", { class: "lg-mark", hidden: true });
    const labs = el("div", { class: "lg-labs num" });
    // the key runs like the stage's own key: low → high in the reading direction
    const side = rtl ? "right" : "left";
    // the inner bounds at the joints under the bar; the two ends flank it
    bounds.forEach((b, i) => {
      if (i === 0 || i === bounds.length - 1) return;
      labs.append(el("span", { style: `${side}:${(i / Math.max(1, k)) * 100}%`, text: (S.fmtBreak || S.fmt)(b) }));   // class bounds as the stage's key writes them
    });
    const refMark = S.fixed && S.reference ? el("span", { class: "lg-ref", style: `${side}:${(1 / Math.max(1, k)) * 100}%`, title: S.reference.label }) : null;
    const end = (v, cls) => el("span", { class: `lg-end num ${cls}`, text: v === undefined ? "" : S.fmt(v) });
    put(legend,
      S.ind.unit ? el("span", { class: "lg-unit", text: S.ind.unit }) : null,
      el("div", { class: "lg-scale" },
        end(bounds[0], "lo"),
        el("div", { class: "lg-mid" }, el("div", { class: "lg-track" }, legendBar, legendMark, refMark), labs),
        end(bounds[bounds.length - 1], "hi")));
    paintLegendMark();
  }
  /* where the hovered (or selected) district sits on the key */
  function paintLegendMark() {
    if (!legendMark || !S) return;
    const a = areaOf(hover || selected);
    if (!a || a.value === null || a.value === undefined) { legendMark.hidden = true; return; }
    const b = S.bounds, k = S.classColors.length;
    let i = 0;
    while (i < b.length - 2 && a.value > b[i + 1]) i += 1;
    const span = b[i + 1] - b[i];
    const within = span > 0 ? clamp((a.value - b[i]) / span, 0, 1) : 0.5;
    legendMark.hidden = false;
    legendMark.style[rtl ? "right" : "left"] = `${((i + within) / Math.max(1, k)) * 100}%`;
    legendMark.style.setProperty("--c", a.color || "transparent");
  }

  /* ---------- the camera footprint ---------- */
  const fp = { target: null, cur: null, raf: 0, last: 0, pinned: null, pinUntil: 0 };
  const FPKEYS = ["c0", "c1", "c2", "c3", "center", "eye"];
  function fpFrom(view) {
    const c = view.corners || [];
    if (c.length !== 4 || !view.center) return null;
    return { c0: c[0], c1: c[1], c2: c[2], c3: c[3], center: view.center, eye: view.eye || view.center, heading: view.heading || 0 };
  }
  function shift(f, dLon, dLat) {
    const o = { heading: f.heading };
    for (const k of FPKEYS) o[k] = [f[k][0] + dLon, f[k][1] + dLat];
    return o;
  }
  function glide(now) {
    fp.raf = 0;
    if (!fp.target) return;
    const dt = fp.last ? Math.min(100, now - fp.last) : 16;
    fp.last = now;
    if (!fp.cur || REDUCED) fp.cur = fp.target;
    else {
      const a = 1 - Math.exp(-dt / 85);
      const o = { heading: fp.target.heading };
      let moving = false;
      for (const k of FPKEYS) {
        const c = fp.cur[k], tt = fp.target[k];
        o[k] = [lerp(c[0], tt[0], a), lerp(c[1], tt[1], a)];
        if (Math.abs(o[k][0] - tt[0]) > 1e-7 || Math.abs(o[k][1] - tt[1]) > 1e-7) moving = true;
      }
      fp.cur = o;
      if (moving) fp.raf = requestAnimationFrame(glide);
      else fp.last = 0;
    }
    drawFoot();
  }
  function kick() { if (!fp.raf) { fp.last = 0; fp.raf = requestAnimationFrame(glide); } }
  function drawFoot() {
    const f = fp.cur;
    if (!f || !F.w) return;
    const [a, b, c, d] = [f.c0, f.c1, f.c2, f.c3].map(PL);
    const cen = PL(f.center), eye = PL(f.eye);
    const near = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], far = [(c[0] + d[0]) / 2, (c[1] + d[1]) / 2];
    const n = (v) => v.toFixed(1);
    fpFill.setAttribute("d", `M${n(a[0])} ${n(a[1])}L${n(b[0])} ${n(b[1])}L${n(c[0])} ${n(c[1])}L${n(d[0])} ${n(d[1])}Z`);
    fpSides.setAttribute("d", `M${n(d[0])} ${n(d[1])}L${n(a[0])} ${n(a[1])}M${n(b[0])} ${n(b[1])}L${n(c[0])} ${n(c[1])}`);
    fpNear.setAttribute("d", `M${n(a[0])} ${n(a[1])}L${n(b[0])} ${n(b[1])}`);
    for (const gid of ["fpFill", "fpEdge"]) {
      const gr = defs.querySelector(`#${id(gid)}`);
      gr.setAttribute("x1", n(near[0])); gr.setAttribute("y1", n(near[1]));
      gr.setAttribute("x2", n(far[0])); gr.setAttribute("y2", n(far[1]));
    }
    // the eye: kept inside the pane (a far camera sits at the rim, still pointing the right way)
    const pad = 12;
    let ex = eye[0], ey = eye[1];
    const out = ex < pad || ey < HEAD + pad || ex > F.w - pad || ey > F.h - pad;
    if (out) {
      const vx = ex - cen[0], vy = ey - cen[1];
      let s = 1;
      if (vx) s = Math.min(s, vx > 0 ? (F.w - pad - cen[0]) / vx : (pad - cen[0]) / vx);
      if (vy) s = Math.min(s, vy > 0 ? (F.h - pad - cen[1]) / vy : (HEAD + pad - cen[1]) / vy);
      s = clamp(s, 0, 1);
      ex = cen[0] + vx * s; ey = cen[1] + vy * s;
    }
    const ang = Math.atan2(cen[0] - ex, -(cen[1] - ey)) * (180 / Math.PI);   // 0 = up
    const look = Number.isFinite(ang) && Math.hypot(cen[0] - ex, cen[1] - ey) > 2 ? ang : (f.heading * 180) / Math.PI;
    fpEye.setAttribute("transform", `translate(${n(ex)} ${n(ey)}) rotate(${look.toFixed(1)})`);
    fpEye.classList.toggle("is-far", out);
    fpCenter.setAttribute("transform", `translate(${n(cen[0])} ${n(cen[1])})`);
    fpSight.setAttribute("d", `M${n(ex)} ${n(ey)}L${n(cen[0])} ${n(cen[1])}`);
    gFoot.setAttribute("opacity", "1");
  }
  function setView(view) {
    if (!view || !alive) return;
    const f = fpFrom(view);
    if (!f) return;
    // a drag (or the glide right after one) owns the footprint until the camera catches up
    if (drag?.moved) return;
    if (fp.pinned) {
      const caught = Math.hypot(f.center[0] - fp.pinned[0], f.center[1] - fp.pinned[1]) < (BBll[2] - BBll[0]) * 0.004;
      if (!caught && performance.now() < fp.pinUntil) return;
      fp.pinned = null;
    }
    fp.target = f;
    if (!fp.cur) { fp.cur = f; drawFoot(); } else kick();
  }

  /* ---------- pointer on the map: hover, select, look, drag the view ---------- */
  function hitDistrict(px, py) {
    const [x, y] = inv([px, py]);
    for (const d of D) {
      if (x < d.bb[0] || x > d.bb[2] || y < d.bb[1] || y > d.bb[3]) continue;
      if (inRings(x, y, d.m)) return d.id;
    }
    return null;
  }
  function inFoot(px, py) {
    if (!fp.cur) return false;
    const poly = [fp.cur.c0, fp.cur.c1, fp.cur.c2, fp.cur.c3].map(PL);
    return inRing(px, py, poly);
  }
  const local = (e, host) => { const r = host.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  let drag = null, lookT = 0;
  function emitHover(nid) {
    if (nid === hover) return;
    setHover(nid);
    opts.onHover?.(nid);
  }
  svg.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const [x, y] = local(e, svg);
    drag = { x, y, moved: false, start: fp.cur || fp.target, pid: e.pointerId };
    try { svg.setPointerCapture(e.pointerId); } catch { /* a synthetic or vanished pointer */ }
  });
  svg.addEventListener("pointermove", (e) => {
    const [x, y] = local(e, svg);
    if (drag) {
      if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) > 4 && drag.start) {
        drag.moved = true;
        root.classList.add("is-dragging");
        emitHover(null);
      }
      if (drag.moved) {
        const [l0, b0] = invLL([drag.x, drag.y]);
        const [l1, b1] = invLL([x, y]);
        fp.cur = fp.target = shift(drag.start, l1 - l0, b1 - b0);
        drawFoot();
        const now = performance.now();
        if (now - lookT > 220) { lookT = now; opts.onLook?.(fp.cur.center); }
      }
      return;
    }
    const hid = hitDistrict(x, y);
    emitHover(hid);
    svg.style.cursor = hid ? "pointer" : inFoot(x, y) ? "grab" : "crosshair";
  });
  const endDrag = (e, cancel = false) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    root.classList.remove("is-dragging");
    try { svg.releasePointerCapture(d.pid); } catch { /* already released */ }
    if (cancel) return;
    const [x, y] = local(e, svg);
    if (d.moved) {
      fp.pinned = fp.cur.center; fp.pinUntil = performance.now() + 1600;
      opts.onLook?.(fp.cur.center);
      return;
    }
    const hid = hitDistrict(x, y);
    if (hid) opts.onSelect?.(hid === selected ? null : hid);
    else opts.onLook?.(invLL([x, y]));
  };
  svg.addEventListener("pointerup", (e) => endDrag(e));
  svg.addEventListener("pointercancel", (e) => endDrag(e, true));
  svg.addEventListener("pointerleave", () => { if (!drag) emitHover(null); });

  /* ===================== the distribution ===================== */
  const dDefs = sv("defs", {},
    sv("filter", { id: id("dglow"), x: "-100%", y: "-100%", width: "300%", height: "300%" },
      sv("feGaussianBlur", { stdDeviation: "2.6", result: "b" }),
      sv("feMerge", {}, sv("feMergeNode", { in: "b" }), sv("feMergeNode", { in: "SourceGraphic" }))));
  const dBands = sv("g", { class: "dd-bands" });
  const dAxis = sv("g", { class: "dd-axis" });
  const dLines = sv("g", { class: "dd-lines" });
  const dTrails = sv("g", { class: "dd-trails" });
  const dDots = sv("g", { class: "dd-dots" });
  const dLineLabs = sv("g", { class: "dd-linelabs" });
  const dLabels = sv("g", { class: "dd-labels" });
  dsvg.append(dDefs, dBands, dAxis, dLines, dTrails, dDots, dLineLabs, dLabels);
  const dots = new Map();   // id → { g, trail, ghost, dot, grad, cur:{x,y,px,r,col,o}, to }
  const DL = { w: 0, h: 0, x0: 0, x1: 0, yc: 0, lo: 0, hi: 1, top: 0, base: 0, log: false };
  const sc = (v) => (DL.log ? Math.log10(Math.max(v, 1e-9)) : v);
  const X = (v) => DL.x0 + ((sc(v) - sc(DL.lo)) / (sc(DL.hi) - sc(DL.lo) || 1)) * (DL.x1 - DL.x0);

  function distLayout() {
    const w = distPane.clientWidth, h = distPane.clientHeight;
    if (!w || !h || !S) return false;
    DL.w = w; DL.h = h;
    DL.x0 = 18; DL.x1 = w - 18;
    DL.top = HEAD + 22;               // room for the line labels
    DL.base = h - 46;                 // the axis (class strip), ticks + the note under it
    DL.yc = (DL.top + DL.base - 8) / 2;
    dsvg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    dsvg.setAttribute("width", w); dsvg.setAttribute("height", h);
    // the value domain: every value, then and now, the city and the reference
    const vals = [];
    for (const a of S.areas) { if (a.value !== null) vals.push(a.value); if (a.prev !== null && a.value !== null) vals.push(a.prev); }
    if (S.city !== null) vals.push(S.city);
    if (S.reference) vals.push(S.reference.value);
    let lo = vals.length ? Math.min(...vals) : 0, hi = vals.length ? Math.max(...vals) : 1;
    // a few districts far above the rest (green space per person: parks with few residents)
    // would crush everyone else into a corner: then the axis is logarithmic, and says so
    const now = S.areas.map((a) => a.value).filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
    const med = now.length ? now[Math.floor(now.length / 2)] : 0;
    DL.log = !S.fixed && lo > 0 && hi / lo > 20 && hi - med > 4 * (med - lo);
    if (DL.log) {
      const a = Math.log10(lo), b = Math.log10(hi), pad = (b - a) * 0.05;
      DL.lo = 10 ** (a - pad); DL.hi = 10 ** (b + pad);
      return true;
    }
    if (S.fixed) {   // the WHO scale: show the level above the highest value too
      const nextB = S.bounds.find((b) => b > hi);
      if (nextB !== undefined && nextB - hi < (hi - lo) * 0.6) hi = nextB;
    }
    const pad = (hi - lo || Math.abs(hi) || 1) * 0.06;
    DL.lo = lo - pad; DL.hi = hi + pad;
    if (DL.lo < 0 && lo >= 0) DL.lo = 0;    // never below zero for values that cannot be
    return true;
  }

  function drawDistFrame() {
    const cols = S.classColors || [], b = S.bounds || [];
    dBands.replaceChildren();
    // class bands (soft) + the class strip along the axis: the axis is the key
    for (let i = 0; i < cols.length; i++) {
      const v0 = Math.max(b[i] ?? DL.lo, DL.lo), v1 = Math.min(b[i + 1] ?? DL.hi, DL.hi);
      const lo = i === 0 ? DL.lo : v0, hi = i === cols.length - 1 ? DL.hi : v1;
      if (hi <= lo) continue;
      const x0 = X(lo), x1 = X(hi);
      dBands.append(
        sv("rect", { class: "band", x: x0.toFixed(1), y: DL.top - 6, width: Math.max(0, x1 - x0).toFixed(1), height: (DL.base - DL.top + 6).toFixed(1), fill: cols[i] }),
        sv("rect", { class: "strip", x: (x0 + (i ? 0.5 : 0)).toFixed(1), y: DL.base, width: Math.max(0, x1 - x0 - (i ? 0.5 : 0)).toFixed(1), height: 4, fill: cols[i] }));
    }
    // ticks
    dAxis.replaceChildren();
    const count = Math.max(3, Math.min(5, Math.floor((DL.x1 - DL.x0) / 70)));
    const ticks = (DL.log ? logTicks(DL.lo, DL.hi) : niceTicks(DL.lo, DL.hi, count)).filter((v) => v >= DL.lo && v <= DL.hi);
    for (const v of ticks) {
      const x = X(v);
      dAxis.append(
        sv("line", { class: "grid", x1: x.toFixed(1), x2: x.toFixed(1), y1: DL.top - 6, y2: DL.base }),
        sv("line", { class: "tick", x1: x.toFixed(1), x2: x.toFixed(1), y1: DL.base + 4, y2: DL.base + 8 }),
        Object.assign(sv("text", { class: "tick-lab num", x: x.toFixed(1), y: DL.base + 19, "text-anchor": "middle" }), { textContent: S.fmt(v) }));
    }
    // the axis title at its high end: the unit (and the log scale, when used)
    const unitTxt = [S.ind.unit, DL.log ? t("inset_log") : ""].filter(Boolean).join(" · ");
    // reference lines: the city, the health guideline
    dLines.replaceChildren();
    dLineLabs.replaceChildren();
    const lines = [];
    if (S.reference) lines.push({ v: S.reference.value, cls: "ref", lab: refLabel(), num: S.fmt(S.reference.value) });
    if (S.city !== null) lines.push({ v: S.city, cls: "city", lab: t("inset_city"), num: S.fmt(S.city) });
    // labels: at the top, nudged apart when they meet (then at the foot, then a row in)
    const rowY = [DL.top - 11, DL.base - 9, DL.top + 7, DL.base - 25];
    const placed = [];
    if (unitTxt) {
      const uw = textW(unitTxt, 9.5, 600) + 6;
      placed.push({ x: DL.x1 - uw / 2, tw: uw, row: 0 });
      dLineLabs.append(Object.assign(sv("text", { class: "unit", x: (DL.x1 + 2).toFixed(1), y: (DL.top - 10).toFixed(1), "text-anchor": "end", direction: "ltr" }), { textContent: unitTxt }));
    }
    for (const L of lines) {
      const x = X(L.v);
      const tw = textW(L.lab, 9.5, 700) + textW(L.num, 9.5, 700) + 14;
      const ax = clamp(x, DL.x0 - 6 + tw / 2, DL.x1 + 6 - tw / 2);
      let row = 0;
      while (row < 3 && placed.some((p) => p.row === row && Math.abs(p.x - ax) < (p.tw + tw) / 2 + 4)) row += 1;
      placed.push({ x: ax, tw, row });
      dLines.append(sv("line", { class: `ln ${L.cls}`, x1: x.toFixed(1), x2: x.toFixed(1), y1: (DL.top - 6).toFixed(1), y2: DL.base.toFixed(1) }));
      dLineLabs.append(lineLabel(ax, rowY[row], L));
    }
  }
  function refLabel() {
    const l = S.reference?.label || "";
    return l.length > 14 ? t("inset_ref_short") : l;
  }
  function lineLabel(x, y, L) {
    const g = sv("g", { class: `ln-lab ${L.cls}`, transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})` });
    const tw = textW(L.lab, 9.5, 700) + textW(L.num, 9.5, 700) + 14;
    g.append(sv("rect", { x: (-tw / 2).toFixed(1), y: "-8.5", width: tw.toFixed(1), height: "13", rx: "6.5" }));
    const tx = sv("text", { "text-anchor": "middle", y: "1.5", direction: rtl ? "rtl" : "ltr" });
    const a = sv("tspan", { class: "k" }); a.textContent = `${L.lab} `;
    const b = sv("tspan", { class: "v num", direction: "ltr", "unicode-bidi": "embed" }); b.textContent = L.num;
    tx.append(a, b);
    g.append(tx);
    return g;
  }

  /* beeswarm: each dot at its value, stacked off the centre line until nothing overlaps */
  function swarm(items, r) {
    const D2 = (2 * r + 1.2) ** 2;
    const placed = [];
    const room = Math.max(10, (DL.base - DL.top) / 2 - r - 2);
    let maxY = 0;
    for (const it of items) {
      const near = placed.filter((p) => Math.abs(p.x - it.x) < 2 * r + 1.2);
      const cands = [0];
      for (const p of near) { const dy = Math.sqrt(Math.max(0, D2 - (p.x - it.x) ** 2)); cands.push(p.y + dy, p.y - dy); }
      cands.sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
      let y = 0;
      for (const c of cands) if (near.every((p) => (p.x - it.x) ** 2 + (p.y - c) ** 2 >= D2 - 0.05)) { y = c; break; }
      it.y = y; maxY = Math.max(maxY, Math.abs(y));
      placed.push(it);
    }
    return { fits: maxY <= room, maxY, room };
  }

  function distTargets() {
    const list = S.areas.filter((a) => a.value !== null && a.value !== undefined)
      .map((a) => ({ id: a.id, x: X(a.value), px: a.prev !== null && a.prev !== undefined ? X(a.prev) : null, a }))
      .sort((p, q) => p.x - q.x || (p.id < q.id ? -1 : 1));
    let r = clamp(Math.sqrt(((DL.x1 - DL.x0) * (DL.base - DL.top)) / Math.max(1, list.length)) * 0.2, 3.6, 7);
    let res = swarm(list, r);
    while (!res.fits && r > 3.4) { r -= 0.4; res = swarm(list, r); }
    const squeeze = res.fits ? 1 : res.room / res.maxY;
    for (const it of list) { it.y = DL.yc + it.y * squeeze; it.r = r; }
    return list;
  }

  let dotTween = null;
  function updateDist(duration) {
    if (!distLayout()) return Promise.resolve();
    drawDistFrame();
    const list = distTargets();
    const seen = new Set();
    for (const it of list) {
      seen.add(it.id);
      let d = dots.get(it.id);
      if (!d) {
        const gid = id(`tr-${it.id}`);
        d = {
          grad: sv("linearGradient", { id: gid, gradientUnits: "userSpaceOnUse" },
            sv("stop", { offset: "0", "stop-opacity": "0" }), sv("stop", { offset: "1", "stop-opacity": dark ? "0.75" : "0.6" })),
          trail: sv("path", { class: "trail", fill: `url(#${gid})` }),
          ghost: sv("circle", { class: "ghost", r: "2.3" }),
          dot: sv("circle", { class: "dot", "data-id": it.id }),
          cur: null,
        };
        dDefs.append(d.grad);
        dTrails.append(d.trail, d.ghost);
        dDots.append(d.dot);
        dots.set(it.id, d);
      }
      d.a = it.a;
      d.from = d.cur ? { ...d.cur } : { x: it.x, y: it.y, px: it.px ?? it.x, r: 0, col: rgb(it.a.color) || [128, 128, 128], o: 0 };
      d.to = { x: it.x, y: it.y, px: it.px ?? it.x, r: it.r, col: rgb(it.a.color) || [128, 128, 128], o: 1 };
      d.hasPrev = it.px !== null;
    }
    for (const [did, d] of dots) {
      if (seen.has(did)) continue;
      d.from = d.cur ? { ...d.cur } : null;
      d.to = d.from ? { ...d.from, r: 0, o: 0 } : null;
    }
    dotTween?.cancel();
    const step = (k) => {
      const e = ease(k);
      for (const d of dots.values()) {
        if (!d.from || !d.to) continue;
        const c = {
          x: lerp(d.from.x, d.to.x, e), y: lerp(d.from.y, d.to.y, e), px: lerp(d.from.px, d.to.px, e),
          r: lerp(d.from.r, d.to.r, e), col: mixC(d.from.col, d.to.col, e), o: lerp(d.from.o, d.to.o, e),
        };
        d.cur = c;
        paintDot(d);
      }
    };
    dotTween = tween(duration, step);
    paintDistEmphasis();
    drawDistNote();
    return dotTween.done;
  }
  function paintDot(d) {
    const c = d.cur;
    const col = css(c.col);
    const emph = d.a?.id === selected ? 1.9 : d.a?.id === hover ? 1.4 : 0;
    d.dot.setAttribute("cx", c.x.toFixed(2)); d.dot.setAttribute("cy", c.y.toFixed(2));
    d.dot.setAttribute("r", Math.max(0, c.r + emph).toFixed(2));
    d.dot.style.setProperty("--c", col);
    d.dot.style.opacity = c.o;
    // the comet tail: from where the district stood in the previous period
    const dx = c.x - c.px;
    if (d.hasPrev && Math.abs(dx) > 1.5 && c.o > 0.01) {
      const w = Math.max(1.2, c.r * 0.78);
      const dir = Math.sign(dx);
      const tipX = c.x - dir * c.r * 0.2;
      d.trail.setAttribute("d", `M${c.px.toFixed(1)} ${(c.y - 0.6).toFixed(1)}L${tipX.toFixed(1)} ${(c.y - w).toFixed(1)}L${tipX.toFixed(1)} ${(c.y + w).toFixed(1)}L${c.px.toFixed(1)} ${(c.y + 0.6).toFixed(1)}Z`);
      d.grad.setAttribute("x1", c.px.toFixed(1)); d.grad.setAttribute("x2", c.x.toFixed(1));
      d.grad.setAttribute("y1", c.y.toFixed(1)); d.grad.setAttribute("y2", c.y.toFixed(1));
      for (const s of d.grad.children) s.setAttribute("stop-color", col);
      d.ghost.setAttribute("cx", c.px.toFixed(1)); d.ghost.setAttribute("cy", c.y.toFixed(1));
      d.trail.style.opacity = c.o;
      d.ghost.style.opacity = Math.abs(dx) > c.r + 3 ? c.o : 0;   // only where it stands clear of the dot
    } else {
      d.trail.setAttribute("d", ""); d.ghost.style.opacity = 0;
    }
  }
  function paintDistEmphasis() {
    root.classList.toggle("has-sel", Boolean(selected && byId.has(selected)));
    for (const [did, d] of dots) {
      d.dot.classList.toggle("is-sel", did === selected);
      d.dot.classList.toggle("is-hov", did === hover);
      d.trail.classList.toggle("is-on", did === selected || did === hover);
      if (d.cur) paintDot(d);
    }
    // keep the chosen dots on top
    for (const did of [selected, hover]) { const d = dots.get(did); if (d) { dDots.append(d.dot); } }
    drawDistLabels();
  }
  /* the selected district's name over its dot; hover gets the full tip */
  function drawDistLabels() {
    dLabels.replaceChildren();
    const d = dots.get(selected);
    if (d?.to && d.a && selected !== hover) {
      const x = d.to.x, y = d.to.y - d.to.r - 9;
      const name = d.a.name;
      const tw = textW(name, 10, 700) + 14;
      const cx = clamp(x, DL.x0 + tw / 2 - 8, DL.x1 - tw / 2 + 8);
      const g = sv("g", { class: "sel-lab", transform: `translate(${cx.toFixed(1)} ${Math.max(HEAD + 8, y).toFixed(1)})` });
      g.append(sv("rect", { x: (-tw / 2).toFixed(1), y: "-8", width: tw.toFixed(1), height: "14", rx: "7" }));
      const tx = sv("text", { "text-anchor": "middle", y: "2.6", direction: rtl ? "rtl" : "ltr" });
      tx.textContent = name;
      g.append(tx);
      dLabels.append(g);
    }
    drawDistTip();
  }
  function changeOf(a) {
    if (a?.prev === null || a?.prev === undefined || a?.value === null || !S.prevPeriod) return null;
    return a.value - a.prev;
  }
  function drawDistTip() {
    const d = dots.get(hover);
    if (!d?.to || !d.a || tab !== "dist") { dTip.hidden = true; return; }
    const a = d.a, ch = changeOf(a);
    const unit = S.ind.unit || "";
    put(dTip,
      el("div", { class: "tp-name" }, el("span", { class: "dot", style: `background:${a.color}` }), el("b", { text: a.name })),
      el("div", { class: "tp-val" }, el("span", { class: "num", dir: "ltr", text: S.fmt(a.value) }), unit ? el("small", { text: ` ${unit}` }) : null,
        a.rank ? el("span", { class: "tp-rank" }, " · ", t("map_rank_of", { r: a.rank, n: S.n })) : null),
      ch !== null ? el("div", { class: `tp-ch ${ch > 0 ? "up" : ch < 0 ? "down" : ""}` },
        el("span", { class: "num", dir: "ltr", text: `${ch > 0 ? "▲ +" : ch < 0 ? "▼ −" : "= "}${S.fmt(Math.abs(ch))}` }),
        el("span", { text: ` ${t("inset_since", { p: S.prevPeriod })}` })) : null,
      ch !== null && S.compareNote?.(a.id) ? el("div", { class: "tp-note", text: S.compareNote(a.id) }) : null);
    dTip.hidden = false;
    const w = dTip.offsetWidth, hh = dTip.offsetHeight;
    const x = d.to.x, y = d.to.y;
    const left = clamp(x - w / 2, 6, DL.w - w - 6);
    let top = y - d.to.r - hh - 10;
    if (top < HEAD + 2) top = y + d.to.r + 10;
    dTip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }
  /* the movement in one line */
  function drawDistNote() {
    let up = 0, down = 0;
    for (const a of S.areas) { const c = changeOf(a); if (c === null) continue; if (c > 0) up += 1; else if (c < 0) down += 1; }
    const parts = [];
    if (S.prevPeriod && up + down) {
      parts.push(el("span", { class: "nt-move" },
        el("i", { class: "nt-comet", "aria-hidden": "true" }),
        t("inset_moves_lead", { p: S.prevPeriod }), " ",
        el("b", { class: "up" }, "▲ ", el("span", { class: "num", text: String(up) })), " ",
        el("b", { class: "down" }, "▼ ", el("span", { class: "num", text: String(down) }))));
      const why = S.compareNote?.(null);
      if (why) parts.push(el("span", { class: "nt-why", text: why }));
    }
    put(dNote, parts);
  }

  /* pointer on the distribution */
  function nearestDot(x, y) {
    let best = null, bd = 14 * 14;
    for (const [did, d] of dots) {
      if (!d.to || d.to.o < 0.5) continue;
      const dd = (d.to.x - x) ** 2 + (d.to.y - y) ** 2;
      if (dd < bd) { bd = dd; best = did; }
    }
    return best;
  }
  dsvg.addEventListener("pointermove", (e) => {
    const [x, y] = local(e, dsvg);
    const nid = nearestDot(x, y);
    emitHover(nid);
    dsvg.style.cursor = nid ? "pointer" : "default";
  });
  dsvg.addEventListener("pointerleave", () => emitHover(null));
  dsvg.addEventListener("click", (e) => {
    const [x, y] = local(e, dsvg);
    const nid = nearestDot(x, y);
    if (nid) opts.onSelect?.(nid === selected ? null : nid);
  });

  /* ---------- header + tabs ---------- */
  function drawHead() {
    if (!S) return;
    hPeriod.textContent = S.period ?? "";
    hInd.textContent = S.ind?.name || "";
    hInd.title = S.ind?.name || "";
  }
  function paintSeg() {
    for (const b of [segMap, segDist]) {
      const on = b.dataset.tab === tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    }
    const on = tab === "map" ? segMap : segDist;
    segThumb.style.width = `${on.offsetWidth}px`;
    segThumb.style.transform = `translateX(${on.offsetLeft}px)`;
  }
  function setTab(next, user = false) {
    if (next !== "map" && next !== "dist") return;
    const changed = next !== tab;
    tab = next;
    root.classList.toggle("tab-map", tab === "map");
    root.classList.toggle("tab-dist", tab === "dist");
    mapPane.setAttribute("aria-hidden", tab === "map" ? "false" : "true");
    distPane.setAttribute("aria-hidden", tab === "dist" ? "false" : "true");
    paintSeg();
    if (changed && tab === "dist" && S) updateDist(0);
    if (changed) { tagHov.hidden = true; dTip.hidden = true; placeTags(); drawDistTip(); }
    if (changed && user) opts.onTab?.(tab);
  }

  /* ---------- public ---------- */
  function setHover(nid) {
    nid = nid || null;
    if (nid === hover) return;
    hover = nid;
    paintEmphasis();
    placeTags();
    paintDistEmphasis();
  }
  function setSelected(nid) {
    nid = nid || null;
    if (nid === selected) return;
    selected = nid;
    paintEmphasis();
    placeTags();
    paintDistEmphasis();
  }
  function update(state, { duration = 900 } = {}) {
    if (!alive || !state) return Promise.resolve();
    S = state;
    hover = state.hover ?? hover;
    selected = state.selected ?? null;
    drawHead();
    if (!F.w) fit();
    drawLegend();
    const a = setColours(duration);
    paintEmphasis();
    placeTags();
    const b = updateDist(tab === "dist" ? duration : 0);
    return Promise.all([a, b]).then(() => {});
  }
  function relayout() {
    if (!alive) return;
    fit();
    drawLegend();
    if (S) updateDist(0);
    paintSeg();
  }

  const ro = new ResizeObserver(() => relayout());
  ro.observe(root);

  // load the land, then draw
  const ready = (opts.basemap
    ? loadBasemap(opts.basemap, BB, dark ? "dark" : "light").then((b) => { bm = b; }).catch((err) => console.warn("overview basemap:", err))
    : Promise.resolve()
  ).then(() => {
    if (!alive) return;
    setTab(tab);
    relayout();
    requestAnimationFrame(() => root.classList.add("is-ready"));
  });

  return {
    ready,
    update,
    setView,
    setHover,
    setSelected,
    refit: relayout,
    resize: relayout,
    destroy() {
      alive = false;
      ro.disconnect();
      colourTween?.cancel(); dotTween?.cancel();
      cancelAnimationFrame(fp.raf);
      root.remove();
    },
  };
}
