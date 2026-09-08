"""CVRP case (Amazon last-mile anchor) — reproducible results.

Two engines on the capacitated VRP, on the public CVRPLIB instance X-n101-k25
(Uchoa et al. 2017; best-known solution 27,591):

  * EXACT — AMPL CVRP MILP (model/cvrp.mod) solved by HiGHS. It proves the
    optimum on small slices and then hits the combinatorial wall — exactly the
    limit a metaheuristic answers.
  * BIS HGS — the from-scratch in-browser engine (solve/hgs.mjs, same code as the
    live BIS demo) matches the proven optimum on the slices, instantly.
  * REFERENCE HGS — PyVRP (the open-source Hybrid Genetic Search, same algorithm
    family) reproduces the published best-known solution on the full 100-customer
    instance in seconds.

The Amazon Last Mile dataset (CC BY-NC) is *cited* for the scale of real last-mile
routing, not solved on; the reproducible solve runs on open CVRPLIB data.

    python scripts/run_cvrp.py
"""
from __future__ import annotations

import json
import math
import subprocess
import time
from pathlib import Path

import numpy as np
import vrplib
from amplpy import AMPL

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "vrplib"
RESULTS = ROOT / "results"
MODEL = ROOT / "model" / "cvrp.mod"
HGS = ROOT / "solve" / "hgs_run.mjs"

INSTANCE = "X-n101-k25"
BKS = 27591
PROVEN_SIZES = [8, 10, 12]   # HiGHS proves optimality here
WALL_SIZE = 14               # ... and hits the time wall here
HGS_SCALE_SIZE = 50          # our engine still solves this fast


def load():
    raw = vrplib.read_instance(str(DATA / f"{INSTANCE}.vrp"))
    coord = np.asarray(raw["node_coord"], dtype=float)
    dem = np.asarray(raw["demand"], dtype=float)
    return coord, dem, int(raw["capacity"])


def dist(coord, a, b) -> int:  # CVRPLIB EUC_2D: round to nearest integer
    return int(round(math.hypot(coord[a][0] - coord[b][0], coord[a][1] - coord[b][1])))


def exact(coord, dem, Q, m, tlim):
    N = list(range(m + 1))
    a = AMPL()
    a.eval("reset;")
    a.read(str(MODEL))
    a.get_parameter("n").set(m)
    a.get_parameter("Q").set(Q)
    a.get_parameter("K").set(m)
    a.get_parameter("q").set_values({i: float(dem[i]) for i in range(1, m + 1)})
    a.get_parameter("d").set_values({(i, j): dist(coord, i, j) for i in N for j in N})
    a.set_option("solver", "highs")
    a.set_option("highs_options", f"outlev=0 mip_rel_gap=1e-9 time_limit={tlim}")
    t0 = time.perf_counter()
    a.get_output("solve;")
    secs = time.perf_counter() - t0
    sr = a.get_value("solve_result")
    obj = int(round(a.get_value("distance")))
    xv = a.get_variable("x").get_values().to_dict()
    succ = {i: j for (i, j), v in xv.items() if v > 0.5}
    routes = []
    for j0 in [j for (i, j), v in xv.items() if i == 0 and v > 0.5]:
        r, cur = [], j0
        while cur != 0:
            r.append(int(cur))
            cur = succ.get(cur, 0)
        routes.append(r)
    a.close()
    return sr, obj, secs, routes


def slice_json(coord, dem, Q, m) -> Path:
    js = {
        "depot": {"lng": float(coord[0][0]), "lat": float(coord[0][1])},
        "customers": [
            {"id": f"c{i}", "lng": float(coord[i][0]), "lat": float(coord[i][1]),
             "demand": int(dem[i])}
            for i in range(1, m + 1)
        ],
        "capacity": Q,
        "matrix": [[dist(coord, i, j) for j in range(m + 1)] for i in range(m + 1)],
    }
    p = RESULTS / f"_cvrp_{m}.json"
    p.write_text(json.dumps(js))
    return p


def hgs(coord, dem, Q, m, max_gen, tmo=180):
    p = slice_json(coord, dem, Q, m)
    t0 = time.perf_counter()
    out = subprocess.run(["node", str(HGS), str(p), json.dumps({"maxGen": max_gen})],
                         capture_output=True, text=True, timeout=tmo)
    secs = time.perf_counter() - t0
    p.unlink(missing_ok=True)
    r = json.loads(out.stdout)
    return r["dist"], (len(r["routes"]) if r["routes"] else 0), secs


def pyvrp_full(seconds):
    from pyvrp import Model, read
    from pyvrp.stop import MaxRuntime
    data = read(str(DATA / f"{INSTANCE}.vrp"), round_func="round")
    t0 = time.perf_counter()
    res = Model.from_data(data).solve(stop=MaxRuntime(seconds), seed=1, display=False)
    secs = time.perf_counter() - t0
    def visits(r):
        try:
            return [int(a.location) for a in r]  # PyVRP 0.14: iterate ScheduledActivity
        except Exception:
            try:
                return [int(c) for c in r.visits()]
            except Exception:
                return []
    routes = [visits(r) for r in res.best.routes()]
    return res.cost(), len(routes), res.is_feasible(), secs, routes


def main():
    RESULTS.mkdir(exist_ok=True)
    coord, dem, Q = load()
    out = {"instance": INSTANCE, "bks": BKS, "customers": len(coord) - 1, "capacity": Q,
           "anchor": "Amazon Last Mile (cited); solved on public CVRPLIB X-n101-k25",
           "exact_wall": [], "agreement": {}, "hgs_scale": {}, "reference_hgs": {}}

    # exact: proven optima on small slices, then the wall
    proven = {}
    for m in PROVEN_SIZES:
        sr, obj, secs, routes = exact(coord, dem, Q, m, tlim=60)
        out["exact_wall"].append({"m": m, "obj": obj, "proven": sr == "solved",
                                  "seconds": round(secs, 1)})
        if sr == "solved":
            proven[m] = (obj, routes)
        print(f"EXACT[:{m}] {sr} obj={obj} ({secs:.1f}s)")
    sr, obj, secs, _ = exact(coord, dem, Q, WALL_SIZE, tlim=30)
    out["exact_wall"].append({"m": WALL_SIZE, "obj": obj, "proven": sr == "solved",
                              "seconds": round(secs, 1)})
    print(f"EXACT[:{WALL_SIZE}] {sr} best={obj} ({secs:.1f}s)  <- wall")

    # BIS HGS matches the proven optimum on the largest proven slice
    mm = max(proven)
    hobj, hveh, hsecs = hgs(coord, dem, Q, mm, max_gen=1000)
    out["agreement"] = {"m": mm, "exact_optimum": proven[mm][0], "bis_hgs": hobj,
                        "matches": hobj == proven[mm][0], "hgs_seconds": round(hsecs, 2),
                        "exact_seconds": next(r["seconds"] for r in out["exact_wall"] if r["m"] == mm),
                        "routes": proven[mm][1],
                        "coords": coord[: mm + 1].tolist()}
    print(f"AGREE[:{mm}] exact={proven[mm][0]} BIS-HGS={hobj} match={hobj==proven[mm][0]}")

    # BIS HGS still solves a mid-size slice quickly (past the exact wall)
    so, sv, ss = hgs(coord, dem, Q, HGS_SCALE_SIZE, max_gen=1500)
    out["hgs_scale"] = {"m": HGS_SCALE_SIZE, "bis_hgs": so, "vehicles": sv, "seconds": round(ss, 1)}
    print(f"HGS[:{HGS_SCALE_SIZE}] dist={so} veh={sv} ({ss:.1f}s)  <- past the exact wall, in seconds")

    # reference HGS (PyVRP) reproduces the full best-known solution
    c, veh, feas, psecs, routes = pyvrp_full(8)
    out["reference_hgs"] = {"m": len(coord) - 1, "cost": c, "bks": BKS,
                            "gap_pct": round(100 * (c - BKS) / BKS, 2), "vehicles": veh,
                            "seconds": round(psecs, 1), "routes": routes,
                            "coords": coord.tolist()}
    print(f"PyVRP full: cost={c} BKS={BKS} gap={out['reference_hgs']['gap_pct']:+.2f}% ({psecs:.1f}s)")

    (RESULTS / "cvrp.json").write_text(json.dumps(out, indent=2))
    print(f"\nwrote {RESULTS/'cvrp.json'}")


if __name__ == "__main__":
    main()
