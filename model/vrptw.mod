# vrptw.mod
# -----------------------------------------------------------------------------
# Capacitated vehicle routing with time windows (VRPTW), exact MILP.
# Single depot (node 0), K identical vehicles of capacity Q. Two-index arc
# formulation: x[i,j] = 1 iff a vehicle drives i -> j. Subtours are eliminated
# by the time-propagation constraints (a cycle not through the depot violates
# time monotonicity) together with the MTZ load constraints — no separate
# subtour cuts needed. Distances/times use the DIMACS convention (Euclidean
# x10, truncated to integers), matching PyVRP and the published best-known sols.
#
# This is the "exact" engine: an off-the-shelf MIP solver (HiGHS/CBC) proves
# optimality on a tractable instance. It does not scale — that is the point the
# metaheuristic side answers.
# -----------------------------------------------------------------------------

param n integer > 0;                 # number of customers
set C := 1..n;                       # customers
set N := 0..n;                       # nodes (0 = depot)

param d {N, N} >= 0;                 # distance / travel time (i -> j)
param q {C}   >= 0;                  # customer demand
param Q       >  0;                  # vehicle capacity
param ea {N};                        # earliest service start (time window open)
param la {N};                        # latest service start  (time window close)
param svc {N} >= 0;                  # service duration at a node
param K integer >= 1;                # vehicles available
param bigM {N, N} >= 0;              # per-arc big-M for the time link

var x {i in N, j in N: i <> j} binary;   # arc i -> j used
var t {N} >= 0;                          # service start time at a node
var u {C} >= 0;                          # cumulative load on arrival (MTZ)

minimize distance:
    sum {i in N, j in N: i <> j} d[i, j] * x[i, j];

# each customer entered once and left once
subject to leave {i in C}: sum {j in N: j <> i} x[i, j] = 1;
subject to enter {i in C}: sum {j in N: j <> i} x[j, i] = 1;

# vehicle count: at most K routes leave the depot, and as many return
subject to depot_out: sum {j in C} x[0, j] <= K;
subject to depot_balance: sum {j in C} x[0, j] = sum {i in C} x[i, 0];

# time propagation (also kills subtours): if i -> j then start_j >= start_i + svc_i + d_ij
subject to time_link {i in N, j in C: i <> j}:
    t[j] >= t[i] + svc[i] + d[i, j] - bigM[i, j] * (1 - x[i, j]);

subject to tw_open  {i in N}: t[i] >= ea[i];
subject to tw_close {i in N}: t[i] <= la[i];

# a vehicle must also return to the depot within its horizon (completes the VRPTW)
subject to return_time {i in C}:
    t[i] + svc[i] + d[i, 0] <= la[0] + bigM[i, 0] * (1 - x[i, 0]);

# capacity via MTZ load propagation
subject to load_link {i in C, j in C: i <> j}:
    u[j] >= u[i] + q[j] - Q * (1 - x[i, j]);
subject to load_lo {i in C}: u[i] >= q[i];
subject to load_hi {i in C}: u[i] <= Q;
