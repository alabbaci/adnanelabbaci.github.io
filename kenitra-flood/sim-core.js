/* Kenitra flood simulator: model set-up and the reference solver.
 *
 * The flow scheme is the one MRRpy's 2D flood solver uses
 * (MRRpy/core/inundation/solver2d.py): the local-inertial shallow-water
 * equations of Bates et al. (2010), explicit, on a regular grid.  For every
 * cell face
 *
 *   q_new = (q - g h_f dt dη/dx) / (1 + g dt n² |q| / h_f^(7/3))
 *
 * with plain q (no q-centring), a time step of 0.5 dx / sqrt(g h_max), a
 * Froude cap of 1.5 where the water at the face is at least 0.1 m deep, and
 * outgoing fluxes scaled so that no cell gives more water than it holds.
 * pipeline/03_check_against_mrrpy.py runs this file and MRRpy on the same
 * ground and compares the two.
 *
 * This file has no DOM or WebGL in it, so Node can run it.
 */

export const G = 9.81;
export const KIND = { LAND: 0, RIVER: 1, CANAL: 2, POND: 3, SEA: 4 };
export const FLAG_OUT = 8;      // edge cell that drains at normal depth
export const FLAG_IN = 16;      // cell that receives the river inflow
export const DEFAULTS = { alpha: 0.5, hDry: 1e-3, frMax: 1.5, frHmin: 0.1, dtMax: 10, outSlope: 2e-4 };

/* ── hydrograph and tide ─────────────────────────────────────────────── */

const ramp = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * x));

/** River inflow [m³/s] at time t [s].  s: {base, peak, lead, rise, hold, fall} (hours). */
export function inflowAt(s, t) {
  const h = t / 3600;
  const a = h - s.lead;
  let w;
  if (a <= s.rise) w = ramp(a / Math.max(s.rise, 1e-6));
  else if (a <= s.rise + s.hold) w = 1;
  else w = 1 - ramp((a - s.rise - s.hold) / Math.max(s.fall, 1e-6));
  return s.base + (s.peak - s.base) * w;
}

/** Sea level [m above mean sea level] at time t [s].  s: {sea, tideRange, tidePeriod (h)}. */
export function seaAt(s, t) {
  if (!s.tideRange) return s.sea;
  return s.sea + 0.5 * s.tideRange * Math.sin((2 * Math.PI * t) / (s.tidePeriod * 3600));
}

/** Rain rate [m/s] at time t [s].  s: {rain (mm/h), rainStart, rainHours}. */
export function rainAt(s, t) {
  const h = t / 3600;
  return s.rain > 0 && h >= s.rainStart && h < s.rainStart + s.rainHours ? s.rain / 3.6e6 : 0;
}

export const scenarioEnd = (s) => (s.lead + s.rise + s.hold + s.fall + (s.tail ?? 12)) * 3600;

/* ── the grid the solver runs on ─────────────────────────────────────── */

/**
 * Decode the shipped rasters (15 m) into plain arrays.
 * terrain, cover: Uint8 RGBA pixels (nx*ny*4).  glo30: RGBA pixels of the 30 m grid or null.
 */
export function decodeTerrain(meta, terrain, cover, glo30) {
  const { nx, ny } = meta;
  const n = nx * ny;
  const off = meta.encoding.offset, sc = meta.encoding.scale;
  const z = new Float32Array(n), shape = new Float32Array(n);
  const code = new Uint8Array(n), bld = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    z[i] = ((terrain[p] << 8) | terrain[p + 1]) / sc - off;
    shape[i] = terrain[p + 2] / 255;
    code[i] = cover[p];
    bld[i] = cover[p + 1];
  }
  let zg = null;
  if (glo30) {
    const m = (nx / 2) * (ny / 2);
    zg = new Float32Array(m);
    for (let i = 0, p = 0; i < m; i++, p += 4) zg[i] = ((glo30[p] << 8) | glo30[p + 1]) / sc - off;
  }
  return { nx, ny, cell: meta.cell, z, shape, code, bld, glo30: zg };
}

const manningOf = (meta, c) => (c <= 4 ? meta.kinds[c]?.n : meta.covers[c]?.n) ?? 0.05;

/**
 * Build the model at 15, 30 or 60 m.
 * opts: {res, dem: 'gem15' | 'glo30', depth}  depth = channel depth cut below the
 * filled water surface [m] (0 keeps the filled surface as the river bed).
 * Returns {nx, ny, dx, factor, surf, shape, kind, n, bld, cells15} where surf is
 * the ground, or the filled water surface in water cells.
 */
export function buildGrid(meta, src, opts) {
  const F = Math.round(opts.res / src.cell);
  const nx = src.nx / F, ny = src.ny / F, N = nx * ny;
  const surf = new Float32Array(N), shape = new Float32Array(N), nman = new Float32Array(N);
  const kind = new Uint8Array(N), bld = new Uint16Array(N);
  for (let R = 0; R < ny; R++) {
    for (let C = 0; C < nx; C++) {
      const cnt = [0, 0, 0, 0, 0];
      let zLand = 0, nLand = 0, zWat = 0, sWat = 0, sTop = 0, b = 0;
      for (let dr = 0; dr < F; dr++) {
        let i = (R * F + dr) * src.nx + C * F;
        for (let dc = 0; dc < F; dc++, i++) {
          const c = src.code[i];
          const k = c <= 4 ? c : 0;
          cnt[k]++;
          b += src.bld[i];
          if (k === 0) { zLand += src.z[i]; nLand += manningOf(meta, c); }
          else if (k !== 4) { zWat += src.z[i]; sWat += src.shape[i]; if (src.shape[i] > sTop) sTop = src.shape[i]; }
        }
      }
      // A coarse cell is water when a quarter of it is, or when the middle of a channel
      // runs through it: a 100 m river must not fall between 60 m cells.  Its channel
      // shape is the mean over the whole cell, which keeps the cross-section area, and
      // at least half the mid-channel shape where the channel steps diagonally through.
      const j = R * nx + C, wat = cnt[1] + cnt[2] + cnt[3], all = F * F;
      bld[j] = b;
      if (cnt[4] >= all / 2 && cnt[4] >= wat) {
        kind[j] = KIND.SEA; surf[j] = meta.sea_bed; nman[j] = meta.kinds[4].n;
      } else if (wat >= all / 4 || sTop >= 0.5 || (wat > 0 && cnt[0] === 0)) {
        const k = cnt[1] >= cnt[2] && cnt[1] >= cnt[3] ? 1 : cnt[2] >= cnt[3] ? 2 : 3;
        kind[j] = k; surf[j] = zWat / wat; shape[j] = Math.max(sWat / all, sTop >= 0.5 ? 0.5 * sTop : 0); nman[j] = meta.kinds[k].n;
      } else {
        kind[j] = KIND.LAND; surf[j] = zLand / cnt[0]; nman[j] = nLand / cnt[0];
      }
    }
  }
  if (opts.dem === 'glo30' && src.glo30) {
    // Same water mask and roughness, Copernicus GLO-30 heights (30 m) instead of GEM-15.
    const f = F / 2, gx = src.nx / 2;
    for (let R = 0; R < ny; R++) for (let C = 0; C < nx; C++) {
      const j = R * nx + C;
      if (kind[j] === KIND.SEA) continue;
      let s = 0;
      for (let dr = 0; dr < f; dr++) for (let dc = 0; dc < f; dc++) s += src.glo30[(R * f + dr) * gx + C * f + dc];
      surf[j] = s / (f * f);
    }
  }
  return { nx, ny, dx: opts.res, factor: F, surf, shape, kind, n: nman, bld };
}

/**
 * Water to start from at a given sea level: the sea filled to it, and the
 * river standing no lower than the sea it joins.  (Starting with the sea empty
 * or a step at the mouth sends a shock up the estuary.)
 */
export function startDepth(model, seaLevel = 0) {
  const h = Float32Array.from(model.h0);
  for (let i = 0; i < h.length; i++) {
    const k = model.code[i] & 7;
    if (k === KIND.SEA || k === KIND.RIVER) h[i] = Math.max(h[i], seaLevel - model.z[i]);
  }
  return h;
}

/**
 * Bed, starting water and boundary flags for a grid.
 * Returns {z, h0, code, inflowCells} : code = kind | FLAG_OUT | FLAG_IN.
 */
export function buildModel(meta, grid, opts) {
  const { nx, ny, factor: F } = grid;
  const N = nx * ny, depth = Math.max(0, opts.depth ?? 0);
  const z = new Float32Array(N), h0 = new Float32Array(N), code = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const k = grid.kind[i];
    const cut = k === KIND.RIVER || k === KIND.CANAL ? depth * grid.shape[i] : 0;
    z[i] = grid.surf[i] - cut;
    h0[i] = cut;
    code[i] = k;
  }
  // Inflow: the river cells where the Sebou enters the box.
  const inf = meta.inflow;
  const r0 = Math.floor(inf.rows[0] / F), r1 = Math.max(r0 + 1, Math.ceil(inf.rows[1] / F));
  const c0 = Math.floor(inf.cols[0] / F), c1 = Math.max(c0 + 1, Math.ceil(inf.cols[1] / F));
  let inflowCells = 0;
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) {
    const i = r * nx + c;
    if (grid.kind[i] === KIND.RIVER) { code[i] |= FLAG_IN; inflowCells++; }
  }
  if (!inflowCells) {                       // coarse grid: take the lowest cell of the patch
    let best = -1;
    for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) {
      const i = r * nx + c;
      if (best < 0 || z[i] < z[best]) best = i;
    }
    code[best] |= FLAG_IN; inflowCells = 1;
  }
  // Open edges: water leaves at normal depth, except on the north edge near the inflow
  // (the river comes in there) and in the sea (a fixed water level instead).
  const guard = Math.ceil(1500 / grid.dx), cm = (c0 + c1) >> 1;
  const open = (i, wall) => { if (grid.kind[i] !== KIND.SEA && !wall) code[i] |= FLAG_OUT; };
  for (let c = 0; c < nx; c++) { open(c, Math.abs(c - cm) <= guard); open((ny - 1) * nx + c, false); }
  for (let r = 0; r < ny; r++) { open(r * nx, false); open(r * nx + nx - 1, r < guard && nx - 1 - cm <= guard); }
  return { z, h0, code, inflowCells };
}

/* ── reference solver (CPU) ──────────────────────────────────────────── */

export class FloodCPU {
  /**
   * z, n: bed [m] and Manning's n; code: kind | flags; h0: starting depth.
   * Arrays are row-major, row 0 at the north.  Float64 state.
   */
  constructor({ nx, ny, dx, z, n, code, h0, params = {} }) {
    Object.assign(this, DEFAULTS, params);
    this.nx = nx; this.ny = ny; this.dx = dx;
    const N = (this.N = nx * ny);
    this.z = Float64Array.from(z);
    this.n = Float64Array.from(n);
    this.code = code;
    this.h = h0 ? Float64Array.from(h0) : new Float64Array(N);
    this.qE = new Float64Array(N); this.qS = new Float64Array(N);     // face fluxes [m²/s]
    this.qEn = new Float64Array(N); this.qSn = new Float64Array(N);
    this.qOut = new Float64Array(N);                                  // edge outflow [m²/s]
    this.f = new Float64Array(N);
    this.hMax = Float64Array.from(this.h);
    this.vMax = new Float64Array(N);
    this.sea = new Uint8Array(N); this.out = []; this.inflow = [];
    for (let i = 0; i < N; i++) {
      if ((code[i] & 7) === KIND.SEA) this.sea[i] = 1;
      if (code[i] & FLAG_OUT) this.out.push(i);
      if (code[i] & FLAG_IN) this.inflow.push(i);
    }
    this.t = 0; this.steps = 0; this.dtLast = 0;
    this.vIn = 0; this.vOut = 0; this.vSea = 0; this.vRain = 0;
    this.v0 = this.volume();
    this.hTop = this.deepest();
  }

  deepest() {
    let m = 0;
    const { h, sea } = this;
    for (let i = 0; i < this.N; i++) if (!sea[i] && h[i] > m) m = h[i];
    return m;
  }

  /** Water held outside the sea [m³]. */
  volume() {
    let s = 0;
    const { h, sea } = this;
    for (let i = 0; i < this.N; i++) if (!sea[i]) s += h[i];
    return s * this.dx * this.dx;
  }

  timeStep() {
    return this.hTop > this.hDry ? Math.min(this.dtMax, (this.alpha * this.dx) / Math.sqrt(G * this.hTop)) : this.dtMax;
  }

  /** One step.  force: {q: inflow [m³/s], sea: level [m], rain: [m/s]}. */
  step(dt, force) {
    const { nx, ny, N, dx, z, n, h, qE, qS, qEn, qSn, qOut, f, sea, hDry, frMax, frHmin } = this;
    // 1. face fluxes (a face between two dry cells carries nothing: skip the arithmetic;
    //    half the dry depth keeps the skip clear of rounding in _face)
    const skip = 0.5 * hDry;
    for (let r = 0; r < ny; r++) {
      for (let c = 0, i = r * nx; c < nx; c++, i++) {
        const dry = h[i] <= skip;
        let q = 0;
        if (c < nx - 1 && !(dry && h[i + 1] <= skip) && !(sea[i] && sea[i + 1])) q = this._face(i, i + 1, qE[i], dt);
        qEn[i] = q;
        q = 0;
        if (r < ny - 1 && !(dry && h[i + nx] <= skip) && !(sea[i] && sea[i + nx])) q = this._face(i, i + nx, qS[i], dt);
        qSn[i] = q;
      }
    }
    // 2. open edges drain at normal depth
    const rootS = Math.sqrt(this.outSlope);
    for (const i of this.out) qOut[i] = h[i] > hDry ? (Math.pow(h[i], 5 / 3) * rootS) / n[i] : 0;
    // 3. no cell gives more than it holds
    const k = dt * dx, cellArea = dx * dx;
    for (let r = 0; r < ny; r++) {
      for (let c = 0, i = r * nx; c < nx; c++, i++) {
        const out = (Math.max(qEn[i], 0) + (c > 0 ? Math.max(-qEn[i - 1], 0) : 0)
          + Math.max(qSn[i], 0) + (r > 0 ? Math.max(-qSn[i - nx], 0) : 0) + qOut[i]) * k;
        const vol = h[i] * cellArea;
        f[i] = out > vol ? vol / out : 1;
      }
    }
    for (let r = 0; r < ny; r++) {
      for (let c = 0, i = r * nx; c < nx; c++, i++) {
        const a = qEn[i];
        if (a > 0) qEn[i] = a * f[i]; else if (a < 0) qEn[i] = a * f[i + 1];
        const b = qSn[i];
        if (b > 0) qSn[i] = b * f[i]; else if (b < 0) qSn[i] = b * f[i + nx];
      }
    }
    let vOut = 0;
    for (const i of this.out) { qOut[i] *= f[i]; vOut += qOut[i]; }
    this.vOut += vOut * k;
    // 4. depth
    const a = dt / dx;
    const { hMax, vMax } = this;
    for (let r = 0; r < ny; r++) {
      for (let c = 0, i = r * nx; c < nx; c++, i++) {
        const qW = c > 0 ? qEn[i - 1] : 0, qN = r > 0 ? qSn[i - nx] : 0;
        let hn = h[i] + a * (qW - qEn[i] + qN - qSn[i] - qOut[i]);
        if (hn < 0) hn = 0;
        h[i] = hn;
        if (hn >= 0.1 && !sea[i]) {
          const ux = 0.5 * (qW + qEn[i]), uy = 0.5 * (qN + qSn[i]);
          const v = Math.sqrt(ux * ux + uy * uy) / hn;
          if (v > vMax[i]) vMax[i] = v;
        }
      }
    }
    // 5. sources: river inflow, rain; the sea is held at its level
    if (force.q > 0 && this.inflow.length) {
      const add = (force.q * dt) / (this.inflow.length * cellArea);
      for (const i of this.inflow) h[i] += add;
      this.vIn += force.q * dt;
    }
    const rain = force.rain > 0 ? force.rain * dt : 0;
    let top = 0, vSea = 0, wetRain = 0;
    for (let i = 0; i < N; i++) {
      if (sea[i]) {
        const hs = Math.max(0, force.sea - z[i]);
        vSea += h[i] - hs;
        h[i] = hs;
      } else {
        if (rain) { h[i] += rain; wetRain++; }
        if (h[i] > top) top = h[i];
        if (h[i] > hMax[i]) hMax[i] = h[i];
      }
    }
    this.vSea += vSea * cellArea;
    this.vRain += wetRain * rain * cellArea;
    this.hTop = top;
    const t1 = qE; this.qE = qEn; this.qEn = t1;
    const t2 = qS; this.qS = qSn; this.qSn = t2;
    this.t += dt; this.steps++; this.dtLast = dt;
  }

  _face(i, j, q0, dt) {
    const { z, h, n, dx, hDry } = this;
    const zl = z[i], zr = z[j], el = zl + h[i], er = zr + h[j];
    const hf = Math.max(el, er) - Math.max(zl, zr);
    if (hf <= hDry) return 0;
    const nf = 0.5 * (n[i] + n[j]);
    let q = (q0 - (G * hf * dt * (er - el)) / dx) / (1 + (G * dt * nf * nf * Math.abs(q0)) / Math.pow(hf, 7 / 3));
    if (hf >= this.frHmin) {
      const qm = this.frMax * hf * Math.sqrt(G * hf);
      if (q > qm) q = qm; else if (q < -qm) q = -qm;
    }
    return q;
  }

  /** Advance to tEnd [s]; forceAt(t) gives the forcing at time t. */
  advance(tEnd, forceAt, maxSteps = Infinity) {
    let n = 0;
    while (this.t < tEnd - 1e-9 && n < maxSteps) {
      let dt = this.timeStep();
      if (this.t + dt > tEnd) dt = tEnd - this.t;
      this.step(dt, forceAt(this.t + 0.5 * dt));
      n++;
    }
    return n;
  }

  /** (storage change - (in - out)) / water moved. */
  massError() {
    const d = this.volume() - this.v0 - (this.vIn + this.vRain - this.vOut - this.vSea);
    return d / Math.max(this.vIn + this.vRain + Math.abs(this.vSea), 1e-9);
  }

  speedAt(i) {
    const { nx, qE, qS, h } = this;
    if (h[i] < 0.01) return 0;
    const c = i % nx;
    const ux = 0.5 * ((c > 0 ? qE[i - 1] : 0) + qE[i]), uy = 0.5 * ((i >= nx ? qS[i - nx] : 0) + qS[i]);
    return Math.hypot(ux, uy) / h[i];
  }
}

/* ── summaries used by the app (CPU path) ────────────────────────────── */

export const WET = 0.1;         // a land cell counts as flooded from 10 cm
export const DEEP = 0.3;        // a building counts as reached from 30 cm in its cell

export function summarise(sim, grid) {
  const { h, hMax, sea, code, N, dx } = sim;
  const { vMax } = sim;
  let area = 0, vol = 0, bld = 0, ever = 0, deepest = 0, all = 0, high = 0;
  for (let i = 0; i < N; i++) {
    if (sea[i]) continue;
    all += h[i];
    if ((code[i] & 7) !== KIND.LAND) continue;
    if (hMax[i] >= 1 || vMax[i] >= 1) high++;
    if (h[i] >= WET) { area++; vol += h[i]; if (h[i] > deepest) deepest = h[i]; }
    if (h[i] >= DEEP) bld += grid.bld[i];
    if (hMax[i] >= WET) ever++;
  }
  const a = dx * dx;
  return { area: area * a, volume: vol * a, buildings: bld, everArea: ever * a, stored: all * a, deepest, hTop: sim.hTop, highArea: high * a };
}
