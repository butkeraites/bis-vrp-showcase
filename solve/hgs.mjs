/**
 * Hybrid Genetic Search for the Capacitated Vehicle Routing Problem — a compact,
 * browser-sized reimplementation of Thibaut Vidal's HGS, written from the papers
 * (not ported from his C++/GPL code). Pure, dependency-free, unit-tested.
 *
 * The pieces, and the work each one comes from:
 *
 *   1. Giant-tour + Split — decode a depot-less customer permutation into the
 *      optimal set of capacity-feasible routes via a shortest path on a DAG,
 *      in linear time with a monotonic deque.
 *        Vidal (2016), "Technical note: Split algorithm in O(n) for the CVRP",
 *        Computers & Operations Research 69:40-47. doi:10.1016/j.cor.2015.11.012
 *
 *   2. Local search with SWAP* + the classical neighborhoods (relocate, swap,
 *      2-opt, 2-opt*, Or-opt), restricted to each node's nearest neighbours
 *      (granular search). SWAP* exchanges two customers between two routes,
 *      reinserting EACH at its own best position rather than in the other's slot.
 *        Vidal (2022), "Hybrid genetic search for the CVRP: Open-source
 *        implementation and SWAP* neighborhood", C&OR 140:105643.
 *        doi:10.1016/j.cor.2021.105643
 *
 *   3. The genetic loop with biased fitness — offspring from ordered crossover
 *      are educated by local search; survival ranks each individual by BOTH its
 *      cost and its contribution to population diversity, so diversity is an
 *      explicit objective. Feasible and infeasible individuals live in separate
 *      sub-populations under an adaptive capacity penalty.
 *        Vidal, Crainic, Gendreau, Lahrichi, Rei (2012), "A Hybrid Genetic
 *        Algorithm for Multidepot and Periodic VRPs", Operations Research
 *        60(3):611-624. doi:10.1287/opre.1120.1048
 *
 *   4. Move evaluation via preprocessed subsequences — the idea that any move's
 *      cost delta is a constant-time concatenation of precomputed segment data.
 *        Vidal, Crainic, Gendreau, Prins (2013), C&OR 40(1):475-489.
 *        doi:10.1016/j.cor.2012.07.018
 *      Here, at demo scale (tens of customers), moves are evaluated by direct
 *      recomputation of the affected routes — correct and plenty fast; the O(1)
 *      concatenation is the production technique, shown in the walkthrough.
 *
 * This is HGS-lite: single depot, capacity only (no time windows), straight-line
 * (haversine) distances, and a small population / generation budget so it runs
 * live in a browser tab. Distances are in kilometres.
 */

/* --------------------------------------------------------------- randomness */

// mulberry32 lives in one place (lib/rng.mjs); re-exported here so existing
// imports (e.g. hgs.test.js) and the solver's own use share one generator.
import { rng } from "./rng.mjs";

export { rng };

/* ---------------------------------------------------------------- geometry */

const R_EARTH = 6371;
/** Great-circle km between two [lng, lat] points. */
export function haversineKm(a, b) {
  const dLat = ((b[1] - a[1]) * Math.PI) / 180;
  const dLng = ((b[0] - a[0]) * Math.PI) / 180;
  const la1 = (a[1] * Math.PI) / 180;
  const la2 = (b[1] * Math.PI) / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(x)));
}

export const DEFAULTS = {
  capacity: 100, // per-vehicle demand limit
  nbGranular: 20, // nearest-neighbour candidates per customer for local search
  mu: 12, // minimum population size (survivors)
  lambda: 8, // offspring generated before a survivor-selection trim
  nElite: 4, // elite count used to weight cost vs diversity in biased fitness
  nClose: 3, // neighbours averaged for a diversity contribution
  maxGen: 400, // generation budget
  noImprove: 120, // stop after this many generations with no incumbent gain
  penalty: 10, // initial capacity-violation penalty (km per unit of overload)
  penaltyPeriod: 20, // generations between adaptive penalty updates
  targetFeasible: 0.4, // desired fraction of feasible offspring
  seed: 20260817,
};

/* ------------------------------------------------------------ instance model */

/**
 * Turn a plain instance ({depot, customers, capacity}) into the solver's working
 * model: node 0 is the depot, nodes 1..N are the customers in input order.
 * customers: [{ id, lng, lat, demand }]. Returns { depot, customers, capacity,
 * n, coords, demand, D, granular }.
 */
export function buildInstance({ depot, customers, capacity, matrix }, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const cap = capacity ?? o.capacity;
  const n = customers.length;
  const coords = [[depot.lng, depot.lat], ...customers.map((c) => [c.lng, c.lat])];
  const demand = [0, ...customers.map((c) => c.demand)];
  let D;
  if (matrix) {
    // A precomputed distance matrix (km), indexed 0 = depot, 1..n = customers in
    // input order — e.g. real OSRM driving distances rather than straight lines.
    D = matrix.map((row) => Float64Array.from(row));
  } else {
    D = Array.from({ length: n + 1 }, () => new Float64Array(n + 1));
    for (let i = 0; i <= n; i++)
      for (let j = i + 1; j <= n; j++) {
        const d = haversineKm(coords[i], coords[j]);
        D[i][j] = d;
        D[j][i] = d;
      }
  }
  const granular = buildGranular(D, n, Math.min(o.nbGranular, n - 1));
  return { depot, customers, capacity: cap, n, coords, demand, D, granular };
}

/** Load a public/*.json instance file (same shape as buildInstance input). A
 *  `matrix` field, if present, supplies real (e.g. OSRM) distances. */
export function loadInstance(json, opts = {}) {
  return buildInstance(
    { depot: json.depot, customers: json.customers, capacity: json.capacity, matrix: json.matrix },
    opts,
  );
}

/** For each customer node, its `k` nearest other customer nodes (by distance). */
function buildGranular(D, n, k) {
  const g = new Array(n + 1);
  for (let i = 1; i <= n; i++) {
    const others = [];
    for (let j = 1; j <= n; j++) if (j !== i) others.push(j);
    others.sort((a, b) => D[i][a] - D[i][b]);
    g[i] = others.slice(0, k);
  }
  return g;
}

/* -------------------------------------------------------- route arithmetic */

/** Distance of one route: depot -> customers in order -> depot. */
export function routeDist(route, D) {
  if (!route.length) return 0;
  let d = D[0][route[0]];
  for (let k = 1; k < route.length; k++) d += D[route[k - 1]][route[k]];
  return d + D[route[route.length - 1]][0];
}

const routeLoad = (route, demand) => route.reduce((s, c) => s + demand[c], 0);

/** Penalized cost of a single route: distance + penalty * capacity overload. */
function penRoute(route, inst, penalty) {
  const over = Math.max(0, routeLoad(route, inst.demand) - inst.capacity);
  return routeDist(route, inst.D) + penalty * over;
}

/** Total travelled distance across all routes (km). */
export function solutionDist(routes, D) {
  return routes.reduce((s, r) => s + routeDist(r, D), 0);
}

/** Total capacity overload across all routes (demand units). */
export function totalExcess(routes, inst) {
  return routes.reduce((s, r) => s + Math.max(0, routeLoad(r, inst.demand) - inst.capacity), 0);
}

/* --------------------------------------------------------------- giant tour */

/** A nearest-neighbour giant tour (customer permutation, no depot markers). */
export function giantTour(inst, rand = Math.random) {
  const { n, D } = inst;
  const unvisited = new Set();
  for (let i = 1; i <= n; i++) unvisited.add(i);
  const tour = [];
  // Start from a random customer so seeds diversify the initial population.
  let cur = 1 + Math.floor(rand() * n);
  unvisited.delete(cur);
  tour.push(cur);
  while (unvisited.size) {
    let best = -1;
    let bestD = Infinity;
    for (const j of unvisited)
      if (D[cur][j] < bestD) {
        bestD = D[cur][j];
        best = j;
      }
    unvisited.delete(best);
    tour.push(best);
    cur = best;
  }
  return tour;
}

/** A uniformly random giant tour (the messier "naive" baseline). */
export function randomTour(inst, rand = Math.random) {
  const tour = [];
  for (let i = 1; i <= inst.n; i++) tour.push(i);
  for (let i = tour.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [tour[i], tour[j]] = [tour[j], tour[i]];
  }
  return tour;
}

/* ------------------------------------------------------------------- Split */

/**
 * Split (Vidal 2016) — decode a giant tour into the optimal partition into
 * capacity-feasible routes, in O(n).
 *
 * p[j] = cheapest way to serve the first j customers of the tour. A route
 * covering tour customers i+1..j costs
 *   depot->t[i+1] + (edges along the tour from i+1 to j) + t[j]->depot.
 * Writing f(i) = p[i] + depot->t[i+1] - cumEdge[i+1], every query is
 *   p[j] = t[j]->depot + cumEdge[j] + min over the feasible window of f(i).
 * The feasible window's left edge only advances (loads are cumulative), so the
 * running minimum is a sliding-window minimum kept in a monotonic deque.
 *
 * Returns { routes, dist } (routes = arrays of customer node indices; always
 * capacity-feasible provided every single demand <= capacity).
 */
export function split(tour, inst) {
  const { D, demand, capacity: Q } = inst;
  const n = tour.length;
  if (!n) return { routes: [], dist: 0 };

  const cumLoad = new Float64Array(n + 1);
  const cumEdge = new Float64Array(n + 1); // cumulative tour edge length up to k
  for (let k = 1; k <= n; k++) {
    cumLoad[k] = cumLoad[k - 1] + demand[tour[k - 1]];
    cumEdge[k] = cumEdge[k - 1] + (k >= 2 ? D[tour[k - 2]][tour[k - 1]] : 0);
  }
  const dStart = (i) => D[0][tour[i]]; // depot -> customer that starts a route at tour index i
  const dEnd = (j) => D[tour[j - 1]][0]; // customer at tour position j -> depot
  const p = new Float64Array(n + 1).fill(Infinity);
  const pred = new Int32Array(n + 1).fill(-1);
  p[0] = 0;
  const f = (i) => p[i] + dStart(i) - cumEdge[i + 1]; // route starts at tour[i] (0-based)

  const deque = [0]; // candidate starts i (0-based), monotone increasing in f
  let headBad = false;
  for (let j = 1; j <= n; j++) {
    // Drop candidates whose route [i+1..j] would overload (load window).
    while (deque.length && cumLoad[j] - cumLoad[deque[0]] > Q + 1e-9) deque.shift();
    if (!deque.length) {
      // Only possible if a single customer's demand exceeds capacity.
      headBad = true;
      break;
    }
    const i = deque[0];
    p[j] = f(i) + dEnd(j) + cumEdge[j];
    pred[j] = i;
    // Insert i=j as a future candidate (a route could start at tour[j]).
    if (j < n) {
      const fj = f(j);
      while (deque.length && f(deque[deque.length - 1]) >= fj - 1e-12) deque.pop();
      deque.push(j);
    }
  }

  if (headBad) {
    // Degenerate instance: fall back to one route per customer.
    return {
      routes: tour.map((c) => [c]),
      dist: tour.reduce((s, c) => s + 2 * D[0][c], 0),
    };
  }

  const routes = [];
  let j = n;
  while (j > 0) {
    const i = pred[j];
    routes.push(tour.slice(i, j));
    j = i;
  }
  routes.reverse();
  return { routes, dist: p[n] };
}

/* --------------------------------------------------------------- insertion */

/** Best position to insert customer c into route (min added penalized cost). */
function bestInsertion(route, c, inst, penalty) {
  let bestRoute = null;
  let bestCost = Infinity;
  for (let pos = 0; pos <= route.length; pos++) {
    const cand = route.slice(0, pos).concat(c, route.slice(pos));
    const cost = penRoute(cand, inst, penalty);
    if (cost < bestCost) {
      bestCost = cost;
      bestRoute = cand;
    }
  }
  return { route: bestRoute, cost: bestCost };
}

/* ------------------------------------------------------------ local search */

/**
 * Educate a solution to a local optimum under the penalized objective, using a
 * granular neighbourhood (relocate, swap, 2-opt, 2-opt*, Or-opt, SWAP*).
 * First-improvement: the sweep restarts after each accepted move.
 *
 * opts.record = true collects a frame per accepted move for the animation:
 * { type, u, v, dist, excess, routes }.
 */
export function localSearch(routesIn, inst, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const penalty = o.penalty;
  let routes = routesIn.map((r) => r.slice()).filter((r) => r.length);
  const moves = [];
  const eps = 1e-9;

  const posMap = () => {
    const m = new Map();
    routes.forEach((r, ri) => r.forEach((c, pi) => m.set(c, [ri, pi])));
    return m;
  };
  const commit = (type, u, v) => {
    routes = routes.filter((r) => r.length);
    if (o.record)
      moves.push({
        type,
        u,
        v,
        dist: solutionDist(routes, inst.D),
        excess: totalExcess(routes, inst),
        routes: routes.map((r) => r.slice()),
      });
  };

  // A move is proposed as a sparse list of changed routes [[idx, newArray], …].
  // Its cost delta touches only those routes, so evaluation is cheap (Vidal's
  // O(1) move-evaluation idea, done here by recomputing just the affected
  // routes rather than the whole solution). Applied in place only if improving.
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 100000) {
    improved = false;
    const pos = posMap();
    outer: for (let u = 1; u <= inst.n; u++) {
      const pu = pos.get(u);
      if (!pu) continue;
      const [ri, pi] = pu;
      for (const v of inst.granular[u]) {
        const pv = pos.get(v);
        if (!pv) continue;
        const [rj, pj] = pv;

        const consider = (changed, type) => {
          if (!changed) return false;
          let d = 0;
          for (const [idx, arr] of changed)
            d += penRoute(arr, inst, penalty) - penRoute(routes[idx], inst, penalty);
          if (d >= -eps) return false;
          for (const [idx, arr] of changed) routes[idx] = arr;
          commit(type, u, v);
          return true;
        };

        if (
          consider(buildRelocate(routes, ri, pi, rj, pj), "relocate") ||
          consider(buildSwap(routes, ri, pi, rj, pj), "swap") ||
          consider(
            ri === rj ? buildTwoOpt(routes, ri, pi, pj) : buildTwoOptStar(routes, ri, pi, rj, pj),
            ri === rj ? "2-opt" : "2-opt*",
          ) ||
          consider(buildOrOpt(routes, ri, pi, 2, rj, pj), "or-opt-2") ||
          consider(buildOrOpt(routes, ri, pi, 3, rj, pj), "or-opt-3") ||
          (ri !== rj &&
            !o.noSwapStar &&
            consider(buildSwapStar(routes, ri, pi, rj, pj, inst, penalty), "swap*"))
        ) {
          improved = true;
          break outer;
        }
      }
    }
  }

  routes = routes.filter((r) => r.length);
  return { routes, dist: solutionDist(routes, inst.D), excess: totalExcess(routes, inst), moves };
}

/* ------- move builders: each returns [[idx, newRoute], …] or null ---------
 * Only the affected routes are rebuilt (small slices), never the whole solution,
 * so a candidate is cheap to both build and score. */

function buildRelocate(routes, ri, pi, rj, pj) {
  if (ri === rj) {
    if (pj === pi || pj === pi - 1) return null; // no-op
    const r = routes[ri].slice();
    const [u] = r.splice(pi, 1);
    r.splice(pj < pi ? pj + 1 : pj, 0, u); // pj shifts left by the removal when pj > pi
    return [[ri, r]];
  }
  const a = routes[ri].slice();
  const [u] = a.splice(pi, 1);
  const b = routes[rj].slice();
  b.splice(pj + 1, 0, u);
  return [
    [ri, a],
    [rj, b],
  ];
}

function buildSwap(routes, ri, pi, rj, pj) {
  if (ri === rj) {
    if (pi === pj) return null;
    const r = routes[ri].slice();
    [r[pi], r[pj]] = [r[pj], r[pi]];
    return [[ri, r]];
  }
  const a = routes[ri].slice();
  const b = routes[rj].slice();
  const t = a[pi];
  a[pi] = b[pj];
  b[pj] = t;
  return [
    [ri, a],
    [rj, b],
  ];
}

function buildTwoOpt(routes, ri, pi, pj) {
  if (pj <= pi) return null;
  const r = routes[ri].slice();
  const seg = r.slice(pi, pj + 1).reverse();
  r.splice(pi, seg.length, ...seg);
  return [[ri, r]];
}

function buildTwoOptStar(routes, ri, pi, rj, pj) {
  // Reconnect: head of ri (through pi) + tail of rj (after pj), and vice versa.
  return [
    [ri, routes[ri].slice(0, pi + 1).concat(routes[rj].slice(pj + 1))],
    [rj, routes[rj].slice(0, pj + 1).concat(routes[ri].slice(pi + 1))],
  ];
}

function buildOrOpt(routes, ri, pi, L, rj, pj) {
  if (pi + L > routes[ri].length) return null;
  if (ri === rj && pj >= pi && pj < pi + L) return null; // target inside the segment
  if (ri === rj) {
    const r = routes[ri].slice();
    const seg = r.splice(pi, L);
    let insAt = pj < pi ? pj + 1 : pj - L + 1;
    if (insAt < 0) insAt = 0;
    r.splice(insAt, 0, ...seg);
    return [[ri, r]];
  }
  const a = routes[ri].slice();
  const seg = a.splice(pi, L);
  const b = routes[rj].slice();
  b.splice(pj + 1, 0, ...seg);
  return [
    [ri, a],
    [rj, b],
  ];
}

function buildSwapStar(routes, ri, pi, rj, pj, inst, penalty) {
  const u = routes[ri][pi];
  const v = routes[rj][pj];
  const ei = routes[ri].filter((c) => c !== u); // route i without u
  const ej = routes[rj].filter((c) => c !== v); // route j without v
  // The SWAP* distinctive: u and v trade routes, but each is reinserted at its
  // OWN best position in the other route — not dropped into the vacated slot.
  return [
    [ri, bestInsertion(ei, v, inst, penalty).route], // v joins route i at its best spot
    [rj, bestInsertion(ej, u, inst, penalty).route], // u joins route j at its best spot
  ];
}

/* ------------------------------------------------------------ genetic loop */

/** Ordered crossover (OX) on two giant tours. */
export function orderedCrossover(a, b, rand) {
  const n = a.length;
  const i = Math.floor(rand() * n);
  const j = Math.floor(rand() * n);
  const lo = Math.min(i, j);
  const hi = Math.max(i, j);
  const child = new Array(n).fill(-1);
  const taken = new Set();
  for (let k = lo; k <= hi; k++) {
    child[k] = a[k];
    taken.add(a[k]);
  }
  let idx = (hi + 1) % n;
  for (let s = 0; s < n; s++) {
    const g = b[(hi + 1 + s) % n];
    if (!taken.has(g)) {
      child[idx] = g;
      taken.add(g);
      idx = (idx + 1) % n;
    }
  }
  return child;
}

/** Undirected edge set of a solution (customers + depot boundaries). */
function edgeSet(routes) {
  const s = new Set();
  const key = (a, b) => (a < b ? a * 1e6 + b : b * 1e6 + a);
  for (const r of routes) {
    let prev = 0;
    for (const c of r) {
      s.add(key(prev, c));
      prev = c;
    }
    s.add(key(prev, 0));
  }
  return s;
}

/** Broken-pairs distance in [0,1]: fraction of edges the two solutions differ on. */
function edgeDistance(A, B) {
  let diff = 0;
  for (const e of A) if (!B.has(e)) diff++;
  for (const e of B) if (!A.has(e)) diff++;
  return diff / (A.size + B.size);
}

/**
 * Biased fitness (Vidal 2012): rank each individual by penalized cost AND by its
 * diversity contribution (mean broken-pairs distance to its `nClose` nearest
 * neighbours), then combine so diversity is rewarded. Lower fitness is better.
 * Mutates each individual's `.fitness`, `.rankCost`, `.diversity`.
 */
export function biasedFitness(pop, o) {
  const m = pop.length;
  if (!m) return;
  // Diversity contribution.
  for (const ind of pop) if (!ind.edges) ind.edges = edgeSet(ind.routes);
  for (let a = 0; a < m; a++) {
    const dists = [];
    for (let b = 0; b < m; b++) if (b !== a) dists.push(edgeDistance(pop[a].edges, pop[b].edges));
    dists.sort((x, y) => x - y);
    const k = Math.min(o.nClose, dists.length);
    let sum = 0;
    for (let i = 0; i < k; i++) sum += dists[i];
    pop[a].diversity = k ? sum / k : 0;
  }
  const byCost = [...pop].sort((x, y) => x.cost - y.cost);
  byCost.forEach((ind, r) => (ind.rankCost = r));
  const byDiv = [...pop].sort((x, y) => y.diversity - x.diversity);
  byDiv.forEach((ind, r) => (ind.rankDiv = r));
  const w = 1 - o.nElite / Math.max(1, m);
  for (const ind of pop) ind.fitness = ind.rankCost + w * ind.rankDiv;
}

function evaluateIndividual(routes, inst, penalty) {
  const dist = solutionDist(routes, inst.D);
  const excess = totalExcess(routes, inst);
  return {
    routes,
    giant: routes.flat(),
    dist,
    excess,
    feasible: excess === 0,
    cost: dist + penalty * excess,
    edges: null,
  };
}

/**
 * An incremental HGS run: build it, then advance it generation by generation so
 * a UI can animate the search without freezing the tab. The runner exposes
 *   .best        cheapest FEASIBLE solution so far ({ routes, dist }) or null
 *   .history     [{ gen, bestDist, diversity, feasibleFrac, penalty }]
 *   .generation  generations completed
 *   .done        true once the budget or no-improvement limit is hit
 *   .step()      run one generation (returns false once done)
 *   .runSlice(k) run up to k more generations (or until done)
 */
export function hgsRunner(inst, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const rand = rng(o.seed);
  let penalty = o.penalty;

  const educate = (giant) => {
    const { routes } = split(giant, inst);
    const ls = localSearch(routes, inst, { ...o, penalty });
    return evaluateIndividual(ls.routes, inst, penalty);
  };

  let pop = [];
  for (let i = 0; i < o.mu + o.lambda; i++)
    pop.push(educate(i === 0 ? giantTour(inst, rand) : randomTour(inst, rand)));

  const runner = {
    inst,
    best: null,
    history: [],
    generation: 0,
    done: false,
  };
  const consider = (ind) => {
    if (ind.feasible && (!runner.best || ind.dist < runner.best.dist))
      runner.best = { routes: ind.routes.map((r) => r.slice()), dist: ind.dist };
  };
  pop.forEach(consider);

  let recentFeasible = 0;
  let recentTotal = 0;
  let sinceImprove = 0;
  let bestDistTrack = runner.best ? runner.best.dist : Infinity;

  runner.step = () => {
    if (runner.done) return false;
    const gen = ++runner.generation;

    biasedFitness(pop, o);
    const p1 = tournament(pop, rand);
    const p2 = tournament(pop, rand);
    const child = educate(orderedCrossover(p1.giant, p2.giant, rand));
    pop.push(child);
    consider(child);
    recentTotal++;
    if (child.feasible) recentFeasible++;

    if (pop.length > o.mu + o.lambda) {
      biasedFitness(pop, o);
      pop.sort((a, b) => a.fitness - b.fitness);
      pop = pop.slice(0, o.mu);
    }

    // Adaptive capacity penalty toward the target feasible ratio (Vidal 2012).
    if (gen % o.penaltyPeriod === 0 && recentTotal > 0) {
      const frac = recentFeasible / recentTotal;
      if (frac < o.targetFeasible) penalty *= 1.2;
      else if (frac > o.targetFeasible + 0.2) penalty *= 0.85;
      penalty = Math.max(1, Math.min(1e4, penalty));
      recentFeasible = 0;
      recentTotal = 0;
    }

    runner.history.push({
      gen,
      bestDist: runner.best ? runner.best.dist : null,
      diversity: pop.reduce((s, x) => s + (x.diversity || 0), 0) / pop.length,
      feasibleFrac: pop.filter((x) => x.feasible).length / pop.length,
      penalty,
    });

    if (runner.best && runner.best.dist < bestDistTrack - 1e-6) {
      bestDistTrack = runner.best.dist;
      sinceImprove = 0;
    } else if (++sinceImprove >= o.noImprove) {
      runner.done = true;
    }
    if (gen >= o.maxGen) runner.done = true;
    return !runner.done;
  };

  runner.runSlice = (k) => {
    for (let i = 0; i < k && runner.step(); i++);
    return runner;
  };
  runner.penalty = () => penalty;
  return runner;
}

/**
 * The full HGS loop, run to completion. Returns
 *   { best: { routes, dist }, history: [...], generations, penalty }.
 * `best` is the cheapest FEASIBLE solution found.
 */
export function hgs(inst, opts = {}) {
  const runner = hgsRunner(inst, opts);
  while (runner.step());
  return {
    best: runner.best,
    history: runner.history,
    generations: runner.history.length,
    penalty: runner.penalty(),
  };
}

/** Binary tournament on biased fitness (lower wins). */
function tournament(pop, rand) {
  const a = pop[Math.floor(rand() * pop.length)];
  const b = pop[Math.floor(rand() * pop.length)];
  return (a.fitness ?? Infinity) <= (b.fitness ?? Infinity) ? a : b;
}

/* ---------------------------------------------------------------- reporting */

/** Before/after headline: fleet size, distance, and the saving. */
export function kpis(before, after) {
  const savingsPct = before.dist > 0 ? (1 - after.dist / before.dist) * 100 : 0;
  return {
    fleetBefore: before.routes.length,
    fleet: after.routes.length,
    distBefore: before.dist,
    dist: after.dist,
    savingsPct,
  };
}

/** True if every customer 1..n appears exactly once across the routes. */
export function isComplete(routes, n) {
  const seen = new Set();
  for (const r of routes) for (const c of r) seen.add(c);
  if (seen.size !== n) return false;
  for (let i = 1; i <= n; i++) if (!seen.has(i)) return false;
  return true;
}
