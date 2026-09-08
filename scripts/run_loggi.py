"""Loggi case (Brazil last-mile) — reproducible results on the enterprise's own data.

The Loggi Benchmark for Urban Deliveries (loggibud, MIT license) went offline
(the loggi/loggibud repo and its S3 dataset were removed); this instance was
recovered from the Internet Archive snapshot of loggibud.s3.amazonaws.com/
dataset.zip (2024-07-24) and committed under data/loggi/. Real Rio de Janeiro
last-mile geography.

Two engines on the same problem:
  * EXACT — AMPL CVRP MILP (model/cvrp.mod) proves the optimum on a small slice.
  * BIS HGS — our from-scratch engine matches that optimum on the slice.
  * REFERENCE HGS — PyVRP produces a high-quality solution to the FULL
    ~1,765-delivery instance in under a minute (there is no published BKS for
    loggibud, so we report the metaheuristic cost and the exact-on-slice check).

Distances: equirectangular projection of lat/lng to metres around the depot
(great-circle-accurate at city scale), reported as km. loggibud's own OSRM road
matrix (12 GB) is not redistributed here.

    python scripts/run_loggi.py
"""
from __future__ import annotations

import json
import math
import subprocess
import time
from pathlib import Path

from amplpy import AMPL

ROOT = Path(__file__).resolve().parent.parent
RESULTS = ROOT / "results"
MODEL = ROOT / "model" / "cvrp.mod"
HGS = ROOT / "solve" / "hgs_run.mjs"
INSTANCE = ROOT / "data" / "loggi" / "cvrp-2-rj-27.json"
R = 6_371_000.0  # earth radius, metres


def load():
    js = json.loads(INSTANCE.read_text())
    o = js["origin"]
    dels = js["deliveries"]
    lat0 = math.radians(o["lat"])
    # equirectangular projection to metres, depot at index 0
    def proj(pt):
        x = R * math.radians(pt["lng"] - o["lng"]) * math.cos(lat0)
        y = R * math.radians(pt["lat"] - o["lat"])
        return (x, y)
    xy = [proj(o)] + [proj(d["point"]) for d in dels]
    dem = [0] + [int(d["size"]) for d in dels]
    return xy, dem, int(js["vehicle_capacity"]), js.get("name", "rj")


def d(xy, a, b) -> int:
    return int(round(math.hypot(xy[a][0] - xy[b][0], xy[a][1] - xy[b][1])))  # metres


def exact(xy, dem, Q, m, tlim):
    N = list(range(m + 1))
    K = math.ceil(sum(dem[1:m + 1]) / Q) + 1  # vehicles needed (+1 slack); avoids symmetry
    a = AMPL()
    a.eval("reset;")
    a.read(str(MODEL))
    a.get_parameter("n").set(m)
    a.get_parameter("Q").set(Q)
    a.get_parameter("K").set(K)
    a.get_parameter("q").set_values({i: float(dem[i]) for i in range(1, m + 1)})
    a.get_parameter("d").set_values({(i, j): d(xy, i, j) for i in N for j in N})
    a.set_option("solver", "highs")
    a.set_option("highs_options", f"outlev=0 mip_rel_gap=1e-9 time_limit={tlim}")
    t0 = time.perf_counter()
    a.get_output("solve;")
    secs = time.perf_counter() - t0
    sr = a.get_value("solve_result")
    obj = int(round(a.get_value("distance")))
    a.close()
    return sr, obj, secs


def hgs_slice(xy, dem, Q, m):
    js = {"depot": {"lng": xy[0][0], "lat": xy[0][1]},
          "customers": [{"id": f"c{i}", "lng": xy[i][0], "lat": xy[i][1], "demand": dem[i]}
                        for i in range(1, m + 1)],
          "capacity": Q,
          "matrix": [[d(xy, i, j) for j in range(m + 1)] for i in range(m + 1)]}
    p = RESULTS / "_loggi_slice.json"
    p.write_text(json.dumps(js))
    out = subprocess.run(["node", str(HGS), str(p), json.dumps({"maxGen": 1000})],
                         capture_output=True, text=True, timeout=180)
    p.unlink(missing_ok=True)
    r = json.loads(out.stdout)
    return r["dist"]


def pyvrp_full(xy, dem, Q, seconds):
    # Write a VRPLIB file (projected int-metre coords) and let PyVRP build the
    # distance matrix in C++ — an all-pairs Python loop over ~1,765 nodes is
    # far too slow.
    from pyvrp import Model, read
    from pyvrp.stop import MaxRuntime
    n = len(dem) - 1
    L = ["NAME : loggi-rj", "TYPE : CVRP", f"DIMENSION : {n + 1}", f"CAPACITY : {Q}",
         "EDGE_WEIGHT_TYPE : EUC_2D", "NODE_COORD_SECTION"]
    L += [f"{i + 1} {int(round(xy[i][0]))} {int(round(xy[i][1]))}" for i in range(n + 1)]
    L += ["DEMAND_SECTION"] + [f"{i + 1} {int(dem[i])}" for i in range(n + 1)]
    L += ["DEPOT_SECTION", "1", "-1", "EOF"]
    p = RESULTS / "_loggi_full.vrp"
    p.write_text("\n".join(L))
    data = read(str(p), round_func="round")
    t0 = time.perf_counter()
    res = Model.from_data(data).solve(stop=MaxRuntime(seconds), seed=1, display=False)
    secs = time.perf_counter() - t0
    p.unlink(missing_ok=True)
    return res.cost(), len(res.best.routes()), res.is_feasible(), secs


def main():
    RESULTS.mkdir(exist_ok=True)
    xy, dem, Q, name = load()
    ndel = len(dem) - 1
    print(f"Loggi {name}: {ndel} deliveries, capacity {Q}, total demand {sum(dem)}")
    out = {"instance": name, "city": "Rio de Janeiro", "deliveries": ndel, "capacity": Q,
           "total_demand": sum(dem), "source": "loggibud (MIT), recovered via Internet Archive",
           "distance": "equirectangular projection of lat/lng, km"}

    sr, obj, secs = exact(xy, dem, Q, 12, tlim=45)
    hgsd = hgs_slice(xy, dem, Q, 12)
    out["exact"] = {"m": 12, "optimum_m": round(obj / 1000, 2), "proven": sr == "solved",
                    "seconds": round(secs, 1), "bis_hgs_m": round(hgsd / 1000, 2),
                    "matches": obj == hgsd}
    print(f"EXACT[:12] {sr} opt={obj/1000:.2f}km ({secs:.1f}s) | BIS-HGS={hgsd/1000:.2f}km "
          f"match={obj==hgsd}")

    cost, veh, feas, psecs = pyvrp_full(xy, dem, Q, 45)
    out["full"] = {"deliveries": ndel, "cost_km": round(cost / 1000, 1), "vehicles": veh,
                   "feasible": feas, "seconds": round(psecs, 1)}
    print(f"FULL {ndel} deliveries: PyVRP={cost/1000:.1f}km {veh} vehicles feas={feas} "
          f"({psecs:.1f}s)")
    out["depot"] = [xy[0][0], xy[0][1]]
    out["coords"] = xy

    (RESULTS / "loggi.json").write_text(json.dumps(out))
    print(f"\nwrote {RESULTS/'loggi.json'}")


if __name__ == "__main__":
    main()
