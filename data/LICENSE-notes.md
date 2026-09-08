# Data provenance and licenses — cite vs. use

This showcase is scrupulous about which datasets it *uses* (solves on, redistributes) versus
*cites* (names for the real-world story only). The rule: only openly-licensed data is solved on and
committed here; non-commercial enterprise datasets are cited, never redistributed.

## Used (solved on, committed here)

- **Solomon VRPTW benchmark** (`vrplib/C101,R101,RC101.{vrp,sol}`) — the classic public VRPTW
  benchmark (Solomon, 1987), obtained in VRPLIB format from the **PyVRP/Instances** repository
  (https://github.com/PyVRP/Instances). Widely redistributed academic benchmark; each `.sol` is the
  best-known solution shipped with that repository. Distances/times use the DIMACS convention
  (Euclidean ×10, truncated) so our numbers match PyVRP and the published best-known costs.
- **CVRPLIB** instances (`vrplib/X-n101-k25.{vrp,sol}`, and small Set E/A instances fetched for the
  exact CVRP solve) — Uchoa et al. (2017), *New benchmark instances for the CVRP*, EJOR 257(3);
  maintained best-known solutions at https://galgos.inf.puc-rio.br/cvrplib/. Open for research and
  benchmarking; cited and linked. (Co-authored by Thibaut Vidal, whose Hybrid Genetic Search the BIS
  engine implements.)

## Cited only (NOT redistributed — non-commercial licenses)

- **ORTEC / EURO Meets NeurIPS 2022 VRP Competition** — Kool et al. (2023), *PMLR* 220:35–49. The
  instance **data is CC BY-NC 4.0** (non-commercial), so it is **cited**, not solved on or
  committed. Its published SOTA baseline is Hybrid Genetic Search — the family our engine belongs to.
  The reproducible VRPTW solve here runs on the public Solomon benchmark instead.
- **Amazon Last Mile Routing Research Challenge (2021)** — Merchán et al., *Transportation Science*
  (2022), DOI 10.1287/trsc.2022.1173. The **data is CC BY-NC 4.0** — cited for the scale of the
  last-mile problem; the reproducible solve runs on the public CVRPLIB benchmark.

## Solved on the enterprise's own data (permissive license, recovered)

- **Loggi Benchmark for Urban Deliveries (loggibud)** — **MIT licensed**, synthesized from public
  sources (IBGE + OpenStreetMap) and representative of the Brazilian carrier Loggi's last-mile
  operations. The canonical repo (github.com/loggi/loggibud) and its S3 dataset
  (`loggibud.s3.amazonaws.com/dataset.zip`) have been **taken offline** (both 404 as of 2026-09).
  The Rio de Janeiro instance in `loggi/cvrp-2-rj-27.json` (1,765 deliveries) was **recovered from
  the Internet Archive** snapshot of that dataset (Wayback capture 2024-07-24) and is committed here
  under its MIT license so the case remains reproducible. Distances are an equirectangular projection
  of the real lat/lng to metres (great-circle-accurate at city scale); loggibud's own 12 GB OSRM road
  matrix is not redistributed.

Every objective reported in `results/` is produced by an actual solve and validated against a
published optimum or best-known solution; nothing is fabricated.
