"""VRPTW case (ORTEC / EURO-NeurIPS 2022 anchor) — reproducible results.

Two engines on the same problem class:
  * EXACT  — AMPL VRPTW MILP (model/vrptw.mod) solved to proven optimality by
    HiGHS on a tractable slice of a public Solomon instance.
  * HEURISTIC — PyVRP (the open-source Hybrid Genetic Search, the published SOTA
    baseline for this benchmark) on the full 100-customer instances.

Validation: PyVRP reaches AMPL's proven optimum on the slice, and reproduces the
published best-known solution (the committed *.sol) on the full instances.

Data: Solomon VRPTW instances (public benchmark, data/vrplib/), read via `vrplib`;
distances/times use the DIMACS convention (Euclidean x10, truncated) so every
number matches PyVRP and the published best-known solutions. The ORTEC/
EURO-NeurIPS 2022 dataset itself is CC BY-NC and is *cited*, not redistributed.

    python scripts/run_vrptw.py
"""
from __future__ import annotations

import json
import math
import time
from pathlib import Path

import numpy as np
import vrplib
from amplpy import AMPL

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "vrplib"
RESULTS = ROOT / "results"
MODEL = ROOT / "model" / "vrptw.mod"

FULL_INSTANCES = ["C101", "R101", "RC101"]  # full 100-customer Solomon instances
EXACT_INSTANCE = "R101"                     # slice this one for the exact solve
EXACT_M = 25                                # customers in the exact slice


def load(name: str):
    raw = vrplib.read_instance(str(DATA / f"{name}.vrp"))
    coord = np.asarray(raw["node_coord"], dtype=float)
    dem = np.asarray(raw["demand"], dtype=float)
    tw = np.asarray(raw["time_window"], dtype=float)
    st = raw["service_time"]
    svc = np.full(len(coord), float(st) if np.isscalar(st) else 0.0)
    if not np.isscalar(st):
        svc = np.asarray(st, dtype=float)
    svc[0] = 0.0
    return dict(coord=coord, dem=dem, tw=tw, svc=svc, Q=int(raw["capacity"]))


def dimacs(coord, a, b) -> int:
    return int(10 * math.hypot(coord[a][0] - coord[b][0], coord[a][1] - coord[b][1]))


def solve_exact(inst, m: int, tlim: int = 300):
    """AMPL VRPTW MILP on the first m customers; returns (obj, routes, solved, secs)."""
    coord, dem, tw, svc, Q = inst["coord"], inst["dem"], inst["tw"], inst["svc"], inst["Q"]
    N = list(range(m + 1))
    a = AMPL()
    a.eval("reset;")
    a.read(str(MODEL))
    a.get_parameter("n").set(m)
    a.get_parameter("Q").set(Q)
    a.get_parameter("K").set(m)
    a.get_parameter("q").set_values({i: float(dem[i]) for i in range(1, m + 1)})
    a.get_parameter("ea").set_values({i: float(tw[i][0] * 10) for i in N})   # DIMACS x10
    a.get_parameter("la").set_values({i: float(tw[i][1] * 10) for i in N})
    a.get_parameter("svc").set_values({i: float(svc[i] * 10) for i in N})
    a.get_parameter("d").set_values({(i, j): dimacs(coord, i, j) for i in N for j in N})
    a.get_parameter("bigM").set_values(
        {(i, j): float(tw[i][1] * 10 + svc[i] * 10 + dimacs(coord, i, j)) for i in N for j in N}
    )
    a.set_option("solver", "highs")
    a.set_option("highs_options", f"outlev=0 mip_rel_gap=1e-9 time_limit={tlim}")
    t0 = time.perf_counter()
    a.get_output("solve;")
    secs = time.perf_counter() - t0
    sr = a.get_value("solve_result")
    obj = a.get_value("distance")
    # decode routes from x[i,j]
    xv = a.get_variable("x").get_values().to_dict()
    succ = {i: j for (i, j), v in xv.items() if v > 0.5}
    routes = []
    for j0 in [j for (i, j), v in xv.items() if i == 0 and v > 0.5]:
        route, cur = [], j0
        while cur != 0:
            route.append(int(cur))
            cur = succ.get(cur, 0)
        routes.append(route)
    a.close()
    return obj, routes, sr == "solved", secs


def _trunc_vrp(inst, m: int) -> Path:
    coord, dem, tw, svc, Q = inst["coord"], inst["dem"], inst["tw"], inst["svc"], inst["Q"]
    L = ["NAME : slice", "TYPE : CVRPTW", f"DIMENSION : {m + 1}", f"VEHICLES : {m}",
         f"CAPACITY : {Q}", "EDGE_WEIGHT_TYPE : EUC_2D", "NODE_COORD_SECTION"]
    L += [f"{i + 1} {int(coord[i][0])} {int(coord[i][1])}" for i in range(m + 1)]
    L += ["DEMAND_SECTION"] + [f"{i + 1} {int(dem[i])}" for i in range(m + 1)]
    L += ["DEPOT_SECTION", "1", "-1", "SERVICE_TIME_SECTION"]
    L += [f"{i + 1} {int(svc[i])}" for i in range(m + 1)]
    L += ["TIME_WINDOW_SECTION"] + [f"{i + 1} {int(tw[i][0])} {int(tw[i][1])}" for i in range(m + 1)]
    L += ["EOF"]
    p = RESULTS / f"_slice_{m}.vrp"
    p.write_text("\n".join(L))
    return p


def solve_pyvrp(vrp_path: Path, seconds: int):
    from pyvrp import Model, read
    from pyvrp.stop import MaxRuntime

    data = read(str(vrp_path), round_func="dimacs")
    t0 = time.perf_counter()
    res = Model.from_data(data).solve(stop=MaxRuntime(seconds), seed=1, display=False)
    secs = time.perf_counter() - t0
    nroutes = len(res.best.routes())
    return res.cost() / 10.0, res.is_feasible(), nroutes, secs


def main() -> None:
    RESULTS.mkdir(exist_ok=True)
    out = {"anchor": "ORTEC / EURO-NeurIPS 2022 (cited); solved on public Solomon VRPTW",
           "convention": "DIMACS (Euclidean x10, truncated)", "full": [], "exact": {}}

    # full instances: PyVRP vs published best-known solution
    for name in FULL_INSTANCES:
        bks = float(vrplib.read_solution(str(DATA / f"{name}.sol"))["cost"])
        cost, feas, nveh, secs = solve_pyvrp(DATA / f"{name}.vrp", 8)
        row = {"instance": name, "customers": 100, "pyvrp": round(cost, 1), "bks": round(bks, 1),
               "gap_pct": round(100 * (cost - bks) / bks, 2), "vehicles": nveh,
               "feasible": feas, "seconds": round(secs, 1)}
        out["full"].append(row)
        print(f"FULL {name}: PyVRP={row['pyvrp']} BKS={row['bks']} gap={row['gap_pct']:+.2f}% "
              f"({nveh} veh, {secs:.1f}s)")

    # exact slice: AMPL proven optimum, and PyVRP agreement on the same slice
    inst = load(EXACT_INSTANCE)
    obj, routes, solved, esecs = solve_exact(inst, EXACT_M)
    slice_path = _trunc_vrp(inst, EXACT_M)
    pv_cost, pv_feas, pv_veh, pv_secs = solve_pyvrp(slice_path, 5)
    out["exact"] = {
        "instance": f"{EXACT_INSTANCE}[:{EXACT_M}]", "customers": EXACT_M,
        "ampl_optimum": round(obj / 10.0, 1), "proven_optimal": solved,
        "ampl_seconds": round(esecs, 2), "vehicles": len(routes),
        "pyvrp_on_slice": round(pv_cost, 1),
        "heuristic_matches_optimum": abs(obj / 10.0 - pv_cost) < 1e-6,
        "routes": routes,
        "depot": [float(inst["coord"][0][0]), float(inst["coord"][0][1])],
        "coords": inst["coord"][: EXACT_M + 1].tolist(),
    }
    slice_path.unlink(missing_ok=True)
    print(f"EXACT {EXACT_INSTANCE}[:{EXACT_M}]: AMPL optimum={out['exact']['ampl_optimum']} "
          f"proven={solved} ({esecs:.2f}s); PyVRP on slice={pv_cost} "
          f"match={out['exact']['heuristic_matches_optimum']}")

    (RESULTS / "vrptw.json").write_text(json.dumps(out, indent=2))
    print(f"\nwrote {RESULTS/'vrptw.json'}")


if __name__ == "__main__":
    main()
