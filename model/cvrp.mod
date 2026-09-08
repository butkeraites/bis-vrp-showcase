# cvrp.mod
# -----------------------------------------------------------------------------
# Capacitated vehicle routing (no time windows), exact MILP. Single depot
# (node 0), K identical vehicles of capacity Q. Two-index arc formulation with
# MTZ load propagation, which both enforces capacity and eliminates subtours (a
# cycle not through the depot would require monotonically increasing load — a
# contradiction). Distances are CVRPLIB EUC_2D (Euclidean rounded to nearest
# integer), so the objective matches the published best-known/optimal values.
#
# The "exact" engine: HiGHS/CBC proves optimality on a tractable instance; it
# does not scale — which is the point the metaheuristic answers.
# -----------------------------------------------------------------------------

param n integer > 0;                 # number of customers
set C := 1..n;                       # customers
set N := 0..n;                       # nodes (0 = depot)

param d {N, N} >= 0;                 # distance i -> j (rounded Euclidean)
param q {C}   >  0;                  # customer demand (>0: keeps MTZ subtour elimination valid)
param Q       >  0;                  # vehicle capacity
param K integer >= 1;                # vehicles available

var x {i in N, j in N: i <> j} binary;   # arc i -> j used
var u {C} >= 0;                          # cumulative load on arrival (MTZ)

minimize distance:
    sum {i in N, j in N: i <> j} d[i, j] * x[i, j];

subject to leave {i in C}: sum {j in N: j <> i} x[i, j] = 1;
subject to enter {i in C}: sum {j in N: j <> i} x[j, i] = 1;

subject to depot_out: sum {j in C} x[0, j] <= K;
subject to depot_balance: sum {j in C} x[0, j] = sum {i in C} x[i, 0];

subject to load_link {i in C, j in C: i <> j}:
    u[j] >= u[i] + q[j] - Q * (1 - x[i, j]);
subject to load_lo {i in C}: u[i] >= q[i];
subject to load_hi {i in C}: u[i] <= Q;
