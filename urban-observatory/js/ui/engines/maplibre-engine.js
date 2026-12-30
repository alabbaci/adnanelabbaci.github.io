/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Real-map engine — MapLibre GL (globe → city) for the district view.

   Same contract as the model engine (see model-engine.js). Fixes the "flash" and the
   "layers on layers" look of the first version:
   - one opaque extrusion layer (no translucency → no see-through shells / sorting),
   - the basemap's own 3D buildings are switched off while districts are extruded,
   - district outlines are drawn *below* the extrusions (beforeId), no extra floor fill,
   - feature-state reads always have a fallback (no zero-height first frame),
   - antialiasing on,
   - flat (mercator) projection throughout: no automatic globe→flat switch mid-zoom,
   - motion is ONE global value per frame (global-state "k"); each district's start and
     end values are set once per transition as feature-state, so no frame can mix
     old and new data. */

import { Map as MapLibre, AttributionControl } from "../../../vendor/maplibre-gl/maplibre-gl.mjs";
import { basemapStyle } from "../basemap.js";
import { rampStops } from "../ramps.js";

const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const MAX_HEIGHT = 2600;   // metres for h = 1
const BASE_HEIGHT = 40;    // every district keeps a low plinth so flat indicators still read as a model

const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

function rings(geom) {
  return geom.type === "Polygon" ? [geom.coordinates[0]] : geom.coordinates.map((p) => p[0]);
}
function bbox(geom) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const ring of rings(geom)) for (const [x, y] of ring) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  return [[x0, y0], [x1, y1]];
}

export function createMapLibreEngine(container, opts) {
  const { fc, geo, theme = "light", onHover, onClick, onUserInteract } = opts;
  const dark = theme === "dark";
  const intro = opts.intro !== false && !REDUCED;
  const S = { current: {}, raf: 0, orbitRaf: 0, orbitOn: false, hover: null, selected: null, ready: false, ramp: null, padding: { left: 0, right: 0, top: 0, bottom: 0, ...(opts.padding || {}) } };
  const bounds = {};
  for (const f of fc.features) bounds[f.properties.id] = bbox(f.geometry);
  const ids = fc.features.map((f) => f.properties.id);

  const home = () => ({ center: geo.center, zoom: geo.zoom, pitch: 58, bearing: -22, padding: S.padding });
  const start = intro ? { center: [geo.center[0] - 2.4, geo.center[1] - 1.2], zoom: 6.2, pitch: 0, bearing: 0 } : home();

  const style = basemapStyle(theme);
  style.projection = { type: "mercator" };
  style.state = { k: { default: 1 } };   // transition progress 0→1, driven per frame

  const map = new MapLibre({
    container,
    style,
    ...start,
    maxPitch: 75,
    attributionControl: false,
    fadeDuration: 0,
    canvasContextAttributes: { antialias: true },
  });
  map.addControl(new AttributionControl({ compact: true }), "bottom-left");

  let resolveReady;
  const ready = new Promise((r) => { resolveReady = r; });
  let resolveIntro;
  const introDone = new Promise((r) => { resolveIntro = r; });

  map.on("load", () => {
    // the districts are the 3D story — the basemap's buildings would only compete with them
    if (map.getLayer("buildings-3d")) map.setLayoutProperty("buildings-3d", "visibility", "none");
    map.addSource("districts", { type: "geojson", data: fc, promoteId: "id" });
    map.addLayer({
      id: "district-edge", type: "line", source: "districts",
      paint: {
        "line-color": dark ? "#9aa8ff" : "#3346c0",
        "line-width": 1,
        "line-opacity": 0.55,
      },
    });
    map.addLayer({
      id: "district-3d", type: "fill-extrusion", source: "districts",
      paint: {
        "fill-extrusion-color": dark ? "#3b4362" : "#e3e6ee",
        // h = h0 + (h1 − h0)·k : start/end per district (feature-state), k global (one value per frame)
        "fill-extrusion-height": ["+", BASE_HEIGHT, ["*", MAX_HEIGHT,
          ["+", ["*", ["coalesce", ["feature-state", "h0"], 0], ["-", 1, ["global-state", "k"]]],
                ["*", ["coalesce", ["feature-state", "h1"], 0], ["global-state", "k"]]]]],
        "fill-extrusion-base": 0,
        "fill-extrusion-opacity": 1,
        "fill-extrusion-vertical-gradient": true,
      },
    });
    for (const id of ids) map.setFeatureState({ source: "districts", id }, { t0: 0, t1: 0, h0: 0, h1: 0 });
    S.ready = true;
    resolveReady();
    if (intro) {
      setTimeout(() => {
        map.flyTo({ ...home(), duration: 4600, curve: 1.3, essential: true });
        map.once("moveend", resolveIntro);
      }, 350);
    } else resolveIntro();
  });

  /* interaction */
  map.on("mousemove", "district-3d", (e) => {
    const f = e.features?.[0];
    if (!f) return;
    map.getCanvas().style.cursor = "pointer";
    onHover?.(f.properties.id, e.point);
  });
  map.on("mouseleave", "district-3d", () => {
    map.getCanvas().style.cursor = "";
    onHover?.(null, null);
  });
  map.on("click", (e) => {
    const f = map.queryRenderedFeatures(e.point, { layers: ["district-3d"] })[0];
    onClick?.(f ? f.properties.id : null);
  });
  for (const ev of ["mousedown", "touchstart", "wheel"]) map.on(ev, () => onUserInteract?.());

  /* what the map shows, for the overview beside the stage (same shape as the twin's) */
  function footprint() {
    const c = map.getCanvas();
    const w = c.clientWidth, hh = c.clientHeight;
    const corners = [[0, hh], [w, hh], [w, 0], [0, 0]].map(([x, y]) => { const ll = map.unproject([x, y]); return [ll.lng, ll.lat]; });
    const ctr = map.getCenter();
    return { corners, center: [ctr.lng, ctr.lat], eye: [ctr.lng, ctr.lat], heading: (map.getBearing() * Math.PI) / 180, distance: null };
  }
  let viewT = 0;
  map.on("move", () => {
    if (!opts.onView) return;
    const now = performance.now();
    if (now - viewT < 90) return;
    viewT = now;
    opts.onView(footprint());
  });
  map.on("moveend", () => opts.onView?.(footprint()));

  function applyPaint() {
    if (!S.ready || !S.ramp) return;
    const stops = rampStops(S.ramp);
    const k = ["global-state", "k"];
    const tNow = ["+", ["*", ["coalesce", ["feature-state", "t0"], 0], ["-", 1, k]], ["*", ["coalesce", ["feature-state", "t1"], 0], k]];
    const tExpr = ["min", 1, ["+", tNow, ["case", ["boolean", ["feature-state", "hover"], false], 0.14, 0]]];
    map.setPaintProperty("district-3d", "fill-extrusion-color", ["case",
      ["boolean", ["feature-state", "na"], false], dark ? "#3a4260" : "#cfd4e0",
      ["boolean", ["feature-state", "dim"], false], dark ? "#2a3048" : "#dfe2ea",
      ["interpolate", ["linear"], tExpr, ...stops]]);
  }

  /* one transition = set every district's start (= what is on screen now) and end once,
     then drive the single global k from 0 to 1 */
  function setTargets(tg, { ramp, duration = 900 } = {}) {
    return ready.then(() => new Promise((resolve) => {
      if (ramp) { S.ramp = ramp; applyPaint(); }
      cancelAnimationFrame(S.raf);
      map.setGlobalStateProperty("k", 0);
      const kWas = S.k ?? 1;   // an interrupted transition starts from what is on screen
      const next = {};
      for (const id of ids) {
        const prev = S.current[id] || { t0: 0, h0: 0, t1: 0, h1: 0 };
        const from = { t: prev.t0 + (prev.t1 - prev.t0) * kWas, h: prev.h0 + (prev.h1 - prev.h0) * kWas };
        const to = tg[id] || { t: 0, h: 0, na: true };
        map.setFeatureState({ source: "districts", id }, { t0: from.t, h0: from.h, t1: to.t, h1: to.h, na: Boolean(to.na), dim: Boolean(to.dim) });
        next[id] = { t0: from.t, h0: from.h, t1: to.t, h1: to.h };
      }
      S.current = next;
      S.k = 0;
      const dur = REDUCED ? 0 : duration;
      const t0 = performance.now();
      const step = (now) => {
        const k = dur ? Math.min(1, (now - t0) / dur) : 1;
        S.k = ease(k);
        map.setGlobalStateProperty("k", S.k);
        if (k < 1) S.raf = requestAnimationFrame(step);
        else resolve();
      };
      S.raf = requestAnimationFrame(step);
    }));
  }

  function setHover(id) {
    if (!S.ready) return;
    if (S.hover) map.setFeatureState({ source: "districts", id: S.hover }, { hover: false });
    S.hover = id;
    if (id) map.setFeatureState({ source: "districts", id }, { hover: true });
  }

  function focus(id) {
    if (!S.ready) return Promise.resolve();
    stopOrbit();
    if (id && bounds[id]) {
      map.fitBounds(bounds[id], {
        padding: { top: S.padding.top + 80, bottom: S.padding.bottom + 80, left: S.padding.left + 80, right: S.padding.right + 80 },
        pitch: 60, bearing: map.getBearing(), duration: REDUCED ? 0 : 1500, maxZoom: 12.8,
      });
    } else map.flyTo({ ...home(), duration: REDUCED ? 0 : 1600, essential: true });
    return new Promise((r) => map.once("moveend", r));
  }

  function startOrbit() {
    if (REDUCED || !S.ready) return;
    cancelAnimationFrame(S.orbitRaf);
    let last = performance.now();
    const spin = (now) => {
      map.setBearing(map.getBearing() + (now - last) * 0.0035);
      last = now;
      S.orbitRaf = requestAnimationFrame(spin);
    };
    S.orbitRaf = requestAnimationFrame(spin);
  }
  function stopOrbit() { cancelAnimationFrame(S.orbitRaf); }

  return {
    kind: "map",
    ready,
    introDone,
    setTargets,
    setSelected: () => {},        // selection is expressed through targets[].dim
    setHover,
    setLabels: () => {},          // labels live in the HTML panels on the real map
    focus,
    home: () => focus(null),
    orbit: (on) => { S.orbitOn = on; on ? startOrbit() : stopOrbit(); },
    setPadding: (p) => { S.padding = { ...S.padding, ...p }; },
    footprint,
    lookAt: ([lon, lat], duration = 1100) => { map.easeTo({ center: [lon, lat], duration }); return Promise.resolve(); },
    zoomBy: (f) => { map.easeTo({ zoom: map.getZoom() - Math.log2(f), duration: 400 }); return Promise.resolve(); },
    turnBy: (delta) => { map.easeTo({ bearing: map.getBearing() - (delta * 180) / Math.PI, duration: 500 }); return Promise.resolve(); },
    resize: () => map.resize(),
    destroy() {
      cancelAnimationFrame(S.raf);
      stopOrbit();
      map.remove();
    },
  };
}
