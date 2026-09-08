# bis-vrp-showcase

**Vehicle routing, two ways — a BIS method showcase.** Companion to the BIS `/showcase` page.

A hard operations problem (vehicle routing) solved two ways, to show the choice BIS helps clients
make:

- **Exact, in AMPL** — a declarative MILP (`model/`) solved to **proven optimality** by an
  open-source MIP solver (HiGHS) on a tractable slice. Right when you need a certificate and the
  instance is small/medium, and hand-over-able to a customer's team.
- **A tailored metaheuristic** — Hybrid Genetic Search: BIS's own from-scratch, in-browser engine
  (`hgs.mjs` on the BIS site) for capacitated routing at scale, and **PyVRP** (the open-source SOTA
  HGS) for the time-windowed variant. Right when the instance is huge, real-time, or embedded.

Every number is produced by a real solve and validated against a **published optimum or best-known
solution** — no fabricated data. Data posture (cite vs. use) is spelled out in
[`data/LICENSE-notes.md`](data/LICENSE-notes.md).

## Status

- **VRPTW case (ORTEC / EURO-NeurIPS 2022 anchor — cited; solved on public Solomon data):** done.
  `python scripts/run_vrptw.py` → `results/vrptw.json`:
  - PyVRP reproduces the published best-known solution: **C101 827.3 (0.00%)**, **R101 1637.7
    (0.00%)**, **RC101 1635.7 (+0.98%)** in ~8 s each.
  - AMPL VRPTW MILP proves the optimum on a 25-customer slice of R101 (**617.1**, 0.06 s), and PyVRP
    reaches that same optimum on the slice.
- **Amazon last-mile (CVRP on CVRPLIB — cited):** done. `python scripts/run_cvrp.py` → `results/cvrp.json`:
  AMPL proves the optimum to a 12-customer slice of X-n101-k25 (4830, 17.7 s) then hits the wall at 14;
  BIS's `hgs.mjs` matches 4830 in 0.12 s; **PyVRP reproduces the full best-known 27,591 (0.00%)** in 8 s.
- **Loggi (Brazil, MIT data — recovered from the Internet Archive):** done. `python scripts/run_loggi.py`
  → `results/loggi.json`: on the real 1,765-delivery Rio de Janeiro instance, **PyVRP finds 1,140.7 km /
  55 vehicles in ~45 s**; exact + `hgs.mjs` agree at 31.92 km on a 12-stop slice (HiGHS cannot even prove
  optimality at 12 here — the exact wall is dramatic when the metaheuristic solves 1,765 in under a minute).

## Run

```bash
python -m pip install -r requirements.txt
python -m amplpy.modules install highs coin      # MIP + NLP solvers (free demo; CE license for large)
python scripts/run_vrptw.py
```

## Layout

```
model/    vrptw.mod  (+ cvrp.mod planned)      AMPL formulations
scripts/  run_vrptw.py                          solve + write results/*.json
data/     vrplib/*.{vrp,sol}  LICENSE-notes.md  benchmark instances + provenance
results/  vrptw.json                            committed solve outputs
```

Built with the help of [Claude Code](https://claude.com/claude-code).
