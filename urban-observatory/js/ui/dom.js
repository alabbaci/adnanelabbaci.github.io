/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Small DOM helpers + shared UI components.
   Sections: h/fill/esc · theme · status colours · chips & code tags · numbers & bidi
   (num, fmtRange, fmtFrac) · page head · KPI · empty state · overflow menu · modal · toast · icons.
   Class names and usage: css/DESIGN.md. */

import { t, fmtNum } from "../core/i18n.js";

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "string") el.setAttribute("style", v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
  }
  return el;
}

/* replace an element's children, skipping null/false like h() does
   (native replaceChildren would render them as the text "null") */
export function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false)
    .map((c) => (typeof c === "string" ? document.createTextNode(c) : c)));
  return el;
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- theme (<html data-theme>, no runtime) ----------
   index.html applies the saved/system theme before first paint; these keep it in sync. */
const THEME_KEY = "uo_theme";

export function getTheme() {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* private mode: session-only */ }
}

/* ---------- status colors ---------- */

export const STATUS_COLOR = {
  operational: "var(--st-operational)",
  ready: "var(--st-ready)",
  indexed: "var(--st-indexed)",
};

export const QUALITY_COLOR = {
  validated: "var(--st-validated)",
  estimated: "var(--st-estimated)",
  pending: "var(--st-pending)",
  missing: "var(--st-missing)",
};

export const REQUEST_COLOR = {
  not_started: "var(--ink-faint)",
  requested: "var(--gold)",
  received: "var(--sky)",
  validated: "var(--sage)",
  approved: "var(--teal)",
};

/* ---------- chips & code tags ----------
   chip(label, color)               → status chip: coloured dot + label on --surface-2
   chip(label, color, {dot:false})  → tag chip: hairline outline (colour is ignored on the desk)
   countChip(n)                     → a plain tabular number */
export function chip(label, color, { solid = false, dot = true } = {}) {
  return h("span", { class: `chip ${dot ? "status" : "tag"}${solid ? " solid" : ""}`, style: `--chip-c:${color}` },
    dot ? h("span", { class: "dot" }) : null,
    label);
}

export function statusChip(status, short = false) {
  return chip(t(`st_${status}${short ? "_short" : ""}`), STATUS_COLOR[status] || "var(--peri)");
}

export function qualityChip(quality) {
  return chip(t(`q_${quality}`), QUALITY_COLOR[quality] || "var(--peri)");
}

export function countChip(n) {
  return h("span", { class: "chip count" }, typeof n === "number" ? fmtNum(n) : String(n));
}

/* code tag, LTR-isolated; status (operational|ready|indexed|validated|estimated|pending|missing) adds the dot */
export function codeTag(code, status) {
  return h("span", { class: "code-tag", "data-status": status || null, title: status ? t(`st_${status}`) : null }, code);
}

/* ---------- numbers & bidi ----------
   Every number, range and fraction is one LTR run, also inside Arabic text. */

/* <span class="num-val"><bdi class="num">1,234.5</bdi><span class="unit">m²</span></span>
   value: number (formatted with fmtNum(digits)) or a preformatted string; "%" stays glued to the figure */
export function num(value, unit, { digits, cls } = {}) {
  const v = typeof value === "number" ? fmtNum(value, digits) : (value ?? "—");
  const glued = unit === "%" || unit === "٪";
  return h("span", { class: `num-val${cls ? " " + cls : ""}` },
    h("bdi", { class: "num", dir: "ltr" }, String(v), glued ? h("span", { class: "unit pct" }, "%") : null),
    unit && !glued ? h("span", { class: "unit" }, unit) : null);
}

/* year range → <bdi class="num range" dir="ltr">2021–2025</bdi> (nowrap); a single year if a === b or b is missing */
export function fmtRange(a, b) {
  return h("bdi", { class: "num range", dir: "ltr" }, rangeText(a, b, false));
}

/* the same as plain text, wrapped in LTR isolates (U+2066…U+2069) for strings/attributes */
export function rangeText(a, b, isolate = true) {
  const s = b === null || b === undefined || String(a) === String(b) ? String(a ?? "") : `${a}–${b}`;
  return isolate ? `⁦${s}⁩` : s;
}

/* fraction / ratio → <bdi class="num frac" dir="ltr">5/10</bdi>. In prose prefer t("of_n", {a, b}). */
export function fmtFrac(a, b) {
  return h("bdi", { class: "num frac", dir: "ltr" }, fracText(a, b, false));
}

export function fracText(a, b, isolate = true) {
  const f = (x) => (typeof x === "number" ? fmtNum(x) : String(x ?? "—"));
  const s = `${f(a)}/${f(b)}`;
  return isolate ? `⁦${s}⁩` : s;
}

/* unit span after a figure; "%" is glued to it */
function unitEl(u) {
  if (!u) return null;
  return u === "%" || u === "٪" ? h("span", { class: "unit pct" }, "%") : h("span", { class: "unit" }, u);
}

/* ---------- page head ----------
   pageHead({ eyebrow, title, sub, facts, actions })
     eyebrow: string | Node | [ "Section", {label, href}, … ] (joined with a separator)
     facts:   [{ value, label, unit? }] (2–4) → the fact rail; numbers are formatted with fmtNum
     actions: Node | Node[] (primary last in reading order) */
export function pageHead({ eyebrow, title, sub, facts, actions, titleTag = "h1", cls } = {}) {
  const acts = [actions].flat(Infinity).filter(Boolean);
  return h("header", { class: `page-head${cls ? " " + cls : ""}` },
    h("div", { class: "ph-main" },
      eyebrow ? eyebrowEl(eyebrow) : null,
      h(titleTag, { class: "ph-title" }, title),
      sub ? h("p", { class: "ph-sub" }, sub) : null),
    acts.length ? h("div", { class: "ph-actions" }, acts) : null,
    facts && facts.length ? factRail(facts) : null);
}

function eyebrowEl(eyebrow) {
  const parts = Array.isArray(eyebrow) ? eyebrow.filter(Boolean) : [eyebrow];
  const out = [];
  parts.forEach((p, i) => {
    if (i) out.push(h("span", { class: "sep", "aria-hidden": "true" }, "·"));
    out.push(p && typeof p === "object" && !(p instanceof Node) ? (p.href ? h("a", { href: p.href }, p.label) : h("span", {}, p.label)) : p);
  });
  return h("div", { class: "eyebrow" }, out);
}

/* the fact rail on its own (also usable outside a page head) */
export function factRail(facts) {
  return h("dl", { class: "fact-rail" },
    facts.filter(Boolean).map((f) => h("div", { class: "fr-item" },
      h("dt", { class: "fr-val num" }, typeof f.value === "number" ? fmtNum(f.value) : f.value,
        unitEl(f.unit)),
      h("dd", { class: "fr-label" }, f.label))));
}

/* ---------- KPI ----------
   kpi({ label, value, unit, foot }) → .kpi tile; kpiStrip([...]) → tiles on hairlines */
export function kpi({ label, value, unit, foot, digits } = {}) {
  return h("div", { class: "kpi" },
    h("div", { class: "kpi-label" }, label),
    h("div", { class: "kpi-value num" }, typeof value === "number" ? fmtNum(value, digits) : value,
      unitEl(unit)),
    foot ? h("div", { class: "kpi-foot" }, foot) : null);
}

export function kpiStrip(items) {
  return h("div", { class: "kpi-strip" }, items.filter(Boolean).map((it) => (it instanceof Node ? it : kpi(it))));
}

/* ---------- empty state ----------
   emptyState({ icon: "table", title, sub, action: Node, drop: false }) */
export function emptyState({ icon: ic = "info", title, sub, action, drop = false } = {}) {
  return h("div", { class: `empty${drop ? " drop" : ""}` },
    h("div", { class: "empty-ico" }, icon(ic)),
    title ? h("div", { class: "empty-title" }, title) : null,
    sub ? h("p", { class: "empty-sub" }, sub) : null,
    action || null);
}

/* ---------- overflow menu ----------
   menu(items, { label, trigger, align }) → the trigger button (insert it anywhere).
   items: [{ label, icon?, onSelect?, href?, external?, danger?, disabled? } | "-" (separator) | { heading }]
   Opens a .menu float (fixed, on <body>) under the trigger; keyboard: Enter/Space/ArrowDown open,
   arrows/Home/End move, Escape closes and returns focus, Tab / outside click / scroll / route change close.
   Destructive actions belong here (danger: true), never as a visible red button. */
export function menu(items, { label = t("more_actions"), trigger, align = "end" } = {}) {
  const btn = trigger instanceof Node ? trigger
    : h("button", { class: "icon-btn", type: "button", title: label, "aria-label": label }, icon("more"));
  btn.setAttribute("aria-haspopup", "menu");
  btn.setAttribute("aria-expanded", "false");
  let float = null;

  const itemsOf = () => [...float.querySelectorAll(".menu-item:not([aria-disabled='true'])")];
  const onDoc = (e) => { if (float && !float.contains(e.target) && !btn.contains(e.target)) close(false); };
  const onWin = (e) => { if (float && !(e?.type === "scroll" && float.contains(e.target))) close(false); };
  const onKey = (e) => {
    if (!float) return;
    const its = itemsOf();
    const i = its.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === "ArrowDown") { e.preventDefault(); its[(i + 1) % its.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); its[(i - 1 + its.length) % its.length]?.focus(); }
    else if (e.key === "Home") { e.preventDefault(); its[0]?.focus(); }
    else if (e.key === "End") { e.preventDefault(); its[its.length - 1]?.focus(); }
    else if (e.key === "Tab") close(false);
  };

  function close(refocus) {
    if (!float) return;
    float.remove(); float = null;
    btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onDoc, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", onWin);
    window.removeEventListener("scroll", onWin, true);
    window.removeEventListener("hashchange", onWin);
    if (refocus) btn.focus();
  }

  function renderItem(it) {
    if (it === "-" || it.sep) return h("div", { class: "menu-sep", role: "separator" });
    if (it.heading) return h("div", { class: "menu-label" }, it.heading);
    const tag = it.href ? "a" : "button";
    return h(tag, {
      class: `menu-item${it.danger ? " danger" : ""}`, role: "menuitem", tabindex: "-1",
      type: tag === "button" ? "button" : null,
      href: it.href || null, target: it.external ? "_blank" : null, rel: it.external ? "noopener" : null,
      "aria-disabled": it.disabled ? "true" : null,
      onclick: (e) => { if (it.disabled) { e.preventDefault(); return; } close(!it.href); it.onSelect?.(e); },
    }, it.icon ? icon(it.icon) : null, h("span", {}, it.label), it.external ? icon("external", { cls: "menu-ext" }) : null);
  }

  function place() {
    const r = btn.getBoundingClientRect();
    const m = float.getBoundingClientRect();
    const endIsRight = document.documentElement.dir !== "rtl";
    const alignRight = align === "end" ? endIsRight : !endIsRight;
    let left = alignRight ? r.right - m.width : r.left;
    left = Math.max(8, Math.min(left, innerWidth - m.width - 8));
    let top = r.bottom + 6;
    if (top + m.height > innerHeight - 8 && r.top - m.height - 6 > 8) top = r.top - m.height - 6;
    float.style.left = `${Math.round(left)}px`;
    float.style.top = `${Math.round(top)}px`;
  }

  function open() {
    if (float) return;
    float = h("div", { class: "menu", role: "menu", "aria-label": label }, items.filter(Boolean).map(renderItem));
    document.body.appendChild(float);
    place();
    btn.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onDoc, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onWin);
    window.addEventListener("scroll", onWin, true);
    window.addEventListener("hashchange", onWin);
    itemsOf()[0]?.focus({ preventScroll: true });
  }

  btn.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); float ? close(false) : open(); });
  btn.addEventListener("keydown", (e) => { if (e.key === "ArrowDown" && !float) { e.preventDefault(); open(); } });
  btn.closeMenu = () => close(false);
  return btn;
}

/* ---------- modal ----------
   openModal({ eyebrow?, title, desc?, body, footer, wide, onClose }) → { close, modal } */
let modalSeq = 0;
export function openModal({ title, body, footer, wide = false, onClose, eyebrow, desc }) {
  const veil = h("div", { class: "modal-veil" });
  const close = () => { veil.remove(); document.removeEventListener("keydown", onKey); onClose?.(); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  veil.addEventListener("click", (e) => { if (e.target === veil) close(); });

  const tid = `modal-title-${++modalSeq}`;
  const modal = h("div", { class: `modal${wide ? " wide" : ""}`, role: "dialog", "aria-modal": "true", "aria-labelledby": tid },
    h("div", { class: "modal-head" },
      h("div", { class: "modal-head-main" },
        eyebrow ? h("div", { class: "modal-eyebrow" }, eyebrow) : null,
        h("div", { class: "modal-title", id: tid }, title),
        desc ? h("p", { class: "modal-desc" }, desc) : null),
      h("button", { class: "icon-btn", type: "button", "aria-label": t("close"), title: t("close"), onclick: close }, icon("close"))),
    h("div", { class: "modal-body" }, body),
    footer ? h("div", { class: "modal-foot" }, footer) : null,
  );
  veil.appendChild(modal);
  document.body.appendChild(veil);
  return { close, modal };
}

export function confirmModal(message, { danger = true } = {}) {
  return new Promise((resolve) => {
    const { close } = openModal({
      title: t("confirm"),
      body: h("p", { style: "font-size:14.5px; line-height:1.7" }, message),
      footer: [
        h("button", { class: "btn ghost", onclick: () => { close(); resolve(false); } }, t("cancel")),
        h("button", { class: `btn ${danger ? "danger" : "primary"}`, onclick: () => { close(); resolve(true); } }, t("confirm")),
      ],
      onClose: () => resolve(false),
    });
  });
}

/* ---------- toast ---------- */

let toastZone = null;
export function toast(message, kind = "ok") {
  if (!toastZone) {
    toastZone = h("div", { class: "toast-zone" });
    document.body.appendChild(toastZone);
  }
  const el = h("div", { class: `toast ${kind}` }, message);
  toastZone.appendChild(el);
  setTimeout(() => {
    el.style.transition = "opacity 300ms";
    el.style.opacity = "0";
    setTimeout(() => el.remove(), 320);
  }, 2400);
}

/* ---------- icons ----------
   icon(name, { size, label, cls }) → <svg class="ico"> in currentColor (24-grid, 1.8 stroke).
   Directional icons (arrow-*, chevron-start/end, assign) mirror in RTL via .flip-rtl.
   ICONS[name] gives the same as an HTML string (the four nav icons + sun/moon keep their legacy markup). */
const PATHS = {
  /* navigation / places */
  overview: `<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.4"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>`,
  catalog: `<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/>`,
  cities: `<path d="M3 21h18"/><path d="M5 21V8l5-4v17"/><path d="M14 21V11l5-3v13"/><path d="M7.5 9.5v.01M7.5 13v.01M7.5 16.5v.01M16.5 13.5v.01M16.5 17v.01"/>`,
  compare: `<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/><path d="M19 20V8"/>`,
  map: `<path d="M9 4.5 3.5 6.5v13L9 17.5l6 2 5.5-2v-13L15 6.5z"/><path d="M9 4.5v13M15 6.5v13"/>`,
  layers: `<path d="M12 3.5 20.5 8 12 12.5 3.5 8z"/><path d="M3.5 12.2 12 16.7l8.5-4.5"/><path d="M3.5 16.2 12 20.7l8.5-4.5"/>`,
  report: `<path d="M6.5 3.5H14l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20V4a.5.5 0 0 1 .5-.5z"/><path d="M13.5 3.5V8H18"/><path d="M9 12.5h6M9 16h6"/>`,
  chart: `<path d="M4 4v16h16"/><path d="m7.5 14.5 3.5-4 3 2.5 5-6"/>`,
  table: `<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10"/>`,
  database: `<ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6"/><path d="M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>`,
  sliders: `<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>`,
  agency: `<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><circle cx="17" cy="9.5" r="2.5"/><path d="M15.8 14.2c2.4.1 4.1 1.8 4.7 4.8"/>`,
  calendar: `<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8.5 3v4M15.5 3v4"/>`,
  /* actions */
  download: `<path d="M12 4v11"/><path d="m7 10.5 5 5 5-5"/><path d="M5 20h14"/>`,
  upload: `<path d="M12 16V5"/><path d="m7 9.5 5-5 5 5"/><path d="M5 20h14"/>`,
  more: `<circle cx="5.5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.7" fill="currentColor" stroke="none"/>`,
  trash: `<path d="M4.5 7h15"/><path d="M9.5 7V4.8h5V7"/><path d="m6.5 7 .9 12.2a1.5 1.5 0 0 0 1.5 1.3h6.2a1.5 1.5 0 0 0 1.5-1.3L17.5 7"/><path d="M10 11v6M14 11v6"/>`,
  edit: `<path d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>`,
  play: `<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>`,
  assign: `<circle cx="5" cy="12" r="2.3"/><circle cx="19" cy="5.5" r="2"/><circle cx="19" cy="12" r="2"/><circle cx="19" cy="18.5" r="2"/><path d="M7.3 12H17M7.1 11 17.1 6.4M7.1 13l10 4.6"/>`,
  external: `<path d="M14 4h6v6"/><path d="m20 4-9 9"/><path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>`,
  reset: `<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4.5v4h4"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  close: `<path d="M6 6l12 12M18 6 6 18"/>`,
  check: `<path d="m5 12.5 4.5 4.5L19 7.5"/>`,
  search: `<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>`,
  filter: `<path d="M4 5h16l-6 7.5V19l-4-1.5v-5z"/>`,
  /* signs */
  info: `<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><path d="M12 7.6v.01" stroke-width="2.4"/>`,
  alert: `<path d="M12 4 21 20H3z"/><path d="M12 10v4.5"/><path d="M12 17.3v.01" stroke-width="2.4"/>`,
  /* direction (mirror in RTL) */
  "arrow-start": `<path d="M19 12H5"/><path d="m11 6-6 6 6 6"/>`,
  "arrow-end": `<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>`,
  "chevron-start": `<path d="m15 6-6 6 6 6"/>`,
  "chevron-end": `<path d="m9 6 6 6-6 6"/>`,
  "chevron-down": `<path d="m6 9 6 6 6-6"/>`,
};
const FLIP = new Set(["arrow-start", "arrow-end", "chevron-start", "chevron-end", "assign"]);
const SVG_ATTRS = `viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"`;

export function iconSVG(name, cls = "ico") {
  return `<svg class="${cls}${FLIP.has(name) ? " flip-rtl" : ""}" ${SVG_ATTRS}>${PATHS[name] || ""}</svg>`;
}

export function icon(name, { size, label, cls } = {}) {
  const tpl = document.createElement("template");
  tpl.innerHTML = iconSVG(name, cls ? `ico ${cls}` : "ico");
  const svg = tpl.content.firstElementChild;
  if (size) { svg.style.width = `${size}px`; svg.style.height = `${size}px`; }
  if (label) { svg.removeAttribute("aria-hidden"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", label); }
  return svg;
}

export const ICONS = {
  overview: `<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.4"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/></svg>`,
  catalog: `<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg>`,
  cities: `<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 21h18"/><path d="M5 21V8l5-4v17"/><path d="M14 21V11l5-3v13"/><path d="M7.5 9.5v.01M7.5 13v.01M7.5 16.5v.01M16.5 13.5v.01M16.5 17v.01"/></svg>`,
  compare: `<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/><path d="M19 20V8"/></svg>`,
  sun: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>`,
  moon: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>`,
};
for (const k of Object.keys(PATHS)) if (!(k in ICONS)) ICONS[k] = iconSVG(k);
