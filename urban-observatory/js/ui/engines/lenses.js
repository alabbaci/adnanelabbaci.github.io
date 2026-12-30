/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Model "lenses": real-city detail that explains the number on screen.
   Each indicator brings its own layer onto the model (data from OpenStreetMap via
   Overture Maps, prepared by source/tools/dakhla/layers.py):

   - buildings  density / population: the focused district sinks to a coloured plinth
                and its real buildings rise on it as a white architectural model
   - parks      green space: the real parks as low green terraces with a canopy of
                thousands of trees sampled over them
   - transit    transit access: every stop's catchment as a disc on the model (500 m for
                bus/tram, 1,000 m for metro/rail/ferry — the SDG 11.2.1 distances the number
                is computed with), metro / tram / rail as lines of light, metro trains as
                moving pulses, stations as beacons
   - air        PM2.5: a soft haze over each district, denser where the value is higher

   createLenses(ctx) → { set(name, opts), update(dt), animating(), dispose() } */

import * as THREE from "three";
import { getJSON } from "./geo-core.js";

const VSCALE = 0.045;          // building metres → scene units (1 unit = 100 m), ×4.5 model exaggeration
const LIFT = 0.62;             // just above the flat block tops (plinth 0.45 + bevel)

const PALETTE = {
  light: { park: "#8fcf8a", parkSide: "#5fa364", parkEm: "#000000", trees: ["#3f8a4c", "#4f9c55", "#2f7340", "#5faa5e", "#397f47"], subway: "#e5484d", tram: "#f2994a", rail: "#5b6b9a", building: "#ffffff", tower: "#4f5fd6", haze: "#b9a78b", beam: "#e5484d", lowCatch: "#2bc9c0", highCatch: "#3346c0", stop: "#ffffff" },
  dark: { park: "#5fc482", parkSide: "#2f7f52", parkEm: "#1f7a43", trees: ["#46b56a", "#58c777", "#35964f", "#6ad688", "#3fa85e"], subway: "#ff6b6f", tram: "#ffb259", rail: "#8b9bd0", building: "#cfd3ea", tower: "#ffc56b", haze: "#c9b28a", beam: "#ff6b6f", lowCatch: "#4cc8b8", highCatch: "#9aa8ff", stop: "#ffffff" },
};

/* plane point (x, north) → world (x, y, −north) */
const v3 = (p, y) => new THREE.Vector3(p[0], y, -p[1]);

function lineStrings(geom) {
  if (geom.type === "LineString") return [geom.coordinates];
  if (geom.type === "MultiLineString") return geom.coordinates;
  return [];
}

function polygons(geom) {
  return geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
}

/* constant-speed position along a polyline (robust to repeated points, unlike curve.getPointAt) */
function polylineTrack(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i += 1) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
  const total = cum[cum.length - 1];
  return {
    length: total,
    at(u, out) {
      const d = u * total;
      let i = 1;
      while (i < cum.length - 1 && cum[i] < d) i += 1;
      const seg = cum[i] - cum[i - 1] || 1;
      return out.copy(pts[i - 1]).lerp(pts[i], Math.min(1, Math.max(0, (d - cum[i - 1]) / seg)));
    },
  };
}

/* merge non-indexed geometries (same attributes) into one */
function merge(geos) {
  const list = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  const count = list.reduce((n, g) => n + g.attributes.position.count, 0);
  const pos = new Float32Array(count * 3);
  const nor = new Float32Array(count * 3);
  let o = 0;
  for (const g of list) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    o += g.attributes.position.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  return out;
}

/* one BufferGeometry for a district's buildings (walls + roofs), base at y = 0 */
function buildingsGeometry(data, project, low, high) {
  const [lon0, lat0] = data.o;
  const pos = [];
  const col = [];
  const c = new THREE.Color();
  const ring2 = (arr) => {
    const pts = [];
    for (let i = 0; i < arr.length; i += 2) {
      const p = project([lon0 + arr[i] / 1e5, lat0 + arr[i + 1] / 1e5]);
      pts.push(new THREE.Vector2(p[0], p[1]));
    }
    return pts;
  };
  for (const row of data.b) {
    const h = Math.max(3, row[0]) * VSCALE;
    // taller buildings shade toward the accent: the skyline reads at a glance
    c.copy(low).lerp(high, Math.min(1, Math.max(0, (row[0] - 12) / 38)) ** 0.8);
    const n0 = pos.length;
    let outer = ring2(row[1]);
    if (outer.length < 3) continue;
    if (THREE.ShapeUtils.isClockWise(outer)) outer = outer.reverse();
    const holes = row.slice(2).map(ring2).filter((r) => r.length >= 3).map((r) => (THREE.ShapeUtils.isClockWise(r) ? r : r.reverse()));
    // roof
    const all = outer.concat(...holes);
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(outer, holes)) {
      for (const k of [a, c, b]) pos.push(all[k].x, h, -all[k].y);
    }
    // walls
    for (const ring of [outer, ...holes]) {
      for (let i = 0; i < ring.length; i += 1) {
        const p = ring[i];
        const q = ring[(i + 1) % ring.length];
        pos.push(p.x, 0, -p.y, q.x, 0, -q.y, q.x, h, -q.y, p.x, 0, -p.y, q.x, h, -q.y, p.x, h, -p.y);
      }
    }
    for (let i = n0; i < pos.length; i += 3) col.push(c.r, c.g, c.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/* a disc that fades at the rim: stop catchments overlap into one soft coverage layer */
function discTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const x = c.getContext("2d");
  const grd = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.72, "rgba(255,255,255,0.95)");
  grd.addColorStop(0.9, "rgba(255,255,255,0.35)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = grd;
  x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* low-poly tree (crown + trunk), base at y = 0, 1 unit tall */
function treeGeometry() {
  const crown = new THREE.IcosahedronGeometry(0.42, 1).translate(0, 0.62, 0);
  const trunk = new THREE.CylinderGeometry(0.07, 0.09, 0.36, 5).translate(0, 0.18, 0);
  const flat = (g) => (g.index ? g.toNonIndexed() : g);
  const parts = [[flat(crown), [1, 1, 1]], [flat(trunk), [0.42, 0.33, 0.26]]];
  let n = 0;
  for (const [g] of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0;
  for (const [g, cc] of parts) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    for (let i = 0; i < g.attributes.position.count; i += 1) col.set(cc, (o + i) * 3);
    o += g.attributes.position.count;
    g.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

function hazeTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const x = c.getContext("2d");
  const grd = x.createRadialGradient(64, 64, 4, 64, 64, 64);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.45, "rgba(255,255,255,0.45)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = grd;
  x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function createLenses({ scene, overlay, project, blocks, theme, layers, tween, invalidate }) {
  const P = PALETTE[theme] || PALETTE.light;
  const dark = theme === "dark";
  const root = new THREE.Group();
  scene.add(root);
  const top = new THREE.Group();     // drawn in the overlay pass (no AO / depth from the model)
  (overlay || scene).add(top);
  let active = null;          // { name, group, tick? }
  let token = 0;              // guards against stale async loads

  const mat = (color, { emissive = "#000000", ei = 0, opacity = 1, rough = 0.6 } = {}) => new THREE.MeshStandardMaterial({
    color, roughness: rough, metalness: 0, emissive, emissiveIntensity: ei,
    transparent: opacity < 1, opacity, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });

  function clear() {
    if (!active) return;
    const g = active.group;
    g.parent?.remove(g);
    g.traverse((o) => { o.geometry?.dispose(); if (o.material) [].concat(o.material).forEach((m) => { m.map?.dispose(); m.dispose(); }); });
    active = null;
    invalidate();
  }

  function fadeIn(group, materials, ms = 700) {
    for (const m of materials) { m.userData.to = m.opacity; m.transparent = true; m.opacity = 0; }
    tween(ms, (k) => { for (const m of materials) m.opacity = m.userData.to * k; });
    return group;
  }

  /* ---------- buildings ---------- */
  async function buildBuildings(id, my) {
    if (!layers?.buildings || !id) return null;
    const data = await getJSON(layers.buildings.replace("{id}", id));
    if (my !== token) return null;
    const geo = buildingsGeometry(data, project, new THREE.Color(P.building), new THREE.Color(P.tower));
    const m = mat("#ffffff", { rough: 0.78, emissive: dark ? "#ffd59a" : "#000000", ei: dark ? 0.06 : 0 });
    m.vertexColors = true;
    const mesh = new THREE.Mesh(geo, m);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.position.y = LIFT - 0.1;
    mesh.scale.y = 0.001;
    const group = new THREE.Group();
    group.add(mesh);
    tween(1400, (k) => { mesh.scale.y = Math.max(0.001, 1 - Math.pow(1 - k, 3)); });
    return { group };
  }

  /* ---------- parks ---------- */
  async function buildParks(my) {
    const fc = await getJSON(layers.parks);
    if (my !== token) return null;
    const shapes = [];
    for (const f of fc.features) for (const poly of polygons(f.geometry)) {
      let outer = poly[0].map(project).map((p) => new THREE.Vector2(p[0], p[1]));
      if (outer.length < 3) continue;
      if (THREE.ShapeUtils.isClockWise(outer)) outer = outer.reverse();
      const s = new THREE.Shape(outer);
      const holePts = [];
      for (const hole of poly.slice(1)) {
        let hp = hole.map(project).map((p) => new THREE.Vector2(p[0], p[1]));
        if (hp.length < 3) continue;   // a degenerate hole breaks the extrusion's triangulation
        if (!THREE.ShapeUtils.isClockWise(hp)) hp = hp.reverse();
        s.holes.push(new THREE.Path(hp));
        holePts.push(hp);
      }
      // keep only shapes the triangulator accepts (the extrusion runs it on every shape at once)
      try { THREE.ShapeUtils.triangulateShape(outer, holePts); } catch { continue; }
      shapes.push(s);
    }
    const group = new THREE.Group();
    // the parks as low terraces: a lawn on top (ShapeGeometry — robust to messy rings) and
    // a darker rim built by hand from the ring edges (no ExtrudeGeometry: it chokes on
    // the odd degenerate hole in map data)
    const DEPTH = 0.22;
    const geo = new THREE.ShapeGeometry(shapes).rotateX(-Math.PI / 2);
    const top = mat(P.park, { emissive: P.parkEm, ei: dark ? 0.55 : 0, rough: 0.95 });
    const side = mat(P.parkSide, { emissive: P.parkEm, ei: dark ? 0.35 : 0, rough: 0.95 });
    const lawn = new THREE.Mesh(geo, top);
    lawn.position.y = LIFT + DEPTH - 0.02;
    lawn.receiveShadow = true;
    group.add(lawn);
    {
      const wpos = [];
      for (const sh of shapes) {
        for (const ring of [sh.getPoints(1), ...sh.holes.map((h) => h.getPoints(1))]) {
          for (let i = 0; i < ring.length; i += 1) {
            const p = ring[i], q = ring[(i + 1) % ring.length];
            if (p.equals(q)) continue;
            wpos.push(p.x, 0, -p.y, q.x, 0, -q.y, q.x, DEPTH, -q.y, p.x, 0, -p.y, q.x, DEPTH, -q.y, p.x, DEPTH, -p.y);
          }
        }
      }
      const wg = new THREE.BufferGeometry();
      wg.setAttribute("position", new THREE.Float32BufferAttribute(wpos, 3));
      wg.computeVertexNormals();
      const rim = new THREE.Mesh(wg, side);
      rim.position.y = LIFT - 0.02;
      rim.castShadow = true;
      group.add(rim);
    }
    // a canopy: trees sampled over the parks in proportion to area, straight from the
    // terraces' top-cap triangles (ExtrudeGeometry group 0 = both caps; the top cap is
    // the half whose vertices sit at the extrusion depth)
    const tris = [];
    let total = 0;
    {
      const pos = geo.attributes.position.array;
      const idx = geo.index ? geo.index.array : null;
      const n3 = idx ? idx.length : pos.length / 3;
      const at = (i) => { const k = (idx ? idx[i] : i) * 3; return { x: pos[k], y: -pos[k + 2] }; };
      for (let i = 0; i < n3; i += 3) {
        const A = at(i), B = at(i + 1), C = at(i + 2);
        const area = Math.abs((B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y)) / 2;
        total += area;
        tris.push({ A, B, C, w: area });
      }
    }
    const budget = Math.min(14000, Math.max(800, Math.round(total * 3.2)));
    if (total && budget) {
      const tgeo = treeGeometry();
      const tmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, emissive: dark ? "#163d22" : "#000000", emissiveIntensity: dark ? 0.7 : 0 });
      const trees = new THREE.InstancedMesh(tgeo, tmat, budget);
      trees.castShadow = true;
      trees.receiveShadow = true;
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
      const greens = P.trees.map((x) => new THREE.Color(x));
      const hash = (n) => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
      let n = 0, acc = 0;
      const step = total / budget;
      let next = hash(1) * step;
      for (const tr of tris) {
        acc += tr.w;
        while (next < acc && n < budget) {
          let r1 = hash(n * 1.37 + 0.1), r2 = hash(n * 2.71 + 0.3);
          if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
          const x = tr.A.x + r1 * (tr.B.x - tr.A.x) + r2 * (tr.C.x - tr.A.x);
          const y = tr.A.y + r1 * (tr.B.y - tr.A.y) + r2 * (tr.C.y - tr.A.y);
          const size = 0.55 + hash(n * 5.3) * 0.45;   // crowns 55–100 m: a canopy at model scale
          p.set(x, LIFT + DEPTH - 0.02, -y);
          q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), hash(n * 7.1) * 6.28);
          sc.set(size, size * (1.3 + hash(n * 3.3) * 0.6), size);
          trees.setMatrixAt(n, m4.compose(p, q, sc));
          trees.setColorAt(n, greens[n % greens.length]);
          n += 1;
          next += step;
        }
      }
      trees.count = n;
      trees.instanceMatrix.needsUpdate = true;
      trees.instanceColor.needsUpdate = true;
      trees.computeBoundingSphere();
      // the canopy grows in after the terraces
      trees.scale.y = 0.001;
      group.add(trees);
      tween(1300, (k) => { trees.scale.y = Math.max(0.001, 1 - Math.pow(1 - k, 3)); });
    }
    fadeIn(group, [top, side], 900);
    return { group };
  }

  /* ---------- transit ---------- */
  async function buildTransit(my) {
    const [fc, st, stops] = await Promise.all([
      getJSON(layers.transit),
      layers.stations ? getJSON(layers.stations) : { features: [] },
      layers.stops ? getJSON(layers.stops).catch(() => null) : null,
    ]);
    if (my !== token) return null;
    const group = new THREE.Group();
    const mats = [];
    // catchments first: a translucent disc per stop at its SDG 11.2.1 radius — where the
    // discs pile up the city is well served; the gaps are the number's complement
    if (stops?.s?.length) {
      const [lon0, lat0] = stops.o;
      const unit = 100;   // scene unit = 100 m
      const byClass = { low: [], high: [] };
      const all = [];
      for (const [kind, dx, dy] of stops.s) {
        const p = project([lon0 + dx / 1e5, lat0 + dy / 1e5]);
        (kind <= 1 ? byClass.low : byClass.high).push(p);
        all.push(p);
      }
      const tex = discTexture();
      // soft-edged discs with normal blending: they overlap into one calm coverage layer
      const disc = (pts, radiusM, color, opacity, y) => {
        if (!pts.length) return;
        const geo = new THREE.PlaneGeometry((radiusM / unit) * 2, (radiusM / unit) * 2).rotateX(-Math.PI / 2);
        const m = new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
        mats.push(m);
        const mesh = new THREE.InstancedMesh(geo, m, pts.length);
        const mt = new THREE.Matrix4();
        pts.forEach((p, i) => { mt.makeTranslation(p[0], y, -p[1]); mesh.setMatrixAt(i, mt); });
        mesh.count = pts.length;
        mesh.renderOrder = 1;
        group.add(mesh);
      };
      const lowR = Number(stops.radius_m?.["0"]) || 500;
      const highR = Number(stops.radius_m?.["2"]) || 1000;
      disc(byClass.low, lowR, P.lowCatch, dark ? 0.16 : 0.14, LIFT + 0.02);
      disc(byClass.high, highR, P.highCatch, dark ? 0.14 : 0.1, LIFT + 0.03);
      // every stop: a point of light
      const dotGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.08, 10).translate(0, LIFT + 0.08, 0);
      const dotMat = mat(P.stop, { emissive: P.stop, ei: dark ? 0.9 : 0.3, rough: 0.4 });
      mats.push(dotMat);
      const dots = new THREE.InstancedMesh(dotGeo, dotMat, all.length);
      const mt2 = new THREE.Matrix4();
      all.forEach((p, i) => { mt2.makeTranslation(p[0], 0, -p[1]); dots.setMatrixAt(i, mt2); });
      dots.count = all.length;
      group.add(dots);
    }
    const spec = {
      subway: { color: P.subway, r: 0.42, y: LIFT + 0.6 },
      rail: { color: P.rail, r: 0.3, y: LIFT + 0.48 },
      tram: { color: P.tram, r: 0.2, y: LIFT + 0.32 },
    };
    const tracks = [];   // polylines (world points) that carry moving trains
    for (const f of fc.features) {
      const s = spec[f.properties.kind];
      if (!s) continue;
      const tunnel = f.properties.tunnel;
      const tubes = [];
      for (const line of lineStrings(f.geometry)) {
        if (line.length < 2) continue;
        const pts = line.map((c) => v3(project(c), tunnel ? LIFT + 0.12 : s.y));
        const curve = new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.1);
        tubes.push(new THREE.TubeGeometry(curve, Math.min(400, pts.length * 3), tunnel ? s.r * 0.7 : s.r, 6, false));
        if (f.properties.kind === "subway" && pts.length > 3) {
          const tr = polylineTrack(pts);
          if (tr.length > 8) tracks.push(tr);
        }
      }
      if (!tubes.length) continue;
      const m = mat(s.color, { emissive: s.color, ei: dark ? 0.9 : 0.25, opacity: tunnel ? 0.45 : 1, rough: 0.4 });
      mats.push(m);
      group.add(new THREE.Mesh(merge(tubes), m));
    }
    // stations: slim light beams
    const beamGeo = new THREE.CylinderGeometry(0.22, 0.22, 8, 8).translate(0, 4 + LIFT, 0);
    const beamMat = mat(P.beam, { emissive: P.beam, ei: dark ? 1.2 : 0.4, opacity: 0.85, rough: 0.3 });
    mats.push(beamMat);
    const metro = st.features.filter((f) => f.properties.kind === "subway" || f.properties.kind === "station");
    const beams = new THREE.InstancedMesh(beamGeo, beamMat, Math.max(1, metro.length));
    const mtx = new THREE.Matrix4();
    metro.forEach((f, i) => {
      const p = project(f.geometry.coordinates);
      mtx.makeTranslation(p[0], 0, -p[1]);
      beams.setMatrixAt(i, mtx);
    });
    beams.count = metro.length;
    group.add(beams);
    // trains: bright pulses gliding along the metro lines
    const per = tracks.map((c) => Math.max(1, Math.round(c.length / 45)));
    const n = per.reduce((a, b) => a + b, 0);
    const trainGeo = new THREE.SphereGeometry(0.95, 14, 10);
    const trainMat = new THREE.MeshBasicMaterial({ color: dark ? "#fff2c4" : "#ffffff", transparent: true, opacity: 0.95 });
    mats.push(trainMat);
    const trains = new THREE.InstancedMesh(trainGeo, trainMat, Math.max(1, n));
    const seeds = [];
    tracks.forEach((c, ti) => { for (let k = 0; k < per[ti]; k += 1) seeds.push({ c, u: k / per[ti], v: (0.018 + Math.random() * 0.01) * (k % 2 ? 1 : -1) }); });
    trains.count = seeds.length;
    group.add(trains);
    fadeIn(group, mats, 800);
    const tmp = new THREE.Vector3();
    const tick = (dt) => {
      for (let i = 0; i < seeds.length; i += 1) {
        const s = seeds[i];
        s.u = (s.u + s.v * dt + 1) % 1;
        s.c.at(s.u, tmp);
        mtx.makeTranslation(tmp.x, tmp.y + 0.15, tmp.z);
        trains.setMatrixAt(i, mtx);
      }
      trains.instanceMatrix.needsUpdate = true;
    };
    return { group, tick };
  }

  /* ---------- air ---------- */
  function buildAir(values) {
    const group = new THREE.Group();
    const tex = hazeTexture();
    const sprites = [];
    for (const [id, b] of blocks) {
      const t = values?.[id];
      if (t == null) continue;
      for (let k = 0; k < 3; k += 1) {
        const m = new THREE.SpriteMaterial({ map: tex, color: P.haze, transparent: true, depthWrite: false, opacity: 0.1 + 0.42 * t });
        const s = new THREE.Sprite(m);
        const jx = (Math.random() - 0.5) * 14;
        const jz = (Math.random() - 0.5) * 14;
        s.position.set(b.anchor.x + jx, 5 + Math.random() * 6, b.anchor.z + jz);
        s.scale.setScalar(26 + 22 * t + Math.random() * 10);
        s.userData = { base: s.position.clone(), ph: Math.random() * Math.PI * 2 };
        group.add(s);
        sprites.push(s);
      }
    }
    fadeIn(group, sprites.map((s) => s.material), 1200);
    let time = 0;
    const tick = (dt) => {
      time += dt;
      for (const s of sprites) {
        s.position.x = s.userData.base.x + Math.sin(time * 0.0004 + s.userData.ph) * 3;
        s.position.y = s.userData.base.y + Math.sin(time * 0.0006 + s.userData.ph) * 0.8;
      }
    };
    return { group, tick, overlay: true };
  }

  /* ---------- switching ---------- */
  async function set(name, { selected = null, values = null } = {}) {
    const key = `${name}|${name === "buildings" ? selected : ""}`;
    if (active?.key === key && name !== "air") return;
    token += 1;
    const my = token;
    clear();
    if (!name) return;
    let built = null;
    try {
      if (name === "buildings") built = selected ? await buildBuildings(selected, my) : null;
      else if (name === "parks" && layers?.parks) built = await buildParks(my);
      else if (name === "transit" && layers?.transit) built = await buildTransit(my);
      else if (name === "air") built = buildAir(values);
    } catch (err) {
      console.warn("lens:", name, err);
    }
    if (!built || my !== token) return;
    (built.overlay ? top : root).add(built.group);
    active = { key, name, ...built };
    invalidate();
  }

  return {
    set,
    update(dt) { active?.tick?.(dt); },
    animating: () => Boolean(active?.tick),
    activeName: () => active?.name || null,
    dispose() { token += 1; clear(); scene.remove(root); top.parent?.remove(top); },
  };
}
