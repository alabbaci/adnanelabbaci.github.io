// Simulated traffic on the real street network.
//
// Dakhla publishes no traffic counts, so this is a model, and the viewer labels it as one.
// Size: the 2024 census gives the number of employed people and how they get to work; that is
// turned into vehicle trips with the assumptions below. Shape: an assumed weekday profile.
// Movement: each vehicle is routed over the Overture street graph by shortest travel time,
// from a home-weighted origin to an activity-weighted destination (reversed in the evening).

import { clamp } from './geo.js';

export const ASSUME = {
  occupancy: { private_car: 1.3, taxi: 3, employer_transport: 25, bike_or_motorcycle: 1.1 },
  commuteShareOfTrips: 0.30,   // commuting as a share of all vehicle trips
  peakHourShare: 0.09,         // share of the day's trips that start in the busiest hour
  tripMinutes: 7,              // average time a trip spends on the network
  gatewayShare: 0.05,          // trips entering or leaving by the N1, the only road off the peninsula
  // Vehicles on the road in each hour, as a share of the busiest hour (weekday).
  profile: [.08, .05, .04, .04, .06, .14, .32, .62, .95, .80, .70, .74, .88, .82, .70, .72, .80, .92, 1, .95, .80, .62, .42, .22],
  weekend: 0.78,               // Sunday level against a weekday
};
export const MAX_VEHICLES = 1500;

export function demandFromCensus(census) {
  const c = census.commute, o = ASSUME.occupancy;
  const perWorker = (c.private_car / o.private_car + c.taxi / o.taxi + c.employer_transport / o.employer_transport +
    c.bike_or_motorcycle / o.bike_or_motorcycle) / 100;
  const commuteVehicles = census.employed * perWorker;                // one way
  const tripsPerDay = 2 * commuteVehicles / ASSUME.commuteShareOfTrips;
  const peakTrips = tripsPerDay * ASSUME.peakHourShare;
  const peakVehicles = peakTrips * ASSUME.tripMinutes / 60;
  return { commuteVehicles, tripsPerDay, peakTrips, peakVehicles };
}

export function profileAt(hour, weekday) {
  const p = ASSUME.profile, i = Math.floor(hour) % 24, k = hour - Math.floor(hour);
  const v = p[i] + (p[(i + 1) % 24] - p[i]) * k;
  return v * (weekday === 'Sun' ? ASSUME.weekend : 1);
}

class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
    if (n) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

export class Traffic {
  constructor(scene, census) {
    this.demand = demandFromCensus(census);
    // Mix of vehicles on the road, from the same census shares and occupancies.
    const cm = census.commute, oc = ASSUME.occupancy;
    const w = [cm.taxi / oc.taxi, cm.employer_transport / oc.employer_transport, cm.bike_or_motorcycle / oc.bike_or_motorcycle, cm.private_car / oc.private_car];
    const tot = w.reduce((a, b) => a + b, 0);
    this.mix = [w[0] / tot, (w[0] + w[1]) / tot, (w[0] + w[1] + w[2]) / tot];
    const R = scene.roads, N = R.nodes.length / 2;
    this.nodeX = new Float32Array(N); this.nodeY = new Float32Array(N);
    for (let i = 0; i < N; i++) { this.nodeX[i] = R.nodes[2 * i]; this.nodeY[i] = R.nodes[2 * i + 1]; }
    // Drivable edges, with cumulative length along their polyline.
    this.edges = [];
    this.adj = Array.from({ length: N }, () => []);
    R.edges.forEach((e, idx) => {
      if (!e.d) return;
      const p = e.p, n = p.length / 2, cum = new Float32Array(n);
      for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1]);
      const cls = R.classes[e.c];
      const E = { idx, a: e.a, b: e.b, p, cum, len: cum[n - 1] || 1, v0: Math.max(10, e.s) / 3.6, cls, name: e.n,
        lanes: cls === 'primary' ? 2 : 1, count: 0, load: 0 };
      // Routing cost: travel time, with small streets made a little less attractive.
      E.cost = E.len / E.v0 * (cls === 'service' || cls === 'track' || cls === 'unknown' ? 1.6 : 1) + 2;
      const id = this.edges.push(E) - 1;
      this.adj[e.a].push(id); this.adj[e.b].push(id);
    });
    this.byIdx = new Map(this.edges.map((E, i) => [E.idx, i]));
    this.vehicles = [];
    this.spawnDebt = 0;
    this.stats = { moving: 0, meanKmh: 0, freeKmh: 0, target: 0, corridors: [], tripsDone: 0 };
    this._weights(scene);
    this.counters = [];
    this._g = new Float64Array(N); this._from = new Int32Array(N); this._stamp = new Uint32Array(N); this._tick = 0;
  }

  // Where trips start and end. Homes follow the population grid; activity follows mapped places,
  // schools, health, industry, the port and the airport.
  _weights(scene) {
    const N = this.nodeX.length, g = scene.meta.grid_m;
    const used = new Uint8Array(N);
    for (const E of this.edges) { used[E.a] = 1; used[E.b] = 1; }
    const cellNodes = new Map();
    for (let i = 0; i < N; i++) if (used[i]) {
      const k = Math.floor(this.nodeX[i] / g) + ',' + Math.floor(this.nodeY[i] / g);
      (cellNodes.get(k) || cellNodes.set(k, []).get(k)).push(i);
    }
    const home = new Float32Array(N), work = new Float32Array(N);
    for (const c of scene.grid) {
      const nodes = cellNodes.get((c.x / g) + ',' + (c.y / g));
      if (nodes) for (const n of nodes) home[n] += c.pop / nodes.length;
    }
    const nearest = (x, y) => {
      let best = -1, bd = 1e12;
      for (let i = 0; i < N; i++) if (used[i]) { const d = (this.nodeX[i] - x) ** 2 + (this.nodeY[i] - y) ** 2; if (d < bd) { bd = d; best = i; } }
      return best;
    };
    this.nearestNode = nearest;
    for (const p of scene.places) work[nearest(p.x, p.y)] += 60;
    for (const kind of ['school', 'health']) for (const f of scene.facilities[kind]) work[nearest(f.x, f.y)] += 300;
    const centre = poly => { let x = 0, y = 0; const n = poly.length / 2; for (let i = 0; i < n; i++) { x += poly[2 * i]; y += poly[2 * i + 1]; } return [x / n, y / n]; };
    const W = { industrial: 500, commercial: 400, pier: 900, airport: 500, military: 300, parking: 60 };
    for (const f of scene.flats) if (W[f.k]) { const [x, y] = centre(f.p[0]); work[nearest(x, y)] += W[f.k]; }
    for (let i = 0; i < N; i++) if (used[i]) work[i] += home[i] * 0.08;      // corner shops, errands
    // Gateway: the northernmost node of the primary road.
    let gate = -1, gy = -1e9;
    for (const E of this.edges) if (E.cls === 'primary') for (const n of [E.a, E.b]) if (this.nodeY[n] > gy) { gy = this.nodeY[n]; gate = n; }
    this.gate = gate;
    const cum = w => { const c = new Float64Array(N); let s = 0; for (let i = 0; i < N; i++) { s += w[i]; c[i] = s; } return c; };
    this.cHome = cum(home); this.cWork = cum(work);
  }

  _pick(c) {
    const r = Math.random() * c[c.length - 1];
    let lo = 0, hi = c.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (c[m] < r) lo = m + 1; else hi = m; }
    return lo;
  }

  /** A* by travel time. Returns [{e, fwd}] or null. */
  route(src, dst) {
    if (src === dst) return null;
    const { _g: g, _from: from, _stamp: st, nodeX: X, nodeY: Y, edges, adj } = this;
    const tick = ++this._tick, heap = new Heap();
    const h = n => Math.hypot(X[n] - X[dst], Y[n] - Y[dst]) / 17;
    g[src] = 0; st[src] = tick; from[src] = -1; heap.push(h(src), src);
    let guard = 0;
    while (heap.size && guard++ < 40000) {
      const u = heap.pop();
      if (u === dst) break;
      for (const id of adj[u]) {
        const E = edges[id], v = E.a === u ? E.b : E.a, ng = g[u] + E.cost;
        if (st[v] !== tick || ng < g[v]) { g[v] = ng; st[v] = tick; from[v] = id; heap.push(ng + h(v), v); }
      }
    }
    if (st[dst] !== tick) return null;
    const path = [];
    for (let n = dst; n !== src;) { const id = from[n], E = edges[id], fwd = E.b === n; path.push({ e: id, fwd }); n = fwd ? E.a : E.b; }
    return path.reverse();
  }

  _spawn(hour) {
    // Morning: home to activity. Evening: activity to home. Midday: both.
    const outbound = hour < 11 ? 0.8 : hour < 16 ? 0.5 : 0.22;
    let o, d;
    if (Math.random() < ASSUME.gatewayShare && this.gate >= 0) {
      const inbound = Math.random() < 0.5;
      o = inbound ? this.gate : this._pick(this.cHome); d = inbound ? this._pick(this.cWork) : this.gate;
    } else if (Math.random() < outbound) { o = this._pick(this.cHome); d = this._pick(this.cWork); }
    else { o = this._pick(this.cWork); d = this._pick(this.cHome); }
    const path = this.route(o, d);
    if (!path || path.length < 2) return false;
    const kind = Math.random(), m = this.mix;
    this.vehicles.push({ path, i: 0, s: 0, v: 0, x: 0, y: 0, hx: 1, hy: 0,
      type: kind < m[0] ? 1 : kind < m[1] ? 2 : kind < m[2] ? 3 : 0,       // taxi, staff bus, motorcycle, else car
      tone: Math.random(), wob: 0.85 + Math.random() * 0.3 });
    this.edges[path[0].e].count++;
    return true;
  }

  /** Advance the simulation by dt seconds at local decimal hour `hour`. */
  step(dt, hour, weekday) {
    const target = Math.min(MAX_VEHICLES, Math.round(this.demand.peakVehicles * profileAt(hour, weekday)));
    this.stats.target = target;
    const V = this.vehicles;
    // Fill towards the target; trips that end are replaced, surplus simply drains away.
    this.spawnDebt = Math.min(40, this.spawnDebt + clamp((target - V.length) / 20, 0, 6));
    let tries = 0;
    while (this.spawnDebt >= 1 && V.length < target && tries++ < 8) { if (this._spawn(hour)) this.spawnDebt -= 1; }
    let vSum = 0, v0Sum = 0;
    for (let n = V.length - 1; n >= 0; n--) {
      const c = V[n];
      let step = c.path[c.i], E = this.edges[step.e];
      // Speed: free flow, slowed by how crowded the edge is and when approaching its end.
      const dens = E.count / (E.len / 1000 * E.lanes * 2);              // vehicles per km per lane
      const crowd = 1 / (1 + (dens / 55) ** 2);
      const toEnd = E.len - c.s;
      const turn = c.i < c.path.length - 1 && this.edges[c.path[c.i + 1].e].name !== E.name ? clamp(toEnd / 22, 0.35, 1) : 1;
      const want = E.v0 * c.wob * crowd * turn * (c.type === 2 ? 0.82 : 1);
      c.v += clamp(want - c.v, -4 * dt, 1.8 * dt);
      c.s += c.v * dt;
      while (c.s >= E.len) {
        c.s -= E.len; E.count--;
        if (this.counters.length) for (const k of this.counters) if (k.e === step.e) k.hits.push(this.clock);
        c.i++;
        if (c.i >= c.path.length) break;
        step = c.path[c.i]; E = this.edges[step.e]; E.count++;
      }
      if (c.i >= c.path.length) { V[n] = V[V.length - 1]; V.pop(); this.stats.tripsDone++; continue; }
      // Position along the polyline, offset to the right-hand lane.
      const along = step.fwd ? c.s : E.len - c.s, cum = E.cum, p = E.p;
      let j = 1; while (j < cum.length - 1 && cum[j] < along) j++;
      const seg = cum[j] - cum[j - 1] || 1, k = (along - cum[j - 1]) / seg;
      let dx = (p[2 * j] - p[2 * j - 2]) / seg, dy = (p[2 * j + 1] - p[2 * j - 1]) / seg;
      if (!step.fwd) { dx = -dx; dy = -dy; }
      const off = E.lanes === 2 ? 3.4 : 1.7;
      c.x = p[2 * j - 2] + (p[2 * j] - p[2 * j - 2]) * k + dy * off;
      c.y = p[2 * j - 1] + (p[2 * j + 1] - p[2 * j - 1]) * k - dx * off;
      c.hx = dx; c.hy = dy;
      vSum += c.v; v0Sum += E.v0;
    }
    this.clock = (this.clock || 0) + dt;
    const m = V.length;
    this.stats.moving = m;
    this.stats.meanKmh = m ? vSum / m * 3.6 : 0;
    this.stats.freeKmh = m ? v0Sum / m * 3.6 : 0;
    // Smoothed load per edge (vehicles per km), for colouring streets.
    const a = 1 - Math.exp(-dt / 12);
    for (const E of this.edges) E.load += (E.count / (E.len / 1000) - E.load) * a;
  }

  /** Busiest named streets right now: [{name, vehicles}]. */
  corridors(names, top = 5) {
    const by = new Map();
    for (const E of this.edges) if (E.name >= 0 && E.count) by.set(E.name, (by.get(E.name) || 0) + E.count);
    return [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([n, v]) => ({ name: names[n], vehicles: v }));
  }

  /** Put a virtual counter on the drivable edge nearest to (x, y). */
  addCounter(id, label, x, y) {
    let best = -1, bd = 1e12;
    this.edges.forEach((E, i) => {
      if (E.cls !== 'primary' && E.cls !== 'tertiary' && E.cls !== 'secondary') return;
      const p = E.p, m = (p.length >> 2) << 1;
      const d = (p[m] - x) ** 2 + (p[m + 1] - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    });
    const E = this.edges[best], m = (E.p.length >> 2) << 1;
    const k = { id, label, e: best, x: E.p[m], y: E.p[m + 1], hits: [], street: E.name };
    this.counters.push(k);
    return k;
  }

  /** Vehicles per hour past a counter, from the last five simulated minutes. */
  counterRate(k) {
    const win = 300, now = this.clock || 0;
    while (k.hits.length && k.hits[0] < now - win) k.hits.shift();
    return k.hits.length * 3600 / Math.min(win, Math.max(30, now));
  }
}
