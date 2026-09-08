// Headless runner for the BIS Hybrid Genetic Search engine (the same hgs.mjs
// that powers the live in-browser demo on the BIS site). Reads an instance JSON
// { depot, customers:[{id,lng,lat,demand}], capacity, matrix } and solver opts,
// runs HGS, and prints { dist, routes, generations } as JSON on stdout.
//
//   node solve/hgs_run.mjs <instance.json> '<opts-json>'
import { readFileSync } from "node:fs";
import { loadInstance, hgs } from "./hgs.mjs";

const instPath = process.argv[2];
const opts = JSON.parse(process.argv[3] || "{}");
const json = JSON.parse(readFileSync(instPath, "utf8"));
const inst = loadInstance(json, { capacity: json.capacity, seed: opts.seed ?? 42 });
const res = hgs(inst, opts);
process.stdout.write(
  JSON.stringify({
    dist: res.best ? res.best.dist : null,
    routes: res.best ? res.best.routes : null,
    generations: res.generations,
  }),
);
