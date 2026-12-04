/* Runs the reference solver (sim-core.js) on a case written by
 * pipeline/03_check_against_mrrpy.py and writes the final depth back.
 *   node tests/run_case.js <case-dir>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FloodCPU } from '../sim-core.js';

const dir = process.argv[2];
const c = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8'));
const f64 = (name) => new Float64Array(readFileSync(join(dir, name)).buffer.slice(0));
const sim = new FloodCPU({
  nx: c.nx, ny: c.ny, dx: c.dx, z: f64('z.f64'), n: f64('n.f64'), h0: f64('h0.f64'),
  code: new Uint8Array(readFileSync(join(dir, 'code.u8'))), params: { outSlope: c.out_slope },
});
const t0 = Date.now();
sim.advance(c.t_end, () => ({ q: c.q, sea: 0, rain: 0 }));
writeFileSync(join(dir, 'h_js.f64'), Buffer.from(sim.h.buffer));
writeFileSync(join(dir, 'hmax_js.f64'), Buffer.from(sim.hMax.buffer));
console.log(JSON.stringify({
  steps: sim.steps, seconds: (Date.now() - t0) / 1000, volume: sim.volume(), v_in: sim.vIn,
  v_out: sim.vOut, mass_error: sim.massError(), h_top: sim.hTop,
}));
