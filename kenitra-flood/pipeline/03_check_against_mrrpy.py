"""
03_check_against_mrrpy.py

Checks the simulator's flow solver against MRRpy's own 2D flood solver.

The browser solver (kenitra-flood/sim-core.js, mirrored on the GPU in
sim-gpu.js) follows the scheme of MRRpy.core.inundation.solver2d.  This
script cuts a piece of the Kenitra terrain (the Sebou loop around the city),
sends the same flood through MRRpy's Flood2D and through sim-core.js (run
with Node), and compares the water depths cell by cell.

Run 01_build_terrain.py first.  Requirements: MRRpy, numba, numpy; node.
"""

import json
import os
import subprocess
import sys

import numpy as np
from MRRpy.core.inundation.solver2d import Flood2D

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.environ.get("KENITRA_CACHE", os.path.join(HERE, ".cache"))
CASE = os.path.join(CACHE, "mrrpy_case")
ROWS, COLS = (1130, 1470), (760, 1100)        # 5.1 km x 5.1 km at 15 m around Kenitra
DEPTH = 4.0                                   # channel cut below the filled surface [m]
Q = 3500.0                                    # the February 2010 peak [m3/s]
T_END = 3 * 3600.0
OUT_SLOPE = 2e-4
N_LAND = {10: 0.15, 20: 0.10, 30: 0.04, 40: 0.06, 50: 0.08, 60: 0.03, 90: 0.05}
N_WATER = {1: 0.030, 2: 0.035, 3: 0.035, 4: 0.025}


def main():
    t = np.load(os.path.join(CACHE, "terrain.npz"))
    sl = (slice(*ROWS), slice(*COLS))
    kind, cover, shape = t["kind"][sl], t["cover"][sl], t["shape"][sl]
    cut = np.where(np.isin(kind, (1, 2)), DEPTH * shape, 0.0)
    z = t["z"][sl].astype(np.float64) - cut
    h0 = cut.astype(np.float64)
    n = np.full(z.shape, 0.05)
    for c, v in {**N_LAND, **N_WATER}.items():
        n[cover == c] = v
    ny, nx = z.shape
    dist = np.where(kind == 1, t["dist"][sl], -np.inf)
    src = (kind == 1) & (dist > dist.max() - 120.0)       # the upstream end of the river in the cut
    code = kind.astype(np.uint8)
    code[src] |= 16
    out_cells = [(ny - 1, c, "S", OUT_SLOPE) for c in range(1, nx - 1)]
    out_cells += [(r, 0, "W", OUT_SLOPE) for r in range(1, ny - 1)]
    for r, c, _, _ in out_cells:
        code[r, c] |= 8

    os.makedirs(CASE, exist_ok=True)
    for name, arr in (("z.f64", z), ("n.f64", n), ("h0.f64", h0)):
        np.ascontiguousarray(arr, dtype=np.float64).tofile(os.path.join(CASE, name))
    code.tofile(os.path.join(CASE, "code.u8"))
    with open(os.path.join(CASE, "case.json"), "w") as f:
        json.dump({"nx": nx, "ny": ny, "dx": 15.0, "q": Q, "t_end": T_END, "out_slope": OUT_SLOPE}, f)

    m = Flood2D(z, n, 15.0, h0=h0)
    m.set_outflow(out_cells)
    idx = np.flatnonzero(src.ravel())
    m.set_sources(idx, np.array([0.0, T_END]), np.full((2, idx.size), Q / idx.size))
    m.run_until(T_END)
    print(f"MRRpy   : {m.steps} steps, volume {m.volume():.0f} m3, out {m.v_out:.0f} m3, "
          f"mass error {m.mass_error():.2e}")

    js = subprocess.run(["node", os.path.join(HERE, "..", "tests", "run_case.js"), CASE],
                        check=True, capture_output=True, text=True)
    r = json.loads(js.stdout.strip().splitlines()[-1])
    print(f"sim-core: {r['steps']} steps, volume {r['volume']:.0f} m3, out {r['v_out']:.0f} m3, "
          f"mass error {r['mass_error']:.2e}")
    h_js = np.fromfile(os.path.join(CASE, "h_js.f64")).reshape(ny, nx)
    d = np.abs(h_js - m.h)
    wet = (m.h > 0.1) | (h_js > 0.1)
    flooded_m = (m.h > 0.1) & (kind == 0)
    flooded_j = (h_js > 0.1) & (kind == 0)
    res = {
        "case": {"cells": int(nx * ny), "cell_m": 15.0, "inflow_m3s": Q, "hours": T_END / 3600.0,
                 "channel_depth_m": DEPTH},
        "mrrpy_version": __import__("importlib.metadata").metadata.version("MRRpy"),
        "steps": {"mrrpy": int(m.steps), "simcore": int(r["steps"])},
        "max_depth_difference_m": float(d.max()),
        "mean_depth_difference_wet_m": float(d[wet].mean()),
        "flooded_cells": {"mrrpy": int(flooded_m.sum()), "simcore": int(flooded_j.sum())},
        "mass_error": {"mrrpy": float(m.mass_error()), "simcore": float(r["mass_error"])},
    }
    print(json.dumps(res, indent=1))
    with open(os.path.join(HERE, "..", "data", "check_mrrpy.json"), "w") as f:
        json.dump(res, f, indent=1)
    if res["max_depth_difference_m"] > 1e-3:
        sys.exit("the two solvers disagree by more than 1 mm")


if __name__ == "__main__":
    main()
