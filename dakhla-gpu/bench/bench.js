// Dakhla Geo Bench: the page around the engine. Layers on the left, the map in
// the middle, one operation at a time on the right.

import { initGL, gpuName, fitCanvas } from "../shared/gl.js";
import { loadCity } from "../shared/city.js";
import { Engine } from "./engine.js";

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const num = v => Math.round(v).toLocaleString("en");

let G, city, engine;
const view = { cx: 4500, cy: 5400, scale: 0.08 };       // scale: CSS pixels per metre
const ui = { op: "select", active: null, drawing: false };
let frameAsked = false;

const WHAT = {
  select: "Keep some of a layer's features as a new layer.",
  buffer: "Draw the area within a distance of a layer.",
  clip: "Cut a layer to the shape of another.",
  merge: "Combine two layers into one. Areas dissolve together.",
};
const CMP = {
  enum: [["is", "is"], ["not", "is not"]],
  num: [["ge", "at least"], ["le", "at most"], ["eq", "exactly"]],
  text: [["has", "contains"]],
};

async function main() {
  const cv = $("view");
  G = initGL(cv, { depth: false });
  if (!G) return fail("This page needs WebGL2", "Your browser or device does not offer it. A current Chrome, Edge, Firefox or Safari does.");
  if (!G.ext.colorFloat) return fail("This graphics card cannot hold the distance grids", "The operations need floating-point render targets, which this device does not offer in WebGL.");
  try {
    city = await loadCity("../data/dakhla.json");
  } catch (e) {
    return fail("The map data did not load", e.message + " If you opened the file directly, serve the folder over HTTP instead.");
  }
  // cell size: 4 m unless ?cell= asks otherwise and the card can hold it
  let cell = [2, 4, 8, 16].includes(+new URLSearchParams(location.search).get("cell")) ? +new URLSearchParams(location.search).get("cell") : 4;
  while (Math.ceil(city.height / cell) > G.maxTex) cell *= 2;
  try {
    engine = new Engine(G, city, cell);
  } catch (e) {
    console.error(e);
    return fail("The graphics card refused the set-up", String(e.message).split("\n")[0]);
  }
  ui.active = engine.layers[0].id;
  $("status").hidden = true;
  fitTown();
  wire();
  fillAbout();
  drawRack();
  fillForm();
  new ResizeObserver(ask).observe(cv);
  ask();
  window.__bench = { engine, ui, view, runOp, ask };
}

function fail(title, text) {
  $("status").innerHTML = `<strong>${title}</strong>${text}`;
  $("status").hidden = false;
}

// ---- map ---------------------------------------------------------------------------

function ask() { if (!frameAsked) { frameAsked = true; requestAnimationFrame(frame); } }
function frame() {
  frameAsked = false;
  const cv = $("view");
  fitCanvas(cv);
  const dpr = cv.width / cv.clientWidth;
  engine.draw({ cx: view.cx, cy: view.cy, scale: view.scale * dpr, w: cv.width, h: cv.height, dpr });
  const nice = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find(v => v * view.scale > 60) || 5000;
  $("scale").firstElementChild.style.width = Math.round(nice * view.scale) + "px";
  $("scale").lastElementChild.textContent = nice >= 1000 ? nice / 1000 + " km" : nice + " m";
}
function toWorld(px, py) {
  const cv = $("view");
  return [view.cx + (px - cv.clientWidth / 2) / view.scale, view.cy - (py - cv.clientHeight / 2) / view.scale];
}
function zoomBy(f, px, py) {
  const cv = $("view");
  if (px == null) { px = cv.clientWidth / 2; py = cv.clientHeight / 2; }
  const [wx, wy] = toWorld(px, py);
  view.scale = Math.min(6, Math.max(0.02, view.scale * f));
  view.cx = wx - (px - cv.clientWidth / 2) / view.scale;
  view.cy = wy + (py - cv.clientHeight / 2) / view.scale;
  ask();
}
function fitTown() {
  // the built-up part of the window
  const cv = $("view"), w = cv.clientWidth || 800, h = cv.clientHeight || 600;
  view.cx = 4550; view.cy = 5450;
  view.scale = Math.min(w / 6800, h / 8200);
  ask();
}

// ---- layers ---------------------------------------------------------------------------

const fmtArea = m2 => m2 >= 10000 ? `${(m2 / 10000).toLocaleString("en", { maximumFractionDigits: m2 >= 1e6 ? 0 : 1 })} ha` : `${num(m2)} m²`;
const fmtLen = m => m >= 1000 ? `${(m / 1000).toLocaleString("en", { maximumFractionDigits: 1 })} km` : `${num(m)} m`;

function summary(layer) {
  const s = layer.stats, bits = [];
  for (const g of s.groups) {
    const what = g.count === 1 ? g.base.one : g.base.label.toLowerCase() === "roads" ? "road links" : g.base.label.toLowerCase();
    let t = `${num(g.count)} ${what}`;
    if (g.base.unit === "area") t += Number.isNaN(g.measure) ? "" : `, ${fmtArea(g.measure)}${g.cut ? " inside" : ""}`;
    if (g.base.unit === "length") t += Number.isNaN(g.measure) ? "" : `, ${fmtLen(g.measure)}${g.cut ? " inside" : ""}`;
    bits.push(t);
  }
  if (s.hasArea) bits.push(`area of ${fmtArea(s.area)}`);
  return bits.join(" · ") || "empty";
}
const isEmpty = layer => !layer.stats.groups.some(g => g.count > 0) && !(layer.stats.hasArea && layer.stats.area > 0);
const byId = id => engine.layers.find(l => l.id === +id);

function drawRack() {
  const ol = $("layers");
  ol.innerHTML = "";
  for (const layer of [...engine.layers].reverse()) {
    const li = document.createElement("li");
    li.className = "layer" + (layer.id === ui.active ? " active" : "");
    li.style.setProperty("--chip", layer.color);
    li.innerHTML =
      `<button class="eye" type="button" aria-pressed="${layer.visible}" aria-label="Show ${esc(layer.name)}" title="Show or hide"></button>` +
      `<button class="pick" type="button" title="${esc(layer.name)}"><span class="name">${esc(layer.name)}</span><span class="sum">${esc(summary(layer))}</span></button>` +
      `<span class="tools"><button type="button" data-act="save" aria-label="Save ${esc(layer.name)} as GeoJSON" title="Save as GeoJSON">↓</button>` +
      (layer.base ? "" : `<button type="button" data-act="remove" aria-label="Remove ${esc(layer.name)}" title="Remove">×</button>`) + `</span>`;
    li.querySelector(".eye").addEventListener("click", () => { layer.visible = !layer.visible; drawRack(); ask(); });
    li.querySelector(".pick").addEventListener("click", () => { ui.active = layer.id; drawRack(); fillForm(); });
    li.querySelector('[data-act="save"]').addEventListener("click", () => save(layer));
    const rm = li.querySelector('[data-act="remove"]');
    if (rm) rm.addEventListener("click", () => {
      engine.removeLayer(layer);
      if (ui.active === layer.id) ui.active = engine.layers[engine.layers.length - 1].id;
      drawRack(); fillForm(); ask();
    });
    ol.append(li);
  }
}

function save(layer) {
  const text = JSON.stringify(engine.toGeoJSON(layer));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/geo+json" }));
  a.download = "dakhla-" + layer.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) + ".geojson";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  $("result").textContent = `Saved “${layer.name}” as GeoJSON, ${(text.length / 1024).toLocaleString("en", { maximumFractionDigits: 0 })} kB.`;
}

// ---- the form ---------------------------------------------------------------------------

const single = l => l.parts.length === 1 && l.parts[0].kind === "vec";
const hasInside = l => l.parts.some(p => p.kind === "area" || p.base.geom === "polygon");

function options(sel, layers, keep) {
  const prev = keep != null ? keep : sel.value;
  sel.innerHTML = [...layers].reverse().map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join("");
  if ([...sel.options].some(o => o.value === String(prev))) sel.value = prev;
  sel.disabled = !sel.options.length;
}

function fillForm() {
  const all = engine.layers, active = byId(ui.active);
  options($("sel-layer"), all.filter(single), active && single(active) ? active.id : null);
  options($("sel-near"), all);
  options($("buf-layer"), all, active ? active.id : null);
  options($("clip-layer"), all, active ? active.id : null);
  options($("clip-mask"), all.filter(hasInside));
  options($("merge-a"), all, active ? active.id : null);
  options($("merge-b"), all);
  // sensible second choices: something other than the first
  const differ = (a, b) => { if ($(a).value === $(b).value && $(b).options.length > 1) $(b).value = [...$(b).options].find(o => o.value !== $(a).value).value; };
  differ("sel-layer", "sel-near"); differ("clip-layer", "clip-mask"); differ("merge-a", "merge-b");
  fillFields();
  showOp();
}

function fillFields() {
  const layer = byId($("sel-layer").value);
  if (!layer) return;
  const base = layer.parts[0].base, prev = $("sel-field").value;
  $("sel-field").innerHTML = base.fields.map(f => `<option value="${f.key}">${esc(f.label)}</option>`).join("");
  if (base.fields.some(f => f.key === prev)) $("sel-field").value = prev;
  fillValue();
}

function fillValue() {
  const layer = byId($("sel-layer").value);
  if (!layer) return;
  const part = layer.parts[0], field = part.base.fields.find(f => f.key === $("sel-field").value);
  $("sel-cmp").innerHTML = CMP[field.type].map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
  const slot = $("sel-value-slot");
  if (field.type === "enum") {
    // only offer values that occur in this layer, commonest first
    const counts = new Map();
    for (let f = 0; f < part.base.n; f++) if (part.sel[f]) { const v = field.get(f); counts.set(v, (counts.get(v) || 0) + 1); }
    const vals = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    slot.innerHTML = `<select class="inset" id="sel-value" aria-label="Value">${vals.map(([v, c]) => `<option value="${esc(v)}">${esc(v)} (${num(c)})</option>`).join("")}</select>`;
  } else if (field.type === "num") {
    const vals = [];
    for (let f = 0; f < part.base.n; f++) if (part.sel[f]) vals.push(field.get(f));
    vals.sort((a, b) => a - b);
    const mid = vals.length ? vals[Math.floor(vals.length * 0.75)] : 0;
    slot.innerHTML = `<input class="inset" id="sel-value" type="number" step="any" value="${mid}" aria-label="Value">`;
  } else {
    slot.innerHTML = `<input class="inset" id="sel-value" type="text" placeholder="part of the name" aria-label="Value">`;
  }
}

function showOp() {
  for (const k of document.querySelectorAll(".presets .key")) k.setAttribute("aria-checked", String(k.dataset.op === ui.op));
  for (const el of document.querySelectorAll(".op")) el.hidden = el.dataset.for !== ui.op;
  const how = $("sel-how").value;
  for (const el of document.querySelectorAll(".op [data-how]")) el.hidden = el.dataset.how !== how;
  $("what").textContent = WHAT[ui.op];
  $("run").textContent = ui.op === "select" && how === "box" ? "Draw the box" : ui.op[0].toUpperCase() + ui.op.slice(1);
  $("run").disabled = ui.op === "clip" && !$("clip-mask").value;
}

// ---- running ---------------------------------------------------------------------------

function runOp(spec) {
  const { layer, ms, steps } = engine.run(() => {
    if (spec.op === "buffer") return engine.buffer(spec.layer, spec.d, `${spec.layer.name} + ${spec.d} m`);
    if (spec.op === "clip") return engine.clip(spec.layer, spec.mask, `${spec.layer.name} cut to ${spec.mask.name}`);
    if (spec.op === "merge") return engine.merge(spec.a, spec.b, `${spec.a.name} and ${spec.b.name}`);
    if (spec.how === "near") return engine.selectNear(spec.layer, spec.other, spec.d, `${spec.layer.name} ${spec.d ? `within ${spec.d} m of` : "touching"} ${spec.other.name}`);
    if (spec.how === "box") return engine.selectBox(spec.layer, ...spec.box, `${spec.layer.name} in a box`);
    return engine.selectWhere(spec.layer, spec.keep, `${spec.layer.name}: ${spec.words}`);
  });
  setMs(ms);
  $("steps").textContent = steps.join(", ") + ".";
  if (isEmpty(layer)) {
    engine.removeLayer(layer);
    $("result").textContent = "Nothing matched, so no layer was made.";
  } else {
    ui.active = layer.id;
    $("result").textContent = `Made “${layer.name}”: ${summary(layer)}.`;
  }
  drawRack();
  fillForm();
  ask();
  return layer;
}
function setMs(ms) { $("ms").firstElementChild.textContent = ms >= 9999 ? "9999.9" : ms.toFixed(1); }

function submit() {
  if (ui.op === "buffer") return runOp({ op: "buffer", layer: byId($("buf-layer").value), d: +$("buf-dist").value });
  if (ui.op === "clip") {
    const layer = byId($("clip-layer").value), mask = byId($("clip-mask").value);
    if (layer === mask) return void ($("result").textContent = "Choose two different layers: a layer cut to itself is itself.");
    return runOp({ op: "clip", layer, mask });
  }
  if (ui.op === "merge") {
    const a = byId($("merge-a").value), b = byId($("merge-b").value);
    if (a === b) return void ($("result").textContent = "Choose two different layers to combine.");
    return runOp({ op: "merge", a, b });
  }
  const layer = byId($("sel-layer").value), how = $("sel-how").value;
  if (how === "near") {
    const other = byId($("sel-near").value);
    return runOp({ op: "select", how, layer, other, d: +$("sel-dist").value });
  }
  if (how === "box") return startBox();
  const field = layer.parts[0].base.fields.find(f => f.key === $("sel-field").value);
  const cmp = $("sel-cmp").value, raw = $("sel-value").value;
  if (field.type === "num" && (raw === "" || Number.isNaN(+raw))) return void ($("result").textContent = "Type a number to compare with.");
  if (field.type === "text" && !raw.trim()) return void ($("result").textContent = "Type part of a name to look for.");
  const want = field.type === "num" ? +raw : raw.trim().toLowerCase();
  const test = {
    is: v => v === raw, not: v => v !== raw,
    ge: v => v >= want, le: v => v <= want, eq: v => v === want,
    has: v => String(v).toLowerCase().includes(want),
  }[cmp];
  const cmpWords = Object.fromEntries(Object.values(CMP).flat())[cmp];
  runOp({ op: "select", how, layer, keep: (base, f) => test(field.get(f)),
          words: `${field.label.toLowerCase().replace(/, .*$/, "")} ${cmpWords} ${field.type === "text" ? `“${raw.trim()}”` : raw}` });
}

function startBox() {
  ui.drawing = true;
  document.querySelector(".map").classList.add("drawing");
  $("draw-hint").hidden = false;
  $("view").focus();
}
function endBox() {
  ui.drawing = false;
  document.querySelector(".map").classList.remove("drawing");
  $("draw-hint").hidden = true;
  $("box").hidden = true;
}

// ---- wiring ---------------------------------------------------------------------------

function wire() {
  const cv = $("view"), pts = new Map();
  let drag = null;
  cv.addEventListener("pointerdown", e => {
    cv.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    drag = { x: e.offsetX, y: e.offsetY, box: ui.drawing, pinch: null };
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      drag.pinch = Math.hypot(a.x - b.x, a.y - b.y);
      drag.box = false;
    }
  });
  cv.addEventListener("pointermove", e => {
    if (!pts.has(e.pointerId) || !drag) return;
    const prev = pts.get(e.pointerId);
    pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (pts.size === 2 && drag.pinch) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      zoomBy(d / Math.max(drag.pinch, 1), (a.x + b.x) / 2, (a.y + b.y) / 2);
      drag.pinch = d;
    } else if (drag.box) {
      const box = $("box");
      box.hidden = false;
      box.style.left = Math.min(drag.x, e.offsetX) + "px";
      box.style.top = Math.min(drag.y, e.offsetY) + "px";
      box.style.width = Math.abs(e.offsetX - drag.x) + "px";
      box.style.height = Math.abs(e.offsetY - drag.y) + "px";
    } else {
      view.cx -= (e.offsetX - prev.x) / view.scale;
      view.cy += (e.offsetY - prev.y) / view.scale;
      ask();
    }
  });
  const up = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (drag && drag.box && e.type === "pointerup") {
      const [x0, y0] = toWorld(drag.x, drag.y), [x1, y1] = toWorld(e.offsetX, e.offsetY);
      endBox();
      if (Math.abs(x1 - x0) > 1 && Math.abs(y1 - y0) > 1) {
        runOp({ op: "select", how: "box", layer: byId($("sel-layer").value),
                box: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)] });
      }
    }
    if (!pts.size) drag = null;
  };
  cv.addEventListener("pointerup", up);
  cv.addEventListener("pointercancel", up);
  cv.addEventListener("wheel", e => { e.preventDefault(); zoomBy(Math.exp(-e.deltaY * 0.0014), e.offsetX, e.offsetY); }, { passive: false });
  cv.addEventListener("keydown", e => {
    const step = 60 / view.scale;
    const act = { ArrowUp: () => { view.cy += step; }, ArrowDown: () => { view.cy -= step; }, ArrowLeft: () => { view.cx -= step; }, ArrowRight: () => { view.cx += step; },
                  "+": () => zoomBy(1.3), "=": () => zoomBy(1.3), "-": () => zoomBy(1 / 1.3) }[e.key];
    if (act) { e.preventDefault(); act(); ask(); }
  });
  addEventListener("keydown", e => { if (e.key === "Escape" && ui.drawing) endBox(); });

  $("zoom-in").addEventListener("click", () => zoomBy(1.4));
  $("zoom-out").addEventListener("click", () => zoomBy(1 / 1.4));
  $("fit").addEventListener("click", fitTown);

  for (const k of document.querySelectorAll(".presets .key")) {
    k.addEventListener("click", () => { ui.op = k.dataset.op; if (ui.drawing) endBox(); showOp(); });
  }
  $("sel-how").addEventListener("change", showOp);
  $("sel-layer").addEventListener("change", fillFields);
  $("sel-field").addEventListener("change", fillValue);
  $("clip-mask").addEventListener("change", showOp);
  const lever = (id) => {
    const show = () => { $(id + "-out").firstElementChild.textContent = $(id).value; };
    $(id).addEventListener("input", show);
    show();
  };
  lever("sel-dist"); lever("buf-dist");
  $("form").addEventListener("submit", e => { e.preventDefault(); submit(); });

  $("about-open").addEventListener("click", () => $("about").showModal());
  $("about-close").addEventListener("click", () => $("about").close());
  $("about").addEventListener("click", e => { if (e.target === $("about")) $("about").close(); });

  const soft = /swiftshader|llvmpipe|software|basic render/i.test(G.renderer);
  $("lamp-soft").classList.toggle("on", soft);
  $("lamp-soft").title = "The browser is drawing in software, so operations are slow.";
}

function fillAbout() {
  const s = city.meta.stats, e = engine;
  const grid = `${e.cell} m cells, ${num(e.W)} by ${num(e.H)}`;
  $("grid-note").textContent = `Grid of ${grid}, on ${gpuName(G.renderer)}.` + (e.canSum ? "" : " This card cannot add up areas and lengths of cut layers.");
  $("about-grid").textContent = `One grid covers the town: ${grid}. Vector layers stay vectors; areas made by Buffer, Clip and Merge live on the grid.`;
  $("about-data").innerHTML = `Buildings, roads and places: <a href="https://overturemaps.org">Overture Maps</a> release ${esc(city.meta.overture_release)}, which includes © OpenStreetMap contributors and Microsoft ML Buildings (ODbL). ` +
    `${num(s.buildings)} footprints, ${s.road_km} km of road, ${num(s.intersections)} intersections, ${s.pois} places, in a window of 8 by 13 km.`;
}

main();
