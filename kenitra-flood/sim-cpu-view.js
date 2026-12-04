/* Kenitra flood simulator: the reference solver with a 2D-canvas picture.
 * Used when the browser cannot run the GPU solver (no WebGL2 float targets).
 * Same interface as FloodGPU in sim-gpu.js.
 */

import { FloodCPU, KIND, WET, summarise } from './sim-core.js';

const HAZARD = [[74, 189, 156], [242, 184, 59], [224, 62, 91]];

export class FloodCPUView {
  constructor(canvas, args) {
    this.kindName = 'cpu';
    this.canvas = canvas;
    this.args = args;
    this.nx = args.nx; this.ny = args.ny; this.dx = args.dx; this.N = args.nx * args.ny;
    canvas.width = args.nx; canvas.height = args.ny;
    this.ctx = canvas.getContext('2d');
    this.img = this.ctx.createImageData(args.nx, args.ny);
    this.view = { mode: 0, terrain: 0, waterAlpha: 0.86, ramp: null };
    this.tWet = new Float32Array(this.N);
    this._terrain();
    this.reset(args.h0);
  }

  reset(h0) {
    this.sim = new FloodCPU({ ...this.args, h0 });
    this.tWet.fill(-1);
  }

  get t() { return this.sim.t; }
  get steps() { return this.sim.steps; }
  get vIn() { return this.sim.vIn; }
  get dtLast() { return this.sim.dtLast; }
  get hTop() { return this.sim.hTop; }
  timeStep() { return this.sim.timeStep(); }

  advance(tEnd, forceAt, maxSteps) {
    const n = this.sim.advance(tEnd, forceAt, maxSteps);
    const { h, code } = this.sim, t = this.sim.t, tw = this.tWet;
    for (let i = 0; i < this.N; i++) if (tw[i] < 0 && h[i] >= WET && (code[i] & 7) !== KIND.SEA) tw[i] = t;
    return n;
  }

  stats() { return summarise(this.sim, { bld: this.args.bld }); }

  probe(i) {
    const s = this.sim;
    return { h: s.h[i], hMax: s.hMax[i], vMax: s.vMax[i], tWet: this.tWet[i] };
  }

  flowSouth(r, c0, c1) {
    let q = 0;
    for (let c = c0; c <= c1; c++) q += this.sim.qS[r * this.nx + c];
    return q * this.dx;
  }

  _terrain() {
    const { nx, ny, z, code, dx } = this.args, t = (this.base = new Uint8ClampedArray(this.N * 3));
    const surf = (r, c) => {
      const i = Math.min(ny - 1, Math.max(0, r)) * nx + Math.min(nx - 1, Math.max(0, c));
      return (code[i] & 7) === KIND.SEA ? 0 : z[i];
    };
    for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
      const i = r * nx + c;
      if ((code[i] & 7) === KIND.SEA) { t[3 * i] = 13; t[3 * i + 1] = 20; t[3 * i + 2] = 32; continue; }
      const gx = ((surf(r, c + 1) - surf(r, c - 1)) / (2 * dx)) * 6, gy = ((surf(r - 1, c) - surf(r + 1, c)) / (2 * dx)) * 6;
      const len = Math.hypot(gx, gy, 1);
      const sh = Math.max(0, (0.6 * gx - 0.6 * gy + 0.55) / (len * 1.0124));
      const e = Math.min(1, Math.max(0, z[i] / 60)), k = 0.45 + 0.95 * sh;
      const mix = (a, b, m) => a + (b - a) * m;
      const lo = [0.105, 0.135, 0.13], mid = [0.23, 0.245, 0.205], hi = [0.42, 0.395, 0.33];
      for (let j = 0; j < 3; j++) t[3 * i + j] = 255 * k * (e < 0.2 ? mix(lo[j], mid[j], e / 0.2) : mix(mid[j], hi[j], (e - 0.2) / 0.8));
    }
  }

  render() {
    const { h, hMax, code } = this.sim, v = this.view, px = this.img.data, R = v.ramp;
    const ramp = (x, out) => {
      x = Math.min(1, Math.max(0, x)) * 5;
      const k = Math.min(4, Math.floor(x)), f = x - k;
      for (let j = 0; j < 3; j++) out[j] = 255 * (R[3 * k + j] + (R[3 * k + 3 + j] - R[3 * k + j]) * f);
    };
    const col = [0, 0, 0];
    for (let i = 0, p = 0; i < this.N; i++, p += 4) {
      const kind = code[i] & 7;
      let a = 0;
      if (kind === KIND.SEA) { col[0] = 18; col[1] = 28; col[2] = 46; a = 0.55; }
      else if (kind !== KIND.LAND && v.mode !== 3) {
        const m = Math.min(1, (v.mode === 1 ? hMax[i] : h[i]) / 8);
        col[0] = 41 - 18 * m; col[1] = 77 - 28 * m; col[2] = 117 - 33 * m; a = 0.92;
      } else {
        const d = v.mode === 1 ? hMax[i] : h[i];
        if (v.mode <= 1) { if (d >= 0.03) { ramp(Math.sqrt(d / 4), col); a = Math.min(1, (d - 0.03) / 0.09); } }
        else if (v.mode === 2) {
          if (d >= WET) { const s = this.sim.speedAt(i); const c = d >= 1 || s >= 1 ? HAZARD[2] : d >= 0.5 || s >= 0.5 ? HAZARD[1] : HAZARD[0]; col[0] = c[0]; col[1] = c[1]; col[2] = c[2]; a = 1; }
        } else if (v.mode === 3) { if (d >= 0.05) { ramp(this.sim.speedAt(i) / 2.5, col); a = 1; } }
        else if (this.tWet[i] >= 0 && hMax[i] >= WET) { ramp(1 - this.tWet[i] / Math.max(this.sim.t, 1), col); a = 1; }
        a *= v.waterAlpha;
      }
      const b = v.terrain;
      // source-over of the water on the terrain picture; canvas pixels are not premultiplied
      const oa = a + b * (1 - a);
      if (oa <= 0) { px[p + 3] = 0; continue; }
      for (let j = 0; j < 3; j++) px[p + j] = (col[j] * a + this.base[3 * i + j] * b * (1 - a)) / oa;
      px[p + 3] = 255 * oa;
    }
    this.ctx.putImageData(this.img, 0, 0);
  }

  dispose() {}
}
