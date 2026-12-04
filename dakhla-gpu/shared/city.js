// Loads dakhla.json and turns it into typed arrays in metres.
// x runs east and y north from the south-west corner of the window.

export const HEIGHT_SOURCE = ["mapped height", "floor count × 3.2 m", "assumed two floors"];
export const FOOTPRINT_SOURCE = ["OpenStreetMap", "Microsoft ML Buildings"];

// Drawn width of a road by class, metres. Only used to draw, never to measure.
export const ROAD_WIDTH = {
  primary: 11, secondary: 10, tertiary: 8.5, residential: 6.5, unclassified: 6.5,
  living_street: 5, service: 4, track: 3.5, unknown: 5, footway: 2, path: 2, pedestrian: 3,
};

// Speed assumed on a road when no limit is mapped, km/h.
export const ASSUMED_KMH = {
  primary: 60, secondary: 60, tertiary: 50, residential: 40, unclassified: 40,
  living_street: 20, service: 20, track: 20, unknown: 40,
};

export async function loadCity(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (HTTP ${res.status}).`);
  const raw = await res.json();
  const m = arr => Float32Array.from(arr, v => v / 10);
  const starts = lens => {
    const s = new Uint32Array(lens.length + 1);
    for (let i = 0; i < lens.length; i++) s[i + 1] = s[i] + lens[i];
    return s;
  };

  const B = raw.buildings;
  const ringStart = starts(B.rs);             // ring -> first vertex
  const bRing = starts(B.rn);                 // building -> first ring
  const bTri = starts(B.tn);                  // building -> first triangle
  const buildings = {
    n: B.n, xy: m(B.xy), tri: Uint32Array.from(B.tri), ringStart, bRing, bTri,
    h: m(B.h), hs: Uint8Array.from(B.hs), floors: Uint8Array.from(B.fl),
    cls: Int16Array.from(B.cls), classes: B.classes, src: Uint8Array.from(B.src),
    area: Float32Array.from(B.area), id: B.id, names: B.names,
    cx: new Float32Array(B.n), cy: new Float32Array(B.n),
  };
  for (let b = 0; b < B.n; b++) {
    // centroid of the outer ring's vertices is enough for labels and sorting
    const v0 = ringStart[bRing[b]], v1 = ringStart[bRing[b] + 1];
    let sx = 0, sy = 0;
    for (let v = v0; v < v1; v++) { sx += buildings.xy[2 * v]; sy += buildings.xy[2 * v + 1]; }
    buildings.cx[b] = sx / (v1 - v0);
    buildings.cy[b] = sy / (v1 - v0);
  }

  const L = raw.links;
  const lStart = starts(L.len);
  const links = {
    n: L.n, xy: m(L.xy), start: lStart, a: Int32Array.from(L.a), b: Int32Array.from(L.b),
    cls: Int16Array.from(L.cls), classes: L.classes, name: Int16Array.from(L.name), names: L.names,
    surf: Int8Array.from(L.surf), surfaces: L.surfaces, kmh: Uint8Array.from(L.kmh),
    drive: Uint8Array.from(L.drive), seg: Int32Array.from(L.seg), ids: L.ids,
    length: new Float32Array(L.n),
  };
  for (let l = 0; l < L.n; l++) {
    let len = 0;
    for (let v = lStart[l]; v < lStart[l + 1] - 1; v++) {
      len += Math.hypot(links.xy[2 * v + 2] - links.xy[2 * v], links.xy[2 * v + 3] - links.xy[2 * v + 1]);
    }
    links.length[l] = len;
  }

  const N = raw.nodes;
  const nodes = { n: N.n, xy: m(N.xy), deg: Uint8Array.from(N.deg), links: Array.from({ length: N.n }, () => []) };
  for (let l = 0; l < L.n; l++) {
    nodes.links[links.a[l]].push({ link: l, end: 0 });
    nodes.links[links.b[l]].push({ link: l, end: 1 });
  }

  const P = raw.pois;
  const pois = { n: P.n, xy: m(P.xy), name: P.name, cat: Int16Array.from(P.cat), cats: P.cats, conf: Float32Array.from(P.conf), id: P.id };

  const land = { xy: m(raw.land.xy), tri: Uint32Array.from(raw.land.tri), ringStart: starts(raw.land.rs) };

  const meta = raw.meta;
  const fit = meta.lonlat;
  const lonlat = (x, y) => {
    const u = x / 1000, v = y / 1000;
    let lon = fit.lon0, lat = fit.lat0;
    for (let k = 0; k < fit.terms.length; k++) {
      const t = Math.pow(u, fit.terms[k][0]) * Math.pow(v, fit.terms[k][1]);
      lon += fit.lon[k] * t;
      lat += fit.lat[k] * t;
    }
    return [lon, lat];
  };

  return { meta, buildings, links, nodes, pois, land, lonlat, width: meta.size[0], height: meta.size[1] };
}

export function linkClass(city, l) { return city.links.classes[city.links.cls[l]]; }
export function linkName(city, l) { const k = city.links.name[l]; return k >= 0 ? city.links.names[k] : ""; }

// Street names in OpenStreetMap here often carry the Arabic after the French.
// For a narrow readout keep the Latin part when there is one.
export function latinName(name) {
  if (!name) return "";
  const m = name.match(/[A-Za-zÀ-ɏ0-9][A-Za-zÀ-ɏ0-9'’.\- ]*/g);
  const s = m ? m.map(x => x.trim()).filter(x => x.length > 1).join(" ") : "";
  return s || name;
}

// ---- meshes -------------------------------------------------------------

// Footprints as plain triangles: x, y, building index, height.
export function footprintMesh(city) {
  const B = city.buildings;
  const out = new Float32Array(B.tri.length * 4);
  let o = 0;
  for (let b = 0; b < B.n; b++) {
    for (let t = B.bTri[b] * 3; t < B.bTri[b + 1] * 3; t++) {
      const v = B.tri[t];
      out[o++] = B.xy[2 * v]; out[o++] = B.xy[2 * v + 1]; out[o++] = b; out[o++] = B.h[b];
    }
  }
  return out;
}

function ringArea(xy, v0, v1) {
  let a = 0;
  for (let v = v0; v < v1; v++) {
    const w = v + 1 < v1 ? v + 1 : v0;
    a += xy[2 * v] * xy[2 * w + 1] - xy[2 * w] * xy[2 * v + 1];
  }
  return a / 2;
}

// Calls fn(ax, ay, bx, by, building, nx, ny) for every wall, with the normal pointing out.
export function eachWall(city, fn) {
  const B = city.buildings;
  for (let b = 0; b < B.n; b++) {
    for (let r = B.bRing[b]; r < B.bRing[b + 1]; r++) {
      const v0 = B.ringStart[r], v1 = B.ringStart[r + 1];
      // going round a counter-clockwise outer ring the outside is on the right;
      // holes run the other way round, so the same rule holds for them
      const outer = r === B.bRing[b];
      const ccw = ringArea(B.xy, v0, v1) > 0;
      const flip = outer === ccw ? 1 : -1;
      for (let v = v0; v < v1; v++) {
        const w = v + 1 < v1 ? v + 1 : v0;
        const ax = B.xy[2 * v], ay = B.xy[2 * v + 1], bx = B.xy[2 * w], by = B.xy[2 * w + 1];
        const len = Math.hypot(bx - ax, by - ay) || 1;
        fn(ax, ay, bx, by, b, flip * (by - ay) / len, -flip * (bx - ax) / len);
      }
    }
  }
}

// Road centre lines as line segments: x, y, link index.
export function linkLines(city) {
  const L = city.links;
  const out = [];
  for (let l = 0; l < L.n; l++) {
    for (let v = L.start[l]; v < L.start[l + 1] - 1; v++) {
      out.push(L.xy[2 * v], L.xy[2 * v + 1], l, L.xy[2 * v + 2], L.xy[2 * v + 3], l);
    }
  }
  return new Float32Array(out);
}

// Roads as ribbons of their drawn width: x, y, link index, class weight (1 main .. 0 path).
export function linkRibbons(city, scale = 1) {
  const L = city.links;
  const out = [];
  for (let l = 0; l < L.n; l++) {
    const cls = L.classes[L.cls[l]];
    const hw = (ROAD_WIDTH[cls] || 5) * 0.5 * scale;
    const weight = cls === "primary" || cls === "secondary" ? 1 : cls === "tertiary" ? 0.75 : L.drive[l] ? 0.5 : 0.2;
    for (let v = L.start[l]; v < L.start[l + 1] - 1; v++) {
      let ax = L.xy[2 * v], ay = L.xy[2 * v + 1], bx = L.xy[2 * v + 2], by = L.xy[2 * v + 3];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1e-3) continue;
      const ux = (bx - ax) / len, uy = (by - ay) / len;
      // run each piece on a little so bends do not open
      ax -= ux * hw * 0.5; ay -= uy * hw * 0.5; bx += ux * hw * 0.5; by += uy * hw * 0.5;
      const nx = -uy * hw, ny = ux * hw;
      out.push(ax + nx, ay + ny, l, weight, ax - nx, ay - ny, l, weight, bx + nx, by + ny, l, weight,
               bx + nx, by + ny, l, weight, ax - nx, ay - ny, l, weight, bx - nx, by - ny, l, weight);
    }
  }
  return new Float32Array(out);
}

export function landTriangles(city) {
  const out = new Float32Array(city.land.tri.length * 2);
  city.land.tri.forEach((v, i) => { out[2 * i] = city.land.xy[2 * v]; out[2 * i + 1] = city.land.xy[2 * v + 1]; });
  return out;
}

export function landOutline(city) {
  const S = city.land.ringStart, xy = city.land.xy, out = [];
  for (let r = 0; r < S.length - 1; r++) {
    for (let v = S[r]; v < S[r + 1]; v++) {
      const w = v + 1 < S[r + 1] ? v + 1 : S[r];
      out.push(xy[2 * v], xy[2 * v + 1], xy[2 * w], xy[2 * w + 1]);
    }
  }
  return new Float32Array(out);
}
