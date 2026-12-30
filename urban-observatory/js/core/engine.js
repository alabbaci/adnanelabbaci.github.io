/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Safe JSON formula DSL evaluator — JS port of prototype/formula_runner.py rules.
   Ops: value, add, subtract, multiply, divide, round, completeness_pct.
   Missing values are NEVER treated as zero: any missing operand (except inside
   completeness_pct) blocks the indicator. Quality propagates as worst-of-inputs. */

const QUALITY_RANK = { validated: 0, estimated: 1, pending: 2, missing: 3 };

/* a meta indicator measures the data process (how complete the inputs are), not the city */
export const isMeta = (ind) => JSON.stringify(ind?.formula?.expression || "").includes("completeness_pct");

/* The variables a city's program asks for, per value slice (store.cityView registers them).
   completeness_pct counts only those: a variable no indicator of the program uses is not
   missing data. A slice with nothing registered counts every input, as before. */
const REQUIRED = new WeakMap();
export function setRequired(values, ids) {
  if (values && typeof values === "object") REQUIRED.set(values, ids);
}

class MissingVar {
  constructor(ids) { this.ids = ids; }
}

function resolveRef(ref, values, used, missing) {
  const rec = values[ref];
  used.add(ref);
  if (!rec || rec.value === null || rec.value === undefined || rec.quality === "missing") {
    missing.add(ref);
    return null;
  }
  return rec.value;
}

function evalNode(node, values, used, missing) {
  if (typeof node === "number") return node;
  if (typeof node === "string") return resolveRef(node, values, used, missing);
  if (!node || typeof node !== "object") return null;

  const { op, args = [] } = node;

  if (op === "completeness_pct") {
    const scope = REQUIRED.get(values);
    const inScope = scope ? args.filter((ref) => scope.has(ref)) : args;
    const refs = inScope.length ? inScope : args;
    let ok = 0;
    for (const ref of refs) {
      used.add(ref);
      const rec = values[ref];
      if (rec && rec.value !== null && rec.value !== undefined && rec.quality !== "missing") ok += 1;
    }
    return refs.length ? (ok / refs.length) * 100 : 0;
  }

  const vals = args.map((a) => evalNode(a, values, used, missing));
  if (vals.some((v) => v === null)) return null;

  switch (op) {
    case "value": return vals[0];
    case "add": return vals.reduce((a, b) => a + b, 0);
    case "subtract": return vals[0] - vals[1];
    case "multiply": return vals.reduce((a, b) => a * b, 1);
    case "divide": return vals[1] === 0 ? null : vals[0] / vals[1];
    case "round": return Number(vals[0].toFixed(vals[1] ?? 0));
    default: return null;
  }
}

export function computeIndicator(ind, cityValues) {
  if (!ind.formula || !ind.formula.expression) {
    return { id: ind.id, status: "not_computable", value: null, quality: null, missing: [], used: [] };
  }
  const used = new Set();
  const missing = new Set();
  const value = evalNode(ind.formula.expression, cityValues, used, missing);

  if (value === null) {
    return { id: ind.id, status: "missing_variables", value: null, quality: "missing", missing: [...missing], used: [...used] };
  }

  let worst = "validated";
  for (const ref of used) {
    const q = cityValues[ref]?.quality || "missing";
    if (missing.has(ref)) continue; // completeness formula tolerates missing inputs
    if ((QUALITY_RANK[q] ?? 3) > QUALITY_RANK[worst]) worst = q;
  }
  return { id: ind.id, status: "computed", value, quality: worst, missing: [...missing], used: [...used] };
}

/* Full city computation summary used by dashboards. */
export function computeCity(c, catalogIndex) {
  const results = [];
  const qualityCounts = { validated: 0, estimated: 0, pending: 0, missing: 0 };
  const missingVars = new Set();
  let computable = 0;
  let computed = 0;

  for (const pid of c.program) {
    const ind = catalogIndex(pid);
    if (!ind) continue;
    const res = computeIndicator(ind, c.values);
    res.indicator = ind;
    results.push(res);
    if (res.status !== "not_computable") computable += 1;
    if (res.status === "computed") computed += 1;
    for (const m of res.missing) missingVars.add(m);
  }

  for (const rec of Object.values(c.values)) {
    const q = rec?.quality || "missing";
    if (q in qualityCounts) qualityCounts[q] += 1;
  }

  // domain rollup
  const domains = new Map();
  for (const res of results) {
    const d = res.indicator.domain;
    if (!domains.has(d)) domains.set(d, { domain: d, total: 0, computed: 0 });
    const g = domains.get(d);
    g.total += 1;
    if (res.status === "computed") g.computed += 1;
  }

  // agency rollup
  const agencyStats = new Map();
  for (const a of c.agencies) agencyStats.set(a.id, { agency: a, total: 0, done: 0 });
  for (const [vid, asg] of Object.entries(c.assignments)) {
    if (!asg.agency_id || !agencyStats.has(asg.agency_id)) continue;
    const g = agencyStats.get(asg.agency_id);
    g.total += 1;
    const rec = c.values[vid];
    if (rec && rec.value !== null && rec.value !== undefined && rec.quality !== "missing") g.done += 1;
  }

  const completeness = computable ? Math.round((computed / computable) * 100) : 0;
  return {
    results,
    computable,
    computed,
    completeness,
    qualityCounts,
    missingVars: [...missingVars],
    domains: [...domains.values()],
    agencyStats: [...agencyStats.values()],
  };
}

/* Target progress: 0..1 clamped, or null when not measurable. */
export function targetProgress(target, current) {
  if (!target || current === null || current === undefined) return null;
  const { baseline_value: b, target_value: t, target_min: lo, target_max: hi, direction } = target;
  if (direction === "target_band" && lo !== null && hi !== null) {
    if (current >= lo && current <= hi) return 1;
    const ref = current < lo ? lo : hi;
    const span = Math.abs(ref - (b ?? current)) || 1;
    return Math.max(0, 1 - Math.abs(current - ref) / span);
  }
  if (b === null || t === null || b === t) return null;
  const p = direction === "lower_is_better" ? (b - current) / (b - t) : (current - b) / (t - b);
  return Math.max(0, Math.min(1, p));
}
