/* Runs a flood on the whole Kenitra model with the reference solver (no browser).
 *   node tests/run_scenario.js res=60 depth=5 base=300 peak=3500 lead=6 rise=12 hold=24 fall=24 tail=12 dem=gem15
 * Prints the flooded area, the volume and the water level at the gauges over time.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readPng } from './png.js';
import { decodeTerrain, buildGrid, buildModel, startDepth, FloodCPU, inflowAt, seaAt, rainAt, scenarioEnd, summarise } from '../sim-core.js';

const data = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'data');
const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const num = (k, d) => (arg[k] === undefined ? d : Number(arg[k]));
const s = { base: num('base', 300), peak: num('peak', 3500), lead: num('lead', 3), rise: num('rise', 12), hold: num('hold', 24),
  fall: num('fall', 24), tail: num('tail', 12), sea: num('sea', 0), tideRange: num('tide', 0), tidePeriod: 12.42,
  rain: num('rain', 0), rainStart: num('rainStart', 0), rainHours: num('rainHours', 6) };
const res = num('res', 60), depth = num('depth', 6), dem = arg.dem || 'gem15';

const meta = JSON.parse(readFileSync(join(data, 'meta.json'), 'utf8'));
const ctx = JSON.parse(readFileSync(join(data, 'context.json'), 'utf8'));
const src = decodeTerrain(meta, readPng(join(data, 'terrain.png')).data, readPng(join(data, 'cover.png')).data, readPng(join(data, 'glo30.png')).data);
const grid = buildGrid(meta, src, { res, dem });
const model = buildModel(meta, grid, { depth });
const sim = new FloodCPU({ nx: grid.nx, ny: grid.ny, dx: grid.dx, z: model.z, n: grid.n, code: model.code, h0: startDepth(model, seaAt(s, 0)) });
const gauges = (ctx.gauges || []).map((g) => ({ ...g, i: Math.floor(g.row / grid.factor) * grid.nx + Math.floor(g.col / grid.factor) }));
const force = (t) => ({ q: inflowAt(s, t), sea: seaAt(s, t), rain: rainAt(s, t) });
const end = scenarioEnd(s), every = num('every', 6) * 3600;
console.log(`grid ${grid.nx} x ${grid.ny} at ${res} m, ${dem}, channel depth ${depth} m, inflow cells ${model.inflowCells}`);
console.log(['hour', 'Q', 'sea', 'area_km2', 'vol_Mm3', 'bld', ...gauges.map((g) => g.id)].join('\t'));
const t0 = Date.now();
for (let t = 0; t <= end + 1; t += every) {
  sim.advance(t, force);
  const m = summarise(sim, grid);
  console.log([(t / 3600).toFixed(0), inflowAt(s, t).toFixed(0), seaAt(s, t).toFixed(2), (m.area / 1e6).toFixed(2), (m.volume / 1e6).toFixed(1), m.buildings,
    ...gauges.map((g) => (sim.z[g.i] + sim.h[g.i]).toFixed(2))].join('\t'));
}
const m = summarise(sim, grid);
console.log(`steps ${sim.steps}, ${((Date.now() - t0) / 1000).toFixed(0)} s, mass error ${sim.massError().toExponential(2)}, ever flooded ${(m.everArea / 1e6).toFixed(2)} km2`);
if (arg.out) writeFileSync(arg.out, Buffer.from(Float32Array.from(sim.hMax).buffer));
